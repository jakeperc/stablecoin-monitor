const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCsv, deriveFromLedger, sourceProblems } = require('../lib/freezes-core.js');
const { DAY, freezeLogSource } = require('../lib/blacklist-core.js');
const { NOW, hex, ledgerRow, ledgerRelease } = require('./fixtures.js');
const { logsFromBlockscout } = require('../fetch-blacklist.js');

const rows = () => [
  ledgerRow({ chain: 'ethereum', n: 1, ts: NOW - 10 * DAY }),
  ledgerRow({ chain: 'ethereum', n: 1, ts: NOW - 5 * DAY }),                     // repeat freeze: counted once, at the first
  ledgerRow({ chain: 'ethereum', action: 'unfreeze', n: 1, ts: NOW - 7 * DAY }),  // not tracked
  ledgerRow({ chain: 'tron', n: 2, ts: NOW - 40 * DAY }),
  ledgerRow({ chain: 'tron', action: 'destroy', n: 2, ts: NOW - 30 * DAY }),      // not tracked
  ledgerRow({ chain: 'tron', n: 3, ts: NOW - 370 * DAY }),                        // first freeze in the lookback's extra days...
  ledgerRow({ chain: 'tron', n: 3, ts: NOW - 100 * DAY }),                        // ...so this one is not a first freeze: dropped
  ledgerRow({ chain: 'tron', n: 4, ts: NOW - 400 * DAY }),                        // outside the lookback...
  ledgerRow({ chain: 'tron', n: 4, ts: NOW - 200 * DAY }),                        // ...so this one is its first: kept
  ledgerRow({ chain: 'tron', n: 5, ts: NOW - 1 * DAY, internal: true }),          // issuer-internal: excluded
  ledgerRow({ chain: 'base', issuer: 'circle', token: 'USDC', n: 6, ts: NOW - 3 * DAY }),
  ledgerRow({ chain: 'ethereum', issuer: 'circle', token: 'USDC', n: 7, ts: NOW - 3 * DAY }),
  ledgerRow({ chain: 'ethereum', n: 8, ts: NOW + 60 }),                           // after the run: not in this release's window
];

test('CSV parser: quoted fields, doubled quotes and CRLF', () => {
  const head = 'event_id,chain,issuer,token,action,address,owner_address,amount,block_number,block_time,tx_hash,log_index,issuer_internal,evidence_id,indexed_at';
  const r = parseCsv(`${head}\r\n"a,b",ethereum,tether,USDT,freeze,${hex(1)},,"1,5""x",1,2026-01-01T00:00:00Z,0x1,0,,ev,2026-01-01T00:00:00Z\r\n`);
  assert.equal(r.length, 1);
  assert.equal(r[0].event_id, 'a,b');
  assert.equal(r[0].amount, '1,5"x');
  assert.throws(() => parseCsv('event_id,chain\n1,2\n'), /lacks column/);
});

test('derivation: Tether USDT freezes on Ethereum and Tron, first freeze per address, 365 days', () => {
  const { out, freezeRows } = deriveFromLedger({ ...ledgerRelease(rows()), tag: 'v2026.11.30' });
  assert.equal(out.as_of, '2026-11-30');
  assert.equal(out.chains.ethereum.total_365d, 1);
  assert.equal(out.chains.tron.total_365d, 2);              // n=2 and n=4; n=3 dropped; n=5 internal
  assert.equal(out.total_365d, 3);
  assert.equal(out.added_30d, 1);                           // only ethereum n=1 (10 days)
  assert.equal(freezeRows, 6);                              // freeze rows inside the 375-day lookback
  const eth = out.events.find(e => e.chain === 'ethereum');
  assert.equal(eth.address, hex(1));
  assert.equal(eth.ts, NOW - 10 * DAY);
  const tron = out.events.filter(e => e.chain === 'tron').map(e => e.address).sort();
  assert.deepEqual(tron, [hex(2), hex(4)]);                 // Base58Check converted back to 0x hex
  assert.deepEqual(Object.keys(out), ['_comment', 'as_of', 'input_version', 'transition_on', 'scope', 'window_days',
    'added_30d', 'baseline_30d', 'total_365d', 'monthly', 'chains', 'events']);
  assert.match(out.chains.tron.source, /freeze-ledger\/blob\/v2026\.11\.30\/data\/freeze_events\.csv/);
});

