// Medicare Part D annual plan cost simulation (deductible, initial coverage, out-of-pocket cap, insulin cap).
import { cents, fairCashPrice, medicarePlanCost, memberCost } from './core.mjs';
import { planYear } from './dates.mjs';

export { planYear };

// CMS Part D statutory limits (see SOURCES.md).
export const PART_D = { 2026: { cap: 2100, maxDeductible: 615 }, 2027: { cap: 2400, maxDeductible: 700 } };
export const INSULIN = /\binsulin\b/i;
export const INSULIN_CAP = 35;

export const costRowObj = (r) => (r ? { type: r[0], amt: r[1], min: r[2], max: r[3] } : null);
export const planType = (id) => (/^S/.test(id) ? 'pdp' : 'ma');
export const restrictions = (flags) => [[1, 'prior authorization'], [2, 'quantity limit'], [4, 'step therapy']].filter(([b]) => flags & b).map(([, t]) => t);

export function onPlan(plan, drug) {
  const d = drug.d;
  const tier = d.tiers ? +(d.tiers[plan.f] || 0) : 0;
  const pd = d.partd && (d.partd.g || d.partd.b);
  const unitCost = pd?.['30']?.[1] ?? null;
  const planPrice = unitCost != null ? medicarePlanCost(unitCost, drug.qty) : d.nadac ? medicarePlanCost(d.nadac.perUnit, drug.qty) : null;
  const cash = d.nadac ? fairCashPrice(d.nadac.perUnit, drug.qty) : planPrice;
  if (!tier) return { tier: 0, covered: false, planPrice, cash };
  const c = plan.cost?.[tier]?.['30'];
  return {
    tier, covered: true, row: c ? costRowObj(c.pref || c.std) : null, ded: !!c?.ded,
    planPrice, cash, flags: d.flags ? +d.flags[plan.f] || 0 : 0, insulin: INSULIN.test(drug.name || ''),
  };
}

export function fillCost(o, dedLeft) {
  if (o.insulin) {
    const share = memberCost(o.row, o.planPrice);
    return { pay: Math.min(share ?? INSULIN_CAP, INSULIN_CAP, o.planPrice ?? Infinity), dedUsed: 0 };
  }
  let dedUsed = 0, pay = 0, rest = o.planPrice;
  if (o.ded && dedLeft > 0 && o.planPrice != null) {
    dedUsed = Math.min(o.planPrice, dedLeft);
    pay = dedUsed;
    rest = o.planPrice - dedUsed;
    if (rest <= 0) return { pay, dedUsed };
  }
  const share = memberCost(o.row, rest);
  if (share == null) return null;
  // A member never pays more than the drug's negotiated price.
  return { pay: pay + Math.min(share, rest ?? Infinity), dedUsed };
}

export function yearCost(plan, drugs, { cap }) {
  const items = drugs.map((dr) => ({ dr, o: onPlan(plan, dr) }));
  let dedLeft = plan.deductible || 0, paid = 0, uncovered = 0, capReached = null;
  const unknown = new Set();
  for (let month = 1; month <= 12; month++) {
    for (const { dr, o } of items) {
      if (!o.covered) { if (o.cash != null) uncovered += o.cash; else unknown.add(dr.name); continue; }
      if (paid >= cap) continue;
      const f = fillCost(o, dedLeft);
      if (!f) { unknown.add(dr.name); continue; }
      dedLeft -= f.dedUsed;
      paid += Math.min(f.pay, cap - paid);
      if (paid >= cap && capReached == null) capReached = month;
    }
  }
  const premiums = cents(12 * (plan.premium || 0));
  return {
    total: cents(premiums + paid + uncovered), premiums, covered: cents(paid), uncovered: cents(uncovered), capReached,
    notCovered: items.filter((x) => !x.o.covered).map((x) => x.dr.name),
    restricted: items.filter((x) => x.o.covered && x.o.flags).map((x) => `${x.dr.name} (${restrictions(x.o.flags).join(', ')})`),
    unknown: [...unknown],
  };
}

export function rankPlans(plans, drugs, { year, type = 'all', snp = false, county = '' } = {}) {
  const rules = PART_D[year] || PART_D[2026];
  return plans
    .filter((p) => (type === 'all' || planType(p.id) === type) && (snp || !p.snp) && (!county || !p.c || p.c.includes(county)))
    .map((p) => ({ plan: p, ...yearCost(p, drugs, rules) }))
    .sort((a, b) => a.total - b.total || a.notCovered.length - b.notCovered.length || a.plan.name.localeCompare(b.plan.name));
}
