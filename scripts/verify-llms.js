#!/usr/bin/env node
/*
 * verify-llms.js — the must-exist gate for the files AI readers get.
 *
 * scripts/build.js writes dist/llms.txt and injects a <noscript> block and a head link
 * into dist/index.html, all from scripts/lib/llms-render.js. This script checks the
 * SHIPPED copies, not the generator's say-so:
 *
 *   - dist/llms.txt exists and meets the contract the hub site's llms check enforces
 *     (ASCII, under 10 KB, shape, absolute links, hub + dashboard link)
 *   - every link into this site lands on a file in dist/
 *   - dist/llms.txt byte-equals a fresh render from data/ and src/. That is the proof
 *     the stamped "Current state" block still follows from the artifacts; if it fails,
 *     dist/ is stale and needs a rebuild before it is uploaded
 *   - dist/index.html carries the head link and the <noscript> block exactly as
 *     rendered, with the block ahead of #root, one <noscript>, and no <base> tag that
 *     would change how the relative href resolves
 *   - dist/data/screening.json has the keys llms.txt says it has, and the note it quotes
 *   - the staleness rule in llms.txt is still the one verify-sdn.js enforces
 *
 * Offline and exact: no network, no clock. Run after `npm run build` (npm test does).
 *
 *   node scripts/verify-llms.js
 */

const fs   = require('node:fs');
const path = require('node:path');
const L = require('./lib/llms-render.js');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

let failures = 0;
const ok   = m => console.log(`  PASS  ${m}`);
const fail = m => { failures++; console.error(`  FAIL  ${m}`); };
const warn = m => console.warn(`  warn  ${m}`);
const check = (cond, m, detail) => (cond ? ok(m) : fail(detail ? `${m} - ${detail}` : m));

const read = rel => fs.readFileSync(path.join(DIST, rel), 'utf8');
const has = rel => fs.existsSync(path.join(DIST, rel));

console.log('verify-llms - checking dist/llms.txt and the page surfaces that point to it\n');

if (!has('llms.txt') || !has('index.html')) {
  console.error('  FAIL  dist/llms.txt or dist/index.html is missing - run `npm run build` first');
  process.exit(1);
}

const text = read('llms.txt');
const html = read('index.html');
const bytes = Buffer.byteLength(text);

// ── the file itself ─────────────────────────────────────────────────────────────
console.log('dist/llms.txt');
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'meta.json'), 'utf8'));
const problems = L.contractProblems(text, meta.name);
check(problems.length === 0, `meets the llms.txt contract (${bytes} of ${L.MAX_BYTES} bytes)`, problems.join('; '));
if (bytes > L.MAX_BYTES * 0.97) warn(`${bytes} bytes is within 3% of the ${L.MAX_BYTES}-byte cap; a longer case list or a new milestone could tip the next build over it`);

