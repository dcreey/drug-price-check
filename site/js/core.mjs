// Drug Price Check: the logic shared by the website and the tests (node --test).
// No dependencies, no network calls. Two jobs:
//   1. Matching: turn what a person types ("lipitor 20", "hctz", "metformin er") into drug products.
//   2. Price math: turn per-unit public prices into prices for a fill, and compare them with a copay.
// Every number here is an estimate from public data; the page says so next to each one.

// ---------------------------------------------------------------------------------------------
// Assumptions. Each one is explained on the page and in RESEARCH.md; a pharmacist should check them.
// ---------------------------------------------------------------------------------------------
export const ASSUMPTIONS = {
  // What it costs a pharmacy to fill one prescription (staff, rent, software), as state Medicaid programs
  // pay it: most states' "professional dispensing fee" is about $10 to $13 (medicaid.gov, quarter ending
  // September 2026). Used for "what a fair cash price looks like".
  dispensingFee: 11.0,
  dispensingFeeRange: [10, 13],
  // What Medicare drug plans pay pharmacies to fill a generic: median $0.30 in the Medicare Part D
  // pharmacy network file (2026 Q3, 1.6 million sampled pharmacy-plan pairs). Shown as a contrast only.
  partDDispensingFee: 0.3,
  // Cost Plus Drugs (Mark Cuban Cost Plus Drug Company) publishes its formula: its own cost + 15%
  // + a pharmacy fee + shipping. Its own cost isn't public, so NADAC stands in for it.
  costPlus: { markup: 0.15, pharmacyFee: 5.0, shipping: 5.25 },
};

// ---------------------------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------------------------

// Everyday words and abbreviations mapped to the words RxNorm uses. Keys and values are lower case.
export const ALIASES = {
  hctz: 'hydrochlorothiazide',
  asa: 'aspirin',
  apap: 'acetaminophen',
  ntg: 'nitroglycerin',
  levo: 'levothyroxine',
  mtx: 'methotrexate',
  smx: 'sulfamethoxazole',
  tmp: 'trimethoprim',
  pcn: 'penicillin',
  amox: 'amoxicillin',
  er: 'extended release',
  xr: 'extended release',
  xl: 'extended release',
  sr: 'extended release',
  cr: 'extended release',
  la: 'extended release',
  dr: 'delayed release',
  ec: 'delayed release',
  odt: 'disintegrating',
  tab: 'tablet',
  tabs: 'tablet',
  tablets: 'tablet',
  cap: 'capsule',
  caps: 'capsule',
  capsules: 'capsule',
  soln: 'solution',
  susp: 'suspension',
  inj: 'injection',
  mcg: 'mcg',
  ug: 'mcg',
  units: 'unt',
  unit: 'unt',
  iu: 'unt',
};

// Words that carry no meaning in a search ("mg" in "10 mg", "oral").
const STOP = new Set(['mg', 'oral', 'the', 'of', 'and', 'with', 'for', 'a', 'drug', 'generic', 'pill', 'pills', 'rx']);

/** Lower case, split numbers from units ("10mg" -> "10 mg"), drop punctuation except decimal points. */
export function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/(\d)([a-z%])/g, '$1 $2')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/[^a-z0-9.%]+/g, ' ')
    .replace(/(^|\s)\.+|\.+(\s|$)/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * The parts of a search: words (aliases expanded, filler dropped) and strengths. A strength is an array of
 * numbers it may be written as in RxNorm, which uses mg and mg/mL: "50 mcg" -> [50, 0.05];
 * "400 mg/5 mL" -> [80]; "0.1%" -> [0.1, 1] (0.1% = 1 mg/mL or 1 mg/g).
 */
export function queryTokens(query) {
  const words = [];
  for (const word of normalize(query).split(' ')) {
    if (!word) continue;
    for (const w of (ALIASES[word] || word).split(' ')) words.push(w);
  }
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (isNumber(w)) {
      const n = parseFloat(w);
      const u = words[i + 1];
      if ((u === 'mg' || u === 'mcg') && isNumber(words[i + 2] || '') && words[i + 3] === 'ml') {
        const per = n / parseFloat(words[i + 2]);
        out.push(u === 'mcg' ? [per, per / 1000] : [per]);
        i += 3;
      } else if (u === 'mcg') { out.push([n, n / 1000]); i += 1; }
      else if (u === 'mg' && n < 1) { out.push([n, n * 1000]); i += 1; }
      else if (u === '%') { out.push([n, n * 10]); i += 1; }
      else out.push([n]);
      continue;
    }
    if (!STOP.has(w) && w !== '%' && w !== 'ml') out.push(w);
  }
  return out;
}

