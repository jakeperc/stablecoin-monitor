// Formatting shared by every view. Pure functions, tested in scripts/test/.
const { daysUntilAt } = require('./srpi-score.js');

const nf = (n, d = 0) => Number(n).toLocaleString('en-US', { maximumFractionDigits: d });
const utc = (s, o) => new Date(`${s.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...o });
// 22 December 2026, or 22 Dec when short.
const dt = (s, short) => (s ? utc(s, short ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'long', year: 'numeric' }) : 'date unknown');
const ym = (s, long) => utc(`${s}-01`, long ? { month: 'long', year: 'numeric' } : { month: 'short' });
// A coin's size. Small coins keep one decimal in millions.
const usd = n => (n >= 1e9 ? `$${nf(n / 1e9, 1)}B` : `$${nf(n / 1e6, 1)}M`);
// Time of a live reading, in the reader's own time zone. The date shows when it is not today.
const clock = ms => {
  const d = new Date(ms), t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `${t} today`
    : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}, ${t}`;
};
const daysTo = (s, now = Date.now()) => daysUntilAt(s, now);
const inDays = n => (n === 1 ? 'in 1 day' : `in ${n} days`);
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const word = n => WORDS[n] || nf(n);
const Word = n => { const w = word(n); return w[0].toUpperCase() + w.slice(1); };
const sum = (a, k) => a.reduce((t, x) => t + x[k], 0);
const span = b => (b.start === b.end ? dt(b.start) : `${dt(b.start, true)} to ${dt(b.end)}`);
// "22% above" or, within 5%, "about": read as "<this> its usual pace".
const versus = (a, b) => { const p = Math.round((a / b - 1) * 100); return Math.abs(p) <= 5 ? 'about' : `${Math.abs(p)}% ${p > 0 ? 'above' : 'below'}`; };
// OFAC writes names in capitals, surname first.
const title = s => s.toLowerCase().replace(/(^|[\s(\-/])([a-z])/g, (_, a, b) => a + b.toUpperCase()).replace(/\bIsil\b/, 'ISIL');
const who = s => { const i = s.indexOf(', '); return i < 0 ? title(s) : `${s.slice(i + 2)} ${title(s.slice(0, i))}`; };
// Distance from $1, in percent.
const offPct = p => (p - 1) * 100;
const offText = p => { const v = Math.abs(offPct(p)).toFixed(2); return v === '0.00' ? 'At $1' : `${v}% ${p < 1 ? 'below' : 'above'} $1`; };
// Dates inside generated notes arrive as 2026-08-21.
const plainDates = s => s.replace(/\d{4}-\d{2}-\d{2}/g, d => dt(d));

module.exports = { nf, dt, ym, usd, clock, daysTo, inDays, word, Word, sum, span, versus, title, who, offPct, offText, plainDates };
