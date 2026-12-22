/*
 * llms.txt and the page's <noscript> block — what an AI reader that runs no
 * JavaScript can learn about this property.
 *
 * Why it exists: dist/index.html is an empty #root plus a script tag. A fetcher that
 * does not execute scripts sees nothing: no SRPI, no definitions, no dates, no caveats.
 * llms.txt says what the property is, how to read its headline index, what not to
 * conclude, where the data is and how old it is. The <noscript> block is the same
 * opening, built from the same two strings, for a reader that fetches the page itself.
 *
 * Nothing is typed twice. The prose is src/llms.template.txt. Every count, date, band,
 * weight, interval, tab and the "Current state" block is read from the same artifacts
 * and source files the page is built from, so a rebuild cannot leave a true sentence
 * behind as a false one:
 *
 *   - weights, bands, refresh intervals, tabs and the stablecoin list come from the
 *     page's own source (src/js/lib/constants.js, with the refresh intervals from
 *     src/js/app.js; the weights and the formula version from
 *     src/js/lib/srpi-score.js), then are cross-checked against the SRPI page and
 *     brief-core.js. If two of them disagree the build fails and says which.
 *   - the "Current state" block comes from data/*.json and the derived freezeops/xref
 *     blocks, stamped with each snapshot's OWN date, never the build date.
 *
 * Quote check. Every double-quoted sentence in the template is text the page itself
 * shows, and must still be found in the page's source (ASCII-folded, whitespace
 * collapsed, comments ignored). Reword a label or disclaimer on the page and the build
 * fails until the template catches up. This repo's build only ever runs interactively,
 * so a stale quote or a drifted constant is an error, not a warning. A surprise in the
 * DATA is different: that drops the affected line from "Current state" and warns, so a
 * snapshot refresh is never blocked by this file.
 *
 * Output is ASCII only: the host serves .txt with no charset header, so anything else
 * arrives garbled. Anything left above 0x7F after folding fails the build.
 *
 * The opening blockquote must equal this dashboard's entry in the hub site's llms
 * index (summary + " " + caveat); the hub runs its own check that compares them. Pure functions: no network and no clock of their own, so
 * the same inputs always produce the same file (scripts/verify-llms.js depends on it).
 *
 *   node scripts/lib/llms-render.js            prints llms.txt from data/ without building
 *   node scripts/lib/llms-render.js --noscript prints the <noscript> block
 */

const fs   = require('node:fs');
const path = require('node:path');
const B    = require('./brief-core.js');
const { crossReference } = require('./screening-core.js');
const { summarize: summarizeFreezeOps } = require('./freezeops-core.js');
// The live formula's version, derived from the freeze log the same way the page derives it.
const { srpiVersion, SRPI_FORMULA } = require('../../src/js/lib/srpi-score.js');

const ROOT = path.resolve(__dirname, '..', '..');

const SITE_URL = 'https://stablecoin-intel.jakepercy.com/';
const HUB_URL  = 'https://jakepercy.com/llms.txt';

// The opening blockquote of llms.txt and the first paragraph of the <noscript> block.
// Keep equal to the hub site's llms-index entry for slug "stablecoin-intel"
// (summary, then caveat).
const SUMMARY = 'Open-source blockchain intelligence on issuer freeze actions, OFAC sanctions enforcement, ransomware and the stablecoin settlement rail, with every figure derived from primary sources and re-derived by a public verification suite.';
const CAVEAT  = 'Its 0-100 regime pressure index (SRPI) is not a price prediction or a safety rating of any issuer.';

const MAX_BYTES = 10 * 1024;      // the host-wide cap for a dashboard's llms.txt
const MIN_QUOTE = 12;             // shorter quoted strings are labels, not sentences

// The build-time snapshots are dated by their own as-of; past its stale limit an item
// is history. The limits are scripts/lib/stale-limits.js, the ones the freshness check
// applies. An item with a limit of its own that differs from the default is named; any
// other item takes the default, SDN_STALE_DAYS, the limit scripts/verify-sdn.js already
// enforces on the SDN snapshot ("as_of within 45 days"); verify-llms.js fails if the two
// ever differ.
const LIMITS = require('./stale-limits.js');
const STALE_AFTER_DAYS = LIMITS.SDN_STALE_DAYS;
const STALE_RULE = (() => {
  const own = [
    ['freeze log', LIMITS.FREEZE_LOG_STALE_DAYS],
    ['SRPI history', LIMITS.HISTORY_STALE_DAYS],
    ['regulatory milestones', LIMITS.REGULATORY_STALE_DAYS],
  ].filter(([, d]) => d !== STALE_AFTER_DAYS);
  return `treat an item as stale this many days after its own date: ${[...own.map(([w, d]) => `${w} ${d}`), `anything else ${STALE_AFTER_DAYS}`].join(', ')}`;
})();

