// Weekly NADAC median aggregation and change-point encoding shared by build, history, and tests.
import { percentile } from '../../site/js/core.mjs';

export const HISTORY_YEARS = 3;
export const sig = (v) => (v != null && Number.isFinite(v) ? +v.toPrecision(4) : null);
export const median = (values) => percentile(values.slice().sort((a, b) => a - b), 0.5);
export const brandKey = (pr, r) => (pr?.brandCui ? pr.brandCui : 'desc:' + r.desc);

export function weeklyMedians(rowsByWeek, keyOf) {
  const out = new Map();
  for (const [date, rows] of rowsByWeek) {
    const acc = new Map();
    for (const r of rows) {
      const k = keyOf(r);
      if (!k || !(r.perUnit > 0)) continue;
      const a = acc.get(k.id) || (acc.set(k.id, { g: [], b: new Map() }), acc.get(k.id));
      if (k.brand == null) a.g.push(r.perUnit);
      else (a.b.get(k.brand) || (a.b.set(k.brand, []), a.b.get(k.brand))).push(r.perUnit);
    }
    for (const [id, v] of acc) {
      const o = out.get(id) || (out.set(id, { g: new Map(), b: new Map() }), out.get(id));
      if (v.g.length) o.g.set(date, sig(median(v.g)));
      for (const [bk, vals] of v.b) {
        (o.b.get(bk) || (o.b.set(bk, new Map()), o.b.get(bk))).set(date, sig(median(vals)));
      }
    }
  }
  return out;
}

export function encode(weeks, byDate) {
  const pts = [];
  let last;
  for (const w of weeks) {
    const v = byDate.has(w) ? byDate.get(w) : null;
    if (!pts.length && v == null) continue;
    if (v !== last) pts.push([w, v]);
    last = v;
  }
  return pts;
}

export function decode(weeks, pts) {
  const out = new Map();
  let i = 0, cur = null, started = false;
  for (const w of weeks) {
    while (i < pts.length && pts[i][0] <= w) { cur = pts[i++][1]; started = true; }
    if (started && cur != null) out.set(w, cur);
  }
  return out;
}

// Start history at the quarter boundary HISTORY_YEARS earlier so the window shifts quarterly, not weekly.
export function cutoffFor(asOf, years = HISTORY_YEARS) {
  const [y, m] = asOf.split('-').map(Number);
  return `${y - years}-${String(Math.floor((m - 1) / 3) * 3 + 1).padStart(2, '0')}-01`;
}

export function mergeHistory(stored, freshWeeks, fresh, cutoff) {
  const oldWeeks = stored?.weeks || [], freshSet = new Set(freshWeeks);
  const weeks = [...new Set([...oldWeeks, ...freshWeeks])].filter((w) => w >= cutoff).sort();
  const sp = stored?.products || {};
  const one = (oldPts, freshMap) => {
    const m = oldPts ? decode(oldWeeks, oldPts) : new Map();
    for (const w of freshSet) m.delete(w);
    if (freshMap) for (const [w, v] of freshMap) m.set(w, v);
    const pts = encode(weeks, m);
    return pts.some((p) => p[1] != null) ? pts : null;
  };
  const products = {};
  for (const id of [...new Set([...Object.keys(sp), ...fresh.keys()])].sort()) {
    const old = sp[id] || {}, f = fresh.get(id), rec = {};
    const g = one(old.g, f?.g);
    if (g) rec.g = g;
    for (const bk of [...new Set([...Object.keys(old.b || {}), ...(f ? f.b.keys() : [])])].sort()) {
      const pts = one(old.b?.[bk], f?.b.get(bk));
      if (pts) (rec.b ||= {})[bk] = pts;
    }
    if (rec.g || rec.b) products[id] = rec;
  }
  return { weeks, products };
}

export async function readNadacWeeks(path, { fileLines, parseCsvLine, isoDate }) {
  let col = null;
  const byDate = new Map();
  for await (const line of fileLines(path)) {
    if (!col) {
      // Older yearly NADAC CSVs used underscores in column names.
      const head = parseCsvLine(line.replace(/^\uFEFF/, '')).map((s) => s.replace(/_/g, ' ').trim());
      col = Object.fromEntries(['NDC Description', 'NDC', 'NADAC Per Unit', 'Classification for Rate Setting', 'As of Date'].map((n) => [n, head.indexOf(n)]));
      if (Object.values(col).some((i) => i < 0)) throw new Error(`${path}: NADAC columns changed: ${head.join(', ')}`);
      continue;
    }
    const f = parseCsvLine(line), asOf = isoDate(f[col['As of Date']]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) continue;
    (byDate.get(asOf) || (byDate.set(asOf, []), byDate.get(asOf))).push({
      desc: f[col['NDC Description']], ndc: f[col.NDC].padStart(11, '0'),
      perUnit: parseFloat(f[col['NADAC Per Unit']]), cls: f[col['Classification for Rate Setting']],
    });
  }
  return byDate;
}

export function keyOfRow(rx) {
  return (r) => {
    const cui = rx.ndc.get(r.ndc);
    const pr = cui ? rx.productOfCui(cui) : null;
    return pr ? { id: pr.product, brand: r.cls.startsWith('B') ? brandKey(pr, r) : null } : null;
  };
}
