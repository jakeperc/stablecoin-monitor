/*
 * screening-core.js — shared logic for the sanctions-screening pillar.
 *
 * Used by scripts/build.js (writer: computes the cross-reference block and the
 * shipped screening index) and scripts/verify-sdn.js (prover: re-derives the
 * same block and asserts the artifacts agree). Same rule as srpi-core.js: the
 * writer and the prover share one implementation or they drift.
 *
 * Address-format ground rules:
 *   - SDN lists Tron as base58check ("T…"); Tether's on-chain AddedBlackList
 *     events carry the raw 20-byte EVM-style hex. Conversion happens HERE, at
 *     build time, in both directions — SDN base58 → hex for the join (which
 *     checksum-validates every OFAC Tron address for free) and event hex →
 *     base58 for the shipped set. The browser only ever compares strings.
 *   - Key namespaces: 'evm' (0x + 40 hex, lowercased — ETH/USDT/USDC/ARB/…),
 *     'tron' (base58check as listed), 'btc' (bech32 lowercased, legacy as
 *     listed), 'xmr', 'other' (unrecognized formats kept verbatim). A legacy
 *     Omni-era USDT row with a BTC-format address lands in 'btc' — never
 *     force-fit into evm/tron.
 */

const crypto = require('node:crypto');
const { b58encode, b58decode } = require('./base58.js');

const sha256d = b => crypto.createHash('sha256').update(crypto.createHash('sha256').update(b).digest()).digest();

// 40-hex-char string (no 0x) -> "T…" base58check.
function hexToTronBase58(hex) {
  const clean = hex.replace(/^0x/, '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(clean)) throw new Error(`hexToTronBase58: bad hex ${hex}`);
  const body = Buffer.concat([Buffer.from([0x41]), Buffer.from(clean, 'hex')]);
  return b58encode(new Uint8Array([...body, ...sha256d(body).slice(0, 4)]));
}

// "T…" base58check -> lowercase 0x hex. Throws on shape or checksum mismatch —
// a typo'd OFAC address must fail loudly, not silently miss the join.
function tronBase58ToHex(t) {
  const raw = b58decode(t);
  if (raw.length !== 25 || raw[0] !== 0x41) throw new Error(`tron address bad shape: ${t}`);
  const body = Buffer.from(raw.slice(0, 21));
  if (!Buffer.from(raw.slice(21)).equals(sha256d(body).slice(0, 4))) {
    throw new Error(`tron address checksum mismatch: ${t}`);
  }
  return '0x' + body.slice(1).toString('hex');
}

// One SDN row -> { ns, key } matching namespace + comparison key. Chain is
// derived from the ADDRESS FORMAT, not the currency label — OFAC's "USDT"
// idType doesn't name the chain, and legacy rows exist in BTC format.
function normalizeSdnAddress(row) {
  const a = row.address.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return { ns: 'evm', key: a.toLowerCase() };
  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) {
    tronBase58ToHex(a); // checksum gate — throws on a bad address
    return { ns: 'tron', key: a };
  }
  if (/^bc1[02-9ac-hj-np-z]+$/i.test(a)) return { ns: 'btc', key: a.toLowerCase() };
  if (/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a)) return { ns: 'btc', key: a };
  if (/^[48][1-9A-HJ-NP-Za-km-z]{94}$/.test(a)) return { ns: 'xmr', key: a };
  return { ns: 'other', key: a };
}

const nsKey = (ns, key) => `${ns}:${key}`;

// Dedupe the raw extract into a lookup index: one entry per distinct address,
// carrying every SDN entity that lists it. This is what ships to the browser.
function buildScreeningIndex(sdn) {
  const map = new Map();
  for (const row of sdn.addresses) {
    const { ns, key } = normalizeSdnAddress(row);
    const k = nsKey(ns, key);
    if (!map.has(k)) map.set(k, { a: key, chain: ns, matches: [] });
    map.get(k).matches.push({ uid: row.uid, name: row.name, sdnType: row.sdnType, programs: row.programs, currency: row.currency });
  }
  return map;
}

// Blacklist event -> matching namespace + key (and the base58 display form for
// Tron, since events carry raw hex).
function normalizeEvent(ev) {
  const hex = ev.address.toLowerCase();
  if (ev.chain === 'tron') return { ns: 'tron', key: hexToTronBase58(hex) };
  return { ns: 'evm', key: hex };
}

