#!/usr/bin/env node
/*
 * Build pipeline — stablecoin-intel (version: data/meta.json)
 *
 * Inputs:
 *   data/meta.json              — property metadata
 *   src/index.template.html     — HTML shell with <!-- DATA_INJECT --> marker
 *   src/css/styles.css
 *   src/js/app.js               — React app (JSX, reads window.__DATA__)
 *
 * Outputs:
 *   dist/index.html
 *   dist/js/app.js (+ .js.map)
 *   dist/css/styles.css
 *   dist/robots.txt
 *   dist/sitemap.xml
 *   dist/llms.txt            plain-text description for AI readers (src/llms.template.txt);
 *                            the same opening is injected into index.html as a <noscript>
 *                            block. Both come from scripts/lib/llms-render.js.
 *
 * window.__DATA__ shape:
 *   { meta: {...}, reserves, regulatory, calibration, spotlight, blacklist, srpi_history, freezeops, screening }
 */

const fs   = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const { buildScreeningIndex, crossReference, normalizeEvent } = require('./lib/screening-core.js');
const { freezeLogSource } = require('./lib/blacklist-core.js');
const STALE = require('./lib/stale-limits.js');
const { summarize: summarizeFreezeOps } = require('./lib/freezeops-core.js');
const { renderBrief } = require('./lib/brief-render.js');
const { renderLlms } = require('./lib/llms-render.js');

const ROOT = path.resolve(__dirname, '..');
const SRC  = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const DATA = path.join(ROOT, 'data');

const log = (...a) => console.log('[build]', ...a);

function readJson(name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8'));
  } catch (e) {
    throw new Error(`Failed to parse data/${name}: ${e.message}`);
  }
}

// Optional build artifacts (data/blacklist.json, data/srpi-history.json) produced
// by scripts/fetch-blacklist.js + scripts/reconstruct-srpi.js. If a file is absent,
// the build still succeeds: the SRPI driver stays Pending and the sparkline falls
// back to live-accumulation — never fabricated.
function readJsonOptional(name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8'));
  } catch (_) {
    return null;
  }
}

// Load data
log('loading data/');
const meta        = readJson('meta.json');
const reserves    = readJson('reserves.json');
const regulatory  = readJson('regulatory.json');
const spotlight   = readJson('spotlight.json');
const calibration = readJson('calibration.json');
const blacklist    = readJsonOptional('blacklist.json');     // SRPI v1 input #3 (build-time snapshot)
const srpiHistory  = readJsonOptional('srpi-history.json');  // reconstructed v0 sparkline series
const sdn          = readJsonOptional('sdn-crypto.json');    // screening input #1 (OFAC SDN extract)
const freezeOps    = readJsonOptional('freeze-ops.json');    // curated ASSESSED attributions for detected freeze bursts
log(`  reserves: ${(reserves.issuers || []).length} issuers`);
log(`  regulatory: ${(regulatory.milestones || []).length} milestones`);
log(`  spotlight: ${(spotlight.cases || []).length} cases`);
log(`  calibration: ${(calibration.open || []).length} open · ${(calibration.resolved || []).length} resolved`);
log(`  blacklist: ${blacklist ? `${blacklist.added_30d} added/30d · ${blacklist.total_365d} in 365d · ${blacklist.scope || 'ethereum'} ${blacklist.input_version || 'v1'} (as of ${blacklist.as_of})` : 'absent — SRPI driver stays Pending'}`);
if (blacklist && blacklist.chains) {
  const c = blacklist.chains;
  log(`    ethereum ${c.ethereum.added_30d}/30d · ${c.ethereum.total_365d}/365d   tron ${c.tron.added_30d}/30d · ${c.tron.total_365d}/365d`);
}
log(`  srpi_history: ${srpiHistory ? `${(srpiHistory.points || []).length} reconstructed points` : 'absent — sparkline accumulates live'}`);
log(`  sdn_crypto: ${sdn ? `${sdn.total_addresses} addresses · ${sdn.total_entities} entities (as of ${sdn.as_of})` : 'absent — address check stays Pending'}`);

// Screening cross-reference — computed here so the number on the page and the
// number verify-sdn.js re-derives come from the one shared implementation.
const xref = (sdn && blacklist && spotlight) ? crossReference(sdn, blacklist, spotlight) : null;
if (xref) log(`  screening xref: ${xref.log_to_sdn.matched_events} of ${xref.log_to_sdn.of_events} freezes hit SDN-listed addresses`);

