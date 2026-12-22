/*
 * Shared SRPI v0 core — the single definition of the formula and its inputs.
 *
 * Both scripts/reconstruct-srpi.js (writer) and scripts/verify-history.js (prover)
 * import from here. They MUST NOT re-implement any of this: when they each had
 * their own copy, the window conventions silently drifted apart (the writer used a
 * half-open (D−90, D] window, the prover a closed [D−90, D] one), so the integrity
 * probe was comparing two subtly different formulas and calling it agreement.
 *
 *   score(D) = round( 0.5·tempoScore(D) + 0.5·pegScore(D) )
 *     tempoScore(D) = clamp(50 · count90(D)/baseline90(D), 0, 100)
 *       count90(D)    = OFAC FR docs published in (D−90, D]     ← half-open, lower bound EXCLUSIVE
 *       baseline90(D) = OFAC FR docs in (D−730, D] · 90/730
 *     pegScore(D)   = clamp(100 · maxDevBps(D)/50, 0, 100)
 *       maxDevBps(D)  = max(|USDT−1|, |USDC−1|) at 00:00 UTC on day D, in bps
 *
 * Requires Node 18+ (global fetch). No keys, no installs.
 */

const DAY = 86_400_000;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const isoDaysAgo = d => new Date(Date.now() - d * DAY).toISOString().slice(0, 10);
const iso = ms => new Date(ms).toISOString().slice(0, 10);

const FR_BASE = 'https://www.federalregister.gov/api/v1/documents.json';
const FR_OFAC = 'conditions[agencies][]=foreign-assets-control-office';
const CG = id => `https://api.coingecko.com/api/v3/coins/${id}/market_chart?vs_currency=usd&days=200&interval=daily`;

// CoinGecko's keyless tier rate-limits aggressively on a ~60s window, and a throttled
// run used to surface as a silently wrong artifact rather than a failure. Retry on
// 429/5xx with a backoff long enough to outlast that window — `npm run verify` calls
// CoinGecko from three scripts back to back, so the later ones start already throttled.
// Give up loudly after that: a missing artifact is honest, a wrong one is not.
const BACKOFF_MS = [5_000, 15_000, 40_000, 60_000];

async function getJson(url, { timeoutMs = 20_000, attempts = 5 } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    let waitMs = BACKOFF_MS[Math.min(i, BACKOFF_MS.length - 1)];
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (r.ok) return r.json();
      if (r.status !== 429 && r.status < 500) throw new Error(`${r.status} ${url.slice(0, 80)}`);
      const ra = Number(r.headers.get('retry-after'));
      if (Number.isFinite(ra) && ra > 0) waitMs = Math.min(ra * 1000, 90_000);
      lastErr = new Error(`${r.status} ${url.slice(0, 80)}`);
    } catch (e) {
      lastErr = e;
    }
    if (i < attempts - 1) {
      console.error(`  [retry ${i + 1}/${attempts - 1}] ${lastErr.message} — waiting ${Math.round(waitMs / 1000)}s`);
      await new Promise(res => setTimeout(res, waitMs));
    }
  }
  throw lastErr;
}

// All OFAC FR publication dates over a window long enough to cover every D's 730d baseline.
async function fetchOfacDates(outDays) {
  const gte = isoDaysAgo(outDays + 730 + 5);
  const url = `${FR_BASE}?${FR_OFAC}&order=oldest&per_page=1000&conditions[publication_date][gte]=${gte}&fields[]=publication_date`;
  const j = await getJson(url);
  const dates = (j.results || []).map(x => x.publication_date).filter(Boolean).sort();
  if ((j.count ?? dates.length) > dates.length) {
    throw new Error(`FR returned ${j.count} docs but only ${dates.length} fetched — add paging`);
  }
  return dates; // ISO yyyy-mm-dd, ascending
}

/*
 * date -> settled 00:00 UTC price.
 *
 * Previously this was a last-write-wins map over whatever samples came back, which
 * made the mark depend on the response's granularity and on what time of day the
 * script happened to run — the same day could re-derive to a different price hours
 * later, and 68 of 90 reconstructed points moved between two runs minutes apart.
 * We now pin each day to the sample nearest its own 00:00 UTC and refuse anything
 * further than MAX_SKEW away, so daily and intraday responses converge on the same
 * instant and an unsettled day becomes an honest gap instead of a silent guess.
 */
