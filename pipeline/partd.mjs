// Parse CMS quarterly Part D SPUF archives into data/derived/partd.json.
// Usage: node pipeline/partd.mjs [--spuf data/raw/spuf] [--rxnorm data/raw/rxnorm/rrf] [--out data/derived/partd.json]
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { zipLines, parseArgs, readJson } from './lib/io.mjs';
import { loadRxNorm } from './lib/rxnorm.mjs';
import { percentile } from '../site/js/core.mjs';

const args = parseArgs();
const ROOT = new URL('..', import.meta.url).pathname;
const SPUF = args.spuf || join(ROOT, 'data/raw/spuf');
const RX = args.rxnorm || join(ROOT, 'data/raw/rxnorm/rrf');
const OUT = args.out || join(ROOT, 'data/derived/partd.json');

const num = (s) => { const v = parseFloat(s); return Number.isFinite(v) ? v : null; };
function costRow(type, amt, min, max) {
  const t = +type, a = num(amt);
  if ((t !== 1 && t !== 2) || a == null) return null;
  const mn = num(min), mx = num(max);
  return mn || mx ? [t, a, mn || 0, mx || 0] : [t, a];
}

function findZip(prefix) {
  const f = readdirSync(SPUF).find((n) => n.toLowerCase().startsWith(prefix) && n.endsWith('.zip'));
  if (!f) throw new Error(`No "${prefix}..." zip in ${SPUF}`);
  return join(SPUF, f);
}

async function* rows(zip) {
  let header = false;
  for await (const line of zipLines(zip)) {
    if (!line) continue;
    if (!header) { header = true; continue; }
    yield line.split('|');
  }
}

async function loadPlansAndGeo() {
  const plans = new Map(), planStates = new Map(), geo = { pdp: new Map(), ma: new Map() }, counties = {};
  const addSet = (m, k, v) => (m.get(k) || (m.set(k, new Set()), m.get(k))).add(v);
  for await (const [code, statename, county, maRegion, , pdpRegion] of rows(findZip('geographic locator'))) {
    const st = STATE_ABBR[statename];
    if (!st) continue;
    if (/^\d{5}$/.test(code)) counties[code] = [st, county.trim()];
    addSet(geo.pdp, pdpRegion, st);
    addSet(geo.ma, maRegion, st);
  }
  const formularyIds = new Map();
  for await (const [contract, plan, segment, contractName, planName, formulary, premium, deductible, maRegion, pdpRegion, state, countyCode, snp, suppressed] of rows(findZip('plan information'))) {
    if (suppressed === 'Y') continue;
    const id = `${contract}-${plan}-${segment}`;
    if (!formularyIds.has(formulary)) formularyIds.set(formulary, formularyIds.size);
    if (!plans.has(id)) {
      plans.set(id, { id, name: planName.trim(), org: contractName.trim(), f: formularyIds.get(formulary), premium: num(premium), deductible: num(deductible), snp: +snp || 0, type: contract[0] });
      planStates.set(id, new Set());
    }
    const sts = planStates.get(id);
    // Local MA plans (H) are county-scoped; regional PPOs (R) and PDPs (S) are region-wide.
    if (contract[0] === 'H' && /^\d{5}$/.test(countyCode.trim())) (plans.get(id).c ||= new Set()).add(countyCode.trim());
    if (contract[0] === 'H' && state.trim()) sts.add(state.trim());
    else if (contract[0] === 'S') for (const s of geo.pdp.get(pdpRegion.trim()) || []) sts.add(s);
    else if (contract[0] === 'R') for (const s of geo.ma.get(maRegion.trim()) || []) sts.add(s);
  }
  console.log(`Plans: ${plans.size}, formularies: ${formularyIds.size}`);
  return { plans, planStates, formularyIds, counties };
}

async function loadCostSharing(plans) {
  for await (const [contract, plan, segment, level, tier, days, tPref, aPref, minPref, maxPref, tStd, aStd, minStd, maxStd, tMailPref, aMailPref, , , tMail, aMail, , , specialty, dedApplies] of rows(findZip('beneficiary cost'))) {
    const p = plans.get(`${contract}-${plan}-${segment}`);
    if (!p || level !== '1' || (days !== '1' && days !== '2')) continue;
    ((p.cost ||= {})[tier] ||= {})[days === '1' ? 30 : 90] = {
      pref: costRow(tPref, aPref, minPref, maxPref),
      std: costRow(tStd, aStd, minStd, maxStd),
      mail: costRow(tMailPref, aMailPref) || costRow(tMail, aMail),
      ded: dedApplies === 'Y' ? 1 : 0,
      spec: specialty === 'Y' ? 1 : 0,
    };
  }
}