// Freeze-action detection — the burst structure of the ~95% of issuer freezes that
// are NOT sanctions-driven. Derived here from blacklist.events[] so the bursts on
// the page and the ones verify-freezeops.js re-derives come from one implementation.
// data/freeze-ops.json contributes only the curated ASSESSED attribution layer; the
// bursts themselves are never hand-typed.
const freezeops = (sdn && blacklist) ? summarizeFreezeOps(blacklist, sdn, freezeOps) : null;
if (freezeops) {
  const f = freezeops;
  log(`  freeze ops: ${f.bursts.length} bursts (${f.totals.events_in_bursts} events, ${f.totals.events_in_bursts_pct}% of log) · ${f.observed_attributed} OFAC-driven · ${f.assessed_attributed} assessed · ${f.unattributed} unattributed · ${f.stable_bursts} parameter-stable`);
  if (f.orphaned_attributions.length) {
    throw new Error(`data/freeze-ops.json claims ${f.orphaned_attributions.length} window(s) matching no detected burst: ${f.orphaned_attributions.map(o => `${o.operation} (${o.window_start}..${o.window_end})`).join(', ')}`);
  }
}

// llms.txt and the page's <noscript> block. The prose is src/llms.template.txt; every
// count, date, band and weight comes from the artifacts above or from the page's own
// source, and every quoted sentence is checked against that source. Rendered before
// anything is written, so a stale quote or a drifted constant fails the build with
// dist/ untouched. See scripts/lib/llms-render.js.
const llms = renderLlms({ meta, regulatory, spotlight, calibration, blacklist, srpiHistory, sdn, xref, freezeops });
log(`  llms.txt: ${Buffer.byteLength(llms.text)} bytes`);

// The build time. It goes into build output only (the injected page data, the
// screening artifact, the brief and the static pages), never back into data/: a
// source file that changes on every build would make every build a diff, and a
// date in data/ should be a data date, not a build date.
const lastBuilt = new Date().toISOString();

// Assemble window.__DATA__ payload
const payload = {
  meta: {
    version:       meta.version,
    name:          meta.name,
    canonical_url: meta.canonical_url,
    author:        meta.author,
    description:   meta.description,
    last_built:    lastBuilt,
    brief_issue:   meta.brief_issue || '',
  },
  reserves:       reserves.issuers || [],
  regulatory:     { milestones: regulatory.milestones || [], as_of: regulatory.as_of || '' },
  // The Method view lists each forecast and its result; the reasoning is on /calibration.
  calibration:    {
    open:     (calibration.open || []).map(({ id, claim, p, review }) => ({ id, claim, p, review })),
    resolved: (calibration.resolved || []).map(({ id, claim, p, review, outcome }) => ({ id, claim, p, review, outcome })),
  },
  spotlight:      { cases: spotlight.cases || [], as_of: spotlight.as_of || '' },
  // blacklist.events[] is the re-derivation trail for input #3 — every freeze the
  // snapshot was computed from. At two chains that is ~4.3k rows (~450KB minified),
  // and the browser needs none of it: the UI renders the aggregates and the monthly
  // buckets only. Keep it on disk for offline audit, strip it from the page — same
  // call as stripping the `in` block from srpi_history below.
  blacklist:      blacklist ? (({ events: _events, ...rest }) => rest)(blacklist) : null,
  // Each reconstructed point carries an `in` block recording the primary-source inputs
  // it was computed from — that is what scripts/verify-history.js checks the formula
  // against offline. The browser only needs the date and the score, so strip it here
  // rather than shipping the audit trail to every visitor.
  srpi_history:   ((srpiHistory && srpiHistory.points) || []).map(({ in: _inputs, ...p }) => p),
  // Screening ships in two parts. The inline payload carries ONLY the headline
  // numbers (rendered before any user interaction); the ~1k SDN address index and
  // the 4.3k-event freeze log go to dist/data/screening.json, lazy-fetched on
  // first use of the Screen tab — same call as stripping blacklist.events above.
  // Freeze-action detection. The whole block ships inline: the daily series is 365
  // small rows and it is the re-derivation trail for every burst figure rendered —
  // stripping it would leave the page asserting numbers a reader cannot check.
  freezeops,
  screening: sdn ? {
    as_of: sdn.as_of,
    source: sdn.source,
    total_addresses: sdn.total_addresses,
    total_entities: sdn.total_entities,
    by_currency: sdn.by_currency,
    xref: xref && {
      in: xref.in,
      log_to_sdn: xref.log_to_sdn,
      sdn_in_log: xref.sdn_in_log,
      scope_note: xref.scope_note,
      latency: xref.latency,
    },
  } : null,
};

