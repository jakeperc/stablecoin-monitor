#!/usr/bin/env node
/*
 * refresh-data.js — the gated data pipeline behind `npm run data`.
 *
 *   node scripts/refresh-data.js                        SDN, freeze log, SRPI history
 *   node scripts/refresh-data.js --only sdn,freezes     a subset (sdn | freezes | history)
 *   node scripts/refresh-data.js --skip history
 *   node scripts/refresh-data.js --history-if-due       rebuild the history only once it is 6 days old
 *   node scripts/refresh-data.js --dry-run              gate into a temp copy of data/; data/ is untouched
 *   node scripts/refresh-data.js --freeze-source scan   the manual fallback (or FREEZE_SOURCE=scan)
 *
 * Fail-closed, per file. Each fetcher writes to .staging/, never to data/. Its gate
 * (scripts/lib/data-gates.js) then decides:
 *
 *   data/sdn-crypto.json    SDN plausibility gates (entry count = header count, ≥300
 *                           addresses, as_of within the SDN limit, never older)
 *   data/blacklist.json     the source reported no error; ethereum and tron 365-day totals
 *                           each fall no more than 30% against the current file; the
 *                           headline figures follow from events[]; never older
 *   data/srpi-history.json  the offline formula check AND the live drift check pass
 *
 * A file is replaced only if its gate passes. A failed fetch or gate keeps the current
 * file, prints why, and makes this command exit 1, while files that passed are still
 * replaced. A candidate that passes but holds the same data (only its fetch time differs)
 * is reported as unchanged and not written, so a second run the same day commits nothing.
 * A summary for the run log goes to <staging>/refresh-summary.json.
 *
 * The freeze-log source. FREEZE_SOURCE (env) or --freeze-source picks it:
 *   freeze-ledger  (default) scripts/fetch-freezes.js: freeze-ledger's newest tagged release
 *   scan           scripts/fetch-blacklist.js: Blockscout + TronGrid event scans, kept as
 *                  a manual fallback
 * freeze-ledger became the default on 1 Dec 2026 (owner decision), after the
 * reconciliation report (scripts/reconcile-freezes.js) matched the stored snapshot event
 * for event and the public Blockscout scan failed or was rate limited (HTTP 429) on
 * recent runs. Both sources write the same schema and pass the same gate.
 */

const fs   = require('node:fs');
const os   = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { gateFreezeLog, gateSdn, gateHistory } = require('./lib/data-gates.js');
const { formulaCheck, driftCheck } = require('./lib/history-check.js');
const { HISTORY_REBUILD_DAYS, ageDays } = require('./lib/stale-limits.js');

const ROOT = path.resolve(__dirname, '..');
const FREEZE_SOURCES = {
  'freeze-ledger': 'scripts/fetch-freezes.js',
  scan: 'scripts/fetch-blacklist.js',
};
const DEFAULT_FREEZE_SOURCE = 'freeze-ledger';
// Pause between the keyless blacklist scan (when FREEZE_SOURCE=scan) and the
// CoinGecko-backed reconstruction, and before the drift check re-asks CoinGecko. A
// throttled CoinGecko once produced a silently wrong history that passed a weaker gate;
// the pause avoids the throttle.
const SETTLE_MS = 20_000;

const log = (...a) => console.log('[refresh]', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function readJsonOrNull(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

// Same content, ignoring when it was fetched.
function sameData(a, b) {
  if (!a || !b) return false;
  const strip = ({ fetched_at, ...rest }) => JSON.stringify(rest);
  return strip(a) === strip(b);
}

// Due once the committed history is HISTORY_REBUILD_DAYS old, or missing or undated.
function historyDue(history, nowMs = Date.now()) {
  return ageDays(history && history.as_of, nowMs) >= HISTORY_REBUILD_DAYS;
}

// Run a fetcher as its own process. Its output streams through; the stderr tail is kept
// so a failure can say why.
function runNode(script, args) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, script), ...args], { cwd: ROOT, stdio: ['ignore', 'inherit', 'pipe'], env: process.env });
    let tail = '';
    child.stderr.on('data', d => { process.stderr.write(d); tail = (tail + d.toString()).slice(-2000); });
    child.on('error', e => resolve({ code: 1, errorTail: e.message }));
    child.on('close', code => resolve({ code: code == null ? 1 : code, errorTail: tail.trim() }));
  });
}

