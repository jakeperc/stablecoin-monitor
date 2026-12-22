const test = require('node:test');
const assert = require('node:assert/strict');
const { summarize } = require('../lib/freezeops-core.js');

// Forty quiet days, then one day of 60 freezes.
const events = [];
const add = (i, n) => { for (let k = 0; k < n; k++) { const ts = Date.UTC(2026, 0, 1 + i) / 1000; events.push({ chain: 'tron', address: '0x' + String(events.length + 1).padStart(40, '0'), ts, date: new Date(ts * 1000).toISOString().slice(0, 10) }); } };
for (let i = 0; i < 40; i++) add(i, 2);
add(40, 60);
const log = { as_of: '2026-02-11', window_days: 365, events };
const sdn = { entities: [], addresses: [] };
const claim = (window_start, window_end) => ({ attributions: [{ window_start, window_end, operation: 'x', org: 'y', addresses: 12, basis: 'b', alternative: 'a', confidence: 'c', announcement_url: 'https://example.com' }] });

test('a claim inside the log must match a burst; one that has aged out is ignored', () => {
  assert.equal(summarize(log, sdn, claim('2026-02-10', '2026-02-10')).assessed_attributed, 1);
  assert.equal(summarize(log, sdn, claim('2026-01-10', '2026-01-10')).orphaned_attributions.length, 1);
  assert.equal(summarize(log, sdn, claim('2025-10-29', '2025-10-29')).orphaned_attributions.length, 0);
});
