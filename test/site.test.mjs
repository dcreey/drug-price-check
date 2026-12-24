// Tests for the page logic that runs in the browser: one result per drug, result prices, the address bar,
// the Cost Plus link and the "Copy for AI" text (site/js/core.mjs and site/js/share.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIndex, searchDrugs, fillEstimate, readDrugParams, drugQuery, costPlusLink, costPlusTerm, headlineKind, money } from '../site/js/core.mjs';
import { aiLinks, searchText, drugText, table, MAX_LINK, MAX_TEXT, PASTE_PROMPT, AI_CHATS } from '../site/js/share.mjs';

// index.json v2 rows: [id, name, ingredients, brands, extra, flags, drug, strength, unit, per-unit price]
const catalog = parseIndex({
  v: 2,
  groups: [['atorvastatin-oral-tablet', 'Atorvastatin oral tablet', '617310'], ['amlodipine-atorvastatin-oral-tablet', 'Amlodipine / atorvastatin oral tablet', '597971'],
    ['amoxicillin-oral-suspension', 'Amoxicillin oral suspension', '308191'], ['x-pen-injector', 'X pen injector', '9']],
  products: [
    ['617312', 'Atorvastatin 10 mg oral tablet', 'atorvastatin', 'Lipitor', '', 7, 0, '10 mg', 'EA', 0.03],
    ['617310', 'Atorvastatin 20 mg oral tablet', 'atorvastatin', 'Lipitor', '', 7, 0, '20 mg', 'EA', 0.028],
    ['259255', 'Atorvastatin 80 mg oral tablet', 'atorvastatin', 'Lipitor', '', 7, 0, '80 mg', 'EA', 0.06],
    ['597971', 'Amlodipine 2.5 mg / atorvastatin 10 mg oral tablet', 'amlodipine / atorvastatin', 'Caduet', '', 7, 1, 'amlodipine 2.5 mg / atorvastatin 10 mg', 'EA', 1.5],
    ['308191', 'Amoxicillin 80 mg/mL oral suspension', 'amoxicillin', '', '', 5, 2, '80 mg/mL', 'ML', 0.02],
    ['9', '3 mL x 100 units/mL pen injector', 'x', 'Xbrand', '', 6, 3, '100 units/mL, 3 mL', 'ML', 30],
  ],
});

test('parseIndex sorts strengths and finds defaults', () => {
  const g = catalog.bySlug.get('atorvastatin-oral-tablet');
  assert.deepEqual(g.products.map((p) => p.strength), ['10 mg', '20 mg', '80 mg']);
  assert.equal(g.default.id, '617310');
  assert.deepEqual(g.brands, ['Lipitor']);
});

test('search shows each drug once, at its default strength unless a strength is typed', () => {
  const r = searchDrugs(catalog, 'atorvastatin');
  assert.deepEqual(r.map((x) => x.group.slug), ['atorvastatin-oral-tablet', 'amlodipine-atorvastatin-oral-tablet']);
  assert.equal(r[0].product.id, '617310');
  assert.equal(searchDrugs(catalog, 'atorvastatin 80')[0].product.id, '259255');
  assert.equal(searchDrugs(catalog, 'lipitor')[0].product.id, '617310');
  assert.equal(searchDrugs(catalog, 'atorvastatin', 1).length, 1);
  assert.deepEqual(searchDrugs(catalog, ''), []);
});

test('result prices: 30 tablets for tablets, per unit otherwise, labelled by kind', () => {
  const tab = fillEstimate(catalog.byId.get('617310'));
  assert.equal(tab.kind, 'generic');
  assert.equal(tab.qty, 30);
  assert.equal(money(tab.amount), '$11.84'); // 0.028 x 30 + $11 fee
  const liquid = fillEstimate(catalog.byId.get('308191'));
  assert.equal(liquid.amount, null);
  assert.equal(liquid.unit, 'mL');
  const brand = fillEstimate(catalog.byId.get('9'));
  assert.equal(brand.kind, 'brand');
  assert.equal(fillEstimate({ ...catalog.byId.get('9'), perUnit: null }), null);
});

test('drug page address round-trips, Medicare state and plan included, never the copay', () => {
  const sel = { drug: 'atorvastatin-oral-tablet', strength: '617311', days: 90, qty: 45, state: 'OH', plan: 'H5253-062-000' };
  const q = drugQuery({ ...sel, defaultQty: 90 });
  assert.equal(q, '?drug=atorvastatin-oral-tablet&strength=617311&days=90&qty=45&state=OH&plan=H5253-062-000');
  assert.deepEqual(readDrugParams(q), sel);
  // defaults stay out: 30 days, the default quantity, no plan
  assert.equal(drugQuery({ drug: 'a', strength: '1', days: 30, qty: 30, defaultQty: 30 }), '?drug=a&strength=1');
  assert.deepEqual(readDrugParams('?drug=a&strength=1'), { drug: 'a', strength: '1', days: 30, qty: null, state: '', plan: '' });
  // a plan only with its state
  assert.equal(drugQuery({ drug: 'a', strength: '1', plan: 'H5253-062-000' }), '?drug=a&strength=1');
  // junk is ignored, and a copay in the address is never read
  assert.deepEqual(readDrugParams('?days=45&qty=-3&copay=20&state=ohio&plan=<x>'), { drug: '', strength: '', days: 30, qty: null, state: '', plan: '' });
  assert.ok(!('copay' in readDrugParams('?copay=20')));
});

