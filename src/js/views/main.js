// The five menu views.
const F = require('../lib/format.js');
const { C, Fit, YearChart, Timeline, Calendar } = require('../charts.js');
const S = require('./shared.js');
const { Section, Source, LiveSource, Waiting, Missing, Key, Ext } = S;

const ago = d => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);

// ── Overview: the four measures one at a time, then added together ────────────
function Overview({ m, open }) {
  const { fz, pegs, notices, rules, pressure } = m;
  const fam = k => fz && fz.family(k), terror = fam('terror'), cyber = fam('cyber');
  const none = failed => (failed ? 'None' : '…');
  const down = 'didn’t load';
  return <>
    <section className="hero" id="s-freezes">
      <h1>{fz ? fz.headline : 'Freezes, sanctions, pegs and rules for US stablecoins'}</h1>
      <p className="sub">{fz ? 'Each column is one day in the past year. Drag to turn it, or select a day for details.' : ''}{fz && !fz.fresh ? ` The freeze log was last updated ${F.dt(fz.bl.as_of)}.` : ''}</p>
      {fz ? <><Calendar S={fz.S} onDay={(d, el) => open('day', d, el)} /><S.FreezeLegend /></> : <Missing what="freeze log" />}
      <div className="strip">
        <a href="#overview/pressure"><span>Pressure score</span><b>{pressure ? pressure.score : none(m.status.coingecko === 'fail')}</b><small>{pressure ? `out of 100, ${pressure.band}` : 'needs live data'}</small></a>
        <a href="#enforce"><span>Frozen in 7 days</span><b>{fz ? F.nf(fz.last7) : 'None'}</b><small>{fz ? (fz.fresh ? `${F.nf(fz.prev7)} the week before` : `to ${fz.to}`) : 'no freeze log'}</small></a>
        <a href="#overview/activity"><span>Sanctions notices</span><b>{notices ? notices.count90 : none(m.status.federalregister === 'fail')}</b><small>{m.status.federalregister === 'fail' ? down : 'in the past 90 days'}</small></a>
        <a href="#overview/pegs"><span>Furthest from $1</span><b>{pegs ? pegs.wide.sym : none(m.status.coingecko === 'fail')}</b><small>{pegs ? F.offText(pegs.wide.price) : m.status.coingecko === 'fail' ? down : 'loading'}</small></a>
        <a href="#overview/rules"><span>Next rule date</span><b>{rules.ahead.length ? `${rules.ahead[0].left} day${rules.ahead[0].left === 1 ? '' : 's'}` : 'None set'}</b><small>{rules.ahead.length ? F.dt(rules.ahead[0].date) : ''}{!rules.loaded && m.status.regulatory === 'fail' ? '. Agency dates didn’t load' : ''}</small></a>
      </div>
    </section>
    {fz && terror && cyber && <Section id="reach" title={`A freeze can reach ${Math.round(terror.freezable_pct)}% of terror-finance addresses and ${Math.round(cyber.freezable_pct)}% of ransomware ones.`}
      sub="Each square is one address on the US sanctions list. A freeze works on the issuer’s own token, so what matters is which chain the address is on.">
      <S.Reach m={m} open={open} /><Source go="enforce" label="See all freezes">{S.listSource(m)}</Source>
    </Section>}
    <Section id="activity" title={S.noticeHead(m)} sub={notices ? `OFAC is the US Treasury’s sanctions office. Its latest: “${notices.notices[0].title}”, ${F.dt(notices.notices[0].date)}.` : null}>
      {notices ? <><S.Months m={m} open={open} /><LiveSource m={m} name="Federal Register" at={m.at.ofac} status={m.status.federalregister} go="sanctions" label="See sanctions and cases" /></>
        : <Waiting m={m} name="The Federal Register" failed={m.status.federalregister === 'fail'} what="sanctions notices" />}
    </Section>
    <Section id="pegs" title={S.pegHead(m)}>
      {pegs ? <><S.Pegs m={m} open={open} /><LiveSource m={m} name="CoinGecko" at={m.at.pegs} status={m.status.coingecko} go="reserves" label="See what backs them" /></>
        : <Waiting m={m} name="CoinGecko" failed={m.status.coingecko === 'fail'} what="prices" />}
    </Section>
    <Section id="rules" title={rules.head} sub="Bars show how long each proposal was open for comment. Diamonds are final rules and effective dates.">
      {rules.loaded || m.status.regulatory === 'fail'
        ? <><div className="viz"><Fit render={w => <Timeline W={w} from={ago(90)} rules={rules} onOpen={open} />} /></div>{rules.loaded
          ? <LiveSource m={m} name="Federal Register" at={m.at.reg} status={m.status.regulatory === 'fail' ? 'stale' : m.status.regulatory} go="regulatory" label="See every rule" />
          : <Source go="regulatory" label="See every rule">The Federal Register didn’t respond, so agency rules are missing here. <button className="link" onClick={m.refresh}>Try again</button></Source>}</>
        : <Waiting m={m} name="The Federal Register" what="the rules" />}
    </Section>
    <Section id="pressure" title={pressure ? `Together, that puts pressure on US stablecoins at ${pressure.score} out of 100: ${pressure.band}.` : 'Together, these make one pressure score.'}
      sub="Each block’s width is how much that measure counts. The filled part is how high it scores.">
      <S.Pressure m={m} /><Source go="method/score" label="How the score works">The weights are a starting choice, not a prediction</Source>
    </Section>
  </>;
}