// Where the page's own text lives. A quoted sentence has to be found in one of these.
const PAGE_SOURCES = [
  'src/js/app.js',
  'src/js/model.js',
  'src/js/views/shared.js',
  'src/js/views/main.js',
  'src/js/views/more.js',
  'src/srpi.template.html',
  'src/calibration.template.html',
  'src/brief.template.html',
  'scripts/lib/brief-render.js',
  'scripts/lib/screening-core.js',
  'scripts/lib/freezeops-core.js',
  'scripts/build.js',
];

// The one sentence the Current state block quotes from code rather than from the
// template, so it gets the same check.
const INSUFFICIENT_N = 'Insufficient N (<8 resolutions) to compute meaningful per-category bias or adjust priors.';

// ── text helpers ─────────────────────────────────────────────────────────────────

// Fold typography to ASCII. Anything without a plain equivalent is left for
// assertPlain() to reject, so a stray character is a loud build error rather than a
// silent hole in a sentence.
//
// Code points are written as numbers, never as literal symbols or unicode escapes.
// The editing tools decode an escape into the raw character, and an invisible one (a
// zero-width space inside a character class) would quietly change what the class
// matches. Same approach as the fold block in JakePercy.com/scripts/build-llms.mjs.
const cp = (...codes) => String.fromCodePoint(...codes);
const oneOf = (...codes) => new RegExp('[' + cp(...codes) + ']', 'g');
const around = (...codes) => new RegExp('\\s*[' + cp(...codes) + ']\\s*', 'g');

const FOLD = [
  [oneOf(0x2018, 0x2019, 0x201A, 0x2032), "'"],
  [oneOf(0x201C, 0x201D, 0x201E, 0x2033), '"'],
  [around(0x2014, 0x2015), ' - '],
  [oneOf(0x2010, 0x2011, 0x2012, 0x2013, 0x2212), '-'],
  [oneOf(0x2026), '...'],
  [oneOf(0x2022, 0x00B7, 0x25CF, 0x25AA), '-'],
  [oneOf(0x2192), '->'],
  [oneOf(0x2190), '<-'],
  [oneOf(0x00D7), 'x'],
  [oneOf(0x2265), '>='],
  [oneOf(0x2264), '<='],
  [oneOf(0x2248), '~'],
  [oneOf(0x00B1), '+/-'],
  [oneOf(0x20AC), 'EUR '],
  [oneOf(0x00A3), 'GBP '],
  [oneOf(0x2122), ''],
  [oneOf(0x00A0, 0x2007, 0x2009, 0x200A, 0x202F), ' '],
  [oneOf(0x200B, 0x200C, 0x200D, 0xFEFF, 0xFE0F), ''],
];
const COMBINING_MARKS = new RegExp('[' + cp(0x0300) + '-' + cp(0x036F) + ']', 'g');

function ascii(s) {
  let out = String(s == null ? '' : s);
  for (const [re, to] of FOLD) out = out.replace(re, to);
  return out.normalize('NFKD').replace(COMBINING_MARKS, '');
}

const collapse = s => s.replace(/\s+/g, ' ').trim();
const fold = s => collapse(ascii(s));

function assertPlain(name, text) {
  const bad = text.match(/[^\x00-\x7F]/);
  if (bad) {
    const at = text.indexOf(bad[0]);
    throw new Error(`llms: ${name} has a non-ASCII character ${JSON.stringify(bad[0])} (U+${bad[0].codePointAt(0).toString(16)}) near "${text.slice(Math.max(0, at - 30), at + 30)}"; add it to ascii() in scripts/lib/llms-render.js`);
  }
  const open = text.match(/\{\{[^}]*\}\}/);
  if (open) throw new Error(`llms: ${name} has an unresolved placeholder ${open[0]}`);
}

const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const n0 = v => Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 });
const n1 = v => Number(v).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const pc = v => `${Number(v).toFixed(1)}%`;

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const word = n => WORDS[n] || String(n);

