const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../lib/stale-limits.js');
const { evaluateFreshness } = require('../check-freshness.js');

const DAY = 86_400_000;
const at = iso => Date.parse(iso);

test('stale limits: the owner-set values (1 Dec 2026)', () => {
  assert.equal(L.FREEZE_LOG_STALE_DAYS, 3);
  assert.equal(L.HISTORY_STALE_DAYS, 10);
  assert.equal(L.REGULATORY_STALE_DAYS, 45);
  assert.equal(L.SDN_STALE_DAYS, 45);
  assert.equal(L.BUILD_STALE_DAYS, 3);
});

test('stale limits: each is its own literal, not borrowed from the SDN limit', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'stale-limits.js'), 'utf8');
  for (const name of ['FREEZE_LOG_STALE_DAYS', 'HISTORY_STALE_DAYS', 'REGULATORY_STALE_DAYS']) {
    assert.match(src, new RegExp(`const ${name} = \\d+;`), `${name} is a number literal`);
  }
});

// A date-only as-of counts from 00:00 UTC that day. Fresh up to and including the
// limit; one millisecond past it is stale.
for (const [name, limit] of [['FREEZE_LOG', 3], ['HISTORY', 10], ['REGULATORY', 45], ['SDN', 45]]) {
  test(`stale limits: ${name} boundary at ${limit} days`, () => {
    const asOf = '2026-11-01';
    const edge = at('2026-11-01T00:00:00Z') + limit * DAY;
    assert.equal(L.isFresh(asOf, L[`${name}_STALE_DAYS`], edge - DAY), true, 'a day inside the limit');
    assert.equal(L.isFresh(asOf, L[`${name}_STALE_DAYS`], edge), true, 'exactly at the limit');
    assert.equal(L.isFresh(asOf, L[`${name}_STALE_DAYS`], edge + 1), false, 'one millisecond past it');
  });
}

test('stale limits: a date more than a day ahead is not fresh; an unreadable one is not either', () => {
  const now = at('2026-12-01T12:00:00Z');
  assert.equal(L.isFresh('2026-12-02', 3, now), true);     // 0.5 days ahead: clock skew, tolerated
  assert.equal(L.isFresh('2026-12-03', 3, now), false);    // 1.5 days ahead
  assert.equal(L.isFresh('not a date', 3, now), false);
  assert.equal(L.isFresh(null, 3, now), false);
});

test('freshness check: each item fails one millisecond past its own limit', () => {
  const page = {
    meta: { last_built: '2026-11-30T00:00:00Z' },
    screening: { as_of: '2026-11-01' },
    blacklist: { as_of: '2026-11-27' },
    srpi_history: [{ d: '2026-11-20', v: 50 }],
    regulatory: { as_of: '2026-10-16' },
    spotlight: { as_of: '2026-01-01' },
  };
  // 2026-11-30T00:00Z: freeze log 3 days, history 10, regulatory 45, SDN 29, build 0.
  const edge = at('2026-11-30T00:00:00Z');
  assert.deepEqual(evaluateFreshness(page, [], edge).failures, []);
  const past = evaluateFreshness(page, [], edge + 1).failures.join(' | ');
  assert.match(past, /freeze_log is 3 days old \(as of 2026-11-27; limit 3 days\)/);
  assert.match(past, /srpi_history is 10 days old \(as of 2026-11-20; limit 10 days\)/);
  assert.match(past, /regulatory is 45 days old \(as of 2026-10-16; limit 45 days\)/);
  assert.doesNotMatch(past, /sdn|build|spotlight/);
});