async function loadFormularies(formularyIds, rx, keyOf) {
  const nF = formularyIds.size, tiers = new Map(), flags = new Map(), genericTier = new Map(), selected = new Set();
  for await (const [formulary, , , rxcui, ndc, tier, ql, , , pa, st, sel] of rows(findZip('basic drugs formulary'))) {
    const fi = formularyIds.get(formulary);
    if (fi === undefined) continue;
    const pr = rx.productOfCui(rxcui);
    const k = pr ? `${pr.product}|${pr.brandCui ? 'b' : 'g'}` : keyOf(ndc);
    if (!k) continue;
    const [cui, gb] = k.split('|');
    if (sel === 'Y') selected.add(cui);
    if (!tiers.has(cui)) { tiers.set(cui, new Uint8Array(nF)); flags.set(cui, new Uint8Array(nF)); genericTier.set(cui, new Uint8Array(nF)); }
    const T = tiers.get(cui), F = flags.get(cui), G = genericTier.get(cui);
    const t = +tier || 0, isG = gb === 'g' ? 1 : 0;
    const bits = (pa === 'Y' ? 1 : 0) | (ql === 'Y' ? 2 : 0) | (st === 'Y' ? 4 : 0);
    // Prefer generic tier entries over brand, then lowest tier number.
    if (T[fi] === 0 || isG > G[fi] || (isG === G[fi] && t < T[fi])) { T[fi] = t; F[fi] = bits; G[fi] = isG; }
  }
  console.log(`Formulary entries for ${tiers.size} products`);
  return { tiers, flags, selected };
}

async function loadPricing(keyOf, t0) {
  // Stream grouped by plan; store integer hundredths of a cent per plan to bound memory.
  const values = new Map();
  let curPlan = null, acc = new Map(), n = 0;
  const flush = () => {
    for (const [k, [sum, cnt]] of acc) (values.get(k) || (values.set(k, []), values.get(k))).push(Math.round((sum / cnt) * 10000));
    acc = new Map();
  };
  for await (const [contract, plan, segment, ndc, days, unit] of rows(findZip('pricing file'))) {
    if (days !== '30' && days !== '90') continue;
    const pid = contract + plan + segment;
    if (pid !== curPlan) { flush(); curPlan = pid; }
    const k = keyOf(ndc), v = parseFloat(unit);
    if (!k || !(v > 0)) continue;
    const kk = `${k}|${days}`, a = acc.get(kk);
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
    ((prices[cui] ||= {})[gb] ||= {})[days] = [q(0.1), q(0.5), q(0.9), arr.length];
  }
  return prices;
}

export async function buildPartD() {
  const t0 = Date.now();
  const rx = await loadRxNorm(RX);
  console.log(`RxNorm loaded: ${rx.ndc.size} NDCs (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  const manifest = readJson(join(SPUF, 'manifest.json')) || {};
  const keyCache = new Map();
  const keyOf = (ndc) => {
    if (keyCache.has(ndc)) return keyCache.get(ndc);
    const cui = rx.ndc.get(ndc), p = cui ? rx.productOfCui(cui) : null;
    const k = p ? `${p.product}|${p.brandCui ? 'b' : 'g'}` : null;
    keyCache.set(ndc, k);
    return k;
  };
  const { plans, planStates, formularyIds, counties } = await loadPlansAndGeo();
  await loadCostSharing(plans);
  const { tiers, flags, selected } = await loadFormularies(formularyIds, rx, keyOf);
  const prices = await loadPricing(keyOf, t0);

  const products = {};
  for (const cui of new Set([...Object.keys(prices), ...tiers.keys()])) {
    const e = {};
    if (prices[cui]) e.price = prices[cui];
    if (tiers.has(cui)) {
      e.tiers = Array.from(tiers.get(cui), (t) => (t > 9 ? '9' : String(t))).join('');
      const fl = flags.get(cui);
      if (fl.some(Boolean)) e.flags = Array.from(fl, String).join('');
    }
    if (selected.has(cui)) e.selected = 1;
    products[cui] = e;
  }
  const byState = {};
  for (const [id, sts] of planStates) for (const st of sts) (byState[st] ||= []).push(id);

  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify({
    source: {
      name: 'Medicare Part D Prescription Drug Plan Formulary, Pharmacy Network, and Pricing Information (quarterly)',
      publisher: 'Centers for Medicare & Medicaid Services',
      url: manifest.url || null, period: manifest.period || null, file: manifest.file || null,
      built: new Date().toISOString().slice(0, 10),
    },
    formularies: [...formularyIds.keys()],
    products,
    plans: Object.fromEntries([...plans].map(([id, p]) => [id, p.c ? { ...p, c: [...p.c].sort() } : p])),
    byState, counties,
  }));
  console.log(`Wrote ${OUT}: ${Object.keys(products).length} products, ${plans.size} plans (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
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

if (import.meta.url === `file://${process.argv[1]}`) buildPartD().catch((e) => { console.error(e); process.exit(1); });