const list = (xs, conj = 'and') => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${conj} ${xs[xs.length - 1]}`);

function need(cond, msg) { if (!cond) throw new Error(msg); }

const readRel = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── reading the page's own source ────────────────────────────────────────────────

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: cp(0x2014), ndash: cp(0x2013), rarr: cp(0x2192), middot: cp(0x00B7), hellip: cp(0x2026), rsquo: cp(0x2019), lsquo: cp(0x2018), ldquo: cp(0x201C), rdquo: cp(0x201D) };
const decodeEntities = s => s
  .replace(/&#(\d+);/g, (_, c) => String.fromCodePoint(Number(c)))
  .replace(/&([a-z]+);/gi, (all, k) => (k in ENTITIES ? ENTITIES[k] : all));

// The page's own text, for the quote check: comments dropped (a sentence that only
// appears in a code comment is not on the page), JS string escapes undone, adjacent
// string literals joined, entities decoded. Two variants are kept, with and without
// element tags, because a sentence can be split by <em> or sit inside a JSX attribute.
let _corpus = null;
function pageCorpus() {
  if (_corpus) return _corpus;
  const variants = [];
  for (const rel of PAGE_SOURCES) {
    let t = readRel(rel)
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[\s;,{(])\/\/[^\n]*/g, '$1')
      .replace(/\\(['"`])/g, '$1')
      .replace(/(['"`])\s*\+\s*(['"`])/g, '');
    t = decodeEntities(t).replace(/\{' '\}/g, ' ');
    variants.push(t, t.replace(/<\/?[A-Za-z][^<>]*>/g, ''));
  }
  _corpus = fold(variants.join('\n'));
  return _corpus;
}

function quoteProblems(text) {
  const corpus = pageCorpus();
  const bad = [];
  for (const line of text.split('\n')) {
    // Sequential pairs on one line, so an opening quote is never matched against the
    // next closing one. Paragraphs in the template are one line each.
    for (const [, q] of line.matchAll(/"([^"\n]+)"/g)) {
      if (q.length >= MIN_QUOTE && !corpus.includes(fold(q))) bad.push(q);
    }
  }
  return bad;
}

function parseTabs(appSrc) {
  const block = appSrc.match(/const TABS = \[([\s\S]*?)\n\];/);
  need(block, 'llms: could not find the TABS list in src/js/lib/constants.js');
  const tabs = [...block[1].matchAll(/\{\s*id:\s*'([a-z]+)',\s*label:\s*'([^']+)'[^}]*?group:\s*'([a-z]+)'/g)]
    .map(m => ({ id: m[1], label: m[2], group: m[3] }));
  need(tabs.length > 0, 'llms: found no tabs in src/js/lib/constants.js');
  return tabs;
}

// SRPI_WEIGHTS as typed in the source ("0.30", not 0.3), in the order they are listed.
function parseWeights(scoreSrc) {
  const m = scoreSrc.match(/const SRPI_WEIGHTS = \{([^}]*)\};/);
  need(m, 'llms: could not find SRPI_WEIGHTS in src/js/lib/srpi-score.js');
  const w = {};
  for (const [, k, v] of m[1].matchAll(/(\w+):\s*([\d.]+)/g)) w[k] = v;
  const keys = Object.keys(w).sort().join(',');
  need(keys === 'blacklist,peg,reg,tempo',
    `llms: SRPI_WEIGHTS now has inputs [${Object.keys(w).join(', ')}]; src/llms.template.txt names tempo, peg, reg and blacklist, so update the template and parseWeights()`);
  return w;
}

// The three browser refresh intervals, in minutes, as the page schedules them.
function parseIntervals(appSrc) {
  const get = (re, what) => {
    const m = appSrc.match(re);
    need(m, `llms: could not read the ${what} refresh interval from src/js/app.js`);
    return Number(m[1]);
  };
  return {
    pegs:     get(/setInterval\(doRefresh,\s*(\d+)\s*\*\s*60\s*\*\s*1000\)/, 'CoinGecko / Federal Register'),
    congress: get(/setInterval\(refreshCongress,\s*(\d+)\s*\*\s*60_000\)/, 'Congress.gov'),
    tron:     get(/setInterval\(refreshTron,\s*(\d+)\s*\*\s*60_000\)/, 'TronGrid'),
  };
}

function parseStables(appSrc) {
  const block = appSrc.match(/const STABLES = \[([\s\S]*?)\n\];/);
  need(block, 'llms: could not find STABLES in src/js/lib/constants.js');
  const syms = [...block[1].matchAll(/sym:\s*'([A-Za-z]+)'/g)].map(m => m[1]);
  need(syms.length > 0, 'llms: found no stablecoins in src/js/lib/constants.js');
  return syms;
}