const MAX_SKEW_MS = 6 * 3600_000;

async function fetchDailyPrices(id) {
  const j = await getJson(CG(id));
  const samples = (j.prices || []).filter(p => Array.isArray(p) && p.length >= 2);
  if (!samples.length) throw new Error(`no price samples for ${id}`);

  const best = new Map(); // dateStr -> { price, skew }
  for (const [ms, price] of samples) {
    if (typeof ms !== 'number' || typeof price !== 'number') continue;
    const dateStr = iso(ms);
    const midnight = new Date(dateStr + 'T00:00:00Z').getTime();
    const skew = Math.abs(ms - midnight);
    if (skew > MAX_SKEW_MS) continue;            // e.g. today's live intraday tick
    const cur = best.get(dateStr);
    if (!cur || skew < cur.skew) best.set(dateStr, { price, skew });
  }
  if (best.size < 30) throw new Error(`only ${best.size} settled daily marks for ${id} — refusing partial series`);
  return new Map([...best].map(([d, v]) => [d, v.price]));
}

// count90 / count730 over the half-open window (D−N, D], from an ascending date list.
function tempoScoreFor(dayMs, dates) {
  const Dstr = iso(dayMs);
  const c90 = iso(dayMs - 90 * DAY);
  const c730 = iso(dayMs - 730 * DAY);
  let count90 = 0, count730 = 0;
  for (const ds of dates) {
    if (ds > Dstr) break;          // ascending; nothing later counts for day D
    if (ds > c730) count730++;
    if (ds > c90) count90++;
  }
  const baseline90 = count730 * 90 / 730;
  if (!baseline90) return null;
  return { score: clamp(50 * (count90 / baseline90), 0, 100), count90, count730, baseline90 };
}

function pegScoreFor(dateStr, usdt, usdc) {
  const a = usdt.get(dateStr), b = usdc.get(dateStr);
  if (a == null || b == null) return null;
  const maxDevBps = Math.max(Math.abs(a - 1), Math.abs(b - 1)) * 10000;
  return { score: clamp(100 * (maxDevBps / 50), 0, 100), maxDevBps, usdt: a, usdc: b };
}

// The published v0 score for one day, or null if any input is missing (honest gap).
function scoreFor(dayMs, dates, usdt, usdc) {
  const dateStr = iso(dayMs);
  const t = tempoScoreFor(dayMs, dates);
  const p = pegScoreFor(dateStr, usdt, usdc);
  if (!t || !p) return null;
  return {
    date: dateStr,
    v: Math.round(0.5 * t.score + 0.5 * p.score),
    tempo: t,
    peg: p,
    // The exact primary-source inputs this score was computed from, recorded into the
    // artifact so the point stays re-derivable even after the upstream source revises
    // its own history. CoinGecko's keyless market_chart endpoint does re-state past
    // 00:00 UTC marks by a basis point or two on its own refresh cycle; without these
    // recorded inputs, "independently re-derivable" would quietly stop being true.
    in: {
      c90: t.count90,
      c730: t.count730,
      usdt: Number(p.usdt.toFixed(8)),
      usdc: Number(p.usdc.toFixed(8)),
    },
  };
}

// Re-derive a score from recorded inputs alone — no network, exact, forever.
// This is the hard integrity check: it proves the stored value is the published
// formula applied to the stored inputs, with no tolerance and no wiggle room.
function scoreFromInputs(input) {
  if (!input || typeof input !== 'object') return null;
  const { c90, c730, usdt, usdc } = input;
  if (![c90, c730, usdt, usdc].every(n => typeof n === 'number' && Number.isFinite(n))) return null;
  const baseline90 = c730 * 90 / 730;
  if (!baseline90) return null;
  const tempo = clamp(50 * (c90 / baseline90), 0, 100);
  const maxDevBps = Math.max(Math.abs(usdt - 1), Math.abs(usdc - 1)) * 10000;
  const peg = clamp(100 * (maxDevBps / 50), 0, 100);
  return { v: Math.round(0.5 * tempo + 0.5 * peg), tempo, peg, maxDevBps, baseline90 };
}

module.exports = {
  DAY, clamp, iso, isoDaysAgo,
  getJson, fetchOfacDates, fetchDailyPrices,
  tempoScoreFor, pegScoreFor, scoreFor, scoreFromInputs,
};
