/*
 * freezes-core.js — read freeze-ledger's tagged release and derive the USDT freeze
 * log this dashboard uses. Pure functions (no network, no clock), shared by
 * scripts/fetch-freezes.js, scripts/reconcile-freezes.js and the offline tests.
 *
 * freeze-ledger (https://github.com/jakeperc/freeze-ledger) records every Tether and
 * Circle freeze, unfreeze and destroy on Ethereum, Base, Tron and Solana, one row per
 * on-chain event, in data/freeze_events.csv. Its METHODOLOGY.md maps the actions:
 *   freeze   = Tether AddedBlackList       (what data/blacklist.json counts)
 *   unfreeze = Tether RemovedBlackList     (not tracked here)
 *   destroy  = Tether DestroyedBlackFunds  (not tracked here)
 * Addresses are canonical per chain: EVM lowercase hex, Tron Base58Check. This file
 * converts Tron to the 0x-prefixed 20-byte hex data/blacklist.json stores.
 */

const crypto = require('node:crypto');
const { tronBase58ToHex } = require('./screening-core.js');
const { DAY, LOOKBACK_DAYS, addFirstSeen, assembleBlacklist } = require('./blacklist-core.js');

const REPO = 'jakeperc/freeze-ledger';
const TAG_RE = /^v\d{4}\.\d{2}\.\d{2}$/;
const CHAINS = ['ethereum', 'tron'];

// Every column freeze-ledger's schema (METHODOLOGY.md) lists. A missing one is drift.
const COLUMNS = ['event_id', 'chain', 'issuer', 'token', 'action', 'address', 'owner_address', 'amount',
  'block_number', 'block_time', 'tx_hash', 'log_index', 'issuer_internal', 'evidence_id', 'indexed_at'];
// The enum values its schema allows. Anything else is drift, and the run stops.
const ENUMS = {
  chain: new Set(['ethereum', 'base', 'tron', 'solana']),
  issuer: new Set(['tether', 'circle']),
  token: new Set(['USDT', 'USDC']),
  action: new Set(['freeze', 'unfreeze', 'destroy']),
};

// Decided: this log matches freeze-ledger, which flags the issuer's own contract or
// mint as issuer_internal; issuer-internal rows are left out of every headline count.
// The old Blockscout/TronGrid scan had no such filter. In the window that ended
// 2026-08-21 there were no such rows, so the choice changed no figure there.
const INCLUDE_ISSUER_INTERNAL = false;

// Run-log notes that mean the tagged data may stop short of the run time, or that a
// stored event was not returned on re-read. Either blocks the run.
const BLOCKING_NOTE = /resume later|REORG/i;

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

// RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF. Returns rows as objects.
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', i = 0, quoted = false;
  const s = String(text);
  while (i < s.length) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"' && field === '') { quoted = true; i++; continue; }
    if (c === ',') { row.push(field); field = ''; i++; continue; }
    if (c === '\r' && s[i + 1] === '\n') { i++; continue; }
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
    field += c; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) throw new Error('freeze_events.csv is empty');
  const header = rows[0];
  const missing = COLUMNS.filter(c => !header.includes(c));
  if (missing.length) throw new Error(`freeze_events.csv lacks column(s): ${missing.join(', ')}`);
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    if (rows[r].length === 1 && rows[r][0] === '') continue;
    if (rows[r].length !== header.length) throw new Error(`freeze_events.csv row ${r + 1} has ${rows[r].length} fields, header has ${header.length}`);
    const o = {};
    header.forEach((k, j) => { o[k] = rows[r][j]; });
    out.push(o);
  }
  return out;
}

// Stop on any value outside freeze-ledger's documented enums: a new chain, action or
// issuer means the methodology changed, and this derivation has to be re-read first.
function assertEnums(rows) {
  const bad = new Map();
  for (const r of rows) {
    for (const [k, allowed] of Object.entries(ENUMS)) {
      if (!allowed.has(r[k])) bad.set(`${k}=${r[k]}`, (bad.get(`${k}=${r[k]}`) || 0) + 1);
    }
  }
  if (bad.size) throw new Error(`freeze_events.csv has undocumented values: ${[...bad].map(([k, n]) => `${k} (${n})`).join(', ')}`);
}

// One row -> { chain, address (lowercase 0x hex), ts (unix seconds) }.
function toEvent(r) {
  const ts = Math.floor(Date.parse(r.block_time) / 1000);
  if (!Number.isFinite(ts)) throw new Error(`bad block_time on ${r.event_id}: ${r.block_time}`);
  let address;
  if (r.chain === 'tron') address = tronBase58ToHex(r.address);
  else if (/^0x[0-9a-f]{40}$/.test(r.address)) address = r.address;
  else throw new Error(`bad ${r.chain} address on ${r.event_id}: ${r.address}`);
  return { chain: r.chain, address, ts };
}

