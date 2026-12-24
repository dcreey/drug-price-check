// What a month costs with a 30-, 60- or 90-day fill, and whether a 90-day fill or a 90-day mail order is clearly
// cheaper. Pure functions, shared by the drug page and the tests. Prices are the site's own estimates: a
// cost-based cash price (NADAC × quantity + the dispensing fee, charged once per fill) and the Cost Plus formula
// (NADAC × 1.15 + pharmacy fee + shipping, once per order). Fixed fees per fill are why a longer supply costs less
// per month.
import { ASSUMPTIONS, fairCashPrice, costPlusEstimate, money } from './core.mjs';

// "Clearly cheaper": at least 20% and $3 a month less than a 30-day fill at the pharmacy.
export const SUPPLY = { pct: 0.2, dollars: 3, days: [30, 60, 90] };

const r2 = (x) => Math.round(x * 100) / 100;
const clearly = (now, alt) => now - alt >= SUPPLY.dollars && (now - alt) / now >= SUPPLY.pct;

/** Cost per fill and per month for each supply, for perDay units a day. null without a NADAC price. */
export function supplyCosts(nadacPerUnit, perDay) {
  if (!(nadacPerUnit > 0) || !(perDay > 0)) return null;
  return SUPPLY.days.map((days) => {
    const qty = perDay * days;
    const cash = fairCashPrice(nadacPerUnit, qty);
    const cp = costPlusEstimate(nadacPerUnit, qty).total;
    return { days, qty, cash: r2(cash), cashMonth: r2((cash * 30) / days), costPlus: r2(cp), costPlusMonth: r2((cp * 30) / days) };
  });
}


/**
 * Whether a 90-day fill, or a 90-day mail order, is clearly cheaper per month than a 30-day fill at the pharmacy.
 * Returns [{ key, text, perMonth, saves }], best first.
 */
export function supplyAdvice(rows) {
  if (!rows) return [];
  const m30 = rows.find((r) => r.days === 30).cashMonth;
  const r90 = rows.find((r) => r.days === 90);
  const out = [];
  if (clearly(m30, r90.cashMonth)) {
    out.push({ key: '90', perMonth: r90.cashMonth, saves: r2(m30 - r90.cashMonth), text: `A 90-day fill could cost about ${money(r90.cashMonth)} a month instead of ${money(m30)}: the fill fee is paid once, not three times. Ask your doctor for a 90-day prescription.` });
  }
  if (clearly(m30, r90.costPlusMonth) && r90.costPlusMonth < r90.cashMonth - 1) {
    out.push({ key: 'mail', perMonth: r90.costPlusMonth, saves: r2(m30 - r90.costPlusMonth), text: `A 90-day mail order at Cost Plus-style prices could cost about ${money(r90.costPlusMonth)} a month (estimate; check their price).` });
  }
  return out.sort((a, b) => b.saves - a.saves);
}

export const FEE_NOTE = `Cash prices use a ${money(ASSUMPTIONS.dispensingFee)} fill fee each time; Cost Plus-style adds its pharmacy fee and shipping to each order.`;
