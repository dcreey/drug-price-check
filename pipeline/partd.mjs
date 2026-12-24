// Medicare Part D, from CMS's quarterly "Prescription Drug Plan Formulary, Pharmacy Network, and Pricing
// Information" public use file (SPUF). Runs when a new quarter is published (about 2.5 GB zipped) and writes
// one small file, data/derived/partd.json, that the weekly build reuses until the next quarter.
//
// What it keeps:
//   - prices: for each drug product (RxNorm SCD, generic and brand NDCs apart), the spread of what plans pay
//     pharmacies per unit (UNIT_COST: average unit cost at in-area retail pharmacies, without the dispensing fee
//     and without manufacturer discounts). One value per plan (its NDCs averaged), then p10 / median / p90.
//   - formularies: each product's tier on each formulary, and whether it needs prior authorization, has a
//     quantity limit or step therapy.
//   - plans: name, premium, deductible, formulary, and cost sharing per tier (initial coverage), by state; the
//     counties a local Medicare Advantage plan is offered in (c), and county names (geographic locator file).
//
// Usage: node pipeline/partd.mjs [--spuf data/raw/spuf] [--rxnorm data/raw/rxnorm/rrf] [--out data/derived/partd.json]
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { zipLines } from './lib/io.mjs';
import { loadRxNorm } from './lib/rxnorm.mjs';
import { percentile } from '../site/js/core.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? a.concat([[v.slice(2), all[i + 1]]]) : a), []));
const ROOT = new URL('..', import.meta.url).pathname;
const SPUF = args.spuf || join(ROOT, 'data/raw/spuf');
const RX = args.rxnorm || join(ROOT, 'data/raw/rxnorm/rrf');
const OUT = args.out || join(ROOT, 'data/derived/partd.json');

function findZip(prefix) {
  const f = readdirSync(SPUF).find((n) => n.toLowerCase().startsWith(prefix) && n.endsWith('.zip'));
  if (!f) throw new Error(`No "${prefix}..." zip in ${SPUF}`);
  return join(SPUF, f);
}

async function* rows(zip) {
  let header = null;
  for await (const line of zipLines(zip)) {
    if (!line) continue;
    const f = line.split('|');
    if (!header) { header = f; continue; }
    yield f;
  }
}

