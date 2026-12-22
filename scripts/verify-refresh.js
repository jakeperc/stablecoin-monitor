#!/usr/bin/env node
/*
 * verify-refresh.js — the verification suite as the data refresh runs it.
 *
 *   node scripts/verify-refresh.js
 *
 * `npm run verify` is strict: any non-zero exit stops it. A refresh needs one
 * distinction that chain cannot make: "the data is wrong" against "an outside service
 * did not answer". The probes report it in their exit code:
 *
 *   0  passed
 *   1  the data or the code failed a check   -> blocks the commit
 *   2  a live source could not be reached    -> warning; the offline checks still passed
 *
 * verify-spotlight is advisory here, whatever its exit code: it re-reads the curated
 * cases in data/spotlight.json, a file the refresh never writes, so its result says
 * nothing about the files about to be committed. It still blocks in `npm run verify`.
 *
 * Every probe runs even after a failure, one at a time (several share CoinGecko's and
 * TronGrid's keyless limits). Exit 1 if any probe blocks, otherwise 0.
 */

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const UNAVAILABLE = 2;
const PROBES = [
  { name: 'verify-live-sources' },
  { name: 'verify-phase1' },
  { name: 'verify-spotlight', advisory: true },
  { name: 'verify-sdn' },
  { name: 'verify-history' },
  { name: 'verify-freezeops' },
];

// 'pass' | 'warn' | 'block'. Anything unexpected (a crash, a signal) blocks.
function verdict(probe, code) {
  if (code === 0) return 'pass';
  if (probe.advisory || code === UNAVAILABLE) return 'warn';
  return 'block';
}

function runProbe(probe) {
  const r = spawnSync(process.execPath, [path.join(__dirname, `${probe.name}.js`)], { stdio: 'inherit' });
  return r.status == null ? 1 : r.status;
}

function runAll(probes = PROBES, run = runProbe) {
  return probes.map(p => { const code = run(p); return { name: p.name, code, verdict: verdict(p, code) }; });
}

module.exports = { PROBES, UNAVAILABLE, verdict, runAll };

if (require.main === module) {
  const results = runAll();
  console.log('\n[verify-refresh] summary');
  for (const r of results) console.log(`  ${r.verdict.toUpperCase().padEnd(5)}  ${r.name} (exit ${r.code})`);
  for (const r of results.filter(x => x.verdict === 'warn')) {
    console.log(`::warning::${r.name} did not complete (exit ${r.code}): ${r.code === UNAVAILABLE ? 'a live source was unavailable' : 'advisory check, unrelated to the refreshed files'}. The refresh continues.`);
  }
  const blocked = results.filter(r => r.verdict === 'block');
  if (blocked.length) {
    console.error(`::error::${blocked.map(r => r.name).join(', ')} failed; nothing is committed.`);
    process.exit(1);
  }
}