/** Words a product can be found by (from its names); used by the pipeline and the page alike. */
export function termTokens(text) {
  const out = new Set();
  for (const word of normalize(text).split(' ')) {
    if (!word || STOP.has(word)) continue;
    out.add(word);
  }
  return out;
}

function isNumber(w) {
  return /^\d+(\.\d+)?$/.test(w);
}

/**
 * Rank products for a search. Each product is { id, name, ingredients: [..], brands: [..], terms: Set|string }.
 * Every word of the search must match a word of the product: numbers exactly ("10" isn't "100"), words by
 * prefix ("atorva" finds atorvastatin). Products whose ingredient or brand matches the first word come first,
 * then single-ingredient products, then by strength.
 * Returns [{ product, score }] best first.
 */
export function search(products, query, limit = 50) {
  const tokens = queryTokens(query);
  if (tokens.length === 0) return [];
  const words = tokens.filter((t) => typeof t === 'string');
  const results = [];
  for (const p of products) {
    const terms = p._terms || (p._terms = toTermList(p));
    let score = 0;
    let ok = true;
    for (const t of tokens) {
      let best = 0;
      if (Array.isArray(t)) {
        for (const term of terms) {
          if (isNumber(term) && t.some((n) => Math.abs(parseFloat(term) - n) <= 1e-9 * Math.max(1, n))) { best = 3; break; }
        }
      } else {
        for (const term of terms) {
          if (term === t) { best = 3; break; }
          if (t.length >= 2 && term.startsWith(t)) best = Math.max(best, 2);
        }
      }
      if (best === 0) { ok = false; break; }
      score += best;
    }
    if (!ok) continue;
    // Prefer a product whose ingredient or brand is what was typed, over one that merely contains it.
    if (words.length) {
      const first = words[0];
      const names = (p.ingredients || []).concat(p.brands || []).map((n) => normalize(n));
      if (names.some((n) => n === words.join(' '))) score += 6;
      else if (names.some((n) => n === first || n.startsWith(first + ' '))) score += 4;
      else if (names.some((n) => n.split(' ').some((w) => w.startsWith(first)))) score += 2;
    }
    if ((p.ingredients || []).length === 1) score += 1;
    if (p.price) score += 1; // has a NADAC price
    // Plain forms first: immediate-release tablets and capsules, unless the search asks for something else.
    const lname = (p.name || '').toLowerCase();
    if (/\boral\b/.test(lname)) score += 1;
    if (!words.includes('extended') && !/extended release|\d+ hr |modified|osmotic|pack|kit/.test(lname)) score += 1;
    if (/oral (tablet|capsule)$/.test(lname)) score += 0.5;
    results.push({ product: p, score });
  }
  results.sort((a, b) => b.score - a.score || strengthOf(a.product) - strengthOf(b.product) || a.product.name.localeCompare(b.product.name));
  return results.slice(0, limit);
}

function toTermList(p) {
  if (p.terms instanceof Set) return [...p.terms];
  if (Array.isArray(p.terms)) return p.terms;
  const set = termTokens([p.name, (p.ingredients || []).join(' '), (p.brands || []).join(' '), p.terms || ''].join(' '));
  return [...set];
}

/** The first number in a product's name (its strength), for sorting 5 mg before 10 mg. */
export function strengthOf(p) {
  const m = /(\d+(?:\.\d+)?) ?(mg|mcg|units|meq|g\b|%)/i.exec(p.name || '') || /(\d+(?:\.\d+)?)/.exec(p.name || '');
  return m ? parseFloat(m[1]) : Infinity;
}

