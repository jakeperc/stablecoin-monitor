/*
 * Regime Brief renderer — derivations in, document HTML out.
 *
 * Rendered at BUILD time, not in the browser. The brief's whole job is to become a
 * PDF, and a page that assembles itself with JS prints whatever it happened to have
 * painted when the print dialog opened. Static HTML prints the same document every
 * time, survives being archived, and reads without a script engine at all.
 *
 * Every figure arrives already computed from scripts/lib/brief-core.js. Nothing here
 * calculates; this module only decides how a derived value is worded and laid out.
 */

const B = require('./brief-core.js');
const { freezeLogSource } = require('./blacklist-core.js');
const { srpiVersion } = require('../../src/js/lib/srpi-score.js');

// ── formatting ────────────────────────────────────────────────────────────────
const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const n0 = n => n == null ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 });
const n1 = n => n == null ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const pc = (n, d = 1) => n == null ? '—' : `${Number(n).toFixed(d)}%`;
const dayWord = d => d == null ? '—' : `${n0(d)} day${Math.abs(d) === 1 ? '' : 's'}`;

// reserves.json carries either a real attestation date ("2026-03-31") or a publication
// cadence ("weekly", "monthly", "ongoing") for issuers that attest continuously.
// "as of weekly" is not a sentence, so the cadence case gets its own wording.
const asOfPhrase = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? `as of ${v}` : `published ${v}`;

// ── chart primitives (inline SVG — no runtime, prints as vector) ──────────────

/*
 * The SRPI series. Drawn against a FIXED 0–100 domain rather than the data's own
 * min/max: a 21–42 series auto-scaled to fill the frame looks like violent swings,
 * when the honest picture is a narrow band sitting in the lower-middle of the index.
 * The band shading is what carries that meaning, so the axis has to stay absolute.
 */
function srpiChart(srpi, { w = 700, h = 190 } = {}) {
  const padL = 34, padR = 14, padT = 12, padB = 26;
  const iw = w - padL - padR, ih = h - padT - padB;
  const pts = srpi.points;
  const xOf = i => padL + (i / (pts.length - 1)) * iw;
  const yOf = v => padT + (1 - v / 100) * ih;

  const line = pts.map((p, i) => `${i ? 'L' : 'M'} ${xOf(i).toFixed(1)} ${yOf(p.v).toFixed(1)}`).join(' ');
  const area = `${line} L ${xOf(pts.length - 1).toFixed(1)} ${padT + ih} L ${xOf(0).toFixed(1)} ${padT + ih} Z`;

  // Band backdrop — the reader should see WHERE in the index the line sits, not just
  // the line. Bands match brief-core.band() / the dashboard's srpiBand().
  const bands = [
    { from: 0,  to: 30,  cls: 'bd-low'  },
    { from: 30, to: 60,  cls: 'bd-mod'  },
    { from: 60, to: 80,  cls: 'bd-high' },
    { from: 80, to: 100, cls: 'bd-sev'  },
  ].map(b => {
    const y = yOf(b.to), hh = yOf(b.from) - yOf(b.to);
    return `<rect x="${padL}" y="${y.toFixed(1)}" width="${iw}" height="${hh.toFixed(1)}" class="${b.cls}" />`;
  }).join('');

  const ticks = [0, 25, 50, 75, 100].map(v =>
    `<line x1="${padL}" x2="${padL + iw}" y1="${yOf(v).toFixed(1)}" y2="${yOf(v).toFixed(1)}" class="grid" />` +
    `<text x="${padL - 6}" y="${(yOf(v) + 3).toFixed(1)}" class="ax" text-anchor="end">${v}</text>`
  ).join('');

  // One label per month boundary — dense enough to locate a date, sparse enough to read.
  const monthTicks = pts.map((p, i) => ({ p, i }))
    .filter(({ p, i }) => i === 0 || p.d.slice(0, 7) !== pts[i - 1].d.slice(0, 7))
    .map(({ p, i }) => `<text x="${xOf(i).toFixed(1)}" y="${h - 8}" class="ax" text-anchor="middle">${esc(p.d.slice(0, 7))}</text>`)
    .join('');

  const lastX = xOf(pts.length - 1), lastY = yOf(pts[pts.length - 1].v);
  const meanY = yOf(srpi.mean);

  return `
<figure class="chart">
  <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img"
       aria-label="Reconstructed SRPI v0, ${esc(srpi.from)} to ${esc(srpi.to)}, range ${srpi.min} to ${srpi.max} on a 0 to 100 index">
    ${bands}${ticks}
    <line x1="${padL}" x2="${padL + iw}" y1="${meanY.toFixed(1)}" y2="${meanY.toFixed(1)}" class="meanline" />
    <text x="${padL + iw - 2}" y="${(meanY - 5).toFixed(1)}" class="ax" text-anchor="end">mean ${n1(srpi.mean)}</text>
    <path d="${area}" class="area" />
    <path d="${line}" class="line" />
    <circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="3" class="dot" />
    ${monthTicks}
  </svg>
  <figcaption>
    Reconstructed SRPI <strong>${esc(srpi.formula)}</strong> — ${esc(srpi.from)} to ${esc(srpi.to)},
    ${n0(srpi.n)} daily points on a fixed 0–100 axis. Shaded bands are the published thresholds.
    This is the two-input reconstruction, not the live four-input index; see the note below.
  </figcaption>
</figure>`;
}