// The address types Screening accepts, as the page labels them (CHAIN_LABEL, minus the
// "unrecognized" catch-all), in the order the page lists them.
function parseScreenChains(appSrc) {
  const m = appSrc.match(/const CHAIN_LABEL = \{([^}]*)\}/);
  need(m, 'llms: could not find CHAIN_LABEL in src/js/lib/constants.js');
  const labels = [...m[1].matchAll(/(\w+):\s*'([^']+)'/g)].filter(x => x[1] !== 'other').map(x => x[2]);
  need(labels.length > 0, 'llms: found no address types in CHAIN_LABEL');
  return labels;
}

// The bills the browser asks Congress.gov about, and how many days of Tron events it reads.
function parseLiveSources() {
  const src = readRel('src/js/lib/live-sources.js');
  const bills = src.match(/const CONGRESS_BILLS = \{([^}]*)\}/);
  const days = src.match(/const floorMs = nowMs - (\d+) \* DAY_MS/);
  need(bills && days, 'llms: could not read CONGRESS_BILLS or the Tron window from src/js/lib/live-sources.js');
  return {
    bills: [...bills[1].matchAll(/(\w+):\s*'/g)].map(m => m[1].toUpperCase()),
    tronDays: days[1],
  };
}

// Band edges from brief-core.band(), the shared function the brief renders with:
// [{ word: 'Low pressure', from: 0, to: 29 }, ...]. Evaluated rather than restated, so
// a retune there moves this file with it.
function bandRanges() {
  const out = [];
  for (let s = 0; s <= 100; s++) {
    const w = B.band(s).word;
    if (out.length && out[out.length - 1].word === w) out[out.length - 1].to = s;
    else out.push({ word: w, from: s, to: s });
  }
  return out;
}

// The weights, bands and live formula version appear in three places that are edited
// by hand: constants.js and srpi-score.js (what runs), the SRPI page (what is documented) and brief-core.js
// (what the brief uses). This file states them, so it checks all three agree.
function crossCheckSrpi(appSrc, weights, ranges, liveVersion) {
  const page = readRel('src/srpi.template.html');

  const w = page.match(/weights:\s+tempo\s+([\d.]+)\s+\S+\s+peg\s+([\d.]+)\s+\S+\s+regProximity\s+([\d.]+)\s+\S+\s+blacklist\s+([\d.]+)/);
  need(w, 'llms: could not read the weights line from src/srpi.template.html');
  const fromPage = { tempo: w[1], peg: w[2], reg: w[3], blacklist: w[4] };
  for (const k of Object.keys(weights)) {
    need(Number(fromPage[k]) === Number(weights[k]),
      `llms: SRPI weight "${k}" is ${weights[k]} in src/js/lib/srpi-score.js but ${fromPage[k]} on the SRPI page (src/srpi.template.html)`);
  }

  const fn = appSrc.match(/function srpiBand\(score\) \{([\s\S]*?)\n\}/);
  need(fn, 'llms: could not find srpiBand() in src/js/lib/constants.js');
  const cuts = [...fn[1].matchAll(/score < (\d+)\)\s+return \{[^}]*word: '([^']+)'/g)].map(m => ({ cut: Number(m[1]), word: m[2] }));
  const top = fn[1].match(/\n\s*return \{[^}]*word: '([^']+)'[^}]*\};\s*$/);
  need(cuts.length === ranges.length - 1 && top, 'llms: srpiBand() in src/js/lib/constants.js no longer has the shape this file reads');
  cuts.forEach((c, i) => need(c.cut === ranges[i].to + 1 && c.word === ranges[i].word,
    `llms: the "${c.word}" band ends at ${c.cut - 1} in src/js/lib/constants.js but brief-core.band() says ${ranges[i].word} ends at ${ranges[i].to}`));
  need(top[1] === ranges[ranges.length - 1].word, 'llms: the top SRPI band is named differently in src/js/lib/constants.js and brief-core.band()');

  const range = '<strong>(\\d+)[' + cp(0x2013) + '-](\\d+)</strong>';
  const b = page.match(new RegExp('Banding:\\s*' + [range, range, range, range].join('[^<]*')));
  need(b, 'llms: could not read the Banding line from src/srpi.template.html');
  ranges.forEach((r, i) => need(Number(b[2 * i + 1]) === r.from && Number(b[2 * i + 2]) === r.to,
    `llms: the SRPI page says ${b[2 * i + 1]}-${b[2 * i + 2]} but the ${r.word} band is ${r.from}-${r.to} in the code`));

  // Rules the template states in its own words, so they cannot be quote-checked. Each
  // must still be on the SRPI page, which is where the rule lives.
  const rules = [
    [/over the inputs that have data/, 'the weighted mean is taken over the inputs that have data'],
    [/A missing OPTIONAL input \(reg \/ blacklist\) is dropped and the remaining weights\s+renormalize/, 'a missing regulatory or blacklist input is dropped and the weights renormalize'],
    [/SRPI is withheld[^\n]*only if tempo OR peg/, 'SRPI is withheld only if the tempo or peg input is down'],
    [/A build-time snapshot input past its stale limit is\s+excluded the same way/, 'a build-time snapshot past its stale limit is dropped too'],
  ];
  for (const [re, what] of rules) {
    need(re.test(page), `llms: src/llms.template.txt says ${what}, but the SRPI page (src/srpi.template.html) no longer does`);
  }

  // The documented formula version is code, not data, so a mismatch is drift.
  const v = page.match(/The formula \((v[\d.]+)\)/);
  need(v && v[1] === SRPI_FORMULA,
    `llms: the SRPI page documents formula ${v ? v[1] : '(none found)'} but src/js/lib/srpi-score.js computes ${SRPI_FORMULA}`);
  if (liveVersion && v[1] !== liveVersion) {
    console.warn(`[build] llms: the SRPI page documents formula ${v[1]} but data/blacklist.json has no chains{}, so the page stamps ${liveVersion}`);
  }
}

