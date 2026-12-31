// Tests for matching and price math (site/js/core.mjs). Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalize, queryTokens, search, prettyName, defaultQuantity, unitLabel, acquisitionCost, fairCashPrice,
  costPlusEstimate, medicarePlanCost, compareCopay, memberCost, percentile, money, cents, ASSUMPTIONS,
} from '../site/js/core.mjs';

// A small made-up catalogue shaped like data/index.json rows.
const P = (id, name, ingredients, brands = [], extra = '', price = 1) => ({ id, name, ingredients, brands, terms: extra, price });
const catalogue = [
  P('966222', 'Levothyroxine sodium 0.05 mg oral tablet', ['levothyroxine'], ['Synthroid'], 'levothyroxine sodium'),
  P('308191', 'Amoxicillin 80 mg/mL oral suspension', ['amoxicillin'], []),
  P('106258', 'Triamcinolone acetonide 1 mg/mL topical cream', ['triamcinolone'], [], 'triamcinolone acetonide'),
  P('617310', 'Atorvastatin 20 mg oral tablet', ['atorvastatin'], ['Lipitor']),
  P('617312', 'Atorvastatin 10 mg oral tablet', ['atorvastatin'], ['Lipitor']),
  P('259255', 'Atorvastatin 80 mg oral tablet', ['atorvastatin'], ['Lipitor']),
  P('597971', 'Amlodipine 2.5 mg / atorvastatin 10 mg oral tablet', ['amlodipine', 'atorvastatin'], ['Caduet']),
  P('861007', 'Metformin hydrochloride 500 mg oral tablet', ['metformin'], [], 'metformin hydrochloride'),
  P('860975', '24 hr metformin hydrochloride 500 mg extended release oral tablet', ['metformin'], ['Glumetza'], 'metformin hydrochloride'),
  P('310798', 'Hydrochlorothiazide 25 mg oral tablet', ['hydrochlorothiazide'], []),
  P('979480', 'Losartan potassium 50 mg / hydrochlorothiazide 12.5 mg oral tablet', ['hydrochlorothiazide', 'losartan'], ['Hyzaar'], 'losartan potassium'),
  P('866924', 'Metoprolol tartrate 25 mg oral tablet', ['metoprolol'], ['Lopressor'], 'metoprolol tartrate'),
  P('866427', '24 hr metoprolol succinate 25 mg extended release oral tablet', ['metoprolol'], ['Toprol'], 'metoprolol succinate'),
  P('308182', 'Amoxicillin 250 mg oral capsule', ['amoxicillin'], []),
  P('308189', 'Amoxicillin 500 mg oral capsule', ['amoxicillin'], []),
];

const ids = (results) => results.map((r) => r.product.id);

test('normalize splits numbers from units and drops punctuation', () => {
  assert.equal(normalize('Lipitor 20mg'), 'lipitor 20 mg');
  assert.equal(normalize('  Metformin-ER, 500MG '), 'metformin er 500 mg');
  assert.equal(normalize('albuterol 0.083%'), 'albuterol 0.083 %');
  assert.equal(normalize('2.5mg'), '2.5 mg');
});

test('queryTokens expands abbreviations and drops filler', () => {
  assert.deepEqual(queryTokens('HCTZ 25 mg'), ['hydrochlorothiazide', [25]]);
  assert.deepEqual(queryTokens('metformin ER'), ['metformin', 'extended', 'release']);
  assert.deepEqual(queryTokens('amox 500 caps'), ['amoxicillin', [500], 'capsule']);
});

test('strengths are converted to the way RxNorm writes them', () => {
  assert.deepEqual(queryTokens('levothyroxine 50 mcg'), ['levothyroxine', [50, 0.05]]);
  assert.deepEqual(queryTokens('levothyroxine 50mcg'), ['levothyroxine', [50, 0.05]]);
  assert.deepEqual(queryTokens('amoxicillin 400 mg/5 mL'), ['amoxicillin', [80]]);
  assert.deepEqual(queryTokens('triamcinolone 0.1%'), ['triamcinolone', [0.1, 1]]);
  assert.deepEqual(queryTokens('0.5 mg'), [[0.5, 500]]);
});

test('a brand name finds the generic product', () => {
  const r = search(catalogue, 'Lipitor');
  assert.ok(r.length >= 3);
  assert.ok(ids(r).slice(0, 3).every((id) => ['617310', '617312', '259255'].includes(id)));
  assert.ok(!ids(r).slice(0, 3).includes('597971'), 'Caduet combination should not outrank plain Lipitor');
});