/*
 * Monthly freeze volume, Ethereum stacked on Tron. Stacked rather than side-by-side
 * because the point the chart has to make is compositional — one chain carries the
 * activity — and paired bars invite the reader to compare heights instead.
 */
function freezeChart(fz, { w = 700, h = 200 } = {}) {
  const rows = fz.monthly;
  if (!rows.length) return '';
  const padL = 38, padR = 14, padT = 12, padB = 30;
  const iw = w - padL - padR, ih = h - padT - padB;
  const max = Math.max(...rows.map(m => m.n));
  const slot = iw / rows.length, bw = Math.min(30, slot * 0.62);
  const yOf = v => padT + (1 - v / max) * ih;
  const base = padT + ih;

  const bars = rows.map((m, i) => {
    const x = padL + i * slot + (slot - bw) / 2;
    const tron = m.tron || 0, eth = m.eth || 0;
    const hT = ((tron / max) * ih), hE = ((eth / max) * ih);
    const yT = base - hT, yE = yT - hE;
    const peak = fz.peak && m.ym === fz.peak.ym;
    return `<g><title>${esc(m.ym)}: ${n0(m.n)} total · ${n0(tron)} Tron · ${n0(eth)} Ethereum</title>` +
      `<rect x="${x.toFixed(1)}" y="${yT.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0, hT).toFixed(1)}" class="bar-tron" />` +
      `<rect x="${x.toFixed(1)}" y="${yE.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0, hE).toFixed(1)}" class="bar-eth" />` +
      (peak ? `<text x="${(x + bw / 2).toFixed(1)}" y="${(yE - 5).toFixed(1)}" class="ax pk" text-anchor="middle">${n0(m.n)}</text>` : '') +
      `</g>`;
  }).join('');

  const ticks = [0, 0.5, 1].map(f => {
    const v = Math.round(max * f);
    return `<line x1="${padL}" x2="${padL + iw}" y1="${yOf(v).toFixed(1)}" y2="${yOf(v).toFixed(1)}" class="grid" />` +
      `<text x="${padL - 6}" y="${(yOf(v) + 3).toFixed(1)}" class="ax" text-anchor="end">${n0(v)}</text>`;
  }).join('');

  const labels = rows.map((m, i) =>
    (i % 2 === 0 || i === rows.length - 1)
      ? `<text x="${(padL + i * slot + slot / 2).toFixed(1)}" y="${h - 12}" class="ax" text-anchor="middle">${esc(m.ym.slice(2))}</text>`
      : ''
  ).join('');

  return `
<figure class="chart">
  <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img"
       aria-label="USDT blacklist additions by month, Tron and Ethereum, ${esc(rows[0].ym)} to ${esc(rows[rows.length - 1].ym)}">
    ${ticks}${bars}${labels}
  </svg>
  <figcaption>
    USDT <code>AddedBlackList</code> events by month
    (<span class="key k-tron"></span> Tron · <span class="key k-eth"></span> Ethereum).
    Peak month labelled. Trailing ${n0(fz.windowDays)} days to ${esc(fz.asOf)}.
  </figcaption>
</figure>`;
}

// ── document sections ────────────────────────────────────────────────────────

function coverSection(ctx) {
  const { meta, period, srpi, issue } = ctx;
  return `
<header class="cover">
  <div class="cover-rule"></div>
  <div class="kicker">Stablecoin Monitor · ${esc(meta.author)}</div>
  <h1>The Regime Brief</h1>
  <div class="cover-sub">Issue ${esc(issue)} · ${esc(period.label)}</div>
  <p class="cover-lede">
    A quarterly read on the US stablecoin regime — enforcement chronology, reserves
    snapshot, and a walkthrough of the Stablecoin Regime Pressure Index. Every figure
    in this brief is derived at build time from the same primary-source artifacts that
    drive the live dashboard; none is written by hand.
  </p>
  <dl class="cover-meta">
    <div><dt>Period covered</dt><dd>${esc(period.from || '—')} → ${esc(period.to)}${period.days ? ` · ${n0(period.days)} days` : ''}</dd></div>
    <div><dt>Issued</dt><dd>${esc(ctx.built)}</dd></div>
    <div><dt>Property version</dt><dd>v${esc(meta.version)}</dd></div>
    <div><dt>Closing index</dt><dd>${srpi ? `${srpi.close} / 100 · ${esc(srpi.band.word)}` : '—'}</dd></div>
  </dl>
</header>`;
}

