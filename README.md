# Stablecoin Monitor

Static React dashboard. Live at [jakepercy.com/stablecoin-intel](https://jakepercy.com/stablecoin-intel/), which still serves an earlier build than this repository. The repository is `stablecoin-monitor` and the site slug is `stablecoin-intel`; browser-storage keys keep an older `regimeintel.` prefix. Node and esbuild produce the multi-file `dist/` artifact; there is no server process on the host.

The live browser calls and the dated research snapshots serve different purposes. A browser failure must leave a dated snapshot or an explicit unavailable state, never an invented current figure.

## What refreshes when a visitor opens the page

| Content | Browser source and cadence | Failure behavior |
| --- | --- | --- |
| USDT/USDC prices, market caps, peg stress | CoinGecko; page load, every 5 minutes, and tab return | Previously fetched browser cache or unavailable |
| OFAC Federal Register tempo and recent actions | Federal Register API; same 5-minute cycle | Browser cache or unavailable |
| Stablecoin rulemaking docket and comment countdowns | Federal Register API; same 5-minute cycle; countdowns recomputed in the browser | Browser cache or unavailable |
| GENIUS and CLARITY latest legislative actions | [Congress.gov API](https://api.congress.gov/); page load and at most hourly | Curated, dated `data/regulatory.json` milestones |
| Tron USDT addresses with an `AddedBlackList` event in the last 30 days | [TronGrid contract events](https://developers.tron.network/reference/get-events-by-contract-address); page load and at most every 30 minutes | Explicit unavailable state, or last successful value in that browser session. Public TronGrid can rate limit. This is a separate Tron-only observation and does **not** change SRPI. |
| Case-file balances and the address check's individual Tether freeze status | On demand, when a case file or the address check is opened | Per-row unavailable state |

The published **two-chain, 365-day blacklist index**, freeze operations, SDN extract, reserve attestations, case narratives, 90-day reconstructed SRPI history, calibration page, and Regime Brief remain build-time snapshots. Their dates and sources appear on the page. The 365-day Ethereum + Tron event scan is too large and subject to public API rate limits for a reliable per-visitor request. The live Tron-only row does not overwrite it or the SRPI formula input. `AddedBlackList` events do not account for later removals.

## Project map

- `src/js/app.js`: page frame, hash routing, refresh timers and the details panel.
- `src/js/lib/data.js`, `src/js/lib/live-sources.js`: every browser request, its cache and its validation.
- `src/js/model.js`: turns the data into the figures and sentences each view shows (unit-tested). `src/js/lib/format.js` holds the number and date wording, `src/js/lib/constants.js` the view list, coins and score bands.
- `src/js/charts.js`, `src/js/views/`: the charts (including the 3D freeze calendar) and the views. Views are `#overview`, `#enforce`, `#sanctions`, `#reserves`, `#regulatory`, `#screen` and `#method`; `#spotlight` opens the case files in Sanctions. A section is `#view/section`, a case `#case/<id>`, an address check `#screen/<address>`. Published ids are never renamed.
- `src/js/lib/srpi-score.js` and `src/js/lib/input-freshness.js`: the live SRPI formula (v1.2), which inputs count toward it, and the label that names any input that is not live. A build-time snapshot past its stale limit is excluded from the score and named with its as-of date.
- `src/*.template.html`, `src/css/styles.css`: page templates and the shared styles.
- `data/`: curated research and fetched snapshots; `data/meta.json` holds the canonical property name and version.
- `scripts/fetch-*.js`, `scripts/reconstruct-srpi.js`: snapshot refreshers.
- `scripts/verify-*.js`: source and derivation checks.
- `scripts/lint-neutral.js`, `scripts/lint-neutral.allow.json`: the issuer-neutrality check `npm test` runs after the build. A sentence that names an issuer or its token and uses comparison or loaded wording ("only 5%", "despite", "outnumber", "unexplained" and the rest of the list in the script) fails unless the allow-list matches it with a reason.
- `scripts/build.js`: bundles the app, injects the dated data, builds the address check's lazy JSON, and renders the static pages into `dist/`.
- `src/llms.template.txt`, `scripts/lib/llms-render.js`, `scripts/verify-llms.js`: the prose, generator and gate for `dist/llms.txt` and the page's `<noscript>` block (see "llms.txt for AI readers").
- `dist/`: build output. It is not committed; the Pages workflow builds and deploys it.

## Local setup and preview

Use Node.js 18 or newer. From this directory:

```powershell
npm ci
npm run build
.\start.bat
```

`start.bat` serves `dist/` at `http://localhost:3030`. The browser APIs attempt their normal live requests.

## Refresh snapshots

Run the fetchers when their dated source data needs revision:

```powershell
npm run data            # all three; or data:sdn, data:blacklist, data:history
npm run data:dry-run    # the same gates against a temporary copy of data/
npm run verify
npm run build
```

`npm run data` (`scripts/refresh-data.js`) is **fail-closed per file**. Each fetcher writes to the gitignored `.staging/` folder, never to `data/`, and its own gate decides whether the file in `data/` is replaced:

| File | Replaced only if |
| --- | --- |
| `data/sdn-crypto.json` | the SDN plausibility gates pass: parsed entries equal the header's record count, at least 300 addresses, `as_of` within 45 days |
| `data/blacklist.json` | the source reported no error, and neither the Ethereum nor the Tron 365-day total falls more than 30% against the current file; the headline figures must follow from `events[]` |
| `data/srpi-history.json` | every point re-derives exactly from its recorded inputs, and the live drift check against CoinGecko and the Federal Register passes |

No gate accepts a file dated before the one it would replace. A failed fetch or gate keeps the current dated file, prints why, and makes the command exit non-zero after the other files have had their turn; files that passed are still replaced. A summary goes to `.staging/refresh-summary.json`. The pipeline keeps a **20-second pause** between the keyless two-chain blacklist scan (when that scan is the freeze-log source) and the CoinGecko-backed SRPI reconstruction, and another before the drift check; keep them. Review `as_of`, counts, and source URLs in the updated JSON before publishing. `npm run verify:live-sources` is an offline integrity test for the browser parsers; `npm run verify` also exercises external sources and may be blocked by their public rate limits. `npm run test:unit` runs the offline tests for the gates.

**Freeze-log source.** By default the freeze log comes from the newest tagged release of [freeze-ledger](https://github.com/jakeperc/freeze-ledger), which indexes every Tether freeze nightly: `scripts/fetch-freezes.js` refuses a release whose own verification or coverage checks failed, then derives `data/blacklist.json` from its `freeze_events.csv` (`npm run data:freezes` writes the file to `.staging/` only). The Blockscout (Ethereum) and TronGrid (Tron) event scans in `scripts/fetch-blacklist.js` stay available as a manual fallback: `npm run data -- --freeze-source scan` (or the environment variable `FREEZE_SOURCE=scan`) uses them, behind the same gate. `npm run reconcile:freezes` compares the two sources for the stored snapshot's window. The page names the source each snapshot came from, read from the file itself.

Reserve attestations (`data/reserves.json`), legislative explanation (`data/regulatory.json`), cases, announced freezes (`data/freeze-ops.json`), calibration, and brief copy are editorial updates. Verify them against primary documents, then rebuild.

## Build and deploy

**Not switched on yet:** the site is due to move to **GitHub Pages** at `stablecoin-intel.jakepercy.com`. Until then that address does not open, the `pages` and `freshness` workflows are off, and a merge or data refresh here does not change the live site. Steps 2, 4 and 5 describe the setup after the move.

1. **Before a change lands:** run `npm run verify` and `npm test`. `npm test` is `npm run build`, then `npm run verify:llms`, which checks `dist/llms.txt` and the page surfaces that point to it, then the offline unit tests. Resolve any verification failure, or document a source outage and keep the dated fallback. Preview `dist/` locally with `start.bat`, and inspect `dist/index.html`, `dist/llms.txt`, `dist/js/app.js`, `dist/css/styles.css`, `dist/data/screening.json`, and the `srpi/`, `calibration/`, and `brief/` pages.
2. **Deploy** (`.github/workflows/pages.yml`): a push to `main` that touches code or data runs the Pages workflow, which installs with `npm ci`, runs `npm test`, builds, and publishes `dist/` (including its `data/`, `robots.txt`, `sitemap.xml`, and `llms.txt`). Pull requests run the same install, test and build without deploying (`ci.yml`).
3. **Daily data refresh** (`refresh.yml`, 10:17 and 22:17 UTC; the SRPI history once it is 6 days old): runs `scripts/refresh-data.js` behind its **fail-closed, per-file gates**, then the full verification suite and the tests on the refreshed files (a failed check stops the commit; an outside service that does not answer is a warning), scans the changed files against a denylist held as a repository secret (`LEAK_DENYLIST`; with none set, nothing is committed), and commits only `data/sdn-crypto.json`, `data/blacklist.json` and `data/srpi-history.json` (5 MB cap, message `Data refresh YYYY-MM-DD`). A failed gate keeps the previous dated file, says why, and turns the run red after the files that passed are committed. Every completed refresh, green or red, triggers the Pages deploy, so the files that passed go live. Scheduled runs happen only while the repository variable `REFRESH_ENABLED` is `true`; the variable `FREEZE_SOURCE` picks the freeze-log source (`freeze-ledger` by default; `scan` for the fallback). A manual run defaults to a dry run: every step except the commit and push.
4. **Freshness** (`freshness.yml`, daily): reads the live site and fails if a dated snapshot is past its stale limit or the deployed build is more than 3 days old. The limits (`scripts/lib/stale-limits.js`, set by the owner on 1 Dec 2026 from each refresh cadence plus one missed run) are, in days after each snapshot's own as-of date: freeze log 3 (refreshed daily), SRPI history 10 (rebuilt every 6 days), regulatory milestones 45 (monthly editorial), SDN snapshot 45. Known-stale items can be acknowledged in `freshness-ack.json`, each with an expiry date; an expired acknowledgement fails the check.
5. **After a deploy:** open the live site and key subpages, check asset responses and the dates beside each source, and confirm `data/screening.json` loads in the address check.

Browser data updates without a rebuild. Snapshot files change only through a fetch, its gate, verification, build and deploy.

## llms.txt for AI readers

`dist/index.html` is an empty `#root` plus a script, so a reader that runs no JavaScript sees nothing. Every build therefore writes `dist/llms.txt` (what the property is, how to read SRPI, what not to conclude, where the data is and how old it is, how to link to a view) and puts a `<link rel="alternate" type="text/markdown" href="llms.txt">` and a short `<noscript>` summary into `index.html`. Nothing changes for a visitor who runs scripts.

- **Where the prose lives.** `src/llms.template.txt`, filled by `scripts/lib/llms-render.js`. Everything that moves is read, never typed: the tab list, SRPI weights and bands, refresh intervals, the stablecoin list, and the **Current state** block (latest SRPI history point, SDN, freeze log, case files, regulatory and calibration figures). Each is stamped with its own as-of date, never the build date. The latest SRPI history point is a v0 reconstruction (`recon: true`) and the file says so beside the value; the live four-input reading exists only in a visitor's browser.
- **Quote check.** Every double-quoted sentence in the template is text the page itself shows and must still be found in the page source. Reword a quoted label, definition or caveat and the build fails and names the sentence; update `src/llms.template.txt` to match (and `SUMMARY` / `CAVEAT` in `llms-render.js` if the sheet row changes). A retuned SRPI weight or band, or a changed refresh interval, follows from the page source (`src/js/lib/srpi-score.js`, `src/js/lib/constants.js`, `src/js/app.js`) automatically, but the build fails until the SRPI page (`src/srpi.template.html`) and `scripts/lib/brief-core.js` say the same; a new, renamed or reordered tab fails it until the Views list in the template matches. Odd data does not fail the build; it drops that line from Current state and warns.
- **Contract.** ASCII only (some hosts send `.txt` with no charset) and under 10 KB; the build fails over that. The opening blockquote must equal this dashboard's entry in the hub site's llms index (`summary` + `caveat`); the hub runs its own check that compares them. The Current state heading states each item's stale limit from `scripts/lib/stale-limits.js` (freeze log 3 days, SRPI history 10, anything else 45); the 45-day default is the limit `scripts/verify-sdn.js` already enforces on the SDN snapshot, and `npm run verify:llms` fails if the stated limits and those files disagree.
- **Gate.** `node scripts/lib/llms-render.js` prints the file from `data/` without building. `npm run verify:llms` (run by `npm test`) byte-compares `dist/llms.txt` with a fresh render, checks the head link, the `<noscript>` block and the keys of `dist/data/screening.json`, and fails on a stale `dist/`.
- **Hub index.** The hub site's `llms.txt` links this file once the hub's index marks this dashboard as having one.

## License

Code: MIT. Data in `data/` and the written text (the site's prose, the Regime Brief, `llms.txt` and these docs): CC BY 4.0. See `LICENSE`.
