const test = require('node:test');
const assert = require('node:assert/strict');
const { computeSrpi, srpiVersion, SRPI_WEIGHTS: W, SRPI_FORMULA } = require('../../src/js/lib/srpi-score.js');
const { srpiInputFreshness, srpiInputLabel } = require('../../src/js/lib/input-freshness.js');

// Fixed clock and fixture readings; nothing here touches the network.
const NOW = Date.parse('2026-11-30T15:00:00Z');
const DAY = 86_400_000;
const pegs = [{ id: 'tether', price: 1.001 }, { id: 'usd-coin', price: 0.9995 }];   // 10 bps -> peg 20
const ofac = { count90: 30, baseline90: 25 };                                          // tempo 60
const docket = { items: [{ closes: '2026-12-31' }], updated: NOW };                   // 31 days -> reg 62
const milestones = [{ countdown_to: '2027-01-14' }];                                  // 45 days -> reg 50
const freezeLog = asOf => ({ as_of: asOf, added_30d: 760, baseline_30d: 400, chains: { ethereum: {}, tron: {} } });   // blacklist 95

const mean = parts => Math.round(parts.reduce((a, [w, s]) => a + w * s, 0) / parts.reduce((a, [w]) => a + w, 0));
const live = { tempo: true, peg: true, reg: true };

test('SRPI: a fresh freeze log is counted, with all four weights', () => {
  const d = computeSrpi(pegs, ofac, docket, milestones, freezeLog('2026-11-29'), { regulatoryAsOf: '2026-11-01', nowMs: NOW });
  assert.deepEqual([d.tempoScore, d.pegScore, d.regScore, d.blScore], [60, 20, 62, 95]);
  assert.equal(d.inputsUsed, 4);
  assert.deepEqual(d.excluded, []);
  assert.equal(d.score, mean([[W.tempo, 60], [W.peg, 20], [W.reg, 62], [W.blacklist, 95]]));
  assert.equal(d.score, 54);
});

test('SRPI: a freeze log past its limit is excluded, and the score is the weighted mean of the other three', () => {
  const d = computeSrpi(pegs, ofac, docket, milestones, freezeLog('2026-08-21'), { regulatoryAsOf: '2026-11-01', nowMs: NOW });
  assert.equal(d.blScore, null);
  assert.equal(d.inputsUsed, 3);
  assert.deepEqual(d.excluded, [{ key: 'blacklist', label: 'freeze log', asOf: '2026-08-21', limitDays: 3 }]);
  assert.equal(d.score, mean([[W.tempo, 60], [W.peg, 20], [W.reg, 62]]));
  assert.equal(d.score, 46);
  assert.equal(d.blAsOf, '2026-08-21', 'the snapshot date stays on the reading for the label');
});

test('SRPI: the freeze log counts at exactly its limit and is excluded one millisecond later', () => {
  const edge = Date.parse('2026-11-27T00:00:00Z') + 3 * DAY;
  const at = nowMs => computeSrpi(pegs, ofac, docket, milestones, freezeLog('2026-11-27'), { regulatoryAsOf: '2026-11-01', nowMs });
  assert.equal(at(edge).inputsUsed, 4);
  assert.equal(at(edge + 1).inputsUsed, 3);
  assert.equal(at(edge + 1).excluded[0].key, 'blacklist');
});

test('SRPI: curated milestones on their own (no docket) are counted while fresh', () => {
  const d = computeSrpi(pegs, ofac, null, milestones, freezeLog('2026-11-29'), { regulatoryAsOf: '2026-11-01', nowMs: NOW });
  assert.equal(d.regScore, 50);
  assert.deepEqual(d.excluded, []);
  assert.equal(d.score, mean([[W.tempo, 60], [W.peg, 20], [W.reg, 50], [W.blacklist, 95]]));
});

test('SRPI: curated milestones on their own past their limit are excluded', () => {
  const d = computeSrpi(pegs, ofac, null, milestones, freezeLog('2026-11-29'), { regulatoryAsOf: '2026-09-29', nowMs: NOW });
  assert.equal(d.regScore, null);
  assert.equal(d.regDays, null);
  assert.deepEqual(d.excluded, [{ key: 'reg', label: 'regulatory milestones', asOf: '2026-09-29', limitDays: 45 }]);
  assert.equal(d.score, mean([[W.tempo, 60], [W.peg, 20], [W.blacklist, 95]]));
});

test('SRPI: with a docket in hand (fetched or cached), old milestones do not exclude the regulatory input', () => {
  const d = computeSrpi(pegs, ofac, docket, milestones, freezeLog('2026-11-29'), { regulatoryAsOf: '2026-09-29', nowMs: NOW });
  assert.equal(d.regScore, 62);
  assert.deepEqual(d.excluded, []);
});

test('SRPI: both snapshots stale leaves the live spine, renormalized', () => {
  const d = computeSrpi(pegs, ofac, null, milestones, freezeLog('2026-08-21'), { regulatoryAsOf: '2026-09-29', nowMs: NOW });
  assert.equal(d.inputsUsed, 2);
  assert.deepEqual(d.excluded.map(x => x.key), ['reg', 'blacklist']);
  assert.equal(d.score, mean([[W.tempo, 60], [W.peg, 20]]));
});

