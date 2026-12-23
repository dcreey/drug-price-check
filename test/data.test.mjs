// Checks the built data in site/data against everyday searches. These catch a pipeline that runs but produces
// nonsense: a common generic that can't be found, a price that's off by 100x, a broken shard.
// Run: node --test (after pipeline/build.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { search, shardOf } from '../site/js/core.mjs';
import { parseCsvLine, isoDate } from '../pipeline/lib/io.mjs';

const DATA = new URL('../site/data/', import.meta.url).pathname;
const have = existsSync(DATA + 'index.json');
const meta = have ? JSON.parse(readFileSync(DATA + 'meta.json', 'utf8')) : null;
const products = have
  ? JSON.parse(readFileSync(DATA + 'index.json', 'utf8')).products.map(([id, name, ing, brands, extra, flags]) => ({
    id, name, ingredients: ing ? ing.split(' / ') : [], brands: brands ? brands.split(' / ') : [], terms: extra, flags, price: flags & 1,
  }))
  : [];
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
  });
}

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

test('every index row has its details', { skip: !have && 'no data' }, () => {
  for (const p of products) assert.ok(detail(p.id), `missing details for ${p.id} ${p.name}`);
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
