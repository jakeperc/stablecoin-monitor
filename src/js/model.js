// Turns the live readings and the dated snapshots into what the views show.
// Every sentence that carries a figure is built here from data, never typed into a view.
const F = require('./lib/format.js');
const { AGENCY_SHORT, STABLES, srpiBand } = require('./lib/constants.js');
const { SRPI_WEIGHTS } = require('./lib/srpi-score.js');
const { FREEZE_LOG_STALE_DAYS, isFresh } = require('../../scripts/lib/stale-limits.js');

const bandWord = s => srpiBand(s).word.toLowerCase().replace(' pressure', '');

function freezeModel(fz, bl, now) {
  if (!fz || !bl) return null;
  const S = fz.series;
  const fresh = isFresh(bl.as_of, FREEZE_LOG_STALE_DAYS, now);
  const to = F.dt(S[S.length - 1].date);
  const bursts = [...fz.bursts].sort((a, b) => b.n - a.n);
  const reach = [...fz.reach.families].sort((a, b) => b.freezable_pct - a.freezable_pct);
  const n = F.nf(bl.added_30d), v = F.versus(bl.added_30d, bl.baseline_30d);
  return {
    ...fz, S, fresh, to, bursts, reach, bl,
    family: k => reach.find(r => r.family === k),
    burstAt: d => fz.bursts.find(b => d >= b.start && d <= b.end),
    last7: F.sum(S.slice(-7), 'n'), prev7: F.sum(S.slice(-14, -7), 'n'),
    unlinked: bursts.filter(b => b.attribution_kind === 'unattributed').length,
    // A log past its limit is described by its own dates, never as "the past 30 days".
    headline: fresh ? `Tether froze ${n} addresses in the past 30 days, ${v} its usual pace.`
      : `Tether froze ${n} addresses in the 30 days to ${to}, ${v} its usual pace.`,
  };
}

function burstText(b) {
  const m = b.sdn_matched;
  if (b.attribution_kind === 'observed') return `${m} of ${b.n} match sanctioned addresses, including ${F.who(b.sdn_entities[0].name)}.`;
  if (b.attribution_kind === 'assessed' && b.attribution) {
    const k = b.attribution.addresses;
    return k < b.n ? `${k} of ${b.n} followed ${b.attribution.operation}. No announcement found for the rest.` : `Followed ${b.attribution.operation}.`;
  }
  return `No matching announcement found${m ? `. ${m} match${m === 1 ? 'es a sanctioned address' : ' sanctioned addresses'}` : ''}.`;
}

function pegModel(rows) {
  const pegs = (rows || []).filter(p => p.price != null);
  if (!pegs.length) return null;
  const wide = [...pegs].sort((a, b) => Math.abs(b.price - 1) - Math.abs(a.price - 1))[0];
  const near = pegs.filter(p => Math.abs(F.offPct(p.price)) <= 0.5).length;
  const lead = near === pegs.length ? `All ${F.word(near)} coins are` : `${F.Word(near)} of ${F.word(pegs.length)} coins ${near === 1 ? 'is' : 'are'}`;
  return { pegs, wide, near, max: Math.max(...pegs.map(p => p.mcap || 0)), missing: STABLES.length - pegs.length,
    head: `${lead} within half a percent of $1. ${wide.sym} is furthest, ${F.offText(wide.price).replace(' $1', '')}.`.replace('At.', 'at $1.') };
}

function noticeModel(o) {
  if (!o || !o.notices || !o.notices.length) return null;
  const months = o.monthly.map((m, i) => ({ k: m.ym, n: m.n, c: o.cryptoMonthly[i].n }));
  return { ...o, months, avg: o.total24m / 24,
    head: `OFAC published ${o.count90} sanctions notices in 90 days, ${F.versus(o.count90, o.baseline90)} its two-year pace.` };
}

function ruleModel(reg, milestones, now) {
  const rules = ((reg && reg.items) || []).map(x => {
    const name = x.agencies[x.agencies.length - 1] || 'Agency';
    const left = x.closes ? F.daysTo(x.closes, now) : null;
    return { ...x, id: x.num, ag: AGENCY_SHORT[name] || name, left, open: left > 0,
      final: x.type === 'Rule',
      kind: x.type === 'Rule' ? (/interim/i.test(x.action || '') ? 'interim final rule' : 'final rule') : x.type === 'Proposed Rule' ? 'proposed rule' : 'notice' };
  });
  const own = ag => (/s$/i.test(ag) ? `${ag}’` : `${ag}’s`);
  const ahead = [
    ...rules.filter(r => r.open).map(r => ({ date: r.closes, what: `Comments on the ${own(r.ag)} ${r.kind} close`, detail: r.title, open: ['rule', r.id] })),
    ...milestones.filter(m => m.countdown_to && F.daysTo(m.countdown_to, now) > 0).map(m => ({ date: m.countdown_to, what: `The ${m.title} takes effect`, detail: m.full, open: ['bill', m.id] })),
  ].map(a => ({ ...a, left: F.daysTo(a.date, now) })).sort((a, b) => a.date.localeCompare(b.date));
  const finals = rules.filter(r => r.final);
  const head = ahead.length ? ahead.slice(0, 2).map(a => `${a.what} ${F.inDays(a.left)}.`).join(' ')
    : finals.length ? `No rule dates are set. The latest final rule was published ${F.dt(finals[0].date)}.` : 'No rule dates are set.';
  return { rules, finals, ahead, head, milestones, loaded: !!reg };
}

// The four measures, in the order the overview walks through them.
function pressureModel(d) {
  if (!d) return null;
  const out = k => (d.excluded || []).find(x => x.key === k);
  const m = (key, name, score, text, go) => {
    const x = out(key);
    return { key, name, score, go, weight: Math.round(SRPI_WEIGHTS[key] * 100),
      text: score != null ? text : x ? `Left out: last updated ${F.dt(x.asOf)}` : 'Left out: no data' };
  };
  return { score: d.score, band: bandWord(d.score), ver: d.ver, parts: [
    m('tempo', 'Sanctions activity', d.tempoScore, `${d.count90} notices in 90 days, ${Math.round(d.baseline90)} is usual`, 'overview/activity'),
    m('peg', 'Peg stress', d.pegScore, `USDT and USDC within ${(d.maxDevBps / 100).toFixed(2)}% of $1`, 'overview/pegs'),
    m('reg', 'Rule deadlines', d.regScore, d.regDays == null ? 'No dates set' : `Next date ${F.inDays(d.regDays)}`, 'overview/rules'),
    m('blacklist', 'Freeze pace', d.blScore, `${d.blAdded30} in 30 days, ${Math.round(d.blBaseline30)} is usual`, 'overview/freezes'),
  ] };
}

// One plain line on which measures are live and which are not.
function liveLine(freshness, loading) {
  if (loading) return 'From your last visit. Checking the sources again.';
  if (!freshness || !freshness.used) return '';
  const notes = freshness.notes.map(n => F.plainDates(n)).map(n => n[0].toUpperCase() + n.slice(1));
  const all = freshness.live === freshness.total;
  return `${all ? `All ${F.word(freshness.total)}` : `${F.Word(freshness.live)} of ${F.word(freshness.total)}`} measures are up to date.${notes.length ? ` ${notes.join('. ')}.` : ''}`;
}

module.exports = { freezeModel, burstText, pegModel, noticeModel, ruleModel, pressureModel, liveLine, bandWord };
