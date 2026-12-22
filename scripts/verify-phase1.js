#!/usr/bin/env node
/*
 * Phase 1 data-integrity probe.
 * Runs the SAME fetch + parse + SRPI math the browser app uses, against the live
 * keyless sources, and prints the results — so we can confirm the dashboard shows
 * real, computed numbers, verified rather than assumed, without needing a browser.
 *
 *   node scripts/verify-phase1.js
 *
 * Requires Node 18+ (global fetch). No keys, no installs.
 */

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const isoDaysAgo = d => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);

const STABLES = ['tether', 'usd-coin', 'paxos-standard', 'ethena-usde', 'dai', 'first-digital-usd'];
const CG_URL =
  'https://api.coingecko.com/api/v3/simple/price?ids=' + STABLES.join(',') +
  '&vs_currencies=usd&include_market_cap=true&include_24hr_change=true&include_last_updated_at=true';

const FR_BASE = 'https://www.federalregister.gov/api/v1/documents.json';
const FR_OFAC = 'conditions[agencies][]=foreign-assets-control-office';

// Shared with the reconstruction scripts so a routine CoinGecko rate-limit retries
// instead of degrading this probe to "source unavailable" — `npm run verify` calls
// CoinGecko from three scripts in a row and the later ones start already throttled.
// A genuinely dead source still falls through to the fail-safe path below.
const { getJson } = require('./lib/srpi-core');

async function fetchPegs() {
  const j = await getJson(CG_URL);
  return STABLES.map(id => {
    const d = j[id];
    return { id, price: d?.usd ?? null, mcap: d?.usd_market_cap ?? null };
  });
}

async function fetchOfacTempo() {
  const gte = isoDaysAgo(730);
  const urlDates  = `${FR_BASE}?${FR_OFAC}&order=oldest&per_page=1000&conditions[publication_date][gte]=${gte}&fields[]=publication_date`;
  const urlCrypto = `${FR_BASE}?${FR_OFAC}&conditions[term]=${encodeURIComponent('digital currency')}&order=newest&per_page=12&fields[]=publication_date`;

  const [dRes, cRes] = await Promise.allSettled([getJson(urlDates), getJson(urlCrypto)]);
  if (dRes.status !== 'fulfilled') throw new Error('FR dates failed');

  const dates = (dRes.value.results || []).map(x => x.publication_date).filter(Boolean);

  const buckets = [], idx = {};
  const start = new Date(gte + 'T00:00:00Z'), now = new Date();
  let y = start.getUTCFullYear(), m = start.getUTCMonth();
  while (y < now.getUTCFullYear() || (y === now.getUTCFullYear() && m <= now.getUTCMonth())) {
    const ym = `${y}-${String(m + 1).padStart(2, '0')}`;
    idx[ym] = buckets.length; buckets.push({ ym, n: 0 });
    if (++m > 11) { m = 0; y++; }
  }
  for (const ds of dates) { const ym = ds.slice(0, 7); if (ym in idx) buckets[idx[ym]].n++; }

  const total24m   = dates.length;
  const cutoff90   = isoDaysAgo(90);
  const count90    = dates.filter(ds => ds >= cutoff90).length;
  const windowDays = Math.max(1, Math.round((now - start) / 86_400_000));
  const baseline90 = total24m * 90 / windowDays;
  const cryptoCount = cRes.status === 'fulfilled' ? (cRes.value.count ?? null) : null;

  return { monthly: buckets, total24m, count90, baseline90, cryptoCount };
}

function computeSrpi(pegs, ofac) {
  if (!pegs || !ofac || !ofac.baseline90) return null;
  const tempoScore = clamp(50 * (ofac.count90 / ofac.baseline90), 0, 100);
  let maxDevBps = 0;
  for (const r of pegs) {
    if ((r.id === 'tether' || r.id === 'usd-coin') && r.price != null) {
      maxDevBps = Math.max(maxDevBps, Math.abs(r.price - 1) * 10000);
    }
  }
  const pegScore = clamp(100 * (maxDevBps / 50), 0, 100);
  return {
    score: Math.round(0.5 * tempoScore + 0.5 * pegScore),
    tempoScore: Math.round(tempoScore), pegScore: Math.round(pegScore),
    maxDevBps: Math.round(maxDevBps),
  };
}

(async () => {
  console.log('— Phase 1 data-integrity probe —\n');

  const [pegRes, ofacRes] = await Promise.allSettled([fetchPegs(), fetchOfacTempo()]);

  if (pegRes.status === 'fulfilled') {
    console.log('CoinGecko (live peg + market cap):');
    for (const p of pegRes.value) {
      const dev = p.price == null ? '   —  ' : ((p.price - 1) * 10000).toFixed(0).padStart(4) + 'bps';
      const mc  = p.mcap == null ? '—' : '$' + (p.mcap / 1e9).toFixed(2) + 'B';
      console.log(`   ${p.id.padEnd(18)} $${(p.price ?? 0).toFixed(4)}  dev ${dev}  mcap ${mc}`);
    }
  } else console.log('CoinGecko FAILED:', pegRes.reason?.message);

  console.log('');
  if (ofacRes.status === 'fulfilled') {
    const o = ofacRes.value;
    const nonZero = o.monthly.filter(b => b.n > 0).length;
    console.log('Federal Register (OFAC tempo):');
    console.log(`   total docs (24mo): ${o.total24m}`);
    console.log(`   last 90d:          ${o.count90}`);
    console.log(`   baseline 90d:      ${o.baseline90.toFixed(1)}`);
    console.log(`   crypto-related:    ${o.cryptoCount}`);
    console.log(`   monthly buckets:   ${o.monthly.length} (${nonZero} non-zero)`);
    console.log(`   last 3 months:     ${o.monthly.slice(-3).map(b => `${b.ym}=${b.n}`).join('  ')}`);
  } else console.log('Federal Register FAILED:', ofacRes.reason?.message);

  console.log('');
  const pegs = pegRes.status === 'fulfilled' ? pegRes.value : null;
  const ofac = ofacRes.status === 'fulfilled' ? ofacRes.value : null;
  const srpi = computeSrpi(pegs, ofac);
  if (srpi) {
    console.log('SRPI v0 (computed from the two live inputs):');
    console.log(`   tempoScore ${srpi.tempoScore}  ·  pegScore ${srpi.pegScore} (maxDev ${srpi.maxDevBps}bps)`);
    console.log(`   SRPI = round(0.5·${srpi.tempoScore} + 0.5·${srpi.pegScore}) = ${srpi.score} / 100`);
    const band = srpi.score < 30 ? 'Low pressure' : srpi.score < 60 ? 'Moderate' : srpi.score < 80 ? 'Elevated' : 'High pressure';
    console.log(`   band: ${band}`);
    console.log('\nPASS — every figure above is live-fetched and reproducible from the formula.');
  } else {
    console.log('SRPI withheld (an input source was unavailable) — correct fail-safe behavior.');
  }
})().catch(e => { console.error('probe error:', e); process.exit(1); });
