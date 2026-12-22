// SRPI: the live four-input score, and which inputs count toward it.
//
// Pure: no clock, network or DOM of its own. The caller passes nowMs, so the same
// inputs always give the same score and the rules are tested offline
// (scripts/test/srpi-score.test.js). Bundled into the page by esbuild, and read by
// scripts/lib/llms-render.js (the weights, as typed) and scripts/lib/brief-render.js
// (the version), so keep it plain CommonJS with no Node-only imports.
//
// The reconstructed history (scripts/lib/srpi-core.js) is a different formula, v0:
// tempo and peg only. It never reads the freeze log or the regulatory milestones, so
// nothing here changes it.

const { FREEZE_LOG_STALE_DAYS, REGULATORY_STALE_DAYS, isFresh } = require('../../../scripts/lib/stale-limits.js');

const DAY_MS = 86_400_000;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

// The formula version stamped on every live reading and shown beside it.
//   v1    4 inputs; blacklist velocity counted Ethereum USDT only
//   v1.1  (2026-07-29) blacklist velocity counts Ethereum + Tron
//   v1.2  (2026-12-01) a build-time snapshot input past its stale limit is excluded
//         from the score instead of counted, and the weights renormalize
// A freeze log without chains{} is the Ethereum-only v1 input, so the stamp is derived
// from the artifact and can never drift from the data that produced the score.
const SRPI_FORMULA = 'v1.2';
const srpiVersion = blacklist => ((blacklist && blacklist.chains) ? SRPI_FORMULA : 'v1');

// tempo + peg are the LIVE SPINE (SRPI is withheld if either is down). reg-proximity and
// blacklist are optional: a missing one, or a snapshot past its stale limit, is dropped
// and the remaining weights are renormalized, so the score is never deflated. (See /srpi.)
const SRPI_WEIGHTS = { tempo: 0.30, peg: 0.30, reg: 0.25, blacklist: 0.15 };

const HALF_LIFE_DAYS = 45; // ties to the ~30–60d FR comment window

// Whole days from nowMs to 00:00 UTC on dateStr (YYYY-MM-DD), rounded up. The page's
// The Rules countdowns use this same function, so the two cannot disagree.
function daysUntilAt(dateStr, nowMs) {
  if (!dateStr) return null;
  const target = Date.parse(dateStr + 'T00:00:00Z');
  return Math.ceil((target - nowMs) / DAY_MS);
}

// Regulatory proximity (0–100): soonest upcoming decision across live docket comment
// deadlines + curated milestone countdowns, decayed by HALF_LIFE_DAYS. hasInput
// distinguishes a real "quiet docket" 0 from "no data at all".
function regProximityScore(reg, milestones, nowMs) {
  const ds = [];
  if (reg && reg.items) for (const it of reg.items) { const d = daysUntilAt(it.closes, nowMs); if (d != null && d > 0) ds.push(d); }
  if (milestones) for (const m of milestones) { const d = m.countdown_to ? daysUntilAt(m.countdown_to, nowMs) : null; if (d != null && d > 0) ds.push(d); }
  const hasInput = !!((reg && reg.items && reg.items.length) || (milestones && milestones.length));
  if (!ds.length) return { score: 0, dMin: null, hasInput };
  const dMin = Math.min(...ds);
  return { score: Math.round(100 * Math.pow(2, -dMin / HALF_LIFE_DAYS)), dMin, hasInput: true };
}

// Tether blacklist velocity (0–100) from the build-time freeze-log snapshot
// (data/blacklist.json). Same shape as tempoScore: 30d freezes vs annual baseline.
function blacklistVelocityScore(bl) {
  if (!bl || bl.added_30d == null || !bl.baseline_30d) return { score: null, hasInput: false };
  return {
    score: Math.round(clamp(50 * (bl.added_30d / bl.baseline_30d), 0, 100)),
    added30: bl.added_30d, baseline30: bl.baseline_30d, asOf: bl.as_of, hasInput: true,
  };
}

/*
 * Which build-time snapshot inputs are past their stale limit at nowMs, and so are
 * excluded from the score. Only an input that would otherwise count is listed.
 *   blacklist  the freeze log, against FREEZE_LOG_STALE_DAYS
 *   reg        the curated regulatory milestones, against REGULATORY_STALE_DAYS, but
 *              only when they are the regulatory input on their own: no rulemaking
 *              docket fetched this page load and none in the browser cache (reg null).
 * Browser-cached live readings (tempo, peg, a cached docket) are not snapshots: they
 * keep counting and are labelled with their own date (see input-freshness.js).
 */