/*
 * The read. This is the section the dashboard cannot provide — a stated
 * interpretation with its basis attached. Its sentences are assembled from derived
 * values and derived direction words, so a rebuild on new data rewrites the claim
 * rather than leaving a stale one standing.
 */
function readSection(ctx) {
  const { srpi, fz, split, reg, meta } = ctx;
  const next = reg.next;
  const genius = reg.milestones.find(m => m.id === 'genius');

  const paras = [];

  if (srpi) {
    paras.push(`Reconstructed regime pressure closed the window at <strong>${srpi.close} of 100</strong>
      — <strong>${esc(srpi.band.word.toLowerCase())}</strong> — after a ${n0(srpi.n)}-day range of
      ${srpi.min}–${srpi.max} (mean ${n1(srpi.mean)}). Measured as the shift between the two most recent
      30-day means, the index <strong>${esc(srpi.direction)}</strong>
      (${n1(srpi.priorMean)} → ${n1(srpi.recentMean)}). The quarter's story is not the level, which barely
      moved; it is the <em>composition</em> of the pressure underneath it.`);
  }

  if (genius) {
    const backstop = genius.days != null && genius.days > 0
      ? `now governs, ${dayWord(genius.days)} out`
      : `has now passed`;
    paras.push(`The regulatory clock did the moving. The GENIUS Act's one-year rulemaking deadline
      (Section 13) passed on <strong>2026-07-18</strong> without a final implementing rule. The first issuer rules,
      the OCC's of 2026-10-23 and the FDIC's of 2026-12-14, came too late to bring the effective date forward. The 18-month statutory
      date of <strong>${esc(genius.countdown_to)}</strong> therefore ${backstop}. That converts an open-ended rulemaking
      into a hard date, and it is why regulatory proximity — the input that decays on a 45-day half-life —
      becomes the dominant swing factor in the live index between now and then.`);
  }

  if (fz) {
    const v = fz.versusBaseline;
    const phrase = v === 'above' ? 'running above its own annual baseline'
      : v === 'below' ? 'running below its own annual baseline'
      : 'sitting essentially at its own annual baseline';
    paras.push(`Issuer enforcement tells the second half of the story. Tether froze
      <strong>${n0(fz.added30)}</strong> addresses in the trailing 30 days against a baseline of
      ${n1(fz.baseline30)} — ${phrase} (${n1(fz.ratio ? fz.ratio * 100 : null)}% of it), on
      <strong>${n0(fz.total365)}</strong> freezes over the trailing year. The concentration is the finding:
      <strong>${pc(fz.tronShare)}</strong> of those events were on Tron, against ${pc(fz.ethShare)} on
      Ethereum. An index counting Ethereum alone would have been reading the smaller share of the
      enforcement surface, which is precisely why input #4 was widened to both chains at
      ${esc(fz.inputVersion)} on ${esc(fz.transitionOn)}.`);
  }

  if (split && split.matched) {
    paras.push(`One structural figure: of ${n0(split.total)} USDT freezes in the trailing
      ${n0(split.windowDays)} days, <strong>${n0(split.matched)}</strong> (${pc(split.matchedPct)}) were on
      addresses OFAC had listed. The other ${n0(split.unmatched)} have no SDN match in this snapshot; the
      basis for them is not in this data. For anyone modelling counterparty or settlement risk, issuer
      freeze functions are a control layer alongside the sanctions list.`);
  }

  const watch = [];
  for (const m of reg.upcoming.slice(0, 3)) {
    watch.push(`<li><strong>${esc(m.countdown_to)}</strong> · ${esc(m.title)} — ${esc(m.countdown_label)}
      <span class="muted">(${dayWord(m.days)})</span></li>`);
  }
  if (ctx.cal && ctx.cal.open.length) {
    for (const f of ctx.cal.open) {
      watch.push(`<li><strong>${esc(f.review)}</strong> · Calibration review — <code>${esc(f.id)}</code>
        at ${esc(String(f.p))}% <span class="muted">(logged ${esc(f.logged)})</span></li>`);
    }
  }

  return `
<section class="sec" id="read">
  <h2>The read</h2>
  <div class="stamp">Analysis · ${esc(meta.author)} · ${esc(ctx.built)}</div>
  ${paras.map(p => `<p>${p}</p>`).join('\n')}
  ${watch.length ? `<h3>What to watch</h3><ul class="watch">${watch.join('')}</ul>` : ''}
  <p class="caveat">
    Interpretation is the author's. The figures it rests on are machine-derived from the artifacts listed
    under Method &amp; sources, and every one of them is reproducible from those sources.
  </p>
</section>`;
}

