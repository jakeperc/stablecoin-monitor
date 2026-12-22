/*
 * freezeops-core.js — freeze-action (burst) detection over the Tether freeze log.
 *
 * Shared by scripts/build.js (writer: derives the bursts shipped to the page) and
 * scripts/verify-freezeops.js (prover: re-derives them from data/blacklist.json and
 * byte-compares). Same rule as srpi-core.js and screening-core.js: the writer and
 * the prover share one implementation or they drift.
 *
 * WHAT THIS MEASURES, AND WHY IT IS INTERESTING
 *
 * Of the ~4.3k AddedBlackList events in the trailing 365 days, ~5% land on an
 * address OFAC has designated. The other ~95% are freezes on bases other than an
 * OFAC listing; that basis is not in this data and is not announced address by
 * address, so the public trace here is the SHAPE of the log: freezes arrive in bursts.
 *
 * A burst is an observation, not an attribution. This module finds and sizes them.
 * Naming the action behind one comes from two very different places, and the code
 * keeps them apart on purpose:
 *
 *   OBSERVED — the burst contains addresses OFAC has designated, so the SDN join
 *     names the entity directly (2026-07-01 carries ISIS-K's 131 identifiers;
 *     2025-11-04 carries Cheil Credit Bank's 27). No curation, no judgement: this
 *     falls out of the same join the address check runs, and it doubles as the
 *     detector's ground truth — a method that finds known OFAC actions where they
 *     are known to be is a method worth pointing at the days where nothing is known.
 *
 *   ASSESSED — the burst has no SDN linkage and is matched by hand to a public
 *     announcement in data/freeze-ops.json, with confidence, basis and an
 *     alternative hypothesis. This is the only curated input here.
 *
 * Bursts that are neither ship as unattributed. That is the honest majority case,
 * it is the most interesting one, and it is not hidden.
 *
 * DETECTION IS PARAMETERISED, AND THE PARAMETERS ARE PUBLISHED
 *
 * "Unusual" has to be defined before it can be asserted. A day is elevated when it
 * clears BOTH an absolute floor and a multiple of the trailing median daily rate;
 * elevated days within `gapDays` of each other merge into one window; windows below
 * `minBurst` total events are dropped. Every threshold is emitted in the artifact's
 * `params` block and rendered in the methodology page, and `sensitivity` re-runs the
 * detection across a grid so a reader can see how much the burst count depends on
 * the choice. A finding that only survives one parameter setting is not a finding.
 *
 * Pure functions over already-fetched artifacts — no network, and NO CLOCK of its
 * own (the window comes from the artifact's own as_of), so the same inputs always
 * produce the same bursts.
 */

const { normalizeEvent, normalizeSdnAddress, nsKey, buildScreeningIndex } = require('./screening-core.js');

const DAY = 86_400_000;

const iso = ms => new Date(ms).toISOString().slice(0, 10);
const dayMs = d => new Date(d + 'T00:00:00Z').getTime();

/*
 * Detection thresholds.
 *
 * minDay / minMultiple gate a single day; a day must clear both. The absolute floor
 * stops a quiet stretch from making an ordinary day look explosive (3 × a baseline
 * of 2 is 6 freezes, which is noise); the multiple stops a busy stretch from making
 * every day a "burst".
 *
 * gapDays = 1 merges consecutive and one-day-apart elevated days. Real enforcement
 * actions can land over a few days, and the log's timestamps
 * are first-seen-per-address, so a single action smears across a short window.
 *
 * minBurst is the floor on a merged window's total. Below it, the window is real but
 * too small to say anything about.
 */
const DEFAULTS = Object.freeze({
  minDay: 20,
  minMultiple: 3,
  gapDays: 1,
  minBurst: 40,
  baselineDays: 90,
  // A burst is only called an OFAC action when the designated addresses account for
  // a real share of it. One SDN-listed address inside a 183-freeze window is a
  // coincidence, not an attribution, and labelling it OBSERVED would be the kind of
  // overclaim this property exists to avoid. Incidental matches are still reported
  // per burst (sdn_matched / sdn_entities) — they just don't name the action.
  attribMinAddresses: 5,
  attribMinShare: 0.10,
});

