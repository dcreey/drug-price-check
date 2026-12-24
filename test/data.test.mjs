// Checks the built data in site/data against everyday searches. These catch a pipeline that runs but produces
// nonsense: a common generic that can't be found, a price that's off by 100x, a broken shard.
// Run: node --test (after pipeline/build.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { search, searchDrugs, parseIndex, fillEstimate, headlineKind, shardOf } from '../site/js/core.mjs';
import { parseCsvLine, isoDate } from '../pipeline/lib/io.mjs';

const DATA = new URL('../site/data/', import.meta.url).pathname;
const have = existsSync(DATA + 'index.json');
const meta = have ? JSON.parse(readFileSync(DATA + 'meta.json', 'utf8')) : null;
const catalog = have ? parseIndex(JSON.parse(readFileSync(DATA + 'index.json', 'utf8'))) : { products: [], groups: [] };
const products = catalog.products;
const shards = new Map();
function detail(id) {
  const s = shardOf(id, meta.shards);
  if (!shards.has(s)) shards.set(s, JSON.parse(readFileSync(`${DATA}p/${s}.json`, 'utf8')));
  return shards.get(s)[id];
}

// [what a person types, words the top result's name must contain, NADAC per-unit sanity range in dollars].
// The ranges are about 10x wider than today's prices on each side, so a real shortage spike doesn't block a weekly update;
// they catch unit or parsing mistakes (100x and more).
const COMMON = [
  ['atorvastatin 20', ['atorvastatin', '20 mg', 'tablet'], [0.0005, 5]],
  ['Lipitor 40', ['atorvastatin', '40 mg'], [0.0005, 5]],
  ['lisinopril 10', ['lisinopril', '10 mg'], [0.0003, 3]],
  ['levothyroxine 50 mcg', ['levothyroxine', '0.05 mg'], [0.002, 10]],
  ['metformin 500', ['metformin', '500 mg'], [0.0003, 3]],
  ['metformin er 500', ['metformin', '500 mg', 'extended release'], [0.0005, 10]],
  ['amlodipine 5', ['amlodipine', '5 mg'], [0.0003, 3]],
  ['Norvasc 10', ['amlodipine', '10 mg'], [0.0003, 3]],
  ['hctz 25', ['hydrochlorothiazide', '25 mg'], [0.0003, 3]],
  ['losartan 50', ['losartan', '50 mg'], [0.0005, 5]],
  ['omeprazole 20', ['omeprazole', '20 mg'], [0.001, 5]],
  ['sertraline 50', ['sertraline', '50 mg'], [0.0005, 5]],
  ['Zoloft 100', ['sertraline', '100 mg'], [0.0005, 5]],
  ['simvastatin 20', ['simvastatin', '20 mg'], [0.0003, 3]],
  ['gabapentin 300', ['gabapentin', '300 mg'], [0.001, 5]],
  ['metoprolol succinate 50', ['metoprolol succinate', '50 mg'], [0.001, 10]],
  ['metoprolol tartrate 25', ['metoprolol tartrate', '25 mg'], [0.0003, 3]],
  ['amoxicillin 500', ['amoxicillin', '500 mg'], [0.001, 5]],
  ['prednisone 10', ['prednisone', '10 mg'], [0.0005, 5]],
  ['furosemide 40', ['furosemide', '40 mg'], [0.0003, 3]],
  ['escitalopram 10', ['escitalopram', '10 mg'], [0.0005, 5]],
  ['rosuvastatin 10', ['rosuvastatin', '10 mg'], [0.0005, 5]],
  ['pantoprazole 40', ['pantoprazole', '40 mg'], [0.0005, 5]],
  ['montelukast 10', ['montelukast', '10 mg'], [0.0005, 5]],
  ['tamsulosin', ['tamsulosin', '0.4 mg'], [0.001, 5]],
  ['trazodone 50', ['trazodone', '50 mg'], [0.0005, 5]],
  ['bupropion xl 150', ['bupropion', '150 mg', 'extended release'], [0.002, 20]],
  ['sildenafil 20', ['sildenafil', '20 mg'], [0.001, 10]],
];

test('the built data exists', { skip: !have && 'no site/data yet: run pipeline/build.mjs' }, () => {
  assert.ok(products.length > 3000, `only ${products.length} products`);
  assert.ok(meta.counts.withNadac > 2500);
  assert.match(meta.sources.nadac.asOf, /^\d{4}-\d{2}-\d{2}$/);
});

