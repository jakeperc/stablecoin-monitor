/*
 * base58.js — pure Base58 codec (Bitcoin/Tron alphabet), shared Node + browser.
 *
 * One implementation on both sides of the pipeline: scripts/fetch-sdn.js and
 * scripts/lib/screening-core.js use it to convert between Tron's base58check and
 * the raw-hex form Tether's contract events carry, and src/js/app.js bundles this
 * same file (esbuild resolves the CJS export) to validate pasted addresses. Same
 * rule as scripts/lib/srpi-core.js: the writer and the prover must never hold
 * separate copies of the encoding, or they drift.
 *
 * Deliberately NO crypto in this file — checksum hashing differs by runtime
 * (node:crypto vs crypto.subtle) and lives with the caller.
 */

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const INDEX = (() => {
  const m = {};
  for (let i = 0; i < ALPHABET.length; i++) m[ALPHABET[i]] = i;
  return m;
})();

// Uint8Array -> base58 string. Leading 0x00 bytes map to leading '1's.
function b58encode(bytes) {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  // Repeated divmod (base 256 -> base 58) over a working copy.
  const digits = [];
  const work = Array.from(bytes.slice(zeros));
  while (work.length) {
    let rem = 0;
    const next = [];
    for (const b of work) {
      const acc = rem * 256 + b;
      const q = Math.floor(acc / 58);
      rem = acc % 58;
      if (next.length || q > 0) next.push(q);
    }
    digits.push(rem);
    work.length = 0;
    work.push(...next);
  }
  return '1'.repeat(zeros) + digits.reverse().map(d => ALPHABET[d]).join('');
}

// base58 string -> Uint8Array. Throws on any character outside the alphabet.
function b58decode(str) {
  let zeros = 0;
  while (zeros < str.length && str[zeros] === '1') zeros++;
  const bytes = [];
  for (let i = zeros; i < str.length; i++) {
    const v = INDEX[str[i]];
    if (v === undefined) throw new Error(`base58: invalid character '${str[i]}' at ${i}`);
    let carry = v;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[zeros + i] = bytes[bytes.length - 1 - i];
  return out;
}

module.exports = { ALPHABET, b58encode, b58decode };