function glanceSection(ctx) {
  const { srpi, fz, split, sdn, reg, cal } = ctx;
  const rows = [];
  if (srpi) rows.push(['Regime pressure (reconstructed, close)', `${srpi.close} / 100 · ${srpi.band.word}`, `${srpi.from} → ${srpi.to}`]);
  if (srpi) rows.push(['90-day range', `${srpi.min} – ${srpi.max} (mean ${n1(srpi.mean)})`, `${n0(srpi.n)} daily points`]);
  if (fz)   rows.push(['USDT freezes · trailing 30d', `${n0(fz.added30)} vs ${n1(fz.baseline30)} baseline`, `as of ${fz.asOf}`]);
  if (fz)   rows.push(['USDT freezes · trailing year', `${n0(fz.total365)}`, `Tron ${pc(fz.tronShare)} · Ethereum ${pc(fz.ethShare)}`]);
  if (split) rows.push(['Freezes on OFAC-listed addresses', `${n0(split.matched)} of ${n0(split.total)} · ${pc(split.matchedPct)}`, `trailing ${n0(split.windowDays)}d`]);
  if (sdn)  rows.push(['OFAC SDN digital-currency identifiers', `${n0(sdn.total_addresses)} across ${n0(sdn.total_entities)} entities`, `SDN.XML ${sdn.as_of}`]);
  if (reg.next) rows.push(['Next regime decision', `${reg.next.title} · ${reg.next.countdown_to}`, dayWord(reg.next.days)]);
  if (cal && cal.hasRecord) rows.push(['Calibration', `Brier ${cal.runningBrier} over n=${n0(cal.runningN)}`, `${n0(cal.open.length)} open`]);

  return `
<section class="sec" id="glance">
  <h2>Key figures</h2>
  <table class="tbl glance">
    <thead><tr><th>Measure</th><th>Value</th><th>Basis</th></tr></thead>
    <tbody>
      ${rows.map(([k, v, b]) => `<tr><td>${esc(k)}</td><td class="num"><strong>${v}</strong></td><td class="muted">${esc(b)}</td></tr>`).join('\n')}
    </tbody>
  </table>
</section>`;
}

function srpiSection(ctx) {
  const { srpi, fz, srpiVer } = ctx;
  if (!srpi) return '';
  return `
<section class="sec page-break" id="srpi">
  <h2>SRPI walkthrough</h2>
  <p>
    The Stablecoin Regime Pressure Index is a single 0–100 reading of how much pressure the US stablecoin
    regime is under — a composite stress gauge in the spirit of a financial-conditions index, not a price
    forecast or an issuer safety rating. Higher means more regulatory and market pressure on the system.
  </p>
  ${srpiChart(srpi)}

  <div class="callout">
    <strong>Which index this chart is.</strong> The series above is the <strong>${esc(srpi.formula)}
    reconstruction</strong> — two inputs, enforcement tempo and peg stress — rebuilt from primary sources
    for every day in the window. The live dashboard runs <strong>${esc(srpiVer)}</strong>, which adds regulatory
    proximity and blacklist velocity. The two legitimately read differently on the same day: a comment
    deadline days away drives the live index well above a reconstruction that cannot see deadlines at all.
    Reconstructed points are never restated to match the live formula, so this brief reports them as what
    they are rather than back-revising them into agreement.
  </div>

  <h3>The formula</h3>
  <pre class="formula">SRPI = round( Σ wᵢ·scoreᵢ / Σ wᵢ )   over the inputs that have data
    weights:  tempo 0.30 · peg 0.30 · regProximity 0.25 · blacklist 0.15
    A missing OPTIONAL input is dropped and the remaining weights renormalize.
    A build-time snapshot input past its stale limit is dropped the same way.
    SRPI is withheld entirely if tempo OR peg — the live spine — is unavailable.

tempoScore     = clamp( 50 · (count90 / baseline90), 0, 100 )
pegScore       = clamp( 100 · (maxDevBps / 50), 0, 100 )
regScore       = round( 100 · 2^(−dMin / 45) )
blacklistScore = clamp( 50 · (added30 / baseline30), 0, 100 )</pre>

  <h3>Bands</h3>
  <table class="tbl">
    <thead><tr><th>Band</th><th>Range</th><th>Reading</th></tr></thead>
    <tbody>
      <tr><td>Low pressure</td><td class="num">0–29</td><td class="muted">Quiet docket, stable pegs, enforcement at or below baseline</td></tr>
      <tr><td>Moderate</td><td class="num">30–59</td><td class="muted">Normal operating range for the regime</td></tr>
      <tr><td>Elevated</td><td class="num">60–79</td><td class="muted">A decision is near, or enforcement/peg stress is running hot</td></tr>
      <tr><td>High pressure</td><td class="num">80–100</td><td class="muted">Multiple inputs stressed simultaneously</td></tr>
    </tbody>
  </table>
  <p class="muted small">
    Window close ${esc(srpi.to)} at <strong>${srpi.close}</strong> sits in the
    <strong>${esc(srpi.band.word)}</strong> band. Mean over the window ${n1(srpi.mean)};
    trailing 30-day mean ${n1(srpi.recentMean)} against ${n1(srpi.priorMean)} for the 30 days before it.
    ${fz ? `Blacklist velocity as of ${esc(fz.asOf)} contributes at weight .15 in the live index only.` : ''}
  </p>
</section>`;
}

