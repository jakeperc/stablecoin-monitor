// Stablecoin Monitor: the page's entry point.
//
// This file owns the live state (what has been fetched, when, and what failed), the address
// bar, and the frame around the views. Requests are in lib/data.js, the sentences and
// figures in model.js, the charts in charts.js and the views in views/.
//
// Live figures are fetched when the page is viewed. Dated snapshots come from
// window.__DATA__ and always show their own date. Nothing is filled in when it is missing.
// React and ReactDOM load from a CDN as globals.

if (typeof window === 'undefined' || !window.__DATA__) {
  throw new Error('app.js requires window.__DATA__: load it through dist/index.html');
}

const { TABS, STABLES } = require('./lib/constants.js');
const api = require('./lib/data.js');
const { fetchPegs, fetchOfacTempo, fetchRegulatory, fetchPriceHistory, fetchCongressJson, fetchTronEventPage, liveCache, pegHistCache, PEGHIST_TTL, mergedSpark, recordSpark } = api;
const { fetchTronAdded30d, fetchCongressMilestones } = require('./lib/live-sources.js');
const { srpiInputFreshness } = require('./lib/input-freshness.js');
const { computeSrpi } = require('./lib/srpi-score.js');
const F = require('./lib/format.js');
const M = require('./model.js');
const { Overview, Freezes, Sanctions, Reserves, Rules, caseName } = require('./views/main.js');
const { CaseFile, Check, Method, panel } = require('./views/more.js');
const { useState, useEffect, useLayoutEffect, useRef } = React;

const DATA       = window.__DATA__;
const META       = DATA.meta;
const REGULATORY = DATA.regulatory || { milestones: [], as_of: '' };
const SPOTLIGHT  = DATA.spotlight || { cases: [], as_of: '' };
const BLACKLIST  = DATA.blacklist || null;   // freeze log totals, also a score input
const FREEZEOPS  = DATA.freezeops || null;   // bursts, reach and the daily series
const SCREENING  = DATA.screening || null;   // headline numbers; the lists load on demand