for (const [query, words, [lo, hi]] of COMMON) {
  test(`search "${query}" finds a priced generic`, { skip: !have && 'no data' }, () => {
    const r = search(products, query, 10);
    assert.ok(r.length > 0, 'no results');
    const top = r[0].product;
    const name = top.name.toLowerCase();
    for (const w of words) assert.ok(name.includes(w), `top result "${top.name}" lacks "${w}"`);
    const d = detail(top.id);
    assert.ok(d && d.nadac, `"${top.name}" has no NADAC price`);
    assert.ok(d.nadac.perUnit >= lo && d.nadac.perUnit <= hi, `"${top.name}" NADAC ${d.nadac.perUnit} outside ${lo}-${hi}`);
    assert.equal(d.unit, 'EA');
    // One result per drug: the top drug opens at the strength typed, with a 30-day price.
    const drugs = searchDrugs(catalog, query, 40);
    assert.equal(drugs[0].product.id, top.id, `drug search picked ${drugs[0].product.name}`);
    assert.equal(new Set(drugs.map((x) => x.group.slug)).size, drugs.length, 'a drug appears twice');
    const e = fillEstimate(drugs[0].product);
    assert.ok(e && e.kind === 'generic' && e.qty === 30 && e.amount > 11, `bad result price for ${top.name}`);
  });
}

// Drugs whose usual strength isn't in doubt: the strength each drug page opens with. The sources here have no
// dispensing counts, so this checks the rule in pipeline/lib/group.mjs (pickDefault) against common sense. The
// rule depends on this week's package-code counts, so each drug accepts any of its usual strengths and a weekly
// update doesn't fail when a count moves; the strengths picked today are printed.
const DEFAULTS = [
  ['atorvastatin-oral-tablet', ['10 mg', '20 mg', '40 mg']], ['metformin-hydrochloride-oral-tablet', ['500 mg', '850 mg', '1000 mg']],
  ['lisinopril-oral-tablet', ['10 mg', '20 mg', '40 mg']], ['amlodipine-oral-tablet', ['5 mg', '10 mg']],
  ['sertraline-oral-tablet', ['50 mg', '100 mg']], ['metoprolol-tartrate-oral-tablet', ['25 mg', '50 mg']],
  ['losartan-potassium-oral-tablet', ['25 mg', '50 mg', '100 mg']], ['omeprazole-delayed-release-oral-capsule', ['20 mg', '40 mg']],
  ['hydrochlorothiazide-oral-tablet', ['12.5 mg', '25 mg']], ['escitalopram-oral-tablet', ['10 mg', '20 mg']],
  ['simvastatin-oral-tablet', ['10 mg', '20 mg', '40 mg']],
];
for (const [slug, usual] of DEFAULTS) {
  test(`${slug} opens at a usual strength`, { skip: !have && 'no data' }, (t) => {
    const g = catalog.bySlug.get(slug);
    assert.ok(g, `no drug ${slug}`);
    t.diagnostic(`opens at ${g.default.strength}`);
    assert.ok(usual.includes(g.default.strength), `opens at ${g.default.strength}`);
  });
}

test('one drug per ingredient and form; ER, salts and combinations apart', { skip: !have && 'no data' }, () => {
  const names = (slug) => catalog.bySlug.get(slug).products.map((p) => p.name);
  assert.deepEqual(names('atorvastatin-oral-tablet'), ['Atorvastatin 10 mg oral tablet', 'Atorvastatin 20 mg oral tablet', 'Atorvastatin 40 mg oral tablet', 'Atorvastatin 80 mg oral tablet']);
  for (const n of names('amlodipine-atorvastatin-oral-tablet')) assert.match(n, /^Amlodipine [\d.]+ mg \/ atorvastatin \d+ mg oral tablet$/);
  assert.ok(catalog.bySlug.get('bupropion-hydrochloride-extended-release-oral-tablet-12-hr'));
  assert.ok(catalog.bySlug.get('bupropion-hydrochloride-extended-release-oral-tablet-24-hr'));
  assert.ok(catalog.bySlug.get('doxycycline-hyclate-oral-tablet') && catalog.bySlug.get('doxycycline-monohydrate-oral-tablet'));
  assert.ok(catalog.bySlug.get('metoprolol-succinate-extended-release-oral-tablet-24-hr'));
  for (const g of catalog.groups) {
    const labels = g.products.map((p) => p.strength);
    assert.equal(new Set(labels).size, labels.length, `two strengths of ${g.name} read the same`);
    const form = (p) => / (oral tablet|oral capsule|extended release|delayed release)/.exec(p.name.toLowerCase())?.[1];
    assert.equal(new Set(g.products.map(form)).size, 1, `${g.name} mixes forms`);
  }
  assert.equal(new Set(catalog.groups.map((g) => g.slug)).size, catalog.groups.length, 'two drugs share an address');
  assert.ok(catalog.groups.length > 2000 && catalog.groups.length < products.length);
});