// ── the "Current state" block ────────────────────────────────────────────────────

const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

// Returns { text, dates } or null. Each line is built on its own: a surprise in one
// artifact drops that line and warns; it never throws, so a snapshot refresh cannot be
// blocked by this file.
function currentState(ctx, weights, liveVersion) {
  const { meta, srpiHistory, sdn, blacklist, xref, freezeops, spotlight, regulatory, calibration } = ctx;
  const lines = [];
  const dates = [];
  const add = (what, build) => {
    try {
      const r = build();
      if (r) { lines.push(r.text); dates.push(...(r.dates || [])); }
    } catch (e) {
      console.warn(`[build] llms: left "${what}" out of the current state - ${e.message}`);
    }
  };

  add('SRPI history', () => {
    const w = B.srpiWindow(srpiHistory);
    if (!w) return null;
    const last = w.points[w.points.length - 1];
    need(Number.isFinite(last.v) && last.v >= 0 && last.v <= 100 && /^\d{4}-\d{2}-\d{2}$/.test(last.d), `latest SRPI point is ${JSON.stringify({ d: last.d, v: last.v })}`);
    const inputs = word(Object.keys(weights).length);
    // recon is the point's own flag. A reconstructed point is said to be one in the same
    // sentence as its value, and is never described as today's live reading.
    const how = last.recon
      ? `it is a reconstruction (recon true) under the ${w.formula === 'v0' ? 'two-input ' : ''}${w.formula} formula, not the live ${inputs}-input ${liveVersion || 'current'} index, which only a visitor's browser computes`
      : `it was recorded live (recon false) under formula ${last.ver}, and the live index is computed in a visitor's browser`;
    return {
      dates: [last.d],
      text: `SRPI history: the latest point is ${last.d}, ${last.v} on the 0-100 scale (${B.band(last.v).word} band; the history's ${n0(w.n)} points range ${w.min}-${w.max}); ${how}.`,
    };
  });

  add('OFAC SDN snapshot', () => {
    if (!sdn) return null;
    need(Number.isFinite(sdn.total_addresses) && Number.isFinite(sdn.total_entities) && sdn.as_of, 'sdn-crypto.json lacks counts or as_of');
    return {
      dates: [sdn.as_of],
      text: `OFAC SDN snapshot: the release dated ${sdn.as_of}, with ${n0(sdn.total_addresses)} digital-currency identifiers across ${n0(sdn.total_entities)} entities; a designation made after that release is not in it.`,
    };
  });

  add('freeze log', () => {
    const fz = B.freezeChronology(blacklist);
    if (!fz) return null;
    need([fz.total365, fz.added30, fz.baseline30, fz.windowDays].every(Number.isFinite) && fz.asOf, 'blacklist.json lacks counts or as_of');
    const chains = fz.chains ? list(Object.keys(fz.chains).map(cap)) : 'Ethereum';
    const split = B.enforcementSplit(xref);
    let text = `Freeze log: ${n0(fz.total365)} freezes (addresses added to Tether's USDT blacklist on ${chains}, trailing ${fz.windowDays} days to ${fz.asOf}; additions only, removals are not tracked), ${n0(fz.added30)} of them in the final 30 days of that window against a baseline of ${n1(fz.baseline30)} per 30 days`;
    if (split) text += `, and ${n0(split.matched)} of them (${pc(split.matchedPct)}) on addresses in the SDN snapshot`;
    text += '.';
    if (freezeops && freezeops.bursts && freezeops.totals) {
      const un = freezeops.bursts.filter(b => b.attribution_kind === 'unattributed');
      text += ` The Freezes view finds ${freezeops.bursts.length} bursts holding ${freezeops.totals.events_in_bursts_pct}% of them; ${un.length} bursts (${n0(un.reduce((s, b) => s + b.n, 0))} freezes) have neither an OFAC link nor a public announcement and are left without an attribution.`;
    }
    return { dates: [fz.asOf], text };
  });

  add('case files', () => {
    const cs = B.caseChronology(spotlight);
    if (!cs.cases.length) return null;
    need(cs.asOf, 'spotlight.json lacks as_of');
    return {
      dates: [cs.asOf],
      text: `Case files: ${word(cs.cases.length)} OFAC-designated actors (${cs.cases.map(c => c.actor).join('; ')}); the page dates them ${cs.asOf}.`,
    };
  });

  add('rules', () => {
    const ms = (regulatory && regulatory.milestones) || [];
    if (!ms.length) return null;
    need(regulatory.as_of, 'regulatory.json lacks as_of');
    // key_date_label says what each date is (signed into law, a failed vote, ...).
    const parts = ms.map(m => `${m.title} ${m.status} (${m.key_date_label}, ${m.key_date}${m.countdown_to ? `; ${m.countdown_label}, ${m.countdown_to}` : ''})`);
    return {
      dates: [regulatory.as_of],
      text: `Rules, curated and checked ${regulatory.as_of}: ${parts.join('; ')}. In the browser a newer Congress.gov action replaces a curated status.`,
    };
  });

  add('calibration ledger', () => {
    const cal = B.calibrationRecord(calibration);
    if (!cal || !cal.hasRecord || cal.runningBrier == null) return null;
    need(Number.isFinite(cal.runningBrier) && Number.isFinite(cal.runningN) && cal.asOf, 'calibration.json lacks running_brier, running_n or as_of');
    const m = INSUFFICIENT_N.match(/\(<(\d+) resolutions\)/);
    const small = m && cal.runningN < Number(m[1]);
    return {
      dates: [cal.asOf],
      text: `Calibration ledger, as of ${cal.asOf}: mean Brier score ${cal.runningBrier} over n=${cal.runningN} resolved forecast${cal.runningN === 1 ? '' : 's'} (${cal.open.length} open); the score is unitless, 0 is perfect, 0.25 is a coin flip, lower is better.${small ? ` The ledger page itself says "${INSUFFICIENT_N}"` : ''}`,
    };
  });

  if (!lines.length) return null;
  const sorted = dates.slice().sort();
  const range = sorted.length && sorted[0] !== sorted[sorted.length - 1] ? `${sorted[0]} to ${sorted[sorted.length - 1]}` : (sorted[0] || 'the dates given');
  const version = meta && meta.version ? `Dashboard version ${meta.version}. ` : '';
  return {
    dates: sorted,
    text:
      `**Current state (data as of ${range}, each item dated separately; ${STALE_RULE}).** ` +
      `${version}${lines.join(' ')}`,
  };
}