// ── Freezes ──────────────────────────────────────────────────────────────────
function Freezes({ m, open }) {
  const { fz } = m;
  if (!fz) return <section className="page"><h1>Freezes</h1><Missing what="freeze log" /></section>;
  const cyber = fz.family('cyber'), eth = fz.bl.chains && fz.bl.chains.ethereum, tron = fz.bl.chains && fz.bl.chains.tron, counts = fz.sensitivity.map(s => s.bursts);
  const top = fz.bursts.slice(0, 8), rest = fz.bursts.slice(8), T = fz.totals, P = fz.params;
  return <>
    <section className="page" id="s-year">
      <h1>{F.word(fz.bursts.length) === String(fz.bursts.length) ? fz.bursts.length : F.Word(fz.bursts.length)} bursts hold {Math.round(T.events_in_bursts_pct)}% of the year’s {F.nf(T.events)} freezes.</h1>
      <p className="sub">Shaded bands mark the bursts. The typical day has {T.median_daily} freezes. Select a day for details.{fz.fresh ? '' : ` The log was last updated ${F.dt(fz.bl.as_of)}.`}</p>
      <div className="viz"><Fit render={w => <YearChart W={w} S={fz.S} bursts={fz.bursts} onDay={(d, el) => open('day', d, el)} />} /><S.FreezeLegend /></div>
      <Source>{S.freezeSource(m)}</Source>
    </section>
    <Section id="bursts" title={`${fz.unlinked} of the ${fz.bursts.length} bursts match no sanctions action or announcement we could find.`} sub="Largest first. Numbers in amber are bursts tied to sanctioned addresses.">
      <ul className="rows">{top.map(b => <S.BurstRow key={b.start} b={b} open={open} />)}</ul>
      {rest.length > 0 && <details><summary>Show the other {rest.length} bursts</summary><ul className="rows flush">{rest.map(b => <S.BurstRow key={b.start} b={b} open={open} />)}</ul></details>}
      <details><summary>How sure are we about the bursts with no match?</summary><div>
        <p><strong>Moderately confident</strong> that they are not linked to a listing in this data. {T.sdn_matched_pct}% of the year’s freezes match an address on the sanctions list. The basis for the rest is not published address by address.</p>
        <p><strong>Another reading:</strong> Bursts may reflect the issuer’s own batching cadence rather than distinct external actions. The freeze log alone can’t separate the two.</p>
        <p><strong>What would change this:</strong> a published enforcement action whose size and timing match one of these bursts.</p>
      </div></details>
      <details><summary>How a burst is defined</summary><div>
        <p>A day counts when it has at least {P.minDay} freezes and {P.minMultiple} times the middle value of the previous {P.baselineDays} days. Days within {P.gapDays} day of each other join up, and groups under {P.minBurst} freezes are dropped. A burst is an observation about the shape of the freeze log, not an attribution.</p>
        <p>We tie a burst to sanctions when at least {P.attribMinAddresses} of its addresses, and {Math.round(P.attribMinShare * 100)}% of the total, are on the list. One sanctioned address in a large burst could be a coincidence.</p>
        <p>Stricter or looser settings give between {Math.min(...counts)} and {Math.max(...counts)} bursts. {fz.stable_bursts} of these {fz.bursts.length} appear at every setting.</p>
      </div></details>
    </Section>
    <Section id="reach" title="The chain decides what a freeze can reach." sub="Each square is one address on the US sanctions list. A freeze works on the issuer’s own token, and this log covers Ethereum and Tron.">
      <S.Reach m={m} open={open} />
      <details><summary>What this does and doesn’t show</summary><div>
        {cyber && <p><strong>Highly confident.</strong> {F.nf(cyber.byChain.btc || 0)} of the {F.nf(cyber.addresses)} ransomware and cyber addresses are on Bitcoin, where there is no issuer to freeze anything.</p>}
        <p><strong>Another reading:</strong> the split may reflect which addresses investigators find and list, not which chains these groups use.</p>
        <p><strong>What would change this:</strong> new ransomware listings that move toward Tron and Ethereum.</p>
        <p>An address frozen more than a year ago does not count as “frozen in the past year,” so that figure is a minimum. An address with several program codes is counted once, under the country program first.</p>
      </div></details>
      <Source>{S.listSource(m)}</Source>
    </Section>
    {eth && tron && <Section id="chains" title={`${Math.round(tron.total_365d / T.events * 100)}% of freezes are on Tron.`}>
      <div className="bar" role="img" aria-label={`Tron ${tron.total_365d}, Ethereum ${eth.total_365d}`}><b style={{ flex: tron.total_365d, background: C.blue }} /><b style={{ flex: eth.total_365d, background: C.violet }} /></div>
      <ul className="key">
        <li><i style={{ background: C.blue }} />Tron: {F.nf(tron.total_365d)} in a year, {F.nf(tron.added_30d)} in the last 30 days of the log ({Math.round(tron.baseline_30d)} is usual)</li>
        <li><i style={{ background: C.violet }} />Ethereum: {F.nf(eth.total_365d)} in a year, {F.nf(eth.added_30d)} in the last 30 days of the log ({Math.round(eth.baseline_30d)} is usual)</li>
      </ul>
      <p className="sub">{m.tronLive ? `Checked live on Tron: ${F.nf(m.tronLive.count)} addresses frozen in the past 30 days, as of ${F.clock(m.tronLive.asOf)}. This count is not part of the pressure score.`
        : m.status.trongrid === 'fail' ? 'The live count from Tron didn’t load. The figures above are from the dated log.' : 'Checking the live count on Tron…'}</p>
      <Source>{S.freezeSource(m)}. It counts new freezes and does not track removals.</Source>
    </Section>}
  </>;
}