test('strength narrows the match, and numbers match exactly', () => {
  assert.deepEqual(ids(search(catalogue, 'lipitor 20')), ['617310']);
  assert.deepEqual(ids(search(catalogue, 'atorvastatin 80mg')), ['259255']);
  // "10" must not match "100" or "12.5"; here it matches the 10 mg tablet and the combination with 10 mg.
  assert.deepEqual(ids(search(catalogue, 'atorvastatin 10')).sort(), ['597971', '617312'].sort());
  assert.equal(search(catalogue, 'atorvastatin 1').length, 0);
});

test('single-ingredient products rank above combinations', () => {
  const r = ids(search(catalogue, 'atorvastatin'));
  assert.equal(r[r.length - 1], '597971');
  const h = ids(search(catalogue, 'hctz'));
  assert.equal(h[0], '310798');
  assert.ok(h.includes('979480'));
});

test('partial words match by prefix', () => {
  assert.ok(ids(search(catalogue, 'atorva')).includes('617312'));
  assert.ok(ids(search(catalogue, 'metfor')).includes('861007'));
  assert.equal(search(catalogue, 'x').length, 0);
});

test('extended release is told apart from immediate release', () => {
  assert.deepEqual(ids(search(catalogue, 'metformin er')), ['860975']);
  assert.deepEqual(ids(search(catalogue, 'metformin xr 500')), ['860975']);
});

test('mcg, mg/mL and percent strengths find the product', () => {
  assert.deepEqual(ids(search(catalogue, 'levothyroxine 50 mcg')), ['966222']);
  assert.deepEqual(ids(search(catalogue, 'synthroid 0.05 mg')), ['966222']);
  assert.deepEqual(ids(search(catalogue, 'amoxicillin 400 mg/5 ml')), ['308191']);
  assert.deepEqual(ids(search(catalogue, 'triamcinolone 0.1% cream')), ['106258']);
});

test('salts are separate products and searchable', () => {
  assert.deepEqual(ids(search(catalogue, 'metoprolol succinate')), ['866427']);
  assert.deepEqual(ids(search(catalogue, 'metoprolol tartrate')), ['866924']);
  assert.deepEqual(ids(search(catalogue, 'toprol')), ['866427']);
});

test('empty and junk searches return nothing', () => {
  assert.deepEqual(search(catalogue, ''), []);
  assert.deepEqual(search(catalogue, '   '), []);
  assert.deepEqual(search(catalogue, 'mg'), []);
  assert.deepEqual(search(catalogue, 'zzzz'), []);
});

test('prettyName makes RxNorm names readable', () => {
  assert.equal(prettyName('atorvastatin 10 MG Oral Tablet'), 'Atorvastatin 10 mg oral tablet');
  assert.equal(prettyName('insulin glargine 100 UNT/ML Injectable Solution'), 'Insulin glargine 100 units/mL injectable solution');
  assert.equal(prettyName('albuterol 0.09 MG/ACTUAT Metered Dose Inhaler'), 'Albuterol 0.09 mg/actuation metered dose inhaler');
});

test('default quantity only for tablets and capsules', () => {
  assert.equal(defaultQuantity('EA', 30, 'atorvastatin 10 MG Oral Tablet'), 30);
  assert.equal(defaultQuantity('EA', 90, 'amoxicillin 500 MG Oral Capsule'), 90);
  assert.equal(defaultQuantity('ML', 30, 'amoxicillin 80 MG/ML Oral Suspension'), null);
  assert.equal(defaultQuantity('GM', 30, 'triamcinolone 1 MG/ML Topical Cream'), null);
  assert.equal(defaultQuantity('EA', 30, 'fluticasone / salmeterol Dry Powder Inhaler'), null, 'a Diskus is priced per blister');
  assert.equal(defaultQuantity('EA', 30, '{28 (norethindrone 1 MG Oral Tablet) } Pack'), null, 'packs are priced per pack unit');
  assert.equal(defaultQuantity(undefined, 30, 'x Oral Tablet'), null);
});

test('unit labels', () => {
  assert.equal(unitLabel('ML', 'x'), 'mL');
  assert.equal(unitLabel('GM', 'x'), 'g');
  assert.equal(unitLabel('EA', 'Oral Capsule', 1), 'capsule');
  assert.equal(unitLabel('EA', 'Oral Tablet'), 'tablets');
  assert.equal(unitLabel('EA', 'Prefilled Syringe'), 'units');
});

