/*
 * history-check.js — the two checks on an SRPI history artifact, shared by
 * scripts/verify-history.js (the verify suite) and scripts/refresh-data.js (the gate
 * a freshly reconstructed history must pass before it replaces data/srpi-history.json).
 *
 *   1. formulaCheck: offline, exact, every point. Re-derives each stored score from the
 *      inputs recorded beside it with the shared v0 implementation. No tolerance.
 *   2. driftCheck: live, sampled. Re-fetches the primary sources and compares them with
 *      the recorded inputs. Small drift is routine CoinGecko revision; pervasive drift
 *      means the artifact was built from a throttled or degraded fetch, and fails.
 *
 * The fetchers are injectable so the gate logic is tested offline (scripts/test/).
 */

const { DAY, fetchOfacDates, fetchDailyPrices, scoreFor, scoreFromInputs } = require('./srpi-core');

const SAMPLES = 12;            // days re-fetched for the drift check
const MIN_SETTLE = 3;          // skip the most recent days — marks can still be settling
const DRIFT_TOL = 1;           // per-day |Δ| considered routine upstream revision
const DRIFT_FAIL_RATIO = 0.5;  // fail if more than half the samples exceed DRIFT_TOL
const MIN_POINTS = 30;

const median = xs => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const pointsOf = hist => ((hist && hist.points) || []).filter(p => p && p.d && typeof p.v === 'number');

// { ok, n, mismatches: [{d, stored, derived}], missingInputs, reason }
function formulaCheck(hist) {
  const points = pointsOf(hist);
  if (points.length < MIN_POINTS) return { ok: false, n: points.length, mismatches: [], missingInputs: 0, reason: `history too short (${points.length} points)` };
  const mismatches = [];
  let missingInputs = 0;
  for (const p of points) {
    const r = scoreFromInputs(p.in);
    if (!r) { missingInputs++; continue; }
    if (r.v !== p.v) mismatches.push({ d: p.d, stored: p.v, derived: r.v });
  }
  let reason = null;
  if (missingInputs) reason = `${missingInputs}/${points.length} points carry no recorded inputs`;
  else if (mismatches.length) reason = `${mismatches.length}/${points.length} points do not match the published v0 formula applied to their own recorded inputs`;
  return { ok: !reason, n: points.length, mismatches, missingInputs, reason };
}

// Evenly spaced settled days to re-fetch.
function samplePoints(hist, nowMs) {
  const cutoff = new Date(nowMs - MIN_SETTLE * DAY).toISOString().slice(0, 10);
  const eligible = pointsOf(hist).filter(p => p.d <= cutoff);
  if (eligible.length < SAMPLES) return { eligible: eligible.length, samples: null };
  const picks = [];
  for (let k = 0; k < SAMPLES; k++) {
    const idx = Math.round(k * (eligible.length - 1) / (SAMPLES - 1));
    if (!picks.includes(idx)) picks.push(idx);
  }
  return { eligible: eligible.length, samples: picks.map(i => eligible[i]) };
}

/*
 * { ok, checked, over, median, lines, reason, unavailable? }
 * unavailable: true means the sources did not answer, so nothing was learned about the data.
 * fetchers: { fetchOfacDates, fetchDailyPrices } (default: the live ones in srpi-core)
 */
async function driftCheck(hist, { fetchers = { fetchOfacDates, fetchDailyPrices }, nowMs = Date.now() } = {}) {
  const { eligible, samples } = samplePoints(hist, nowMs);
  if (!samples) return { ok: false, checked: 0, over: 0, median: 0, lines: [], reason: `only ${eligible} settled points to sample` };

  let dates, usdt, usdc;
  try {
    dates = await fetchers.fetchOfacDates(90);
    usdt  = await fetchers.fetchDailyPrices('tether');
    usdc  = await fetchers.fetchDailyPrices('usd-coin');
  } catch (e) {
    return { ok: false, unavailable: true, checked: 0, over: 0, median: 0, lines: [], reason: `sources unavailable for the drift check: ${e.message}` };
  }

  const deltas = [], lines = [];
  let over = 0, checked = 0;
  for (const sample of samples) {
    const s = scoreFor(new Date(sample.d + 'T00:00:00Z').getTime(), dates, usdt, usdc);
    if (!s) { lines.push(`   ${sample.d}  stored=${sample.v}  — no settled input now, skipped`); continue; }
    const d = Math.abs(s.v - sample.v);
    checked++; deltas.push(d);
    if (d > DRIFT_TOL) over++;
    const devDrift = sample.in ? Math.abs(s.peg.maxDevBps - Math.max(Math.abs(sample.in.usdt - 1), Math.abs(sample.in.usdc - 1)) * 10000) : NaN;
    lines.push(
      `   ${sample.d}  stored=${String(sample.v).padStart(3)}  live-recompute=${String(s.v).padStart(3)}  Δ=${d}` +
      `   [c90 ${sample.in ? sample.in.c90 : '?'}→${s.tempo.count90}, peg dev drift ${devDrift.toFixed(2)}bps]` +
      (d > DRIFT_TOL ? '  ← beyond routine revision' : '')
    );
  }
  const med = median(deltas);
  if (!checked) return { ok: false, unavailable: true, checked, over, median: med, lines, reason: 'no sampled day could be re-fetched — sources unavailable' };
  if (over / checked > DRIFT_FAIL_RATIO) {
    return { ok: false, checked, over, median: med, lines,
      reason: `${over}/${checked} sampled days drift beyond ±${DRIFT_TOL} (median Δ=${med}); too pervasive to be upstream revision, so the artifact was likely built from a throttled fetch` };
  }
  return { ok: true, checked, over, median: med, lines, reason: null };
}

module.exports = { formulaCheck, driftCheck, samplePoints, SAMPLES, MIN_SETTLE, DRIFT_TOL, DRIFT_FAIL_RATIO };
