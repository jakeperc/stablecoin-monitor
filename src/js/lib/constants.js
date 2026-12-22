// Names and lists the whole page shares. scripts/lib/llms-render.js reads TABS, STABLES,
// CHAIN_LABEL and srpiBand() from this file as text, so keep their shape.

// Every address (#id) the site has ever published. Ids are never renamed or reused, so an
// old link always lands somewhere sensible. "spotlight" now opens inside Sanctions.
//   main  in the menu
//   more  reached from the top bar or from another view
const TABS = [
  { id: 'overview',   label: 'Overview',      group: 'main' },
  { id: 'enforce',    label: 'Freezes',       group: 'main' },
  { id: 'sanctions',  label: 'Sanctions',     group: 'main' },
  { id: 'reserves',   label: 'Reserves',      group: 'main' },
  { id: 'regulatory', label: 'Rules',         group: 'main' },
  { id: 'spotlight',  label: 'Case files',    group: 'more' },
  { id: 'screen',     label: 'Address check', group: 'more' },
  { id: 'method',     label: 'Method',        group: 'more' },
];

const STABLES = [
  { id: 'tether',            sym: 'USDT',  issuer: 'Tether' },
  { id: 'usd-coin',          sym: 'USDC',  issuer: 'Circle' },
  { id: 'paxos-standard',    sym: 'USDP',  issuer: 'Paxos' },
  { id: 'ethena-usde',       sym: 'USDe',  issuer: 'Ethena' },
  { id: 'dai',               sym: 'DAI',   issuer: 'Sky (MakerDAO)' },
  { id: 'first-digital-usd', sym: 'FDUSD', issuer: 'First Digital' },
];

const CHAIN_LABEL = { evm: 'Ethereum', tron: 'Tron', btc: 'Bitcoin', xmr: 'Monero', other: 'Other chains' };

const FAMILY_LABEL = {
  terror: 'Terror finance', iran: 'Iran', dprk: 'North Korea',
  other: 'Other programs', narcotics: 'Narcotics', cyber: 'Ransomware and cyber',
};

const AGENCY_SHORT = {
  'Federal Deposit Insurance Corporation': 'FDIC', 'Comptroller of the Currency': 'OCC',
  'Treasury Department': 'Treasury', 'Federal Reserve System': 'Federal Reserve',
  'Financial Crimes Enforcement Network': 'FinCEN', 'National Credit Union Administration': 'NCUA',
  'Securities and Exchange Commission': 'SEC', 'Commodity Futures Trading Commission': 'CFTC',
  'Foreign Assets Control Office': 'OFAC',
};

// The bands of the pressure score. brief-core.band() uses the same edges.
function srpiBand(score) {
  if (score == null) return { word: 'not available' };
  if (score < 30)    return { word: 'Low pressure' };
  if (score < 60)    return { word: 'Moderate' };
  if (score < 80)    return { word: 'Elevated' };
  return { word: 'High pressure' };
}

module.exports = { TABS, STABLES, CHAIN_LABEL, FAMILY_LABEL, AGENCY_SHORT, srpiBand };
