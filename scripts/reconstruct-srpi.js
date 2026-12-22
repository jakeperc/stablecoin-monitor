#!/usr/bin/env node
/*
 * SRPI history reconstruction — genuine v0 series from primary sources (KEYLESS).
 *
 *   node scripts/reconstruct-srpi.js
 *
 * The "90-day history" sparkline used to live only in each visitor's localStorage
 * (one point per visit), so every new visitor saw "collecting — 1 day". This
 * rebuilds a REAL daily v0 series by applying the exact published v0 formula to
 * real historical inputs — nothing interpolated or invented, every point
 * independently re-derivable (see scripts/verify-history.js).
 *
 * The formula and its inputs live in scripts/lib/srpi-core.js and are SHARED with
 * the verifier, so the writer and the prover cannot drift apart.
 *
 * Caveat (disclosed on /srpi): reconstructed peg marks are CoinGecko 00:00 UTC
 * daily marks, not the intraday max the live reading uses. Reconstructed points
 * carry recon:true and ver:"v0" and sit BEFORE the v1 marker — never back-revised.
 *
 * The current UTC day is deliberately EXCLUDED: it has no settled 00:00 mark yet,
 * and the live app appends the current reading itself. Writing an unsettled day
 * here is what made the artifact change between runs.
 *
 * Output: data/srpi-history.json
 *   { as_of, formula:"v0", days, points:[{ d, v, ver:"v0", recon:true }] }
 *
 * Writes to .staging/srpi-history.json, never to data/: scripts/refresh-data.js
 * runs this, then the live drift check (scripts/lib/history-check.js), and only
 * then replaces data/srpi-history.json.
 *
 *   node scripts/reconstruct-srpi.js [--out <path>]
 *
 * Requires Node 18+ (global fetch). No keys, no installs.
 */

const fs   = require('node:fs');
const path = require('node:path');
const { DAY, iso, fetchOfacDates, fetchDailyPrices, scoreFor } = require('./lib/srpi-core');

const ROOT = path.resolve(__dirname, '..');
const outArg = process.argv.indexOf('--out');
const OUT = path.resolve(outArg > 0 ? process.argv[outArg + 1] : path.join(ROOT, '.staging', 'srpi-history.json'));
const OUT_DAYS = 90;                 // sparkline length

const log = (...a) => console.log('[reconstruct]', ...a);

(async () => {
  log('fetching OFAC date list + daily USDT/USDC prices (keyless)…');
  // Sequential, not Promise.all: two concurrent CoinGecko calls on the keyless tier
  // are what tripped the rate limiter and produced degraded responses.
  const dates = await fetchOfacDates(OUT_DAYS);
  const usdt  = await fetchDailyPrices('tether');
  const usdc  = await fetchDailyPrices('usd-coin');
  log(`OFAC docs in window: ${dates.length} · USDT days: ${usdt.size} · USDC days: ${usdc.size}`);

  const points = [];
  const gaps = [];
  const todayMidnight = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z').getTime();
  // start at i = OUT_DAYS (not OUT_DAYS-1) and stop at i = 1: the current UTC day is unsettled
  for (let i = OUT_DAYS; i >= 1; i--) {
    const dayMs = todayMidnight - i * DAY;
    const s = scoreFor(dayMs, dates, usdt, usdc);
    if (!s) { gaps.push(iso(dayMs)); continue; } // honest gap — never fabricate a missing day
    // `in` records the primary-source inputs behind this value. It is what makes the
    // point re-derivable after CoinGecko re-states its own history, and it is stripped
    // from the browser payload at build time (the page only needs d/v).
    points.push({ d: s.date, v: s.v, ver: 'v0', recon: true, in: s.in });
  }
  if (!points.length) throw new Error('no reconstructable days — refusing to write an empty artifact');

  const out = {
    _comment: 'Reconstructed v0 SRPI history from primary sources (CoinGecko 00:00 UTC daily USDT/USDC marks + date-bounded OFAC Federal Register counts), via the exact published v0 formula in scripts/lib/srpi-core.js. recon:true points are re-derivable (scripts/verify-history.js) and predate the v1 marker. The current UTC day is excluded until its 00:00 mark settles. Not back-revised.',
    as_of: new Date().toISOString().slice(0, 10),
    formula: 'v0',
    days: OUT_DAYS,
    points,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');

  const vals = points.map(p => p.v);
  log(`reconstructed ${points.length} daily points · SRPI range ${Math.min(...vals)}–${Math.max(...vals)} · latest ${vals[vals.length - 1]} (${points[points.length - 1].d})`);
  if (gaps.length) log(`gaps (no settled input): ${gaps.length} — ${gaps.slice(0, 5).join(', ')}${gaps.length > 5 ? '…' : ''}`);
  log(`wrote ${path.relative(ROOT, OUT)}`);
})().catch(e => { console.error('[reconstruct] FAILED — no artifact written:', e.message); process.exit(1); });