test('brand rows carry brand names and higher prices than the generic', { skip: !have && 'no data' }, () => {
  const d = detail(search(products, 'lipitor 10', 1)[0].product.id);
  assert.ok(d.brandNadac && d.brandNadac.some((b) => b.name === 'Lipitor'));
  assert.ok(d.brandNadac[0].perUnit > 10 * d.nadac.perUnit);
});

test('Medicare prices and tiers line up with formularies', { skip: !have && 'no data' }, () => {
  const d = detail(search(products, 'atorvastatin 20', 1)[0].product.id);
  assert.ok(d.partd && d.partd.g && d.partd.g['30'][3] > 1000, 'expected thousands of plans');
  const [p10, med, p90] = d.partd.g['30'];
  assert.ok(p10 <= med && med <= p90);
  assert.equal(d.tiers.length, meta.formularies);
});

test('liquids are priced per mL', { skip: !have && 'no data' }, () => {
  const r = search(products, 'amoxicillin 400 mg/5 ml suspension', 5);
  assert.ok(r.length > 0);
  const d = detail(r[0].product.id);
  assert.equal(d.unit, 'ML');
});

test('every index row has its details, and its search price matches them', { skip: !have && 'no data' }, () => {
  for (const p of products) {
    const d = detail(p.id);
    assert.ok(d, `missing details for ${p.id} ${p.name}`);
    // The search result's price is the one the drug page leads with.
    const kind = headlineKind(d);
    const e = fillEstimate(p);
    if (e) assert.equal(e.kind, kind, p.name);
    if (kind === 'generic') assert.equal(p.perUnit, d.nadac.perUnit, p.name);
    else if (kind === 'brand') assert.equal(p.perUnit, d.brandNadac[0].perUnit, p.name);
    else if (p.perUnit != null) assert.equal(p.perUnit, (d.partd.g || d.partd.b)['30'][1], p.name);
  }
});

test('CSV lines with quotes and commas', () => {
  assert.deepEqual(parseCsvLine('a,"b, c",d'), ['a', 'b, c', 'd']);
  assert.deepEqual(parseCsvLine('"say ""hi""",,x'), ['say "hi"', '', 'x']);
  assert.deepEqual(parseCsvLine(''), ['']);
});

test('NADAC dates become ISO dates', () => {
  assert.equal(isoDate('12/23/2026'), '2026-12-23');
  assert.equal(isoDate('2026-12-23'), '2026-12-23');
});

test('shardOf is stable and in range', () => {
  assert.equal(shardOf('617312', 64), shardOf('617312', 64));
  for (const id of ['1', '617312', 'nwater-for-injection-vial', '2200644']) {
    const s = shardOf(id, 64);
    assert.ok(Number.isInteger(s) && s >= 0 && s < 64);
  }
});

// Price history (site/data/h/<slug>.json, from pipeline/lib/history.mjs, worded by site/js/trend.mjs).
test('price history: about 3 years per drug, ending at this week\'s price, with a trend line for everyday drugs', { skip: !have && 'no site/data yet' }, async () => {
  const { trend } = await import('../site/js/trend.mjs');
  const hm = meta.sources.nadacHistory;
  assert.ok(hm && hm.weeks >= 150, `history has ${hm && hm.weeks} weeks`);
  assert.equal(hm.to, meta.sources.nadac.asOf);
  for (const [q, slug] of [['atorvastatin 20', 'atorvastatin-oral-tablet'], ['metformin 500', 'metformin-hydrochloride-oral-tablet'], ['lisinopril 10', 'lisinopril-oral-tablet']]) {
    const g = catalog.groups.find((x) => x.slug === slug);
    assert.ok(g, slug);
    const hist = JSON.parse(readFileSync(`${DATA}h/${slug}.json`, 'utf8'));
    const p = g.default;
    const rec = hist[p.id];
    assert.ok(rec && rec.p.length > 3, `${q}: no history`);
    assert.ok(rec.p[0][0] <= hm.from.slice(0, 8) + '28', `${q}: history starts ${rec.p[0][0]}`);
    const last = rec.p.at(-1)[1];
    const now = detail(p.id).nadac.perUnit;
    assert.ok(Math.abs(last - now) <= 0.0006 * now, `${q}: history ends at ${last}, this week is ${now}`);
    const t = trend(rec.p, { asOf: meta.sources.nadac.asOf, cutoff: hm.from });
    assert.match(t.text, /^Price to pharmacies: /, q);
  }
});
