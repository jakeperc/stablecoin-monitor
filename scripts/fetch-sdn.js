#!/usr/bin/env node
/*
 * fetch-sdn.js — build-time extract of every digital-currency identifier on
 * OFAC's SDN list, written to data/sdn-crypto.json. Screening input #1.
 *
 * Source: https://www.treasury.gov/ofac/downloads/sdn.xml (primary; redirects to
 * sanctionslistservice.ofac.treas.gov). The XML, not the CSV — sdn.csv flattens
 * each entry's identifiers into one remarks field that truncates, so an entry
 * like ISIL Khorasan (131 TRON addresses) loses most of its addresses in the
 * CSV. The XML carries every <id> intact.
 *
 * Parse strategy: the file is tens of MB, so it is stream-parsed — complete
 * <sdnEntry> blocks are sliced off a rolling buffer and processed one at a
 * time; no DOM, no dependencies, constant memory.
 *
 * Fail-safe posture (same as fetch-blacklist.js): every gate below throws
 * rather than writes. A partial or implausible parse writes NOTHING — the
 * previous artifact stays, the build's screening layer keeps its older as_of.
 *
 * Writes to .staging/sdn-crypto.json, never to data/: scripts/refresh-data.js
 * runs this, re-checks the result (scripts/lib/data-gates.js) and only then
 * replaces data/sdn-crypto.json.
 *
 *   node scripts/fetch-sdn.js [--out <path>]     (Node 18+, keyless)
 */

const fs = require('node:fs');
const path = require('node:path');
const { b58decode } = require('./lib/base58.js');
const crypto = require('node:crypto');

const SDN_URL = 'https://www.treasury.gov/ofac/downloads/sdn.xml';
const outArg = process.argv.indexOf('--out');
const OUT = path.resolve(outArg > 0 ? process.argv[outArg + 1] : path.join(__dirname, '..', '.staging', 'sdn-crypto.json'));
const log = (...a) => console.log('[sdn]', ...a);

const sha256d = b => crypto.createHash('sha256').update(crypto.createHash('sha256').update(b).digest()).digest();

// Tron base58check gate: 25 bytes, 0x41 prefix, sha256d checksum. A transcription
// or parse error in an address must die here, not surface in the screening UI.
function assertTronAddress(addr) {
  const raw = b58decode(addr);
  if (raw.length !== 25 || raw[0] !== 0x41) throw new Error(`tron address bad shape: ${addr}`);
  const ck = Buffer.from(raw.slice(21));
  if (!ck.equals(sha256d(Buffer.from(raw.slice(0, 21))).slice(0, 4))) {
    throw new Error(`tron address checksum mismatch: ${addr}`);
  }
}

// The five named XML entities plus numeric refs — OFAC names contain '&'.
function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m ? decodeEntities(m[1].trim()) : null;
};

// One sdnEntry block -> extracted digital-currency rows (usually zero).
function processEntry(block, out) {
  // Entry-level uid is the FIRST <uid> in the block — id/aka/address uids come later.
  const uid = Number(tag(block, 'uid'));
  const idList = block.match(/<idList>([\s\S]*?)<\/idList>/);
  if (!idList) return;
  const ids = idList[1].match(/<id>[\s\S]*?<\/id>/g) || [];
  let rows = [];
  for (const id of ids) {
    const idType = tag(id, 'idType') || '';
    if (!idType.startsWith('Digital Currency Address - ')) continue;
    const currency = idType.slice('Digital Currency Address - '.length).trim() || 'OTHER';
    const address = tag(id, 'idNumber');
    if (!address) throw new Error(`uid ${uid}: digital-currency id with empty idNumber`);
    rows.push({ currency, address });
  }
  if (!rows.length) return;

  const last = tag(block, 'lastName') || '';
  const first = tag(block, 'firstName');
  const name = first ? `${last}, ${first}` : last;
  const sdnType = tag(block, 'sdnType') || '';
  const programs = (block.match(/<program>([\s\S]*?)<\/program>/g) || [])
    .map(p => decodeEntities(p.replace(/<\/?program>/g, '').trim()));

  for (const r of rows) out.push({ uid, name, sdnType, programs, currency: r.currency, address: r.address });
}

