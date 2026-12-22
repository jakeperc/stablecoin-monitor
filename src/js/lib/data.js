// Live data: every request the page makes, and the browser caches behind them.
// Live figures are fetched when the page is viewed. Nothing here invents a value: a source
// that fails throws, and the view says so.

// The same base58 code the build uses (scripts/fetch-sdn.js, screening-core.js), so a pasted
// address is checked with the alphabet the lists were made with.
const { b58decode } = require('../../../scripts/lib/base58.js');
const { STABLES } = require('./constants.js');
const { srpiVersion } = require('./srpi-score.js');

const SRPI_HISTORY = window.__DATA__.srpi_history || [];
// The formula version stamped on every live score this browser records.
const SRPI_VER = srpiVersion(window.__DATA__.blacklist || null);

const FETCH_TIMEOUT_MS = 8000;

async function fetchWithTimeout(url, ms = FETCH_TIMEOUT_MS, opts = {}) {
  const ac = new AbortController();
  const t  = setTimeout(() => ac.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ac.signal }); }
  finally { clearTimeout(t); }
}

async function fetchViaJina(url, ms = FETCH_TIMEOUT_MS) {
  return fetchWithTimeout(`https://r.jina.ai/${url}`, ms, { headers: { 'X-Return-Format': 'text' } });
}

async function fetchJson(url, ms = FETCH_TIMEOUT_MS) {
  try {
    const r = await fetchWithTimeout(url, ms);
    if (r.ok) return await r.json();
  } catch (_) { /* fall through to Jina bridge */ }
  const r2  = await fetchViaJina(url, ms);
  const txt = await r2.text();
  const a = txt.indexOf('{'), b = txt.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(txt.slice(a, b + 1));
  throw new Error('fetchJson: no JSON in response');
}

async function fetchTronEventPage(url) {
  const r = await fetchWithTimeout(url, 12_000);
  if (!r.ok) throw new Error(`TronGrid ${r.status}`);
  return r.json();
}

async function fetchCongressJson(url) {
  const r = await fetchWithTimeout(url, 8_000);
  if (!r.ok) throw new Error(`Congress.gov ${r.status}`);
  return r.json();
}

const CACHE_KEY = 'regimeintel.cache.v2';
const liveCache = {
  read()       { try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch { return {}; } },
  write(patch) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ...liveCache.read(), ...patch, _ts: Date.now() })); } catch (_) {}
  },
};

const SPARK_KEY = 'regimeintel.srpi.history.v1';
function readSpark() { try { return JSON.parse(localStorage.getItem(SPARK_KEY) || '[]') || []; } catch { return []; } }
// Live points are stamped with the formula version that produced them (SRPI_VER).
// Points already stored under an earlier version keep their stamp and their score —
// widening an input changes what gets recorded from now on, never what was recorded.
function recordSpark(score) {
  if (score == null) return mergedSpark();
  const today = new Date().toISOString().slice(0, 10);
  const hist  = readSpark();
  if (hist.length && hist[hist.length - 1].d === today) { hist[hist.length - 1].v = score; hist[hist.length - 1].ver = SRPI_VER; }
  else hist.push({ d: today, v: score, ver: SRPI_VER });
  const trimmed = hist.slice(-90);
  try { localStorage.setItem(SPARK_KEY, JSON.stringify(trimmed)); } catch (_) {}
  return mergedSpark();
}
// Seed the sparkline with the reconstructed v0 series (build-time, recon:true) and
// overlay live-recorded points (localStorage). Live wins on a date collision; the
// boundary between reconstructed and live is drawn as the "v1" marker on the chart.
function mergedSpark() {
  const byDate = new Map();
  for (const p of (SRPI_HISTORY || [])) byDate.set(p.d, p);
  for (const p of readSpark()) byDate.set(p.d, { ...p, ver: p.ver || 'v1' });
  return [...byDate.values()].sort((a, b) => a.d.localeCompare(b.d)).slice(-90);
}

const CG_URL =
  'https://api.coingecko.com/api/v3/simple/price?ids=' + STABLES.map(s => s.id).join(',') +
  '&vs_currencies=usd&include_market_cap=true&include_24hr_change=true&include_last_updated_at=true';