// Replace dest with src. Same filesystem in normal runs (rename is atomic); a copy is
// the fallback across devices.
function promote(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try { fs.renameSync(src, dest); } catch (_) { fs.copyFileSync(src, dest); fs.unlinkSync(src); }
}

const countsOf = {
  sdn: j => j && { total_addresses: j.total_addresses, total_entities: j.total_entities },
  freezes: j => j && j.chains && { ethereum_365d: j.chains.ethereum.total_365d, tron_365d: j.chains.tron.total_365d, added_30d: j.added_30d },
  history: j => j && { points: (j.points || []).length },
};

function defaultSteps({ freezeSource, settleMs }) {
  if (!FREEZE_SOURCES[freezeSource]) throw new Error(`unknown freeze source "${freezeSource}" (freeze-ledger | scan)`);
  return [
    {
      name: 'sdn', file: 'sdn-crypto.json',
      run: tmp => runNode('scripts/fetch-sdn.js', ['--out', tmp]),
      gate: async (cand, prev) => gateSdn(cand, prev),
    },
    {
      name: 'freezes', file: 'blacklist.json', source: freezeSource,
      run: tmp => runNode(FREEZE_SOURCES[freezeSource], ['--out', tmp]),
      gate: async (cand, prev) => gateFreezeLog(cand, prev),
    },
    {
      name: 'history', file: 'srpi-history.json',
      before: async done => { if (done.includes('freezes') && freezeSource === 'scan' && settleMs) { log(`settling ${settleMs / 1000}s after the chain scan before CoinGecko`); await sleep(settleMs); } },
      run: tmp => runNode('scripts/reconstruct-srpi.js', ['--out', tmp]),
      gate: async (cand, prev) => {
        const formula = formulaCheck(cand);
        let drift = null;
        if (formula.ok) {
          if (settleMs) { log(`settling ${settleMs / 1000}s before the live drift check`); await sleep(settleMs); }
          drift = await driftCheck(cand);
          for (const l of drift.lines) console.log(l);
        }
        return gateHistory(cand, prev, { formula, drift: drift || { ok: false, reason: 'skipped: the formula check failed' } });
      },
    },
  ];
}

/*
 * Run the steps. Returns the summary; never throws for a step's failure.
 * steps:   [{ name, file, run(tmp) -> {code, errorTail}, gate(cand, prev) -> {ok, reasons}, before? }]
 * dataDir: where the committed files live; staging: where candidates are written.
 */
async function runPipeline({ steps, dataDir, staging, say = log }) {
  fs.mkdirSync(staging, { recursive: true });
  const results = [];
  const done = [];
  for (const step of steps) {
    const t0 = Date.now();
    const tmp = path.join(staging, step.file);
    const dest = path.join(dataDir, step.file);
    const previous = readJsonOrNull(dest);
    const r = { name: step.name, file: `data/${step.file}`, source: step.source || null, status: 'kept', reasons: [],
      as_of_before: previous ? previous.as_of || null : null, as_of_after: null, counts: null, seconds: 0 };
    try {
      if (step.before) await step.before(done);
      fs.rmSync(tmp, { force: true });           // a stale candidate must never be promoted
      say(`${step.name}: fetching into ${path.relative(ROOT, tmp) || tmp}`);
      const ran = await step.run(tmp);
      if (ran.code !== 0) {
        r.reasons.push(`the fetcher exited ${ran.code}${ran.errorTail ? `: ${ran.errorTail.split('\n').slice(-3).join(' | ')}` : ''}`);
      } else {
        const cand = readJsonOrNull(tmp);
        if (!cand) r.reasons.push('the fetcher wrote no readable file');
        else {
          const g = await step.gate(cand, previous);
          r.counts = (countsOf[step.name] || (() => null))(cand);
          if (g.ok && sameData(cand, previous)) {
            r.status = 'unchanged';
            r.as_of_after = cand.as_of || null;
          } else if (g.ok) {
            promote(tmp, dest);
            r.status = 'replaced';
            r.as_of_after = cand.as_of || null;
          } else r.reasons.push(...g.reasons);
        }
      }
    } catch (e) {
      r.reasons.push(`pipeline error: ${e.message}`);
    }
    r.seconds = Math.round((Date.now() - t0) / 100) / 10;
    if (r.status === 'replaced') say(`${step.name}: PASS — replaced ${r.file} (as_of ${r.as_of_before} → ${r.as_of_after})`);
    else if (r.status === 'unchanged') say(`${step.name}: PASS — ${r.file} already holds this data (as_of ${r.as_of_before})`);
    else say(`${step.name}: FAIL — kept the current ${r.file} (as_of ${r.as_of_before}). Why: ${r.reasons.join('; ')}`);
    results.push(r);
    done.push(step.name);
  }
  return results;
}