// Parameter grid for the published sensitivity table. Deliberately spans looser and
// tighter than DEFAULTS in both directions.
const SENSITIVITY_GRID = Object.freeze([
  { minDay: 10, minMultiple: 2, gapDays: 2, minBurst: 20, baselineDays: 90 },
  { minDay: 15, minMultiple: 2.5, gapDays: 1, minBurst: 30, baselineDays: 90 },
  DEFAULTS,
  { minDay: 30, minMultiple: 4, gapDays: 1, minBurst: 60, baselineDays: 90 },
  { minDay: 40, minMultiple: 5, gapDays: 0, minBurst: 100, baselineDays: 90 },
]);

const median = xs => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/*
 * The set of SDN-listed addresses, as freeze-log comparison keys.
 *
 * Built from the same normalizers the screening join uses, so "SDN-matched" means
 * exactly here what it means on the address check. Tron is compared in base58 (the
 * form normalizeEvent returns), not raw hex.
 */
function sdnKeySet(sdn) {
  const set = new Set();
  for (const row of sdn.addresses) {
    const { ns, key } = normalizeSdnAddress(row);
    set.add(nsKey(ns, key));
  }
  return set;
}

/*
 * Freeze events -> one row per calendar day in the log's window.
 *
 * Every day in the span is present, including zero days: the baseline is a median
 * over the real calendar, not over the subset of days that happened to be busy.
 * Omitting the quiet days would inflate the baseline and suppress real bursts.
 */
function dailySeries(events, sdnKeys, hitsByDate) {
  const byDate = new Map();
  for (const ev of events) {
    const { ns, key } = normalizeEvent(ev);
    let row = byDate.get(ev.date);
    if (!row) byDate.set(ev.date, (row = { date: ev.date, n: 0, evm: 0, tron: 0, sdn: 0 }));
    row.n++;
    if (ns === 'tron') row.tron++; else row.evm++;
    const k = nsKey(ns, key);
    if (sdnKeys.has(k)) {
      row.sdn++;
      // Record WHICH addresses matched, so a burst can name the designated entity
      // behind it without any curation. Kept out of `series` itself — the timeline
      // renders counts, and shipping 226 keys per-day would bloat the payload.
      if (hitsByDate) {
        if (!hitsByDate.has(ev.date)) hitsByDate.set(ev.date, []);
        hitsByDate.get(ev.date).push(k);
      }
    }
  }
  if (!byDate.size) return [];

  const dates = [...byDate.keys()].sort();
  const startMs = dayMs(dates[0]);
  const endMs = dayMs(dates[dates.length - 1]);
  const out = [];
  for (let t = startMs; t <= endMs; t += DAY) {
    const d = iso(t);
    out.push(byDate.get(d) || { date: d, n: 0, evm: 0, tron: 0, sdn: 0 });
  }
  return out;
}

/*
 * Trailing median daily rate for each day, over the preceding `baselineDays`.
 *
 * Trailing, not centred: a centred window would let the burst itself raise the
 * baseline it is being judged against. Days before enough history exists fall back
 * to the median of whatever precedes them, and the first day has no baseline at all
 * (null) — it can never be called a burst, which is correct, not a bug.
 */
function trailingBaselines(series, baselineDays) {
  return series.map((_, i) => {
    if (i === 0) return null;
    const from = Math.max(0, i - baselineDays);
    return median(series.slice(from, i).map(r => r.n));
  });
}

/*
 * Detect burst windows. Returns them oldest-first.
 *
 * `truncated_start` / `truncated_end` mark windows touching the edge of the log:
 * the 365-day window clips whatever came before it, so an edge burst's real size is
 * a lower bound. Callers must render that caveat rather than quoting the number flat.
 */
