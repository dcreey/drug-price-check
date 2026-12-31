import { ASSUMPTIONS, cents, fairCashPrice, costPlusEstimate, money } from './core.mjs';

export const SUPPLY = { pct: 0.2, dollars: 3, days: [30, 60, 90] };
export const FEE_NOTE = `Cash prices use a ${money(ASSUMPTIONS.dispensingFee)} fill fee each time; Cost Plus-style adds its pharmacy fee and shipping to each order.`;
const clearly = (now, alt) => now - alt >= SUPPLY.dollars && (now - alt) / now >= SUPPLY.pct;

export function supplyCosts(nadacPerUnit, perDay) {
  if (!(nadacPerUnit > 0) || !(perDay > 0)) return null;
  return SUPPLY.days.map((days) => {
    const qty = perDay * days;
    const cash = fairCashPrice(nadacPerUnit, qty);
    const cp = costPlusEstimate(nadacPerUnit, qty).total;
    return { days, qty, cash: cents(cash), cashMonth: cents((cash * 30) / days), costPlus: cents(cp), costPlusMonth: cents((cp * 30) / days) };
  });
}

export function supplyAdvice(rows) {
  const r30 = rows?.find((r) => r.days === 30);
  const r90 = rows?.find((r) => r.days === 90);
  if (!r30 || !r90) return [];
  const cases = [
    ['90', r30.cashMonth, r90.cashMonth, (a, b) => `If you take it every day, a 90-day fill could cost about ${a} a month instead of ${b}: the fill fee is paid once, not three times. Ask your doctor for a 90-day prescription.`],
    ['mail', r30.costPlusMonth, r90.costPlusMonth, (a, b) => `Ordering by mail? At Cost Plus-style prices a 90-day order is about ${a} a month instead of ${b} for 30 days: the pharmacy fee and shipping are paid once (estimate; check their price).`],
  ];
  return cases.filter(([, now, alt]) => clearly(now, alt))
    .map(([key, now, alt, fmt]) => ({ key, perMonth: alt, saves: cents(now - alt), text: fmt(money(alt), money(now)) }))
    .sort((a, b) => b.saves - a.saves);
}
