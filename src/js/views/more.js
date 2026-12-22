// Case files, the address check, the method page and the side panel.
const F = require('../lib/format.js');
const M = require('../model.js');
const { CHAIN_LABEL, FAMILY_LABEL } = require('../lib/constants.js');
const { Fit, History } = require('../charts.js');
const { Section, Source, Ext, Pressure } = require('./shared.js');
const { caseName } = require('./main.js');
const { useState, useEffect } = React;

const explorer = a => (a.chain === 'tron' ? `https://tronscan.org/#/address/${a.address}` : `https://mempool.space/address/${a.address}`);
const RESEARCH = 'A no-match here is not a clearance, and nothing on this page is a compliance determination or a substitute for licensed screening.';

// ── One case ─────────────────────────────────────────────────────────────────
function CaseFile({ m, id, api }) {
  const c = m.cases.find(x => x.id === id);
  const [held, setHeld] = useState({});
  useEffect(() => {
    if (!c) return undefined;
    let on = true;
    // One at a time: the public Tron node refuses bursts.
    (async () => {
      for (const a of c.addresses) {
        let v;
        try { v = await api.fetchOnchain(a); } catch (_) { v = { failed: true }; }
        if (!on) return;
        setHeld(h => ({ ...h, [a.address]: v }));
        if (a.chain === 'tron') await new Promise(r => setTimeout(r, 600));
      }
    })();
    return () => { on = false; };
  }, [id]);
  if (!c) return <section className="page"><h1>That case file doesn’t exist.</h1><p className="sub"><a href="#sanctions/cases">See all case files</a></p></section>;

  const tron = c.addresses[0].chain === 'tron', n = c.addresses.length, got = c.addresses.map(a => held[a.address]).filter(v => v && !v.failed);
  const total = F.sum(got.map(v => ({ v: tron ? v.balanceUsdt : v.receivedBtc })), 'v');
  const kind = c.address_total ? 'sampled' : 'listed';
  const head = got.length < n ? `The ${F.word(n)} ${kind} address${n === 1 ? '' : 'es'}`
    : tron ? (total < 1 ? `None of the ${F.word(n)} ${kind} addresses holds USDT now.` : `The ${F.word(n)} ${kind} addresses hold ${F.nf(total)} USDT now.`)
      : `${F.nf(total, 1)} bitcoin has passed through the ${n === 1 ? 'listed address' : `${F.word(n)} ${kind} addresses`}.`;
  const lag = m.screening && m.screening.xref && m.screening.xref.latency.cases.find(l => l.id === c.id);
  const early = lag ? lag.offsets_days.filter(o => o < 0) : [], late = lag ? lag.offsets_days.filter(o => o > 0) : [];
  const cell = (a, f) => { const v = held[a.address]; return !v ? 'Checking…' : v.failed ? 'Didn’t load' : f(v); };
  return <>
    <section className="page">
      <p><a href="#sanctions/cases">All case files</a></p>
      <h1 className="after">{caseName(c)}</h1>
      <p className="sub">{c.id === 'cbi-iran' ? 'Latest listing' : 'Sanctioned'} {F.dt(c.designated)}. {c.first}.</p>
      <div className="prose"><p>{c.summary}</p></div>
      <p className="sub">Written {F.dt(m.casesAsOf)} from the sources below. Programs: {c.program.replace(/ · /g, ', ')}.</p>
    </section>
    <Section id="addr" title={head} sub={c.address_note}>
      <div className="scroll"><table className="tbl">
        <thead><tr><th>Address</th><th>{tron ? 'USDT now' : 'Bitcoin now'}</th><th>{tron ? 'Account created' : 'Received in total'}</th>{c.addresses[0].listed && <th>Listed</th>}</tr></thead>
        <tbody>{c.addresses.map(a => (
          <tr key={a.address}><td className="addr"><a href={`#screen/${a.address}`}>{a.address}</a></td>
            <td>{cell(a, v => (tron ? F.nf(v.balanceUsdt, 2) : F.nf(v.balanceBtc, 4)))}</td>
            <td>{cell(a, v => (tron ? (v.firstSeen ? F.dt(v.firstSeen) : 'Unknown') : `${F.nf(v.receivedBtc, 2)} BTC`))}</td>
            {a.listed && <td>{F.dt(a.listed)}</td>}</tr>
        ))}</tbody>
      </table></div>
      {lag && <p className="sub">{lag.matched_in_log === lag.tron_addresses ? `All ${F.word(lag.tron_addresses)}` : `${F.Word(lag.matched_in_log)} of the ${F.word(lag.tron_addresses)}`} {kind} addresses appear in the freeze log.
        {early.length ? ` ${F.Word(early.length)} ${early.length === 1 ? 'was' : 'were'} frozen ${Math.min(...early) === -1 ? 'the day before' : `up to ${-Math.min(...early)} days before`} being listed.` : ''}
        {late.length ? ` ${F.Word(late.length)} ${late.length === 1 ? 'was' : 'were'} frozen after being listed.` : ` ${early.length ? 'The others were' : 'All were'} frozen on the day they were listed.`}</p>}
      <Source>Balances are read live from public block explorers: {c.addresses.slice(0, 1).map(a => <Ext key="x" href={explorer(a)}>{tron ? 'Tronscan' : 'mempool.space'}</Ext>)}</Source>
    </Section>
    <Section id="sources" title="Sources">
      <ul className="plain"><li><Ext href={c.source_url}>{c.source_label}</Ext></li>{(c.sources || []).map(s => <li key={s.url}><Ext href={s.url}>{s.label}</Ext></li>)}</ul>
    </Section>
  </>;
}