test('acquisition cost is NADAC times quantity', () => {
  assert.equal(cents(acquisitionCost(0.02258, 30)), 0.68);
  assert.equal(cents(acquisitionCost(0.18384, 75)), 13.79); // 25 vials x 3 mL of albuterol solution
  assert.equal(acquisitionCost(0.5, 0), null);
  assert.equal(acquisitionCost(0.5, null), null);
  assert.equal(acquisitionCost(NaN, 30), null);
});

test('fair cash price adds the dispensing fee once per fill', () => {
  assert.equal(cents(fairCashPrice(0.02258, 30)), cents(0.6774 + ASSUMPTIONS.dispensingFee));
  assert.equal(cents(fairCashPrice(0.02258, 90)), cents(2.0322 + ASSUMPTIONS.dispensingFee));
  assert.equal(fairCashPrice(1, 10, 0), 10);
  assert.equal(fairCashPrice(1, null), null);
});

test('Cost Plus-style estimate: cost + 15% + pharmacy fee + shipping', () => {
  const e = costPlusEstimate(1.0, 30, { markup: 0.15, pharmacyFee: 5, shipping: 5.25 });
  assert.equal(cents(e.drug), 30);
  assert.equal(cents(e.markup), 4.5);
  assert.equal(cents(e.total), 44.75);
  assert.equal(costPlusEstimate(1, 0), null);
});

test('Medicare plan cost: plan unit cost times quantity plus a small fee', () => {
  assert.equal(cents(medicarePlanCost(0.0941, 30, 0.3)), 3.12);
  assert.equal(medicarePlanCost(0.1, null), null);
});

test('compareCopay picks the cheapest option and applies a margin', () => {
  const opts = [{ key: 'fair', price: 11.68 }, { key: 'costplus', price: 11.03 }];
  const a = compareCopay(25, opts);
  assert.equal(a.verdict, 'cash-cheaper');
  assert.equal(a.cheapest.key, 'costplus');
  assert.equal(a.savings, 13.97);
  // $1 over is within the $2 margin
  assert.equal(compareCopay(12.03, opts).verdict, 'about-same');
  // 10% margin on bigger copays: $105 vs $100 is "about the same"
  assert.equal(compareCopay(105, [{ price: 100 }]).verdict, 'about-same');
  assert.equal(compareCopay(115, [{ price: 100 }]).verdict, 'cash-cheaper');
  assert.equal(compareCopay(0, opts).verdict, 'copay-cheaper');
  assert.equal(compareCopay(5, opts).verdict, 'copay-cheaper');
  assert.equal(compareCopay(null, opts).verdict, null);
  assert.equal(compareCopay(10, []).verdict, null);
  assert.equal(compareCopay(10, [{ price: null }]).verdict, null);
});

test('member cost from Medicare cost-sharing rows', () => {
  assert.equal(memberCost({ type: 1, amt: 5 }, 100), 5);
  assert.equal(memberCost({ type: 2, amt: 0.25 }, 100), 25);
  assert.equal(memberCost({ type: 2, amt: 0.25, min: 30 }, 100), 30);
  assert.equal(memberCost({ type: 2, amt: 0.25, max: 10 }, 100), 10);
  assert.equal(memberCost({ type: 2, amt: 0.25 }, null), null);
  assert.equal(memberCost(null, 100), null);
});

test('percentile', () => {
  assert.equal(percentile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(percentile([7], 0.9), 7);
  assert.equal(percentile([], 0.5), null);
});

test('money formatting', () => {
  assert.equal(money(11.684), '$11.68');
  assert.equal(money(1234.5), '$1,234.50');
  assert.equal(money(0.02258, true), '$0.0226');
  assert.equal(money(0.5, true), '$0.50');
  assert.equal(money(0.00999, true), '$0.00999');
  assert.equal(money(0.0571, true), '$0.0571');
  assert.equal(money(0.161, true), '$0.161');
  assert.equal(money(null), '—');
});

test('non-numeric values are rejected rather than coerced to zero', () => {
  assert.equal(money(''), '—');
  assert.equal(money(false), '—');
  assert.equal(compareCopay(10, [{ price: '' }, { price: false }]).verdict, null);
  assert.deepEqual(queryTokens('amoxicillin 400 mg/0 mL'), ['amoxicillin']);
});
