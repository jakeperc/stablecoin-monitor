#!/usr/bin/env node
/*
 * check-freshness.js — is the LIVE site's data fresh? Reads what visitors get, not
 * the repository, so a refresh that committed but never deployed still shows red.
 *
 *   node scripts/check-freshness.js
 *   node scripts/check-freshness.js --url https://stablecoin-intel.jakepercy.com/ --ack freshness-ack.json
 *   node scripts/check-freshness.js --html <saved index.html>     (offline)
 *
 * It reads window.__DATA__ from the deployed index.html and checks:
 *   build         meta.last_built         no older than BUILD_STALE_DAYS (3)
 *   sdn           screening.as_of         SDN_STALE_DAYS
 *   freeze_log    blacklist.as_of         FREEZE_LOG_STALE_DAYS
 *   srpi_history  the last history point  HISTORY_STALE_DAYS
 *   regulatory    regulatory.as_of        REGULATORY_STALE_DAYS
 * (limits: scripts/lib/stale-limits.js). Editorial snapshots with no stale limit
 * (reserves, Spotlight) are listed with their age, and do not fail.
 *
 * A known-stale item can be acknowledged in freshness-ack.json:
 *   { "acks": [ { "item": "freeze_log", "reason": "…", "expires": "YYYY-MM-DD" } ] }
 * An ack holds only until its expiry date; an expired or undated ack is a failure
 * itself, so an acknowledgement cannot quietly become permanent.
 *
 * Exit codes: 0 fresh (or acknowledged) · 1 stale, expired ack, or the site unreadable.
 */

const fs   = require('node:fs');
const path = require('node:path');
const L = require('./lib/stale-limits.js');

const SITE = 'https://stablecoin-intel.jakepercy.com/';

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
}

function payloadFrom(html) {
  const m = String(html).match(/window\.__DATA__ = (\{[\s\S]*?\});<\/script>/);
  if (!m) throw new Error('no window.__DATA__ in the page');
  return JSON.parse(m[1]);
}

const today = nowMs => new Date(nowMs).toISOString().slice(0, 10);

/*
 * payload: the page's window.__DATA__; acks: [{item, reason, expires}]
 * Returns { rows: [{item, asOf, ageDays, limit, status}], failures, warnings }.
 * status: fresh | stale | acknowledged | missing | no-limit
 */
function evaluateFreshness(payload, acks = [], nowMs = Date.now()) {
  const hist = Array.isArray(payload.srpi_history) ? payload.srpi_history : [];
  const checks = [
    { item: 'build', asOf: payload.meta && payload.meta.last_built, limit: L.BUILD_STALE_DAYS },
    { item: 'sdn', asOf: payload.screening && payload.screening.as_of, limit: L.SDN_STALE_DAYS },
    { item: 'freeze_log', asOf: payload.blacklist && payload.blacklist.as_of, limit: L.FREEZE_LOG_STALE_DAYS },
    { item: 'srpi_history', asOf: hist.length ? hist[hist.length - 1].d : null, limit: L.HISTORY_STALE_DAYS },
    { item: 'regulatory', asOf: payload.regulatory && payload.regulatory.as_of, limit: L.REGULATORY_STALE_DAYS },
    { item: 'spotlight', asOf: payload.spotlight && payload.spotlight.as_of, limit: null },
    ...((payload.reserves || []).map(r => ({ item: `reserves:${r.sym || r.issuer || '?'}`, asOf: r.as_of || null, limit: null }))),
  ];
  const failures = [], warnings = [];
  const day = today(nowMs);
  const activeAck = new Map();
  for (const a of acks) {
    if (!a || !a.item) { failures.push('freshness-ack.json has an entry with no item'); continue; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(a.expires || ''))) { failures.push(`ack for ${a.item} has no valid expiry date`); continue; }
    if (a.expires < day) { failures.push(`ack for ${a.item} expired on ${a.expires}`); continue; }
    activeAck.set(a.item, a);
  }
  const rows = checks.map(c => {
    const age = L.ageDays(c.asOf, nowMs);
    const row = { item: c.item, asOf: c.asOf || null, ageDays: Number.isFinite(age) ? Math.floor(age) : null, limit: c.limit, status: 'fresh' };
    if (c.limit == null) { row.status = 'no-limit'; return row; }
    const ok = Number.isFinite(age) && age >= -1 && age <= c.limit;
    if (ok) return row;
    row.status = c.asOf ? 'stale' : 'missing';
    const ack = activeAck.get(c.item);
    if (ack) {
      const what = row.status === 'missing' ? 'missing' : `${row.ageDays} days old (limit ${c.limit})`;
      row.status = 'acknowledged';
      warnings.push(`${c.item} is ${what}, acknowledged until ${ack.expires}: ${ack.reason || 'no reason given'}`);
    } else {
      failures.push(c.asOf ? `${c.item} is ${row.ageDays} days old (as of ${c.asOf}; limit ${c.limit} days)` : `${c.item} has no date on the live site`);
    }
    return row;
  });
  return { rows, failures, warnings };
}

module.exports = { evaluateFreshness, payloadFrom };

if (require.main === module) {
  (async () => {
    const ackFile = path.resolve(arg('--ack') || path.join(__dirname, '..', 'freshness-ack.json'));
    let acks = [];
    if (fs.existsSync(ackFile)) acks = (JSON.parse(fs.readFileSync(ackFile, 'utf8')).acks) || [];
    let html;
    if (arg('--html')) html = fs.readFileSync(arg('--html'), 'utf8');
    else {
      const url = arg('--url') || SITE;
      const r = await fetch(url, { headers: { 'user-agent': 'stablecoin-monitor-freshness', 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error(`${url} answered ${r.status}`);
      html = await r.text();
      console.log(`read ${url} (${html.length} bytes)`);
    }
    const res = evaluateFreshness(payloadFrom(html), acks);
    for (const r of res.rows) {
      console.log(`  ${r.status.padEnd(12)} ${r.item.padEnd(16)} as of ${String(r.asOf).padEnd(24)} ${r.ageDays == null ? '' : `${r.ageDays}d`}${r.limit == null ? ' (no stale limit set)' : ` / limit ${r.limit}d`}`);
    }
    for (const w of res.warnings) console.log(`::warning::${w}`);
    for (const f of res.failures) console.log(`::error::${f}`);
    if (res.failures.length) {
      console.error(`FAIL — ${res.failures.length} freshness problem(s).`);
      process.exit(1);
    }
    console.log('PASS — every dated snapshot on the live site is within its limit or acknowledged.');
  })().catch(e => { console.error(`::error::freshness check could not read the live site: ${e.message}`); process.exit(1); });
}