const FR_BASE = 'https://www.federalregister.gov/api/v1/documents.json';
const FR_OFAC = 'conditions[agencies][]=foreign-assets-control-office';
const isoDaysAgo = d => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);

async function fetchPegs() {
  const j = await fetchJson(CG_URL);
  let updated = 0;
  const rows = STABLES.map(s => {
    const d = j[s.id];
    if (!d) return { ...s, price: null, mcap: null, chg: null };
    if (d.last_updated_at) updated = Math.max(updated, d.last_updated_at * 1000);
    return { ...s, price: d.usd ?? null, mcap: d.usd_market_cap ?? null, chg: d.usd_24h_change ?? null };
  });
  return { rows, updated: updated || Date.now() };
}

// 30-day daily price history per stablecoin — lazy (Reserves tab only), localStorage
// cached for 12h so revisits are instant. Powers the peg-table trend sparklines.
const PEGHIST_KEY = 'regimeintel.peghist.v1';
const PEGHIST_TTL = 12 * 3_600_000;
const pegHistCache = {
  read()       { try { return JSON.parse(localStorage.getItem(PEGHIST_KEY) || '{}') || {}; } catch { return {}; } },
  write(patch) { try { localStorage.setItem(PEGHIST_KEY, JSON.stringify({ ...pegHistCache.read(), ...patch })); } catch (_) {} },
};
async function fetchPriceHistory(id, days = 30) {
  const url = `https://api.coingecko.com/api/v3/coins/${id}/market_chart?vs_currency=usd&days=${days}&interval=daily`;
  const j = await fetchJson(url);
  return (j.prices || []).map(p => p[1]).filter(v => typeof v === 'number');
}

// Every OFAC document in the Federal Register for two years, newest first, with a flag on
// those that mention digital currency. One list feeds the counts, the month chart and the
// notices, so they cannot disagree.
const OFAC_PAGE = 1000;
async function fetchOfacTempo() {
  const gte = isoDaysAgo(730);
  const base = `${FR_BASE}?${FR_OFAC}&order=newest&per_page=${OFAC_PAGE}&conditions[publication_date][gte]=${gte}&fields[]=document_number`;
  const [all, crypto] = await Promise.all([
    fetchJson(`${base}&fields[]=title&fields[]=publication_date&fields[]=html_url`),
    // Which ones mention digital currency is a second question. If it fails, the counts
    // still stand and the page leaves that split out.
    fetchJson(`${base}&conditions[term]=${encodeURIComponent('digital currency')}`).catch(() => null),
  ]);
  const rows = (all.results || []).filter(x => x.publication_date);
  // A short page is not the full record: refuse it rather than publish a low count.
  if (!rows.length || (all.count || 0) > rows.length) throw new Error('Federal Register list incomplete');
  const flagged = new Set(((crypto && crypto.results) || []).map(x => x.document_number));
  const notices = rows.map(x => ({ date: x.publication_date, title: x.title, url: x.html_url, num: x.document_number, crypto: flagged.has(x.document_number) }));

  // Every month in the window, including any with no notices.
  const order = [], idx = {};
  const start = new Date(gte + 'T00:00:00Z'), now = new Date();
  let y = start.getUTCFullYear(), m = start.getUTCMonth();
  while (y < now.getUTCFullYear() || (y === now.getUTCFullYear() && m <= now.getUTCMonth())) {
    const ym = `${y}-${String(m + 1).padStart(2, '0')}`;
    idx[ym] = order.length; order.push(ym);
    if (++m > 11) { m = 0; y++; }
  }
  const monthly = order.map(ym => ({ ym, n: 0 })), cryptoMonthly = order.map(ym => ({ ym, n: 0 }));
  for (const n of notices) {
    const i = idx[n.date.slice(0, 7)];
    if (i == null) continue;
    monthly[i].n++;
    if (n.crypto) cryptoMonthly[i].n++;
  }
  const cutoff90 = isoDaysAgo(90), windowDays = Math.max(1, Math.round((now - start) / 86_400_000));
  return {
    notices, monthly, cryptoMonthly, cryptoKnown: !!crypto, total24m: notices.length,
    count90: notices.filter(n => n.date >= cutoff90).length,
    baseline90: notices.length * 90 / windowDays, updated: Date.now(),
  };
}

