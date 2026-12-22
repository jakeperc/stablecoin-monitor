#!/usr/bin/env node
/*
 * Reconstruction integrity probe — proves data/srpi-history.json is re-derivable.
 *
 *   node scripts/verify-history.js [path]     default data/srpi-history.json
 *
 * Two checks, deliberately separated, because they answer different questions:
 *
 *   1. FORMULA (hard, offline, exact, every point)
 *      Re-derives each stored score from the inputs recorded beside it using the
 *      shared v0 implementation. No network, no tolerance: a mismatch means the
 *      artifact does not match the published formula, which is a real defect.
 *
 *   2. SOURCE DRIFT (reported, live, sampled)
 *      Re-fetches the primary sources today and compares them to the inputs that
 *      were recorded when the artifact was built. CoinGecko's keyless endpoint
 *      re-states past 00:00 UTC marks by a basis point or two on its own refresh
 *      cycle, so small drift here is expected and disclosed on /srpi — it is not a
 *      defect in our data. Pervasive, large drift IS a signal that the artifact was
 *      built from a throttled or degraded fetch, so that still fails the gate.
 *
 * Why it works this way: this probe used to re-fetch one day and compare it to the
 * stored score with a ±1 tolerance. A rate-limited CoinGecko response had left 68 of
 * 90 stored points wrong while that single sampled day still landed inside tolerance,
 * so the gate passed on a bad artifact. Checking the formula offline against recorded
 * inputs makes the artifact self-verifying; sampling live sources separately catches
 * the bad-fetch case without failing on upstream revisions we do not control.
 *
 * The checks themselves live in scripts/lib/history-check.js, shared with the gate in
 * scripts/refresh-data.js that a fresh reconstruction must pass before it replaces
 * data/srpi-history.json.
 *
 * Exit codes: 0 pass · 1 the artifact failed a check · 2 the live sources were unavailable
 * (the offline formula check passed).
 *
 * Requires Node 18+. No keys.
 */

const fs   = require('node:fs');
const path = require('node:path');
const { formulaCheck, driftCheck } = require('./lib/history-check');

const FILE = path.resolve(process.argv[2] || path.join(__dirname, '..', 'data', 'srpi-history.json'));

(async () => {
  console.log('— SRPI reconstruction probe —\n');
  const hist = JSON.parse(fs.readFileSync(FILE, 'utf8'));

  // ── 1. Formula check: offline, exact, every point ──────────────────────────
  const f = formulaCheck(hist);
  for (const m of f.mismatches) console.error(`   ${m.d}  stored=${m.stored}  from recorded inputs=${m.derived}  MISMATCH`);
  if (!f.ok) {
    console.error(`FAIL — ${f.reason}${f.missingInputs ? '; re-run scripts/reconstruct-srpi.js' : ''}.`);
    process.exit(1);
  }
  console.log(`formula:  ${f.n}/${f.n} points re-derive EXACTLY from their recorded primary-source inputs (offline, no tolerance).`);

  // ── 2. Drift check: live, sampled ─────────────────────────────────────────
  console.log('\ndrift:    re-fetching primary sources for the sampled days…\n');
  const d = await driftCheck(hist);
  for (const l of d.lines) console.log(l);
  console.log('');
  if (d.unavailable) {
    console.error(`UNAVAILABLE — ${d.reason}. The formula check above passed.`);
    process.exit(2);
  }
  if (!d.ok) {
    console.error(`FAIL — ${d.reason}. Re-run scripts/reconstruct-srpi.js.`);
    process.exit(1);
  }
  console.log(
    `PASS — formula exact on all ${f.n} points; ` +
    `live sources agree on ${d.checked - d.over}/${d.checked} sampled days (median Δ=${d.median}, ` +
    `${d.over} within known CoinGecko historical-revision noise).`
  );
})().catch(e => { console.error('probe error:', e.message); process.exit(1); });
