const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runPipeline, parseArgs, defaultSteps, historyDue, FREEZE_SOURCES } = require('../refresh-data.js');
const { gateFreezeLog, gateSdn } = require('../lib/data-gates.js');
const { freezeLog, sdnExtract } = require('./fixtures.js');

const write = (file, obj) => fs.writeFileSync(file, JSON.stringify(obj));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const NOW_MS = Date.parse('2026-11-30T12:00:00Z');

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refresh-test-'));
  dirs.push(dir);
  const dataDir = path.join(dir, 'data'), staging = path.join(dir, '.staging');
  fs.mkdirSync(dataDir);
  write(path.join(dataDir, 'blacklist.json'), freezeLog({ eth: 100, tron: 400, asOf: '2026-11-20' }));
  write(path.join(dataDir, 'sdn-crypto.json'), sdnExtract({ asOf: '2026-11-20' }));
  write(path.join(dataDir, 'srpi-history.json'), { as_of: '2026-11-20', formula: 'v0', points: [] });
  return { dir, dataDir, staging };
}

test('pipeline: a passing gate replaces its file; failing ones keep theirs and are reported', async () => {
  const { dataDir, staging } = setup();
  const historyBefore = fs.readFileSync(path.join(dataDir, 'srpi-history.json'), 'utf8');
  const blBefore = fs.readFileSync(path.join(dataDir, 'blacklist.json'), 'utf8');
  const results = await runPipeline({
    dataDir, staging, say: () => {},
    steps: [
      { name: 'sdn', file: 'sdn-crypto.json',
        run: async tmp => { write(tmp, sdnExtract({ asOf: '2026-11-28' })); return { code: 0 }; },
        gate: async (c, p) => gateSdn(c, p, { nowMs: NOW_MS }) },
      { name: 'freezes', file: 'blacklist.json',
        // An Ethereum scan that came back mostly empty: 100 -> 40.
        run: async tmp => { write(tmp, freezeLog({ eth: 40, tron: 400, asOf: '2026-11-30' })); return { code: 0 }; },
        gate: async (c, p) => gateFreezeLog(c, p) },
      { name: 'history', file: 'srpi-history.json',
        run: async () => ({ code: 1, errorTail: 'CoinGecko 429' }),
        gate: async () => ({ ok: true, reasons: [] }) },
    ],
  });
  assert.deepEqual(results.map(r => [r.name, r.status]), [['sdn', 'replaced'], ['freezes', 'kept'], ['history', 'kept']]);
  assert.equal(read(path.join(dataDir, 'sdn-crypto.json')).as_of, '2026-11-28');
  assert.equal(fs.readFileSync(path.join(dataDir, 'blacklist.json'), 'utf8'), blBefore);
  assert.match(results[1].reasons.join(' '), /ethereum 365-day total fell from 100 to 40/);
  assert.equal(fs.readFileSync(path.join(dataDir, 'srpi-history.json'), 'utf8'), historyBefore);
  assert.match(results[2].reasons[0], /fetcher exited 1: CoinGecko 429/);
  assert.equal(fs.existsSync(path.join(staging, 'sdn-crypto.json')), false, 'a promoted candidate leaves staging');
});

test('pipeline: a stale candidate from an earlier run is never promoted', async () => {
  const { dataDir, staging } = setup();
  fs.mkdirSync(staging, { recursive: true });
  write(path.join(staging, 'blacklist.json'), freezeLog({ eth: 120, tron: 420, asOf: '2026-11-29' }));
  const results = await runPipeline({
    dataDir, staging, say: () => {},
    steps: [{ name: 'freezes', file: 'blacklist.json', run: async () => ({ code: 0 }), gate: async (c, p) => gateFreezeLog(c, p) }],
  });
  assert.equal(results[0].status, 'kept');
  assert.match(results[0].reasons[0], /no readable file/);
  assert.equal(read(path.join(dataDir, 'blacklist.json')).as_of, '2026-11-20');
});

test('flag: the freeze-log source defaults to freeze-ledger; the scan is chosen only on request', () => {
  const saved = process.env.FREEZE_SOURCE;
  delete process.env.FREEZE_SOURCE;
  try {
    assert.equal(parseArgs(['node', 'x']).freezeSource, 'freeze-ledger');
    assert.equal(parseArgs(['node', 'x', '--freeze-source', 'scan']).freezeSource, 'scan');
    process.env.FREEZE_SOURCE = 'scan';
    assert.equal(parseArgs(['node', 'x']).freezeSource, 'scan');
    assert.equal(parseArgs(['node', 'x', '--freeze-source', 'freeze-ledger']).freezeSource, 'freeze-ledger', 'the flag wins over the environment');
  } finally {
    if (saved === undefined) delete process.env.FREEZE_SOURCE; else process.env.FREEZE_SOURCE = saved;
  }
});

test('flag: each freeze-log source runs its own fetcher; an unknown one is refused', () => {
  const freezes = src => defaultSteps({ freezeSource: src, settleMs: 0 }).find(s => s.name === 'freezes');
  assert.equal(FREEZE_SOURCES['freeze-ledger'], 'scripts/fetch-freezes.js');
  assert.equal(FREEZE_SOURCES.scan, 'scripts/fetch-blacklist.js');
  assert.equal(freezes('freeze-ledger').source, 'freeze-ledger');
  assert.equal(freezes('scan').source, 'scan');
  assert.throws(() => defaultSteps({ freezeSource: 'blockscout', settleMs: 0 }), /unknown freeze source "blockscout"/);
});

test('pipeline: the same data with a new fetch time is unchanged, not rewritten', async () => {
  const { dataDir, staging } = setup();
  const file = path.join(dataDir, 'sdn-crypto.json');
  const current = { ...sdnExtract({ asOf: '2026-11-20' }), fetched_at: '2026-11-20T10:00:00Z' };
  write(file, current);
  const run = fetched => runPipeline({
    dataDir, staging, say: () => {},
    steps: [{ name: 'sdn', file: 'sdn-crypto.json', run: async tmp => { write(tmp, fetched); return { code: 0 }; }, gate: async (c, p) => gateSdn(c, p, { nowMs: NOW_MS }) }],
  });
  const same = await run({ ...current, fetched_at: '2026-11-20T22:00:00Z' });
  assert.equal(same[0].status, 'unchanged');
  assert.equal(read(file).fetched_at, '2026-11-20T10:00:00Z');
  const newer = await run({ ...current, as_of: '2026-11-21' });
  assert.equal(newer[0].status, 'replaced');
});

test('history: due by age, whatever the weekday', () => {
  const at = s => Date.parse(s);
  assert.equal(historyDue({ as_of: '2026-12-08' }, at('2026-12-13T23:59:00Z')), false);
  assert.equal(historyDue({ as_of: '2026-12-08' }, at('2026-12-15T00:09:00Z')), true, 'a run that slips past Monday still rebuilds');
  assert.equal(historyDue(null), true);
  assert.equal(parseArgs(['node', 'x', '--history-if-due']).historyIfDue, true);
});