// Read HTML template
const template = fs.readFileSync(path.join(SRC, 'index.template.html'), 'utf8');
if (!template.includes('<!-- DATA_INJECT -->')) {
  throw new Error('src/index.template.html is missing <!-- DATA_INJECT -->');
}

if (!template.includes('<!-- NOSCRIPT_INJECT -->')) {
  throw new Error('src/index.template.html is missing <!-- NOSCRIPT_INJECT -->');
}

// Inject data + generate HTML
const dataScript = `<script id="app-data">window.__DATA__ = ${
  JSON.stringify(payload).replace(/<\/script/gi, '<\\/script')
};</script>`;
// The <noscript> block shows only when scripts are off, so it changes nothing for a
// visitor who runs them. Its line endings follow the template's, and it is indented
// to sit where the marker did.
const eol = template.includes('\r\n') ? '\r\n' : '\n';
const html = template
  .replace('<!-- DATA_INJECT -->', dataScript)
  .replace('<!-- NOSCRIPT_INJECT -->', () => llms.noscript.split('\n').join(`${eol}  `));

// Bundle app.js with esbuild
log('bundling src/js/app.js');
fs.mkdirSync(path.join(DIST, 'js'), { recursive: true });
const result = esbuild.buildSync({
  entryPoints: [path.join(SRC, 'js', 'app.js')],
  bundle:      true,
  outfile:     path.join(DIST, 'js', 'app.js'),
  loader:      { '.js': 'jsx' },
  jsx:         'transform',
  jsxFactory:  'React.createElement',
  jsxFragment: 'React.Fragment',
  target:      ['es2020'],
  sourcemap:   true,   // full source ships in the map — the readable code is one click away in devtools
  minify:      true,
  logLevel:    'warning',
  // React + ReactDOM load from CDN as UMD globals — not bundled
  external:    ['react', 'react-dom'],
  globalName:  undefined,
});
if (result.errors && result.errors.length) {
  console.error('esbuild errors:', result.errors);
  process.exit(1);
}

// Copy CSS
log('copying styles.css');
fs.mkdirSync(path.join(DIST, 'css'), { recursive: true });
fs.copyFileSync(
  path.join(SRC, 'css', 'styles.css'),
  path.join(DIST, 'css', 'styles.css')
);

// Write dist/index.html
fs.writeFileSync(path.join(DIST, 'index.html'), html);
log(`wrote dist/index.html (${html.length} bytes)`);

// Emit the lazy screening artifact — the full SDN address index + freeze log the
// Screen tab fetches on first use. Tron freeze events are converted from the raw
// event hex to base58 HERE so the browser only ever compares strings. If the SDN
// extract is absent we also delete any stale artifact: never serve a file the
// current build didn't produce.
const screeningOut = path.join(DIST, 'data', 'screening.json');
if (sdn && blacklist) {
  const index = [...buildScreeningIndex(sdn).values()];
  const events = blacklist.events.map(ev => {
    const { ns, key } = normalizeEvent(ev);
    return { a: key, chain: ns, date: ev.date };
  });
  fs.mkdirSync(path.join(DIST, 'data'), { recursive: true });
  const screeningJson = JSON.stringify({
    version: 1,
    generated_at: lastBuilt,
    sdn: { as_of: sdn.as_of, source: sdn.source, addresses: index },
    freeze_log: {
      as_of: blacklist.as_of, window_days: blacklist.window_days,
      chains: ['ethereum', 'tron'],
      note: 'AddedBlackList only — removals not tracked',
      events,
    },
    xref,
  });
  fs.writeFileSync(screeningOut, screeningJson);
  log(`wrote dist/data/screening.json (${screeningJson.length} bytes)`);
} else {
  if (fs.existsSync(screeningOut)) { fs.unlinkSync(screeningOut); log('removed stale dist/data/screening.json'); }
  log('screening artifact skipped (sdn or blacklist absent)');
}

// Build /srpi methodology page (static, no React)
log('building dist/srpi/index.html');
const builtDate = lastBuilt.slice(0, 10);
// The SRPI page names the method's source; this placeholder names the source that
// actually wrote the snapshot this build ships, read from the snapshot itself.
const fzSource = freezeLogSource(blacklist);
const fzSourceText = blacklist
  ? `${fzSource.label}, as of ${blacklist.as_of}`.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  : 'none (data/blacklist.json is absent)';
const srpiHtml = fs.readFileSync(path.join(SRC, 'srpi.template.html'), 'utf8')
  .replace(/\{\{VERSION\}\}/g, meta.version)
  .replace(/\{\{BUILT\}\}/g, builtDate)
  .replace(/\{\{FREEZE_LOG_SOURCE\}\}/g, () => fzSourceText)
  // The stale limits the page states are the ones the score applies (stale-limits.js).
  .replace(/\{\{FREEZE_LOG_STALE_DAYS\}\}/g, String(STALE.FREEZE_LOG_STALE_DAYS))
  .replace(/\{\{REGULATORY_STALE_DAYS\}\}/g, String(STALE.REGULATORY_STALE_DAYS));