test('SRPI: withheld without tempo or peg; the clock must be passed in', () => {
  assert.equal(computeSrpi(null, ofac, docket, milestones, freezeLog('2026-11-29'), { nowMs: NOW }), null);
  assert.throws(() => computeSrpi(pegs, ofac, docket, milestones, freezeLog('2026-11-29')), /nowMs is required/);
});

test('SRPI version: v1.2 with a two-chain freeze log; v1 for an Ethereum-only file', () => {
  assert.equal(SRPI_FORMULA, 'v1.2');
  assert.equal(srpiVersion(freezeLog('2026-11-29')), 'v1.2');
  assert.equal(srpiVersion({ as_of: '2026-06-01', added_30d: 1, baseline_30d: 1 }), 'v1');
  assert.equal(computeSrpi(pegs, ofac, docket, milestones, freezeLog('2026-11-29'), { nowMs: NOW }).ver, 'v1.2');
});

test('label: a stale freeze log is named as excluded, with its date', () => {
  const detail = computeSrpi(pegs, ofac, docket, milestones, freezeLog('2026-08-21'), { regulatoryAsOf: '2026-11-01', nowMs: NOW });
  const fr = srpiInputFreshness({ detail, fetched: live, regulatoryAsOf: '2026-11-01', blacklistAsOf: '2026-08-21', nowMs: NOW });
  assert.equal(fr.live, 3);
  assert.equal(fr.used, 3);
  assert.equal(fr.excluded, 1);
  assert.equal(srpiInputLabel({ ver: detail.ver, detail, loading: false, freshness: fr }),
    'v1.2 — 3 of 4 inputs live · freeze log excluded, as of 2026-08-21');
});

test('label: a fresh freeze log is live and not named', () => {
  const detail = computeSrpi(pegs, ofac, docket, milestones, freezeLog('2026-11-29'), { regulatoryAsOf: '2026-11-01', nowMs: NOW });
  const fr = srpiInputFreshness({ detail, fetched: live, regulatoryAsOf: '2026-11-01', blacklistAsOf: '2026-11-29', nowMs: NOW });
  assert.equal(srpiInputLabel({ ver: detail.ver, detail, loading: false, freshness: fr }), 'v1.2 — 4 of 4 inputs live');
});

test('label: stale milestones on their own are named as excluded; fresh ones count as live', () => {
  const noDocket = { tempo: true, peg: true, reg: false };
  const stale = computeSrpi(pegs, ofac, null, milestones, freezeLog('2026-11-29'), { regulatoryAsOf: '2026-09-29', nowMs: NOW });
  const frStale = srpiInputFreshness({ detail: stale, fetched: noDocket, regulatoryAsOf: '2026-09-29', blacklistAsOf: '2026-11-29', nowMs: NOW });
  assert.equal(srpiInputLabel({ ver: stale.ver, detail: stale, loading: false, freshness: frStale }),
    'v1.2 — 3 of 4 inputs live · regulatory milestones excluded, as of 2026-09-29');
  const fresh = computeSrpi(pegs, ofac, null, milestones, freezeLog('2026-11-29'), { regulatoryAsOf: '2026-11-01', nowMs: NOW });
  const frFresh = srpiInputFreshness({ detail: fresh, fetched: noDocket, regulatoryAsOf: '2026-11-01', blacklistAsOf: '2026-11-29', nowMs: NOW });
  assert.equal(srpiInputLabel({ ver: fresh.ver, detail: fresh, loading: false, freshness: frFresh }), 'v1.2 — 4 of 4 inputs live');
});

test('label: a cached docket still counts and keeps its date; a stale freeze log beside it is excluded', () => {
  const detail = computeSrpi(pegs, ofac, docket, milestones, freezeLog('2026-08-21'), { regulatoryAsOf: '2026-09-29', nowMs: NOW });
  const fr = srpiInputFreshness({ detail, fetched: { tempo: true, peg: true, reg: false }, at: { reg: Date.parse('2026-11-28T09:00:00Z') },
    regulatoryAsOf: '2026-09-29', blacklistAsOf: '2026-08-21', nowMs: NOW });
  assert.equal(srpiInputLabel({ ver: detail.ver, detail, loading: false, freshness: fr }),
    'v1.2 — 2 of 4 inputs live · rulemaking docket as of 2026-11-28 · freeze log excluded, as of 2026-08-21');
});

test('label: before this load refreshes, and with SRPI withheld', () => {
  const detail = computeSrpi(pegs, ofac, docket, milestones, freezeLog('2026-11-29'), { nowMs: NOW });
  assert.equal(srpiInputLabel({ ver: 'v1.2', detail, loading: true, freshness: null }), 'v1.2 — cached reading · refreshing inputs');
  assert.equal(srpiInputLabel({ ver: 'v1.2', detail: null, loading: false, freshness: null }), 'v1.2 — 4 inputs');
});