// Live regulatory rulemaking docket — Federal Register proposed/final rules + notices
// touching the stablecoin regime, with real comment-close dates for honest countdowns.
const REG_RE = /stablecoin|genius|payment system risk|master account/i;
async function fetchRegulatory() {
  const gte = isoDaysAgo(450);
  const url = `${FR_BASE}?conditions[term]=${encodeURIComponent('stablecoin')}` +
    `&conditions[type][]=PRORULE&conditions[type][]=RULE&conditions[type][]=NOTICE` +
    `&order=newest&per_page=60&conditions[publication_date][gte]=${gte}` +
    `&fields[]=title&fields[]=type&fields[]=action&fields[]=publication_date&fields[]=comments_close_on&fields[]=agencies&fields[]=html_url&fields[]=document_number`;
  const j = await fetchJson(url);
  const items = (j.results || [])
    .filter(x => REG_RE.test(x.title || ''))
    .map(x => ({
      title: x.title, type: x.type, action: x.action || '', date: x.publication_date,
      closes: x.comments_close_on || null, url: x.html_url, num: x.document_number,
      agencies: (x.agencies || []).map(a => a.name || a.raw_name).filter(Boolean),
    }));
  return { items, updated: Date.now() };
}

// USDT on Tron (TRC-20) contract.
const USDT_TRC20 = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';

// Live on-chain state of a BTC address — mempool.space primary, blockstream.info
// fallback. Both expose the Esplora chain_stats shape; a malformed address fails to
// resolve, so the lookup is self-validating.
async function fetchOnchainBtc(address) {
  const parse = j => ({
    address, chain: 'btc',
    balanceBtc:  (j.chain_stats.funded_txo_sum - j.chain_stats.spent_txo_sum) / 1e8,
    receivedBtc: j.chain_stats.funded_txo_sum / 1e8,
    txCount:     j.chain_stats.tx_count,
    updated:     Date.now(),
  });
  try {
    const r = await fetchWithTimeout(`https://mempool.space/api/address/${address}`);
    if (r.ok) return parse(await r.json());
  } catch (_) { /* fall through to fallback */ }
  const r2 = await fetchWithTimeout(`https://blockstream.info/api/address/${address}`);
  if (!r2.ok) throw new Error('onchain ' + r2.status);
  return parse(await r2.json());
}

// Live on-chain state of a Tron address — TronGrid, keyless and CORS-open. (Tronscan
// returns the same figures but refuses browser origins outright, so it is unusable
// here; scripts/verify-spotlight.js queries this same endpoint so the probe checks
// exactly what a visitor sees.)
//
// For a sanctioned Tron address the telling figure is the USDT balance: Tether's
// freeze pins the tokens in the address rather than moving them, so the balance IS
// the enforcement outcome — the inverse of a drained BTC address, where total
// received is what matters. An account the chain has no record of is treated as
// unresolvable rather than reported as a real zero.
// TronGrid throttles bursts even at sub-second spacing, and a 429'd address is not a
// dead address — so a throttled or failed request retries with backoff before the row
// is reported unresolvable. A real 200 with no account record is genuine (the chain
// has never seen the address) and is NOT retried.
async function fetchOnchainTron(address) {
  const backoff = [1500, 4000, 9000];
  let lastErr;
  for (let i = 0; i <= backoff.length; i++) {
    if (i > 0) await new Promise(r => setTimeout(r, backoff[i - 1]));
    try {
      const r = await fetchWithTimeout(`https://api.trongrid.io/v1/accounts/${address}`);
      if (!r.ok) { lastErr = new Error('onchain ' + r.status); continue; }
      const j = await r.json();
      const d = (j.data || [])[0];
      if (!d) throw new Error('no on-chain record');
      const hit = (d.trc20 || []).find(o => o[USDT_TRC20] !== undefined);
      return {
        address, chain: 'tron',
        balanceUsdt: hit ? Number(hit[USDT_TRC20]) / 1e6 : 0,
        tokenCount:  (d.trc20 || []).length,
        firstSeen:   d.create_time ? new Date(d.create_time).toISOString().slice(0, 10) : null,
        updated:     Date.now(),
      };
    } catch (e) {
      if (e && e.message === 'no on-chain record') throw e;
      lastErr = e;
    }
  }
  throw lastErr || new Error('onchain unavailable');
}