// ── Sanctions ────────────────────────────────────────────────────────────────
const caseName = c => c.actor.replace(' — ', ', ');
function Sanctions({ m, open }) {
  const { notices, fz } = m, x = m.screening && m.screening.xref, fr = m.status.federalregister;
  const cases = [...m.cases].sort((a, b) => b.designated.localeCompare(a.designated));
  return <>
    <section className="page" id="s-activity">
      <h1>{S.noticeHead(m)}</h1>
      <p className="sub">OFAC is the US Treasury’s sanctions office. These are the notices it publishes in the Federal Register. Changes announced by press release alone may be missing.</p>
      {notices ? <><S.Months m={m} open={open} /><LiveSource m={m} name="Federal Register" at={m.at.ofac} status={fr} /></> : <Waiting m={m} name="The Federal Register" failed={fr === 'fail'} what="sanctions notices" />}
    </section>
    <Section id="cases" title={`${F.Word(cases.length)} cases show how sanctions met crypto.`} sub="Newest first.">
      <ul className="rows">{cases.map(c => <li key={c.id}><a className="row" href={`#case/${c.id}`}><time>{F.dt(c.designated)}</time><span><strong className="name2">{caseName(c)}</strong><small>{c.first}</small></span></a></li>)}</ul>
    </Section>
    {fz && x && <Section id="overlap" title={`${F.nf(fz.totals.sdn_matched)} of ${F.nf(fz.totals.events)} freezes match the US sanctions list.`} sub={`The other ${F.nf(fz.totals.sdn_unmatched)} may have reasons this data does not show.`}>
      <div className="bar" role="img" aria-label={`${fz.totals.sdn_matched_pct}% match`}><b style={{ flex: fz.totals.sdn_matched, background: C.amber }} /><b style={{ flex: fz.totals.sdn_unmatched, background: C.off }} /></div>
      <p className="sub">Looked at the other way, {F.nf(x.sdn_in_log.matched)} of the {F.nf(x.sdn_in_log.of_relevant)} sanctioned addresses on Ethereum and Tron were frozen in the past year. Earlier freezes are outside the log.</p>
      <Source go="screen" label="Check an address">{S.listSource(m)}</Source>
    </Section>}
    <Section id="latest" title="Latest notices">
      {notices ? <><div className="two">
        <div><h3>All sanctions</h3><ul className="rows">{notices.notices.slice(0, 7).map(n => <S.Notice key={n.num} n={n} />)}</ul></div>
        <div><h3>Mentioning digital currency</h3><ul className="rows">{notices.notices.filter(n => n.crypto).slice(0, 7).map(n => <S.Notice key={n.num} n={n} />)}</ul></div>
      </div><LiveSource m={m} name="Federal Register" at={m.at.ofac} status={fr} /></> : <Waiting m={m} name="The Federal Register" failed={fr === 'fail'} what="the latest notices" />}
    </Section>
  </>;
}