// Every link into this site must land on a file that dist/ actually holds.
const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(m => m[1]).filter(u => u.startsWith(L.SITE_URL));
const dead = links.filter(u => {
  const rel = u.slice(L.SITE_URL.length).split(/[?#]/)[0];
  const file = rel === '' ? 'index.html' : rel.endsWith('/') ? `${rel}index.html` : rel;
  return !has(file);
});
check(links.length > 0 && dead.length === 0, `${links.length} links into this site all resolve to files in dist/`, dead.join(', '));

// ── fresh re-derivation ─────────────────────────────────────────────────────────
console.log('\nshipped copies against a fresh render');
let fresh = null;
try {
  fresh = L.renderLlms(L.loadContext());
} catch (e) {
  fail(`could not re-render from data/ and src/ - ${e.message}`);
}
if (fresh) {
  check(fresh.text === text, 'dist/llms.txt byte-equals a fresh render', 'stale dist - rebuild before upload');

  const flat = s => s.replace(/\r\n/g, '\n').split('\n').map(l => l.trim()).join('\n');
  const m = html.match(/<noscript>[\s\S]*?<\/noscript>/);
  check(m && flat(m[0]) === flat(fresh.noscript), 'dist/index.html carries the <noscript> block exactly as rendered');
}

// ── the page surfaces ───────────────────────────────────────────────────────────
console.log('\ndist/index.html');
check(/<link rel="alternate" type="text\/markdown" href="llms\.txt" title="llms\.txt"/.test(html), 'head link to llms.txt is present');
check(!/<base[\s>]/i.test(html), 'no <base> tag, so the relative href resolves to this folder');
check((html.match(/<noscript/g) || []).length === 1, 'exactly one <noscript> block');
check(html.indexOf('<noscript>') > html.indexOf('<body>') && html.indexOf('<noscript>') < html.indexOf('<div id="root">'),
  '<noscript> sits in <body>, ahead of #root');
check(!html.includes('NOSCRIPT_INJECT'), 'no unreplaced injection marker');
check(/<noscript>[\s\S]*href="llms\.txt"[\s\S]*<\/noscript>/.test(html), 'the <noscript> block links llms.txt');

// The Data section names srpi_history as a key of the inline payload.
let payload = null;
const pm = html.match(/window\.__DATA__ = (\{[\s\S]*?\});<\/script>/);
try { payload = pm && JSON.parse(pm[1]); } catch (e) { fail(`window.__DATA__ did not parse: ${e.message}`); }
check(payload && Array.isArray(payload.srpi_history), 'window.__DATA__ has the srpi_history series llms.txt points to');
check(has('calibration/index.html') && /window\.__CALIBRATION__ = \{/.test(read('calibration/index.html')),
  'the calibration page carries its ledger inline as window.__CALIBRATION__');

// ── the one public data file ────────────────────────────────────────────────────
console.log('\ndist/data/screening.json');
if (text.includes('/data/screening.json')) {
  if (!has('data/screening.json')) {
    fail('llms.txt links data/screening.json but dist/ does not hold it');
  } else {
    const s = JSON.parse(read('data/screening.json'));
    const keys = (o, ks) => !!o && ks.every(k => k in o);
    check(keys(s, ['version', 'generated_at', 'sdn', 'freeze_log', 'xref']), 'top-level keys: version, generated_at, sdn, freeze_log, xref');
    check(keys(s.sdn, ['as_of', 'source', 'addresses']), 'sdn has as_of, source, addresses');
    check(keys(s.freeze_log, ['as_of', 'window_days', 'chains', 'note', 'events']), 'freeze_log has as_of, window_days, chains, note, events');
    const ev = s.freeze_log && s.freeze_log.events && s.freeze_log.events[0];
    check(keys(ev, ['a', 'chain', 'date']), 'a freeze_log event is {a, chain, date}');
    // llms.txt says "chain is evm, tron, btc, xmr or other"; events are only evm or tron.
    const NS = new Set(['evm', 'tron', 'btc', 'xmr', 'other']);
    const addrs = (s.sdn && s.sdn.addresses) || [];
    check(addrs.length > 0 && keys(addrs[0], ['a', 'chain', 'matches']) && addrs.every(x => NS.has(x.chain)),
      'sdn.addresses[] entries are {a, chain, matches[]} with chain evm, tron, btc, xmr or other');
    check(((s.freeze_log && s.freeze_log.events) || []).every(e => e.chain === 'evm' || e.chain === 'tron'),
      'freeze_log events carry chain evm or tron');
    check(s.freeze_log && L.ascii(s.freeze_log.note) === 'AddedBlackList only - removals not tracked' && text.includes(`"${L.ascii(s.freeze_log.note)}"`),
      'the freeze_log note llms.txt quotes is the one in the file');
  }
} else {
  warn('llms.txt does not link data/screening.json (sdn-crypto.json or blacklist.json absent at build)');
}

// ── the staleness rule ──────────────────────────────────────────────────────────
console.log('\nstaleness rule');
const sdnCheck = fs.readFileSync(path.join(__dirname, 'verify-sdn.js'), 'utf8').match(/ageDays <= (\d+)/);
if (!sdnCheck) {
  warn('could not read the SDN age limit from scripts/verify-sdn.js to compare');
} else {
  check(Number(sdnCheck[1]) === L.STALE_AFTER_DAYS, `llms.txt stale-after (${L.STALE_AFTER_DAYS} days) equals the SDN age limit in verify-sdn.js (${sdnCheck[1]})`);
}
check(text.includes(L.STALE_RULE) || !text.includes('**Current state'),
  `the Current state heading states the staleness rule ("${L.STALE_RULE}")`);
// The rule is built from scripts/lib/stale-limits.js. Check the numbers it states are
// those limits, read independently, so a change there cannot leave llms.txt behind.
const SL = require('./lib/stale-limits.js');
const ruleNum = what => { const m = L.STALE_RULE.match(new RegExp(`${what} (\\d+)`)); return m ? Number(m[1]) : null; };
const stated = {
  freeze_log: ruleNum('freeze log') ?? ruleNum('anything else'),
  srpi_history: ruleNum('SRPI history') ?? ruleNum('anything else'),
  regulatory: ruleNum('regulatory milestones') ?? ruleNum('anything else'),
  sdn: ruleNum('anything else'),
};
check(stated.freeze_log === SL.FREEZE_LOG_STALE_DAYS && stated.srpi_history === SL.HISTORY_STALE_DAYS
  && stated.regulatory === SL.REGULATORY_STALE_DAYS && stated.sdn === SL.SDN_STALE_DAYS,
  `the staleness rule states the limits in stale-limits.js (freeze log ${SL.FREEZE_LOG_STALE_DAYS}, SRPI history ${SL.HISTORY_STALE_DAYS}, regulatory ${SL.REGULATORY_STALE_DAYS}, SDN ${SL.SDN_STALE_DAYS})`,
  JSON.stringify(stated));

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} - ${failures} failure${failures === 1 ? '' : 's'}`);
process.exit(failures === 0 ? 0 : 1);