// Accepts an address record ({chain,address}); tolerates a bare string as BTC so a
// legacy-shaped case still resolves.
function fetchOnchain(a) {
  const address = typeof a === 'string' ? a : a.address;
  const chain   = (typeof a === 'string' ? 'btc' : a.chain) || 'btc';
  return chain === 'tron' ? fetchOnchainTron(address) : fetchOnchainBtc(address);
}

// ── Screening data layer ──────────────────────────────────────────────────────
// The SDN address index + Tether freeze log ship as dist/data/screening.json
// (~0.5MB) and are fetched once, on first use of the Screen tab — too big for
// the localStorage quota the other caches share, so the memo is in-module only.
let _screeningPromise = null;
function loadScreening() {
  return _screeningPromise ??= fetchJson('data/screening.json', 20_000).then(data => {
    const sdnByKey = new Map();   // 'chain:key' -> index entry
    const sdnByAddr = new Map();  // raw / lowercased address -> entry (format-fallback lookup)
    for (const e of data.sdn.addresses) {
      sdnByKey.set(`${e.chain}:${e.a}`, e);
      sdnByAddr.set(e.a, e);
      sdnByAddr.set(e.a.toLowerCase(), e);
    }
    const freezeByKey = new Map(); // 'chain:key' -> earliest AddedBlackList date in window
    for (const ev of data.freeze_log.events) {
      const k = `${ev.chain}:${ev.a}`;
      if (!freezeByKey.has(k) || ev.date < freezeByKey.get(k)) freezeByKey.set(k, ev.date);
    }
    // Runtime-picked demo address: newest freeze that is NOT SDN-listed. Picked
    // here rather than hardcoded so the chip stays valid across data refreshes.
    let demoLogOnly = null;
    for (let i = data.freeze_log.events.length - 1; i >= 0; i--) {
      const ev = data.freeze_log.events[i];
      if (!sdnByKey.has(`${ev.chain}:${ev.a}`)) { demoLogOnly = ev; break; }
    }
    const demoBoth = data.sdn.addresses.find(e => freezeByKey.has(`${e.chain}:${e.a}`)) || null;
    const demoBtc = data.sdn.addresses.find(e => e.chain === 'btc') || null;
    return { sdnByKey, sdnByAddr, freezeByKey, demoLogOnly, demoBoth, demoBtc };
  });
}

// Double-SHA-256 via WebCrypto (async). Absent subtle (non-secure context) the
// caller degrades to charset-only validation and says so — never silently.
async function sha256dBytes(bytes) {
  const h1 = await crypto.subtle.digest('SHA-256', bytes);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', h1));
}
async function base58CheckVerify(str, prefixes) {
  let raw;
  try { raw = b58decode(str); } catch (_) { return { ok: false }; }
  if (raw.length !== 25 || (prefixes && !prefixes.includes(raw[0]))) return { ok: false };
  if (!(window.crypto && window.crypto.subtle)) return { ok: null }; // unverifiable, not invalid
  const ck = await sha256dBytes(raw.slice(0, 21));
  return { ok: ck[0] === raw[21] && ck[1] === raw[22] && ck[2] === raw[23] && ck[3] === raw[24] };
}

