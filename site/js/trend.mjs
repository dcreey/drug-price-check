// The price-trend line on a drug's page, from NADAC history (one price per week, stored as change points
// [[date, price], ...] by pipeline/lib/history.mjs). Pure functions, shared by the page and the tests.
//
// The weekly price is a median across package codes, which wobbles 10–25% from month to month as codes come and
// go, so the rules compare medians over several weeks, never two single weeks:
//   too short   under MIN_WEEKS weeks of prices: say when it was first priced, no trend
//   jump        the price rose in the last year to JUMP times or more what it was before (the higher of the
//               medians of the 26 and the 52 weeks before the rise, so a return from a dip isn't a jump), and has
//               stayed there since (2 price updates or 5 weeks): "up 3× since March", plus the note that jumps
//               like this sometimes mean a shortage (never that there is one)
//   otherwise   the long run (now vs the first 12 weeks): "down 40% since Oct 2023", "about the same as in Oct
//               2023" (within ±CHANGE); then the last 6 months: "steady for 6 months" (the middle 80% of weekly
//               prices within STEADY of each other), else "down 12% in 6 months" / "up 20% in 6 months" (±CHANGE
//               vs 6 months ago, with the shortage note from JUMP times up), else "up and down in the last 6 months".
// "Now" is the median of the last 12 weeks (3 monthly survey updates) for the long run, and of the weeks since the rise for a jump.
export const TREND = { MIN_WEEKS: 8, JUMP: 1.75, JUMP_WITHIN: 52, CHANGE: 0.2, STEADY: 1.2, RECENT: 26, SMOOTH: 12 };

