const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PROBES, verdict, runAll } = require('../verify-refresh.js');
const { driftCheck } = require('../lib/history-check.js');

const probe = name => PROBES.find(p => p.name === name);

test('verify-refresh: an outage warns, a failed check blocks, a crash blocks', () => {
  assert.equal(verdict(probe('verify-sdn'), 0), 'pass');
  assert.equal(verdict(probe('verify-sdn'), 2), 'warn');
  assert.equal(verdict(probe('verify-sdn'), 1), 'block');
  assert.equal(verdict(probe('verify-history'), 134), 'block');
});

test('verify-refresh: only the curated Spotlight probe is advisory', () => {
  assert.deepEqual(PROBES.filter(p => p.advisory).map(p => p.name), ['verify-spotlight']);
  assert.equal(verdict(probe('verify-spotlight'), 1), 'warn');
});

test('verify-refresh: every probe runs even after one blocks', () => {
  const seen = [];
  const res = runAll(PROBES, p => { seen.push(p.name); return p.name === 'verify-phase1' ? 1 : 0; });
  assert.deepEqual(seen, PROBES.map(p => p.name));
  assert.deepEqual(res.filter(r => r.verdict === 'block').map(r => r.name), ['verify-phase1']);
});

test('drift check: an unreachable source is marked unavailable, not as drift', async () => {
  const start = Date.parse('2026-08-01T00:00:00Z');
  const points = Array.from({ length: 60 }, (_, i) => ({ d: new Date(start + i * 86_400_000).toISOString().slice(0, 10), v: 30 }));
  const down = async () => { throw new Error('429'); };
  const r = await driftCheck({ points }, { fetchers: { fetchOfacDates: down, fetchDailyPrices: down }, nowMs: Date.parse('2026-11-01T00:00:00Z') });
  assert.equal(r.ok, false);
  assert.equal(r.unavailable, true);
});

test('leak scan: --required fails with no pattern; without it the scan is skipped', () => {
  const script = path.join(__dirname, '..', 'leak-scan.js');
  const env = { ...process.env };
  delete env.LEAK_DENYLIST;
  const run = (args, e = env) => spawnSync(process.execPath, [script, ...args, __filename], { env: e, encoding: 'utf8' }).status;
  assert.equal(run(['--required']), 1);
  assert.equal(run([]), 0);
  assert.equal(run(['--required'], { ...env, LEAK_DENYLIST: 'zz+no-such-text-qq'.replace('no-such', 'x{9}') }), 0);
});