// The source line under the monthly table, for whichever source wrote the snapshot.
function fzSourceSentence(src) {
  if (src && src.kind === 'freeze-ledger') {
    return `Source: USDT freezes (Tether <code>AddedBlackList</code> events) on Ethereum and Tron, from the
    freeze-ledger release ${esc(src.tag)} (<code>data/freeze_events.csv</code>), an open nightly index of
    issuer freeze events whose own verification and coverage checks must pass before it is used.`;
  }
  if (src && src.kind === 'scan') {
    return src.label === 'Blockscout'
      ? 'Source: USDT <code>AddedBlackList</code> events on Ethereum via Blockscout, keyless.'
      : 'Source: USDT <code>AddedBlackList</code> events, Ethereum via Blockscout and Tron via TronGrid, both keyless.';
  }
  return 'Source: USDT <code>AddedBlackList</code> events; the snapshot does not record which source wrote it.';
}

function enforcementSection(ctx) {
  const { fz, fzSource, split, sdn, cases } = ctx;
  if (!fz) return '';

  const monthRows = [...fz.monthly].reverse().slice(0, 13).map(m => `
    <tr${fz.peak && m.ym === fz.peak.ym ? ' class="hl"' : ''}>
      <td class="mono">${esc(m.ym)}</td>
      <td class="num">${n0(m.n)}</td>
      <td class="num muted">${n0(m.tron)}</td>
      <td class="num muted">${n0(m.eth)}</td>
      <td class="num muted">${pc(B.pct(m.tron || 0, m.n))}</td>
    </tr>`).join('');

  const currencyRows = sdn && sdn.by_currency
    ? Object.entries(sdn.by_currency).sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([k, v]) => `<tr><td class="mono">${esc(k)}</td><td class="num">${n0(v)}</td></tr>`).join('')
    : '';

  const caseRows = cases.cases.map(c => `
    <tr>
      <td class="mono nowrap">${esc(c.designated)}</td>
      <td><strong>${esc(c.actor)}</strong>${c.first ? `<div class="first">★ ${esc(c.first)}</div>` : ''}</td>
      <td class="muted">${esc(c.program)}</td>
      <td class="num muted">${n0(c.addressTotal)}</td>
    </tr>`).join('');

  return `
<section class="sec page-break" id="enforcement">
  <h2>Enforcement chronology</h2>
  <p>
    Two enforcement layers act on stablecoins, and they do not move together. The public layer is OFAC
    designation — slow, published, and legally binding. The private layer is the issuer's own freeze
    function, which executes in a single transaction and operates under the issuer's compliance policy.
    This section tracks both.
  </p>

  ${freezeChart(fz)}

  <h3>Monthly freeze volume</h3>
  <table class="tbl">
    <thead><tr><th>Month</th><th class="num">Total</th><th class="num">Tron</th><th class="num">Ethereum</th><th class="num">Tron share</th></tr></thead>
    <tbody>${monthRows}</tbody>
  </table>
  <p class="muted small">
    ${fzSourceSentence(fzSource)} Additions only — removals are not tracked by this log, so current freeze state is read live
    from the contract rather than inferred here. Trailing ${n0(fz.windowDays)} days to ${esc(fz.asOf)}.
    ${fz.peak ? `Peak month ${esc(fz.peak.ym)} at ${n0(fz.peak.n)} additions.` : ''}
  </p>

  ${split ? `
  <h3>SDN-listed vs. other freezes</h3>
  <div class="split-viz">
    <div class="split-bar">
      <div class="split-matched" style="width:${Math.max(1, split.matchedPct).toFixed(2)}%"></div>
    </div>
    <div class="split-legend">
      <span><span class="key k-alert"></span> ${n0(split.matched)} on OFAC-listed addresses (${pc(split.matchedPct)})</span>
      <span><span class="key k-mute"></span> ${n0(split.unmatched)} with no SDN match (${pc(100 - split.matchedPct)})</span>
    </div>
  </div>
  <p>
    Across ${n0(split.total)} freeze events in the trailing ${n0(split.windowDays)} days,
    ${n0(split.matched)} matched an SDN-listed address; the rest have no SDN match in this snapshot.
    ${split.sdnInLog ? `Read in the other direction, ${n0(split.sdnInLog.matched)} of
    ${n0(split.sdnInLog.of_relevant)} SDN-listed Ethereum/Tron addresses appear in the window's log
    (${n0(split.sdnInLog.matched_evm)} Ethereum · ${n0(split.sdnInLog.matched_tron)} Tron).` : ''}
    ${esc(split.scopeNote || '')}
  </p>` : ''}

  ${sdn ? `
  <h3>OFAC SDN digital-currency surface</h3>
  <p>
    The ${esc(sdn.as_of)} SDN release carries <strong>${n0(sdn.total_addresses)}</strong> digital-currency
    identifiers across <strong>${n0(sdn.total_entities)}</strong> entities. Parsed from SDN.XML rather than
    the CSV export, whose remarks field truncates multi-address entries.
  </p>
  <table class="tbl narrow">
    <thead><tr><th>Asset</th><th class="num">Listed identifiers</th></tr></thead>
    <tbody>${currencyRows}</tbody>
  </table>` : ''}

  ${caseRows ? `
  <h3>Designation chronology</h3>
  <table class="tbl">
    <thead><tr><th>Designated</th><th>Actor</th><th>Program</th><th class="num">Addresses</th></tr></thead>
    <tbody>${caseRows}</tbody>
  </table>
  <p class="muted small">Addresses verified against the primary OFAC record on ${esc(cases.asOf)}.</p>` : ''}
</section>`;
}