export const SHORTAGE = 'Prices that jump like this sometimes mean a shortage; ask your pharmacist.';
const DAY = 86400000;
const toDay = (iso) => Date.parse(iso + 'T00:00:00Z') / DAY;
const fromDay = (d) => new Date(d * DAY).toISOString().slice(0, 10);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthYear = (iso) => `${MONTHS[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
const monthName = (iso) => LONG[+iso.slice(5, 7) - 1];

function med(xs) {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function quantile(xs, q) {
  const s = xs.filter((x) => x != null).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))] : null;
}

/**
 * Change points -> one value per week, from the first point to asOf (inclusive), stepping 7 days back from asOf
 * so the last week is asOf itself. Weeks where NADAC had no price are null.
 */
export function weekly(pts, asOf) {
  if (!pts || !pts.length) return [];
  const end = toDay(asOf);
  const start = toDay(pts[0][0]);
  const n = Math.floor((end - start) / 7);
  const out = [];
  let i = 0;
  let cur = null;
  for (let k = n; k >= 0; k--) {
    const day = end - 7 * k;
    while (i < pts.length && toDay(pts[i][0]) <= day) { cur = pts[i][1]; i++; }
    out.push({ date: fromDay(day), v: cur });
  }
  return out;
}

/** "40%" or "3×" (from 2× up), for a ratio now/then. */
function amount(ratio) {
  if (ratio >= 2) return `${ratio >= 10 ? Math.round(ratio) : Math.round(ratio * 10) / 10}×`;
  const pct = Math.abs(ratio - 1) * 100;
  return `${pct < 20 ? Math.round(pct) : Math.round(pct / 5) * 5}%`;
}
const change = (ratio) => (ratio >= 1 ? `up ${amount(ratio)}` : `down ${amount(ratio)}`);

/** The price before week t: the higher of the medians of the 26 and the 52 weeks before it. */
function before(vals, t) {
  const a = med(vals.slice(t - TREND.RECENT, t));
  const b = med(vals.slice(Math.max(0, t - 52), t));
  return a && b ? Math.max(a, b) : a || b;
}

/** Where a jump in the last JUMP_WITHIN weeks starts (index into the weekly values), or -1. */
function findJump(w) {
  const vals = w.map((x) => x.v);
  const n = vals.length;
  for (let t = Math.max(TREND.RECENT, n - TREND.JUMP_WITHIN); t < n; t++) {
    const base = before(vals, t);
    if (!base) continue;
    const after = vals.slice(t);
    if (after.some((v) => v == null || v < TREND.JUMP * base)) continue;
    const updates = new Set(after).size;
    if (updates >= 2 || after.length >= 5) return t;
  }
  return -1;
}

/**
 * The trend for one product: { kind, text, values } or null when there's nothing to say (no history, or NADAC
 * no longer prices it). opts: { asOf, brand, newSince (date of a First Time NADAC Rate for a new drug or new
 * generic), cutoff (first week the history could have) }.
 */
export function trend(pts, { asOf, brand = false, newSince = null, cutoff = null } = {}) {
  const w = weekly(pts, asOf);
  if (!w.length || w[w.length - 1].v == null) return null;
  const prefix = brand ? 'Price to pharmacies (brand invoice price, before confidential rebates)' : 'Price to pharmacies';
  const known = w.filter((x) => x.v != null);
  const first = known[0].date;
  const isNew = cutoff ? toDay(first) - toDay(cutoff) > 28 : false;
  const what = brand ? 'drug' : 'generic';
  const firstText = newSince ? `new ${what}, first priced ${monthYear(newSince)}` : `first priced ${monthYear(first)}`;
  const values = w.map((x) => x.v);
  if (known.length < TREND.MIN_WEEKS) {
    return { kind: 'short', text: `${prefix}: ${firstText}; too soon to show a trend.`, values };
  }

  const j = findJump(w);
  if (j >= 0) {
    const base = before(values, j);
    const now = med(values.slice(j));
    const since = w[j].date;
    const when = toDay(asOf) - toDay(since) > 300 ? monthYear(since) : monthName(since);
    return { kind: 'jump', text: `${prefix}: up ${amount(now / base)} since ${when}. ${SHORTAGE}`, values, since };
  }

  const nowV = med(values.slice(-TREND.SMOOTH));
  const startV = med(values.slice(0, TREND.SMOOTH));
  const sinceText = isNew ? (newSince ? `since it was first priced as a new ${what} in ${monthYear(newSince)}` : `since ${firstText}`) : `since ${monthYear(first)}`;
  const r = nowV / startV;
  const longSame = Math.abs(r - 1) < TREND.CHANGE;
  const steady = (xs) => quantile(xs, 0.9) / quantile(xs, 0.1) <= TREND.STEADY;
  if (longSame && steady(values) && steady(values.slice(-TREND.RECENT))) return { kind: 'steady', text: `${prefix}: steady ${sinceText}.`, values };
  const long = longSame ? (isNew ? `about the same ${sinceText}` : `about the same as in ${monthYear(first)}`) : `${change(r)} ${sinceText}`;

  let recent = '';
  let fast = false;
  if (values.length >= TREND.RECENT + TREND.SMOOTH) {
    const last = values.slice(-TREND.RECENT);
    const then = med(values.slice(-TREND.RECENT - TREND.SMOOTH / 2, -TREND.RECENT + TREND.SMOOTH / 2));
    const r6 = nowV / then;
    fast = r6 >= TREND.JUMP;
    if (steady(last)) recent = 'steady for 6 months';
    else if (Math.abs(r6 - 1) >= TREND.CHANGE) recent = `${change(r6)} in 6 months`;
    else recent = 'up and down in the last 6 months';
  }
  const kind = longSame ? 'same' : r > 1 ? 'up' : 'down';
  return { kind, text: `${prefix}: ${long}${recent ? `, ${recent}` : ''}.${fast ? ` ${SHORTAGE}` : ''}`, values };
}

/** Polyline points for a sparkline of width × height (weeks with no price are skipped). */
export function sparkPoints(values, width = 64, height = 18, pad = 1.5) {
  const known = values.map((v, i) => [i, v]).filter(([, v]) => v != null);
  if (known.length < 2) return '';
  const vs = known.map(([, v]) => v);
  const lo = Math.min(...vs);
  const hi = Math.max(...vs);
  const span = hi - lo || 1;
  const n = values.length - 1 || 1;
  return known.map(([i, v]) => {
    const x = pad + (i / n) * (width - 2 * pad);
    const y = hi === lo ? height / 2 : pad + (1 - (v - lo) / span) * (height - 2 * pad);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
}