function staleSnapshotInputs({ reg, rp, bl, blacklist, regulatoryAsOf, nowMs }) {
  const out = [];
  if (rp.hasInput && !reg && !isFresh(regulatoryAsOf, REGULATORY_STALE_DAYS, nowMs)) {
    out.push({ key: 'reg', label: 'regulatory milestones', asOf: regulatoryAsOf || null, limitDays: REGULATORY_STALE_DAYS });
  }
  if (bl.hasInput && !isFresh(blacklist.as_of, FREEZE_LOG_STALE_DAYS, nowMs)) {
    out.push({ key: 'blacklist', label: 'freeze log', asOf: blacklist.as_of || null, limitDays: FREEZE_LOG_STALE_DAYS });
  }
  return out;
}

/*
 * The live SRPI reading, or null while it is withheld (tempo or peg missing).
 *   pegs, ofac        live (or browser-cached) CoinGecko and Federal Register readings
 *   reg               the rulemaking docket, fetched this page load or cached; null if neither
 *   milestones        the curated regulatory milestones (data/regulatory.json)
 *   blacklist         the freeze-log snapshot (data/blacklist.json, events stripped)
 *   regulatoryAsOf    data/regulatory.json's as-of date
 *   nowMs             the time to judge countdowns and staleness at (required)
 * score is the weighted mean of the inputs that count, weights renormalized over them.
 * excluded lists each snapshot input left out for being past its stale limit.
 */
function computeSrpi(pegs, ofac, reg, milestones, blacklist, { regulatoryAsOf = null, nowMs } = {}) {
  if (!Number.isFinite(nowMs)) throw new Error('computeSrpi: nowMs is required');
  if (!pegs || !ofac || ofac.count90 == null || !ofac.baseline90) return null;
  const base = ofac.baseline90 > 0 ? ofac.baseline90 : 1;
  const tempoScore = Math.round(clamp(50 * (ofac.count90 / base), 0, 100));
  let maxDevBps = 0;
  for (const r of pegs) {
    if ((r.id === 'tether' || r.id === 'usd-coin') && r.price != null) {
      maxDevBps = Math.max(maxDevBps, Math.abs(r.price - 1) * 10000);
    }
  }
  const pegScore = Math.round(clamp(100 * (maxDevBps / 50), 0, 100));
  const rp = regProximityScore(reg, milestones, nowMs);
  const bl = blacklistVelocityScore(blacklist);
  const excluded = staleSnapshotInputs({ reg, rp, bl, blacklist, regulatoryAsOf, nowMs });
  const isOut = key => excluded.some(x => x.key === key);
  const regOn = rp.hasInput && !isOut('reg');
  const blOn = bl.hasInput && bl.score != null && !isOut('blacklist');

  const parts = [
    { s: tempoScore, w: SRPI_WEIGHTS.tempo,     on: true },
    { s: pegScore,   w: SRPI_WEIGHTS.peg,       on: true },
    { s: rp.score,   w: SRPI_WEIGHTS.reg,       on: regOn },
    { s: bl.score,   w: SRPI_WEIGHTS.blacklist, on: blOn },
  ].filter(p => p.on);
  const wSum  = parts.reduce((a, p) => a + p.w, 0);
  const score = Math.round(parts.reduce((a, p) => a + p.w * p.s, 0) / wSum);

  return {
    // inputsUsed = inputs counted in the score. Whether each is LIVE is a separate
    // question (fetched this page load, or a snapshot within its stale limit), answered
    // by srpiInputFreshness() at render time.
    score, ver: srpiVersion(blacklist), inputsUsed: parts.length,
    tempoScore, pegScore,
    regScore: regOn ? rp.score : null, regDays: regOn ? rp.dMin : null,
    blScore: blOn ? bl.score : null, blAdded30: bl.added30, blBaseline30: bl.baseline30, blAsOf: bl.asOf,
    excluded,
    maxDevBps: Math.round(maxDevBps), count90: ofac.count90, baseline90: Math.round(base * 10) / 10,
  };
}

module.exports = {
  SRPI_FORMULA, SRPI_WEIGHTS, HALF_LIFE_DAYS,
  srpiVersion, daysUntilAt, regProximityScore, blacklistVelocityScore, staleSnapshotInputs, computeSrpi,
};
