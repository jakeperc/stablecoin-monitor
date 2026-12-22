#!/usr/bin/env node
/*
 * Tether blacklist-velocity snapshot — SRPI input #3 (build-time, KEYLESS).
 *
 *   node scripts/fetch-blacklist.js
 *
 * The other three SRPI inputs are fetched live at view time from keyless sources.
 * This one can't be: USDT's on-chain AddedBlackList(address) events are only
 * readable via an indexed log query, and the public Ethereum RPCs gate wide
 * historical getLogs behind a token. So we take a primary-sourced BUILD-TIME
 * snapshot instead — the same honesty posture as data/spotlight.json and
 * data/reserves.json: real on-chain data, dated, re-derivable, committed.
 *
 * ── v1.1 (2026-07-29): TWO-CHAIN ────────────────────────────────────────────
 * v1 counted Ethereum-USDT freezes only. That was ~15.7% of the freeze surface:
 * Tron carries roughly half of USDT supply and the large majority of freeze
 * events, including the July 2026 ISIS-K and Central-Bank-of-Iran actions, which
 * were executed entirely on Tron. Counting one chain made the driver read BELOW
 * baseline while the chain holding the other half of supply ran well ABOVE it.
 *
 * v1.1 counts Ethereum + Tron. Headline added_30d / baseline_30d / total_365d /
 * monthly are COMBINED; per-chain figures are preserved under `chains` so the
 * split stays inspectable and the v1 series remains re-derivable.
 *
 * Published scores are never back-revised. v1.1 applies FORWARD ONLY,
 * from the transition date below; previously published points stand as scored.
 *
 * Sources (both keyless, no signup):
 *   Ethereum  Blockscout logs API   https://eth.blockscout.com/api
 *             contract 0xdAC17F958D2ee523a2206206994597C13D831ec7
 *             event    AddedBlackList(address _user)   // non-indexed → in `data`
 *             topic0   keccak256("AddedBlackList(address)")
 *                      = 0x42e160154868087d6bfdc0ca23d96a1c1cfa32f1b72ba9ba27b69b98a0d819dc
 *   Tron      TronGrid events API   https://api.trongrid.io
 *             contract TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t
 *             event    AddedBlackList  (same semantics, native event index)
 *
 * Output: .staging/blacklist.json (or --out <path>), never data/ directly.
 *   This scan is the manual fallback source: scripts/refresh-data.js runs it when
 *   FREEZE_SOURCE=scan (the default is freeze-ledger, scripts/fetch-freezes.js), gates
 *   the result (scripts/lib/data-gates.js) and only then replaces data/blacklist.json.
 *   Schema:
 *   { as_of, input_version, transition_on, window_days,
 *     added_30d, baseline_30d, total_365d, monthly:[{ym,n,eth,tron}],
 *     chains:{ ethereum:{…}, tron:{…} }, events:[{chain,address,ts,date}] }
 *   The derivation is scripts/lib/blacklist-core.js, shared with fetch-freezes.js.
 *
 * events[] stays on disk for offline re-derivation and audit; scripts/build.js
 * strips it from the browser payload (it is ~74KB+ of dead weight in the page).
 *
 * Requires Node 18+ (global fetch). No keys, no installs.
 * Fail-safe: a hard fetch failure on EITHER chain exits non-zero and writes
 * NOTHING. A partial artifact would silently mis-scale the index, so the driver
 * is left Pending rather than wrong. A Blockscout answer that is neither a list of
 * logs nor its "No logs found" reply (a rate-limit or error message) is a failure,
 * not zero events. Blockscout also says "No logs found" to a range it cannot serve,
 * which this script cannot tell apart; the per-chain floor in data-gates.js is the
 * check for that.
 */

const fs   = require('node:fs');
const path = require('node:path');
const { DAY, LOOKBACK_DAYS, USDT_ETH, USDT_TRON, addFirstSeen, assembleBlacklist } = require('./lib/blacklist-core.js');