test('Cost Plus link opens their medication search, with nothing in the address', () => {
  const term = (name, ingredients) => costPlusTerm({ name, products: [{ ingredients }] });
  assert.equal(term('Atorvastatin oral tablet', ['atorvastatin']), 'atorvastatin');
  assert.equal(term('Metformin hydrochloride extended release oral tablet (24 hr)', ['metformin']), 'metformin ER');
  assert.equal(term('Amlodipine / atorvastatin oral tablet', ['amlodipine', 'atorvastatin']), 'amlodipine atorvastatin');
  for (const t of ['atorvastatin', 'metformin ER', 'amlodipine atorvastatin']) {
    const l = costPlusLink(t);
    assert.equal(l.href, 'https://www.costplusdrugs.com/medications/');
    assert.equal(l.text, `Search Cost Plus Drugs for “${t}”`);
  }
});

test('the drug page leads with the same kind of price as the search result', () => {
  assert.equal(headlineKind({ nadac: {}, brandNadac: [{}] }), 'generic');
  assert.equal(headlineKind({ brandNadac: [{}], partd: {} }), 'brand');
  assert.equal(headlineKind({ partd: {} }), 'medicare');
  for (const id of ['617310', '9', '308191']) {
    const p = catalog.byId.get(id);
    const d = p.flags & 1 ? { nadac: {} } : p.flags & 2 ? { brandNadac: [{}] } : { partd: {} };
    assert.equal(fillEstimate(p).kind, headlineKind(d));
  }
});

test('Ask links carry the data only when short and not personal', () => {
  const short = aiLinks('hello world');
  assert.equal(short.length, AI_CHATS.length);
  assert.equal(short[0].href, 'https://claude.ai/new?q=hello%20world');
  assert.ok(short.every((l) => !l.copyFirst));
  const mine = aiLinks('my copay is $25', { personal: true });
  assert.ok(mine.every((l) => l.copyFirst && l.href.endsWith(encodeURIComponent(PASTE_PROMPT)) && !l.href.includes('25')));
  const long = aiLinks('x'.repeat(MAX_LINK));
  assert.ok(long.every((l) => l.copyFirst && l.href.length < MAX_LINK));
});

test('copied text: tables, the page address, size cap', () => {
  assert.equal(table(['a', 'b'], [['1|2', 'x\ny']]), '| a | b |\n| --- | --- |\n| 1 2 | x y |');
  const url = 'https://drug-prices.usefulailab.org/?q=atorvastatin';
  const rows = Array.from({ length: 50 }, (_, i) => ({ drug: `Drug ${i}`, strength: '10 mg', price: '$1.00', basis: 'cost-based cash price' }));
  const t = searchText({ query: 'atorvastatin', url, results: rows, total: 50, asOf: 'Dec 23, 2026' }, 40);
  assert.ok(t.includes(url) && t.includes('the first 40 of 50 drugs') && t.includes('| Drug 39 |') && !t.includes('| Drug 40 |'));
  assert.match(t, /say so rather than guess/);
  const d = { name: 'Atorvastatin oral tablet', strength: '20 mg', supply: '30-day supply, 30 tablets', url, costPlus: 'x', caveats: ['c'], prices: [{ name: 'Cost-based cash price', amount: '$11.84', how: 'h', source: 's' }] };
  const plain = drugText({ ...d, mine: [] });
  assert.ok(!plain.includes('My numbers') && !plain.includes('Price to pharmacies'));
  const tr = 'Price to pharmacies: down 30% since Oct 2023, steady for 6 months. (Weekly NADAC history, Oct 2023 to Dec 23, 2026. Deeper analysis: 46brooklyn’s NADAC dashboard, https://46brooklyn.com/nadac.)';
  assert.ok(drugText({ ...d, mine: [], trend: tr }).includes(`\n${tr}\n`));
  assert.ok(drugText({ ...d, mine: ['My copay for this fill: $25.00.'] }).includes('My copay for this fill: $25.00.'));
  const big = drugText({ ...d, mine: [], caveats: ['y'.repeat(MAX_TEXT * 2)] });
  assert.ok(big.length <= MAX_TEXT && big.includes(`the full view is at ${url}`));
});
