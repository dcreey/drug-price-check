// Pure matching, price math, catalog parsing, and URL helpers shared by site and tests.
export const ASSUMPTIONS = {
  dispensingFee: 11.0, // typical state Medicaid dispensing fee ($10–$13)
  dispensingFeeRange: [10, 13],
  partDDispensingFee: 0.3, // median Part D generic dispensing fee
  costPlus: { markup: 0.15, pharmacyFee: 5.0, shipping: 5.25 },
};

export const ALIASES = {
  hctz: 'hydrochlorothiazide', asa: 'aspirin', apap: 'acetaminophen', ntg: 'nitroglycerin', levo: 'levothyroxine',
  mtx: 'methotrexate', smx: 'sulfamethoxazole', tmp: 'trimethoprim', pcn: 'penicillin', amox: 'amoxicillin',
  er: 'extended release', xr: 'extended release', xl: 'extended release', sr: 'extended release',
  cr: 'extended release', la: 'extended release', dr: 'delayed release', ec: 'delayed release',
  odt: 'disintegrating', tab: 'tablet', tabs: 'tablet', tablets: 'tablet', cap: 'capsule', caps: 'capsule',
  capsules: 'capsule', soln: 'solution', susp: 'suspension', inj: 'injection', mcg: 'mcg', ug: 'mcg',
  units: 'unt', unit: 'unt', iu: 'unt',
};

const STOP = new Set(['mg', 'oral', 'the', 'of', 'and', 'with', 'for', 'a', 'drug', 'generic', 'pill', 'pills', 'rx']);
const isNum = (w) => /^\d+(\.\d+)?$/.test(w);

export const normalize = (text) => String(text || '').toLowerCase()
  .replace(/(\d)([a-z%])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2')
  .replace(/[^a-z0-9.%]+/g, ' ').replace(/(^|\s)\.+|\.+(\s|$)/g, ' ').trim().replace(/\s+/g, ' ');

// Expand abbreviations and convert strengths to RxNorm's mg / mg/mL equivalents.
export function queryTokens(query) {
  const words = normalize(query).split(' ').filter(Boolean).flatMap((w) => (ALIASES[w] || w).split(' '));
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (isNum(w)) {
      const n = parseFloat(w);
      const u = words[i + 1];
      if ((u === 'mg' || u === 'mcg') && isNum(words[i + 2] || '') && words[i + 3] === 'ml') {
        const den = parseFloat(words[i + 2]);
        if (den > 0) out.push(u === 'mcg' ? [n / den, n / den / 1000] : [n / den]);
        i += 3;
      } else if (u === 'mcg') { out.push([n, n / 1000]); i++; }
      else if (u === 'mg' && n < 1) { out.push([n, n * 1000]); i++; }
      else if (u === '%') { out.push([n, n * 10]); i++; }
      else out.push([n]);
    } else if (!STOP.has(w) && w !== '%' && w !== 'ml') out.push(w);
  }
  return out;
}

export const termTokens = (text) => new Set(normalize(text).split(' ').filter((w) => w && !STOP.has(w)));

function matchTokens(terms, tokens) {
  let score = 0;
  for (const t of tokens) {
    let best = 0;
    if (Array.isArray(t)) {
      if (terms.some((term) => isNum(term) && t.some((n) => Math.abs(parseFloat(term) - n) <= 1e-9 * Math.max(1, n)))) best = 3;
    } else {
      for (const term of terms) {
        if (term === t) { best = 3; break; }
        if (t.length >= 2 && term.startsWith(t)) best = 2;
      }
    }
    if (!best) return 0;
    score += best;
  }
  return score;
}

const toTermList = (p) => (p.terms instanceof Set ? [...p.terms] : Array.isArray(p.terms) ? p.terms
  : [...termTokens([p.name, ...(p.ingredients || []), ...(p.brands || []), p.terms || ''].join(' '))]);

