// Weekly NADAC price-trend summary and sparkline geometry.
// Compares multi-week medians so normal package-code wobble doesn't read as a trend or jump.
export const TREND = { MIN_WEEKS: 8, JUMP: 1.75, JUMP_WITHIN: 52, CHANGE: 0.2, STEADY: 1.2, RECENT: 26, SMOOTH: 12 };
export const SHORTAGE = 'Prices that jump like this sometimes mean a shortage; ask your pharmacist.';

const DAY = 86400000;
const toDay = (iso) => Date.parse(iso + 'T00:00:00Z') / DAY;
const fromDay = (d) => new Date(d * DAY).toISOString().slice(0, 10);
const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (iso) => LONG[+iso.slice(5, 7) - 1];
export const monthYear = (iso) => `${monthName(iso).slice(0, 3)} ${iso.slice(0, 4)}`;

const sorted = (xs) => xs.filter((x) => x != null).sort((a, b) => a - b);
function med(xs) {
  const s = sorted(xs);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function quantile(xs, q) {
  const s = sorted(xs);
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))] : null;
}

export function weekly(pts, asOf) {
  if (!pts?.length || !asOf) return [];
  const end = toDay(asOf), start = toDay(pts[0][0]);
  if (!Number.isFinite(end) || !Number.isFinite(start)) return [];
  const out = [];
  let i = 0, cur = null;
  for (let k = Math.floor((end - start) / 7); k >= 0; k--) {
    const day = end - 7 * k;
    while (i < pts.length && toDay(pts[i][0]) <= day) cur = pts[i++][1];
    out.push({ date: fromDay(day), v: cur });
  }
  return out;
}

function amount(ratio) {
  if (ratio >= 2) return `${ratio >= 10 ? Math.round(ratio) : Math.round(ratio * 10) / 10}×`;
  const pct = Math.abs(ratio - 1) * 100;
  return `${pct < 20 ? Math.round(pct) : Math.round(pct / 5) * 5}%`;
}
const change = (r) => `${r >= 1 ? 'up' : 'down'} ${amount(r)}`;

// Use higher of 26w and 52w prior medians so recovering from a dip isn't flagged as a jump.
function before(vals, t) {
  const a = med(vals.slice(t - TREND.RECENT, t));
  const b = med(vals.slice(Math.max(0, t - 52), t));
  return a && b ? Math.max(a, b) : a || b;
}

function findJump(vals) {
  for (let t = Math.max(TREND.RECENT, vals.length - TREND.JUMP_WITHIN); t < vals.length; t++) {
    const base = before(vals, t);
    if (!base) continue;
    const after = vals.slice(t);
    if (after.every((v) => v != null && v >= TREND.JUMP * base) && (new Set(after).size >= 2 || after.length >= 5)) return t;
  }
  return -1;
}

export function trend(pts, { asOf, brand = false, newSince = null, cutoff = null } = {}) {
  const w = weekly(pts, asOf);
  if (!w.length || w.at(-1).v == null) return null;
  const prefix = brand ? 'Price to pharmacies (brand invoice price, before confidential rebates)' : 'Price to pharmacies';
  const known = w.filter((x) => x.v != null);
  const first = known[0].date;
  const isNew = cutoff ? toDay(first) - toDay(cutoff) > 28 : false;
  const what = brand ? 'drug' : 'generic';
  const firstText = newSince ? `new ${what}, first priced ${monthYear(newSince)}` : `first priced ${monthYear(first)}`;
  const values = w.map((x) => x.v);
  if (known.length < TREND.MIN_WEEKS) return { kind: 'short', text: `${prefix}: ${firstText}; too soon to show a trend.`, values };

  const j = findJump(values);
  if (j >= 0) {
    const since = w[j].date;
    const when = toDay(asOf) - toDay(since) > 300 ? monthYear(since) : monthName(since);
    return { kind: 'jump', text: `${prefix}: up ${amount(med(values.slice(j)) / before(values, j))} since ${when}. ${SHORTAGE}`, values, since };
  }

  const firstIdx = w.indexOf(known[0]);
  const nowV = med(values.slice(-TREND.SMOOTH));
  const startV = med(values.slice(firstIdx, firstIdx + TREND.SMOOTH));
  if (!nowV || !startV) return null;
  const sinceText = isNew ? (newSince ? `since it was first priced as a new ${what} in ${monthYear(newSince)}` : `since ${firstText}`) : `since ${monthYear(first)}`;
  const r = nowV / startV;
  const longSame = Math.abs(r - 1) < TREND.CHANGE;
  const steady = (xs) => quantile(xs, 0.9) / quantile(xs, 0.1) <= TREND.STEADY;
  if (longSame && steady(values) && steady(values.slice(-TREND.RECENT))) return { kind: 'steady', text: `${prefix}: steady ${sinceText}.`, values };
  const long = longSame ? (isNew ? `about the same ${sinceText}` : `about the same as in ${monthYear(first)}`) : `${change(r)} ${sinceText}`;

  let recent = '', fast = false;
  if (values.length >= TREND.RECENT + TREND.SMOOTH) {
    const then = med(values.slice(-TREND.RECENT - TREND.SMOOTH / 2, -TREND.RECENT + TREND.SMOOTH / 2));
    if (steady(values.slice(-TREND.RECENT))) recent = 'steady for 6 months';
    else if (then) {
      const r6 = nowV / then;
      fast = r6 >= TREND.JUMP;
      recent = Math.abs(r6 - 1) >= TREND.CHANGE ? `${change(r6)} in 6 months` : 'up and down in the last 6 months';
    }
  }
  return { kind: longSame ? 'same' : r > 1 ? 'up' : 'down', text: `${prefix}: ${long}${recent ? `, ${recent}` : ''}.${fast ? ` ${SHORTAGE}` : ''}`, values };
}

export function sparkPoints(values, width = 64, height = 18, pad = 1.5) {
  const known = values.map((v, i) => [i, v]).filter(([, v]) => v != null);
  if (known.length < 2) return '';
  const vs = known.map(([, v]) => v);
  const lo = Math.min(...vs), hi = Math.max(...vs), span = hi - lo || 1, n = values.length - 1 || 1;
  return known.map(([i, v]) => `${(pad + (i / n) * (width - 2 * pad)).toFixed(1)},${(hi === lo ? height / 2 : pad + (1 - (v - lo) / span) * (height - 2 * pad)).toFixed(1)}`).join(' ');
}
