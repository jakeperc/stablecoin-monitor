# Stablecoin Monitor: working rules

A static dashboard on GitHub Pages. `README.md` explains the data, the build and the deploy. These rules apply to any change, by a person or an assistant.

## Changes
- **Fixes go issue → branch → pull request → owner merges.** Open a GitHub issue first (what is wrong, how it shows up, the likely cause), fix it on a short branch, and open a pull request whose description says `Fixes #N`. The owner reviews and merges; the merge closes the issue. New features may skip the issue. Automated data refreshes never get one.
- Run `npm test` before pushing; run `npm run verify` too when data or a data source changed. Report a failure with its actual output; never claim a check passed that was not run.

## Data
- **Never fabricate data.** Every figure is fetched from its source, re-derived from a committed snapshot, or shown as missing. No placeholder, interpolated or "last known" value is ever presented as current.
- **Every snapshot shows its own as-of date**, in the file and on the page. A date moves only when new data from that date was actually fetched; never bump an as-of alone. A snapshot past its stale limit (`scripts/lib/stale-limits.js`) is labelled as such, not counted as live.
- Snapshot files in `data/` change only through `npm run data`, whose per-file gates keep the old file when a fetch or check fails.
- The freeze log (`data/blacklist.json`) comes from freeze-ledger's newest tagged release by default. The Blockscout + TronGrid event scan is a manual fallback (`FREEZE_SOURCE=scan`); making it the default again is the owner's call.

## Secrets and automation
- **Never commit secrets**: no API key, token, password or private key in any file, commit message, issue or log. The site needs none.
- **The data refresh commits only the allowlisted data files**: `data/sdn-crypto.json`, `data/blacklist.json` and `data/srpi-history.json`. Any other change goes through a pull request.
