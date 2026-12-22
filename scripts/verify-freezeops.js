#!/usr/bin/env node
/*
 * verify-freezeops.js — the prover for the freeze-action detector.
 *
 * scripts/build.js derives the burst block from data/blacklist.json via
 * scripts/lib/freezeops-core.js and injects it into the page. This script
 * re-derives it from the same primary artifact and asserts the shipped copy is
 * byte-identical, then checks the curated attribution layer cannot overclaim.
 *
 * Offline and exact — no network, no clock, no tolerance. The detector is pure
 * arithmetic over an artifact on disk, so there is no honest reason for a
 * re-derivation to differ by anything at all.
 *
 * What this actually protects against:
 *   - a burst figure on the page that no longer follows from the freeze log
 *   - an attribution naming an action for a window where no burst exists
 *   - an attribution without a primary source behind it
 *   - a burst quietly labelled OFAC-driven on a coincidental single match
 *   - unattributed bursts being dropped so the page looks tidier than the data
 *
 * Requires Node 18+. No keys, no installs.
 */

const fs   = require('node:fs');
const path = require('node:path');
const { summarize, DEFAULTS } = require('./lib/freezeops-core.js');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const DIST = path.join(ROOT, 'dist');

let failures = 0;
const ok   = m => console.log(`  PASS  ${m}`);
const fail = m => { failures++; console.error(`  FAIL  ${m}`); };
const check = (cond, m) => (cond ? ok(m) : fail(m));

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

console.log('verify-freezeops — re-deriving freeze bursts from data/blacklist.json\n');

const blacklist = readJson(path.join(DATA, 'blacklist.json'));
const sdn       = readJson(path.join(DATA, 'sdn-crypto.json'));
const freezeOps = readJson(path.join(DATA, 'freeze-ops.json'));

if (!blacklist || !sdn) {
  console.log('  SKIP  blacklist.json or sdn-crypto.json absent — nothing to verify');
  process.exit(0);
}
if (!Array.isArray(blacklist.events) || !blacklist.events.length) {
  console.error('  FAIL  blacklist.json has no events[] — the burst block cannot be re-derived');
  process.exit(1);
}

// ---------------------------------------------------------------- re-derivation
const derived = summarize(blacklist, sdn, freezeOps);

console.log(`inputs: ${blacklist.events.length} freeze events · ${sdn.total_addresses} SDN addresses · as of ${blacklist.as_of}`);
console.log(`derived: ${derived.bursts.length} bursts · ${derived.observed_attributed} OFAC-driven · ${derived.assessed_attributed} assessed · ${derived.unattributed} unattributed\n`);

console.log('shipped-artifact agreement');
// The page's copy lives inside dist/index.html as window.__DATA__. Pull it back out
// and compare rather than trusting that the build did what it said.
const indexHtml = fs.existsSync(path.join(DIST, 'index.html'))
  ? fs.readFileSync(path.join(DIST, 'index.html'), 'utf8')
  : null;

if (!indexHtml) {
  console.log('  SKIP  dist/index.html absent — run `npm run build` first');
} else {
  const m = indexHtml.match(/window\.__DATA__ = (\{[\s\S]*?\});<\/script>/);
  if (!m) {
    fail('could not extract window.__DATA__ from dist/index.html');
  } else {
    let shipped = null;
    try { shipped = JSON.parse(m[1]).freezeops; } catch (e) { fail(`window.__DATA__ did not parse: ${e.message}`); }
    if (shipped === null || shipped === undefined) {
      fail('dist/index.html ships no freezeops block, but blacklist + sdn are both present');
    } else {
      check(
        JSON.stringify(shipped) === JSON.stringify(derived),
        'shipped freezeops block byte-equals a fresh re-derivation'
      );
    }
  }
}

// ------------------------------------------------------------------- invariants
console.log('\nderivation invariants');

const totalEvents = derived.series.reduce((s, r) => s + r.n, 0);
check(totalEvents === blacklist.events.length,
  `daily series accounts for every event (${totalEvents} = ${blacklist.events.length})`);

check(derived.totals.sdn_matched + derived.totals.sdn_unmatched === derived.totals.events,
  `SDN matched + unmatched = total (${derived.totals.sdn_matched} + ${derived.totals.sdn_unmatched} = ${derived.totals.events})`);