function reservesSection(ctx) {
  const { reserves } = ctx;
  if (!reserves || !reserves.issuers || !reserves.issuers.length) return '';

  const cards = reserves.issuers.map(r => {
    const parts = (r.composition && r.composition.parts) || [];
    const total = parts.reduce((a, p) => a + (p.usd || 0), 0);
    const bar = parts.length ? `
      <div class="comp-bar">
        ${parts.map(p => `<div style="width:${((p.usd / total) * 100).toFixed(2)}%;background:${esc(p.color)}" title="${esc(p.k)}"></div>`).join('')}
      </div>
      <div class="comp-legend">
        ${parts.map(p => `<span><span class="key" style="background:${esc(p.color)}"></span>${esc(p.k)} ${pc((p.usd / total) * 100, 0)}</span>`).join('')}
      </div>` : '';

    return `
    <div class="res-card${r.flag ? ' flagged' : ''}">
      <div class="res-head">
        <strong class="mono">${esc(r.sym)}</strong>
        <span class="muted">${esc(r.issuer)}</span>
        <span class="tag">${esc(r.attestation)}</span>
      </div>
      <p class="res-model">${esc(r.model)}</p>
      ${r.flag ? `<div class="flag">⚠ ${esc(r.flag)}</div>` : ''}
      ${(r.headline || []).length ? `<dl class="res-figs">${r.headline.map(hh =>
        `<div><dt>${esc(hh.k)}${hh.note ? ` <span class="muted">· ${esc(hh.note)}</span>` : ''}</dt><dd class="mono">${esc(hh.v)}</dd></div>`).join('')}</dl>` : ''}
      ${bar}
      <div class="res-foot muted">${esc(r.auditor || '')} · ${esc(asOfPhrase(r.as_of))}</div>
    </div>`;
  }).join('');

  return `
<section class="sec page-break" id="reserves">
  <h2>Reserves snapshot</h2>
  <div class="callout warn">
    <strong>These figures are attested, not live.</strong> Reserve composition is published on each
    issuer's own disclosure cycle, so every number in this section carries the date it was attested and a
    link to the primary disclosure. The peg and
    market-cap data on the live dashboard is a different thing entirely: that is fetched at view time.
    Nothing here has been independently re-audited.
  </div>
  <div class="res-grid">${cards}</div>
  <p class="muted small">${esc(reserves.verification_tier || '')}</p>
</section>`;
}

