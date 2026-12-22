// Charts. Each takes the width it is given and draws every value it is passed.
// Bars start at zero, days with no freezes stay visible, and scales are stated beside the chart.
const F = require('./lib/format.js');
const { useState, useEffect, useLayoutEffect, useRef } = React;

const C = { blue: '#6ea8ff', deep: '#35588f', amber: '#ffb340', violet: '#bf9bff', off: '#434b59', dim: '#3b4250', line: '#414856', ink: '#20242c', band: '#353b47' };

// Measures its box and redraws when the width changes.
function Fit({ className, render }) {
  const ref = useRef(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current, read = () => setW(Math.floor(el.clientWidth));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <div ref={ref} className={className}>{w > 20 ? render(w) : null}</div>;
}

// Makes an SVG group behave as a button.
const press = (label, fn) => ({
  role: 'button', tabIndex: 0, 'aria-label': label, className: 'hit',
  onClick: e => fn(e.currentTarget),
  onKeyDown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(e.currentTarget); } },
});

function Tip({ x, y, text, W }) {
  const w = text.length * 7.7 + 18, X = Math.max(0, Math.min(W - w, x - w / 2));
  return <g pointerEvents="none"><rect x={X} y={y} width={w} height="26" rx="5" fill="#fff" /><text x={X + 9} y={y + 18} className="tip">{text}</text></g>;
}

const MOVE = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
const tallest = S => S.reduce((a, x, i) => (x.n > S[a].n ? i : a), 0);
const dayLabel = 'Addresses frozen each day for a year. Use the arrow keys to move between days and Enter for details.';

// A flat bar for each day of the year, with the detected bursts shaded.
function YearChart({ W, S, bursts, onDay }) {
  const [sel, setSel] = useState(() => tallest(S));
  const H = W < 600 ? 300 : 390, l = 34, t = 54, b = H - 28, dw = (W - l) / S.length;
  const max = Math.max(1, ...S.map(s => s.n)), Y = n => (b - t) * n / max, at = d => S.findIndex(s => s.date === d);
  const step = max > 120 ? 50 : max > 40 ? 20 : 10, ticks = [];
  for (let v = 0; v <= max; v += step) ticks.push(v);
  let last = -99;
  const months = S.map((d, i) => ({ d, x: l + i * dw })).filter(({ d, x }) => d.date.endsWith('-01') && x - last > 44 && (last = x, true));
  const pick = e => { const i = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - l) / dw); return S[i] ? i : -1; };
  const s = S[sel], x = l + (sel + 0.5) * dw;
  return (
    <svg className="day" tabIndex="0" role="img" aria-label={dayLabel} width={W} height={H}
      onPointerMove={e => { const i = pick(e); if (i >= 0 && i !== sel) setSel(i); }}
      onClick={e => { const i = pick(e); if (i >= 0) { setSel(i); onDay(S[i].date, e.currentTarget); } }}
      onKeyDown={e => {
        if (MOVE[e.key]) { e.preventDefault(); setSel(Math.max(0, Math.min(S.length - 1, sel + MOVE[e.key]))); }
        else if (e.key === 'Enter') onDay(s.date, e.currentTarget);
      }}>
      {bursts.map(q => { const a = l + at(q.start) * dw, z = l + (at(q.end) + 1) * dw; return <rect key={q.start} x={a - 1.5} y={t} width={Math.max(4, z - a + 3)} height={b - t} fill={C.band} />; })}
      {ticks.map(v => <g key={v}><path d={`M${l} ${b - Y(v)}H${W}`} stroke={C.line} /><text x="0" y={b - Y(v) + 5}>{v}</text></g>)}
      {S.map((d, i) => {
        const q = { x: l + i * dw, width: Math.max(0.8, dw - 0.5) };
        return <g key={d.date}>{d.n > 0 && <rect {...q} y={b - Y(d.n)} height={Y(d.n)} fill={i === sel ? '#fff' : C.blue} />}{d.sdn > 0 && <rect {...q} y={b - Y(d.sdn)} height={Y(d.sdn)} fill={C.amber} />}</g>;
      })}
      {months.map(m => <text key={m.d.date} x={m.x} y={H - 6}>{F.ym(m.d.date.slice(0, 7))}</text>)}
      <Tip x={x} y={Math.max(0, b - Y(s.n) - 34)} text={`${F.dt(s.date, true)}: ${s.n}`} W={W} />
    </svg>
  );
}