// ── Reserves ─────────────────────────────────────────────────────────────────
const money = b => (b >= 1 ? `$${F.nf(b, 1)}B` : b >= 0.1 ? `$${F.nf(b, 2)}B` : `$${F.nf(b * 1000, 1)}M`);
function Backing({ i }) {
  const parts = i.composition && i.composition.parts, total = parts && F.sum(parts, 'usd');
  return (
    <div className="issuer">
      <div><h3>{i.sym}</h3><small>{i.issuer}</small></div>
      <div>
        {parts && <><div className="bar" role="img" aria-label={parts.map(p => `${p.k} ${Math.round(p.usd / total * 100)}%`).join(', ')}>{parts.map(p => <b key={p.k} style={{ flex: `${p.usd / total * 100} 0 0`, background: p.color }} />)}</div>
          <ul className="key cols">{parts.map(p => <li key={p.k}><i style={{ background: p.color }} />{p.k}: {money(p.usd)}, {Math.round(p.usd / total * 100)}%</li>)}</ul></>}
        <p className={parts ? 'after' : undefined}>{i.model}</p>
        {i.flag && <p className="warn">{i.flag}</p>}
        {parts && <p className="dim">{i.note}</p>}
      </div>
      <div><small>{i.auditor}</small><small>{/^\d/.test(i.as_of) ? `Figures for ${F.dt(i.as_of)}` : `Reported ${i.as_of}`}</small><Ext href={i.source_url}>Read the report</Ext></div>
    </div>
  );
}
function Reserves({ m, open }) {
  return <>
    <section className="page" id="s-pegs"><h1>{S.pegHead(m)}</h1>
      {m.pegs ? <><S.Pegs m={m} open={open} /><LiveSource m={m} name="CoinGecko" at={m.at.pegs} status={m.status.coingecko} /></> : <Waiting m={m} name="CoinGecko" failed={m.status.coingecko === 'fail'} what="prices" />}
    </section>
    <Section id="backing" title="What each issuer’s latest report says backs its coin" sub="These are the issuers’ own reports, checked by outside accountants for one day. They are not live balances and not audits. Repo means a short loan secured by bonds or other assets.">
      <div className="viz">{m.issuers.map(i => <Backing key={i.sym} i={i} />)}</div>
      <p className="sub">DAI and FDUSD are tracked for price alone.</p>
    </Section>
  </>;
}

