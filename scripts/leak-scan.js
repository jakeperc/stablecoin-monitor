#!/usr/bin/env node
/*
 * leak-scan.js — scan files about to be committed by the data refresh against a
 * denylist pattern held outside the repository.
 *
 *   LEAK_DENYLIST='<regex>' node scripts/leak-scan.js <file> [<file> ...]
 *
 * The pattern comes from the LEAK_DENYLIST environment variable (a repository secret
 * in the refresh workflow), never from a file in the repo, and is matched
 * case-insensitively. Nothing it matches is ever printed: only the file name and a
 * count, so the scan cannot itself leak what it looks for.
 *
 * With --required (the refresh, when it is about to commit) an unset LEAK_DENYLIST
 * fails: files are never committed unscanned. Without it the scan is skipped with a warning.
 *
 * Exit codes: 0 clean, or skipped · 1 a match, an unreadable file, an invalid pattern,
 * or --required with no pattern.
 */

const fs = require('node:fs');

function scan(files, pattern) {
  const re = new RegExp(pattern, 'gi');
  const hits = [];
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    const n = (text.match(re) || []).length;
    if (n) hits.push({ file: f, count: n });
  }
  return hits;
}

module.exports = { scan };

if (require.main === module) {
  const required = process.argv.includes('--required');
  const files = process.argv.slice(2).filter(a => a !== '--required');
  const pattern = process.env.LEAK_DENYLIST;
  if (!pattern || !pattern.trim()) {
    if (required) {
      console.error('::error::LEAK_DENYLIST is not set, so the changed files cannot be scanned; not committing.');
      process.exit(1);
    }
    console.log('::warning::LEAK_DENYLIST is not set; the leak scan was skipped.');
    process.exit(0);
  }
  let hits;
  try {
    hits = scan(files, pattern.trim());
  } catch (e) {
    // Never echo the pattern; a SyntaxError message would include it.
    console.error(e instanceof SyntaxError ? 'leak scan: LEAK_DENYLIST is not a valid regular expression.' : `leak scan: could not read a file (${e.code || 'error'}).`);
    process.exit(1);
  }
  if (hits.length) {
    for (const h of hits) console.error(`::error::leak scan: ${h.file} matches the denylist (${h.count} match${h.count === 1 ? '' : 'es'}); not committing.`);
    process.exit(1);
  }
  console.log(`leak scan: ${files.length} file(s) clean.`);
}
