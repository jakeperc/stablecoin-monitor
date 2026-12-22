#!/usr/bin/env node
/*
 * reconcile-freezes.js — compare the stored freeze log (data/blacklist.json, built
 * from Blockscout + TronGrid scans) with freeze-ledger's events for the SAME window.
 *
 *   node scripts/reconcile-freezes.js                     newest freeze-ledger release
 *   node scripts/reconcile-freezes.js --tag v2026.11.30
 *   node scripts/reconcile-freezes.js --dir <folder>      release files from disk (offline)
 *   node scripts/reconcile-freezes.js --out report.md     write the Markdown report to a file
 *
 * This is a report, not a gate: it states the observed differences and explains each
 * class of them. Whether they are small enough to switch sources is the owner's call;
 * on 1 Dec 2026 the owner made freeze-ledger the default source.
 *
 * The window. data/blacklist.json does not record when its scan ran, only its as-of
 * date. Its window is the 365 days before that moment, so the run time is bounded:
 *   - no earlier than its newest event;
 *   - no later than its oldest event + 365 days (every event is inside the window);
 *   - no later than the end of its as_of day (as_of is stamped when the file is written).
 * freeze-ledger's events are derived with the exact derivation the page uses
 * (scripts/lib/blacklist-core.js) at both bounds; events whose inclusion depends on
 * where in that range the run fell are reported as window-edge cases.
 */

const fs   = require('node:fs');
const path = require('node:path');
const { DAY, LOOKBACK_DAYS, WINDOW_DAYS, addFirstSeen, summarize, monthBuckets } = require('./lib/blacklist-core.js');
const { parseCsv, assertEnums, toEvent, sha256, CHAINS, INCLUDE_ISSUER_INTERNAL } = require('./lib/freezes-core.js');

const ROOT = path.resolve(__dirname, '..');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
}

const iso = s => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
const day = s => new Date(s * 1000).toISOString().slice(0, 10);
const n0 = v => Number(v).toLocaleString('en-US');
const sign = v => (v > 0 ? `+${n0(v)}` : v < 0 ? `−${n0(-v)}` : '0');
const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : 'n/a');

