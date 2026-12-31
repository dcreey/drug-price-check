import { cents, fairCashPrice, money } from './core.mjs';

export const FORMS = { pct: 0.3, dollars: 5 };
// Opioids/stimulants: don't suggest switching from extended to immediate release.
export const NO_IR_HINT = /\b(oxycodone|hydrocodone|hydromorphone|morphine|oxymorphone|tapentadol|tramadol|methadone|fentanyl|methylphenidate|dexmethylphenidate|amphetamine|dextroamphetamine|lisdexamfetamine)\b/;
export const SPLIT_NOTE = 'Splitting tablets isn’t suggested here: the public data doesn’t say which tablets are scored (made to be split). Ask your pharmacist.';

const clearly = (now, alt) => now - alt >= FORMS.dollars && (now - alt) / now >= FORMS.pct;
const priced = (p) => p && (p.flags & 1) && p.unit === 'EA' && p.perUnit > 0;
const nice = (mg) => `${+mg.toFixed(3)} mg`;

export function formOf(groupName) {
  const n = String(groupName || '').toLowerCase();
  if (/pack|\{|disintegrating|chewable|sublingual|effervescent|buccal/.test(n)) return null;
  const m = /\boral (tablet|capsule)\b/.exec(n);
  if (!m) return null;
  const release = /extended release|\(\d+ hr\)|\b\d+ hr\b/.test(n) ? 'ER' : /delayed release/.test(n) ? 'DR' : 'IR';
  const base = n.replace(/\boral (tablet|capsule)\b/, 'oral X').trim();
  const core = base.replace(/extended release |delayed release |\(\d+ hr\)|\b\d+ hr\b|\b(osmotic|modified|abuse-deterrent) /g, '').replace(/\s+/g, ' ').trim();
  return { form: m[1], release, base, core };
}

export function mgOf(label) {
  const m = /^(\d+(?:\.\d+)?) mg$/.exec(String(label || '').trim());
  return m ? +m[1] : null;
}

export function cheaperForms(catalog, product, perDay) {
  if (!priced(product) || !(perDay > 0)) return [];
  const group = catalog.groups[product.g];
  const f = formOf(group?.name);
  const mg = mgOf(product.strength);
  if (!f || !mg) return [];
  const month = (p, n) => fairCashPrice(p.perUnit, n * perDay * 30);
  const now = month(product, 1);
  const best = new Map();
  const add = (key, p, n, fmt) => {
    const alt = month(p, n);
    if (!clearly(now, alt)) return;
    const item = { key, product: p, perMonth: cents(alt), now: cents(now), saves: cents(now - alt), text: fmt(money(alt), money(now)) };
    if (!best.has(key) || best.get(key).saves < item.saves) best.set(key, item);
  };
  const half = group.products.find((p) => priced(p) && mgOf(p.strength) === mg / 2);
  if (half) add('twice', half, 2, (alt, cur) => `Ask your pharmacist or doctor whether two ${nice(mg / 2)} ${f.form}s instead of one ${nice(mg)} would work for you: about ${alt} a month instead of ${cur}.`);
  for (const g of catalog.groups) {
    const gf = g !== group && formOf(g.name);
    const same = gf && g.products.find((p) => priced(p) && mgOf(p.strength) === mg);
    if (!same) continue;
    if (gf.base === f.base && gf.release === f.release && f.release !== 'ER' && gf.form !== f.form) {
      add('form', same, 1, (alt, cur) => `Ask your pharmacist or doctor whether the ${gf.form} (same strength, ${nice(mg)}) would work for you: about ${alt} a month instead of ${cur}.`);
    } else if (f.release === 'ER' && gf.release === 'IR' && gf.core === f.core && !NO_IR_HINT.test(f.core)) {
      add('release', same, 1, (alt, cur) => `The immediate-release ${gf.form} costs about ${alt} a month for the same ${nice(mg)} a day, instead of ${cur}. Ask your doctor: the dosing differs, so it isn’t a simple swap.`);
    }
  }
  return [...best.values()].sort((a, b) => b.saves - a.saves);
}