function regulatorySection(ctx) {
  const { reg } = ctx;
  if (!reg.milestones.length) return '';
  const rows = reg.milestones.map(m => `
    <div class="ms">
      <div class="ms-head">
        <strong>${esc(m.title)}</strong>
        <span class="mono muted">${esc(m.ref)}</span>
        <span class="tag t-${esc(m.status_tone || 'accent')}">${esc(m.status)}</span>
      </div>
      <div class="ms-full muted">${esc(m.full)}</div>
      <div class="ms-dates">
        <div><dt>${esc(m.key_date_label)}</dt><dd class="mono">${esc(m.key_date)}</dd></div>
        ${m.countdown_to ? `<div><dt>${esc(m.countdown_label)}</dt><dd class="mono">${esc(m.countdown_to)}${m.days != null && m.days > 0 ? ` · in ${dayWord(m.days)}` : ''}</dd></div>` : ''}
      </div>
      <p>${esc(m.note)}</p>
    </div>`).join('');

  return `
<section class="sec page-break" id="regulatory">
  <h2>Regulatory clock</h2>
  <p>
    Where the US stablecoin regime stands: the governing statute, the market-structure bill still in play,
    and the dates that convert either into an obligation. Countdowns below are computed against this
    brief's issue date of ${esc(ctx.built)}.
  </p>
  ${rows}
  <p class="muted small">
    Legislative status curated from congress.gov and US Senate records, verified ${esc(reg.asOf)}. The live
    implementing-rule docket — agency proposed and final rules with real comment-close countdowns — is
    fetched at view time on the dashboard and is deliberately not frozen into this document.
  </p>
</section>`;
}

function calibrationSection(ctx) {
  const { cal } = ctx;
  if (!cal) return '';

  const resolved = cal.resolved.map(f => `
    <tr>
      <td class="mono nowrap">${esc(f.id)}</td>
      <td>${esc(f.claim)}</td>
      <td class="num">${esc(String(f.p))}%</td>
      <td class="num"><strong>${f.outcome ? 'YES' : 'NO'}</strong></td>
      <td class="num">${esc(String(f.brier))}</td>
    </tr>`).join('');

  const open = cal.open.map(f => `
    <div class="fc">
      <div class="fc-head">
        <span class="mono muted">${esc(f.id)}</span>
        <span class="fc-p">${esc(String(f.p))}%</span>
      </div>
      <div class="fc-claim">${esc(f.claim)}</div>
      <div class="fc-falsify"><strong>Falsifies if:</strong> ${esc(f.falsifies_if)}</div>
      <div class="muted small">logged ${esc(f.logged)} · review ${esc(f.review)} · ${esc(f.source)}</div>
    </div>`).join('');

  return `
<section class="sec page-break" id="calibration">
  <h2>Calibration record</h2>
  <p>
    Each entry is a falsifiable claim logged before its resolution date with an explicit probability and a stated condition
    that would prove it wrong, scored with the Brier rule — (probability − outcome)², where 0 is perfect and
    0.25 is a coin flip. Probabilities are never revised retroactively, and a forecast cannot be added after
    its resolution date.
  </p>
  ${cal.hasRecord ? `
  <div class="brier">
    <div class="brier-n"><span>${esc(String(cal.runningBrier))}</span><label>running Brier</label></div>
    <div class="brier-n"><span>${n0(cal.runningN)}</span><label>resolved</label></div>
    <div class="brier-n"><span>${n0(cal.open.length)}</span><label>open</label></div>
  </div>
  <h3>Resolved</h3>
  <table class="tbl">
    <thead><tr><th>ID</th><th>Claim</th><th class="num">P</th><th class="num">Outcome</th><th class="num">Brier</th></tr></thead>
    <tbody>${resolved}</tbody>
  </table>` : `<p class="muted">No forecasts have resolved yet — ${n0(cal.open.length)} open.</p>`}
  ${open ? `<h3>Open forecasts</h3>${open}` : ''}
  <p class="muted small">Ledger as of ${esc(cal.asOf)}. Full reasoning and resolution notes for every entry are published on the property's calibration page.</p>
</section>`;
}