function detectBursts(series, baselines, params) {
  const p = { ...DEFAULTS, ...params };
  const elevated = series.map((row, i) => {
    const base = baselines[i];
    if (base == null) return false;
    return row.n >= p.minDay && row.n >= p.minMultiple * Math.max(base, 1);
  });

  const windows = [];
  let cur = null;
  for (let i = 0; i < series.length; i++) {
    if (elevated[i]) {
      if (cur && i - cur.lastIdx - 1 <= p.gapDays) cur.lastIdx = i;
      else { if (cur) windows.push(cur); cur = { firstIdx: i, lastIdx: i }; }
    }
  }
  if (cur) windows.push(cur);

  const lastIdx = series.length - 1;
  return windows
    .map(w => {
      const rows = series.slice(w.firstIdx, w.lastIdx + 1);
      const n = rows.reduce((s, r) => s + r.n, 0);
      const peak = rows.reduce((a, b) => (b.n > a.n ? b : a), rows[0]);
      const base = baselines[w.firstIdx];
      return {
        start: rows[0].date,
        end: rows[rows.length - 1].date,
        days: rows.length,
        n,
        evm: rows.reduce((s, r) => s + r.evm, 0),
        tron: rows.reduce((s, r) => s + r.tron, 0),
        sdn_matched: rows.reduce((s, r) => s + r.sdn, 0),
        sdn_unmatched: n - rows.reduce((s, r) => s + r.sdn, 0),
        peak_day: peak.date,
        peak_n: peak.n,
        baseline_daily: base == null ? null : Number(base.toFixed(2)),
        multiple: base == null ? null : Number((peak.n / Math.max(base, 1)).toFixed(1)),
        truncated_start: w.firstIdx === 0,
        truncated_end: w.lastIdx === lastIdx,
      };
    })
    .filter(b => b.n >= p.minBurst);
}

/*
 * Which program families the issuer-freeze lever can reach.
 *
 * This is the finding that decides what the rest of the property is about. An issuer
 * freeze acts only on the issuer's own token, and the freeze log here covers USDT on
 * Ethereum and Tron. An OFAC-designated address on Bitcoin or Monero is beyond the
 * instrument entirely, no matter how egregious the conduct. So the question "who does
 * the freeze lever reach?" is answered by the chain distribution of designations, not by
 * anyone's enforcement priorities.
 *
 * Ransomware is the case that breaks: its designations are mostly Bitcoin, so a token
 * freeze does not touch them, and the work falls
 * back on tracing and seizure. Everything downstream of that sentence is why this
 * property covers ransomware the way it does.
 *
 * Program families are assigned by priority, not by first-listed code: an entry tagged
 * IRAN|IFSR|IRGC|SDGT is an Iran action that also carries terror authority, and counting
 * it under 'terror' would misattribute it. Priority order is published with the result.
 */
const FAMILY_ORDER = Object.freeze(['cyber', 'dprk', 'iran', 'terror', 'narcotics', 'other']);

function programFamily(programs) {
  const p = programs || [];
  if (p.some(x => /^CYBER/.test(x))) return 'cyber';
  if (p.some(x => /^DPRK/.test(x))) return 'dprk';
  if (p.some(x => /^(IRAN|IFSR|IRGC)/.test(x))) return 'iran';
  if (p.some(x => /^(FTO|SDGT|SDT)$/.test(x))) return 'terror';
  if (p.some(x => /^(ILLICIT-DRUGS|SDNTK)/.test(x))) return 'narcotics';
  return 'other';
}

