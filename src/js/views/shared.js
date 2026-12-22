// Blocks more than one view uses. `m` is the page model built in app.js on every render;
// `open(type, id, element)` opens the side panel.
const F = require('../lib/format.js');
const { FAMILY_LABEL } = require('../lib/constants.js');
const M = require('../model.js');
const { C, Fit, MonthChart, Squares, Trend } = require('../charts.js');
const { useEffect, useRef } = React;

const Ext = ({ href, children, ...p }) => <a href={href} target="_blank" rel="noopener noreferrer" {...p}>{children}</a>;

function Section({ id, title, sub, children, prose }) {
  return <section className={`sec${prose ? ' prose' : ''}`} id={`s-${id}`}><h2>{title}</h2>{sub && <p className="sub">{sub}</p>}{children}</section>;
}
const Source = ({ children, go, label }) => <div className="foot"><span>{children}</span>{go && <a className="more" href={`#${go}`}>{label}</a>}</div>;

// Where a live block gets its figures, and when. A failed refresh says so and keeps the time
// of the reading on screen.
function LiveSource({ m, name, at, status, go, label }) {
  return <Source go={go} label={label}>Source: {name}{at ? `, ${F.clock(at)}` : ''}{status === 'stale' ? '. The latest refresh failed, so this is the last reading.' : ''}{status === 'stale' && <> <button className="link" onClick={m.refresh}>Try again</button></>}</Source>;
}
const freezeSource = m => `Source: Tether’s on-chain freeze events on Ethereum and Tron, to ${m.fz.to}`;
const listSource = m => `Source: US sanctions list of ${F.dt(m.screening.as_of)} and the freeze log to ${m.fz.to}`;

// Loading, or a source that did not answer. Never an old figure without its date.
function Waiting({ m, name, failed, what }) {
  return failed
    ? <div className="viz wait"><p>{name} didn’t respond, so {what} can’t be shown right now. <button className="link" onClick={m.refresh}>Try again</button></p></div>
    : <div className="viz wait" role="status"><p>Loading {what} from {name}…</p></div>;
}
const Missing = ({ what }) => <div className="viz wait"><p>This build has no {what}, so nothing is shown here.</p></div>;

const Key = ({ color, children }) => <span><i style={{ background: color }} />{children}</span>;
const FreezeLegend = () => <div className="legend"><Key color={C.blue}>Addresses frozen</Key><Key color={C.amber}>On the US sanctions list</Key></div>;

function Reach({ m, open }) {
  return (
    <div className="viz">
      <div className="legend gap"><Key color={C.blue}>Frozen in the past year</Key><Key color={C.deep}>Could be frozen</Key><Key color={C.dim}>Out of reach, on another chain</Key></div>
      {m.fz.reach.map(r => (
        <button className="fam" key={r.family} onClick={e => open('family', r.family, e.currentTarget)}>
          <span><strong>{FAMILY_LABEL[r.family] || r.family}</strong><small>{r.freezable} of {r.addresses} within reach</small></span>
          <Fit className="sq" render={w => <Squares W={w} r={r} />} />
          <span className="pct">{Math.round(r.freezable_pct)}%</span>
        </button>
      ))}
    </div>
  );
}

