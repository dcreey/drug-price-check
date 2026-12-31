// The wording rules for the price-trend line (site/js/trend.mjs), on made-up weekly series with the month-to-month
// wobble real NADAC medians have (±10–20% as package codes come and go).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trend, weekly, sparkPoints, TREND, SHORTAGE } from '../site/js/trend.mjs';

const ASOF = '2026-12-23';
const CUTOFF = '2023-10-01';
/** Weekly values ending at ASOF -> change points (one per week, as the stored history would hold them). */
function pts(values) {
  const end = Date.parse(ASOF + 'T00:00:00Z');
  return values.map((v, i) => [new Date(end - (values.length - 1 - i) * 7 * 86400000).toISOString().slice(0, 10), v]);
}
/** n weeks around a level, with a repeatable monthly wobble of ±wobble. */
function noisy(n, level, wobble = 0.12, seed = 1) {
  let x = seed;
  const out = [];
  let cur = level;
  for (let i = 0; i < n; i++) {
    if (i % 4 === 0) { x = (x * 9301 + 49297) % 233280; cur = level * (1 + wobble * (2 * (x / 233280) - 1)); }
    out.push(+cur.toPrecision(4));
  }
  return out;
}
const ramp = (n, from, to) => Array.from({ length: n }, (_, i) => +(from + ((to - from) * i) / (n - 1)).toPrecision(4));
const t = (values, o = {}) => trend(pts(values), { asOf: ASOF, cutoff: CUTOFF, ...o });

test('weekly() fills every week up to the NADAC week from change points', () => {
  const w = weekly([['2026-11-25', 1], ['2026-12-09', 2]], ASOF);
  assert.deepEqual(w.map((x) => x.v), [1, 1, 2, 2, 2]);
  assert.equal(w.at(-1).date, ASOF);
  assert.deepEqual(weekly([['2026-12-02', 1], ['2026-12-16', null]], ASOF).map((x) => x.v), [1, 1, null, null]);
});

test('a noisy but flat price is steady, not rising or falling', () => {
  const r = t(noisy(169, 0.03, 0.08));
  assert.equal(r.kind, 'steady');
  assert.equal(r.text, 'Price to pharmacies: steady since Oct 2023.');
});

test('a long fall with a steady last 6 months', () => {
  const v = [...ramp(130, 0.05, 0.03), ...noisy(39, 0.03, 0.05)];
  const r = t(v);
  assert.equal(r.kind, 'down');
  assert.equal(r.text, 'Price to pharmacies: down 40% since Oct 2023, steady for 6 months.');
});

test('wobble alone: ±10% never reads as a trend; ±20% never as a jump or a possible shortage', () => {
  for (let seed = 1; seed < 100; seed++) {
    const r = t(noisy(169, 1.2, 0.1, seed));
    assert.ok(['steady', 'same'].includes(r.kind), `${seed}: ${r.text}`);
    const r2 = t(noisy(169, 1.2, 0.2, seed));
    assert.ok(r2.kind !== 'jump' && !r2.text.includes('shortage'), `${seed}: ${r2.text}`);
  }
});

test('a price that triples and holds is a jump, dated from the rise, with the shortage note (never a claim)', () => {
  const v = [...noisy(140, 0.26, 0.05), ...noisy(29, 0.78, 0.03)];
  const r = t(v);
  assert.equal(r.kind, 'jump');
  assert.match(r.text, /^Price to pharmacies: up 3× since June\. /);
  assert.ok(r.text.endsWith(SHORTAGE));
  assert.ok(!/there is a shortage|is in shortage/.test(r.text));
});

test('a one-week spike is not a jump; a rise must hold', () => {
  const v = [...noisy(168, 0.5, 0.05), 1.5];
  assert.notEqual(t(v).kind, 'jump');
  const held = [...noisy(163, 0.5, 0.05), 1.5, 1.5, 1.5, 1.5, 1.5, 1.5];
  assert.equal(t(held).kind, 'jump');
});

test('coming back from a dip is not a jump', () => {
  const v = [...noisy(120, 0.42, 0.05), ...noisy(20, 0.14, 0.05), ...noisy(29, 0.43, 0.05)];
  assert.notEqual(t(v).kind, 'jump');
});