// ── Address check ────────────────────────────────────────────────────────────
const Layer = ({ name, children }) => <div className="layer"><strong>{name}</strong><div>{children}</div></div>;

function Check({ m, address, api }) {
  const [lists, setLists] = useState(null), [failed, setFailed] = useState(false), [r, setR] = useState(null);
  const load = () => { setFailed(false); api.loadScreening().then(setLists, () => { api.resetScreening(); setFailed(true); }); };
  useEffect(() => { if (m.screening) load(); }, []);
  useEffect(() => {
    if (!lists || !address) { setR(null); return undefined; }
    let on = true;
    setR(null);
    (async () => {
      const det = await api.detectAddress(address);
      // The list is matched by exact text as well, so an address OFAC lists still shows
      // when its format is one this page does not recognise.
      const sdn = (det.valid && lists.sdnByKey.get(`${det.chain}:${det.key}`)) || lists.sdnByAddr.get(det.key) || lists.sdnByAddr.get((det.key || '').toLowerCase()) || null;
      const res = { det, sdn, frozen: det.valid ? lists.freezeByKey.get(`${det.chain}:${det.key}`) || null : null, live: null, held: null };
      if (!on) return;
      setR({ ...res });
      if (!det.valid) return;
      const jobs = [];
      if (det.chain === 'evm' || det.chain === 'tron') jobs.push(api.fetchFreezeStatus(det.chain, det.key).then(v => { res.live = v; }, () => { res.live = { failed: true }; }));
      if (det.chain === 'btc' || det.chain === 'tron') jobs.push(api.fetchOnchain({ chain: det.chain, address: det.key }).then(v => { res.held = v; }, e => { res.held = { failed: true, none: /no on-chain record/.test(e.message) }; }));
      await Promise.all(jobs);
      if (on) setR({ ...res });
    })();
    return () => { on = false; };
  }, [lists, address]);

  if (!m.screening) return <section className="page"><h1>The address check isn’t available.</h1><p className="sub">This build has no sanctions list.</p></section>;
  if (failed) return <section className="page"><h1>The lists didn’t load.</h1><p className="sub">Nothing was checked. <button className="link" onClick={load}>Try again</button></p></section>;
  if (!address) {
    const log = lists && lists.demoLogOnly, both = lists && lists.demoBoth, btc = lists && lists.demoBtc;
    return (
      <section className="page">
        <h1>Check an address against two lists at once.</h1>
        <p className="sub">Paste an Ethereum, Tron, Bitcoin or Monero address in the box above. You’ll see whether it is on the US sanctions list, and whether Tether has frozen it. Or try a real example:</p>
        <div className="ex">{!lists ? <span className="dim">Loading the lists…</span> : <>
          {both && <a className="btn" href={`#screen/${both.a}`}>Sanctioned and frozen</a>}
          {log && <a className="btn" href={`#screen/${log.a}`}>Frozen, not sanctioned</a>}
          {btc && <a className="btn" href={`#screen/${btc.a}`}>Sanctioned, on Bitcoin</a>}</>}</div>
        <p className="sub after2">The lists are searched in your browser. To get an address’s current status, your browser asks public blockchain nodes about it.</p>
        <p className="sub">For research and education. {RESEARCH}</p>
      </section>
    );
  }
  if (!r) return <section className="page"><h1>Checking…</h1><p className="sub addr">{address}</p></section>;
  const { det, sdn, frozen, live, held } = r;
  if (!det.valid && !sdn) return <section className="page"><h1>That doesn’t look like a full address.</h1><p className="sub addr">{address}</p><p className="sub">{det.reason} Ethereum addresses start with 0x, Tron with T, and Bitcoin with 1, 3 or bc1. It isn’t on the US sanctions list as typed.</p></section>;

  const can = det.chain === 'evm' || det.chain === 'tron', now = live && !live.failed ? live.frozen : null, chain = CHAIN_LABEL[det.valid ? det.chain : 'other'];
  // The contract's own answer outranks the log, which misses old freezes and removals.
  const isFrozen = now == null ? !!frozen : now;
  const verdict = sdn && isFrozen ? 'On the US sanctions list, and frozen by Tether.' : sdn ? 'On the US sanctions list.' : isFrozen ? 'Frozen by Tether, and not on the US sanctions list.' : 'Not found on either list.';
  return (
    <section className="page">
      <h1>{verdict}</h1>
      <p className="sub addr">{det.valid ? `${chain} address ` : ''}{det.display || det.key}</p>
      {det.note && <p className="sub">{det.note}</p>}
      <div className="viz">
        <Layer name="US sanctions list">
          {sdn ? sdn.matches.map(x => <div key={x.uid}><p><Ext href={`https://sanctionssearch.ofac.treas.gov/Details.aspx?id=${x.uid}`}>{F.who(x.name)}</Ext></p><p className="dim">{x.programs.join(', ')}</p></div>) : <p>Not listed.</p>}
          <p className="dim">List of {F.dt(m.screening.as_of)}. Later additions won’t show.</p>
        </Layer>
        <Layer name="Frozen right now">
          {!can ? <p>{det.valid ? `No issuer can freeze ${chain} addresses.` : 'Not checked: this address format isn’t supported.'}</p>
            : !live ? <p>Asking the USDT contract…</p> : live.failed ? <p>The live check didn’t respond. The freeze log below still applies.</p>
              : <><p>{now ? 'Yes. The USDT contract has this address frozen.' : 'No. The USDT contract does not have this address frozen.'}</p><p className="dim">Checked {F.clock(live.updated)}.</p></>}
        </Layer>
        {can && <Layer name="Tether freeze log">
          <p>{frozen ? `Frozen ${F.dt(frozen)}.` : 'No freeze in the past year.'}</p>
          <p className="dim">Covers {F.dt(m.fz.S[0].date)} to {m.fz.to}. It doesn’t show older freezes, or freezes later lifted.</p>
        </Layer>}
        {(det.chain === 'btc' || det.chain === 'tron') && det.valid && <Layer name="Balance">
          {!held ? <p>Checking…</p> : held.none ? <p>The blockchain has no record of this address.</p> : held.failed ? <p>The balance didn’t load.</p>
            : <p>{det.chain === 'tron' ? `${F.nf(held.balanceUsdt, 2)} USDT${held.firstSeen ? `. Account created ${F.dt(held.firstSeen)}` : ''}.` : `${F.nf(held.balanceBtc, 8)} BTC. ${F.nf(held.receivedBtc, 4)} BTC received in ${F.nf(held.txCount)} transactions.`}</p>}
        </Layer>}
      </div>
      <p className="sub">For research and education. {RESEARCH}</p>
    </section>
  );
}