export function search(products, query, limit = 50) {
  const tokens = queryTokens(query);
  if (!tokens.length) return [];
  const words = tokens.filter((t) => typeof t === 'string');
  const phrase = words.join(' ');
  const first = words[0];
  const wantEr = words.includes('extended');
  const results = [];
  for (const p of products) {
    let score = matchTokens(p._terms ||= toTermList(p), tokens);
    if (!score) continue;
    if (words.length) {
      const names = [...(p.ingredients || []), ...(p.brands || [])].map(normalize);
      if (names.some((n) => n === phrase)) score += 6;
      else if (names.some((n) => n === first || n.startsWith(first + ' '))) score += 4;
      else if (names.some((n) => n.split(' ').some((w) => w.startsWith(first)))) score += 2;
    }
    const lname = (p.name || '').toLowerCase();
    if ((p.ingredients || []).length === 1) score += 1;
    if (p.price) score += 1;
    if (/\boral\b/.test(lname)) score += 1;
    if (!wantEr && !/extended release|\d+ hr |modified|osmotic|pack|kit/.test(lname)) score += 1;
    if (/oral (tablet|capsule)$/.test(lname)) score += 0.5;
    results.push({ product: p, score });
  }
  results.sort((a, b) => b.score - a.score || strengthOf(a.product) - strengthOf(b.product) || a.product.name.localeCompare(b.product.name));
  return results.slice(0, limit);
}

export function strengthOf(p) {
  const m = /(\d+(?:\.\d+)?) ?(mg|mcg|units|meq|g\b|%)/i.exec(p.name || '') || /(\d+(?:\.\d+)?)/.exec(p.name || '');
  return m ? parseFloat(m[1]) : Infinity;
}

const RX_UNITS = {
  MG: 'mg', ML: 'mL', MCG: 'mcg', UNT: 'units', ACTUAT: 'actuation', HR: 'hr', MEQ: 'mEq', MMOL: 'mmol', GM: 'g',
  'MG/ML': 'mg/mL', 'MG/MG': 'mg/mg', 'MG/HR': 'mg/hr', 'UNT/ML': 'units/mL', 'MG/ACTUAT': 'mg/actuation',
  'MCG/ACTUAT': 'mcg/actuation', 'MCG/ML': 'mcg/mL', 'MCG/HR': 'mcg/hr', 'MEQ/ML': 'mEq/mL', 'UNT/MG': 'units/mg',
  'MG/24HR': 'mg/24 hr', 'MCG/24HR': 'mcg/24 hr',
};

export function prettyName(rxName) {
  // Strip FDA approval prefixes RxNorm prepends to distinguish identical inhalers.
  const s = String(rxName || '').replace(/^(NDA|ANDA|BLA)\d+ /, '').split(' ').map((w) => {
    if (RX_UNITS[w]) return RX_UNITS[w];
    const bare = w.replace(/[,;)]+$/, '');
    if (bare !== w && RX_UNITS[bare]) return RX_UNITS[bare] + w.slice(bare.length);
    return /^[A-Z][a-z]/.test(w) ? w.toLowerCase() : w;
  }).join(' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const cents = (x) => Math.round(x * 100) / 100;

export function money(x, perUnit = false) {
  if (!Number.isFinite(x)) return '—';
  if (perUnit && Math.abs(x) < 1) {
    let s = x < 0.1 ? x.toPrecision(3) : x.toFixed(3);
    if (s.includes('e')) s = x.toFixed(6);
    while (s.endsWith('0') && s.split('.')[1].length > 2) s = s.slice(0, -1);
    return '$' + s;
  }
  return '$' + cents(x).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// Only tablets/capsules have a safe 1/day default; liquids, creams, inhalers and packs vary by label.
export const defaultQuantity = (unit, days = 30, name = '') => (unit === 'EA' && /tablet|capsule/i.test(name) && !/pack|kit/i.test(name) ? days : null);

export function unitLabel(unit, name = '', n = 2) {
  if (unit === 'ML') return 'mL';
  if (unit === 'GM') return 'g';
  const base = /capsule/i.test(name) ? 'capsule' : /tablet/i.test(name) ? 'tablet' : 'unit';
  return n === 1 ? base : base + 's';
}

export const acquisitionCost = (perUnit, qty) => (perUnit >= 0 && qty > 0 ? perUnit * qty : null);

export function fairCashPrice(nadacPerUnit, quantity, fee = ASSUMPTIONS.dispensingFee) {
  const drug = acquisitionCost(nadacPerUnit, quantity);
  return drug == null ? null : drug + fee;
}

export function costPlusEstimate(nadacPerUnit, quantity, cp = ASSUMPTIONS.costPlus) {
  const drug = acquisitionCost(nadacPerUnit, quantity);
  if (drug == null) return null;
  const markup = drug * cp.markup;
  return { total: drug + markup + cp.pharmacyFee + cp.shipping, drug, markup, pharmacyFee: cp.pharmacyFee, shipping: cp.shipping };
}

export const medicarePlanCost = (unitCost, qty, fee = ASSUMPTIONS.partDDispensingFee) => (unitCost >= 0 && qty > 0 ? unitCost * qty + fee : null);

// Require >= $2 and 10% difference before calling a winner, since estimates are rough.
export function compareCopay(copay, options) {
  const valid = (options || []).filter((o) => o && Number.isFinite(o.price));
  if (!Number.isFinite(copay) || copay < 0 || !valid.length) return { cheapest: null, savings: 0, verdict: null };
  const cheapest = valid.reduce((a, b) => (b.price < a.price ? b : a));
  const diff = copay - cheapest.price;
  const margin = Math.max(2, 0.1 * copay);
  const verdict = diff >= margin ? 'cash-cheaper' : diff <= -margin ? 'copay-cheaper' : 'about-same';
  return { cheapest, savings: cents(Math.max(0, diff)), verdict };
}

export function memberCost(row, planPrice) {
  if (!row || !row.type) return null;
  if (row.type === 1) return row.amt;
  if (row.type !== 2 || planPrice == null) return null;
  let v = row.amt * planPrice;
  if (row.min) v = Math.max(v, row.min);
  if (row.max) v = Math.min(v, row.max);
  return v;
}

export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  return sorted[lo] + (sorted[Math.ceil(i)] - sorted[lo]) * (i - lo);
}

export function shardOf(id, shards = 64) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % shards;
}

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

