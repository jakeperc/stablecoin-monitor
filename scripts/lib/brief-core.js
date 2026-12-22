/*
 * Regime Brief derivations — the single place every computed figure in the brief
 * comes from.
 *
 * The brief is a document, and a document's sentences go stale in a way a dashboard's
 * do not: a dashboard cell that reads "300" is re-fetched, but a sentence that reads
 * "freezes are running above baseline" stays on the page after the data moves under
 * it. So the brief hardcodes NO figure and NO direction word. Every number and every
 * comparative ("above/below baseline", "rising/easing") is derived here from the
 * artifacts at build time, which means a rebuild cannot leave a true sentence behind
 * as a false one.
 *
 * Pure functions over already-fetched artifacts — no network, no clock of its own
 * (the build's date is passed in), so the same inputs always produce the same brief.
 */

const DAY = 86_400_000;

const iso  = ms => new Date(ms).toISOString().slice(0, 10);
const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const pct  = (n, d) => (d ? (n / d) * 100 : 0);

// Whole-day countdown, computed against the build date rather than Date.now() so a
// rebuilt brief and the artifact it was built from can never disagree by a few hours.
function daysUntil(dateStr, fromMs) {
  if (!dateStr) return null;
  return Math.ceil((new Date(dateStr + 'T00:00:00Z').getTime() - fromMs) / DAY);
}

// Same banding as the dashboard (app.js srpiBand) and the methodology page. Restated
// here rather than imported because app.js is browser-side JSX; if the bands are ever
// retuned, both call sites must move together — that is what the band table in the
// brief's SRPI section is for, so a drift is visible on the page itself.
function band(score) {
  if (score == null) return { word: '—',            key: 'none' };
  if (score < 30)    return { word: 'Low pressure', key: 'low'  };
  if (score < 60)    return { word: 'Moderate',     key: 'mod'  };
  if (score < 80)    return { word: 'Elevated',     key: 'high' };
  return { word: 'High pressure', key: 'severe' };
}

/*
 * The reconstructed SRPI series over the brief's window.
 *
 * NOTE the version asymmetry, which the brief must state and not paper over: this
 * artifact is the v0 formula (tempo + peg only). The live dashboard computes v1.1
 * (four inputs, including regulatory proximity, which spikes as a comment deadline
 * approaches). The two legitimately read differently on the same day. Reporting the
 * reconstruction as if it were the live index would be the exact back-revision the
 * property's honesty commitments forbid.
 */
function srpiWindow(history) {
  const points = ((history && history.points) || []).filter(p => typeof p.v === 'number');
  if (points.length < 2) return null;

  const vals  = points.map(p => p.v);
  const first = points[0], last = points[points.length - 1];

  // Trend is measured as the shift between the two most recent 30-day means rather
  // than first-vs-last, so one noisy endpoint cannot name the quarter's direction.
  const half  = Math.min(30, Math.floor(points.length / 2));
  const recent = mean(vals.slice(-half));
  const prior  = mean(vals.slice(-2 * half, -half));
  const delta  = (recent != null && prior != null) ? recent - prior : null;

  // A 1-point band on a 0–100 index is noise, not a trend. Naming it "rising" would
  // manufacture a story out of rounding.
  let direction = 'held flat';
  if (delta != null && delta >= 1)  direction = 'drifted higher';
  if (delta != null && delta <= -1) direction = 'eased';

  return {
    formula: (history.formula || 'v0'),
    reconstructed: points.every(p => p.recon),
    n: points.length,
    from: first.d, to: last.d,
    open: first.v, close: last.v,
    min: Math.min(...vals), max: Math.max(...vals),
    mean: mean(vals),
    recentMean: recent, priorMean: prior, delta, direction,
    band: band(last.v),
    points,
  };
}

/*
 * Enforcement chronology from the USDT freeze snapshot.
 *
 * `added_30d` vs `baseline_30d` is the same comparison SRPI input #4 makes, so the
 * brief's chronology and the index's driver bar cannot tell different stories.
 */