function reach(sdn, blacklist) {
  const sdnKeys = new Set();
  const frozen = new Set();
  for (const ev of blacklist.events) {
    const { ns, key } = normalizeEvent(ev);
    frozen.add(nsKey(ns, key));
  }

  const fam = {};
  const seen = new Set();
  for (const row of sdn.addresses) {
    const { ns, key } = normalizeSdnAddress(row);
    const k = nsKey(ns, key);
    if (seen.has(k)) continue;          // one row per distinct address
    seen.add(k);
    sdnKeys.add(k);
    const f = programFamily(row.programs);
    const r = (fam[f] ||= { family: f, addresses: 0, byChain: {}, freezable: 0, in_freeze_log: 0 });
    r.addresses++;
    r.byChain[ns] = (r.byChain[ns] || 0) + 1;
    if (ns === 'evm' || ns === 'tron') {
      r.freezable++;
      if (frozen.has(k)) r.in_freeze_log++;
    }
  }

  const families = FAMILY_ORDER.filter(f => fam[f]).map(f => {
    const r = fam[f];
    return { ...r, freezable_pct: r.addresses ? Number(((r.freezable / r.addresses) * 100).toFixed(1)) : null };
  });

  return {
    families,
    family_priority: FAMILY_ORDER,
    note:
      'Program family is assigned by priority order, not first-listed code, so an entry ' +
      'carrying both country and terror authority counts once under the country action. ' +
      '"Freezable" means the address is on Ethereum or Tron, the two chains this freeze log ' +
      'covers. "In freeze log" counts those actually appearing in the trailing ' +
      'AddedBlackList window; a designated address frozen before the window opened does not ' +
      'appear, so that column is a lower bound and not a compliance measure.',
  };
}

/*
 * The full derived block shipped to the page.
 *
 * `attributions` is the ONLY curated input, and it is joined here rather than merged
 * into the burst rows by hand: a curated window that matches no derived burst is a
 * hard error (verify-freezeops.js fails on it), so an attribution can never invent
 * the event it claims to explain.
 */
