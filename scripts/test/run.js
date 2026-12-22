#!/usr/bin/env node
/*
 * Offline unit tests: no network, no clock of their own beyond fixed fixture dates.
 * Runs every *.test.js in this folder with node:test (Node 18+). A failing test sets
 * a non-zero exit code. `npm test` runs this after the build and the llms gate.
 *
 *   node scripts/test/run.js
 */
const fs = require('node:fs');
const path = require('node:path');

for (const f of fs.readdirSync(__dirname).filter(f => f.endsWith('.test.js')).sort()) {
  require(path.join(__dirname, f));
}