// The rows this log is about: Tether USDT on Ethereum and Tron, any action.
const isUsdtEthTron = r => r.issuer === 'tether' && r.token === 'USDT' && CHAINS.includes(r.chain)
  && (INCLUDE_ISSUER_INTERNAL || r.issuer_internal !== 'true');

/*
 * The source checks a tagged release must pass before anything is derived from it.
 * latest = data/latest.json, verification = data/verification_report.json, both from
 * the same tag as the CSV. Returns { problems: [...], warnings: [...], runAt }.
 */
function sourceProblems({ csvBytes, latest, verification }) {
  const problems = [], warnings = [];
  if (!verification || verification.failed !== 0) problems.push(`freeze-ledger verify.py reported ${verification ? verification.failed : 'no'} failure(s)`);
  for (const c of (verification && verification.checks) || []) {
    if (c.status !== 'ok') problems.push(`freeze-ledger check ${c.check} is ${c.status}: ${c.detail}`);
  }
  const cov = (latest && latest.coverage) || {};
  for (const chain of CHAINS) {
    const k = `${chain}:USDT`;
    if (!cov[k] || cov[k].complete !== true) problems.push(`freeze-ledger coverage for ${k} is not complete (${cov[k] ? cov[k].note || 'complete=false' : 'missing'})`);
  }
  const expect = latest && latest.files && latest.files['freeze_events.csv'];
  if (!expect || !expect.sha256) problems.push('latest.json does not record the CSV hash');
  else if (expect.sha256 !== sha256(csvBytes)) problems.push(`freeze_events.csv hash ${sha256(csvBytes).slice(0, 12)} does not match latest.json (${expect.sha256.slice(0, 12)})`);
  const run = latest && latest.last_run && latest.last_run.run;
  const runAt = run && Date.parse(run.at);
  if (!Number.isFinite(runAt)) problems.push('latest.json has no last_run.run.at to date the window by');
  for (const chain of CHAINS) {
    const st = run && (run.chains || []).find(c => c.chain === chain);
    if (!st) { problems.push(`the last freeze-ledger run has no ${chain} entry`); continue; }
    for (const n of st.notes || []) (BLOCKING_NOTE.test(n) ? problems : warnings).push(`${chain}: ${n}`);
  }
  return { problems, warnings, runAt: Number.isFinite(runAt) ? runAt : null };
}

/*
 * Derive data/blacklist.json (exact schema) from a tagged release.
 * Throws on any source problem; nothing is derived from a release that failed them.
 */
function deriveFromLedger({ csvBytes, latest, verification, tag }) {
  const { problems, warnings, runAt } = sourceProblems({ csvBytes, latest, verification });
  if (problems.length) {
    const e = new Error(`freeze-ledger ${tag} failed its source checks:\n  - ${problems.join('\n  - ')}`);
    e.problems = problems;
    throw e;
  }
  const rows = parseCsv(csvBytes.toString('utf8'));
  assertEnums(rows);

  // The window ends when that night's index run read the chains, not when this ran.
  const now = Math.floor(runAt / 1000);
  const floor = now - LOOKBACK_DAYS * DAY;
  const seen = { ethereum: new Map(), tron: new Map() };
  let freezeRows = 0;
  for (const r of rows) {
    if (r.action !== 'freeze' || !isUsdtEthTron(r)) continue;
    const ev = toEvent(r);
    if (ev.ts < floor || ev.ts > now) continue;
    freezeRows++;
    addFirstSeen(seen[ev.chain], ev.address, ev.ts);
  }

  const csvSha = sha256(csvBytes);
  const blob = `https://github.com/${REPO}/blob/${tag}/data/freeze_events.csv`;
  const out = assembleBlacklist({
    ethSeen: seen.ethereum,
    tronSeen: seen.tron,
    now,
    asOf: new Date(runAt).toISOString().slice(0, 10),
    sources: {
      ethereum: `${blob} (tether USDT freeze rows, chain ethereum; Tether AddedBlackList)`,
      tron: `${blob} (tether USDT freeze rows, chain tron; Tether AddedBlackList)`,
    },
    comment: `Build-time snapshot of USDT freezes (Tether AddedBlackList events) on Ethereum + Tron, derived from freeze-ledger ${tag} (data/freeze_events.csv, sha256 ${csvSha}); the window ends at that release's index run, ${new Date(runAt).toISOString()}. SRPI input #3 at v1.1. Headline figures are COMBINED; per-chain splits under chains{}. Each event is an address's first freeze in the trailing ${LOOKBACK_DAYS} days, kept if inside the trailing 365; unfreezes and destroys are not tracked. events[] is stripped from the browser payload by scripts/build.js.`,
  });
  return { out, warnings, freezeRows, now, tag, csvSha };
}

module.exports = {
  REPO, TAG_RE, CHAINS, COLUMNS, ENUMS, INCLUDE_ISSUER_INTERNAL, BLOCKING_NOTE,
  sha256, parseCsv, assertEnums, toEvent, isUsdtEthTron, sourceProblems, deriveFromLedger,
};
