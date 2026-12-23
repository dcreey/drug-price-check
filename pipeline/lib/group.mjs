// Groups drug products (RxNorm clinical drugs, one per strength) into drugs, the unit a person searches for:
// "Atorvastatin oral tablet" holds the 10, 20, 40 and 80 mg tablets. The rules are in DECISIONS.md (17 and 18).
//
// The grouping key is read from RxNorm's own name for the product, with the dose form taken from RxNorm's
// has_dose_form relation (not guessed from the words):
//   - the substances as RxNorm names them (the "basis of strength"), so salts that are different products stay
//     apart: "doxycycline hyclate" and "doxycycline monohydrate", "metoprolol tartrate" and "metoprolol succinate";
//   - every substance, so a combination ("amlodipine / atorvastatin") is never grouped with a single ingredient;
//   - the dose form, which also carries the route and the release ("Oral Tablet", "Extended Release Oral Tablet",
//     "Delayed Release Oral Capsule", "Pen Injector");
//   - the release duration RxNorm puts in front ("12 HR", "24 HR"), so bupropion SR (12 hr) and XL (24 hr),
//     which share the dose form "Extended Release Oral Tablet", stay apart.
// A pack (GPCK/BPCK) or a product RxNorm doesn't know is its own drug.
import { prettyName, strengthOf } from '../../site/js/core.mjs';

/**
 * The drug a product belongs to.
 * p = { id, rxName, tty, doseForm, brands: [..] }; rxName and doseForm come from RxNorm (null if unknown).
 * Returns { key, name, slug, strength } where strength is the label of this product within its drug ("20 mg").
 */
export function drugOf(p) {
  const solo = (name) => ({ key: 'solo:' + p.id, name, slug: soloSlug(name, p.id), strength: '' });
  const rx = p.rxName;
  if (!rx || p.tty === 'GPCK' || p.tty === 'BPCK' || !p.doseForm) return solo(p.name || (rx ? prettyName(rx) : p.id));
  const parts = parseName(rx, p.doseForm);
  if (!parts) return solo(prettyName(rx));
  const subs = parts.components.map((c) => c.substance);
  const key = [parts.qualifier || '', parts.durations.join(' '), subs.slice().sort().join(' / '), p.doseForm].join('|');
  const lead = subs.join(' / ');
  let name = `${lead.charAt(0).toUpperCase()}${lead.slice(1)} ${p.doseForm.toLowerCase()}`;
  const notes = [];
  if (parts.qualifier) notes.push(units(parts.qualifier).replace(/\b([A-Z])([a-z])/g, (x, a, b) => a.toLowerCase() + b));
  for (const d of parts.durations) notes.push(d.toLowerCase());
  if (notes.length) name += ` (${notes.join(', ')})`;
  const amounts = parts.components.map((c) => (parts.components.length > 1 ? `${c.substance} ${units(c.amount)}` : units(c.amount)));
  let strength = amounts.join(' / ');
  if (parts.quantities.length) strength += ', ' + parts.quantities.map(quantityLabel).join(', ');
  if (parts.brand) strength += ` (${parts.brand})`;
  return { key, name, slug: slugify(name), strength };
}

/**
 * Split an RxNorm product name into its parts, or null if it doesn't have the usual shape.
 * "24 HR metoprolol succinate 25 MG Extended Release Oral Tablet" with dose form "Extended Release Oral Tablet" ->
 * { qualifier: null, durations: ['24 HR'], quantities: [], components: [{ substance: 'metoprolol succinate', amount: '25 MG' }] }
 */
