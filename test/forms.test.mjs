// Cheaper forms of the same drug (site/js/forms.mjs): what counts, the threshold, and the wording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIndex } from '../site/js/core.mjs';
import { cheaperForms, formOf, mgOf, FORMS, SPLIT_NOTE } from '../site/js/forms.mjs';

// index.json v2 rows: [id, name, ingredients, brands, extra, flags, drug, strength, unit, per-unit price]
const catalog = parseIndex({
  v: 2,
  groups: [
    ['x-oral-tablet', 'Xamine oral tablet', '2'], ['x-oral-capsule', 'Xamine oral capsule', '4'],
    ['x-er', 'Xamine extended release oral tablet (24 hr)', '5'], ['x-er-cap', 'Xamine extended release oral capsule (24 hr)', '7'],
    ['oxy-er', 'Oxycodone hydrochloride extended release oral tablet (12 hr)', '8'], ['oxy', 'Oxycodone hydrochloride oral tablet', '9'],
    ['cheap', 'Cheapamine oral tablet', '11'],
  ],
  products: [
    ['1', 'Xamine 20 mg oral tablet', 'xamine', '', '', 1, 0, '20 mg', 'EA', 0.2],
    ['2', 'Xamine 40 mg oral tablet', 'xamine', '', '', 1, 0, '40 mg', 'EA', 1.0],
    ['3', 'Xamine 80 mg oral tablet', 'xamine', '', '', 1, 0, '80 mg', 'EA', 0.3],
    ['4', 'Xamine 40 mg oral capsule', 'xamine', '', '', 1, 1, '40 mg', 'EA', 0.5],
    ['5', '24 hr Xamine 40 mg extended release oral tablet', 'xamine', '', '', 1, 2, '40 mg', 'EA', 2.0],
    ['7', '24 hr Xamine 40 mg extended release oral capsule', 'xamine', '', '', 1, 3, '40 mg', 'EA', 0.4],
    ['8', '12 hr Oxycodone hydrochloride 10 mg extended release oral tablet', 'oxycodone', '', '', 1, 4, '10 mg', 'EA', 3],
    ['9', 'Oxycodone hydrochloride 10 mg oral tablet', 'oxycodone', '', '', 1, 5, '10 mg', 'EA', 0.3],
    ['10', 'Cheapamine 10 mg oral tablet', 'cheapamine', '', '', 1, 6, '10 mg', 'EA', 0.02],
    ['11', 'Cheapamine 20 mg oral tablet', 'cheapamine', '', '', 1, 6, '20 mg', 'EA', 0.05],
  ],
});
const P = (id) => catalog.byId.get(id);

test('forms and strengths are read from names', () => {
  assert.deepEqual(formOf('Xamine extended release oral tablet (24 hr)'), { form: 'tablet', release: 'ER', base: 'xamine extended release oral X (24 hr)', core: 'xamine oral X' });
  assert.equal(formOf('Omeprazole delayed release oral capsule').release, 'DR');
  assert.equal(formOf('Ondansetron disintegrating oral tablet'), null);
  assert.equal(formOf('{14 (lamotrigine 25 mg oral tablet) } pack'), null);
  assert.equal(mgOf('20 mg'), 20);
  assert.equal(mgOf('0.05 mg'), 0.05);
  assert.equal(mgOf('amlodipine 5 mg / atorvastatin 10 mg'), null);
});

test('two of half the strength, and the capsule, when clearly cheaper; best first, worded as a question', () => {
  const r = cheaperForms(catalog, P('2'), 1);
  assert.deepEqual(r.map((x) => x.key), ['twice', 'form']);
  assert.equal(r[0].text, 'Ask your pharmacist or doctor whether two 20 mg tablets instead of one 40 mg would work for you: about $23.00 a month instead of $41.00.');
  assert.match(r[1].text, /^Ask your pharmacist or doctor whether the capsule \(same strength, 40 mg\) would work for you: about \$26\.00 a month/);
  assert.equal(r[0].saves, 18);
});

test('never suggests halving a tablet (no data on scoring), and says so', () => {
  // 80 mg at $0.30 would make half a tablet cheaper than a 40 mg, but it isn't offered.
  assert.ok(cheaperForms(catalog, P('2'), 1).every((x) => x.product.id !== '3'));
  assert.match(SPLIT_NOTE, /scored/);
});

test('extended release: immediate release only as "ask your doctor; dosing differs"; no ER tablet/capsule swaps', () => {
  const r = cheaperForms(catalog, P('5'), 1);
  assert.deepEqual(r.map((x) => x.key), ['release']);
  assert.match(r[0].text, /^The immediate-release capsule costs about \$26\.00 a month for the same 40 mg a day, instead of \$71\.00\. Ask your doctor: the dosing differs, so it isn’t a simple swap\.$/);
  assert.ok(r.every((x) => x.product.id !== '7'));
  assert.ok(!/would work for you/.test(r[0].text));
});

test('no immediate-release hint for opioids and stimulants', () => {
  assert.deepEqual(cheaperForms(catalog, P('8'), 1), []);
});

test(`threshold: at least ${FORMS.pct * 100}% and $${FORMS.dollars} a month`, () => {
  // Two 10 mg at $0.02 vs one 20 mg at $0.05: saves $0.30 a month, far under $5.
  assert.deepEqual(cheaperForms(catalog, P('11'), 1), []);
  // Twice a day doubles the saving: 2 × $18.
  assert.equal(cheaperForms(catalog, P('2'), 2)[0].saves, 36);
  assert.deepEqual(cheaperForms(catalog, P('2'), 0), []);
});
