/*
 * blacklist-core.js — the one derivation of data/blacklist.json from per-chain
 * freeze events, shared by both freeze sources:
 *
 *   scripts/fetch-blacklist.js  Blockscout (Ethereum) + TronGrid (Tron) event scans
 *   scripts/fetch-freezes.js    freeze-ledger's data/freeze_events.csv (tagged release)
 *
 * Both feed first-seen maps (address -> earliest freeze timestamp in the lookback)
 * into assembleBlacklist(), so the two sources cannot disagree on what a figure
 * means, only on the events they saw. Pure: no network, no clock of its own.
 *
 * Semantics (unchanged from v1.1):
 *   - an event is the FIRST freeze of an address seen in the trailing LOOKBACK_DAYS,
 *     kept only if that first freeze falls inside the trailing WINDOW_DAYS;
 *   - additions only: removals (unfreezes) and destroys are not tracked;
 *   - headline figures are Ethereum + Tron combined; per-chain splits sit under chains.
 *
 * freezeLogSource() is also bundled into the browser by esbuild (like stale-limits.js),
 * so keep this file plain CommonJS with no Node-only imports.
 */

const DAY = 86_400;
const LOOKBACK_DAYS = 375;   // a touch over 365 so the window is never clipped
const WINDOW_DAYS = 365;

const USDT_ETH = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const USDT_TRON = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';

// Keep the earliest timestamp per address.
function addFirstSeen(map, address, ts) {
  if (!address || !Number.isFinite(ts)) return;
  const prev = map.get(address);
  if (!prev || ts < prev) map.set(address, ts);
}

// The trailing ~13 monthly buckets used by the freeze-tempo mini-bars.
function monthBuckets(now) {
  const idx = {}, buckets = [];
  const d0 = new Date((now - WINDOW_DAYS * DAY) * 1000);
  let y = d0.getUTCFullYear(), m = d0.getUTCMonth();
  const dn = new Date(now * 1000);
  while (y < dn.getUTCFullYear() || (y === dn.getUTCFullYear() && m <= dn.getUTCMonth())) {
    const ym = `${y}-${String(m + 1).padStart(2, '0')}`;
    idx[ym] = buckets.length;
    buckets.push({ ym, n: 0, eth: 0, tron: 0 });
    if (++m > 11) { m = 0; y++; }
  }
  return { idx, buckets };
}

// Per-chain aggregate from a first-seen map, windowed to the trailing year.
function summarize(firstSeen, chain, now) {
  const cut365 = now - WINDOW_DAYS * DAY;
  const cut30  = now - 30 * DAY;
  const events = [...firstSeen.entries()]
    .map(([address, ts]) => ({ chain, address, ts, date: new Date(ts * 1000).toISOString().slice(0, 10) }))
    .filter(e => e.ts >= cut365)
    .sort((a, b) => a.ts - b.ts);
  const total365 = events.length;
  const added30 = events.filter(e => e.ts >= cut30).length;
  return {
    events,
    added_30d: added30,
    total_365d: total365,
    baseline_30d: Math.round((total365 * 30 / WINDOW_DAYS) * 100) / 100,
  };
}

/*
 * ethSeen, tronSeen: Map(address -> first-seen unix seconds), addresses lowercase hex
 * now:     window end, unix seconds
 * asOf:    YYYY-MM-DD the file is dated
 * sources: { ethereum, tron } source strings
 * comment: the _comment line
 */
function assembleBlacklist({ ethSeen, tronSeen, now, asOf, sources, comment }) {
  const eth  = summarize(ethSeen,  'ethereum', now);
  const tron = summarize(tronSeen, 'tron',     now);

  const events = [...eth.events, ...tron.events].sort((a, b) => a.ts - b.ts);
  const total365 = eth.total_365d + tron.total_365d;
  const added30  = eth.added_30d + tron.added_30d;
  const baseline30 = Math.round((total365 * 30 / WINDOW_DAYS) * 100) / 100;

  const { idx, buckets } = monthBuckets(now);
  for (const e of events) {
    const ym = e.date.slice(0, 7);
    if (!(ym in idx)) continue;
    const b = buckets[idx[ym]];
    b.n++;
    if (e.chain === 'tron') b.tron++; else b.eth++;
  }

  const perChain = (s, extra) => ({
    ...extra,
    added_30d: s.added_30d,
    baseline_30d: s.baseline_30d,
    total_365d: s.total_365d,
  });

  return {
    _comment: comment,
    as_of: asOf,
    input_version: 'v1.1',
    transition_on: '2026-07-29',
    scope: 'ethereum+tron',
    window_days: WINDOW_DAYS,
    added_30d: added30,
    baseline_30d: baseline30,
    total_365d: total365,
    monthly: buckets,
    chains: {
      ethereum: perChain(eth, { contract: USDT_ETH, source: sources.ethereum }),
      tron: perChain(tron, { contract: USDT_TRON, source: sources.tron }),
    },
    events,
  };
}

/*
 * Which source wrote a freeze-log snapshot, read from the file's own per-chain source
 * strings. A label beside a snapshot's date must name the source that produced THAT
 * snapshot, which is not always the source the pipeline is set to today (a snapshot
 * stays until a refresh passes its gate).
 *   freeze-ledger  { kind: 'freeze-ledger', label: 'freeze-ledger v2026.11.30', tag, url }
 *   the scan       { kind: 'scan', label: 'Blockscout + TronGrid' } ('Blockscout' for a
 *                  v1 file, which predates chains{} and covered Ethereum only)
 *   neither        { kind: 'unknown', label: 'source not recorded' }
 */
const LEDGER_SOURCE = /https:\/\/github\.com\/([\w.-]+\/freeze-ledger)\/blob\/([^/\s]+)\/data\/freeze_events\.csv/;
function freezeLogSource(bl) {
  if (!bl) return null;
  if (!bl.chains) return { kind: 'scan', label: 'Blockscout' };
  const srcs = Object.values(bl.chains).map(c => String((c && c.source) || ''));
  for (const s of srcs) {
    const m = s.match(LEDGER_SOURCE);
    if (m) return { kind: 'freeze-ledger', label: `freeze-ledger ${m[2]}`, tag: m[2], url: m[0] };
  }
  if (srcs.some(s => /blockscout\.com/.test(s))) {
    return { kind: 'scan', label: srcs.some(s => /trongrid\.io/.test(s)) ? 'Blockscout + TronGrid' : 'Blockscout' };
  }
  return { kind: 'unknown', label: 'source not recorded' };
}

module.exports = {
  DAY, LOOKBACK_DAYS, WINDOW_DAYS, USDT_ETH, USDT_TRON,
  addFirstSeen, monthBuckets, summarize, assembleBlacklist, freezeLogSource,
};