export function searchDrugs(catalog, query, limit = 40) {
  const hasNumber = queryTokens(query).some(Array.isArray);
  const seen = new Map();
  for (const { product } of search(catalog.products, query, Infinity)) {
    const group = catalog.groups[product.g];
    if (!group) continue;
    if (!seen.has(group)) seen.set(group, { group, product, matched: new Set() });
    seen.get(group).matched.add(product.id);
  }
  const out = [];
  for (const r of seen.values()) {
    out.push({ group: r.group, product: !hasNumber && r.matched.has(r.group.default.id) ? r.group.default : r.product });
    if (out.length >= limit) break;
  }
  return out;
}

const FILL_LABELS = { generic: 'cost-based cash price', brand: 'brand, what pharmacies pay', medicare: 'what Medicare plans pay' };

export function fillEstimate(product, days = 30) {
  const per = product.perUnit;
  if (!Number.isFinite(per)) return null;
  const kind = product.flags & 1 ? 'generic' : product.flags & 2 ? 'brand' : 'medicare';
  const qty = defaultQuantity(product.unit, days, product.name);
  const amount = !qty ? null : kind === 'generic' ? fairCashPrice(per, qty) : kind === 'brand' ? acquisitionCost(per, qty) : medicarePlanCost(per, qty);
  return { kind, label: FILL_LABELS[kind], qty, amount, perUnit: per, unit: unitLabel(product.unit, product.name, 1), units: qty ? unitLabel(product.unit, product.name, qty) : null };
}

export const SUPPLIES = [30, 90];

export function readDrugParams(search) {
  const q = new URLSearchParams(search);
  const days = Number(q.get('days'));
  const qty = Number(q.get('qty'));
  const state = q.get('state') || '';
  const plan = q.get('plan') || '';
  return {
    drug: q.get('drug') || '',
    strength: q.get('strength') || '',
    days: SUPPLIES.includes(days) ? days : 30,
    qty: qty > 0 && qty < 100000 ? qty : null,
    state: /^[A-Z]{2}$/.test(state) ? state : '',
    plan: /^[A-Z]\d{4}-\d{3}(-\d{3})?$/.test(plan) ? plan : '',
  };
}

export function drugQuery({ drug, strength, days = 30, qty = null, defaultQty = null, state = '', plan = '' }) {
  const q = new URLSearchParams({ drug });
  if (strength) q.set('strength', strength);
  if (days && days !== 30) q.set('days', String(days));
  if (qty != null && qty !== defaultQty) q.set('qty', String(+(+qty).toFixed(3)));
  if (state) q.set('state', state);
  if (state && plan) q.set('plan', plan);
  return '?' + q.toString();
}

// Cost Plus Drugs has no search URL parameter, so link to their medications page and name the search term.
export const costPlusLink = (term) => ({ href: 'https://www.costplusdrugs.com/medications/', term, text: `Search Cost Plus Drugs for “${term}”` });

export function costPlusTerm(group) {
  const p = group.default || group.products[0];
  const ing = p?.ingredients?.length ? p.ingredients.join(' ') : group.name;
  return ing + (/extended release/i.test(group.name) ? ' ER' : '');
}

export const headlineKind = (d) => (d.nadac ? 'generic' : d.brandNadac ? 'brand' : 'medicare');
