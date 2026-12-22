#!/usr/bin/env node
/*
 * SDN screening-integrity probe.
 *
 * Same philosophy as verify-history.js: offline and exact where possible,
 * against recorded inputs and known ground truth — a weak gate once passed
 * silently-wrong data in this repo, so every check here either re-derives an
 * artifact from its inputs or asserts a fact independently curated from a
 * primary source. One networked spot-check at the end proves the exact live
 * contract call the browser makes.
 *
 * Ground-truth expectations (checks 2–3) are CURATED — from data/spotlight.json,
 * which transcribes OFAC records verbatim. OFAC can legitimately amend an entry;
 * if these fail, review the curation deliberately and update both files. That
 * loud failure is the designed behavior, not a flake.
 *
 *   node scripts/verify-sdn.js     (Node 18+, keyless)
 *
 * Exit codes: 0 pass · 1 a check failed · 2 every offline check passed but the live
 * issuer-state source did not answer.
 */

const fs = require('node:fs'), path = require('node:path');
const core = require('./lib/screening-core.js');

const DATA = p => path.join(__dirname, '..', 'data', p);
const sdn = JSON.parse(fs.readFileSync(DATA('sdn-crypto.json'), 'utf8'));
const blacklist = JSON.parse(fs.readFileSync(DATA('blacklist.json'), 'utf8'));
const spotlight = JSON.parse(fs.readFileSync(DATA('spotlight.json'), 'utf8'));

