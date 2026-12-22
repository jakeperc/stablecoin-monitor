const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { gateFreezeLog, gateSdn, gateHistory, MAX_CHAIN_DROP } = require('../lib/data-gates.js');
const { freezeLog, sdnExtract } = require('./fixtures.js');

const NOW_MS = Date.parse('2026-11-30T12:00:00Z');

test('freeze log: an unchanged candidate passes', () => {
  const prev = freezeLog();
  const g = gateFreezeLog(freezeLog(), prev);
  assert.deepEqual(g, { ok: true, reasons: [] });
});

test('freeze log: a fall of exactly 30% on one chain passes', () => {
  assert.equal(MAX_CHAIN_DROP, 0.30);
  const g = gateFreezeLog(freezeLog({ eth: 70 }), freezeLog({ eth: 100 }));
  assert.equal(g.ok, true, g.reasons.join('; '));
});

test('freeze log: a fall of more than 30% on one chain fails and names the chain', () => {
  const g = gateFreezeLog(freezeLog({ eth: 69, tron: 400 }), freezeLog({ eth: 100, tron: 400 }));
  assert.equal(g.ok, false);
  assert.equal(g.reasons.length, 1);
  assert.match(g.reasons[0], /^ethereum 365-day total fell from 100 to 69/);
});

test('freeze log: a fall on Tron is checked separately from Ethereum', () => {
  const g = gateFreezeLog(freezeLog({ eth: 200, tron: 100 }), freezeLog({ eth: 100, tron: 400 }));
  assert.equal(g.ok, false);
  assert.match(g.reasons.join(' '), /tron 365-day total fell from 400 to 100/);
});

test('freeze log: a source error fails even when the numbers look fine', () => {
  const g = gateFreezeLog(freezeLog(), freezeLog(), { sourceError: 'Blockscout error reply' });
  assert.equal(g.ok, false);
  assert.match(g.reasons[0], /source reported an error/);
});

test('freeze log: an empty chain fails (an empty year is a failed scan)', () => {
  const g = gateFreezeLog(freezeLog({ eth: 0 }), null);
  assert.equal(g.ok, false);
  assert.match(g.reasons.join(' '), /ethereum\.total_365d is 0/);
});

test('freeze log: headline figures that do not follow from events[] fail', () => {
  const c = freezeLog();
  c.chains.tron.total_365d += 5;
  c.total_365d += 5;
  const g = gateFreezeLog(c, freezeLog());
  assert.equal(g.ok, false);
  assert.match(g.reasons.join(' '), /chains\.tron\.total_365d is 405 but events\[\] holds 400/);
});

test('freeze log: a candidate dated before the current file fails', () => {
  const g = gateFreezeLog(freezeLog({ asOf: '2026-11-01' }), freezeLog({ asOf: '2026-11-30' }));
  assert.equal(g.ok, false);
  assert.match(g.reasons.join(' '), /older than the current file/);
});

test('freeze log: a missing key or chain fails', () => {
  const c = freezeLog();
  delete c.chains.tron;
  assert.equal(gateFreezeLog(c, null).ok, false);
  const d = freezeLog();
  delete d.monthly;
  assert.match(gateFreezeLog(d, null).reasons.join(' '), /missing key\(s\): monthly/);
});

test('freeze log: with no previous file, a consistent candidate passes', () => {
  assert.equal(gateFreezeLog(freezeLog(), null).ok, true);
});

test('freeze log: the committed data/blacklist.json passes against itself', () => {
  const file = path.join(__dirname, '..', '..', 'data', 'blacklist.json');
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const g = gateFreezeLog(j, j);
  assert.equal(g.ok, true, g.reasons.join('; '));
});

test('SDN: a plausible extract passes; count, age and date problems fail', () => {
  assert.equal(gateSdn(sdnExtract(), sdnExtract({ asOf: '2026-11-20' }), { nowMs: NOW_MS }).ok, true);
  const short = sdnExtract();
  short.entries_parsed -= 1;
  assert.match(gateSdn(short, null, { nowMs: NOW_MS }).reasons.join(' '), /entries parsed/);
  assert.match(gateSdn(sdnExtract({ n: 299 }), null, { nowMs: NOW_MS }).reasons.join(' '), /only 299 addresses/);
  assert.match(gateSdn(sdnExtract({ asOf: '2026-09-01' }), null, { nowMs: NOW_MS }).reasons.join(' '), /outside 45 days/);
  assert.match(gateSdn(sdnExtract({ asOf: '2026-11-20' }), sdnExtract({ asOf: '2026-11-28' }), { nowMs: NOW_MS }).reasons.join(' '), /older than the current file/);
});

test('history: replaced only if both the formula and the live drift check pass', () => {
  const cand = { formula: 'v0', as_of: '2026-11-30', points: [] };
  const ok = { ok: true, reason: null };
  assert.equal(gateHistory(cand, null, { formula: ok, drift: ok }).ok, true);
  const drift = gateHistory(cand, null, { formula: ok, drift: { ok: false, reason: '9/12 sampled days drift' } });
  assert.equal(drift.ok, false);
  assert.match(drift.reasons[0], /live drift check: 9\/12/);
  assert.equal(gateHistory(cand, null, { formula: { ok: false, reason: 'mismatch' }, drift: ok }).ok, false);
  assert.equal(gateHistory(cand, null, { formula: ok, drift: null }).ok, false);
});