export function parseName(rxName, doseForm) {
  let s = String(rxName);
  let brand = null;
  const b = / \[([^\]]+)\]$/.exec(s);
  if (b) { brand = b[1]; s = s.slice(0, b.index); }
  if (!s.endsWith(' ' + doseForm)) return null;
  s = s.slice(0, -doseForm.length - 1);
  let approval = null;
  const a = /^((?:NDA|ANDA|BLA)\d+) /.exec(s);
  if (a) { approval = a[1]; s = s.slice(a[0].length); }
  // RxNorm qualifiers in front ("Osmotic", "Abuse-Deterrent", "30/70 Release", "Pediatric", "0.25 MG, 0.5 MG Dose")
  // tell otherwise alike products apart, so they are part of the drug.
  let qualifier = null;
  const qm = /^(?!\d+(?:\.\d+)? [A-Z]+ )(.+?) (?=\d+(?:\.\d+)? (?:HR|ML|ACTUAT) )/.exec(s);
  if (qm && !/ \d[\d.]* [A-Z]/.test(qm[1].replace(/^[\d.]+ MG, [\d.]+ MG Dose$/, ''))) { qualifier = qm[1]; s = s.slice(qm[0].length); }
  const durations = [];
  const quantities = [];
  let m;
  while ((m = /^(\d+(?:\.\d+)?) ([A-Z]+) /.exec(s))) {
    (m[2] === 'HR' ? durations : quantities).push(`${m[1]} ${m[2]}`);
    s = s.slice(m[0].length);
  }
  const components = [];
  for (const c of s.split(' / ')) {
    const cm = /^(.*?) (\d[\d.]*(?: \S+)?)$/.exec(c);
    if (!cm || !cm[1]) return null;
    components.push({ substance: cm[1], amount: cm[2] });
  }
  if (!components.length) return null;
  return { qualifier, durations, quantities, components, brand, approval };
}

function units(text) {
  return prettyName('x ' + text).slice(2);
}

function quantityLabel(q) {
  const [n, u] = q.split(' ');
  if (u === 'ACTUAT') return `${n} actuations`;
  return units(q);
}

export function slugify(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100).replace(/-+$/, '');
}

function soloSlug(name, id) {
  const base = slugify(name).slice(0, 60).replace(/-+$/, '');
  return `${base || 'product'}-${String(id).replace(/[^a-z0-9-]/g, '')}`.slice(0, 120);
}

/**
 * Give every product of a drug a label of its own. Products RxNorm tells apart only by approval number (three
 * "200 actuation albuterol 0.09 mg/actuation metered dose inhaler") get their brand names, else their RxNorm id.
 * members = [{ id, strength, brands: [..] }]; changes strength in place.
 */
export function uniqueLabels(members) {
  const count = new Map();
  for (const m of members) count.set(m.strength, (count.get(m.strength) || 0) + 1);
  for (const m of members) {
    if (count.get(m.strength) < 2) continue;
    const extra = m.brands && m.brands.length ? m.brands.slice(0, 2).join(', ') : `RxNorm ${m.id}`;
    m.strength = m.strength ? `${m.strength} (${extra})` : extra;
  }
  const seen = new Set();
  for (const m of members) {
    if (seen.has(m.strength)) m.strength += ` (RxNorm ${m.id})`;
    seen.add(m.strength);
  }
}

/**
 * The strength a drug opens with. The public sources here don't say how often each strength is dispensed, so:
 *   1. only products with the best kind of price the drug has: a generic NADAC price, else a brand NADAC price,
 *      else a Medicare plan price;
 *   2. of those, the strengths sold under nearly the most package codes (NDCs in this week's NADAC, within 10%
 *      of the most), a stand-in for how widely a strength is made and stocked; with no NADAC package codes, the
 *      number of Medicare formularies that list it;
 *   3. of those, the middle strength (the lower of the two middle ones if there's an even number), because the
 *      package-code counts are close for most drugs and the extremes (the smallest and largest doses) are the
 *      least used.
 * members = [{ id, name, flags, ndcs, formularies }] (flags: 1 generic NADAC, 2 brand NADAC, 4 Medicare price).
 */
export function pickDefault(members) {
  if (members.length === 1) return members[0].id;
  let pool = members;
  for (const bit of [1, 2, 4]) {
    const priced = members.filter((m) => m.flags & bit);
    if (priced.length) { pool = priced; break; }
  }
  const measure = pool.some((m) => m.ndcs > 0) ? (m) => m.ndcs || 0 : (m) => m.formularies || 0;
  const top = Math.max(...pool.map(measure));
  if (top > 0) pool = pool.filter((m) => measure(m) >= 0.9 * top);
  pool = pool.slice().sort((x, y) => strengthOf(x) - strengthOf(y) || x.name.localeCompare(y.name) || String(x.id).localeCompare(String(y.id)));
  return pool[Math.floor((pool.length - 1) / 2)].id;
}