test('source checks: a failed verifier, incomplete coverage, a hash mismatch or a stopped run blocks the release', () => {
  const r = rows();
  assert.throws(() => deriveFromLedger({ ...ledgerRelease(r, { failed: 1 }), tag: 't' }), /verify\.py reported 1 failure/);
  assert.throws(() => deriveFromLedger({ ...ledgerRelease(r, { complete: false }), tag: 't' }), /coverage for ethereum:USDT is not complete/);
  const rel = ledgerRelease(r);
  rel.latest.files['freeze_events.csv'].sha256 = '0'.repeat(64);
  assert.throws(() => deriveFromLedger({ ...rel, tag: 't' }), /does not match latest\.json/);
  assert.throws(() => deriveFromLedger({ ...ledgerRelease(r, { notes: { tron: ['stopped AddedBlackList after 1500 calls; resume later'] } }), tag: 't' }), /resume later/);
  const warn = sourceProblems(ledgerRelease(r, { notes: { tron: ['no TronGrid API key (FL_TRON_API_KEY); using the keyless rate limit'] } }));
  assert.deepEqual(warn.problems, []);
  assert.equal(warn.warnings.length, 1);
});

test('source checks: a value outside the documented enums stops the run', () => {
  const r = rows();
  r.push(ledgerRow({ chain: 'ethereum', action: 'seize', n: 9, ts: NOW - DAY }));
  assert.throws(() => deriveFromLedger({ ...ledgerRelease(r), tag: 't' }), /undocumented values: action=seize/);
});

test('source label: a snapshot names the source that wrote it, read from the file', () => {
  const { out } = deriveFromLedger({ ...ledgerRelease(rows()), tag: 'v2026.11.30' });
  assert.deepEqual(freezeLogSource(out), {
    kind: 'freeze-ledger', label: 'freeze-ledger v2026.11.30', tag: 'v2026.11.30',
    url: 'https://github.com/jakeperc/freeze-ledger/blob/v2026.11.30/data/freeze_events.csv',
  });
  const scan = { chains: {
    ethereum: { source: 'https://eth.blockscout.com/api (module=logs, AddedBlackList) — keyless' },
    tron: { source: 'https://api.trongrid.io (contract events, AddedBlackList) — keyless' },
  } };
  assert.deepEqual(freezeLogSource(scan), { kind: 'scan', label: 'Blockscout + TronGrid' });
  assert.deepEqual(freezeLogSource({ as_of: '2026-07-01' }), { kind: 'scan', label: 'Blockscout' });   // v1: no chains{}
  assert.equal(freezeLogSource({ chains: { ethereum: {}, tron: {} } }).kind, 'unknown');
  assert.equal(freezeLogSource(null), null);
});

test('Blockscout: a list is logs, "No logs found" is empty, anything else is an error', () => {
  assert.deepEqual(logsFromBlockscout({ status: '1', message: 'OK', result: [{ data: '0x' }] }), [{ data: '0x' }]);
  assert.deepEqual(logsFromBlockscout({ status: '0', message: 'No logs found', result: [] }), []);
  assert.deepEqual(logsFromBlockscout({ status: '0', message: 'No logs found', result: null }), []);
  assert.throws(() => logsFromBlockscout({ status: '0', message: 'NOTOK', result: 'Max rate limit reached' }), /Blockscout error reply/);
  assert.throws(() => logsFromBlockscout(null), /Blockscout error reply/);
});