// The cross-reference block. Primary direction is freeze-log → SDN: of the
// freezes Tether executed in the trailing window, how many hit OFAC-listed
// addresses? (The reverse — SDN → log — is reported second and scoped hard,
// because most SDN crypto designations predate the 365d window: a low match
// count there is window truncation, not issuer non-compliance.)
function crossReference(sdn, blacklist, spotlight) {
  const index = buildScreeningIndex(sdn);

  // SDN hex set for the tron join (avoids re-encoding every event twice).
  const sdnTronHex = new Set();
  const sdnEvm = new Set();
  for (const row of sdn.addresses) {
    const { ns, key } = normalizeSdnAddress(row);
    if (ns === 'tron') sdnTronHex.add(tronBase58ToHex(key));
    if (ns === 'evm') sdnEvm.add(key);
  }

  let matchedEvents = 0;
  const matchedByKey = new Map(); // nsKey -> { key, chain, frozen_on(first date), uids }
  for (const ev of blacklist.events) {
    const hex = ev.address.toLowerCase();
    const hit = ev.chain === 'tron' ? sdnTronHex.has(hex) : sdnEvm.has(hex);
    if (!hit) continue;
    matchedEvents++;
    const { ns, key } = normalizeEvent(ev);
    const k = nsKey(ns, key);
    if (!matchedByKey.has(k)) {
      const entry = index.get(k);
      matchedByKey.set(k, {
        key, chain: ns, frozen_on: ev.date,
        uids: entry ? [...new Set(entry.matches.map(m => m.uid))] : [],
        name: entry && entry.matches[0] ? entry.matches[0].name : null,
      });
    } else if (ev.date < matchedByKey.get(k).frozen_on) {
      matchedByKey.get(k).frozen_on = ev.date;
    }
  }
  const matches = [...matchedByKey.values()].sort((a, b) => a.frozen_on.localeCompare(b.frozen_on));

  // Secondary direction: SDN evm/tron keys found in the log, per chain.
  let sdnInLogEvm = 0, sdnInLogTron = 0;
  for (const m of matches) { if (m.chain === 'evm') sdnInLogEvm++; else if (m.chain === 'tron') sdnInLogTron++; }

  // Freeze-vs-designation offsets — ONLY where a designation date is curated in
  // spotlight.json (SDN.XML carries no per-entry listing dates; never inferred).
  // Negative = Tether froze before OFAC listed. Addresses whose freeze predates
  // the log window simply don't match — reported as unmatched, never estimated.
  const latencyCases = [];
  for (const c of spotlight.cases || []) {
    if (!c.designated) continue;
    const offsets = [];
    let inSet = 0;
    for (const a of c.addresses || []) {
      if (a.chain !== 'tron') continue;
      inSet++;
      const hit = matchedByKey.get(nsKey('tron', a.address));
      // An address can be listed on a different day from the case's main action.
      if (hit) offsets.push(Math.round((new Date(hit.frozen_on) - new Date(a.listed || c.designated)) / 86_400_000));
    }
    if (!inSet) continue;
    offsets.sort((x, y) => x - y);
    latencyCases.push({
      id: c.id, actor: c.actor, designated: c.designated,
      tron_addresses: inSet, matched_in_log: offsets.length,
      offsets_days: offsets,
      median_days: offsets.length ? offsets[Math.floor(offsets.length / 2)] : null,
    });
  }

  return {
    in: {
      sdn_as_of: sdn.as_of,
      blacklist_as_of: blacklist.as_of,
      window_days: blacklist.window_days,
      blacklist_events: blacklist.events.length,
      sdn_addresses: sdn.total_addresses,
      sdn_evm: sdnEvm.size,
      sdn_tron: sdnTronHex.size,
    },
    log_to_sdn: {
      matched_events: matchedEvents,
      matched_addresses: matches.length,
      of_events: blacklist.events.length,
    },
    sdn_in_log: {
      matched: sdnInLogEvm + sdnInLogTron,
      matched_evm: sdnInLogEvm,
      matched_tron: sdnInLogTron,
      of_relevant: sdnEvm.size + sdnTronHex.size,
    },
    matches,
    scope_note: 'The freeze log covers Tether AddedBlackList events on Ethereum + Tron for the trailing 365 days only. Absence from it does not mean not frozen: older freezes, other chains, and removals are all outside the log. Current freeze state is checked live against the USDT contract where possible.',
    latency: {
      basis: 'Designation dates are curated from primary OFAC records in data/spotlight.json; SDN.XML carries no per-entry listing dates. Negative offsets mean the issuer froze before OFAC listed.',
      cases: latencyCases,
    },
  };
}

module.exports = { sha256d, hexToTronBase58, tronBase58ToHex, normalizeSdnAddress, normalizeEvent, buildScreeningIndex, crossReference, nsKey };