function MonthChart({ W, months, avg, onMonth }) {
  const H = W < 600 ? 250 : 310, t = 26, b = H - 26, max = Math.max(1, ...months.map(m => m.n)), w = W / months.length, Y = n => (b - t) * n / max, tight = w < 26;
  return (
    <svg width={W} height={H} role="group" aria-label="Sanctions notices by month">
      {months.map((m, i) => {
        const x = i * w, part = i === 0 || i === months.length - 1, bar = { x: x + w * 0.12, width: w * 0.76 };
        return (
          <g key={m.k} {...press(`${F.ym(m.k, true)}: ${m.n} notices, ${m.c} mention digital currency`, el => onMonth(m.k, el))}>
            <rect x={x} y={t} width={w} height={b - t} fill="transparent" />
            <rect {...bar} y={b - Y(m.n)} height={Y(m.n)} fill={C.blue} opacity={part ? 0.5 : 1} />
            {m.c > 0 && <rect {...bar} y={b - Y(m.c)} height={Y(m.c)} fill={C.violet} />}
            {(!tight || m.n === max) && <text x={x + w / 2} y={b - Y(m.n) - 7} textAnchor="middle" className={m.n === max ? 'hi' : undefined}>{m.n}</text>}
            {i % (tight ? 4 : 2) === 0 && <text x={x + w * 0.12} y={H - 5}>{F.ym(m.k)}{m.k.endsWith('-01') || i === 0 ? ` ${m.k.slice(2, 4)}` : ''}</text>}
          </g>
        );
      })}
      <path d={`M0 ${b - Y(avg)}H${W}`} stroke="#fff" strokeDasharray="3 5" opacity=".65" pointerEvents="none" />
    </svg>
  );
}

// One square per sanctioned address: frozen in the past year, within reach, or out of reach.
function Squares({ W, r }) {
  const s = W < 420 ? 7 : W < 700 ? 8 : 10, g = 2, cols = Math.floor((W + g) / (s + g)), n = r.addresses;
  const path = (from, to) => { let d = ''; for (let i = from; i < to; i++) d += `M${(i % cols) * (s + g)} ${Math.floor(i / cols) * (s + g)}h${s}v${s}h-${s}z`; return d; };
  return (
    <svg width={W} height={Math.ceil(n / cols) * (s + g)} aria-hidden="true">
      <path d={path(0, r.in_freeze_log)} fill={C.blue} /><path d={path(r.in_freeze_log, r.freezable)} fill={C.deep} /><path d={path(r.freezable, n)} fill={C.dim} />
    </svg>
  );
}

// 30 daily prices on a fixed scale of 1% either side of $1. Beyond it, the line runs along the edge.
function Trend({ W, v, sym }) {
  const H = 54, X = i => 4 + i / (v.length - 1) * (W - 10), Y = p => H / 2 - Math.max(-1, Math.min(1, F.offPct(p))) * (H / 2 - 3);
  return (
    <svg width={W} height={H} role="img" aria-label={`${sym}, past 30 days: low $${Math.min(...v).toFixed(4)}, high $${Math.max(...v).toFixed(4)}`}>
      <rect width={W} height={H} fill="#282d37" /><path d={`M0 ${H / 2}H${W}`} stroke="#7b8598" strokeDasharray="2 4" />
      <polyline fill="none" stroke={C.blue} strokeWidth="2" strokeLinejoin="round" points={v.map((p, i) => `${X(i)},${Y(p)}`).join(' ')} />
      <circle cx={X(v.length - 1)} cy={Y(v[v.length - 1])} r="3.5" fill="#fff" />
    </svg>
  );
}

