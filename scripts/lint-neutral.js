#!/usr/bin/env node
/*
 * lint-neutral.js — issuer-neutrality check over everything a reader can see.
 *
 * The property reports on token issuers (Tether, Circle, Paxos and others). It states
 * what the data shows and does not rank issuers, imply blame, or attach a caveat to one
 * issuer that it leaves off another. This check holds that line in code: a sentence that
 * names an issuer or its token AND uses comparison or loaded wording fails the build,
 * unless an entry in scripts/lint-neutral.allow.json matches it and gives a reason.
 *
 * What it reads:
 *   - the built pages (dist/*.html, dist/<page>/index.html) as visible text, scripts and
 *     styles removed, plus dist/llms.txt
 *   - every string in the copy-bearing data files (data/*.json except the large fetched
 *     address lists), which the page and the Brief render
 *   - the copy-bearing sources: the React app and tabs (shipped with their sourcemap, so
 *     comments are public too), the page templates, and the Brief and llms renderers
 *
 * Allow-list entries: { "file": "<path>", "contains": "<exact text in the sentence>",
 * "reason": "<why this wording stays>" }. An entry without a reason, or one that no longer
 * matches anything, fails the run too, so the list cannot rot.
 *
 *   node scripts/lint-neutral.js          (npm run lint:neutral; npm test runs it after the build)
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const ALLOW_FILE = path.join(__dirname, 'lint-neutral.allow.json');

// Names of issuers and their tokens. Case-sensitive, so code identifiers such as
// `usdt` or the SVG element <circle> do not count. "issuer" itself counts: on this
// property the generic word usually stands for a named issuer.
const NAMES = /\b(?:Tether|Circle|Paxos|Ethena|First Digital|MakerDAO|USDT|USDC|USDP|PYUSD|USDe|FDUSD|DAI|[Ii]ssuers?(?:'s|')?)\b/;

// Comparison and loaded wording. Each entry was in copy the 2026-12 review removed,
// or is the kind of word that turns a figure into a verdict on an issuer.
// "only" is flagged where it shrinks a figure or makes a superlative ("only 5%",
// "only froze 5", "only one of the two", "the only one that"), not where it scopes a
// statement ("additions only", "Ethereum only", "applied forward only").
// Entries marked ALWAYS fail whether or not the sentence names an issuer: they assert
// a cause or a verdict that this data cannot show.
const ALWAYS = true;
const FLAGGED = [
  ['only', /\bthe only\b|\bonly\s+(?:<[^>]+>\s*|[A-Za-z]+\s+){0,2}(?:[~$\d]|\$\{)|\bonly\s+(?:one|a|an|some|half|about|around|roughly)\b/i],
  ['despite', /\bdespite\b/i],
  ['actually', /\bactually\b/i],
  ['unexplained', /\bunexplained\b/i, ALWAYS],
  ['not a full audit', /\bnot a full audit\b/i],
  ['outnumber', /\boutnumber(?:s|ed|ing)?\b/i],
  ['sharpest', /\bsharpest\b/i],
  ['no public explanation', /\bno public explanation\b/i, ALWAYS],
  ['directing', /\bdirecting\b/i],
  ['supplied list', /\bsupplied list\b/i, ALWAYS],
  ['control surface', /\bcontrol surface\b/i, ALWAYS],
  ['private enforcement', /\bprivate enforcement\b/i, ALWAYS],
  ['answers to', /\banswers to\b/i],
  ['coordinated', /\bcoordinated\b/i],
  ['rounding error', /\brounding error\b/i, ALWAYS],
  ['made visible', /\bmade visible\b/i, ALWAYS],
];

// ── text extraction ─────────────────────────────────────────────────────────

function htmlText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(?:br|p|div|li|tr|td|th|h[1-6]|section|dd|dt)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&rsquo;/g, "'").replace(/&mdash;/g, '—');
}

// String values of a JSON document, skipping addresses, hashes and URLs. A string inside
// a record that belongs to one issuer (it has an "issuer" or "sym" field) is read with that
// name in front, so a caveat attached to one issuer's row counts as naming the issuer.
function jsonStrings(value, out = [], key = '', who = '') {
  if (typeof value === 'string') {
    if (!/(?:url|address|hash|tx|id)$/i.test(key) && /\s/.test(value))
      out.push(...(who ? sentences(value).map(s => `${who}: ${s}`) : [value]));
  } else if (Array.isArray(value)) {
    for (const v of value) jsonStrings(v, out, key, who);
  } else if (value && typeof value === 'object') {
    const own = [value.issuer, value.sym].filter(v => typeof v === 'string' && v).join(' ');
    for (const [k, v] of Object.entries(value)) jsonStrings(v, out, k, own || who);
  }
  return out;
}

// Source files: comment leaders removed, then cut into chunks at lines that end like
// code (so a sentence never runs across unrelated statements), then into sentences.
function sourceChunks(src) {
  const lines = src.split(/\r?\n/).map(l => l.replace(/^\s*(?:\/\/+|\/?\*+\/?|\{\/\*|\*\/\})\s?/, ''));
  const chunks = [];
  let cur = [];
  for (const l of lines) {
    cur.push(l);
    if (!l.trim() || /[;{}([,]\s*$|=>\s*$/.test(l)) { chunks.push(cur.join(' ')); cur = []; }
  }
  if (cur.length) chunks.push(cur.join(' '));
  return chunks;
}

function sentences(text) {
  return text
    .split(/\n\s*\n|\n(?=\s*[-•*]\s)/)
    .flatMap(block => block.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+(?=["'`(<{$A-Z0-9])/))
    .map(s => s.trim())
    .filter(Boolean);
}

// ── the check ───────────────────────────────────────────────────────────────

// Returns [{ file, sentence, words }] for sentences that name an issuer or token and use
// flagged wording, and for any sentence with an ALWAYS phrase.
function lintUnits(file, units) {
  const hits = [];
  for (const unit of units) {
    for (const s of sentences(unit)) {
      const named = NAMES.test(s);
      const words = FLAGGED.filter(([, re, always]) => (named || always) && re.test(s)).map(([w]) => w);
      if (words.length) hits.push({ file, sentence: s.length > 400 ? s.slice(0, 400) + '…' : s, words });
    }
  }
  return hits;
}

function lintText(text, file = '<text>') { return lintUnits(file, [text]); }

// Splits hits into allowed and failing, and reports allow-list problems.
function applyAllow(hits, allow) {
  const problems = [];
  const used = new Set();
  for (const [i, a] of allow.entries()) {
    if (!a || typeof a.file !== 'string' || typeof a.contains !== 'string' || !a.contains.trim())
      problems.push(`allow-list entry ${i}: needs "file" and "contains"`);
    else if (typeof a.reason !== 'string' || a.reason.trim().length < 12)
      problems.push(`allow-list entry ${i} (${a.contains.slice(0, 40)}): needs a reason`);
  }
  const failing = hits.filter(h => {
    const i = allow.findIndex(a => a && a.reason && a.reason.trim().length >= 12 &&
      h.file === a.file && h.sentence.includes(a.contains));
    if (i >= 0) { used.add(i); return false; }
    return true;
  });
  allow.forEach((a, i) => {
    if (a && a.reason && !used.has(i)) problems.push(`allow-list entry ${i} (${a.file}: "${String(a.contains).slice(0, 50)}") matches nothing; remove it`);
  });
  return { failing, problems };
}

// ── what gets read ──────────────────────────────────────────────────────────

const SKIP_DATA = new Set(['blacklist.json', 'sdn-crypto.json', 'srpi-history.json']);

function collect() {
  const units = [];   // [file, [text...]]
  const rel = p => path.relative(ROOT, p).split(path.sep).join('/');
  const read = p => fs.readFileSync(p, 'utf8');

  const dist = path.join(ROOT, 'dist');
  if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('dist/ is missing; run npm run build first');
  const pages = [path.join(dist, 'index.html')];
  for (const d of fs.readdirSync(dist, { withFileTypes: true }))
    if (d.isDirectory() && fs.existsSync(path.join(dist, d.name, 'index.html'))) pages.push(path.join(dist, d.name, 'index.html'));
  for (const p of pages) units.push([rel(p), [htmlText(read(p))]]);
  if (fs.existsSync(path.join(dist, 'llms.txt'))) units.push(['dist/llms.txt', [read(path.join(dist, 'llms.txt'))]]);

  const dataDir = path.join(ROOT, 'data');
  for (const f of fs.readdirSync(dataDir).filter(f => f.endsWith('.json') && !SKIP_DATA.has(f)).sort())
    units.push([`data/${f}`, jsonStrings(JSON.parse(read(path.join(dataDir, f))))]);

  const src = [];
  const walk = dir => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p); else if (/\.(js|html|txt)$/.test(d.name)) src.push(p);
    }
  };
  walk(path.join(ROOT, 'src'));
  for (const f of ['brief-render.js', 'brief-core.js', 'llms-render.js', 'freezeops-core.js'])
    src.push(path.join(ROOT, 'scripts', 'lib', f));
  for (const p of src.sort()) {
    const text = read(p);
    units.push([rel(p), /\.js$/.test(p) ? sourceChunks(text) : [/\.html$/.test(p) ? htmlText(text) : text]]);
  }
  return units;
}

function run() {
  const allow = JSON.parse(fs.readFileSync(ALLOW_FILE, 'utf8'));
  const hits = collect().flatMap(([file, texts]) => lintUnits(file, texts));
  const { failing, problems } = applyAllow(hits, allow);
  for (const h of failing) console.error(`✖ ${h.file} [${h.words.join(', ')}]\n    ${h.sentence}`);
  for (const p of problems) console.error(`✖ ${p}`);
  if (failing.length || problems.length) {
    console.error(`\nlint-neutral: ${failing.length} sentence(s) and ${problems.length} allow-list problem(s). ` +
      'Reword the sentence to state what the data shows, or add an allow-list entry with a reason.');
    process.exit(1);
  }
  console.log(`lint-neutral: OK (${hits.length - failing.length} allow-listed sentence(s), ${allow.length} entries)`);
}

if (require.main === module) run();

module.exports = { lintText, lintUnits, applyAllow, sentences, sourceChunks, htmlText, jsonStrings, NAMES, FLAGGED };
