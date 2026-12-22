/*
 * Stale limits for the build-time snapshots, in days after each snapshot's own
 * as-of date. One file, so the page, llms.txt, the data gates and the freshness
 * check all read the same numbers. Bundled into the browser by esbuild (like
 * base58.js), so keep it plain CommonJS with no Node-only imports.
 *
 * SDN_STALE_DAYS is the limit scripts/verify-sdn.js and scripts/fetch-sdn.js
 * already enforce on the SDN extract ("as_of within 45 days"). scripts/verify-llms.js
 * fails if that literal and this constant ever differ.
 */

const SDN_STALE_DAYS = 45;

// The three limits below were set by the owner on 1 Dec 2026, from each snapshot's
// refresh cadence plus one missed run. Each is its own literal, not borrowed from
// another limit. What each one means in practice is stated beside it.

// The freeze log (data/blacklist.json) is refreshed daily by refresh.yml. Its as-of is
// the date of the freeze-ledger run it was read from, so it is a day or more old when it
// lands. A daily refresh keeps it inside the limit; after one missed run it can pass the
// limit for part of the following day, until the next refresh lands.
const FREEZE_LOG_STALE_DAYS = 3;

// The SRPI history (data/srpi-history.json) is rebuilt by refresh.yml once it is
// HISTORY_REBUILD_DAYS old, whatever the weekday: GitHub starts scheduled jobs hours
// late, so a "Mondays only" rule could miss a week. Its last point is the day before the
// run, and a failed rebuild is retried at the next scheduled run.
const HISTORY_REBUILD_DAYS = 6;
const HISTORY_STALE_DAYS = 10;

// The curated regulatory milestones (data/regulatory.json) are an editorial snapshot,
// revised monthly: a month plus about two weeks' grace.
const REGULATORY_STALE_DAYS = 45;

// The deployed build must be no older than this (freshness workflow).
const BUILD_STALE_DAYS = 3;

const DAY_MS = 86_400_000;

// Age in days of an ISO date (YYYY-MM-DD) or timestamp at nowMs; Infinity if unreadable.
function ageDays(asOf, nowMs = Date.now()) {
  if (!asOf) return Infinity;
  const s = String(asOf);
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : s);
  return Number.isFinite(t) ? (nowMs - t) / DAY_MS : Infinity;
}

// Within its limit: not older than `limit` days, and not dated more than a day ahead.
function isFresh(asOf, limit, nowMs = Date.now()) {
  const a = ageDays(asOf, nowMs);
  return a >= -1 && a <= limit;
}

module.exports = {
  SDN_STALE_DAYS, FREEZE_LOG_STALE_DAYS, REGULATORY_STALE_DAYS, HISTORY_STALE_DAYS, HISTORY_REBUILD_DAYS, BUILD_STALE_DAYS,
  ageDays, isFresh,
};
