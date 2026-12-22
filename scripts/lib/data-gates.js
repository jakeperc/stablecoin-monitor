/*
 * data-gates.js — the per-file gates a freshly fetched snapshot must pass before it
 * replaces the committed file in data/. Pure functions over parsed JSON (the live
 * history drift check is the one networked gate, in history-check.js), so each gate
 * is tested offline against fixtures (scripts/test/data-gates.test.js).
 *
 * Every gate returns { ok, reasons: [...] }. A gate that fails keeps the old file.
 * Each one also refuses a candidate dated before the file it would replace: a refresh
 * may only move a snapshot forward.
 */

const { SDN_STALE_DAYS, ageDays } = require('./stale-limits.js');

// A chain's 365-day freeze total may not fall by more than this against the
// previous file. The Blockscout scan answers "No logs found" even for a range it
// cannot serve, so a sharp drop is the signal of a silently empty scan.
const MAX_CHAIN_DROP = 0.30;

const FREEZE_KEYS = ['as_of', 'input_version', 'transition_on', 'scope', 'window_days', 'added_30d',
  'baseline_30d', 'total_365d', 'monthly', 'chains', 'events'];
const CHAIN_KEYS = ['contract', 'source', 'added_30d', 'baseline_30d', 'total_365d'];

const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

function notBackwards(candidate, previous, reasons) {
  if (previous && isDate(previous.as_of) && isDate(candidate.as_of) && candidate.as_of < previous.as_of) {
    reasons.push(`as_of ${candidate.as_of} is older than the current file's ${previous.as_of}`);
  }
}

/*
 * The freeze log (data/blacklist.json), from either source.
 * sourceError: a message if the fetcher reported one (the fetcher also exits non-zero).
 */
function gateFreezeLog(candidate, previous, { sourceError = null } = {}) {
  const reasons = [];
  if (sourceError) reasons.push(`the source reported an error: ${sourceError}`);
  if (!candidate || typeof candidate !== 'object') return { ok: false, reasons: [...reasons, 'no candidate file'] };

  const missing = FREEZE_KEYS.filter(k => !(k in candidate));
  if (missing.length) reasons.push(`missing key(s): ${missing.join(', ')}`);
  if (!isDate(candidate.as_of)) reasons.push(`as_of is not a date: ${candidate.as_of}`);
  const chains = candidate.chains || {};
  for (const c of ['ethereum', 'tron']) {
    const ch = chains[c];
    if (!ch) { reasons.push(`no ${c} block under chains`); continue; }
    const m = CHAIN_KEYS.filter(k => !(k in ch));
    if (m.length) reasons.push(`chains.${c} lacks ${m.join(', ')}`);
  }
  if (Object.keys(chains).sort().join(',') !== 'ethereum,tron') reasons.push(`chains are [${Object.keys(chains).join(', ')}], expected ethereum and tron`);
  if (reasons.length) return { ok: false, reasons };

  // Internal consistency: the headline figures follow from events[].
  const events = Array.isArray(candidate.events) ? candidate.events : [];
  const perChain = { ethereum: 0, tron: 0 };
  for (const e of events) if (e && e.chain in perChain) perChain[e.chain]++;
  for (const c of ['ethereum', 'tron']) {
    if (chains[c].total_365d !== perChain[c]) reasons.push(`chains.${c}.total_365d is ${chains[c].total_365d} but events[] holds ${perChain[c]}`);
    if (!(chains[c].total_365d > 0)) reasons.push(`chains.${c}.total_365d is ${chains[c].total_365d}: an empty year is a failed scan, not a quiet one`);
  }
  if (candidate.total_365d !== chains.ethereum.total_365d + chains.tron.total_365d) reasons.push('total_365d is not the sum of the chains');
  if (candidate.total_365d !== events.length) reasons.push(`total_365d is ${candidate.total_365d} but events[] holds ${events.length}`);
  const monthSum = (candidate.monthly || []).reduce((a, m) => a + (m.n || 0), 0);
  if (monthSum !== candidate.total_365d) reasons.push(`monthly buckets sum to ${monthSum}, not total_365d ${candidate.total_365d}`);

  // The floor: no chain may fall by more than MAX_CHAIN_DROP against the previous file.
  if (previous && previous.chains) {
    for (const c of ['ethereum', 'tron']) {
      const was = previous.chains[c] && previous.chains[c].total_365d;
      const now = chains[c].total_365d;
      if (Number.isFinite(was) && was > 0 && now < was * (1 - MAX_CHAIN_DROP)) {
        reasons.push(`${c} 365-day total fell from ${was} to ${now} (${(((was - now) / was) * 100).toFixed(1)}%, limit ${MAX_CHAIN_DROP * 100}%)`);
      }
    }
  }
  notBackwards(candidate, previous, reasons);
  return { ok: reasons.length === 0, reasons };
}

/*
 * The OFAC SDN extract (data/sdn-crypto.json). The fetcher already refuses to write an
 * implausible parse; this re-checks the written file, so a gate failure can never
 * depend on the fetcher having run its own checks.
 */
function gateSdn(candidate, previous, { nowMs = Date.now() } = {}) {
  const reasons = [];
  if (!candidate || typeof candidate !== 'object') return { ok: false, reasons: ['no candidate file'] };
  if (!(candidate.record_count > 15_000) || candidate.entries_parsed !== candidate.record_count) {
    reasons.push(`entries parsed ${candidate.entries_parsed} vs header Record_Count ${candidate.record_count}`);
  }
  const addrs = Array.isArray(candidate.addresses) ? candidate.addresses : [];
  if (addrs.length < 300) reasons.push(`only ${addrs.length} addresses extracted`);
  if (candidate.total_addresses !== addrs.length) reasons.push('total_addresses does not equal addresses.length');
  const curSum = Object.values(candidate.by_currency || {}).reduce((a, b) => a + b, 0);
  if (curSum !== candidate.total_addresses) reasons.push(`by_currency sums to ${curSum}, not ${candidate.total_addresses}`);
  const age = ageDays(candidate.as_of, nowMs);
  if (!(age >= -1 && age <= SDN_STALE_DAYS)) reasons.push(`as_of ${candidate.as_of} is outside ${SDN_STALE_DAYS} days`);
  notBackwards(candidate, previous, reasons);
  return { ok: reasons.length === 0, reasons };
}

/*
 * The reconstructed SRPI history (data/srpi-history.json): the formula check and the
 * live drift check (history-check.js) must both pass. formula / drift are their results.
 */
function gateHistory(candidate, previous, { formula, drift }) {
  const reasons = [];
  if (!candidate || typeof candidate !== 'object') return { ok: false, reasons: ['no candidate file'] };
  if (candidate.formula !== 'v0') reasons.push(`formula is ${candidate.formula}, expected v0`);
  if (!formula || !formula.ok) reasons.push(`formula check: ${formula ? formula.reason : 'not run'}`);
  if (!drift || !drift.ok) reasons.push(`live drift check: ${drift ? drift.reason : 'not run'}`);
  notBackwards(candidate, previous, reasons);
  return { ok: reasons.length === 0, reasons };
}

module.exports = { gateFreezeLog, gateSdn, gateHistory, MAX_CHAIN_DROP };
