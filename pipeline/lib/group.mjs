// Group RxNorm clinical drugs by substance(s), dose form, and release duration (DECISIONS 17–18).
import { prettyName, strengthOf } from '../../site/js/core.mjs';

const units = (text) => prettyName('x ' + text).slice(2);
const quantityLabel = (q) => { const [n, u] = q.split(' '); return u === 'ACTUAT' ? `${n} actuations` : units(q); };
export const slugify = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100).replace(/-+$/, '');
const soloSlug = (name, id) => `${slugify(name).slice(0, 60).replace(/-+$/, '') || 'product'}-${String(id).replace(/[^a-z0-9-]/g, '')}`.slice(0, 120);

export function drugOf(p) {
  const solo = (name) => ({ key: 'solo:' + p.id, name, slug: soloSlug(name, p.id), strength: '' });
  const rx = p.rxName;
  if (!rx || p.tty === 'GPCK' || p.tty === 'BPCK' || !p.doseForm) return solo(p.name || (rx ? prettyName(rx) : p.id));
  const parts = parseName(rx, p.doseForm);
  if (!parts) return solo(prettyName(rx));
  const subs = parts.components.map((c) => c.substance);
  const key = [parts.qualifier || '', parts.durations.join(' '), subs.slice().sort().join(' / '), p.doseForm].join('|');
  const lead = subs.join(' / ');
  const notes = [
    ...(parts.qualifier ? [units(parts.qualifier).replace(/\b([A-Z])([a-z])/g, (_, a, b) => a.toLowerCase() + b)] : []),
    ...parts.durations.map((d) => d.toLowerCase()),
  ];
  const name = `${lead.charAt(0).toUpperCase()}${lead.slice(1)} ${p.doseForm.toLowerCase()}${notes.length ? ` (${notes.join(', ')})` : ''}`;
  let strength = parts.components.map((c) => (parts.components.length > 1 ? `${c.substance} ${units(c.amount)}` : units(c.amount))).join(' / ');
  if (parts.quantities.length) strength += ', ' + parts.quantities.map(quantityLabel).join(', ');
  if (parts.brand) strength += ` (${parts.brand})`;
  return { key, name, slug: slugify(name), strength };
}

export function parseName(rxName, doseForm) {
  let s = String(rxName), brand = null, approval = null, qualifier = null;
  const b = / \[([^\]]+)\]$/.exec(s);
  if (b) { brand = b[1]; s = s.slice(0, b.index); }
  if (!s.endsWith(' ' + doseForm)) return null;
  s = s.slice(0, -doseForm.length - 1);
  const a = /^((?:NDA|ANDA|BLA)\d+) /.exec(s);
  if (a) { approval = a[1]; s = s.slice(a[0].length); }
  // Leading qualifiers ("Osmotic", "Abuse-Deterrent", "Pediatric") distinguish distinct products.
  const qm = /^(?!\d+(?:\.\d+)? [A-Z]+ )(.+?) (?=\d+(?:\.\d+)? (?:HR|ML|ACTUAT) )/.exec(s);
  if (qm && !/ \d[\d.]* [A-Z]/.test(qm[1].replace(/^[\d.]+ MG, [\d.]+ MG Dose$/, ''))) { qualifier = qm[1]; s = s.slice(qm[0].length); }
  const durations = [], quantities = [];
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
  return components.length ? { qualifier, durations, quantities, components, brand, approval } : null;
}

export function uniqueLabels(members) {
  const count = new Map();
  for (const m of members) count.set(m.strength, (count.get(m.strength) || 0) + 1);
  for (const m of members) {
    if (count.get(m.strength) < 2) continue;
    const extra = m.brands?.length ? m.brands.slice(0, 2).join(', ') : `RxNorm ${m.id}`;
    m.strength = m.strength ? `${m.strength} (${extra})` : extra;
  }
  const seen = new Set();
  for (const m of members) {
    if (seen.has(m.strength)) m.strength += ` (RxNorm ${m.id})`;
    seen.add(m.strength);
  }
}

// Pick default strength: best price kind (generic > brand > Medicare), most widely stocked (within 10%), then middle strength.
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