// ── Rules ────────────────────────────────────────────────────────────────────
function Rules({ m, open }) {
  const r = m.rules, src = <LiveSource m={m} name="Federal Register" at={m.at.reg} status={m.status.regulatory === 'fail' ? 'stale' : m.status.regulatory} />;
  const past = r.rules.filter(x => !x.final && !x.open), first = r.rules.length ? r.rules[r.rules.length - 1].date : null;
  const law = r.milestones.filter(b => b.status === 'Enacted').length, bills = r.milestones.length - law;
  const wait = <Waiting m={m} name="The Federal Register" failed={m.status.regulatory === 'fail'} what="the rules" />;
  return <>
    <section className="page" id="s-next"><h1>{r.head}</h1>
      <ul className="rows">{r.ahead.map(a => <li key={a.open.join('-')}><button className="row" onClick={e => open(a.open[0], a.open[1], e.currentTarget)}><b className="warn">{a.left} day{a.left === 1 ? '' : 's'}</b><span><strong>{F.dt(a.date)}</strong><small>{a.what}. {a.detail}</small></span></button></li>)}</ul>
      {!r.loaded && wait}
    </section>
    <Section id="timeline" title={first ? `${r.rules.filter(x => x.kind === 'proposed rule').length} proposals and ${r.finals.length} final rules since ${F.ym(first.slice(0, 7), true)}` : 'Every stablecoin rule, on one line'} sub="Bars show how long each was open for comment. Amber is still ahead. Select one for details.">
      {first ? <><div className="viz"><Fit render={w => <Timeline W={w} from={`${first.slice(0, 7)}-01`} rules={r} onOpen={open} />} /></div>{src}</> : wait}
    </Section>
    <Section id="bills" title={law && bills ? `${F.Word(law)} law, and ${F.word(bills)} bill${bills === 1 ? ' that has not passed' : 's that have not passed'}` : 'Laws and bills'} sub={`Checked ${F.dt(m.rulesAsOf)}. The latest action on each comes live from Congress.gov.`}>
      <div className="viz two">{r.milestones.map(b => (
        <div key={b.id}><h3>{b.title}: {b.status.toLowerCase()}</h3><p className="dim">{b.full}</p><p className="after">{b.note}</p>
          <p className="after dim">{b.live_action ? `Latest action, ${F.dt(b.live_action.date)}: ${b.live_action.text}` : m.status.congress === 'fail' || m.status.congress === 'stale' ? 'Congress.gov didn’t respond, so the latest action isn’t shown.' : 'Checking Congress.gov…'}</p>
          <p className="after"><Ext href={b.source_url}>Official record</Ext></p></div>
      ))}</div>
    </Section>
    <Section id="final" title="Final rules">
      {r.rules.length ? <><ul className="rows">{r.finals.map(x => <S.RuleRow key={x.id} r={x} open={open} />)}</ul>
        {past.length > 0 && <details><summary>Closed proposals and notices ({past.length})</summary><ul className="rows flush">{past.map(x => <S.RuleRow key={x.id} r={x} open={open} />)}</ul></details>}{src}</> : wait}
    </Section>
  </>;
}

module.exports = { Overview, Freezes, Sanctions, Reserves, Rules, caseName };
