// Ranking a state's Medicare drug plans for one person's drug list, by estimated cost for the year. Pure functions,
// shared by the plans page (plans.mjs) and the tests. Everything comes from files already on this site: the state's
// plans (/data/plans/<ST>.json: premium, deductible, cost sharing per tier) and each drug's details (/data/p/*.json:
// its tier on each formulary, and what plans pay for it).
//
// The year, month by month, with one 30-day fill of each drug a month at a retail pharmacy (the plan's preferred
// cost sharing when it has one, else standard):
//   1. Deductible: on tiers where the plan applies it, the person pays the plan's full price until the plan's
//      deductible is used up (then the tier's cost sharing on the rest of that fill).
//   2. Initial coverage: the tier's copay, or its coinsurance times the plan's price (within the plan's min/max).
//   3. Out-of-pocket cap: once what the person paid for covered drugs reaches the year's cap (PART_D), the rest of
//      the year costs nothing. Premiums and drugs the plan doesn't cover don't count toward it.
// Covered insulin costs at most $35 a month, with no deductible. Plus 12 months of premium. A drug that isn't on a plan's list is counted at its cash price (the cost-based cash
// price where NADAC prices it, else what plans pay), outside the plan, and the plan is flagged.
// It's an estimate: plans' own prices differ from the median used here, Extra Help isn't modeled, and pharmacies,
// mail order and 90-day fills change the numbers.
import { fairCashPrice, medicarePlanCost, memberCost } from './core.mjs';

// Standard Part D, from CMS: Final CY 2026 Part D Redesign Program Instructions (deductible $615, out-of-pocket
// threshold $2,100) and the CY 2027 Rate Announcement (Table V-2: $700, $2,400). See SOURCES.md.
export const PART_D = {
  2026: { cap: 2100, maxDeductible: 615 },
  2027: { cap: 2400, maxDeductible: 700 },
};

/** The plan year of Medicare's plan files, from meta.sources.partd.period ("2026-07-01 to 2026-09-30"). */
export function planYear(period) {
  const m = /^(\d{4})/.exec(period || '');
  return m ? +m[1] : null;
}

const rowObj = (r) => (r ? { type: r[0], amt: r[1], min: r[2], max: r[3] } : null);

/**
 * One drug on one plan: its tier, cost-sharing row, and the price of a 30-day fill.
 * drug = { d (details from /data/p), qty (units per 30 days), name }.
 */
export function onPlan(plan, drug) {
  const d = drug.d;
  const tier = d.tiers ? +(d.tiers[plan.f] || 0) : 0;
  const pd = d.partd && (d.partd.g || d.partd.b);
  const unitCost = pd && pd['30'] ? pd['30'][1] : null;
  const planPrice = unitCost != null ? medicarePlanCost(unitCost, drug.qty) : d.nadac ? medicarePlanCost(d.nadac.perUnit, drug.qty) : null;
  const cash = d.nadac ? fairCashPrice(d.nadac.perUnit, drug.qty) : planPrice;
  if (!tier) return { tier: 0, covered: false, planPrice, cash };
  const c = plan.cost && plan.cost[tier] && plan.cost[tier]['30'];
  const row = c ? rowObj(c.pref || c.std) : null;
  const flags = d.flags ? +d.flags[plan.f] || 0 : 0;
  return { tier, covered: true, row, ded: !!(c && c.ded), planPrice, cash, flags, insulin: INSULIN.test(drug.name || '') };
}

/** Covered insulin: at most $35 for a month's supply, and no deductible (Inflation Reduction Act, Part D). */
export const INSULIN = /\binsulin\b/i;
export const INSULIN_CAP = 35;

