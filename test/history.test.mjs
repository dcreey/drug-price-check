// NADAC history aggregation (pipeline/lib/history.mjs): weekly medians per product the way the site aggregates
// the current week, change-point storage, merging new weeks and trimming to ~3 years.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sig, weeklyMedians, encode, decode, mergeHistory, cutoffFor, readNadacWeeks, keyOfRow, brandKey } from '../pipeline/lib/history.mjs';
import { fileLines, parseCsvLine, isoDate } from '../pipeline/lib/io.mjs';

// Two package codes of one generic product (A), a brand of it (Lipitor) and a brand known only by description.
const rx = {
  ndc: new Map([['00000000001', 'a1'], ['00000000002', 'a2'], ['00000000003', 'a3'], ['00000000004', 'b1'], ['00000000009', 'x']]),
  productOfCui: (c) => ({ a1: { product: 'A', brandCui: null }, a2: { product: 'A', brandCui: null }, a3: { product: 'A', brandCui: null }, b1: { product: 'A', brandCui: 'LIP' }, x: null })[c] || null,
};
const row = (ndc, perUnit, cls = 'G', desc = 'ATORVASTATIN 20 MG TAB') => ({ ndc, perUnit, cls, desc });

test('weekly medians: generic package codes pooled (median), brands kept per brand, unknown NDCs skipped', () => {
  const weeks = new Map([
    ['2026-12-16', [row('00000000001', 0.03), row('00000000002', 0.05), row('00000000003', 0.04), row('00000000004', 9.5, 'B', 'LIPITOR 20 MG'), row('00000000009', 1), row('00000000099', 2)]],
    ['2026-12-23', [row('00000000001', 0.03), row('00000000002', 0.05), row('00000000004', 9.7, 'B', 'LIPITOR 20 MG'), row('00000000001', 0, 'B', 'ODD BRAND')]],
  ]);
  const m = weeklyMedians(weeks, keyOfRow(rx));
  assert.deepEqual([...m.keys()], ['A']);
  assert.deepEqual([...m.get('A').g], [['2026-12-16', 0.04], ['2026-12-23', 0.04]]);
  assert.deepEqual([...m.get('A').b.get('LIP')], [['2026-12-16', 9.5], ['2026-12-23', 9.7]]);
  assert.equal(m.get('A').b.has('desc:ODD BRAND'), false, 'a zero price is not a price');
  assert.equal(brandKey({ brandCui: null }, { desc: 'X' }), 'desc:X');
});

test('prices keep 4 significant figures', () => {
  assert.equal(sig(0.0123456), 0.01235);
  assert.equal(sig(1234.56), 1235);
  assert.equal(sig(NaN), null);
});

test('change points: only changes are stored, gaps are null, and decode reverses encode', () => {
  const weeks = ['2026-11-25', '2026-12-02', '2026-12-09', '2026-12-16', '2026-12-23'];
  const by = new Map([['2026-12-02', 1], ['2026-12-09', 1], ['2026-12-23', 2]]);
  const pts = encode(weeks, by);
  assert.deepEqual(pts, [['2026-12-02', 1], ['2026-12-16', null], ['2026-12-23', 2]]);
  assert.deepEqual([...decode(weeks, pts)], [...by]);
});

test('history starts at the first day of the quarter 3 years back', () => {
  assert.equal(cutoffFor('2026-12-23'), '2023-10-01');
  assert.equal(cutoffFor('2027-01-06'), '2024-01-01');
  assert.equal(cutoffFor('2027-03-31'), '2024-01-01');
});

test('merging: new weeks extend the history, a re-read week replaces the stored one, old weeks drop off', () => {
  const stored = { weeks: ['2023-09-27', '2023-10-04', '2026-12-16'], products: { A: { g: [['2023-09-27', 1], ['2026-12-16', 2]], b: { LIP: [['2023-10-04', 50]] } }, GONE: { g: [['2023-09-27', 3]] } } };
  const fresh = new Map([['A', { g: new Map([['2026-12-16', 2.5], ['2026-12-23', 2.5]]), b: new Map() }], ['NEW', { g: new Map([['2026-12-23', 7]]), b: new Map() }]]);
  const h = mergeHistory(stored, ['2026-12-16', '2026-12-23'], fresh, '2023-10-01');
  assert.deepEqual(h.weeks, ['2023-10-04', '2026-12-16', '2026-12-23']);
  assert.deepEqual(h.products.A.g, [['2023-10-04', 1], ['2026-12-16', 2.5]]);
  assert.deepEqual(h.products.A.b.LIP, [['2023-10-04', 50], ['2026-12-16', null]]);
  assert.deepEqual(h.products.NEW.g, [['2026-12-23', 7]]);
  assert.equal(h.products.GONE.g[0][0], '2023-10-04'); // still priced then (carried), absent from the fresh weeks
});

test('reads both spellings of the yearly NADAC files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nadac-'));
  const old = join(dir, 'old.csv');
  writeFileSync(old, 'NDC Description,NDC,NADAC_Per_Unit,Effective_Date,Pricing_Unit,Pharmacy_Type_Indicator,OTC,Explanation_Code,Classification_for_Rate_Setting,Corresponding_Generic_Drug_NADAC_Per_Unit,Corresponding_Generic_Drug_Effective_Date,As of Date\n"A, B 20 MG",1,0.5,01/04/2023,EA,C/I,N,1,G,,,01/04/2023\n');
  const w = await readNadacWeeks(old, { fileLines, parseCsvLine, isoDate });
  assert.deepEqual(w.get('2023-01-04'), [{ desc: 'A, B 20 MG', ndc: '00000000001', perUnit: 0.5, cls: 'G' }]);
  const bad = join(dir, 'bad.csv');
  writeFileSync(bad, 'NDC,Price\n1,2\n');
  await assert.rejects(readNadacWeeks(bad, { fileLines, parseCsvLine, isoDate }), /columns changed/);
});

test('sitemap dates: a drug page changes when its prices change or a new Medicare file comes out', async () => {
  const { lastChanged } = await import('../pipeline/build.mjs');
  const hist = { p: [['2024-01-03', 1], ['2026-11-18', 1.2]] };
  assert.equal(lastChanged({ nadac: { effective: '2026-12-01' } }, hist, null), '2026-11-18');
  assert.equal(lastChanged({ nadac: { effective: '2026-12-01' }, partd: {} }, null, '2026-10-07'), '2026-12-01');
  assert.equal(lastChanged({ partd: {} }, null, '2026-10-07'), '2026-10-07');
  assert.equal(lastChanged({}, null, null), null);
});