(async () => {
  log(`fetching ${SDN_URL} …`);
  const res = await fetch(SDN_URL, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`SDN fetch ${res.status}`);

  const decoder = new TextDecoder('utf-8');
  let buf = '';
  let bytes = 0, lastLogged = 0;
  let publishDate = null, recordCount = null;
  let entriesSeen = 0;
  const addresses = [];

  for await (const chunk of res.body) {
    bytes += chunk.length;
    if (bytes - lastLogged > 5_000_000) { log(`  … ${(bytes / 1e6).toFixed(0)}MB`); lastLogged = bytes; }
    buf += decoder.decode(chunk, { stream: true });

    if (publishDate === null) {
      const pd = buf.match(/<Publish_Date>([\d/]+)<\/Publish_Date>/);
      const rc = buf.match(/<Record_Count>(\d+)<\/Record_Count>/);
      if (pd) publishDate = pd[1];
      if (rc) recordCount = Number(rc[1]);
    }

    // Slice complete entries off the front; keep the tail for the next chunk.
    let start;
    while ((start = buf.indexOf('<sdnEntry>')) >= 0) {
      const end = buf.indexOf('</sdnEntry>', start);
      if (end < 0) break;
      processEntry(buf.slice(start, end + '</sdnEntry>'.length), addresses);
      entriesSeen++;
      buf = buf.slice(end + '</sdnEntry>'.length);
    }
    // Safety valve: the buffer should only ever hold header text or one partial
    // entry. Entries run a few KB; a runaway tail means the parse lost sync.
    if (buf.length > 5_000_000) throw new Error('parse desync: buffer grew past 5MB without a complete <sdnEntry>');
  }
  buf += decoder.decode(); // flush

  log(`parsed ${entriesSeen} entries · ${addresses.length} digital-currency addresses`);

  // ── Hard gates — throw rather than write ─────────────────────────────────────
  if (!publishDate || !recordCount) throw new Error('missing Publish_Date / Record_Count in header');
  if (entriesSeen !== recordCount) throw new Error(`entry count mismatch: parsed ${entriesSeen}, header says ${recordCount}`);
  const [mm, dd, yyyy] = publishDate.split('/');
  const asOf = `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
  const ageDays = (Date.now() - new Date(asOf + 'T00:00:00Z')) / 86_400_000;
  if (!(ageDays >= -1 && ageDays <= 45)) throw new Error(`implausible Publish_Date ${publishDate} (${Math.round(ageDays)}d old)`);
  if (addresses.length < 300) throw new Error(`only ${addresses.length} addresses extracted — idType label may have changed`);
  for (const a of addresses) {
    if (a.currency === 'TRX' || (a.currency === 'USDT' && a.address.startsWith('T'))) assertTronAddress(a.address);
    if (a.currency === 'ETH' && !/^0x[0-9a-fA-F]{40}$/.test(a.address)) throw new Error(`bad ETH address on uid ${a.uid}: ${a.address}`);
  }

  const byCurrency = {};
  for (const a of addresses) byCurrency[a.currency] = (byCurrency[a.currency] || 0) + 1;
  const totalEntities = new Set(addresses.map(a => a.uid)).size;

  const out = {
    _comment: 'Build-time extract of every digital-currency identifier on OFAC\'s SDN list, parsed from SDN.XML (primary source; the CSV export truncates multi-address entries). Duplicates kept exactly as OFAC lists them; dedup happens in the derived screening index. Re-derivable: re-run scripts/fetch-sdn.js. Verified by scripts/verify-sdn.js against ground truth in data/spotlight.json.',
    as_of: asOf,
    publish_date_raw: publishDate,
    record_count: recordCount,
    entries_parsed: entriesSeen,
    source: SDN_URL,
    fetched_at: new Date().toISOString(),
    total_addresses: addresses.length,
    total_entities: totalEntities,
    by_currency: byCurrency,
    addresses,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
  log(`by currency: ${Object.entries(byCurrency).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join('  ')}`);
  log(`${totalEntities} entities carry addresses · as of ${asOf}`);
  log(`wrote ${path.relative(path.join(__dirname, '..'), OUT)}`);
})().catch(e => { console.error('[sdn] FAILED —', e.message); process.exit(1); });