function freezeChronology(blacklist) {
  if (!blacklist) return null;
  const monthly = blacklist.monthly || [];
  const chains  = blacklist.chains  || null;

  const ratio = blacklist.baseline_30d ? blacklist.added_30d / blacklist.baseline_30d : null;
  const peak  = monthly.reduce((a, m) => (!a || m.n > a.n ? m : a), null);

  return {
    asOf: blacklist.as_of,
    windowDays: blacklist.window_days,
    scope: blacklist.scope,
    inputVersion: blacklist.input_version,
    transitionOn: blacklist.transition_on,
    added30: blacklist.added_30d,
    baseline30: blacklist.baseline_30d,
    total365: blacklist.total_365d,
    ratio,
    // Direction word derived, never written: at 1.0 the freeze tempo is exactly its
    // own annual baseline, so the ±10% dead band keeps normal variation from being
    // reported as a trend in either direction.
    versusBaseline: ratio == null ? 'unknown'
      : ratio >= 1.1 ? 'above'
      : ratio <= 0.9 ? 'below'
      : 'at',
    peak,
    monthly,
    chains,
    tronShare: chains ? pct(chains.tron.total_365d, blacklist.total_365d) : null,
    ethShare:  chains ? pct(chains.ethereum.total_365d, blacklist.total_365d) : null,
  };
}

/*
 * The cross-reference finding: how much of the issuer's freeze activity matches an
 * OFAC listing, and how much has no SDN match (its basis is not in this data). This is the brief's
 * single most load-bearing analytic claim, so it is computed from the same xref block
 * scripts/verify-sdn.js gates rather than restated by hand.
 */
function enforcementSplit(xref) {
  if (!xref || !xref.log_to_sdn) return null;
  const { matched_events: matched, of_events: total } = xref.log_to_sdn;
  const unmatched = total - matched;
  return {
    matched, total, unmatched,
    matchedPct: pct(matched, total),
    windowDays: xref.in ? xref.in.window_days : null,
    blacklistAsOf: xref.in ? xref.in.blacklist_as_of : null,
    sdnInLog: xref.sdn_in_log || null,
    scopeNote: xref.scope_note || '',
    latency: xref.latency || null,
  };
}

// Legislative milestones with countdowns resolved against the build date, sorted by
// whichever decision lands next — the same ordering the Rules view uses.
function regulatoryOutlook(regulatory, nowMs) {
  const milestones = ((regulatory && regulatory.milestones) || []).map(m => ({
    ...m,
    days: daysUntil(m.countdown_to, nowMs),
  }));
  const upcoming = milestones
    .filter(m => m.days != null && m.days > 0)
    .sort((a, b) => a.days - b.days);
  return { asOf: (regulatory && regulatory.as_of) || '', milestones, upcoming, next: upcoming[0] || null };
}

// Designation chronology for the case studies, oldest first — the brief reads as a
// history, where the dashboard's card grid reads as a catalogue.
function caseChronology(spotlight) {
  const cases = ((spotlight && spotlight.cases) || []).map(c => ({
    id: c.id, actor: c.actor, designated: c.designated, program: c.program,
    first: c.first || null, summary: c.summary,
    addresses: (c.addresses || []).length,
    addressTotal: c.address_total || (c.addresses || []).length,
    sourceUrl: c.source_url, sourceLabel: c.source_label,
  }));
  cases.sort((a, b) => String(a.designated).localeCompare(String(b.designated)));
  return { asOf: (spotlight && spotlight.as_of) || '', cases };
}

// Calibration standing. A ledger with no resolved entries reports "no resolved
// forecasts yet" rather than an undefined Brier — the ledger's credibility comes from
// showing the denominator, including when it is zero.
function calibrationRecord(calibration) {
  if (!calibration) return null;
  const open     = calibration.open     || [];
  const resolved = calibration.resolved || [];
  return {
    asOf: calibration.as_of || '',
    open, resolved,
    runningBrier: calibration.running_brier ?? null,
    runningN: calibration.running_n ?? resolved.length,
    hasRecord: resolved.length > 0,
  };
}

/*
 * The window the brief covers. Anchored to the SRPI series (the only artifact that is
 * a genuine time series) so the stated period is one the document can actually
 * evidence, instead of a calendar quarter it merely overlaps.
 */
function briefPeriod(srpi, buildDate) {
  if (!srpi) return { label: `as of ${buildDate}`, from: null, to: buildDate };
  const to = new Date(srpi.to + 'T00:00:00Z');
  const q  = Math.floor(to.getUTCMonth() / 3) + 1;
  return {
    label: `Q${q} ${to.getUTCFullYear()}`,
    from: srpi.from,
    to: srpi.to,
    days: srpi.n,
  };
}

module.exports = {
  DAY, iso, mean, pct, daysUntil, band,
  srpiWindow, freezeChronology, enforcementSplit,
  regulatoryOutlook, caseChronology, calibrationRecord, briefPeriod,
};