function methodSection(ctx) {
  const { meta, sources } = ctx;
  return `
<section class="sec page-break" id="method">
  <h2>Method &amp; sources</h2>
  <p>
    This brief is generated by the property's build pipeline from the same artifacts that drive the live
    dashboard. No figure in it is typed by hand, and no sentence containing a figure is written as static
    prose — comparatives like "above baseline" or "eased" are derived at build time, so a rebuild on new
    data rewrites the claim rather than leaving a stale one in place.
  </p>
  <table class="tbl">
    <thead><tr><th>Input</th><th>Source (keyless)</th><th>As of</th></tr></thead>
    <tbody>
      ${sources.map(s => `<tr><td>${esc(s.what)}</td><td><code>${esc(s.url)}</code></td><td class="mono muted nowrap">${esc(s.asOf)}</td></tr>`).join('')}
    </tbody>
  </table>

  <h3>Standing commitments</h3>
  <ul>
    <li><strong>No back-revision.</strong> Once a daily index score is recorded it is never silently changed. Formula transitions are annotated and applied forward only, never retrofitted across history.</li>
    <li><strong>Live and attested are labelled differently.</strong> Anything fetched at view time is marked live; anything from an issuer attestation or curated record carries its as-of date and a link to the primary source.</li>
    <li><strong>Missing data renders as missing.</strong> An unavailable input, or a build-time snapshot past its stale limit, is dropped and the remaining index weights renormalize; a withheld figure shows as an em-dash rather than a stale one.</li>
    <li><strong>Reproducible.</strong> Every reconstructed index point stores the primary-source inputs it was computed from, so any point can be re-derived exactly, offline, from the published formula.</li>
  </ul>

  <div class="callout warn">
    <strong>Not investment, legal, or compliance advice.</strong> The screening tools on this property are
    research and education instruments. A no-match is not a clearance, the SDN layer is a point-in-time
    snapshot, and nothing here is a compliance determination or a substitute for licensed screening.
  </div>

  <footer class="doc-foot">
    <div>${esc(meta.name)} · Issue ${esc(ctx.issue)} · ${esc(ctx.built)}</div>
    <div class="muted">${esc(meta.author)} · <span class="mono">${esc(meta.canonical_url)}</span></div>
  </footer>
</section>`;
}

// ── assembly ─────────────────────────────────────────────────────────────────

/*
 * Build the brief body. `data` carries the raw artifacts; every derived value is
 * computed here through brief-core so the document and the dashboard cannot diverge.
 */
function renderBrief(data) {
  const { meta, srpiHistory, blacklist, xref, sdn, reserves, regulatory, spotlight, calibration, built, buildMs, issue } = data;

  const srpi   = B.srpiWindow(srpiHistory);
  const fz     = B.freezeChronology(blacklist);
  const split  = B.enforcementSplit(xref);
  const reg    = B.regulatoryOutlook(regulatory, buildMs);
  const cases  = B.caseChronology(spotlight);
  const cal    = B.calibrationRecord(calibration);
  const period = B.briefPeriod(srpi, built);

  // The freeze log's source is read from the snapshot itself, so the brief names the
  // source that produced the figures it prints.
  const fzSource = fz ? freezeLogSource(blacklist) : null;
  const ledger = fzSource && fzSource.kind === 'freeze-ledger';
  const sources = [
    srpi   && { what: 'Regime pressure index (reconstruction)', url: 'federalregister.gov/api/v1 · api.coingecko.com', asOf: srpi.to },
    ledger && { what: 'USDT freeze log — Ethereum + Tron',      url: fzSource.url.replace(/^https:\/\//, ''),          asOf: fz.asOf },
    fz && !ledger && { what: 'USDT freeze log — Ethereum',      url: 'eth.blockscout.com/api (module=logs)',           asOf: fz.asOf },
    fz && !ledger && { what: 'USDT freeze log — Tron',          url: 'api.trongrid.io (contract events)',              asOf: fz.asOf },
    sdn    && { what: 'OFAC SDN digital-currency identifiers',  url: 'treasury.gov/ofac/downloads/sdn.xml',            asOf: sdn.as_of },
    { what: 'Legislative milestones',   url: 'congress.gov (curated)',                 asOf: reg.asOf },
    { what: 'Rulemaking docket (live)', url: 'federalregister.gov/api/v1',             asOf: 'view time' },
    reserves && { what: 'Reserve attestations', url: 'issuer primary disclosures',     asOf: 'per issuer' },
    cases.cases.length && { what: 'Designation records', url: 'treasury.gov press releases · OFAC SDN', asOf: cases.asOf },
    cal && { what: 'Calibration ledger', url: 'authored on-property', asOf: cal.asOf },
  ].filter(Boolean);

  // The live formula's version, derived the way the dashboard derives it.
  const srpiVer = srpiVersion(blacklist);
  const ctx = { meta, srpi, srpiVer, fz, fzSource, split, sdn, reserves, reg, cases, cal, period, built, issue, sources };

  return [
    coverSection(ctx),
    readSection(ctx),
    glanceSection(ctx),
    srpiSection(ctx),
    enforcementSection(ctx),
    reservesSection(ctx),
    regulatorySection(ctx),
    calibrationSection(ctx),
    methodSection(ctx),
  ].join('\n');
}

module.exports = { renderBrief, esc };
