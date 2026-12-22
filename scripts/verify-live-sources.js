#!/usr/bin/env node
const assert = require('node:assert/strict');
const {
  fetchTronAdded30d,
  fetchCongressMilestones,
} = require('../src/js/lib/live-sources.js');

const NOW = Date.parse('2026-09-29T12:00:00Z');
const TRON = 'https://api.trongrid.io/v1/contracts/TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t/events';
const address = digit => '0x' + digit.repeat(40);
const event = (digit, at = NOW - 86_400_000) => ({
  result: { _user: address(digit) }, block_timestamp: at,
});

async function main() {
  let calls = 0;
  const tron = await fetchTronAdded30d(async url => {
    calls++;
    assert.ok(url.startsWith(TRON));
    if (calls === 1) assert.ok(url.includes('min_timestamp='));
    if (calls === 1) return { success: true, data: [event('1'), event('2')], meta: { links: { next: `${TRON}?fingerprint=next` } } };
    return { success: true, data: [event('1'), event('3')], meta: { links: {} } };
  }, NOW);
  assert.deepEqual({ count: tron.count, pages: tron.pages, windowDays: tron.windowDays }, { count: 3, pages: 2, windowDays: 30 });
  await assert.rejects(fetchTronAdded30d(async () => ({ success: true, data: [event('1', NOW - 31 * 86_400_000)] }), NOW), /outside/);
  await assert.rejects(fetchTronAdded30d(async () => ({ success: true, data: [], meta: { links: { next: 'https://example.com/' } } }), NOW), /left the event endpoint/);
  await assert.rejects(fetchTronAdded30d(async url => ({ success: true, data: [], meta: { links: { next: url } } }), NOW), /pagination incomplete/);

  const milestones = [
    { id: 'genius', status: 'Enacted', status_tone: 'ok', note: 'Curated law note', countdown_to: '2027-01-18' },
    { id: 'clarity', status: 'Cloture failed', status_tone: 'warn', note: 'Curated vote note' },
  ];
  const checked = await fetchCongressMilestones(async url => ({ bill: {
    latestAction: { actionDate: url.includes('/hr/') ? '2026-10-01' : '2025-07-18', text: 'Official action text' },
    laws: url.includes('/s/') ? [{ number: '119-27' }] : [],
  } }), milestones, '2026-09-29', NOW);
  assert.equal(checked.checked, 2);
  assert.equal(checked.expected, 2);
  assert.equal(checked.milestones[0].status, 'Enacted');
  assert.equal(checked.milestones[0].countdown_to, '2027-01-18');
  assert.equal(checked.milestones[1].status, 'New action');
  assert.ok(checked.milestones[1].note.includes('newer congressional action'));

  const fallback = await fetchCongressMilestones(async () => { throw Error('quota'); }, milestones, '2026-09-29', NOW);
  assert.equal(fallback.checked, 0);
  assert.deepEqual(fallback.milestones, milestones);
  console.log('[verify-live-sources] browser feed parsing, integrity guards, and fallback passed');
}

main().catch(e => { console.error(e); process.exitCode = 1; });