// Proposals as bars (open for comment), final rules and effective dates as diamonds.
function Timeline({ W, from, rules, onOpen }) {
  const now = Date.now(), today = new Date(now).toISOString().slice(0, 10), T = d => Date.parse(`${d}T00:00:00Z`);
  const lastDate = rules.ahead.length ? rules.ahead[rules.ahead.length - 1].date : today;
  const t0 = T(from), t1 = T(lastDate) + 20 * 864e5, X = d => (T(d) - t0) / (t1 - t0) * W;
  const rows = [
    ...rules.rules.filter(r => (r.closes || r.date) >= from).map(r => (r.final || !r.closes
      ? { a: r.date, z: null, open: ['rule', r.id], t: `${r.ag} ${r.kind}, ${F.dt(r.date, true)}` }
      : { a: r.date, z: r.closes, live: r.open, open: ['rule', r.id], t: `${r.ag} ${r.kind}, comments ${r.open ? 'close' : 'closed'} ${F.dt(r.closes, true)}` })),
    ...rules.milestones.filter(m => m.countdown_to && m.countdown_to >= from).map(m => ({ a: m.countdown_to, z: null, live: m.countdown_to > today, open: ['bill', m.id], t: `${m.title} ${m.countdown_to > today ? 'takes' : 'took'} effect ${F.dt(m.countdown_to, true)}` })),
    ...rules.milestones.filter(m => !m.countdown_to && m.key_date >= from).map(m => ({ a: m.key_date, z: null, open: ['bill', m.id], t: `${m.title}: ${m.status.toLowerCase()}, ${F.dt(m.key_date, true)}` })),
  ].sort((p, q) => p.a.localeCompare(q.a));
  const R = 40, H = rows.length * R + 54, months = [];
  for (let d = new Date(`${from.slice(0, 7)}-01T00:00:00Z`); d < t1; d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.toISOString().slice(0, 10));
  const every = Math.max(1, Math.ceil(months.length * 38 / W)), tx = X(today);
  return (
    <svg width={W} height={H} role="group" aria-label="Rules timeline">
      {months.map((k, i) => { const x = X(k); return x >= 0 && <g key={k}><path d={`M${x} 24V${H}`} stroke="#343a46" />{x < W - 32 && i % every === 0 && <text x={x + 5} y="16">{F.ym(k.slice(0, 7))}</text>}</g>; })}
      <path d={`M${tx} 24V${H}`} stroke="#fff" strokeWidth="1.5" />
      {rows.map((e, i) => {
        const y = 36 + i * R, c = e.live ? C.amber : e.z ? '#59719c' : C.blue, x = Math.max(0, X(e.a)), lx = Math.max(0, Math.min(W - e.t.length * 7.1, x));
        return (
          <g key={e.open.join('-')} {...press(e.t, el => onOpen(e.open[0], e.open[1], el))}>
            <rect x="0" y={y} width={W} height={R - 2} fill="transparent" />
            <text x={lx} y={y + 13} className={e.live ? 'halo hi' : 'halo'}>{e.t}</text>
            {e.z ? <rect x={x} y={y + 20} width={Math.max(5, X(e.z) - x)} height="9" rx="2" fill={c} /> : <path d={`M${x + 7} ${y + 17}l7 7-7 7-7-7z`} fill={c} />}
          </g>
        );
      })}
      <Tip x={tx} y={H - 26} text="Today" W={W} />
    </svg>
  );
}

// The score's 90-day line. Rebuilt points and points recorded live are drawn differently.
function History({ W, points }) {
  const H = 220, l = 34, t = 12, b = H - 28, T = d => Date.parse(`${d}T00:00:00Z`), t0 = T(points[0].d), t1 = Math.max(t0 + 864e5, T(points[points.length - 1].d));
  const X = d => l + (T(d) - t0) / (t1 - t0) * (W - l - 8), Y = v => b - (b - t) * v / 100;
  const old = points.filter(p => p.recon), live = points.filter(p => !p.recon);
  return (
    <svg width={W} height={H} role="img" aria-label={`90-day history, from ${points[0].v} on ${F.dt(points[0].d)} to ${points[points.length - 1].v} on ${F.dt(points[points.length - 1].d)}`}>
      {[0, 25, 50, 75, 100].map(v => <g key={v}><path d={`M${l} ${Y(v)}H${W}`} stroke={C.line} /><text x="0" y={Y(v) + 5}>{v}</text></g>)}
      <polyline fill="none" stroke="#8b96a9" strokeWidth="2" strokeDasharray="5 4" points={old.map(p => `${X(p.d)},${Y(p.v)}`).join(' ')} />
      {live.map(p => <circle key={p.d} cx={X(p.d)} cy={Y(p.v)} r="4" fill={C.blue} />)}
      <text x={l} y={H - 6}>{F.dt(points[0].d, true)}</text><text x={W - 2} y={H - 6} textAnchor="end">{F.dt(points[points.length - 1].d, true)}</text>
    </svg>
  );
}