// ── the <noscript> block ─────────────────────────────────────────────────────────

// Built from the same SUMMARY and CAVEAT as the blockquote of llms.txt. Inline styles,
// like the rest of the app's chrome: with scripts off nothing else styles it, and the
// global `a { color: inherit }` would otherwise hide the links.
function noscriptBlock(name) {
  const link = (href, label) => `<a href="${href}" style="color:var(--accent);text-decoration:underline">${label}</a>`;
  return [
    '<noscript>',
    '  <div style="max-width:760px;margin:0 auto;padding:24px 16px;font-family:var(--sans);font-size:14px;line-height:1.65;color:var(--text-body)">',
    `    <h1 style="font-size:20px;color:var(--text-hi);margin:0 0 12px">${esc(name)}</h1>`,
    `    <p>${esc(SUMMARY)} ${esc(CAVEAT)}</p>`,
    '    <p>This page is drawn by JavaScript, so its views and live figures are not in this HTML. How to read it: SRPI is a composite stress gauge, and higher means more regulatory and market pressure on the stablecoin system.</p>',
    `    <p>Definitions, data files, dates and limits are in ${link('llms.txt', 'llms.txt')}. Two pages need no JavaScript: ${link('srpi/', 'the SRPI methodology')} and ${link('brief/', 'the Regime Brief')}.</p>`,
    '  </div>',
    '</noscript>',
  ].join('\n');
}