function Pegs({ m, open }) {
  const ref = useRef(null);
  // The 30-day lines are six more requests, so they load when the block is near the screen.
  useEffect(() => {
    if (!ref.current) return undefined;
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { io.disconnect(); m.loadTrends(); } }, { rootMargin: '400px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, []);
  return (
    <div className="viz" ref={ref}>
      <p className="sub ph">Lines show the past 30 days, on a scale of 1% either side of $1.</p>
      <div className="coin hd"><span>Coin</span><span>Past 30 days, on a scale of 1% either side of $1</span><span>Now</span><span>Market cap</span></div>
      {m.pegs.pegs.map(p => {
        const h = m.trends[p.id];
        return (
          <button className="coin" key={p.id} onClick={e => open('coin', p.sym, e.currentTarget)}>
            <span><strong>{p.sym}</strong><small>{p.issuer}</small></span>
            {h && h.prices ? <Fit render={w => <Trend W={w} v={h.prices} sym={p.sym} />} /> : <span className="blank">{h && h.failed ? 'The 30-day line didn’t load' : 'Loading 30 days'}</span>}
            <span><strong>${p.price.toFixed(4)}</strong><small className={Math.abs(F.offPct(p.price)) > 0.5 ? 'warn' : undefined}>{F.offText(p.price)}</small></span>
            <span className="cap"><strong>{p.mcap ? F.usd(p.mcap) : 'Unknown'}</strong><i style={{ width: `${(p.mcap || 0) / m.pegs.max * 100}%` }} /></span>
          </button>
        );
      })}
      {m.pegs.missing > 0 && <p className="sub">{F.Word(m.pegs.missing)} tracked {m.pegs.missing === 1 ? 'coin has' : 'coins have'} no current price from CoinGecko.</p>}
    </div>
  );
}
const pegHead = m => (m.pegs ? m.pegs.head : 'Six stablecoins, measured against $1');

function Months({ m, open }) {
  const { months, avg } = m.notices;
  return (
    <div className="viz">
      <div className="legend gap"><Key color={C.blue}>Sanctions notices</Key>{m.notices.cryptoKnown !== false && <Key color={C.violet}>Mention digital currency</Key>}<span><i className="dash" />Average month: {F.nf(avg, 1)}</span></div>
      <Fit render={w => <MonthChart W={w} months={months} avg={avg} onMonth={(k, el) => open('month', k, el)} />} />
      <p className="sub small">{F.ym(months[0].k, true)} and {F.ym(months[months.length - 1].k, true)} are part months. Select a month to read its notices.</p>
    </div>
  );
}
const noticeHead = m => (m.notices ? m.notices.head : 'How often the US adds sanctions');

function Pressure({ m }) {
  const p = m.pressure;
  if (!p) {
    return m.status.coingecko === 'fail' || m.status.federalregister === 'fail'
      ? <div className="viz wait"><p>The score needs live prices and sanctions notices, and at least one of them didn’t load. <button className="link" onClick={m.refresh}>Try again</button></p></div>
      : <div className="viz wait" role="status"><p>Working out the score…</p></div>;
  }
  return (
    <div className="viz">
      <div className="score"><b className="big">{p.score}</b><span>out of 100, {p.band}</span></div>
      <div className="slots" role="img" aria-label={p.parts.map(x => `${x.name} ${x.score == null ? 'left out' : `${x.score} of 100`}, weight ${x.weight}%`).join('; ')}>
        {p.parts.map(x => <div key={x.key} className={x.score == null ? 'out' : undefined}><i style={{ width: `${x.score || 0}%` }} /></div>)}
      </div>
      <div className="meas">
        {p.parts.map(x => <a key={x.key} href={`#${x.go}`}><strong>{x.name}{x.score == null ? '' : `: ${x.score}`}</strong><small>{x.text}. Counts for {x.weight}%.</small></a>)}
      </div>
      <p className="sub small">{m.live}</p>
    </div>
  );
}

// A list row that opens the panel, and one that opens a notice.
const Notice = ({ n }) => <li><Ext className="row" href={n.url}><time>{F.dt(n.date)}</time><span>{n.title}</span></Ext></li>;
const RuleRow = ({ r, open }) => <li><button className="row" onClick={e => open('rule', r.id, e.currentTarget)}><time>{F.dt(r.date)}</time><span><strong>{r.ag} {r.kind}</strong><small>{r.title}</small></span></button></li>;
const BurstRow = ({ b, open }) => <li><button className={`row b${b.attribution_kind === 'observed' ? ' linked' : ''}`} onClick={e => open('burst', b.start, e.currentTarget)}><b>{b.n}</b><span>{F.span(b)}</span><small>{M.burstText(b)}</small></button></li>;

module.exports = { Ext, Section, Source, LiveSource, freezeSource, listSource, Waiting, Missing, Key, FreezeLegend, Reach, Pegs, pegHead, Months, noticeHead, Pressure, Notice, RuleRow, BurstRow };