async function loadRelease() {
  const dir = arg('--dir');
  if (dir) {
    const csv = fs.readFileSync(path.join(dir, 'freeze_events.csv'));
    return { tag: arg('--tag') || `local:${path.basename(path.resolve(dir))}`, csv };
  }
  const { newestTag } = require('./fetch-freezes.js');
  const tag = arg('--tag') || await newestTag();
  const url = `https://raw.githubusercontent.com/jakeperc/freeze-ledger/${tag}/data/freeze_events.csv`;
  const r = await fetch(url, { headers: { 'user-agent': 'stablecoin-monitor-data-refresh' }, signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`${r.status} from ${url}`);
  return { tag, csv: Buffer.from(await r.arrayBuffer()) };
}

// The ledger's freeze set under the page's derivation, at window end `now`.
function derive(freezes, now) {
  const seen = { ethereum: new Map(), tron: new Map() };
  for (const e of freezes) if (e.ts >= now - LOOKBACK_DAYS * DAY && e.ts <= now) addFirstSeen(seen[e.chain], e.address, e.ts);
  const out = {};
  for (const c of CHAINS) out[c] = summarize(seen[c], c, now);
  return out;
}

const keyOf = e => `${e.chain}:${e.address}`;

async function main() {
  const snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'blacklist.json'), 'utf8'));
  const { tag, csv } = await loadRelease();
  const rows = parseCsv(csv.toString('utf8'));
  assertEnums(rows);

  // ── the snapshot's window ─────────────────────────────────────────────────────
  const sEvents = snap.events;
  const minTs = Math.min(...sEvents.map(e => e.ts));
  const maxTs = Math.max(...sEvents.map(e => e.ts));
  const asOfEnd = Date.parse(`${snap.as_of}T00:00:00Z`) / 1000 + DAY - 1;
  const nowLo = maxTs;
  const nowHi = Math.min(minTs + WINDOW_DAYS * DAY, asOfEnd);
  if (nowHi < nowLo) throw new Error(`snapshot window bounds are inconsistent (${iso(nowLo)} > ${iso(nowHi)})`);
  const startLo = nowLo - WINDOW_DAYS * DAY, startHi = nowHi - WINDOW_DAYS * DAY;

  // ── the ledger's Tether USDT rows on Ethereum and Tron ──────────────────────────
  const usdt = rows.filter(r => r.issuer === 'tether' && r.token === 'USDT' && CHAINS.includes(r.chain));
  const internalRows = usdt.filter(r => r.issuer_internal === 'true');
  const used = usdt.filter(r => INCLUDE_ISSUER_INTERNAL || r.issuer_internal !== 'true');
  const byAction = a => used.filter(r => r.action === a).map(r => ({ ...toEvent(r), block: Number(r.block_number) }));
  const freezes = byAction('freeze'), unfreezes = byAction('unfreeze'), destroys = byAction('destroy');

  const L = { lo: derive(freezes, nowLo), hi: derive(freezes, nowHi) };

  // ── counts per chain ───────────────────────────────────────────────────────────
  const inCore = ts => ts >= startHi && ts <= nowLo;   // inside the window wherever the run fell
  const perChain = CHAINS.map(c => {
    const s = snap.chains[c].total_365d;
    const lo = L.lo[c].total_365d, hi = L.hi[c].total_365d;
    const rowsCore = freezes.filter(e => e.chain === c && inCore(e.ts)).length;
    return { c, s, lo, hi, rowsCore };
  });

  // ── counts per month (ledger at the earliest possible window end) ───────────────
  const { idx, buckets } = monthBuckets(nowLo);
  const ledgerMonths = buckets.map(b => ({ ...b }));
  for (const c of CHAINS) for (const e of L.lo[c].events) {
    const ym = e.date.slice(0, 7);
    if (ym in idx) { const b = ledgerMonths[idx[ym]]; b.n++; if (c === 'tron') b.tron++; else b.eth++; }
  }
  const snapMonths = new Map(snap.monthly.map(m => [m.ym, m]));

  // ── address-level comparison ──────────────────────────────────────────────────
  const S = new Map(sEvents.map(e => [keyOf(e), e]));
  const Llo = new Map(), Lhi = new Map();
  for (const c of CHAINS) { for (const e of L.lo[c].events) Llo.set(keyOf(e), e); for (const e of L.hi[c].events) Lhi.set(keyOf(e), e); }
  const allFreezeTs = new Map();   // key -> sorted freeze timestamps, any time
  for (const e of freezes) { const k = keyOf(e); if (!allFreezeTs.has(k)) allFreezeTs.set(k, []); allFreezeTs.get(k).push(e.ts); }
  for (const v of allFreezeTs.values()) v.sort((a, b) => a - b);
  const anyAction = new Set([...freezes, ...unfreezes, ...destroys].map(keyOf));
  const internalKeys = new Set(internalRows.map(r => keyOf(toEvent(r))));

  const cls = {
    exact: [], timeDiff: [],
    snapOnly: { notInLedger: [], ledgerOtherTime: [], internal: [] },
    ledgerOnly: { endEdge: [], startEdge: [], inCore: [] },
  };
  for (const [k, e] of S) {
    const l = Llo.get(k) || Lhi.get(k);
    if (l && l.ts === e.ts) cls.exact.push(e);
    else if (l) cls.timeDiff.push({ s: e, l });
    else if (internalKeys.has(k)) cls.snapOnly.internal.push(e);
    else if (allFreezeTs.has(k)) cls.snapOnly.ledgerOtherTime.push({ s: e, ledgerTs: allFreezeTs.get(k) });
    else cls.snapOnly.notInLedger.push({ s: e, otherActions: anyAction.has(k) });
  }
  for (const [k, e] of new Map([...Lhi, ...Llo])) {
    if (S.has(k)) continue;
    if (!Llo.has(k)) cls.ledgerOnly.endEdge.push(e);
    else if (e.ts < startHi) cls.ledgerOnly.startEdge.push(e);
    else cls.ledgerOnly.inCore.push(e);
  }

  // ── semantics: rows vs first-seen addresses, releases, destroys ─────────────────
  const coreFreezeRows = freezes.filter(e => inCore(e.ts));
  const coreKeys = new Set(coreFreezeRows.map(keyOf));
  const repeatRows = coreFreezeRows.length - coreKeys.size;
  const coreUnfreezes = unfreezes.filter(e => inCore(e.ts));
  const coreDestroys = destroys.filter(e => inCore(e.ts));
  const snapKeys = new Set(S.keys());
  const releasedByEnd = new Set(unfreezes.filter(e => e.ts <= nowLo && snapKeys.has(keyOf(e)) && e.ts >= S.get(keyOf(e)).ts).map(keyOf));
  const destroyedByEnd = new Set(destroys.filter(e => e.ts <= nowLo && snapKeys.has(keyOf(e)) && e.ts >= S.get(keyOf(e)).ts).map(keyOf));
  const priorLookback = [...S.values()].filter(e => (allFreezeTs.get(keyOf(e)) || []).some(t => t < e.ts && t < nowLo - WINDOW_DAYS * DAY)).length;
  // Frozen inside the window, but first frozen in the lookback's extra days before it:
  // the derivation drops these in both sources (the first freeze is outside the window).
  const lookbackDropped = [...coreKeys].filter(k => !S.has(k) && !Llo.has(k) && !Lhi.has(k));

  // Ledger-only addresses inside the window, by chain and month: where the scan missed.
  const missedBy = {};
  for (const e of cls.ledgerOnly.inCore) { const k = `${e.chain} ${e.date.slice(0, 7)}`; missedBy[k] = (missedBy[k] || 0) + 1; }
  const snapOnlyBy = {};
  for (const x of cls.snapOnly.notInLedger) { const k = `${x.s.chain} ${x.s.date.slice(0, 7)}`; snapOnlyBy[k] = (snapOnlyBy[k] || 0) + 1; }

  // ── report ────────────────────────────────────────────────────────────────────
  const L_ = [];
  const p = s => L_.push(s);
  const csvSha = sha256(csv);
  p('# Freeze-log reconciliation: stored snapshot vs freeze-ledger');
  p('');
  p(`*Generated by \`node scripts/reconcile-freezes.js\` on ${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}. Every figure below comes from that run. This states the differences; it does not declare a pass. The tolerance and the source swap are the owner's call.*`);
  p('');
  p('## Inputs');
  p(`- **Stored snapshot:** \`data/blacklist.json\`, as_of ${snap.as_of}, ${n0(sEvents.length)} events (Ethereum ${n0(snap.chains.ethereum.total_365d)}, Tron ${n0(snap.chains.tron.total_365d)}). Sources: ${snap.chains.ethereum.source}; ${snap.chains.tron.source}.`);
  p(`- **freeze-ledger:** release \`${tag}\`, \`data/freeze_events.csv\` sha256 \`${csvSha}\`, ${n0(rows.length)} rows. Tether USDT on Ethereum + Tron: ${n0(freezes.length)} freeze, ${n0(unfreezes.length)} unfreeze, ${n0(destroys.length)} destroy rows${internalRows.length ? ` (issuer-internal rows ${INCLUDE_ISSUER_INTERNAL ? 'included' : 'excluded'}: ${n0(internalRows.length)})` : ''}.`);
  p(`- **Derivation:** the page's own (\`scripts/lib/blacklist-core.js\`): an address's first freeze in the trailing ${LOOKBACK_DAYS} days, kept if inside the trailing ${WINDOW_DAYS}.`);
  p('');
  p('## The window');
  p(`The snapshot does not record when its scan ran. From its own contents the run time lies between **${iso(nowLo)}** (its newest event) and **${iso(nowHi)}** (${nowHi === asOfEnd ? 'the end of its as_of day' : 'its oldest event + 365 days'}), so the window starts between ${iso(startLo)} and ${iso(startHi)}. Its oldest event is ${iso(minTs)}. Events whose inclusion depends on where in that range the run fell are counted as window-edge cases below.`);
  p('');
  p('## Counts per chain');
  p('| Chain | Snapshot | freeze-ledger, same derivation (window end at earliest / latest bound) | Difference (earliest bound) | freeze-ledger freeze rows inside the window |');
  p('| --- | ---: | ---: | ---: | ---: |');
  for (const r of perChain) p(`| ${r.c} | ${n0(r.s)} | ${n0(r.lo)} / ${n0(r.hi)} | ${sign(r.lo - r.s)} (${pct(r.lo - r.s, r.s)}) | ${n0(r.rowsCore)} |`);
  const tS = perChain.reduce((a, r) => a + r.s, 0), tLo = perChain.reduce((a, r) => a + r.lo, 0), tHi = perChain.reduce((a, r) => a + r.hi, 0);
  p(`| **combined** | ${n0(tS)} | ${n0(tLo)} / ${n0(tHi)} | ${sign(tLo - tS)} (${pct(tLo - tS, tS)}) | ${n0(perChain.reduce((a, r) => a + r.rowsCore, 0))} |`);
  p('');
  p(`30-day figures (window end at the earliest bound): snapshot Ethereum ${snap.chains.ethereum.added_30d}, Tron ${snap.chains.tron.added_30d}; freeze-ledger Ethereum ${L.lo.ethereum.added_30d}, Tron ${L.lo.tron.added_30d}.`);
  p('');
  p('## Counts per month');
  p('freeze-ledger at the earliest window end. The first and last months are partial.');
  p('');
  p('| Month | Ethereum snapshot | Ethereum ledger | Δ | Tron snapshot | Tron ledger | Δ |');
  p('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const m of ledgerMonths) {
    const s = snapMonths.get(m.ym) || { eth: 0, tron: 0 };
    p(`| ${m.ym} | ${n0(s.eth)} | ${n0(m.eth)} | ${sign(m.eth - s.eth)} | ${n0(s.tron)} | ${n0(m.tron)} | ${sign(m.tron - s.tron)} |`);
  }
  p('');
  p('## Addresses');
  p(`- **In both, same first-freeze second:** ${n0(cls.exact.length)} of ${n0(sEvents.length)} snapshot events.`);
  p(`- **In both, different first-freeze time:** ${n0(cls.timeDiff.length)}.${cls.timeDiff.length ? ' Examples: ' + cls.timeDiff.slice(0, 5).map(x => `${x.s.chain} ${x.s.address} snapshot ${iso(x.s.ts)} vs ledger ${iso(x.l.ts)}`).join('; ') + '.' : ''}`);
  p(`- **Only in the snapshot:** ${n0(cls.snapOnly.notInLedger.length + cls.snapOnly.ledgerOtherTime.length + cls.snapOnly.internal.length)}.`);
  p(`  - no freeze row for the address in freeze-ledger at all: ${n0(cls.snapOnly.notInLedger.length)}${cls.snapOnly.notInLedger.length ? ` (of these, ${n0(cls.snapOnly.notInLedger.filter(x => x.otherActions).length)} have an unfreeze or destroy row there; by chain and month: ${Object.entries(snapOnlyBy).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''};`);
  p(`  - freeze rows exist, but none that makes the address a first freeze inside the window: ${n0(cls.snapOnly.ledgerOtherTime.length)}${cls.snapOnly.ledgerOtherTime.length ? ' (e.g. ' + cls.snapOnly.ledgerOtherTime.slice(0, 3).map(x => `${x.s.chain} ${x.s.address}: snapshot ${iso(x.s.ts)}, ledger ${x.ledgerTs.slice(0, 3).map(iso).join(', ')}`).join('; ') + ')' : ''};`);
  p(`  - issuer-internal (excluded by freeze-ledger's headline rule): ${n0(cls.snapOnly.internal.length)}.`);
  p(`- **Only in freeze-ledger:** ${n0(cls.ledgerOnly.inCore.length + cls.ledgerOnly.startEdge.length + cls.ledgerOnly.endEdge.length)}.`);
  p(`  - inside the window wherever the run fell: ${n0(cls.ledgerOnly.inCore.length)}${cls.ledgerOnly.inCore.length ? ` (by chain and month: ${Object.entries(missedBy).sort().map(([k, v]) => `${k} ${v}`).join(', ')})` : ''};`);
  p(`  - window-edge, start (first freeze between ${iso(startLo)} and ${iso(startHi)}): ${n0(cls.ledgerOnly.startEdge.length)};`);
  p(`  - window-edge, end (first freeze after the snapshot's newest event, before ${iso(nowHi)}): ${n0(cls.ledgerOnly.endEdge.length)}${cls.ledgerOnly.endEdge.length ? ` (${cls.ledgerOnly.endEdge.slice().sort((a, b) => a.ts - b.ts).slice(0, 10).map(e => `${e.chain} ${e.address} ${iso(e.ts)}`).join('; ')})` : ''}.`);
  if (cls.ledgerOnly.startEdge.length) p(`  Start-edge addresses: ${cls.ledgerOnly.startEdge.slice(0, 10).map(e => `${e.chain} ${e.address} ${iso(e.ts)}`).join('; ')}.`);
  if (cls.ledgerOnly.inCore.length) {
    p('');
    p(`  First ledger-only examples inside the window: ${cls.ledgerOnly.inCore.slice().sort((a, b) => a.ts - b.ts).slice(0, 8).map(e => `${e.chain} ${e.address} ${iso(e.ts)}`).join('; ')}.`);
  }
  p('');
  p('## What explains each class of difference');
  p(`- **Freeze vs AddedBlackList semantics.** freeze-ledger's \`freeze\` action on Tether USDT *is* the \`AddedBlackList\` event (its METHODOLOGY.md, section 1), so the two sources count the same on-chain event. They differ in what a count is: freeze-ledger stores one row per event, while the snapshot keeps one entry per address (its first freeze in the lookback). Inside the window freeze-ledger has ${n0(coreFreezeRows.length)} freeze rows on ${n0(coreKeys.size)} distinct addresses, so ${n0(repeatRows)} rows are repeat freezes of an address already frozen once in the window; the snapshot counts each such address once by design, and so does the derived candidate.`);
  p(`- **Unfreezes / removals.** Not tracked by either derived log (additions only). Inside the window freeze-ledger has ${n0(coreUnfreezes.length)} unfreeze rows (Ethereum ${n0(coreUnfreezes.filter(e => e.chain === 'ethereum').length)}, Tron ${n0(coreUnfreezes.filter(e => e.chain === 'tron').length)}). ${n0(releasedByEnd.size)} of the snapshot's addresses were released after their counted freeze and before its newest event; they still count as freezes in both logs, so a "currently frozen" figure would be lower than either total.`);
  p(`- **Destroys.** \`DestroyedBlackFunds\` zeroes an already-frozen balance; it is not a new freeze and neither log counts it. Inside the window freeze-ledger has ${n0(coreDestroys.length)} destroy rows (Ethereum ${n0(coreDestroys.filter(e => e.chain === 'ethereum').length)}, Tron ${n0(coreDestroys.filter(e => e.chain === 'tron').length)}); ${n0(destroyedByEnd.size)} snapshot addresses had their balance destroyed after the counted freeze.`);
  p(`- **Window and block-range edges.** The snapshot's run time is unrecorded (bounds above), so ${n0(cls.ledgerOnly.startEdge.length + cls.ledgerOnly.endEdge.length)} ledger-only addresses sit in a range where either answer is possible. The Ethereum scan was also block-based (${LOOKBACK_DAYS} days at an assumed 7,200 blocks per day) and freeze-ledger reads to head − 12 blocks, which moves the edge by minutes, not days. ${n0(priorLookback)} snapshot addresses also had an earlier freeze before the window. ${n0(lookbackDropped.length)} address${lookbackDropped.length === 1 ? ' was' : 'es were'} frozen inside the window but first frozen in the ${LOOKBACK_DAYS - WINDOW_DAYS} lookback days just before it, so the shared derivation leaves ${lookbackDropped.length === 1 ? 'it' : 'them'} out in both sources${lookbackDropped.length ? ` (${lookbackDropped.slice(0, 5).map(k => `${k} first frozen ${iso(allFreezeTs.get(k)[0])}`).join('; ')})` : ''}; that is a definition, not a disagreement.`);
  p(`- **Scan coverage.** Ledger-only addresses inside the window (${n0(cls.ledgerOnly.inCore.length)}) and snapshot-only addresses with no ledger row (${n0(cls.snapOnly.notInLedger.length)}) are not explained by definitions or edges: one source saw an event the other did not. freeze-ledger re-counts every Ethereum chunk that returns events on a second endpoint and samples rows against a different endpoint before each commit (its METHODOLOGY.md, sections 6-7); the snapshot's Blockscout scan turned any non-list response into zero events (fetch-blacklist.js) and its TronGrid walk did not request confirmed-only events. Which source is right for each address is not established by this report; the addresses are listed above for a spot check against a block explorer.`);
  p('');
  return L_.join('\n') + '\n';
}

main().then(md => {
  const out = arg('--out');
  if (out) { fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, md); console.log(`[reconcile] wrote ${out}`); }
  else process.stdout.write(md);
}).catch(e => { console.error('[reconcile] FAILED:', e.message); process.exit(1); });