// Classify a pasted address. Chain namespaces match the shipped index: 'evm'
// (0x hex — ETH and everything EVM-shaped), 'tron', 'btc', 'xmr'. An
// unrecognized format is NOT rejected outright — the caller still runs an
// exact-string SDN lookup, because an address OFAC literally lists must never
// render as "invalid input".
async function detectAddress(raw) {
  const s = (raw || '').replace(/[\u200B-\u200D\uFEFF\s]/g, '');
  if (!s) return { valid: false, key: '', reason: 'Nothing was entered.' };
  if (s.length > 120) return { valid: false, key: s, reason: 'It is too long.' };
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) {
    return { valid: true, chain: 'evm', key: s.toLowerCase(), display: s, note: null };
  }
  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(s)) {
    const v = await base58CheckVerify(s, [0x41]);
    if (v.ok === false) return { valid: false, key: s, reason: 'It has the right shape for Tron, but its built-in check fails, so a character is probably wrong.' };
    return { valid: true, chain: 'tron', key: s, display: s, note: v.ok === null ? 'This browser couldn’t check the address for typing errors.' : null };
  }
  if (/^bc1[02-9ac-hj-np-z]{8,87}$/i.test(s)) {
    const body = s.slice(3);
    if (/[a-z]/.test(body) && /[A-Z]/.test(body)) return { valid: false, key: s, reason: 'It mixes capital and small letters, which this kind of Bitcoin address never does.' };
    return { valid: true, chain: 'btc', key: s.toLowerCase(), display: s.toLowerCase(), note: null };
  }
  if (/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(s)) {
    const v = await base58CheckVerify(s, [0x00, 0x05]);
    if (v.ok === false) return { valid: false, key: s, reason: 'It has the right shape for Bitcoin, but its built-in check fails, so a character is probably wrong.' };
    return { valid: true, chain: 'btc', key: s, display: s, note: v.ok === null ? 'This browser couldn’t check the address for typing errors.' : null };
  }
  if (/^[48][1-9A-HJ-NP-Za-km-z]{94}$/.test(s)) {
    return { valid: true, chain: 'xmr', key: s, display: s };
  }
  return { valid: false, chain: 'other', key: s, display: s, reason: 'Check that nothing was cut off.' };
}

// Live issuer freeze state — getBlackListStatus(address) on the USDT contract,
// the authoritative CURRENT answer (the shipped freeze log covers dates within
// its 365d window only; removals and older freezes are invisible to it). Keyless:
// publicnode eth_call on Ethereum, TronGrid triggerconstantcontract on Tron.
// Both are POSTs, so there is no Jina GET-bridge fallback — a failure degrades
// to log-only and the UI says so.
const USDT_ETH_CONTRACT = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const GETBLACKLIST_SELECTOR = '0x59bf1abe'; // getBlackListStatus(address)
async function fetchFreezeStatus(chain, key) {
  if (chain === 'evm') {
    const r = await fetchWithTimeout('https://ethereum-rpc.publicnode.com', FETCH_TIMEOUT_MS, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call',
        params: [{ to: USDT_ETH_CONTRACT, data: GETBLACKLIST_SELECTOR + key.slice(2).padStart(64, '0') }, 'latest'] }),
    });
    if (!r.ok) throw new Error('rpc ' + r.status);
    const j = await r.json();
    if (!j.result) throw new Error('rpc error');
    return { frozen: BigInt(j.result) === 1n, updated: Date.now() };
  }
  if (chain === 'tron') {
    // Checksum was verified at detect time; here only the 20-byte body is needed.
    const raw = b58decode(key);
    const hex = [...raw.slice(1, 21)].map(b => b.toString(16).padStart(2, '0')).join('');
    const r = await fetchWithTimeout('https://api.trongrid.io/wallet/triggerconstantcontract', FETCH_TIMEOUT_MS, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner_address: USDT_TRC20, contract_address: USDT_TRC20,
        function_selector: 'getBlackListStatus(address)', parameter: hex.padStart(64, '0'), visible: true }),
    });
    if (!r.ok) throw new Error('trongrid ' + r.status);
    const res = ((await r.json()).constant_result || [])[0];
    if (!res) throw new Error('no result');
    return { frozen: BigInt('0x' + res) === 1n, updated: Date.now() };
  }
  return null; // btc / xmr: no issuer freeze layer exists
}

// Lets a failed load of the lists be tried again.
const resetScreening = () => { _screeningPromise = null; };

module.exports = {
  fetchJson, fetchTronEventPage, fetchCongressJson, fetchPegs, fetchPriceHistory, fetchOfacTempo, fetchRegulatory,
  fetchOnchain, fetchFreezeStatus, loadScreening, resetScreening, detectAddress,
  liveCache, pegHistCache, PEGHIST_TTL, mergedSpark, recordSpark, SRPI_VER,
};
