// Small browser-side feeds that can be checked on page load without a server.
// A failed or partial response must never replace a dated build-time snapshot.

const TRON_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const TRONGRID_ORIGIN = 'https://api.trongrid.io';
const DAY_MS = 86_400_000;

async function fetchTronAdded30d(getPage, nowMs = Date.now()) {
  const floorMs = nowMs - 30 * DAY_MS;
  let url = `${TRONGRID_ORIGIN}/v1/contracts/${TRON_USDT}/events` +
    `?event_name=AddedBlackList&limit=200&only_confirmed=true&order_by=block_timestamp,desc&min_timestamp=${floorMs}`;
  const addresses = new Set();
  const seenPages = new Set();
  let pages = 0;

  while (url) {
    if (pages >= 20 || seenPages.has(url)) throw new Error('TronGrid pagination incomplete');
    const parsed = new URL(url);
    if (parsed.origin !== TRONGRID_ORIGIN || !parsed.pathname.startsWith(`/v1/contracts/${TRON_USDT}/events`)) {
      throw new Error('TronGrid pagination left the event endpoint');
    }
    seenPages.add(url);
    const page = await getPage(url);
    if (!page || page.success === false || !Array.isArray(page.data)) throw new Error('TronGrid event response invalid');
    for (const event of page.data) {
      const address = String(event && event.result && (event.result._user || event.result['0']) || '').toLowerCase();
      const at = Number(event && event.block_timestamp);
      if (!/^0x[0-9a-f]{40}$/.test(address) || !Number.isFinite(at) || at < floorMs || at > nowMs + 300_000) {
        throw new Error('TronGrid event outside the requested 30-day window');
      }
      addresses.add(address);
    }
    pages++;
    url = page.meta && page.meta.links && page.meta.links.next || null;
  }
  return { count: addresses.size, asOf: nowMs, windowDays: 30, chain: 'tron', pages };
}

const CONGRESS_BILLS = { genius: 's/1582', clarity: 'hr/3633' };

async function fetchCongressMilestones(getJson, milestones, curatedAsOf, nowMs = Date.now()) {
  const rows = await Promise.all((milestones || []).map(async m => {
    const path = CONGRESS_BILLS[m.id];
    if (!path) return { milestone: m, checked: false };
    try {
      const data = await getJson(`https://api.congress.gov/v3/bill/119/${path}?api_key=DEMO_KEY&format=json`);
      const bill = data && data.bill;
      const action = bill && bill.latestAction;
      if (!action || !/^\d{4}-\d{2}-\d{2}$/.test(action.actionDate || '') || typeof action.text !== 'string' || !action.text.trim()) {
        throw new Error('Congress.gov latest action missing');
      }
      const newer = action.actionDate > curatedAsOf;
      const enacted = Array.isArray(bill.laws) && bill.laws.length > 0;
      return {
        checked: true,
        milestone: {
          ...m,
          status: newer ? (enacted ? 'Enacted' : 'New action') : m.status,
          status_tone: newer ? (enacted ? 'ok' : 'accent') : m.status_tone,
          note: newer ? `A newer congressional action was recorded after the ${curatedAsOf} editorial review. Follow the official action below for current status.` : m.note,
          countdown_to: newer && enacted ? null : m.countdown_to,
          live_action: { date: action.actionDate, text: action.text, checkedAt: nowMs },
        },
      };
    } catch (_) { return { milestone: m, checked: false }; }
  }));
  return { milestones: rows.map(r => r.milestone), checked: rows.filter(r => r.checked).length, expected: rows.filter(r => CONGRESS_BILLS[r.milestone.id]).length };
}

module.exports = { fetchTronAdded30d, fetchCongressMilestones };