// ── Method ───────────────────────────────────────────────────────────────────
const More = ({ q, children }) => <details><summary>{q}</summary><div>{children}</div></details>;

function Method({ m }) {
  const P = m.fz && m.fz.params, spark = m.spark, cal = m.calibration;
  return <>
    <section className="page prose" id="s-how">
      <h1>How these figures are made</h1>
      <p className="after">Everything here comes from public records: the US sanctions list, the Federal Register, issuers’ own reports, and freeze events on the blockchain. Scripts do every calculation, and a second set of scripts checks the results.</p>
      <h3>Three kinds of statement</h3>
      <p><strong>Observed:</strong> we measured it from the record, and anyone can repeat the measurement. <strong>Reported:</strong> a named source said it. We repeat it accurately, but have not confirmed it ourselves. <strong>Assessed:</strong> our own judgment, always given with how sure we are, another possible reading and what would change our mind.</p>
      <p>How sure we are is a separate question. A report from a single source can be weak, and a judgment that rests on several signs can be strong.</p>
      <h3>What this site won’t claim</h3>
      <More q="That two wallets share an owner"><p>Grouping wallets needs a full map of transactions, kept up as people change tactics. We don’t have one, so we never assert that two addresses share an owner.</p></More>
      <More q="Which exchange or service is behind an address"><p>We name one when OFAC, the Justice Department or the service itself has said so. We never infer it from activity on the blockchain.</p></More>
      <More q="Where funds went after a mixer or bridge"><p>Untangling pooled funds takes complete records. When a trail enters a mixer, we say it ends there.</p></More>
      <More q="Who a person behind an address is"><p>That takes evidence from outside the blockchain. People are named here only as they appear in public sanctions listings and court filings.</p></More>
      <More q="A total for ransomware payments"><p>A fraction of payment addresses are ever made public, so any total would be too low by an unknown amount.</p></More>
      <h3>Where AI is used</h3>
      <p>AI assists collection, classification and drafting. It does not produce any published figure. Claims that started with AI are checked against the original document, and removed if they can’t be confirmed.</p>
    </section>
    <Section id="score" title="The pressure score" prose>
      <Pressure m={m} />
      <p className="after2">Four measures each score 0 to 100, then combine by weight. If one is missing or out of date, it is left out and the others are rescaled. Past scores are never changed. The full formula is on <a href="./srpi/">the score’s own page</a>, where it goes by its full name, the Stablecoin Regime Pressure Index (SRPI).</p>
      {spark.length > 1 && <><h3>90-day history</h3><p>The dashed line is rebuilt from past records with an older formula that used two measures, sanctions activity and peg stress. It can’t be compared with the score above. Dots are scores your own browser recorded on days you visited.</p><Fit className="viz" render={w => <History W={w} points={spark} />} /></>}
    </Section>
    {P && <Section id="checks" title="How the freeze figures are checked" prose>
      <p className="after">The rules for spotting a burst are fixed in advance and published in <a href="#enforce/bursts">Freezes</a>. Each day is compared with the days before it, never with days after, so a burst can’t raise the bar it is measured against. The search is run again at stricter and looser settings, and we mark the bursts that appear every time.</p>
      <p>Two limits apply. The freeze log covers Ethereum and Tron for the past year and counts additions. Absence from it does not mean not frozen: older freezes, other chains, and removals are all outside the log. And the sanctions list doesn’t give the date each address was added, so any timing in the case files comes from OFAC’s announcements.</p>
    </Section>}
    {cal && <Section id="forecasts" title="Forecasts, kept on the record" prose>
      <p className="after">Each one is dated when made and scored when it ends. None is edited afterwards. <a href="./calibration/">See the reasoning and scores</a></p>
      <div className="scroll"><table className="tbl"><thead><tr><th>Forecast</th><th>Chance given</th><th>Result</th></tr></thead><tbody>
        {[...cal.resolved, ...cal.open].map(f => <tr key={f.id}><td>{f.claim.replace(/ — /g, ', ')}</td><td>{f.p}%</td><td>{f.outcome == null ? `${f.review < new Date().toISOString().slice(0, 10) ? 'Awaiting a result since' : 'Due'} ${F.dt(f.review)}` : f.outcome ? 'Happened' : 'Did not happen'}</td></tr>)}
      </tbody></table></div>
    </Section>}
  </>;
}