function summarize(blacklist, sdn, freezeOps, params) {
  const p = { ...DEFAULTS, ...params };
  const sdnKeys = sdnKeySet(sdn);
  const index = buildScreeningIndex(sdn);
  const hitsByDate = new Map();
  const series = dailySeries(blacklist.events, sdnKeys, hitsByDate);
  const baselines = trailingBaselines(series, p.baselineDays);
  const bursts = detectBursts(series, baselines, p);

  const total = series.reduce((s, r) => s + r.n, 0);
  const totalSdn = series.reduce((s, r) => s + r.sdn, 0);
  const inBursts = bursts.reduce((s, b) => s + b.n, 0);

  /*
   * Does a burst survive the parameter choice?
   *
   * A window that only exists at one setting of minDay/minMultiple is an artifact of
   * the threshold, not a fact about the log. Re-run detection across the published
   * grid and flag which bursts appear at EVERY setting. The page leads with those.
   */
  const gridRuns = SENSITIVITY_GRID.map(g => detectBursts(series, trailingBaselines(series, g.baselineDays), g));
  const overlaps = (a, b) => a.start <= b.end && a.end >= b.start;

  const attributions = (freezeOps && freezeOps.attributions) || [];
  const joined = bursts.map(b => {
    // OBSERVED attribution: which designated entities own the matched addresses.
    const entities = new Map();
    for (let t = dayMs(b.start); t <= dayMs(b.end); t += DAY) {
      for (const k of hitsByDate.get(iso(t)) || []) {
        for (const m of (index.get(k) || { matches: [] }).matches) {
          if (!entities.has(m.uid)) entities.set(m.uid, { uid: m.uid, name: m.name, programs: m.programs || [], addresses: 0 });
          entities.get(m.uid).addresses++;
        }
      }
    }
    const sdnEntities = [...entities.values()].sort((x, y) => y.addresses - x.addresses);

    // ASSESSED attribution: a curated match to a public announcement.
    const hit = attributions.find(a => a.window_start <= b.end && a.window_end >= b.start);

    const share = b.n ? b.sdn_matched / b.n : 0;
    const ofacDriven = b.sdn_matched >= p.attribMinAddresses && share >= p.attribMinShare;

    return {
      ...b,
      sdn_entities: sdnEntities,
      sdn_share: Number((share * 100).toFixed(1)),
      attribution: hit
        ? { operation: hit.operation, org: hit.org, announcement_url: hit.announcement_url, confidence: hit.confidence, addresses: hit.addresses, basis: hit.basis, alternative: hit.alternative, prov: 'assessed' }
        : null,
      // observed → the SDN join names it and the match clears the share threshold;
      // assessed → curated match to a public announcement; else honestly open.
      attribution_kind: ofacDriven ? 'observed' : hit ? 'assessed' : 'unattributed',
      stable: gridRuns.every(run => run.some(x => overlaps(x, b))),
    };
  });

  // Curated windows matching no derived burst — surfaced, never silently dropped. A window
  // that ended before the log's first day has aged out of the trailing year, which is not an error.
  const firstDay = series.length ? series[0].date : null;
  const orphaned = attributions
    .filter(a => !firstDay || a.window_end >= firstDay)
    .filter(a => !bursts.some(b => a.window_start <= b.end && a.window_end >= b.start))
    .map(a => ({ operation: a.operation, window_start: a.window_start, window_end: a.window_end }));

  return {
    params: p,
    window: {
      as_of: blacklist.as_of,
      window_days: blacklist.window_days,
      first_day: series.length ? series[0].date : null,
      last_day: series.length ? series[series.length - 1].date : null,
      calendar_days: series.length,
    },
    totals: {
      events: total,
      sdn_matched: totalSdn,
      sdn_unmatched: total - totalSdn,
      sdn_matched_pct: total ? Number(((totalSdn / total) * 100).toFixed(1)) : null,
      median_daily: median(series.map(r => r.n)),
      events_in_bursts: inBursts,
      events_in_bursts_pct: total ? Number(((inBursts / total) * 100).toFixed(1)) : null,
    },
    reach: reach(sdn, blacklist),
    bursts: joined,
    observed_attributed: joined.filter(b => b.attribution_kind === 'observed').length,
    assessed_attributed: joined.filter(b => b.attribution_kind === 'assessed').length,
    unattributed: joined.filter(b => b.attribution_kind === 'unattributed').length,
    stable_bursts: joined.filter(b => b.stable).length,
    orphaned_attributions: orphaned,
    // Daily series ships too: it is what the burst timeline renders, and it is the
    // re-derivation trail for every figure above.
    series,
    sensitivity: SENSITIVITY_GRID.map(g => {
      const bs = detectBursts(series, trailingBaselines(series, g.baselineDays), g);
      return { params: g, bursts: bs.length, events_in_bursts: bs.reduce((s, b) => s + b.n, 0) };
    }),
    method_note:
      'Bursts are DERIVED from data/blacklist.json by scripts/lib/freezeops-core.js; ' +
      'thresholds are published in params and re-run across a grid in sensitivity. ' +
      'A burst is an observation about the shape of the freeze log, not an attribution. ' +
      'Where a burst contains OFAC-designated addresses the entity is named by the SDN ' +
      'join itself (OBSERVED, no curation) — which is also how the detector is validated: ' +
      'it recovers known OFAC actions on the days they are known to have happened. ' +
      'Where it does not, any named operation is a curated ASSESSED claim from ' +
      'data/freeze-ops.json carrying its own source, confidence and alternative. Bursts ' +
      'that are neither ship unattributed. `stable` marks bursts that survive every ' +
      'parameter setting in the sensitivity grid. The log covers Ethereum + Tron ' +
      'AddedBlackList events for the trailing window only, so windows at either edge ' +
      'are lower bounds.',
  };
}

module.exports = {
  DAY, DEFAULTS, SENSITIVITY_GRID, FAMILY_ORDER,
  median, sdnKeySet, dailySeries, trailingBaselines, detectBursts, programFamily, reach, summarize,
};