if (/\{\{[A-Z_]+\}\}/.test(srpiHtml)) throw new Error(`src/srpi.template.html has an unfilled placeholder ${srpiHtml.match(/\{\{[A-Z_]+\}\}/)[0]}`);
fs.mkdirSync(path.join(DIST, 'srpi'), { recursive: true });
fs.writeFileSync(path.join(DIST, 'srpi', 'index.html'), srpiHtml);

// Build /calibration ledger page (static, JS-rendered from injected data)
log('building dist/calibration/index.html');
const calibrationScript = `<script>window.__CALIBRATION__ = ${
  JSON.stringify(calibration).replace(/<\/script/gi, '<\\/script')
};</script>`;
const calibrationHtml = fs.readFileSync(path.join(SRC, 'calibration.template.html'), 'utf8')
  .replace(/\{\{VERSION\}\}/g, meta.version)
  .replace(/\{\{BUILT\}\}/g, builtDate)
  .replace('<!-- CALIBRATION_INJECT -->', calibrationScript);
fs.mkdirSync(path.join(DIST, 'calibration'), { recursive: true });
fs.writeFileSync(path.join(DIST, 'calibration', 'index.html'), calibrationHtml);

// Build /brief — the Regime Brief, rendered to static HTML at build time.
//
// Rendered here rather than in the browser because the brief's destination is a PDF:
// a JS-assembled page prints whatever it had painted when the dialog opened, while
// static HTML prints the same document every time and stays readable when archived.
// It is generated from the SAME artifacts the dashboard uses — the brief cannot quote
// a figure the dashboard doesn't have, and a stale sentence cannot survive a rebuild
// because every comparative in it is derived (see scripts/lib/brief-core.js).
log('building dist/brief/index.html');
const briefIssue = meta.brief_issue || '01';
const briefBody = renderBrief({
  meta, reserves, regulatory, spotlight, calibration,
  srpiHistory, blacklist, sdn, xref,
  built:   builtDate,
  buildMs: Date.parse(lastBuilt),
  issue:   briefIssue,
});
const briefTemplate = fs.readFileSync(path.join(SRC, 'brief.template.html'), 'utf8');
if (!briefTemplate.includes('<!-- BRIEF_INJECT -->')) {
  throw new Error('src/brief.template.html is missing <!-- BRIEF_INJECT -->');
}
const briefHtml = briefTemplate
  .replace(/\{\{VERSION\}\}/g, meta.version)
  .replace(/\{\{BUILT\}\}/g, builtDate)
  .replace(/\{\{ISSUE\}\}/g, briefIssue)
  .replace('<!-- BRIEF_INJECT -->', briefBody);
fs.mkdirSync(path.join(DIST, 'brief'), { recursive: true });
fs.writeFileSync(path.join(DIST, 'brief', 'index.html'), briefHtml);
log(`  issue ${briefIssue} · ${briefHtml.length} bytes`);

// robots.txt — allow all crawlers including AI
const SITE_URL = meta.canonical_url;
fs.writeFileSync(path.join(DIST, 'robots.txt'), [
  'User-agent: *', 'Allow: /',
  '', 'User-agent: GPTBot',    'Allow: /',
  '', 'User-agent: ClaudeBot', 'Allow: /',
  '', 'User-agent: anthropic-ai', 'Allow: /',
  '', 'User-agent: PerplexityBot', 'Allow: /',
  '', `Sitemap: ${SITE_URL}sitemap.xml`, '',
].join('\n'));

// sitemap.xml
const lastmod = lastBuilt.slice(0, 10);
fs.writeFileSync(path.join(DIST, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${SITE_URL}</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${SITE_URL}srpi/</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.7</priority>
  </url>
  <url>
    <loc>${SITE_URL}calibration/</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.7</priority>
  </url>
  <url>
    <loc>${SITE_URL}brief/</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.8</priority>
  </url>
</urlset>
`);

// llms.txt — rendered with the other artifacts above (see renderLlms). Written here,
// beside robots.txt and sitemap.xml, so all three root files land together.
fs.writeFileSync(path.join(DIST, 'llms.txt'), llms.text);
log(`wrote dist/llms.txt (${Buffer.byteLength(llms.text)} bytes)`);

// data/ is read-only to the build: nothing above writes back into it.
log('done.');
