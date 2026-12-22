// Which SRPI inputs are live right now, for the "N of 4 inputs live" label.
//
// An input counts as live only if it was fetched live during this page load, or it
// is a build-time snapshot still within its stale limit (scripts/lib/stale-limits.js).
// A reading restored from an earlier visit's browser cache is not live, but it still
// feeds the score and is named with its own date. A build-time snapshot past its stale
// limit is not in the score at all (computeSrpi, ./srpi-score.js, lists it in
// detail.excluded) and is named as excluded, with its as-of date. So the label never
// passes an old figure off as a current one.
//
// Pure: no clock or network of its own, so it is tested offline (scripts/test/).

const { FREEZE_LOG_STALE_DAYS, REGULATORY_STALE_DAYS, isFresh } = require('../../../scripts/lib/stale-limits.js');

const isoDay = ms => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 10) : null);

/*
 * detail:   computeSrpi() output (null while SRPI is withheld)
 * fetched:  { tempo, peg, reg } true once that source answered during this page load
 * at:       { tempo, peg, reg } ms timestamps of the data in use (may be from the cache)
 * regulatoryAsOf, blacklistAsOf: the snapshots' own as-of dates
 *
 * Each input: { key, label, used, live, excluded, asOf }. used = counted in the score;
 * excluded = a snapshot left out for being past its stale limit.
 */
function srpiInputFreshness({ detail, fetched = {}, at = {}, regulatoryAsOf = null, blacklistAsOf = null, nowMs = Date.now() }) {
  if (!detail) return { inputs: [], live: 0, used: 0, excluded: 0, total: 4, notes: [] };

  // What the score itself left out. A reading cached by an older version of the page
  // has no list; it is relabelled on the next refresh.
  const out = key => (Array.isArray(detail.excluded) ? detail.excluded : []).find(x => x && x.key === key);
  const excludedInput = (key, x) => ({ key, label: x.label, used: false, live: false, excluded: true, asOf: x.asOf || null });

  const fromFetch = (key, label) => ({
    key, label, used: true, live: !!fetched[key], excluded: false, asOf: fetched[key] ? null : isoDay(at[key]),
  });

  // Regulatory proximity reads the live rulemaking docket plus the curated milestone
  // dates. It is live when the docket answered this page load. Without that it runs on
  // an older docket from the browser cache, or on the curated milestones alone, which
  // are excluded once past their stale limit.
  const regUsed = detail.regScore != null;
  let reg;
  if (out('reg')) reg = excludedInput('reg', out('reg'));
  else if (fetched.reg) reg = { key: 'reg', label: 'rulemaking docket', used: regUsed, live: regUsed, excluded: false, asOf: null };
  else if (at.reg) reg = { key: 'reg', label: 'rulemaking docket', used: regUsed, live: false, excluded: false, asOf: isoDay(at.reg) };
  else {
    const fresh = isFresh(regulatoryAsOf, REGULATORY_STALE_DAYS, nowMs);
    reg = { key: 'reg', label: 'regulatory milestones', used: regUsed, live: regUsed && fresh, excluded: false, asOf: fresh ? null : regulatoryAsOf };
  }

  let blacklist;
  if (out('blacklist')) blacklist = excludedInput('blacklist', out('blacklist'));
  else {
    const blUsed = detail.blScore != null;
    const blFresh = isFresh(blacklistAsOf, FREEZE_LOG_STALE_DAYS, nowMs);
    blacklist = { key: 'blacklist', label: 'freeze log', used: blUsed, live: blUsed && blFresh, excluded: false, asOf: blUsed && !blFresh ? blacklistAsOf : null };
  }

  const inputs = [fromFetch('tempo', 'OFAC tempo'), fromFetch('peg', 'peg data'), reg, blacklist];
  const usedInputs = inputs.filter(i => i.used);
  const note = i => {
    if (i.excluded) return `${i.label} excluded, ${i.asOf ? `as of ${i.asOf}` : 'undated'}`;
    if (i.used && !i.live) return i.asOf ? `${i.label} as of ${i.asOf}` : `${i.label} not live`;
    return null;
  };
  return {
    inputs,
    live: usedInputs.filter(i => i.live).length,
    used: usedInputs.length,
    excluded: inputs.filter(i => i.excluded).length,
    total: 4,
    notes: inputs.map(note).filter(Boolean),
  };
}

/*
 * The line above the SRPI drivers: the formula version, how many inputs are live, then
 * each input that is not, by name and date. Before this page load's first refresh, a
 * reading on screen comes from an earlier visit's browser cache, and says so instead.
 *   e.g. "v1.2 — 3 of 4 inputs live · freeze log excluded, as of 2026-08-21"
 */
function srpiInputLabel({ ver, detail, loading, freshness }) {
  if (!detail) return `${ver} — 4 inputs`;
  if (loading) return `${ver} — cached reading · refreshing inputs`;
  const fr = freshness || { live: 0, notes: [] };
  return [`${ver} — ${fr.live} of 4 inputs live`, ...fr.notes].join(' · ');
}

module.exports = { srpiInputFreshness, srpiInputLabel };
