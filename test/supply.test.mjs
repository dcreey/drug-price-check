// 30-, 60- and 90-day fills (site/js/supply.mjs): cost per month and when a longer fill or mail order is clearly cheaper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { supplyCosts, supplyAdvice, SUPPLY } from '../site/js/supply.mjs';
import { ASSUMPTIONS } from '../site/js/core.mjs';

test('cost per month: the fill fee is paid once per fill, so longer fills cost less a month', () => {
  const rows = supplyCosts(0.028, 1); // atorvastatin 20 mg, one a day
  assert.deepEqual(rows.map((r) => r.days), [30, 60, 90]);
  assert.equal(rows[0].cash, 11.84);
  assert.equal(rows[2].qty, 90);
  assert.equal(rows[2].cash, +(0.028 * 90 + ASSUMPTIONS.dispensingFee).toFixed(2));
  assert.equal(rows[2].cashMonth, 4.51);
  assert.equal(rows[0].costPlus, +(0.028 * 30 * 1.15 + 10.25).toFixed(2));
  assert.equal(rows[2].costPlusMonth, +((0.028 * 90 * 1.15 + 10.25) / 3).toFixed(2));
  assert.ok(rows[0].cashMonth > rows[1].cashMonth && rows[1].cashMonth > rows[2].cashMonth);
  assert.equal(supplyCosts(null, 1), null);
  assert.equal(supplyCosts(0.1, 0), null);
});

test('cheap generic: a 90-day fill is clearly cheaper', () => {
  const a = supplyAdvice(supplyCosts(0.028, 1));
  assert.equal(a[0].key, '90');
  assert.equal(a[0].text, 'If you take it every day, a 90-day fill could cost about $4.51 a month instead of $11.84: the fill fee is paid once, not three times. Ask your doctor for a 90-day prescription.');
  assert.equal(a[0].saves, 7.33);
});

test('pricier drug: the fee matters little, so no 90-day claim under the threshold', () => {
  // $2 a tablet: 30-day $71.00 a month, 90-day $64.67: saves $6.33 but only 9%.
  assert.deepEqual(supplyAdvice(supplyCosts(2, 1)), []);
});

test(`threshold: at least ${SUPPLY.pct * 100}% and $${SUPPLY.dollars} a month`, () => {
  // A 90-day fill always saves two fill fees over three months ($7.33 a month); the share shrinks as the price grows.
  const edge = ((2 * ASSUMPTIONS.dispensingFee) / 3 / SUPPLY.pct - ASSUMPTIONS.dispensingFee) / 30; // exactly 20%
  assert.equal(supplyAdvice(supplyCosts(edge * 0.95, 1)).some((a) => a.key === '90'), true);
  assert.equal(supplyAdvice(supplyCosts(edge * 1.05, 1)).some((a) => a.key === '90'), false);
});

test('mail order: a 90-day order beats a 30-day one by the same rule, since its fees are per order', () => {
  const a = supplyAdvice(supplyCosts(0.028, 1));
  assert.deepEqual(a.map((x) => x.key), ['90', 'mail']);
  assert.equal(a[1].text, 'Ordering by mail? At Cost Plus-style prices a 90-day order is about $4.38 a month instead of $11.22 for 30 days: the pharmacy fee and shipping are paid once (estimate; check their price).');
  assert.deepEqual(supplyAdvice(supplyCosts(3, 1)), []);
});
