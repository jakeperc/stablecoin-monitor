const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../lint-neutral.js');

const words = text => L.lintText(text).flatMap(h => h.words);

test('neutrality lint: a figure shrunk with "only" beside an issuer fails', () => {
  assert.deepEqual(words('Of 4,291 USDT freezes, only 232 landed on an address OFAC had listed.'), ['only']);
  assert.deepEqual(words('Only ${pct}% of Tether freezes touch an SDN-designated address.'), ['only']);
  assert.deepEqual(words('The issuer is the only one that publishes a schedule.'), ['only']);
  assert.deepEqual(words('Tether only froze 5 addresses.'), ['only']);
});

test('neutrality lint: the same facts stated plainly pass', () => {
  assert.deepEqual(words('Of 4,291 USDT freezes, 232 (5.4%) matched an SDN-listed address.'), []);
  assert.deepEqual(words('The log covers Tether USDT on Ethereum and Tron and counts additions only.'), []);
  assert.deepEqual(words('v1 counted Ethereum USDT freezes only, from 2026-06-08.'), []);
  assert.deepEqual(words('The Tether input counted Ethereum USDT freezes only at v1.'), []);
});

test('neutrality lint: loaded wording beside an issuer or token fails', () => {
  assert.deepEqual(words('USDC grew despite the market.'), ['despite']);
  assert.deepEqual(words("The issuer's own actions outnumber the sanctions-driven ones."), ['outnumber']);
  assert.deepEqual(words('Where Tether actually points its freezes.'), ['actually']);
});

test('neutrality lint: verdict phrases fail even without an issuer name', () => {
  assert.deepEqual(words('Three bursts remain unexplained.'), ['unexplained']);
  assert.deepEqual(words('The private enforcement layer runs ten times larger.'), ['private enforcement']);
  assert.deepEqual(words('Something is working through a supplied list.'), ['supplied list']);
});

test('neutrality lint: a caveat on one issuer\'s data row counts as naming that issuer', () => {
  const strings = L.jsonStrings({ issuers: [
    { issuer: 'Tether', sym: 'USDT', auditor: 'BDO (assurance, not a full audit)', note: 'Totals as reported. Point-in-time assurance, not a full audit.' },
    { issuer: 'Circle', sym: 'USDC', auditor: 'Monthly attestation' },
  ] });
  const hits = L.lintUnits('data/x.json', strings);
  assert.equal(hits.length, 2);
  assert.ok(hits.every(h => h.words.includes('not a full audit') && h.sentence.startsWith('Tether USDT: ')));
});

test('neutrality lint: copy split across JSX lines is read as one sentence', () => {
  const src = [
    '      <p style={{ fontSize: 13 }}>',
    '        Tether can immobilise USDT, the fastest instrument there is, and who is',
    '        actually using it?',
    '      </p>',
  ].join('\n');
  const hits = L.lintUnits('src/x.js', L.sourceChunks(src));
  assert.deepEqual(hits.flatMap(h => h.words), ['actually']);
});

test('neutrality lint: an allow-list entry needs a reason and must still match', () => {
  const hits = L.lintText('USDT held its share despite USDC growth.', 'data/c.json');
  const ok = L.applyAllow(hits, [{ file: 'data/c.json', contains: 'despite USDC growth', reason: 'append-only ledger text, clarified in a dated note' }]);
  assert.deepEqual(ok, { failing: [], problems: [] });

  const noReason = L.applyAllow(hits, [{ file: 'data/c.json', contains: 'despite USDC growth', reason: '' }]);
  assert.equal(noReason.failing.length, 1);
  assert.match(noReason.problems[0], /needs a reason/);

  const stale = L.applyAllow([], [{ file: 'data/c.json', contains: 'gone', reason: 'a reason long enough to count' }]);
  assert.match(stale.problems[0], /matches nothing/);
});

test('neutrality lint: every shipped allow-list entry carries a reason', () => {
  const allow = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'lint-neutral.allow.json'), 'utf8'));
  for (const a of allow) assert.ok(a.reason && a.reason.trim().length >= 12, `entry for ${a.file} has a reason`);
});