function parseArgs(argv) {
  const get = n => { const i = argv.indexOf(n); return i > 0 ? argv[i + 1] : null; };
  const list = v => (v ? v.split(',').map(s => s.trim()).filter(Boolean) : null);
  return {
    only: list(get('--only')),
    skip: list(get('--skip')) || [],
    historyIfDue: argv.includes('--history-if-due'),
    dryRun: argv.includes('--dry-run'),
    freezeSource: get('--freeze-source') || process.env.FREEZE_SOURCE || DEFAULT_FREEZE_SOURCE,
    settleMs: get('--settle-ms') != null ? Number(get('--settle-ms')) : SETTLE_MS,
  };
}

module.exports = { runPipeline, sameData, historyDue, defaultSteps, promote, parseArgs, FREEZE_SOURCES, DEFAULT_FREEZE_SOURCE };

if (require.main === module) {
  (async () => {
    const opts = parseArgs(process.argv);
    let steps = defaultSteps(opts);
    const names = steps.map(s => s.name);
    for (const n of [...(opts.only || []), ...opts.skip]) if (!names.includes(n)) throw new Error(`unknown step "${n}" (${names.join(' | ')})`);
    if (opts.only) steps = steps.filter(s => opts.only.includes(s.name));
    steps = steps.filter(s => !opts.skip.includes(s.name));
    if (opts.historyIfDue && steps.some(s => s.name === 'history')) {
      const current = readJsonOrNull(path.join(ROOT, 'data', 'srpi-history.json'));
      if (!historyDue(current)) {
        steps = steps.filter(s => s.name !== 'history');
        log(`history: not due (as_of ${current.as_of}; rebuilt once it is ${HISTORY_REBUILD_DAYS} days old)`);
      }
    }

    let dataDir = path.join(ROOT, 'data');
    let staging = path.join(ROOT, '.staging');
    if (opts.dryRun) {
      const tmp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'stablecoin-refresh-'));
      dataDir = path.join(tmp, 'data');
      staging = path.join(tmp, '.staging');
      fs.mkdirSync(dataDir, { recursive: true });
      for (const f of fs.readdirSync(path.join(ROOT, 'data'))) if (f.endsWith('.json')) fs.copyFileSync(path.join(ROOT, 'data', f), path.join(dataDir, f));
      log(`DRY RUN: gating into a copy of data/ at ${dataDir}; data/ is not touched`);
    }
    log(`freeze-log source: ${opts.freezeSource}${opts.freezeSource === DEFAULT_FREEZE_SOURCE ? ' (default)' : ' (manual fallback)'} · steps: ${steps.map(s => s.name).join(', ')}`);

    const started = new Date().toISOString();
    const results = await runPipeline({ steps, dataDir, staging });
    const summary = { started_at: started, finished_at: new Date().toISOString(), dry_run: opts.dryRun, freeze_source: opts.freezeSource, data_dir: dataDir, steps: results };
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(staging, 'refresh-summary.json'), JSON.stringify(summary, null, 2) + '\n');

    console.log('\n[refresh] summary');
    for (const r of results) console.log(`  ${r.status === 'kept' ? 'FAIL' : 'PASS'}  ${r.file.padEnd(24)} ${r.status.padEnd(9)} as_of ${r.as_of_before} → ${r.as_of_after || r.as_of_before}  ${r.seconds}s${r.reasons.length ? `  — ${r.reasons.join('; ')}` : ''}`);
    console.log(`  summary: ${path.join(staging, 'refresh-summary.json')}`);
    const failed = results.filter(r => r.status === 'kept');
    if (failed.length) {
      console.error(`[refresh] ${failed.length} of ${results.length} gate(s) failed; those files were kept. Exit 1.`);
      process.exit(1);
    }
  })().catch(e => { console.error('[refresh] FAILED:', e.message); process.exit(1); });
}
