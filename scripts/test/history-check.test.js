const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { formulaCheck, driftCheck } = require('../lib/history-check.js');
const { DAY, iso, scoreFor } = require('../lib/srpi-core.js');

// Synthetic primary sources: an OFAC document every other day, and gently moving pegs.
const NOW_MS = Date.parse('2026-11-30T12:00:00Z');
const today = Date.parse('2026-11-30T00:00:00Z');
const dates = [];
for (let i = 900; i >= 0; i -= 2) dates.push(iso(today - i * DAY));
const prices = (amp, off = 0) => {
  const m = new Map();
  for (let i = 0; i < 200; i++) m.set(iso(today - i * DAY), 1 - amp * (1 + Math.sin(i / 3)) - off);
  return m;
};
const usdt = prices(0.0004), usdc = prices(0.0002);

function history() {
  const points = [];
  for (let i = 90; i >= 1; i--) {
    const s = scoreFor(today - i * DAY, dates, usdt, usdc);
    if (s) points.push({ d: s.date, v: s.v, ver: 'v0', recon: true, in: s.in });
  }
  return { as_of: '2026-11-30', formula: 'v0', days: 90, points };
}
const fetchers = (u = usdt, c = usdc) => ({ fetchOfacDates: async () => dates, fetchDailyPrices: async id => (id === 'tether' ? u : c) });

test('formula check: the committed history re-derives exactly', () => {
  const h = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'data', 'srpi-history.json'), 'utf8'));
  const f = formulaCheck(h);
  assert.equal(f.ok, true, f.reason);
});

test('formula check: one tampered point fails', () => {
  const h = history();
  h.points[10].v += 3;
  const f = formulaCheck(h);
  assert.equal(f.ok, false);
  assert.equal(f.mismatches.length, 1);
});

test('formula check: too short a history fails', () => {
  const h = history();
  h.points = h.points.slice(0, 10);
  assert.match(formulaCheck(h).reason, /too short/);
});

test('drift check: sources that still say what was recorded pass', async () => {
  const d = await driftCheck(history(), { fetchers: fetchers(), nowMs: NOW_MS });
  assert.equal(d.ok, true, d.reason);
  assert.equal(d.over, 0);
  assert.ok(d.checked >= 10);
});

test('drift check: pervasive drift (a throttled or degraded fetch) fails', async () => {
  // The re-fetched USDT marks sit 20 bps lower than the ones the history was built from.
  const d = await driftCheck(history(), { fetchers: fetchers(prices(0.0004, 0.002)), nowMs: NOW_MS });
  assert.equal(d.ok, false);
  assert.match(d.reason, /drift beyond/);
});

test('drift check: unavailable sources fail rather than pass', async () => {
  const d = await driftCheck(history(), { fetchers: { fetchOfacDates: async () => { throw new Error('429'); }, fetchDailyPrices: async () => usdt }, nowMs: NOW_MS });
  assert.equal(d.ok, false);
  assert.match(d.reason, /sources unavailable/);
});