// ── Side panel ───────────────────────────────────────────────────────────────
// Returns [title, body]. Everything here also exists in a view, a source link or a table.
function panel(m, type, id) {
  const { fz, rules } = m;
  if (type === 'day') {
    const s = fz.S.find(x => x.date === id), b = fz.burstAt(id);
    return [F.dt(id), <>
      <div className="big">{s.n}</div><small>address{s.n === 1 ? '' : 'es'} frozen</small>
      {s.n > 0 && <p>{s.tron} on Tron and {s.evm} on Ethereum. {s.sdn || 'None'} {s.sdn === 1 ? 'is' : 'are'} on the US sanctions list.</p>}
      {b && <><h3>Part of a burst</h3><p>{b.n} addresses, {F.span(b)}. {M.burstText(b)}</p></>}
      <a className="btn" href="#enforce">See the whole year</a></>];
  }
  if (type === 'burst') {
    const b = fz.bursts.find(x => x.start === id);
    return [F.span(b), <>
      <div className="big">{b.n}</div><small>addresses frozen</small><p>{M.burstText(b)}</p><p>{b.tron} on Tron and {b.evm} on Ethereum.</p>
      {b.sdn_entities.length > 0 && <><h3>Names matched</h3><ul className="rows">{b.sdn_entities.map(e => <li key={e.uid}>{F.who(e.name)}, {e.addresses}</li>)}</ul></>}
      <h3>Day by day</h3><ul className="rows">{fz.S.filter(s => s.date >= b.start && s.date <= b.end).map(s => <li key={s.date}>{F.dt(s.date, true)}: {s.n}</li>)}</ul>
      {b.attribution && b.attribution_kind === 'assessed' && <><h3>Why we link them</h3><p>{b.attribution.basis}</p><p><strong>Another reading:</strong> {b.attribution.alternative}</p><p><a href={b.attribution.announcement_url} target="_blank" rel="noopener noreferrer">{b.attribution.org}’s statement</a></p></>}
      <p>{b.stable ? 'This burst appears at every detection setting.' : 'This burst does not appear at every detection setting.'}</p></>];
  }
  if (type === 'family') {
    const r = fz.family(id);
    return [FAMILY_LABEL[id] || id, <>
      <div className="big">{Math.round(r.freezable_pct)}%</div><small>of {r.addresses} sanctioned addresses are within reach of a freeze</small>
      <h3>By chain</h3><ul className="rows">{Object.entries(r.byChain).sort((a, b) => b[1] - a[1]).map(([c, n]) => <li key={c}>{CHAIN_LABEL[c]}: {n}</li>)}</ul>
      <p>{r.in_freeze_log} {r.in_freeze_log === 1 ? 'was' : 'were'} frozen in the past year. Earlier freezes aren’t in the log.</p></>];
  }
  if (type === 'month') {
    const l = m.notices.notices.filter(n => n.date.startsWith(id));
    return [F.ym(id, true), <>
      <div className="big">{l.length}</div><small>sanctions notice{l.length === 1 ? '' : 's'}, {l.filter(n => n.crypto).length} mentioning digital currency</small>
      <ul className="rows">{l.map(n => <li key={n.num}><Ext href={n.url}>{n.title}</Ext><small>{F.dt(n.date, true)}{n.crypto ? '. Mentions digital currency' : ''}</small></li>)}</ul></>];
  }
  if (type === 'coin') {
    const p = m.pegs.pegs.find(x => x.sym === id), h = m.trends[p.id], i = m.issuers.find(x => x.sym === id), v = h && h.prices;
    return [`${id}, from ${p.issuer}`, <>
      <div className="big">${p.price.toFixed(4)}</div><small>{F.offText(p.price)}</small>
      {v && <><h3>Past 30 days</h3><p>Lowest ${Math.min(...v).toFixed(4)}, highest ${Math.max(...v).toFixed(4)}.</p></>}
      {p.mcap && <><h3>Market cap</h3><p>{F.usd(p.mcap)}</p></>}
      {i ? <><h3>What backs it</h3><p>{i.model}</p><a className="btn" href="#reserves/backing">See the breakdown</a></> : <p>We track price alone for this coin.</p>}</>];
  }
  if (type === 'rule') {
    const r = rules.rules.find(x => x.id === id);
    return [`${r.ag} ${r.kind}`, <><p>{r.title}</p><h3>Published</h3><p>{F.dt(r.date)}</p>
      {r.closes && <><h3>Comments {r.open ? 'close' : 'closed'}</h3><p>{F.dt(r.closes)}{r.open ? `, ${F.inDays(r.left)}` : ''}</p></>}
      <p><Ext href={r.url}>Read it in the Federal Register</Ext></p></>];
  }
  const b = rules.milestones.find(x => x.id === id), left = b.countdown_to ? F.daysTo(b.countdown_to) : null;
  return [b.title, <><p>{b.full}</p><h3>{b.key_date_label}</h3><p>{F.dt(b.key_date)}</p>
    {b.countdown_to && <><h3>{left > 0 ? 'Takes effect' : 'Took effect'}</h3><p>{F.dt(b.countdown_to)}{left > 0 ? `, ${F.inDays(left)}` : ''}</p></>}
    <p>{b.note}</p><p><Ext href={b.source_url}>Official record</Ext></p></>];
}

module.exports = { CaseFile, Check, Method, panel };