// ── Address bar ──────────────────────────────────────────────────────────────
// #view, #view/section, #case/<id> or #screen/<address>. The sections of each menu view:
const SECTIONS = {
  overview:   [['freezes', 'Calendar'], ['reach', 'Reach'], ['activity', 'Notices by month'], ['pegs', 'Pegs and size'], ['rules', 'Rule dates'], ['pressure', 'Pressure']],
  enforce:    [['year', 'The year'], ['bursts', 'Bursts'], ['reach', 'Reach'], ['chains', 'Chains']],
  sanctions:  [['activity', 'Notices by month'], ['cases', 'Case files'], ['overlap', 'Freezes and the list'], ['latest', 'Latest notices']],
  reserves:   [['pegs', 'Pegs and size'], ['backing', 'What backs them']],
  regulatory: [['next', 'Next dates'], ['timeline', 'Timeline'], ['bills', 'Laws and bills'], ['final', 'Final rules']],
};
function readRoute() {
  let [view, arg] = location.hash.replace(/^#/, '').split('/');
  try { arg = arg && decodeURIComponent(arg); } catch (_) { arg = undefined; }
  // The case files moved inside Sanctions; their old address opens there.
  if (view === 'spotlight') { view = 'sanctions'; arg = 'cases'; }
  if (view !== 'case' && !TABS.some(t => t.id === view)) { view = TABS[0].id; arg = undefined; }
  return { view, arg };
}
const pageKey = r => (r.view === 'case' || r.view === 'screen' ? `${r.view}/${r.arg || ''}` : r.view);
const pageTitle = r => (r.view === 'case' ? caseName(SPOTLIGHT.cases.find(c => c.id === r.arg) || { actor: 'Case file' }) : TABS.find(t => t.id === r.view).label);

function App() {
  const cached = useRef(null);
  if (!cached.current) cached.current = liveCache.read();
  const was = cached.current;
  const [route, setRoute] = useState(readRoute);
  const [pegs,  setPegs]  = useState(was.pegs  || null);
  const [pegAt, setPegAt] = useState(was.pegAt || null);
  const [ofac,  setOfac]  = useState(was.ofac  || null);
  const [ofacAt, setOfacAt] = useState(was.ofacAt || null);
  const [reg,  setReg]  = useState(was.reg  || null);
  const [regAt, setRegAt] = useState(was.regAt || null);
  const [srpi, setSrpi] = useState(was.srpi || null);
  const [spark, setSpark] = useState(mergedSpark);
  const [sources, setSources] = useState({});
  const [loading, setLoading] = useState(true);
  const [tronLive, setTronLive] = useState(null);
  const [milestones, setMilestones] = useState(REGULATORY.milestones);
  const [trends, setTrends] = useState({});
  const [side, setSide] = useState(null);      // the open side panel: { type, id, from }
  const [query, setQuery] = useState(() => { const r = readRoute(); return r.view === 'screen' && r.arg ? r.arg : ''; });
  // Which score sources answered during THIS page load. Values restored from an earlier
  // visit are shown, but never counted as live (see srpiInputFreshness).
  const [fetchedThisLoad, setFetchedThisLoad] = useState({ tempo: false, peg: false, reg: false });
  const refreshRef = useRef(null);

  const pegsRef = useRef(pegs);
  const ofacRef = useRef(ofac);
  const regRef  = useRef(reg);
  const atRef   = useRef({ pegAt, ofacAt, regAt });   // when each reading was taken, for the cache

  useEffect(() => {
    let mounted = true;
    let intervalId = null;
    let inFlight = false; // guards manual + interval + visibility refreshes from overlapping
    let retryCount = 0;   // auto-retry budget for failed initial loads

    async function doRefresh() {
      if (!mounted || inFlight) return;
      inFlight = true;
      try {
        const [pegRes, ofacRes, regRes] = await Promise.allSettled([fetchPegs(), fetchOfacTempo(), fetchRegulatory()]);
        if (!mounted) return;
        const next = {};

        if (pegRes.status === 'fulfilled') {
          pegsRef.current = pegRes.value.rows;
          atRef.current.pegAt = pegRes.value.updated;
          setPegs(pegRes.value.rows); setPegAt(pegRes.value.updated);
          next.coingecko = 'ok';
        } else { next.coingecko = pegsRef.current ? 'stale' : 'fail'; }

        if (ofacRes.status === 'fulfilled') {
          ofacRef.current = ofacRes.value;
          atRef.current.ofacAt = ofacRes.value.updated;
          setOfac(ofacRes.value); setOfacAt(ofacRes.value.updated);
          next.federalregister = 'ok';
        } else { next.federalregister = ofacRef.current ? 'stale' : 'fail'; }

        if (regRes.status === 'fulfilled') {
          regRef.current = regRes.value;
          atRef.current.regAt = regRes.value.updated;
          setReg(regRes.value); setRegAt(regRes.value.updated);
          next.regulatory = 'ok';
        } else { next.regulatory = regRef.current ? 'stale' : 'fail'; }

        setFetchedThisLoad(prev => ({
          tempo: prev.tempo || ofacRes.status === 'fulfilled',
          peg:   prev.peg   || pegRes.status === 'fulfilled',
          reg:   prev.reg   || regRes.status === 'fulfilled',
        }));
        const detail = computeSrpi(pegsRef.current, ofacRef.current, regRef.current, REGULATORY.milestones, BLACKLIST,
          { regulatoryAsOf: REGULATORY.as_of, nowMs: Date.now() });
        if (detail) { setSrpi(detail); setSpark(recordSpark(detail.score)); }

        setSources(prev => ({ ...prev, ...next }));
        setLoading(false);
        liveCache.write({
          pegs: pegsRef.current, ofac: ofacRef.current, reg: regRef.current, ...atRef.current,
          ...(detail ? { srpi: detail } : {}),
        });
        // If all live sources failed and we haven't exhausted retries, schedule a quick
        // retry (8s → 20s → 60s) so a transient API hiccup on first load self-heals.
        const allFailed = next.coingecko !== 'ok' && next.federalregister !== 'ok' && next.regulatory !== 'ok';
        if (allFailed && retryCount < 3) {
          const delay = [8000, 20000, 60000][retryCount++];
          setTimeout(() => { if (mounted) doRefresh(); }, delay);
        }
      } finally {
        inFlight = false;
      }
    }
    refreshRef.current = doRefresh; // exposed for the "Refresh" buttons

    function onVis() { if (document.visibilityState === 'visible') doRefresh(); }

    doRefresh();
    intervalId = setInterval(doRefresh, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', onVis);
    return () => { mounted = false; clearInterval(intervalId); document.removeEventListener('visibilitychange', onVis); };
  }, []);

  // Congress.gov's public API reports the latest action on each bill. A newer
  // action supersedes the curated status prose until the editorial file is revised.
  useEffect(() => {
    let active = true;
    let inFlight = false;
    let lastAttempt = 0;
    async function refreshCongress() {
      if (!active || inFlight || Date.now() - lastAttempt < 60 * 60_000) return;
      inFlight = true;
      lastAttempt = Date.now();
      try {
        const result = await fetchCongressMilestones(fetchCongressJson, REGULATORY.milestones, REGULATORY.as_of);
        if (active) {
          setMilestones(result.milestones);
          setSources(prev => ({ ...prev, congress: result.checked === result.expected ? 'ok' : result.checked ? 'stale' : 'fail' }));
        }
      } finally { inFlight = false; }
    }
    refreshCongress();
    const intervalId = setInterval(refreshCongress, 60 * 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') refreshCongress(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { active = false; clearInterval(intervalId); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  // A narrow Tron event query is practical at page load; the full two-chain,
  // 365-day scan is not. It stays a separately labeled live observation and
  // never changes the published SRPI input or cross-reference snapshot.
  useEffect(() => {
    let active = true;
    let inFlight = false;
    let lastAttempt = 0;
    async function refreshTron() {
      if (!active || inFlight || Date.now() - lastAttempt < 30 * 60_000) return;
      inFlight = true;
      lastAttempt = Date.now();
      try {
        const live = await fetchTronAdded30d(fetchTronEventPage);
        if (active) {
          setTronLive(live);
          setSources(prev => ({ ...prev, trongrid: 'ok' }));
        }
      } catch (_) {
        if (active) setSources(prev => ({ ...prev, trongrid: prev.trongrid === 'ok' ? 'stale' : 'fail' }));
      } finally { inFlight = false; }
    }
    refreshTron();
    const intervalId = setInterval(refreshTron, 30 * 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') refreshTron(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { active = false; clearInterval(intervalId); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  // The 30-day price lines, asked for when a price table comes near the screen. Kept for 12
  // hours. One request at a time: CoinGecko's free tier refuses bursts.
  const trendsAsked = useRef(false);
  async function loadTrends() {
    if (trendsAsked.current) return;
    trendsAsked.current = true;
    const kept = pegHistCache.read(), now = Date.now();
    const usable = Object.fromEntries(Object.entries(kept).filter(([, v]) => v && Array.isArray(v.prices) && now - (v.at || 0) < PEGHIST_TTL));
    setTrends(usable);
    for (const { id } of STABLES) {
      if (usable[id]) continue;
      let v = { failed: true };
      for (let i = 0; i < 2 && v.failed; i++) {
        if (i) await new Promise(r => setTimeout(r, 15_000));
        try { const prices = await fetchPriceHistory(id, 30); if (prices.length >= 2) v = { prices, at: Date.now() }; } catch (_) { /* shown as not loaded */ }
        if (v.failed && !i) setTrends(t => ({ ...t, [id]: v }));
      }
      setTrends(t => ({ ...t, [id]: v }));
      if (!v.failed) pegHistCache.write({ [id]: v });
      await new Promise(r => setTimeout(r, 1200));
    }
  }

  // ── Moving around ──
  useEffect(() => {
    const onHash = () => {
      const r = readRoute();
      setRoute(r);
      setQuery(r.view === 'screen' && r.arg ? r.arg : '');
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const key = pageKey(route), shownKey = useRef(null), moved = useRef(false);
  const goTo = smooth => {
    const list = SECTIONS[route.view], el = list && route.arg && list[0][0] !== route.arg && document.getElementById(`s-${route.arg}`) || (route.view === 'method' && route.arg && document.getElementById(`s-${route.arg}`));
    const behavior = smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto';
    if (el) el.scrollIntoView({ behavior }); else window.scrollTo({ top: 0, behavior });
  };
  useLayoutEffect(() => {
    const first = shownKey.current == null, fresh = shownKey.current !== key;
    shownKey.current = key;
    moved.current = false;
    document.title = `${pageTitle(route)}, ${META.name}`;
    if (fresh) { setSide(null); if (!first) document.getElementById('main').focus({ preventScroll: true }); }
    goTo(!fresh);
  }, [route]);
  // Charts take their height just after the first paint, and live blocks grow when their data
  // lands. Someone who followed a link to a section and has
  // not scrolled since stays at that section.
  useEffect(() => {
    if (!route.arg || !(SECTIONS[route.view] || route.view === 'method')) return undefined;
    let height = 0;
    const main = document.getElementById('main');
    const ro = new ResizeObserver(() => {
      if (main.offsetHeight === height) return;
      height = main.offsetHeight;
      if (!moved.current) goTo(false);
    });
    ro.observe(main);
    return () => ro.disconnect();
  }, [route]);
  useEffect(() => {
    const mark = () => { moved.current = true; };
    const evs = ['wheel', 'touchmove', 'keydown', 'pointerdown'];
    evs.forEach(e => window.addEventListener(e, mark, { passive: true }));
    return () => evs.forEach(e => window.removeEventListener(e, mark));
  }, []);
  // A link to the address already in the bar fires no hashchange, but should still scroll.
  const onClick = e => {
    const a = e.target.closest && e.target.closest('a[href^="#"]');
    if (a && a.getAttribute('href') === location.hash) { e.preventDefault(); goTo(true); }
  };

  // Which section is on screen, for the menu.
  const [spy, setSpy] = useState(0);
  useEffect(() => {
    const list = SECTIONS[route.view];
    if (!list) return undefined;
    const read = () => {
      let on = 0;
      list.forEach(([id], i) => { const s = document.getElementById(`s-${id}`); if (s && s.getBoundingClientRect().top < innerHeight * 0.35) on = i; });
      if (scrollY > 0 && innerHeight + scrollY >= document.body.scrollHeight - 4) on = list.length - 1;
      setSpy(on);
    };
    read();
    window.addEventListener('scroll', read, { passive: true });
    return () => window.removeEventListener('scroll', read);
  }, [route.view]);

  // ── Side panel ──
  const panelRef = useRef(null);
  const open = (type, id, from) => setSide({ type, id, from });
  const close = () => { const f = side && side.from; setSide(null); if (f && f.isConnected) setTimeout(() => f.focus({ preventScroll: true })); };
  useEffect(() => {
    if (!side) return undefined;
    const p = panelRef.current;
    p.scrollTop = 0;
    p.querySelector('h2').focus({ preventScroll: true });
    const esc = e => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [side]);

  // ── The page model ──
  const now = Date.now();
  const freshness = srpiInputFreshness({
    detail: srpi, fetched: fetchedThisLoad, at: { tempo: ofacAt, peg: pegAt, reg: regAt },
    regulatoryAsOf: REGULATORY.as_of, blacklistAsOf: BLACKLIST ? BLACKLIST.as_of : null, nowMs: now,
  });
  // A source being asked again goes back to "loading", so pressing the button shows.
  const refresh = () => { setSources(s => Object.fromEntries(Object.entries(s).filter(([, v]) => v !== 'fail'))); if (refreshRef.current) refreshRef.current(); };
  const m = {
    fz: M.freezeModel(FREEZEOPS, BLACKLIST, now), pegs: M.pegModel(pegs), notices: M.noticeModel(ofac),
    rules: M.ruleModel(reg, milestones, now), pressure: M.pressureModel(srpi), live: M.liveLine(freshness, loading),
    issuers: DATA.reserves || [], cases: SPOTLIGHT.cases, casesAsOf: SPOTLIGHT.as_of, rulesAsOf: REGULATORY.as_of,
    screening: SCREENING, calibration: DATA.calibration || null, spark, trends, loadTrends, tronLive,
    status: sources, at: { pegs: pegAt, ofac: ofacAt, reg: regAt }, refresh,
  };
  const body = side && panel(m, side.type, side.id);
  const menu = route.view === 'case' ? 'sanctions' : route.view;
  const answered = Object.values(sources), live = answered.filter(v => v === 'ok').length;

  return (
    <div onClick={onClick}>
      <a className="skip" href="#main" onClick={e => { e.preventDefault(); document.getElementById('main').focus(); }}>Skip to content</a>
      <header className="top">
        <a className="name" href="#overview">{META.name}</a>
        <form id="look" role="search" onSubmit={e => { e.preventDefault(); const v = query.trim(); location.hash = v ? `screen/${encodeURIComponent(v)}` : 'screen'; }}>
          <input id="q" value={query} onChange={e => setQuery(e.target.value)} aria-label="Wallet address to check" placeholder="Check a wallet address" autoComplete="off" autoCapitalize="off" spellCheck="false" />
          <button>Check</button>
        </form>
        <a className="method" href="#method">Method</a>
      </header>
      <div className={body ? 'app open' : 'app'}>
        <nav className="rail" aria-label="Main">
          <div id="nav">{TABS.filter(t => t.group === 'main').map(t => (
            <React.Fragment key={t.id}>
              <a className="v" href={`#${t.id}`} aria-current={t.id === menu ? 'page' : undefined}>{t.label}</a>
              {t.id === route.view && <ul className="subs">{SECTIONS[t.id].map(([id, label], i) => <li key={id}><a className={i === spy ? 'on' : undefined} href={`#${t.id}/${id}`}>{label}</a></li>)}</ul>}
            </React.Fragment>
          ))}</div>
        </nav>
        <main id="main" tabIndex="-1">
          <div key={key}>
            {route.view === 'overview'   && <Overview m={m} open={open} />}
            {route.view === 'enforce'    && <Freezes m={m} open={open} />}
            {route.view === 'sanctions'  && <Sanctions m={m} open={open} />}
            {route.view === 'reserves'   && <Reserves m={m} open={open} />}
            {route.view === 'regulatory' && <Rules m={m} open={open} />}
            {route.view === 'method'     && <Method m={m} />}
            {route.view === 'screen'     && <Check m={m} address={route.arg} api={api} />}
            {route.view === 'case'       && <CaseFile m={m} id={route.arg} api={api} />}
          </div>
          <footer className="end">
            <p>Built by <a href="https://jakepercy.com/">Jake Percy</a>. <a href="https://www.linkedin.com/in/jacobtpercy/" target="_blank" rel="noopener noreferrer">LinkedIn</a></p>
            <p><a href="./brief/">The quarterly brief</a> <a href="./srpi/">Score formula</a> <a href="./calibration/">Forecasts</a> <a href="https://github.com/jakeperc/stablecoin-monitor" target="_blank" rel="noopener noreferrer">Source code</a></p>
            <p role="status">{answered.length ? `${live} of ${answered.length} live sources answered.` : 'Connecting to live sources…'} <button className="link" onClick={refresh}>Refresh</button></p>
          </footer>
        </main>
        {body && <aside id="panel" ref={panelRef} aria-label="Details"><button className="x" onClick={close}>Close</button><h2 tabIndex="-1">{body[0]}</h2>{body[1]}</aside>}
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />);