export async function buildPartD() {
  const t0 = Date.now();
  const rx = await loadRxNorm(RX);
  console.log(`RxNorm loaded: ${rx.ndc.size} NDCs (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  const manifest = existsSync(join(SPUF, 'manifest.json')) ? JSON.parse(readFileSync(join(SPUF, 'manifest.json'), 'utf8')) : {};

  // NDC -> product key ("<rxcui>|g" or "<rxcui>|b")
  const keyCache = new Map();
  function keyOf(ndc) {
    if (keyCache.has(ndc)) return keyCache.get(ndc);
    const cui = rx.ndc.get(ndc);
    const p = cui ? rx.productOfCui(cui) : null;
    const k = p ? `${p.product}|${p.brandCui ? 'b' : 'g'}` : null;
    keyCache.set(ndc, k);
    return k;
  }

  // ---- Plans
  const plans = new Map(); // planId -> plan
  const planStates = new Map(); // planId -> Set(state)
  const geo = { pdp: new Map(), ma: new Map() }; // region code -> Set(state name)
  const stateAbbr = STATE_ABBR;
  const counties = {}; // county code -> [state, county name]
  for await (const f of rows(findZip('geographic locator'))) {
    const [code, statename, county, maRegion, , pdpRegion] = f;
    const st = stateAbbr[statename];
    if (!st) continue;
    if (/^\d{5}$/.test(code)) counties[code] = [st, county.trim()];
    if (!geo.pdp.has(pdpRegion)) geo.pdp.set(pdpRegion, new Set());
    geo.pdp.get(pdpRegion).add(st);
    if (!geo.ma.has(maRegion)) geo.ma.set(maRegion, new Set());
    geo.ma.get(maRegion).add(st);
  }
  const formularyIds = new Map(); // formulary id -> index
  for await (const f of rows(findZip('plan information'))) {
    const [contract, plan, segment, contractName, planName, formulary, premium, deductible, maRegion, pdpRegion, state, countyCode, snp, suppressed] = f;
    if (suppressed === 'Y') continue;
    const id = `${contract}-${plan}-${segment}`;
    if (!formularyIds.has(formulary)) formularyIds.set(formulary, formularyIds.size);
    if (!plans.has(id)) {
      plans.set(id, { id, name: planName.trim(), org: contractName.trim(), f: formularyIds.get(formulary), premium: num(premium), deductible: num(deductible), snp: +snp || 0, type: contract[0] });
      planStates.set(id, new Set());
    }
    const sts = planStates.get(id);
    // Local Medicare Advantage plans (H) are offered county by county; regional PPOs (R) and drug plans (S) region-wide.
    if (contract[0] === 'H' && /^\d{5}$/.test(countyCode.trim())) (plans.get(id).c ||= new Set()).add(countyCode.trim());
    if (contract[0] === 'H' && state.trim()) sts.add(state.trim());
    else if (contract[0] === 'S') for (const s of geo.pdp.get(pdpRegion.trim()) || []) sts.add(s);
    else if (contract[0] === 'R') for (const s of geo.ma.get(maRegion.trim()) || []) sts.add(s);
  }
  console.log(`Plans: ${plans.size}, formularies: ${formularyIds.size}`);

  // ---- Cost sharing per plan, tier and days supply (initial coverage phase, coverage level 1)
  for await (const f of rows(findZip('beneficiary cost'))) {
    const [contract, plan, segment, level, tier, days, tPref, aPref, minPref, maxPref, tStd, aStd, minStd, maxStd, tMailPref, aMailPref, , , tMail, aMail, , , specialty, dedApplies] = f;
    const p = plans.get(`${contract}-${plan}-${segment}`);
    if (!p || level !== '1' || (days !== '1' && days !== '2')) continue;
    const d = days === '1' ? 30 : 90;
    p.cost = p.cost || {};
    p.cost[tier] = p.cost[tier] || {};
    p.cost[tier][d] = {
      pref: costRow(tPref, aPref, minPref, maxPref),
      std: costRow(tStd, aStd, minStd, maxStd),
      mail: costRow(tMailPref, aMailPref) || costRow(tMail, aMail),
      ded: dedApplies === 'Y' ? 1 : 0,
      spec: specialty === 'Y' ? 1 : 0,
    };
  }

  // ---- Formularies: tier and restrictions for each product on each formulary
  const nF = formularyIds.size;
  const tiers = new Map(); // product rxcui -> Uint8Array(nF) of tier (0 = not on formulary)
  const flags = new Map(); // product rxcui -> Uint8Array(nF) of bits: 1 prior auth, 2 quantity limit, 4 step therapy
  const genericTier = new Map(); // product -> whether the tier came from a generic NDC (generic beats brand)
  const selected = new Set();
  for await (const f of rows(findZip('basic drugs formulary'))) {
    // The file lists one representative NDC per RxCUI, so map by its RXCUI column, falling back to the NDC.
    const [formulary, , , rxcui, ndc, tier, ql, , , pa, st, sel] = f;
    const fi = formularyIds.get(formulary);
    if (fi === undefined) continue;
    const pr = rx.productOfCui(rxcui);
    const k = pr ? `${pr.product}|${pr.brandCui ? 'b' : 'g'}` : keyOf(ndc);
    if (!k) continue;
    const [cui, gb] = k.split('|');
    if (sel === 'Y') selected.add(cui);
    if (!tiers.has(cui)) { tiers.set(cui, new Uint8Array(nF)); flags.set(cui, new Uint8Array(nF)); genericTier.set(cui, new Uint8Array(nF)); }
    const T = tiers.get(cui), F = flags.get(cui), G = genericTier.get(cui);
    const t = +tier || 0;
    const isG = gb === 'g' ? 1 : 0;
    const bits = (pa === 'Y' ? 1 : 0) | (ql === 'Y' ? 2 : 0) | (st === 'Y' ? 4 : 0);
    // Keep the lowest tier, preferring a generic NDC's entry over a brand's.
    if (T[fi] === 0 || isG > G[fi] || (isG === G[fi] && t < T[fi])) { T[fi] = t; F[fi] = bits; G[fi] = isG; }
  }
  console.log(`Formulary entries for ${tiers.size} products`);

  // ---- Prices: the file is grouped by plan, so average each product's NDCs within a plan, then collect one
  // value per plan. Values are kept as integer hundredths of a cent to save memory.
  const values = new Map(); // "<key>|<days>" -> number[] (per-plan unit costs, x10000)
  let curPlan = null;
  let acc = new Map();
  const flush = () => {
    for (const [k, [sum, n]] of acc) {
      if (!values.has(k)) values.set(k, []);
      values.get(k).push(Math.round((sum / n) * 10000));
    }
    acc = new Map();
  };
  let n = 0;
  for await (const f of rows(findZip('pricing file'))) {
    const [contract, plan, segment, ndc, days, unit] = f;
    if (days !== '30' && days !== '90') continue;
    const pid = contract + plan + segment;
    if (pid !== curPlan) { flush(); curPlan = pid; }
    const k = keyOf(ndc);
    if (!k) continue;
    const v = parseFloat(unit);
    if (!(v > 0)) continue;
    const kk = `${k}|${days}`;
    const a = acc.get(kk);
    if (a) { a[0] += v; a[1]++; } else acc.set(kk, [v, 1]);
    if (++n % 10000000 === 0) console.log(`  pricing rows: ${n / 1e6}M`);
  }
  flush();
  console.log(`Pricing: ${n} rows used, ${values.size} product/day groups (${((Date.now() - t0) / 1000).toFixed(0)}s)`);

  const prices = {};
  for (const [k, arr] of values) {
    const [cui, gb, days] = k.split('|');
    arr.sort((a, b) => a - b);
    const q = (p) => +(percentile(arr, p) / 10000).toFixed(5);
    prices[cui] = prices[cui] || {};
    prices[cui][gb] = prices[cui][gb] || {};
    prices[cui][gb][days] = [q(0.1), q(0.5), q(0.9), arr.length];
  }

  const products = {};
  const allCuis = new Set([...Object.keys(prices), ...tiers.keys()]);
  for (const cui of allCuis) {
    const e = {};
    if (prices[cui]) e.price = prices[cui];
    if (tiers.has(cui)) {
      e.tiers = Array.from(tiers.get(cui), (t) => (t > 9 ? '9' : String(t))).join('');
      const fl = flags.get(cui);
      if (fl.some((x) => x)) e.flags = Array.from(fl, String).join('');
    }
    if (selected.has(cui)) e.selected = 1;
    products[cui] = e;
  }

  const byState = {};
  for (const [id, p] of plans) {
    for (const st of planStates.get(id)) (byState[st] = byState[st] || []).push(id);
  }

  const out = {
    source: {
      name: 'Medicare Part D Prescription Drug Plan Formulary, Pharmacy Network, and Pricing Information (quarterly)',
      publisher: 'Centers for Medicare & Medicaid Services',
      url: manifest.url || null,
      period: manifest.period || null,
      file: manifest.file || null,
      built: new Date().toISOString().slice(0, 10),
    },
    formularies: [...formularyIds.keys()],
    products,
    plans: Object.fromEntries([...plans].map(([id, p]) => [id, p.c ? { ...p, c: [...p.c].sort() } : p])),
    byState,
    counties,
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(out));
  console.log(`Wrote ${OUT}: ${Object.keys(products).length} products, ${plans.size} plans (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
}

function num(s) {
  const v = parseFloat(s);
  return isFinite(v) ? v : null;
}

function costRow(type, amt, min, max) {
  const t = +type;
  if (t !== 1 && t !== 2) return null;
  const r = [t, num(amt) || 0];
  const mn = num(min), mx = num(max);
  if (mn || mx) r.push(mn || 0, mx || 0);
  return r;
}

const STATE_ABBR = {
  Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE',
  'District of Columbia': 'DC', 'Washington D.C.': 'DC', Florida: 'FL', Georgia: 'GA', Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA',
  Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN',
  Mississippi: 'MS', Missouri: 'MO', Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ',
  'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR',
  Pennsylvania: 'PA', 'Rhode Island': 'RI', 'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT',
  Vermont: 'VT', Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY', 'Puerto Rico': 'PR',
  'Virgin Islands': 'VI', Guam: 'GU', 'American Samoa': 'AS', 'Northern Mariana Islands': 'MP',
};

if (import.meta.url === `file://${process.argv[1]}`) {
  buildPartD().catch((e) => { console.error(e); process.exit(1); });
}
