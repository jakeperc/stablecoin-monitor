const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { evaluateFreshness, payloadFrom } = require('../check-freshness.js');
const { scan } = require('../leak-scan.js');

const NOW = Date.parse('2026-11-30T12:00:00Z');
const page = over => ({
  meta: { last_built: '2026-11-29T10:17:00Z' },
  screening: { as_of: '2026-11-23' },
  blacklist: { as_of: '2026-11-29' },
  srpi_history: [{ d: '2026-11-28', v: 50 }],
  regulatory: { as_of: '2026-11-01' },
  spotlight: { as_of: '2026-07-29' },
  reserves: [{ sym: 'USDT', as_of: '2026-06-30' }],
  ...over,
});

test('freshness: everything inside its limit passes; editorial items without a limit never fail', () => {
  const r = evaluateFreshness(page(), [], NOW);
  assert.deepEqual(r.failures, []);
  assert.equal(r.rows.find(x => x.item === 'spotlight').status, 'no-limit');
});

test('freshness: a stale snapshot or an old build fails', () => {
  const r = evaluateFreshness(page({ blacklist: { as_of: '2026-08-21' }, meta: { last_built: '2026-11-26T10:00:00Z' } }), [], NOW);
  assert.equal(r.failures.length, 2);
  assert.match(r.failures.join(' '), /build is 4 days old/);
  assert.match(r.failures.join(' '), /freeze_log is 101 days old/);
});

test('freshness: an unexpired ack turns a stale item into a warning', () => {
  const r = evaluateFreshness(page({ blacklist: { as_of: '2026-08-21' } }), [{ item: 'freeze_log', reason: 'source swap pending', expires: '2026-12-15' }], NOW);
  assert.deepEqual(r.failures, []);
  assert.match(r.warnings[0], /freeze_log is 101 days old \(limit 3\), acknowledged until 2026-12-15/);
});

test('freshness: an expired or undated ack is itself a failure', () => {
  const stale = page({ blacklist: { as_of: '2026-08-21' } });
  const expired = evaluateFreshness(stale, [{ item: 'freeze_log', reason: 'x', expires: '2026-11-29' }], NOW);
  assert.match(expired.failures.join(' '), /ack for freeze_log expired on 2026-11-29/);
  assert.match(expired.failures.join(' '), /freeze_log is 101 days old/);
  const undated = evaluateFreshness(page(), [{ item: 'sdn', reason: 'x' }], NOW);
  assert.match(undated.failures.join(' '), /ack for sdn has no valid expiry date/);
});

test('freshness: a missing date fails', () => {
  const r = evaluateFreshness(page({ blacklist: null }), [], NOW);
  assert.match(r.failures.join(' '), /freeze_log has no date on the live site/);
});

test('freshness: the payload is read from the page HTML', () => {
  const html = '<script id="app-data">window.__DATA__ = {"meta":{"last_built":"x"}};</script>';
  assert.deepEqual(payloadFrom(html), { meta: { last_built: 'x' } });
  assert.throws(() => payloadFrom('<html></html>'), /no window.__DATA__/);
});

test('leak scan: counts matches per file without returning the text', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leak-test-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.json'), '{"x":"Fixture-Secret-1","y":"fixture-secret-2"}');
    fs.writeFileSync(path.join(dir, 'b.json'), '{"x":"clean"}');
    const hits = scan([path.join(dir, 'a.json'), path.join(dir, 'b.json')], 'fixture-secret-\\d');
    assert.deepEqual(hits.map(h => [path.basename(h.file), h.count]), [['a.json', 2]]);
    assert.throws(() => scan([path.join(dir, 'b.json')], '('), SyntaxError);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