const ROOT = path.resolve(__dirname, '..');
const outArg = process.argv.indexOf('--out');
const OUT = path.resolve(outArg > 0 ? process.argv[outArg + 1] : path.join(ROOT, '.staging', 'blacklist.json'));

// ── Ethereum ────────────────────────────────────────────────────────────────
const TOPIC_ADDED_BLACKLIST =
  '0x42e160154868087d6bfdc0ca23d96a1c1cfa32f1b72ba9ba27b69b98a0d819dc';
const BLOCKSCOUT = 'https://eth.blockscout.com/api';
const RPC = 'https://ethereum-rpc.publicnode.com'; // eth_blockNumber is keyless

// ── Tron ────────────────────────────────────────────────────────────────────
const TRONGRID  = 'https://api.trongrid.io';

const BLOCKS_PER_DAY = 7200;            // ~12s blocks
const CHUNK = 100_000;                  // ~14 days/chunk → ~28 calls; well under the result cap
const TRON_PAGE = 200;                  // TronGrid max page size
const TRON_MAX_PAGES = 80;              // backstop; ~16k events, far above observed volume
const sleep = ms => new Promise(r => setTimeout(r, ms));

const log = (...a) => console.log('[blacklist]', ...a);

async function getJson(url, ms = 25_000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${r.status} ${url.slice(0, 80)}`);
  return r.json();
}

// Retry wrapper — keyless endpoints rate-limit; back off rather than fail the run.
async function getJsonRetry(url, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await getJson(url); }
    catch (e) { last = e; await sleep(900 * (i + 1)); }
  }
  throw last;
}

async function latestBlock() {
  const j = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
    signal: AbortSignal.timeout(15_000),
  }).then(r => r.json());
  const n = parseInt(j.result, 16);
  if (!Number.isFinite(n)) throw new Error('could not read latest block number');
  return n;
}

// Blockscout: {status, message, result}. A list is logs; "No logs found" (with an
// empty or string result) is an empty range. Anything else is an error reply, and
// counting it as zero events is how a degraded scan used to pass as a quiet year.
function logsFromBlockscout(j) {
  if (j && Array.isArray(j.result)) return j.result;
  if (j && /no logs found/i.test(String(j.message || ''))) return [];
  throw new Error(`Blockscout error reply: ${JSON.stringify(j).slice(0, 160)}`);
}

// One Blockscout logs page for a [from,to] block range. Returns raw log rows.
async function getLogsRange(from, to) {
  const url = `${BLOCKSCOUT}?module=logs&action=getLogs` +
    `&address=${USDT_ETH}&topic0=${TOPIC_ADDED_BLACKLIST}` +
    `&fromBlock=${from}&toBlock=${to}`;
  return logsFromBlockscout(await getJson(url));
}

// AddedBlackList(_user): _user is the non-indexed arg, last 20 bytes of `data`.
function addrFromData(data) {
  if (!data || data.length < 42) return null;
  return ('0x' + data.slice(-40)).toLowerCase();
}

// ── Ethereum scan ───────────────────────────────────────────────────────────
async function scanEthereum(now) {
  log('ethereum: finding chain head (keyless RPC)…');
  const head = await latestBlock();
  const startBlock = Math.max(0, head - LOOKBACK_DAYS * BLOCKS_PER_DAY);
  log(`ethereum: head=${head}  scanning from ${startBlock} in ${CHUNK}-block chunks`);

  // first-seen timestamp per blacklisted address (a fresh freeze = a new address)
  const firstSeen = new Map();
  let pages = 0, rawLogs = 0;
  for (let from = startBlock; from <= head; from += CHUNK) {
    const to = Math.min(from + CHUNK - 1, head);
    let rows;
    try {
      rows = await getLogsRange(from, to);
    } catch (_) {
      await sleep(800);
      rows = await getLogsRange(from, to);   // one retry, then the run fails
    }
    pages++; rawLogs += rows.length;
    for (const rowuse of rows) {
      addFirstSeen(firstSeen, addrFromData(rowuse.data), parseInt(rowuse.timeStamp, 16));
    }
    await sleep(220); // be polite to the keyless endpoint
  }
  log(`ethereum: scanned ${pages} pages · ${rawLogs} raw logs · ${firstSeen.size} distinct addresses`);
  return firstSeen;
}

// ── Tron scan ───────────────────────────────────────────────────────────────
// TronGrid indexes contract events natively, so this is a straight cursor walk
// backwards from now to the lookback floor — no block-range chunking needed.
async function scanTron(now) {
  const floorMs = (now - LOOKBACK_DAYS * DAY) * 1000;
  log(`tron: walking AddedBlackList events back to ${new Date(floorMs).toISOString().slice(0, 10)}…`);

  const firstSeen = new Map();
  let url = `${TRONGRID}/v1/contracts/${USDT_TRON}/events`
          + `?event_name=AddedBlackList&limit=${TRON_PAGE}`
          + `&order_by=block_timestamp,desc&min_timestamp=${floorMs}`;
  let pages = 0, rawEvents = 0;

  while (url && pages < TRON_MAX_PAGES) {
    const j = await getJsonRetry(url);
    if (j.success === false) throw new Error(`trongrid: ${JSON.stringify(j.error || j).slice(0, 120)}`);
    const rows = j.data || [];
    pages++; rawEvents += rows.length;

    for (const ev of rows) {
      const res = ev.result || {};
      const addr = String(res._user || res['0'] || '').toLowerCase();
      addFirstSeen(firstSeen, addr, Math.floor(Number(ev.block_timestamp) / 1000));
    }

    const next = j.meta && j.meta.links && j.meta.links.next;
    if (!next || rows.length === 0) break;
    url = next;
    await sleep(180);
  }

  if (pages >= TRON_MAX_PAGES) {
    throw new Error(`tron: hit page backstop (${TRON_MAX_PAGES}) — window may be clipped, refusing partial artifact`);
  }
  log(`tron: walked ${pages} pages · ${rawEvents} raw events · ${firstSeen.size} distinct addresses`);
  return firstSeen;
}

module.exports = { logsFromBlockscout };

if (require.main === module) {
  (async () => {
    const now = Math.floor(Date.now() / 1000);

    // Both chains must succeed. A one-chain artifact would silently mis-scale the
    // driver, which is worse than leaving it Pending.
    const ethSeen  = await scanEthereum(now);
    const tronSeen = await scanTron(now);

    const out = assembleBlacklist({
      ethSeen, tronSeen, now,
      asOf: new Date().toISOString().slice(0, 10),
      sources: {
        ethereum: 'https://eth.blockscout.com/api (module=logs, AddedBlackList) — keyless',
        tron: 'https://api.trongrid.io (contract events, AddedBlackList) — keyless',
      },
      comment: 'Build-time on-chain snapshot of USDT AddedBlackList events across Ethereum + Tron. SRPI input #3 at v1.1 (v1 was Ethereum-only). Headline figures are COMBINED; per-chain splits under chains{}. Re-derivable from events[]; refreshed on each build. events[] is stripped from the browser payload by scripts/build.js.',
    });
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');

    const eth = out.chains.ethereum, tron = out.chains.tron;
    const pct = out.total_365d ? (eth.total_365d / out.total_365d * 100).toFixed(1) : '0.0';
    log(`COMBINED  added_30d=${out.added_30d}  baseline_30d=${out.baseline_30d}  total_365d=${out.total_365d}`);
    log(`  ethereum  30d=${eth.added_30d}  365d=${eth.total_365d}  (${pct}% of freeze events — what v1 saw)`);
    log(`  tron      30d=${tron.added_30d}  365d=${tron.total_365d}`);
    log(`last 3 months: ${out.monthly.slice(-3).map(b => `${b.ym}=${b.n}(e${b.eth}/t${b.tron})`).join('  ')}`);
    log(`wrote ${path.relative(ROOT, OUT)}`);
  })().catch(e => { console.error('[blacklist] FAILED — no artifact written:', e.message); process.exit(1); });
}
