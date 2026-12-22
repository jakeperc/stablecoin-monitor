#!/usr/bin/env node
/*
 * Spotlight address-integrity probe.
 * Confirms every OFAC-listed address in data/spotlight.json resolves on-chain
 * (i.e. is a real address) and prints its live state — the same lookups the
 * browser does: mempool.space / blockstream.info for BTC, tronscan for Tron.
 * A non-resolving address means a transcription error against the OFAC source
 * and must be fixed before shipping.
 *
 *   node scripts/verify-spotlight.js     (Node 18+, keyless)
 */
const fs = require('node:fs'), path = require('node:path');
const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'spotlight.json'), 'utf8'));

const USDT_TRC20 = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function onchainBtc(addr) {
  for (const u of [`https://mempool.space/api/address/${addr}`, `https://blockstream.info/api/address/${addr}`]) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(15000) });
      if (r.ok) {
        const j = await r.json();
        return {
          fmt: `bal ${(j.chain_stats.funded_txo_sum - j.chain_stats.spent_txo_sum) / 1e8} BTC` +
               ` · received ${(j.chain_stats.funded_txo_sum / 1e8).toFixed(4)} BTC · ${j.chain_stats.tx_count} tx`,
        };
      }
    } catch (_) { /* try next source */ }
  }
  return null;
}

// Tron: TronGrid — the same endpoint the browser uses, so this probe checks exactly
// what a visitor sees. (Tronscan serves identical figures but refuses browser
// origins, so it would verify something the page can't actually fetch.)
// An address is "real" if the chain has a record of it. A zero USDT balance on a real
// account is a genuine result — ISIS-K's collection wallets look exactly like that —
// not a failure. TronGrid rate-limits, so retry with exponential backoff before calling
// an address dead: a fixed short gap has produced a false FAIL when all attempts landed
// inside the same throttle window (observed 2026-08-19; the address resolved seconds later).
async function onchainTron(addr) {
  const backoff = [1500, 4000, 10000];
  for (let i = 0; i <= backoff.length; i++) {
    try {
      const r = await fetch(`https://api.trongrid.io/v1/accounts/${addr}`, { signal: AbortSignal.timeout(20000) });
      if (r.ok) {
        const j = await r.json();
        const d = (j.data || [])[0];
        if (d) {
          const hit = (d.trc20 || []).find(o => o[USDT_TRC20] !== undefined);
          const usdt = hit ? Number(hit[USDT_TRC20]) / 1e6 : 0;
          const seen = d.create_time ? new Date(d.create_time).toISOString().slice(0, 10) : '—';
          return { usdt, fmt: `USDT ${usdt.toLocaleString(undefined, { maximumFractionDigits: 2 })} · since ${seen}` };
        }
      }
    } catch (_) { /* retry */ }
    if (i < backoff.length) await sleep(backoff[i]);
  }
  return null;
}

const onchain = a => (a.chain === 'tron' ? onchainTron(a.address) : onchainBtc(a.address));

(async () => {
  console.log('— Spotlight address-integrity probe —\n');
  let ok = 0, bad = 0;
  for (const c of data.cases) {
    console.log(`${c.actor}  [${c.program}]  designated ${c.designated}`);
    let caseUsdt = 0;
    for (const a of c.addresses) {
      const s = await onchain(a);
      if (s) { ok++; caseUsdt += s.usdt || 0; console.log(`   ${a.address}\n      ${s.fmt}`); }
      else   { bad++; console.log(`   ${a.address}  — DID NOT RESOLVE`); }
      if (a.chain === 'tron') await sleep(700);   // tronscan is rate-limited
    }
    if (caseUsdt > 0) {
      console.log(`   → ${caseUsdt.toLocaleString(undefined, { maximumFractionDigits: 0 })} USDT frozen across ${c.addresses.length} listed address(es)`);
    }
    if (c.address_total && c.address_total > c.addresses.length) {
      console.log(`   note: ${c.addresses.length} of ${c.address_total} identifiers shown — sample, per address_note`);
    }
    console.log('');
  }
  console.log(bad === 0
    ? `PASS — all ${ok} OFAC-listed addresses resolve on-chain (real, live).`
    : `FAIL — ${bad} address(es) did not resolve; check transcription against the OFAC source.`);
  if (bad) process.exit(1);
})().catch(e => { console.error('probe error:', e); process.exit(1); });