// ── the contract the hub site's llms check enforces ─────────────────────────────

// Shared by the build (writer) and verify-llms.js (prover). Returns a list of problems.
function contractProblems(text, name) {
  const problems = [];
  const bytes = Buffer.byteLength(text);
  if (bytes > MAX_BYTES) problems.push(`${bytes} bytes; the cap is ${MAX_BYTES}`);
  const bad = text.match(/[^\x00-\x7F]/);
  if (bad) problems.push(`non-ASCII character ${JSON.stringify(bad[0])}`);
  if (/\{\{[^}]*\}\}/.test(text)) problems.push('unresolved {{placeholder}}');
  if (text.includes('_next/')) problems.push('contains "_next/"');

  const lines = text.split('\n');
  if (name && lines[0] !== `# ${name}`) problems.push(`first line is not "# ${name}"`);
  if (lines.filter(l => /^# /.test(l)).length !== 1) problems.push('not exactly one H1');
  if (lines.some(l => /^#{3,} /.test(l))) problems.push('a heading deeper than H2');
  const quote = lines.find(l => l.startsWith('> '));
  if (quote !== `> ${SUMMARY} ${CAVEAT}`) problems.push('opening blockquote is not "> summary caveat" from the sheet');
  if (lines.indexOf(quote) !== 2) problems.push('the blockquote is not on the third line, straight after the H1');

  let section = null;
  for (const line of lines) {
    if (line.startsWith('## ')) { section = line.slice(3); continue; }
    if (section && line.trim() && !/^- \[[^\]]+\]\([^)]+\)(: .+)?$/.test(line)) {
      problems.push(`"## ${section}" has a line that is not "- [title](url): note": ${line.slice(0, 60)}`);
    }
  }
  const links = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(m => m[1]);
  for (const url of links) {
    if (!/^(https:\/\/|mailto:)/.test(url)) problems.push(`link is not absolute https: ${url}`);
  }
  for (const url of [HUB_URL, SITE_URL]) {
    if (!links.includes(url)) problems.push(`missing required link ${url}`);
  }
  return problems;
}

// ── render ───────────────────────────────────────────────────────────────────────

/*
 * ctx: { meta, regulatory, spotlight, calibration, blacklist, srpiHistory,
 *        sdn, xref, freezeops }  — the artifacts scripts/build.js already holds.
 * Returns { text, noscript }. Throws on anything that would make the file wrong
 * (drift, a stale quote, non-ASCII, over the cap); warns and drops a line on odd data.
 */
function renderLlms(ctx) {
  const { meta, blacklist, sdn } = ctx;
  need(meta && meta.name, 'llms: meta.name is missing');
  // The page's canonical address and the one llms.txt links must be the same site.
  need(!meta.canonical_url || meta.canonical_url === SITE_URL,
    `llms: data/meta.json canonical_url is ${meta.canonical_url} but scripts/lib/llms-render.js links ${SITE_URL}`);

  // Tabs, coins, address types and bands are in constants.js; the refresh timers are in app.js.
  const appSrc = `${readRel('src/js/lib/constants.js')}\n${readRel('src/js/app.js')}`;
  const tabs = parseTabs(appSrc);
  const weights = parseWeights(readRel('src/js/lib/srpi-score.js'));
  const every = parseIntervals(appSrc);
  const stables = parseStables(appSrc);
  const screenChains = parseScreenChains(appSrc);
  const live = parseLiveSources();
  const ranges = bandRanges();
  // The formula version the page stamps on a live reading (srpiVersion, the page's own
  // derivation), not the freeze log's input_version: v1.2 changed which inputs count,
  // not the freeze-log input itself.
  const liveVersion = blacklist ? srpiVersion(blacklist) : null;
  crossCheckSrpi(appSrc, weights, ranges, liveVersion);

  // The template says "Ethereum and Tron" wherever it describes the freeze log, and calls
  // the history line a reconstruction under the older two-input v0 formula.
  if (blacklist && blacklist.chains) {
    const chains = Object.keys(blacklist.chains).sort().join(', ');
    need(chains === 'ethereum, tron', `llms: data/blacklist.json now covers ${chains}, but src/llms.template.txt says Ethereum and Tron`);
  }
  if (ctx.srpiHistory && ctx.srpiHistory.formula) {
    need(ctx.srpiHistory.formula === 'v0', `llms: data/srpi-history.json is now formula ${ctx.srpiHistory.formula}, but src/llms.template.txt calls the history line a v0 reconstruction`);
  }

  const tpl = readRel('src/llms.template.txt').replace(/\r\n/g, '\n');

  // Every view link in the template must match the page's tab bar, in order.
  const views = [...tpl.matchAll(/^- \[([^\]]+)\]\(\{\{SITE\}\}#([a-z]+)\):/gm)].map(m => `${m[2]}|${m[1]}`);
  const wanted = tabs.map(t => `${t.id}|${t.label}`);
  need(views.join(',') === wanted.join(','),
    `llms: the Views list in src/llms.template.txt does not match the tabs in src/js/lib/constants.js\n  template: ${views.join(', ')}\n  tabs:     ${wanted.join(', ')}`);

  // Quoted sentences, and any off-site link, must still be on the page.
  const stale = quoteProblems(tpl);
  need(!stale.length, `llms: src/llms.template.txt quotes ${stale.length === 1 ? 'a sentence' : 'sentences'} the page no longer says:\n${stale.map(q => `  "${q}"`).join('\n')}`);
  need(pageCorpus().includes(fold(INSUFFICIENT_N)), 'llms: the "Insufficient N" sentence is no longer in src/calibration.template.html');
  for (const [, url] of tpl.matchAll(/\]\((https:\/\/[^)\s]+)\)/g)) {
    if (url.startsWith('https://jakepercy.com/')) continue;
    need(pageCorpus().includes(url), `llms: src/llms.template.txt links ${url}, which is not in the page source`);
  }

  const fill = {
    NAME: meta.name,
    SITE: SITE_URL,
    SUMMARY,
    CAVEAT,
    BANDS: ranges.map(r => `${r.from}-${r.to} ${r.word}`).join(', '),
    INPUT_COUNT: word(Object.keys(weights).length),
    W_TEMPO: weights.tempo,
    W_PEG: weights.peg,
    W_REG: weights.reg,
    W_BLACKLIST: weights.blacklist,
    STABLES: list(stables),
    STABLE_COUNT: word(stables.length),
    SCREEN_CHAINS: list(screenChains, 'or'),
    BILLS: list(live.bills),
    TRON_DAYS: live.tronDays,
    EVERY_PEGS: `${every.pegs} minutes`,
    EVERY_CONGRESS: `${every.congress} minutes`,
    EVERY_TRON: `${every.tron} minutes`,
  };
  const state = currentState(ctx, weights, liveVersion);
  fill.CURRENT_STATE = state ? state.text : '';

  let text = tpl.replace(/\{\{([A-Z_]+)\}\}/g, (all, k) => (k in fill ? fill[k] : all));
  // Without both snapshots the build skips dist/data/screening.json, so do not link it.
  if (!(sdn && blacklist)) text = text.split('\n').filter(l => !l.includes('/data/screening.json')).join('\n');
  text = ascii(text).replace(/\n{3,}/g, '\n\n').replace(/[ \t]+$/gm, '');
  if (!text.endsWith('\n')) text += '\n';

  assertPlain('llms.txt', text);
  const problems = contractProblems(text, meta.name);
  need(!problems.length, `llms: llms.txt breaks the contract:\n  - ${problems.join('\n  - ')}`);

  const noscript = noscriptBlock(meta.name);
  assertPlain('the <noscript> block', noscript);
  return { text, noscript };
}

// The artifacts build.js holds, loaded the same way, for the CLI below and for
// scripts/verify-llms.js to re-derive the shipped file.
function loadContext() {
  const read = n => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', n), 'utf8'));
  const optional = n => { try { return read(n); } catch (_) { return null; } };
  const meta = read('meta.json');
  const spotlight = read('spotlight.json');
  const blacklist = optional('blacklist.json');
  const sdn = optional('sdn-crypto.json');
  return {
    meta,
    regulatory: read('regulatory.json'),
    spotlight,
    calibration: read('calibration.json'),
    blacklist,
    srpiHistory: optional('srpi-history.json'),
    sdn,
    xref: (sdn && blacklist) ? crossReference(sdn, blacklist, spotlight) : null,
    freezeops: (sdn && blacklist) ? summarizeFreezeOps(blacklist, sdn, optional('freeze-ops.json')) : null,
  };
}

module.exports = {
  renderLlms, loadContext, contractProblems, noscriptBlock, ascii,
  SITE_URL, HUB_URL, SUMMARY, CAVEAT, MAX_BYTES, STALE_AFTER_DAYS, STALE_RULE,
};

if (require.main === module) {
  const out = renderLlms(loadContext());
  process.stdout.write(process.argv.includes('--noscript') ? out.noscript + '\n' : out.text);
}
