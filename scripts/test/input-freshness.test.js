const test = require('node:test');
const assert = require('node:assert/strict');
const { srpiInputFreshness } = require('../../src/js/lib/input-freshness.js');

const NOW = Date.parse('2026-11-30T15:00:00Z');
// A reading in the shape computeSrpi returns, with nothing excluded. The exclusion
// cases are built with computeSrpi itself in srpi-score.test.js.
const detail = { regScore: 40, blScore: 44, excluded: [] };

test('an input the score excluded is not live, not used, and is named as excluded with its date', () => {
  const ex = { regScore: 40, blScore: null, excluded: [{ key: 'blacklist', label: 'freeze log', asOf: '2026-08-21', limitDays: 3 }] };
  const f = srpiInputFreshness({ detail: ex, fetched: { tempo: true, peg: true, reg: true }, blacklistAsOf: '2026-08-21', nowMs: NOW });
  assert.equal(f.live, 3);
  assert.equal(f.used, 3);
  assert.equal(f.excluded, 1);
  assert.deepEqual(f.notes, ['freeze log excluded, as of 2026-08-21']);
});

test('a reading cached by an older page (no excluded list) still names a stale freeze log with its date', () => {
  const f = srpiInputFreshness({ detail: { regScore: 40, blScore: 44 }, fetched: { tempo: true, peg: true, reg: true }, regulatoryAsOf: '2026-09-29', blacklistAsOf: '2026-08-21', nowMs: NOW });
  assert.equal(f.live, 3);
  assert.deepEqual(f.notes, ['freeze log as of 2026-08-21']);
});

test('a freeze log within its limit counts as live', () => {
  const f = srpiInputFreshness({ detail, fetched: { tempo: true, peg: true, reg: true }, blacklistAsOf: '2026-11-29', nowMs: NOW });
  assert.equal(f.live, 4);
  assert.deepEqual(f.notes, []);
});

test('a value restored from an earlier visit is not live', () => {
  const f = srpiInputFreshness({ detail, fetched: { tempo: true, peg: false, reg: true }, at: { peg: Date.parse('2026-11-28T09:00:00Z') }, blacklistAsOf: '2026-11-29', nowMs: NOW });
  assert.equal(f.live, 3);
  assert.deepEqual(f.notes, ['peg data as of 2026-11-28']);
});

test('without the docket, regulatory proximity runs on the curated milestones: live while fresh', () => {
  const f = srpiInputFreshness({ detail, fetched: { tempo: true, peg: true, reg: false }, regulatoryAsOf: '2026-11-01', blacklistAsOf: '2026-11-29', nowMs: NOW });
  assert.equal(f.live, 4);
  assert.deepEqual(f.notes, []);
});

test('a reading cached by an older page (no excluded list) still names stale milestones with their date', () => {
  const f = srpiInputFreshness({ detail: { regScore: 40, blScore: 44 }, fetched: { tempo: true, peg: true, reg: false }, regulatoryAsOf: '2026-09-29', blacklistAsOf: '2026-11-29', nowMs: NOW });
  assert.deepEqual(f.notes, ['regulatory milestones as of 2026-09-29']);
});

test('a dropped input is neither live nor named', () => {
  const f = srpiInputFreshness({ detail: { regScore: null, blScore: 44 }, fetched: { tempo: true, peg: true, reg: true }, blacklistAsOf: '2026-11-29', nowMs: NOW });
  assert.equal(f.used, 3);
  assert.equal(f.live, 3);
  assert.deepEqual(f.notes, []);
});

test('no SRPI, nothing to count', () => {
  assert.deepEqual(srpiInputFreshness({ detail: null, nowMs: NOW }).live, 0);
});
