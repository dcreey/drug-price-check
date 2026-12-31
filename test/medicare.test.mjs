// Ranking Medicare drug plans for a drug list (site/js/medicare.mjs): deductible, copays and coinsurance, the
// out-of-pocket cap, drugs a plan doesn't cover, and the order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { yearCost, rankPlans, onPlan, fillCost, planYear, planType, PART_D } from '../site/js/medicare.mjs';

// Cost-sharing rows as in /data/plans/<ST>.json: [type (1 copay, 2 coinsurance), amount, min, max].
const plan = (id, over = {}) => ({
  id, name: id, org: 'X', f: 0, premium: 0, deductible: 0, snp: 0,
  cost: { 1: { 30: { pref: [1, 0], std: [1, 5], ded: 0 } }, 3: { 30: { pref: null, std: [2, 0.25], ded: 1 } }, 5: { 30: { std: [2, 0.25], ded: 1 } } },
  ...over,
});
// d: tiers indexed by formulary; partd rows [p10, median, p90, plans] per unit for 30 days.
const generic = { name: 'Generic', qty: 30, d: { tiers: '11', nadac: { perUnit: 0.03 }, partd: { g: { 30: [0.02, 0.04, 0.06, 900] } } } };
const brand = { name: 'Brand', qty: 30, d: { tiers: '30', partd: { b: { 30: [20, 20, 20, 900] } } } }; // $600.30 a fill
const specialty = { name: 'Specialty', qty: 30, d: { tiers: '5', partd: { b: { 30: [100, 100, 100, 900] } } } }; // $3,000.30 a fill
const R26 = PART_D[2026];

test('CMS figures: the 2026 cap is $2,100 and 2027 is $2,400; the plan year comes from the Part D file', () => {
  assert.equal(PART_D[2026].cap, 2100);
  assert.equal(PART_D[2027].cap, 2400);
  assert.equal(planYear('2026-07-01 to 2026-09-30'), 2026);
  assert.equal(planType('S5601-012-000'), 'pdp');
  assert.equal(planType('H5253-062-000'), 'ma');
});

test('a $0 preferred copay generic and premiums: only the premium', () => {
  const r = yearCost(plan('A', { premium: 10 }), [generic], R26);
  assert.equal(r.total, 120);
  assert.equal(r.covered, 0);
  assert.deepEqual(r.notCovered, []);
});

test('deductible first (full plan price), then 25% coinsurance, on tiers where it applies', () => {
  const p = plan('A', { deductible: 615 });
  const o = onPlan(p, brand);
  assert.equal(o.tier, 3);
  assert.equal(o.planPrice, 600.3);
  // Month 1: $600.30 toward the deductible. Month 2: $14.70 more, then 25% of the rest ($585.60) = $146.40.
  assert.deepEqual(fillCost(o, 615), { pay: 600.3, dedUsed: 600.3 });
  const f2 = fillCost(o, 14.7);
  assert.equal(Math.round(f2.pay * 100) / 100, 161.1);
  // Then $150.08 a month: 600.30 + 161.10 + 9 × 150.075 passes $2,100 in month 11; capped there.
  const r = yearCost(p, [brand], R26);
  assert.equal(r.covered, 2100);
  assert.equal(r.capReached, 11);
});

test('the out-of-pocket cap: nothing more after $2,100 for covered drugs; premiums are on top', () => {
  const r = yearCost(plan('A', { premium: 50, deductible: 615 }), [specialty, generic], R26);
  assert.equal(r.covered, 2100);
  // Month 1: $615 + 25% of $2,385.30 = $1,211.33; month 2: +$750.08 = $1,961.40; month 3 reaches the cap.
  assert.equal(r.capReached, 3);
  assert.equal(r.total, 2100 + 600);
});

test('2027 rules raise the cap to $2,400', () => {
  const r = yearCost(plan('A', { deductible: 700 }), [specialty], PART_D[2027]);
  assert.equal(r.covered, 2400);
});

test('a drug not on the plan\'s list costs its cash price, outside the cap, and is named', () => {
  const r = yearCost(plan('A', { f: 1 }), [brand, generic], R26); // brand's tier on formulary 1 is 0
  assert.deepEqual(r.notCovered, ['Brand']);
  assert.equal(r.uncovered, Math.round(12 * 600.3 * 100) / 100);
  assert.equal(r.covered, 0);
});

test('a copay above the drug\'s price costs only the price', () => {
  const cheap = { name: 'Cheap', qty: 30, d: { tiers: '1', partd: { g: { 30: [0.01, 0.01, 0.01, 900] } } } }; // $0.60
  const p = plan('A', { cost: { 1: { 30: { pref: null, std: [1, 5], ded: 0 } } } });
  assert.equal(yearCost(p, [cheap], R26).covered, 7.2);
});

test('ranking: cheapest year first; type and special-needs filters', () => {
  const plans = [
    plan('S1', { premium: 40 }),
    plan('H1', { premium: 0, deductible: 615 }),
    plan('H2', { premium: 0, snp: 1 }),
  ];
  const r = rankPlans(plans, [generic, brand], { year: 2026 });
  // H1: no premium, deductible, capped at $2,100. S1: $480 premium + 12 × $150.08 = $2,280.90. H2 is a special-needs plan.
  assert.deepEqual(r.map((x) => [x.plan.id, x.total]), [['H1', 2100], ['S1', 2280.9]]);
  assert.deepEqual(rankPlans(plans, [generic], { year: 2026, type: 'pdp' }).map((x) => x.plan.id), ['S1']);
  assert.equal(rankPlans(plans, [generic], { year: 2026, snp: true }).length, 3);
});

test('restrictions are named per drug', () => {
  const g = { ...generic, d: { ...generic.d, flags: '23' } };
  assert.deepEqual(yearCost(plan('A'), [g], R26).restricted, ['Generic (quantity limit)']);
  assert.deepEqual(yearCost(plan('B', { f: 1 }), [g], R26).restricted, ['Generic (prior authorization, quantity limit)']);
});

test('local Medicare Advantage plans count only in the counties they are offered in', () => {
  const plans = [plan('H1', { c: ['39049'] }), plan('H2', { c: ['39035'] }), plan('S1'), plan('R1')];
  assert.deepEqual(rankPlans(plans, [generic], { year: 2026, county: '39049' }).map((x) => x.plan.id).sort(), ['H1', 'R1', 'S1']);
});

test('covered insulin: at most $35 a month and no deductible', () => {
  const insulin = { name: 'Insulin glargine pen injector, 100 units/mL', qty: 15, d: { tiers: '3', partd: { b: { 30: [30, 30, 30, 900] } } } }; // $450.30
  const r = yearCost(plan('A', { deductible: 615 }), [insulin], R26);
  assert.equal(r.covered, 12 * 35);
});

test('Q4 Part D files roll over to the next plan year, and missing or invalid periods stay unknown', () => {
  assert.equal(planYear('2026-10-01 to 2026-12-31'), 2027);
  assert.equal(planYear('2027-01-01 to 2027-03-31'), 2027);
  assert.equal(planYear(null), null);
  assert.equal(planYear('2026-99-99 to 2026-12-31'), null);
});