/** "atorvastatin 10 MG Oral Tablet" -> "Atorvastatin 10 mg oral tablet" (RxNorm names, made readable). */
export function prettyName(rxName) {
  const units = { MG: 'mg', ML: 'mL', MCG: 'mcg', UNT: 'units', ACTUAT: 'actuation', HR: 'hr', MEQ: 'mEq', MMOL: 'mmol', GM: 'g', 'MG/ML': 'mg/mL', 'MG/MG': 'mg/mg', 'MG/HR': 'mg/hr', 'UNT/ML': 'units/mL', 'MG/ACTUAT': 'mg/actuation', 'MCG/ACTUAT': 'mcg/actuation', 'MCG/ML': 'mcg/mL', 'MCG/HR': 'mcg/hr', 'MEQ/ML': 'mEq/mL', 'UNT/MG': 'units/mg', 'MG/24HR': 'mg/24 hr', 'MCG/24HR': 'mcg/24 hr' };
  // Some RxNorm names start with the approval number that tells otherwise identical inhalers apart ("NDA020503 200 ACTUAT ...").
  const words = String(rxName || '').replace(/^(NDA|ANDA|BLA)\d+ /, '').split(' ').map((w) => {
    if (units[w]) return units[w];
    const bare = w.replace(/[,;)]+$/, '');
    if (bare !== w && units[bare]) return units[bare] + w.slice(bare.length);
    if (/^[A-Z][a-z]/.test(w)) return w.toLowerCase(); // Oral, Tablet, Extended, Release
    return w;
  });
  const s = words.join(' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------------------------------------------------------------------------------------------
// Price math
// ---------------------------------------------------------------------------------------------

/** Round to cents, the way a price is shown. */
export function cents(x) {
  return Math.round(x * 100) / 100;
}

/** Format dollars: $4.08, or $0.023 for small per-unit prices. */
export function money(x, perUnit = false) {
  if (x == null || !isFinite(x)) return '—';
  if (perUnit && Math.abs(x) < 1) {
    let s = x < 0.1 ? x.toPrecision(3) : x.toFixed(3);
    if (s.includes('e')) s = x.toFixed(6);
    while (s.endsWith('0') && s.split('.')[1].length > 2) s = s.slice(0, -1);
    return '$' + s;
  }
  return '$' + cents(x).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * A sensible starting quantity for a fill: one tablet or capsule a day for the days supply. Anything else has
 * no safe default (NADAC prices liquids per mL, creams and many inhalers per gram, and "each" can mean one
 * blister of a Diskus or one patch), so the person enters the amount on the label.
 */
export function defaultQuantity(unit, days = 30, name = '') {
  if (unit === 'EA' && /tablet|capsule/i.test(name) && !/pack|kit/i.test(name)) return days;
  return null;
}

/** What one unit is called, for "30 tablets" or "10 mL". */
export function unitLabel(unit, name = '', n = 2) {
  if (unit === 'ML') return 'mL';
  if (unit === 'GM') return 'g';
  if (/capsule/i.test(name)) return n === 1 ? 'capsule' : 'capsules';
  if (/tablet/i.test(name)) return n === 1 ? 'tablet' : 'tablets';
  return n === 1 ? 'unit' : 'units';
}

/** Pharmacy's cost for the drug alone: NADAC per unit x units. */
export function acquisitionCost(nadacPerUnit, quantity) {
  if (!(nadacPerUnit >= 0) || !(quantity > 0)) return null;
  return nadacPerUnit * quantity;
}

/** A fair cash price: what the pharmacy paid for the drug plus a typical fee for filling it. */
export function fairCashPrice(nadacPerUnit, quantity, fee = ASSUMPTIONS.dispensingFee) {
  const drug = acquisitionCost(nadacPerUnit, quantity);
  return drug == null ? null : drug + fee;
}

/** A Cost Plus Drugs-style price: drug cost + 15% + pharmacy fee + shipping (one order, one drug). */
export function costPlusEstimate(nadacPerUnit, quantity, cp = ASSUMPTIONS.costPlus) {
  const drug = acquisitionCost(nadacPerUnit, quantity);
  if (drug == null) return null;
  return { total: drug * (1 + cp.markup) + cp.pharmacyFee + cp.shipping, drug, markup: drug * cp.markup, pharmacyFee: cp.pharmacyFee, shipping: cp.shipping };
}

/** What Medicare drug plans pay a pharmacy for the fill: plan unit cost x units + their small dispensing fee. */
export function medicarePlanCost(unitCost, quantity, fee = ASSUMPTIONS.partDDispensingFee) {
  if (!(unitCost >= 0) || !(quantity > 0)) return null;
  return unitCost * quantity + fee;
}

/**
 * Compare a copay with the cash estimates. Returns { cheapest, savings, verdict } where verdict is one of:
 *   'cash-cheaper'  the copay is more than a cash estimate by at least $2 and 10%
 *   'about-same'    within that margin
 *   'copay-cheaper' the copay is less than every cash estimate
 *   null            nothing to compare
 * The margin keeps the page from calling a few cents a saving, since every estimate is rough.
 */
export function compareCopay(copay, options) {
  const valid = (options || []).filter((o) => o && o.price != null && isFinite(o.price));
  if (typeof copay !== 'number' || !(copay >= 0) || valid.length === 0) return { cheapest: null, savings: 0, verdict: null };
  const cheapest = valid.reduce((a, b) => (b.price < a.price ? b : a));
  const diff = copay - cheapest.price;
  const margin = Math.max(2, 0.1 * copay);
  let verdict;
  if (diff >= margin) verdict = 'cash-cheaper';
  else if (diff <= -margin) verdict = 'copay-cheaper';
  else verdict = 'about-same';
  return { cheapest, savings: cents(Math.max(0, diff)), verdict };
}

/**
 * What a Medicare member pays at the counter for a tier, from the plan's cost-sharing row:
 * copay as is, coinsurance as a share of the plan's price (with any minimum and maximum).
 * row = { type: 1|2, amt, min, max } (Part D beneficiary cost file; type 1 = copay, 2 = coinsurance).
 */
export function memberCost(row, planPrice) {
  if (!row || !row.type) return null;
  if (row.type === 1) return row.amt;
  if (row.type === 2) {
    if (planPrice == null) return null;
    let v = row.amt * planPrice;
    if (row.min) v = Math.max(v, row.min);
    if (row.max) v = Math.min(v, row.max);
    return v;
  }
  return null;
}

/** Percentile of a sorted numeric array (nearest-rank on 0..n-1, linear between). */
export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

/** Which of the price-detail files (data/p/<n>.json) holds a product. The pipeline writes with it; the page reads with it. */
export function shardOf(id, shards = 64) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % shards;
}

// ---------------------------------------------------------------------------------------------
// Drugs (the strengths of one ingredient and form, grouped by pipeline/lib/group.mjs) and the address bar
// ---------------------------------------------------------------------------------------------

/** Read site/data/index.json (v2) into { products, groups }. Each group lists its products, lowest strength first. */
export function parseIndex(index) {
  const groups = (index.groups || []).map(([slug, name, defaultId], i) => ({ i, slug, name, defaultId, products: [] }));
  const products = (index.products || []).map(([id, name, ing, brands, extra, flags, g, strength, unit, perUnit]) => ({
    id, name, ingredients: ing ? ing.split(' / ') : [], brands: brands ? brands.split(' / ') : [], terms: extra, flags,
    price: flags & 1, g, strength, unit, perUnit,
  }));
  for (const p of products) if (groups[p.g]) groups[p.g].products.push(p);
  for (const g of groups) {
    g.products.sort((a, b) => strengthOf(a) - strengthOf(b) || a.name.localeCompare(b.name, 'en', { numeric: true }));
    g.brands = [...new Set(g.products.flatMap((p) => p.brands))].sort();
    g.default = g.products.find((p) => p.id === g.defaultId) || g.products[0];
  }
  return { products, groups, bySlug: new Map(groups.map((g) => [g.slug, g])), byId: new Map(products.map((p) => [p.id, p])) };
}

/**
 * Search, one result per drug. A strength in the search ("atorvastatin 20") picks that strength; otherwise the
 * drug's default strength is shown. Returns [{ group, product }] best first.
 */
export function searchDrugs(catalog, query, limit = 40) {
  const found = search(catalog.products, query, Infinity);
  const hasNumber = queryTokens(query).some(Array.isArray);
  const seen = new Map();
  for (const { product } of found) {
    const group = catalog.groups[product.g];
    if (!group) continue;
    if (!seen.has(group)) seen.set(group, { group, product, matched: new Set() });
    seen.get(group).matched.add(product.id);
  }
  const out = [];
  for (const r of seen.values()) {
    if (!hasNumber && r.matched.has(r.group.default.id)) r.product = r.group.default;
    out.push({ group: r.group, product: r.product });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * The price a search result shows: for a 30-day supply when the drug is a tablet or capsule (one a day), else per
 * unit. Generic NADAC -> cost-based cash price; brand NADAC only -> what pharmacies pay for the brand; Medicare
 * only -> what Medicare plans pay. Returns null when there is no public price.
 */
export function fillEstimate(product, days = 30) {
  const per = product.perUnit;
  if (per == null || !isFinite(per)) return null;
  const kind = product.flags & 1 ? 'generic' : product.flags & 2 ? 'brand' : 'medicare';
  const qty = defaultQuantity(product.unit, days, product.name);
  const label = { generic: 'cost-based cash price', brand: 'brand, what pharmacies pay', medicare: 'what Medicare plans pay' }[kind];
  let amount = null;
  if (qty) amount = kind === 'generic' ? fairCashPrice(per, qty) : kind === 'brand' ? acquisitionCost(per, qty) : medicarePlanCost(per, qty);
  return { kind, label, qty, amount, perUnit: per, unit: unitLabel(product.unit, product.name, 1), units: qty ? unitLabel(product.unit, product.name, qty) : null };
}

export const SUPPLIES = [30, 90];

/** The drug page's selections from its query string, Medicare state and plan included. The copay is never here. */
export function readDrugParams(search) {
  const q = new URLSearchParams(search);
  const days = parseInt(q.get('days'), 10);
  const qty = parseFloat(q.get('qty'));
  return {
    drug: q.get('drug') || '',
    strength: q.get('strength') || '',
    days: SUPPLIES.includes(days) ? days : 30,
    qty: qty > 0 && qty < 100000 ? qty : null,
    state: /^[A-Z]{2}$/.test(q.get('state') || '') ? q.get('state') : '',
    plan: /^[A-Z]\d{4}-\d{3}(-\d{3})?$/.test(q.get('plan') || '') ? q.get('plan') : '',
  };
}

/**
 * The drug page's address for a set of selections: drug and strength always (the default strength can change
 * when the data does, so a shared link names it); supply only if not 30 days; quantity only if typed and not the
 * default for that supply; the Medicare state and plan when chosen (the owner's call: they are selections). Never
 * the copay.
 */
export function drugQuery({ drug, strength, days = 30, qty = null, defaultQty = null, state = '', plan = '' }) {
  const q = new URLSearchParams();
  q.set('drug', drug);
  if (strength) q.set('strength', strength);
  if (days && days !== 30) q.set('days', String(days));
  if (qty != null && qty !== defaultQty) q.set('qty', String(+(+qty).toFixed(3)));
  if (state) q.set('state', state);
  if (state && plan) q.set('plan', plan);
  return '?' + q.toString();
}

/**
 * Where to check Cost Plus Drugs' real price. Their medication search has no address of its own (it opens over
 * the page and the address doesn't change, and ?search= is ignored), their per-drug page addresses don't follow
 * one pattern, and their terms forbid reading their site with software, so the link opens their medication
 * search page and its text says what to type (costPlusTerm). Nothing goes in the link.
 */
export function costPlusLink(term) {
  return { href: 'https://www.costplusdrugs.com/medications/', term, text: `Search Cost Plus Drugs for “${term}”` };
}

/** What to type in Cost Plus Drugs' search for a drug: its ingredients, plus "ER" for extended release. */
export function costPlusTerm(group) {
  const p = group.default || group.products[0];
  const ing = p.ingredients && p.ingredients.length ? p.ingredients.join(' ') : group.name;
  return ing + (/extended release/i.test(group.name) ? ' ER' : '');
}

/** Which price leads a drug's page and its search result: generic NADAC, else brand NADAC, else Medicare. */
export function headlineKind(d) {
  return d.nadac ? 'generic' : d.brandNadac ? 'brand' : 'medicare';
}
