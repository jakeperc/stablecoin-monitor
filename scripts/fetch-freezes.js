#!/usr/bin/env node
/*
 * fetch-freezes.js — the USDT freeze log (SRPI input #3), derived from freeze-ledger.
 *
 *   node scripts/fetch-freezes.js                 newest vYYYY.MM.DD release
 *   node scripts/fetch-freezes.js --tag v2026.11.30
 *   node scripts/fetch-freezes.js --out <path>    default .staging/blacklist.freeze-ledger.json
 *   node scripts/fetch-freezes.js --dir <folder>  read freeze_events.csv, latest.json and
 *                                                  verification_report.json from disk (offline)
 *
 * freeze-ledger (https://github.com/jakeperc/freeze-ledger) indexes every Tether and
 * Circle freeze event nightly from GitHub runners, verifies it, and tags each nightly
 * release vYYYY.MM.DD. This script pins to a tag, so a run reads one verified state,
 * never a half-written branch:
 *
 *   1. resolve the newest vYYYY.MM.DD tag (GitHub API; GITHUB_TOKEN is used if set)
 *   2. download data/freeze_events.csv, data/latest.json and
 *      data/verification_report.json at that tag (raw.githubusercontent.com)
 *   3. refuse the release unless its verifier passed, Ethereum and Tron USDT coverage
 *      is complete, the CSV hash equals the one latest.json records, and the night's
 *      run did not stop short (scripts/lib/freezes-core.js, sourceProblems)
 *   4. keep Tether USDT freezes on Ethereum and Tron, trailing 365 days to that run,
 *      and write them in data/blacklist.json's exact schema (scripts/lib/blacklist-core.js)
 *
 * It does NOT replace data/blacklist.json. It writes a candidate to a gitignored path.
 * scripts/refresh-data.js runs it as the freeze-log source by default (FREEZE_SOURCE=scan
 * selects the old scan, kept as a manual fallback), and replaces data/blacklist.json
 * only if the candidate passes the freeze-log gate. The owner made it the default on
 * 1 Dec 2026, after scripts/reconcile-freezes.js had compared the two sources.
 *
 * Exit codes: 0 written · 1 source or derivation failure (nothing written).
 * Requires Node 18+ (global fetch). No keys needed; GITHUB_TOKEN only raises the API limit.
 */

const fs   = require('node:fs');
const path = require('node:path');
const { REPO, TAG_RE, deriveFromLedger } = require('./lib/freezes-core.js');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT = path.join(ROOT, '.staging', 'blacklist.freeze-ledger.json');
const FILES = ['data/freeze_events.csv', 'data/latest.json', 'data/verification_report.json'];

const log = (...a) => console.log('[freezes]', ...a);

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
}

function ghHeaders() {
  const h = { 'user-agent': 'stablecoin-monitor-data-refresh', accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) h.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return h;
}

async function getOk(url, opts = {}, ms = 60_000) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} from ${url}`);
  return r;
}

// Newest vYYYY.MM.DD tag. Zero-padded, so the lexical maximum is the newest date.
async function newestTag() {
  const tags = [];
  let url = `https://api.github.com/repos/${REPO}/tags?per_page=100`;
  for (let page = 0; url && page < 20; page++) {
    const r = await getOk(url, { headers: ghHeaders() });
    const batch = await r.json();
    if (!Array.isArray(batch)) throw new Error('GitHub tags API returned a non-list');
    tags.push(...batch.map(t => t.name).filter(n => TAG_RE.test(n)));
    const next = (r.headers.get('link') || '').match(/<([^>]+)>;\s*rel="next"/);
    url = next ? next[1] : null;
  }
  if (!tags.length) throw new Error(`no vYYYY.MM.DD tags on ${REPO}`);
  return tags.sort().pop();
}

async function downloadRelease(tag) {
  const out = {};
  for (const f of FILES) {
    const url = `https://raw.githubusercontent.com/${REPO}/${tag}/${f}`;
    const r = await getOk(url, { headers: { 'user-agent': 'stablecoin-monitor-data-refresh' } }, 120_000);
    out[f] = Buffer.from(await r.arrayBuffer());
    log(`  ${f} ${(out[f].length / 1e6).toFixed(2)} MB`);
  }
  return out;
}

function readRelease(dir) {
  const out = {};
  for (const f of FILES) out[f] = fs.readFileSync(path.join(dir, path.basename(f)));
  return out;
}

// Returns { out, warnings, freezeRows, now, tag, csvSha }. Throws on any failure.
async function fetchFreezes({ tag = null, dir = null } = {}) {
  let files;
  if (dir) {
    tag = tag || `local:${path.basename(path.resolve(dir))}`;
    log(`reading release files from ${dir}`);
    files = readRelease(dir);
  } else {
    tag = tag || await newestTag();
    if (!TAG_RE.test(tag)) throw new Error(`not a vYYYY.MM.DD tag: ${tag}`);
    log(`freeze-ledger ${tag}: downloading`);
    files = await downloadRelease(tag);
  }
  return deriveFromLedger({
    csvBytes: files['data/freeze_events.csv'],
    latest: JSON.parse(files['data/latest.json'].toString('utf8')),
    verification: JSON.parse(files['data/verification_report.json'].toString('utf8')),
    tag,
  });
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n');
}

module.exports = { fetchFreezes, newestTag, writeJson, DEFAULT_OUT };

if (require.main === module) {
  (async () => {
    const outPath = path.resolve(arg('--out') || DEFAULT_OUT);
    const r = await fetchFreezes({ tag: arg('--tag'), dir: arg('--dir') });
    for (const w of r.warnings) log(`warning (not blocking): ${w}`);
    const o = r.out;
    log(`window: trailing 365 days to ${new Date(r.now * 1000).toISOString()} · ${r.freezeRows} freeze rows in the ${375}-day lookback`);
    log(`COMBINED  added_30d=${o.added_30d}  baseline_30d=${o.baseline_30d}  total_365d=${o.total_365d}`);
    log(`  ethereum  30d=${o.chains.ethereum.added_30d}  365d=${o.chains.ethereum.total_365d}`);
    log(`  tron      30d=${o.chains.tron.added_30d}  365d=${o.chains.tron.total_365d}`);
    writeJson(outPath, o);
    log(`wrote ${path.relative(ROOT, outPath)} (a candidate; this script never writes data/)`);
  })().catch(e => { console.error('[freezes] FAILED — nothing written:', e.message); process.exit(1); });
}