let failures = 0;
let unavailable = null;
const check = (ok, label, detail = '') => {
  console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

(async () => {
  console.log('— SDN screening-integrity probe —\n');

  // 1 — count integrity
  console.log('counts:');
  check(sdn.entries_parsed === sdn.record_count && sdn.record_count > 15_000,
    'entries parsed == header Record_Count', `${sdn.entries_parsed} / ${sdn.record_count}`);
  check(sdn.total_addresses === sdn.addresses.length, 'total_addresses == addresses.length');
  const curSum = Object.values(sdn.by_currency).reduce((a, b) => a + b, 0);
  check(curSum === sdn.total_addresses, 'by_currency sums to total', `${curSum}`);
  const ageDays = (Date.now() - new Date(sdn.as_of + 'T00:00:00Z')) / 86_400_000;
  check(ageDays >= -1 && ageDays <= 45, 'as_of within 45 days', `${sdn.as_of} (${Math.round(ageDays)}d)`);

  // 2 — ground truth against curated spotlight entries
  console.log('\nground truth (curated — see header):');
  const byUid = uid => sdn.addresses.filter(a => a.uid === uid);
  const cbi = byUid(4632);
  check(cbi.length === 6 && cbi.every(a => a.currency === 'TRX'), 'uid 4632 (CBI): exactly 6 TRX addresses', `${cbi.length}`);
  check(cbi.some(a => a.address === 'TNiq9AXBp9EjUqhDhrwrfvAA8U3GUQZH81'), 'uid 4632 includes TNiq9…UQZH81');
  const isk = byUid(18647);
  const iskTrx = isk.filter(a => a.currency === 'TRX').length, iskXmr = isk.filter(a => a.currency === 'XMR').length;
  check(iskTrx === 131 && iskXmr === 3, 'uid 18647 (ISIS-K): exactly 131 TRX + 3 XMR', `${iskTrx} TRX, ${iskXmr} XMR`);
  check(isk.some(a => a.address === 'TUoixKFaWVsHxGWgnYyMzpkrT22YqU7VvH'), 'uid 18647 includes TUoix…U7VvH');

  // 3 — every spotlight address (all chains) appears in the extract
  console.log('\ncross-file consistency:');
  const sdnSet = new Set(sdn.addresses.map(a => a.address));
  let missing = 0;
  for (const c of spotlight.cases) for (const a of c.addresses) if (!sdnSet.has(a.address)) { missing++; console.log(`        missing: ${c.id} ${a.address}`); }
  check(missing === 0, 'every spotlight address is on the SDN extract', `${missing} missing`);

  // 4 — base58check round-trip: known constant + 3 real matched pairs
  console.log('\nencoding:');
  const KNOWN_T = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', KNOWN_HEX = '0xa614f803b6fd780986a42c78ec9c7f77e6ded13c';
  check(core.tronBase58ToHex(KNOWN_T) === KNOWN_HEX && core.hexToTronBase58(KNOWN_HEX) === KNOWN_T, 'known-pair round-trip (USDT contract)');
  const xref = core.crossReference(sdn, blacklist, spotlight);
  const tronMatches = xref.matches.filter(m => m.chain === 'tron').slice(0, 3);
  check(tronMatches.length === 3 && tronMatches.every(m => core.hexToTronBase58(core.tronBase58ToHex(m.key)) === m.key),
    'live-data round-trip on 3 matched tron addresses');

  // 5 — corrupted checksum must throw
  const corrupt = KNOWN_T.slice(0, -1) + (KNOWN_T.endsWith('t') ? 'u' : 't');
  let threw = false;
  try { core.tronBase58ToHex(corrupt); } catch (_) { threw = true; }
  check(threw, 'corrupted-checksum tron address throws');

  // 6 — xref invariants + dist artifact agreement
  console.log('\ncross-reference:');
  check(xref.log_to_sdn.matched_events <= blacklist.events.length, 'matched_events ⊆ log');
  check(xref.sdn_in_log.matched === xref.sdn_in_log.matched_evm + xref.sdn_in_log.matched_tron, 'per-chain counts sum');
  check(xref.sdn_in_log.matched === xref.matches.length, 'matches[] length == matched');
  const evDates = new Map();
  for (const ev of blacklist.events) {
    const { ns, key } = core.normalizeEvent(ev);
    const k = core.nsKey(ns, key);
    if (!evDates.has(k)) evDates.set(k, new Set());
    evDates.get(k).add(ev.date);
  }
  check(xref.matches.every(m => evDates.has(core.nsKey(m.chain, m.key)) && evDates.get(core.nsKey(m.chain, m.key)).has(m.frozen_on)),
    'every frozen_on re-derives from an event');
  check(xref.latency.cases.every(c => spotlight.cases.find(s => s.id === c.id && s.designated === c.designated)),
    'latency only where spotlight curates a designation date');
  const distPath = path.join(__dirname, '..', 'dist', 'data', 'screening.json');
  if (fs.existsSync(distPath)) {
    const dist = JSON.parse(fs.readFileSync(distPath, 'utf8'));
    check(JSON.stringify(dist.xref) === JSON.stringify(xref), 'dist/data/screening.json xref matches fresh derivation',
      'stale dist — rebuild before deploying');
  } else {
    console.log('   —    dist/data/screening.json absent (not yet built) — skipped');
  }

  // 7 — live issuer-state spot-check: the exact getBlackListStatus call the
  // browser makes. Expected-frozen: newest ETH event + CBI's TNiq9 on Tron.
  // Expected-clean: a constructed-checksum-valid address no one uses. (The USDT
  // Tron contract address itself is NOT a valid clean control — Tether has
  // blacklisted its own contract, verified 2026-08-19.)
  console.log('\nlive issuer state (getBlackListStatus):');
  const pad = h => h.toLowerCase().replace(/^0x/, '').padStart(64, '0');
  async function ethStatus(addr) {
    const r = await fetch('https://ethereum-rpc.publicnode.com', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: '0xdAC17F958D2ee523a2206206994597C13D831ec7', data: '0x59bf1abe' + pad(addr) }, 'latest'] }),
    });
    const j = r.ok ? await r.json() : {};
    if (!/^0x[0-9a-f]+$/i.test(j.result || '')) throw new Error(`Ethereum RPC gave no result (HTTP ${r.status})`);
    return BigInt(j.result) === 1n;
  }
  async function tronStatus(t) {
    const r = await fetch('https://api.trongrid.io/wallet/triggerconstantcontract', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({ owner_address: KNOWN_T, contract_address: KNOWN_T, function_selector: 'getBlackListStatus(address)', parameter: pad(core.tronBase58ToHex(t)), visible: true }),
    });
    // A throttled reply has no constant_result. Reading that as "not frozen" would turn an
    // outage into a wrong answer.
    const word = r.ok ? ((await r.json()).constant_result || [])[0] : null;
    if (!/^[0-9a-f]+$/i.test(word || '')) throw new Error(`TronGrid gave no result (HTTP ${r.status})`);
    return BigInt('0x' + word) === 1n;
  }
  const ethFrozen = blacklist.events.filter(e => e.chain === 'ethereum').pop();
  try {
    check(await ethStatus(ethFrozen.address) === true, `ETH frozen ${ethFrozen.address.slice(0, 12)}… is live-frozen`);
    check(await tronStatus('TNiq9AXBp9EjUqhDhrwrfvAA8U3GUQZH81') === true, 'TRON TNiq9… (CBI) is live-frozen');
    check(await tronStatus(core.hexToTronBase58('0x' + '11'.repeat(20))) === false, 'constructed neutral tron address is live-clean');
  } catch (e) {
    unavailable = e.message;
    console.log(`   —    live spot-check UNAVAILABLE — ${e.message}`);
  }

  // 8 — helper candidates for the manual browser pass
  console.log('\nbrowser-pass candidates:');
  const spotAddrs = new Set(spotlight.cases.flatMap(c => c.addresses.map(a => a.address)));
  const sdnOnly = sdn.addresses.find(a => !spotAddrs.has(a.address));
  console.log(`   SDN-only (must be ABSENT from dist/index.html): ${sdnOnly.address} (${sdnOnly.currency} · ${sdnOnly.name})`);
  const sdnKeys = new Set(xref.matches.map(m => core.nsKey(m.chain, m.key)));
  let logOnly = null;
  for (const ev of blacklist.events.slice().reverse()) {
    const { ns, key } = core.normalizeEvent(ev);
    if (!sdnKeys.has(core.nsKey(ns, key))) { logOnly = { ...ev, display: key, ns }; break; }
  }
  console.log(`   freeze-log-only (demo: frozen, not SDN-listed): ${logOnly.display} (${logOnly.ns} · frozen ${logOnly.date})`);

  if (failures === 0 && unavailable) {
    console.log('\nUNAVAILABLE — every offline check passed; the live issuer state could not be read.');
    process.exit(2);
  }
  console.log(failures === 0
    ? `\nPASS — SDN extract, encoding, cross-reference, and live issuer state all verify.`
    : `\nFAIL — ${failures} check(s) failed.`);
  if (failures) process.exit(1);
})().catch(e => { console.error('probe error:', e); process.exit(1); });