const burstSum = derived.bursts.reduce((s, b) => s + b.n, 0);
check(burstSum === derived.totals.events_in_bursts,
  `burst event counts sum to the reported total (${burstSum})`);

check(derived.bursts.every(b => b.n >= derived.params.minBurst),
  `every burst clears minBurst=${derived.params.minBurst}`);

check(derived.bursts.every(b => b.evm + b.tron === b.n),
  'per-burst chain split sums to the burst total');

check(derived.bursts.every(b => b.sdn_matched + b.sdn_unmatched === b.n),
  'per-burst SDN split sums to the burst total');

check(derived.bursts.every(b => b.start <= b.end),
  'every burst window is chronologically ordered');

// Bursts must not overlap — an overlap would mean one action double-counted.
const sorted = [...derived.bursts].sort((a, b) => a.start.localeCompare(b.start));
check(sorted.every((b, i) => i === 0 || sorted[i - 1].end < b.start),
  'burst windows are disjoint');

// Determinism: same inputs, same output, every time.
check(JSON.stringify(summarize(blacklist, sdn, freezeOps)) === JSON.stringify(derived),
  'detection is deterministic across repeated runs');

// ------------------------------------------------- attribution cannot overclaim
console.log('\nattribution discipline');

check(derived.orphaned_attributions.length === 0,
  derived.orphaned_attributions.length
    ? `curated attribution matches no detected burst: ${derived.orphaned_attributions.map(o => `${o.operation} (${o.window_start}..${o.window_end})`).join(', ')}`
    : 'every curated attribution window matches a detected burst');

const curated = (freezeOps && freezeOps.attributions) || [];
check(curated.every(a => a.announcement_url && /^https?:\/\//.test(a.announcement_url)),
  `every curated attribution carries a primary-source URL (${curated.length} entr${curated.length === 1 ? 'y' : 'ies'})`);

check(derived.bursts.every(b => !b.attribution || (b.attribution.addresses > 0 && b.attribution.addresses <= b.n)),
  'every curated attribution says how many of the burst\'s freezes it accounts for');

check(curated.every(a => a.confidence && a.basis && a.alternative),
  'every curated attribution states confidence, basis and an alternative hypothesis');

// An OBSERVED label must be earned by the SDN join, not by a lone coincidental hit.
const observed = derived.bursts.filter(b => b.attribution_kind === 'observed');
check(
  observed.every(b => b.sdn_matched >= derived.params.attribMinAddresses
                   && b.sdn_matched / b.n >= derived.params.attribMinShare),
  `every OFAC-driven label clears attribMinAddresses=${derived.params.attribMinAddresses} and attribMinShare=${derived.params.attribMinShare}`
);
check(observed.every(b => b.sdn_entities.length > 0),
  'every OFAC-driven burst names at least one designated entity');

// The honest majority must survive to the page.
check(derived.unattributed === derived.bursts.filter(b => b.attribution_kind === 'unattributed').length,
  `unattributed bursts are reported, not dropped (${derived.unattributed} of ${derived.bursts.length})`);

check(derived.observed_attributed + derived.assessed_attributed + derived.unattributed === derived.bursts.length,
  'every burst carries exactly one attribution kind');

// ------------------------------------------------------------------ sensitivity
console.log('\nparameter disclosure');

check(derived.sensitivity.length >= 3,
  `sensitivity grid published across ${derived.sensitivity.length} parameter settings`);

check(derived.sensitivity.some(s => JSON.stringify(s.params) === JSON.stringify(DEFAULTS)),
  'the shipped default parameters appear in the published sensitivity grid');

const stable = derived.bursts.filter(b => b.stable);
check(derived.stable_bursts === stable.length,
  `parameter-stable burst count agrees with the per-burst flags (${stable.length})`);

console.log(`\n  note  ${stable.length} of ${derived.bursts.length} bursts survive every parameter setting; ` +
            `${derived.totals.sdn_matched_pct}% of all freezes in the window are SDN-matched`);

// ------------------------------------------------------------------------ done
console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} — ${failures} failure${failures === 1 ? '' : 's'}`);
process.exit(failures === 0 ? 0 : 1);