/** What one fill costs the person, given the deductible still to pay. Returns { pay, dedUsed } or null if unknown. */
export function fillCost(o, dedLeft) {
  if (o.insulin) {
    const share = o.row ? (o.row.type === 1 ? o.row.amt : memberCost(o.row, o.planPrice)) : null;
    const pay = Math.min(share == null ? INSULIN_CAP : share, INSULIN_CAP, o.planPrice == null ? Infinity : o.planPrice);
    return { pay, dedUsed: 0 };
  }
  if (o.planPrice == null && (!o.row || o.row.type !== 1)) return null;
  let dedUsed = 0;
  let pay = 0;
  let rest = o.planPrice;
  if (o.ded && dedLeft > 0 && o.planPrice != null) {
    dedUsed = Math.min(o.planPrice, dedLeft);
    pay += dedUsed;
    rest = o.planPrice - dedUsed;
    if (rest <= 0) return { pay, dedUsed };
  }
  if (!o.row) return null;
  const share = o.row.type === 1 ? o.row.amt : memberCost(o.row, rest);
  if (share == null) return null;
  // A copay above the drug's price: the person pays the price.
  return { pay: pay + Math.min(share, rest == null ? Infinity : rest), dedUsed };
}

/**
 * The year on one plan for a drug list. Returns { total, premiums, covered (what the person pays for covered drugs,
 * after the cap), uncovered (cash for drugs not on the list), capReached (month 1-12 or null), notCovered: [names],
 * restricted: [names], unknown: [names] }.
 */
export function yearCost(plan, drugs, { cap }) {
  const items = drugs.map((dr) => ({ dr, o: onPlan(plan, dr) }));
  let dedLeft = plan.deductible || 0;
  let paid = 0;
  let uncovered = 0;
  let capReached = null;
  const unknown = new Set();
  for (let month = 1; month <= 12; month++) {
    for (const { dr, o } of items) {
      if (!o.covered) { if (o.cash != null) uncovered += o.cash; else unknown.add(dr.name); continue; }
      if (paid >= cap) continue;
      const f = fillCost(o, dedLeft);
      if (!f) { unknown.add(dr.name); continue; }
      dedLeft -= f.dedUsed;
      const pay = Math.min(f.pay, cap - paid);
      paid += pay;
      if (paid >= cap && capReached == null) capReached = month;
    }
  }
  const premiums = 12 * (plan.premium || 0);
  return {
    total: Math.round((premiums + paid + uncovered) * 100) / 100,
    premiums, covered: Math.round(paid * 100) / 100, uncovered: Math.round(uncovered * 100) / 100, capReached,
    notCovered: items.filter((x) => !x.o.covered).map((x) => x.dr.name),
    restricted: items.filter((x) => x.o.covered && x.o.flags).map((x) => `${x.dr.name} (${restrictions(x.o.flags).join(', ')})`),
    unknown: [...unknown],
  };
}

/** The formulary flags as words (bit 1 prior authorization, 2 quantity limit, 4 step therapy). */
export function restrictions(flags) {
  return [[1, 'prior authorization'], [2, 'quantity limit'], [4, 'step therapy']].filter(([b]) => flags & b).map(([, t]) => t);
}

/** Plan type from its ID: S = stand-alone drug plan (PDP); H, R = Medicare Advantage with drug coverage. */
export const planType = (id) => (/^S/.test(id) ? 'pdp' : 'ma');

/**
 * Rank plans for a drug list: cheapest estimated year first; plans that cover every drug before those that don't,
 * when their totals tie. opts: { year, type: 'all' | 'pdp' | 'ma', snp: false, county: county code }. A local
 * Medicare Advantage plan (one with a county list, c) is kept only if it's offered in the county.
 */
export function rankPlans(plans, drugs, { year, type = 'all', snp = false, county = '' } = {}) {
  const rules = PART_D[year] || PART_D[2026];
  return plans
    .filter((p) => (type === 'all' || planType(p.id) === type) && (snp || !p.snp) && (!county || !p.c || p.c.includes(county)))
    .map((p) => ({ plan: p, ...yearCost(p, drugs, rules) }))
    .sort((a, b) => a.total - b.total || a.notCovered.length - b.notCovered.length || a.plan.name.localeCompare(b.plan.name));
}