test('a rise under the jump threshold is "up", without the shortage note', () => {
  const v = [...noisy(143, 1, 0.04), ...noisy(26, 1.4, 0.03)];
  const r = t(v);
  assert.equal(r.kind, 'up');
  assert.ok(!r.text.includes('shortage'), r.text);
  assert.match(r.text, /^Price to pharmacies: up (35|40|45)% since Oct 2023/);
});

test('recent moves: down in 6 months, up and down', () => {
  const v = [...noisy(143, 1, 0.03), ...ramp(26, 1, 0.5)];
  assert.match(t(v).text, /, down (40|45)% in 6 months\.$/);
  const zig = [...noisy(143, 1, 0.03), ...[1.3, 0.8, 1.25, 0.85, 1.2, 0.9].flatMap((x) => [x, x, x, x]), 1, 1];
  assert.match(t(zig).text, /up and down in the last 6 months\.$/);
});

test('too little history: says when it was first priced, and names a new generic from First Time NADAC Rates', () => {
  const r = t(noisy(5, 2));
  assert.equal(r.kind, 'short');
  assert.equal(r.text, 'Price to pharmacies: first priced Nov 2026; too soon to show a trend.');
  assert.equal(t(noisy(5, 2), { newSince: '2026-11-25' }).text, 'Price to pharmacies: new generic, first priced Nov 2026; too soon to show a trend.');
  assert.equal(t(noisy(TREND.MIN_WEEKS - 1, 2)).kind, 'short');
  assert.notEqual(t(noisy(TREND.MIN_WEEKS, 2)).kind, 'short');
});

test('history that starts after the window: the period is "since first priced", not the window', () => {
  const v = ramp(60, 1, 0.5);
  assert.match(t(v).text, /^Price to pharmacies: down 45% since first priced Nov 2025/);
  assert.match(t(v, { newSince: '2025-11-05' }).text, /since it was first priced as a new generic in Nov 2025/);
});

test('brand prices say they are invoice prices before confidential rebates', () => {
  assert.match(t(noisy(169, 500, 0.02), { brand: true }).text, /^Price to pharmacies \(brand invoice price, before confidential rebates\): /);
  assert.match(t(noisy(5, 500), { brand: true, newSince: '2026-11-25' }).text, /new drug, first priced/);
});

test('no line when there is no history or NADAC stopped pricing it', () => {
  assert.equal(trend([], { asOf: ASOF }), null);
  assert.equal(trend([['2024-01-03', 1], ['2026-06-03', null]], { asOf: ASOF }), null);
});

test('amounts: percentages under 2×, multiples from 2×', () => {
  const v = [...noisy(8, 0.1, 0), ...ramp(161, 0.1, 0.25)];
  assert.match(t(v).text, /up 2\.\d× since Oct 2023/);
});

test('sparkline points fit the box and skip missing weeks', () => {
  const p = sparkPoints([1, 2, null, 3], 64, 18).split(' ').map((s) => s.split(',').map(Number));
  assert.equal(p.length, 3);
  for (const [x, y] of p) assert.ok(x >= 0 && x <= 64 && y >= 0 && y <= 18);
  assert.equal(p[0][1] > p[2][1], true); // higher price, higher on the page
  assert.equal(sparkPoints([1]), '');
});

test('gaps around 6 months ago, leading nulls, and missing dates never produce Infinity or false shortage notes', () => {
  // 16-week gap spanning 6 months ago, followed by a noisy recent tail (not steady, so the 6-month branch runs).
  const gapped = [...Array(130).fill(1), ...Array(16).fill(null), ...[1, 1.3, 1, 1.3, 1, 1.3, 1, 1.3, 1, 1.3, 1, 1.3, 1, 1.3, 1, 1.3, 1, 1.3, 1, 1.3, 1, 1.3, 1]];
  const r = t(gapped);
  assert.ok(r && !/Infinity|NaN/.test(r.text), r && r.text);
  assert.ok(!r.text.includes('shortage'), r.text);
  // Leading null weeks before the first price.
  const leading = [...Array(20).fill(null), ...Array(30).fill(1)];
  const r2 = t(leading);
  assert.ok(r2 && !/Infinity|NaN/.test(r2.text), r2 && r2.text);
  // Missing or invalid asOf date.
  assert.deepEqual(weekly([['2026-11-25', 1]], null), []);
  assert.equal(trend([['2026-11-25', 1]], { asOf: null }), null);
});