// ── The 3D calendar ──────────────────────────────────────────────────────────
// One column per day, weeks across and weekdays deep. Drag turns it; the flat chart in
// Freezes shows the same numbers with an axis.
function calendar(canvas, S, onDay) {
  const lead = (new Date(`${S[0].date}T00:00:00Z`).getUTCDay() + 6) % 7;
  const cells = S.map((s, i) => ({ s, i, w: Math.floor((i + lead) / 7), d: (i + lead) % 7 }));
  const weeks = cells[cells.length - 1].w + 1, max = Math.max(1, ...S.map(s => s.n)), tilt = 0.5;
  let sel = tallest(S), yaw = -0.62, shapes = [], down = null;

  function draw() {
    const W = canvas.clientWidth, h = canvas.clientHeight, r = Math.min(2, devicePixelRatio || 1);
    if (!W || !h) return;
    canvas.width = W * r; canvas.height = h * r;
    const x = canvas.getContext('2d');
    x.setTransform(r, 0, 0, r, 0, 0);
    const cs = Math.cos(yaw), sn = Math.sin(yaw), gz = 2.6, deep = Math.abs(sn) * weeks + Math.abs(cs) * 7 * gz;
    const u = Math.min((W - 60) / (Math.abs(cs) * weeks + Math.abs(sn) * 7 * gz), (h * 0.66) / (deep * tilt));
    const cy = h - 30 - deep * u * tilt / 2;
    const base = k => cy + ((k.w + 0.5 - weeks / 2) * u * sn + (k.d + 0.5 - 3.5) * gz * u * cs) * tilt;
    // The tallest columns must stay inside the canvas, so they set the height scale.
    const hz = Math.max(40, Math.min(300, ...cells.filter(k => k.s.n > max * 0.2).map(k => (base(k) - 42) * max / k.s.n)));
    const P = (a, b, z) => { const X = (a - weeks / 2) * u, Y = (b - 3.5) * gz * u; return [W / 2 + X * cs - Y * sn, cy + (X * sn + Y * cs) * tilt - z / max * hz]; };
    const poly = (p, f) => { x.fillStyle = f; x.beginPath(); p.forEach((q, i) => (i ? x.lineTo(q[0], q[1]) : x.moveTo(q[0], q[1]))); x.closePath(); x.fill(); };
    poly([P(-0.4, -0.3, 0), P(weeks + 0.4, -0.3, 0), P(weeks + 0.4, 7.3, 0), P(-0.4, 7.3, 0)], '#2b313c');
    x.font = '500 13.5px "IBM Plex Sans", sans-serif'; x.fillStyle = '#b6bdc9';
    let last = -99;
    cells.forEach(k => { if (k.s.date.endsWith('-01')) { const q = P(k.w, 8.4, 0); if (q[0] - last > 38) { x.fillText(F.ym(k.s.date.slice(0, 7)), q[0] - 8, q[1] + 8); last = q[0]; } } });
    shapes = [];
    const depth = k => (k.w - weeks / 2) * sn + (k.d - 3.5) * gz * cs;
    for (const k of [...cells].sort((a, b) => depth(a) - depth(b))) {
      const a0 = k.w + 0.13, a1 = k.w + 0.87, b0 = k.d + 0.08, b1 = k.d + 0.92, on = k.i === sel, side = sn > 0 ? a1 : a0;
      const box = (z0, z1, c) => {
        const front = [P(a0, b1, z0), P(a1, b1, z0), P(a1, b1, z1), P(a0, b1, z1)], edge = [P(side, b0, z0), P(side, b1, z0), P(side, b1, z1), P(side, b0, z1)], top = [P(a0, b0, z1), P(a1, b0, z1), P(a1, b1, z1), P(a0, b1, z1)];
        poly(edge, c[2]); poly(front, c[1]); poly(top, c[0]);
        return [front, edge, top];
      };
      const n = k.s.n, q = k.s.sdn;
      if (!n) { const f = [P(a0, b0, 0), P(a1, b0, 0), P(a1, b1, 0), P(a0, b1, 0)]; poly(f, on ? '#fff' : '#3a4250'); shapes.push([k.i, [f]]); continue; }
      let f = [];
      if (q) f = box(0, q, ['#ffd38a', '#ffb340', '#c98420']);
      if (n > q) f = f.concat(box(q, n, on ? ['#fff', '#dfe6f2', '#b7c3d6'] : ['#9cc4ff', '#5b93e8', '#3b6cb8']));
      shapes.push([k.i, f]);
    }
    const s = cells[sel], q = P(s.w + 0.5, s.d + 0.5, s.s.n), text = `${F.dt(s.s.date, true)}: ${s.s.n} frozen`;
    x.font = '600 15px "IBM Plex Sans", sans-serif';
    const tw = x.measureText(text).width + 18, lx = Math.max(2, Math.min(W - tw - 2, q[0] - tw / 2)), ly = Math.max(2, q[1] - 38);
    x.fillStyle = '#fff'; x.fillRect(lx, ly, tw, 27); x.fillStyle = C.ink; x.fillText(text, lx + 9, ly + 19);
  }
  const inside = (p, X, Y) => { let r = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) { const [a, b] = p[i], [c, d] = p[j]; if ((b > Y) !== (d > Y) && X < (c - a) * (Y - b) / (d - b) + a) r = !r; } return r; };
  const at = e => { for (let i = shapes.length - 1; i >= 0; i--) if (shapes[i][1].some(p => inside(p, e.offsetX, e.offsetY))) return shapes[i][0]; return -1; };
  const on = {
    pointerdown: e => { down = { x: e.clientX, yaw, moved: false }; canvas.setPointerCapture(e.pointerId); },
    pointermove: e => {
      if (!down) { const i = e.pointerType === 'mouse' ? at(e) : -1; if (i >= 0 && i !== sel) { sel = i; draw(); } return; }
      const d = e.clientX - down.x;
      if (Math.abs(d) > 4) { down.moved = true; yaw = Math.max(-1.2, Math.min(1.2, down.yaw + d * 0.005)); draw(); }
    },
    pointerup: e => { if (down && !down.moved) { const i = at(e); if (i >= 0) { sel = i; draw(); onDay(S[i].date, canvas); } } down = null; },
    pointercancel: () => { down = null; },
    keydown: e => {
      if (MOVE[e.key]) { e.preventDefault(); sel = Math.max(0, Math.min(S.length - 1, sel + MOVE[e.key])); draw(); }
      else if (e.key === 'Enter') onDay(S[sel].date, canvas);
    },
  };
  Object.entries(on).forEach(([k, f]) => canvas.addEventListener(k, f));
  const ro = new ResizeObserver(draw);
  ro.observe(canvas);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(draw);
  draw();
  return () => { ro.disconnect(); Object.entries(on).forEach(([k, f]) => canvas.removeEventListener(k, f)); };
}

function Calendar({ S, onDay }) {
  const ref = useRef(null), cb = useRef(onDay);
  cb.current = onDay;
  useEffect(() => calendar(ref.current, S, (d, el) => cb.current(d, el)), [S]);
  return <canvas ref={ref} id="city" tabIndex="0" role="img" aria-label={dayLabel.replace('for a year', 'for a year, as a 3D calendar')} />;
}

module.exports = { C, Fit, YearChart, MonthChart, Squares, Trend, Timeline, History, Calendar };
