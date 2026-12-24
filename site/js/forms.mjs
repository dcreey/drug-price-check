// Cheaper forms of the same drug, on a drug's page: whether the same daily amount is clearly cheaper another way
// (two lower-strength tablets, the capsule instead of the tablet, or, only as a question for the doctor, the
// immediate-release form). Pure functions on the search catalog (core.mjs parseIndex), whose per-unit prices are
// this week's generic NADAC; compared as cost-based cash prices for 30 days (NADAC × quantity + the fill fee).
import { fairCashPrice, money } from './core.mjs';

// "Clearly cheaper": at least 30% and $5 a month less (the estimates are rough, and pill burden and habit matter).
export const FORMS = { pct: 0.3, dollars: 5 };

const r2 = (x) => Math.round(x * 100) / 100;
const clearly = (now, alt) => now - alt >= FORMS.dollars && (now - alt) / now >= FORMS.pct;

/** "Oral tablet" / "oral capsule", the release kind and the rest of a drug's name. null for other forms. */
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

/** The mg strength of a single-ingredient label ("20 mg"), else null. */
export function mgOf(label) {
  const m = /^(\d+(?:\.\d+)?) mg$/.exec(String(label || '').trim());
  return m ? +m[1] : null;
}

export const NO_IR_HINT = /\b(oxycodone|hydrocodone|hydromorphone|morphine|oxymorphone|tapentadol|tramadol|methadone|fentanyl|methylphenidate|dexmethylphenidate|amphetamine|dextroamphetamine|lisdexamfetamine)\b/;

const priced = (p) => p && (p.flags & 1) && p.unit === 'EA' && p.perUnit > 0;
const nice = (mg) => `${+mg.toFixed(3)} mg`;

/**
 * Cheaper ways to take the same daily amount, from the catalog: [{ key, product, text, perMonth, now, saves }],
 * best first. perDay is how many of the current tablets or capsules a day.
 *   twice    two tablets/capsules of half the strength (same drug)
 *   form     the same strength as a capsule instead of a tablet, or the reverse (same salt; immediate or delayed
 *            release only: extended-release tablets and capsules release the drug differently)
 *   release  the immediate-release form at the same strength, for an extended-release drug: never a swap,
 *            only "ask your doctor; dosing differs". Not for opioids and stimulants (NO_IR_HINT), where moving
 *            from extended to immediate release is a bigger clinical change than a price line should hint at
 * Halving a tablet is never suggested: the public data doesn't say which tablets are scored.
 */
export function cheaperForms(catalog, product, perDay) {
  if (!priced(product) || !(perDay > 0)) return [];
  const group = catalog.groups[product.g];
  const f = formOf(group && group.name);
  const mg = mgOf(product.strength);
  if (!f || !mg) return [];
  const month = (p, n) => fairCashPrice(p.perUnit, n * perDay * 30);
  const now = month(product, 1);
  const out = [];
  const add = (key, p, n, text) => {
    const alt = month(p, n);
    if (clearly(now, alt)) out.push({ key, product: p, perMonth: r2(alt), now: r2(now), saves: r2(now - alt), text: text(money(alt), money(now)) });
  };
  const unit = f.form;
  // Two of half the strength, same drug.
  const half = group.products.find((p) => priced(p) && mgOf(p.strength) === mg / 2);
  if (half) add('twice', half, 2, (alt, cur) => `Ask your pharmacist or doctor whether two ${nice(mg / 2)} ${unit}s instead of one ${nice(mg)} would work for you: about ${alt} a month instead of ${cur}.`);
  // Other drugs of the same ingredient(s): the other form, or immediate release.
  for (const g of catalog.groups) {
    if (g === group) continue;
    const gf = formOf(g.name);
    if (!gf) continue;
    const same = g.products.find((p) => priced(p) && mgOf(p.strength) === mg);
    if (!same) continue;
    if (gf.base === f.base && gf.release === f.release && f.release !== 'ER' && gf.form !== f.form) {
      add('form', same, 1, (alt, cur) => `Ask your pharmacist or doctor whether the ${gf.form} (same strength, ${nice(mg)}) would work for you: about ${alt} a month instead of ${cur}.`);
    } else if (f.release === 'ER' && gf.release === 'IR' && gf.core === f.core && !NO_IR_HINT.test(f.core)) {
      add('release', same, 1, (alt, cur) => `The immediate-release ${gf.form} costs about ${alt} a month for the same ${nice(mg)} a day, instead of ${cur}. Ask your doctor: the dosing differs, so it isn’t a simple swap.`);
    }
  }
  // One of each kind, the biggest saving first.
  const best = new Map();
  for (const o of out) if (!best.has(o.key) || best.get(o.key).saves < o.saves) best.set(o.key, o);
  return [...best.values()].sort((a, b) => b.saves - a.saves);
}

export const SPLIT_NOTE = 'Splitting tablets isn’t suggested here: the public data doesn’t say which tablets are scored (made to be split). Ask your pharmacist.';
