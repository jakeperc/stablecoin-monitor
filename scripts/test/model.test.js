const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../../src/js/model.js');
const F = require('../../src/js/lib/format.js');

const NOW = Date.parse('2026-12-22T15:00:00Z');
const day = (date, n, sdn = 0) => ({ date, n, evm: 0, tron: n, sdn });
const fz = { series: [day('2026-12-20', 3), day('2026-12-21', 5)], bursts: [], reach: { families: [] } };
const log = (as_of, added_30d = 508) => ({ as_of, added_30d, baseline_30d: 418 });

test('the headline says "past 30 days" for a current freeze log and gives dates for an old one', () => {
  assert.equal(M.freezeModel(fz, log('2026-12-22'), NOW).headline, 'Tether froze 508 addresses in the past 30 days, 22% above its usual pace.');
  assert.equal(M.freezeModel(fz, log('2026-12-01'), NOW).headline, 'Tether froze 508 addresses in the 30 days to 21 December 2026, 22% above its usual pace.');
});

test('a pace within 5% of usual reads as about, and a slower one as below', () => {
  assert.equal(F.versus(104, 100), 'about');
  assert.equal(F.versus(80, 100), '20% below');
});

test('the peg sentence names the furthest coin and counts the ones near $1', () => {
  const row = (sym, price) => ({ sym, price, mcap: 1e9 });
  assert.equal(M.pegModel([row('USDT', 0.9991), row('USDP', 0.996)]).head, 'All two coins are within half a percent of $1. USDP is furthest, 0.40% below.');
  assert.equal(M.pegModel([row('USDT', 1), row('USDP', 0.98)]).head, 'One of two coins is within half a percent of $1. USDP is furthest, 2.00% below.');
  assert.equal(M.pegModel([row('USDT', 1), row('DAI', 1)]).head, 'All two coins are within half a percent of $1. USDT is furthest, at $1.');
  assert.equal(M.pegModel([{ sym: 'USDT', price: null }]), null);
});

const genius = { id: 'genius', title: 'GENIUS Act', full: 'x', status: 'Enacted', key_date: '2025-07-18', countdown_to: '2027-01-18' };
const notice = { num: '1', title: 't', type: 'Notice', date: '2026-12-14', closes: '2027-01-13', agencies: ['Treasury Department', 'Federal Deposit Insurance Corporation'], url: 'u' };
test('the rules sentence lists the next two dates, and says so when none are left', () => {
  assert.equal(M.ruleModel({ items: [notice] }, [genius], NOW).head, 'Comments on the FDIC’s notice close in 22 days. The GENIUS Act takes effect in 27 days.');
  const later = Date.parse('2027-02-01T00:00:00Z');
  const done = M.ruleModel({ items: [notice, { ...notice, num: '2', type: 'Rule', closes: null }] }, [genius], later);
  assert.equal(done.head, 'No rule dates are set. The latest final rule was published 14 December 2026.');
  assert.equal(done.rules[0].open, false);
  assert.equal(M.ruleModel(null, [], NOW).head, 'No rule dates are set.');
});

test('a measure left out of the score says why instead of showing a number', () => {
  const p = M.pressureModel({ score: 50, tempoScore: 60, pegScore: 40, regScore: null, blScore: null, count90: 60, baseline90: 50, maxDevBps: 20, excluded: [{ key: 'blacklist', label: 'freeze log', asOf: '2026-08-21' }] });
  assert.equal(p.band, 'moderate');
  assert.equal(p.parts[3].score, null);
  assert.equal(p.parts[3].text, 'Left out: last updated 21 August 2026');
  assert.equal(p.parts[2].text, 'Left out: no data');
  assert.equal(M.pressureModel(null), null);
});

test('a burst is tied to sanctions only when the detector says so', () => {
  const e = [{ name: 'SIM, Hyon Sop' }];
  assert.equal(M.burstText({ attribution_kind: 'observed', sdn_matched: 19, n: 125, sdn_entities: e }), '19 of 125 match sanctioned addresses, including Hyon Sop Sim.');
  assert.equal(M.burstText({ attribution_kind: 'unattributed', sdn_matched: 1, n: 60, sdn_entities: e }), 'No matching announcement found. 1 matches a sanctioned address.');
  assert.equal(M.burstText({ attribution_kind: 'unattributed', sdn_matched: 0, n: 60, sdn_entities: [] }), 'No matching announcement found.');
  const attribution = { operation: 'the Binance hack of 29 October', addresses: 12 };
  assert.equal(M.burstText({ attribution_kind: 'assessed', attribution, sdn_matched: 7, n: 124, sdn_entities: e }), '12 of 124 followed the Binance hack of 29 October. No announcement found for the rest.');
});

test('the score line names each measure that is not up to date', () => {
  assert.equal(M.liveLine({ live: 3, used: 3, total: 4, notes: ['freeze log excluded, as of 2026-08-21'] }, false), 'Three of four measures are up to date. Freeze log excluded, as of 21 August 2026.');
});
