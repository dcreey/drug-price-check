// NADAC price history: one price per product per week, aggregated the way the site aggregates the current week
// (the median NADAC per unit across a product's generic package codes; brand rows separately), and stored as
// change points, [[date, price], ...], where each point holds until the next. Brand rows are kept per brand
// (RxNorm brand product, else the NADAC description), as the site keeps them. A price of null means NADAC had no
// row for the product that week. Pure functions, shared by pipeline/build.mjs, pipeline/history.mjs and the tests.
import { percentile } from '../../site/js/core.mjs';

export const HISTORY_YEARS = 3;

/** A price rounded to 4 significant figures: small enough to store, and below anything the page shows. */
export function sig(v) {
  if (v == null || !Number.isFinite(v)) return null;
  return +v.toPrecision(4);
}

export function median(values) {
  const s = values.slice().sort((a, b) => a - b);
  return percentile(s, 0.5);
}

/**
 * Weekly medians per product. rowsByWeek: Map(asOf date -> rows); keyOf(row) -> { id, brand: null | brand key }
 * or null (rows that can't be matched to a product). Returns
 * Map(id -> { g: Map(date -> price), b: Map(brand key -> Map(date -> price)) }).
 */
export function weeklyMedians(rowsByWeek, keyOf) {
  const out = new Map();
  for (const [date, rows] of rowsByWeek) {
    const acc = new Map(); // id -> { g: [], b: Map(brand -> []) }
    for (const r of rows) {
      const k = keyOf(r);
      if (!k || !(r.perUnit > 0)) continue;
      if (!acc.has(k.id)) acc.set(k.id, { g: [], b: new Map() });
      const a = acc.get(k.id);
      if (k.brand == null) a.g.push(r.perUnit);
      else {
        if (!a.b.has(k.brand)) a.b.set(k.brand, []);
        a.b.get(k.brand).push(r.perUnit);
      }
    }
    for (const [id, v] of acc) {
      if (!out.has(id)) out.set(id, { g: new Map(), b: new Map() });
      const o = out.get(id);
      if (v.g.length) o.g.set(date, sig(median(v.g)));
      for (const [bk, vals] of v.b) {
        if (!o.b.has(bk)) o.b.set(bk, new Map());
        o.b.get(bk).set(date, sig(median(vals)));
      }
    }
  }
  return out;
}

/** Map(date -> price) over the sorted week list -> change points. Weeks before the first price are left out. */
export function encode(weeks, byDate) {
  const pts = [];
  let last;
  for (const w of weeks) {
    const v = byDate.has(w) ? byDate.get(w) : null;
    if (!pts.length && v == null) continue;
    if (v !== last) pts.push([w, v]);
    last = v;
  }
  // A trailing null run is the product leaving NADAC; keep it so the series ends there.
  return pts;
}

/** Change points -> Map(date -> price) over the given weeks (null where NADAC had none). */
export function decode(weeks, pts) {
  const out = new Map();
  let i = 0;
  let cur = null;
  let started = false;
  for (const w of weeks) {
    while (i < pts.length && pts[i][0] <= w) { cur = pts[i][1]; started = true; i++; }
    if (started && cur != null) out.set(w, cur);
  }
  return out;
}

/** The first day of the quarter HISTORY_YEARS before asOf: history starts there (it moves 4 times a year, not weekly). */
export function cutoffFor(asOf, years = HISTORY_YEARS) {
  const [y, m] = asOf.split('-').map(Number);
  const q = Math.floor((m - 1) / 3) * 3 + 1;
  return `${y - years}-${String(q).padStart(2, '0')}-01`;
}

/**
 * Merge stored history ({ weeks, products: { id: { g?: pts, b?: { brand key: pts } } } }) with freshly read
 * weeks (their dates plus weeklyMedians output). Fresh weeks replace stored ones; weeks before the cutoff go.
 */
export function mergeHistory(stored, freshWeeks, fresh, cutoff) {
  const oldWeeks = (stored && stored.weeks) || [];
  const freshSet = new Set(freshWeeks);
  const weeks = [...new Set([...oldWeeks, ...freshWeeks])].filter((w) => w >= cutoff).sort();
  const sp = (stored && stored.products) || {};
  const one = (oldPts, freshMap) => {
    const m = oldPts ? decode(oldWeeks, oldPts) : new Map();
    for (const w of freshSet) m.delete(w);
    if (freshMap) for (const [w, v] of freshMap) m.set(w, v);
    const pts = encode(weeks, m);
    return pts.some((p) => p[1] != null) ? pts : null;
  };
  const products = {};
  for (const id of [...new Set([...Object.keys(sp), ...fresh.keys()])].sort()) {
    const old = sp[id] || {};
    const f = fresh.get(id);
    const rec = {};
    const g = one(old.g, f && f.g);
    if (g) rec.g = g;
    const bks = [...new Set([...Object.keys(old.b || {}), ...(f ? f.b.keys() : [])])].sort();
    for (const bk of bks) {
      const pts = one(old.b && old.b[bk], f && f.b.get(bk));
      if (pts) (rec.b ||= {})[bk] = pts;
    }
    if (rec.g || rec.b) products[id] = rec;
  }
  return { weeks, products };
}

/**
 * Every week of one yearly NADAC file, as Map(asOf date -> rows { ndc, desc, perUnit, cls }). Older files write
 * column names with underscores ("NADAC_Per_Unit"); both spellings are accepted, and a changed layout is an error.
 */
export async function readNadacWeeks(path, { fileLines, parseCsvLine, isoDate }) {
  let col = null;
  const byDate = new Map();
  for await (const line of fileLines(path)) {
    if (!col) {
      const head = parseCsvLine(line.replace(/^\uFEFF/, '')).map((s) => s.replace(/_/g, ' ').trim());
      col = Object.fromEntries(['NDC Description', 'NDC', 'NADAC Per Unit', 'Classification for Rate Setting', 'As of Date'].map((n) => [n, head.indexOf(n)]));
      if (Object.values(col).some((i) => i < 0)) throw new Error(`${path}: NADAC columns changed: ${head.join(', ')}`);
      continue;
    }
    const f = parseCsvLine(line);
    const asOf = isoDate(f[col['As of Date']]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) continue;
    if (!byDate.has(asOf)) byDate.set(asOf, []);
    byDate.get(asOf).push({ desc: f[col['NDC Description']], ndc: f[col.NDC].padStart(11, '0'), perUnit: parseFloat(f[col['NADAC Per Unit']]), cls: f[col['Classification for Rate Setting']] });
  }
  return byDate;
}

/** How a NADAC row joins the site's products (as pipeline/build.mjs does): RxNorm product, generic or brand row. */
export function keyOfRow(rx) {
  return (r) => {
    const cui = rx.ndc.get(r.ndc);
    const pr = cui ? rx.productOfCui(cui) : null;
    if (!pr) return null;
    return { id: pr.product, brand: r.cls.startsWith('B') ? brandKey(pr, r) : null };
  };
}

/** The key build.mjs groups a product's brand rows by: the RxNorm brand product, else the NADAC description. */
export function brandKey(pr, r) {
  return pr && pr.brandCui ? pr.brandCui : 'desc:' + r.desc;
}
