// Fixture builders for the offline tests. Synthetic addresses and dates only; nothing
// here is presented as real data.
const crypto = require('node:crypto');
const { hexToTronBase58 } = require('../lib/screening-core.js');
const { DAY, addFirstSeen, assembleBlacklist } = require('../lib/blacklist-core.js');

const NOW = Date.parse('2026-11-30T12:00:00Z') / 1000;   // fixed window end, unix seconds
const hex = n => '0x' + n.toString(16).padStart(40, '0');

// A consistent freeze log with `eth` and `tron` events spread over the window.
function freezeLog({ eth = 100, tron = 400, now = NOW, asOf = '2026-11-30' } = {}) {
  const ethSeen = new Map(), tronSeen = new Map();
  for (let i = 0; i < eth; i++) addFirstSeen(ethSeen, hex(i + 1), now - Math.floor((i * 360 / eth) * DAY) - 60);
  for (let i = 0; i < tron; i++) addFirstSeen(tronSeen, hex(100000 + i), now - Math.floor((i * 360 / tron) * DAY) - 60);
  return assembleBlacklist({
    ethSeen, tronSeen, now, asOf,
    sources: { ethereum: 'fixture', tron: 'fixture' },
    comment: 'test fixture',
  });
}

// A minimal SDN extract that passes the plausibility gates.
function sdnExtract({ asOf = '2026-11-28', n = 300, records = 16000 } = {}) {
  const addresses = Array.from({ length: n }, (_, i) => ({ uid: i, name: 'Fixture', sdnType: 'Entity', programs: ['X'], currency: 'ETH', address: hex(i + 7) }));
  return { as_of: asOf, record_count: records, entries_parsed: records, total_addresses: n, total_entities: n, by_currency: { ETH: n }, addresses };
}

// freeze-ledger release files: CSV text from rows, plus latest.json and the
// verification report that agree with it.
const COLS = ['event_id', 'chain', 'issuer', 'token', 'action', 'address', 'owner_address', 'amount',
  'block_number', 'block_time', 'tx_hash', 'log_index', 'issuer_internal', 'evidence_id', 'indexed_at'];
let txn = 0;
function ledgerRow({ chain = 'ethereum', issuer = 'tether', token = 'USDT', action = 'freeze', n, ts, internal = false, address }) {
  const addr = address || (chain === 'tron' ? hexToTronBase58(hex(n)) : hex(n));
  const tx = '0x' + (++txn).toString(16).padStart(64, '0');
  return {
    event_id: `${chain}:${tx}:0`, chain, issuer, token, action, address: addr, owner_address: '', amount: action === 'destroy' ? '1.000000' : '',
    block_number: String(1000 + txn), block_time: new Date(ts * 1000).toISOString().replace('.000Z', 'Z'), tx_hash: tx, log_index: '0',
    issuer_internal: internal ? 'true' : '', evidence_id: 'ev_fixture', indexed_at: '2026-11-30T12:00:00Z',
  };
}
function ledgerRelease(rows, { runAt = '2026-11-30T12:00:00Z', notes = {}, failed = 0, complete = true } = {}) {
  const csv = Buffer.from([COLS.join(','), ...rows.map(r => COLS.map(c => r[c]).join(','))].join('\n') + '\n');
  const latest = {
    coverage: {
      'ethereum:USDT': { complete, note: complete ? '' : 'not indexed yet' },
      'tron:USDT': { complete: true, note: '' },
    },
    files: { 'freeze_events.csv': { sha256: crypto.createHash('sha256').update(csv).digest('hex') } },
    last_run: { run: { at: runAt, chains: [
      { chain: 'ethereum', notes: notes.ethereum || [] },
      { chain: 'tron', notes: notes.tron || [] },
    ] } },
  };
  const verification = { failed, checks: [{ check: 'schema.rows', status: failed ? 'fail' : 'ok', detail: 'fixture' }] };
  return { csvBytes: csv, latest, verification };
}

module.exports = { NOW, hex, freezeLog, sdnExtract, ledgerRow, ledgerRelease, COLS };
