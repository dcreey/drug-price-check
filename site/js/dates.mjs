// Price/plan date labels (lab rule 38) and staleness warnings (lab rule 37).
export const NO_DATE = 'Not checked yet';
export const NADAC_DAYS = 14; // weekly survey + merge buffer
export const PARTD_DAYS = 120; // quarterly release lag + merge buffer

const DAY = 86400000;
const isIsoDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && Number.isFinite(Date.parse(`${s}T00:00:00Z`));

export const fmtDate = (iso) => (isIsoDate(iso)
  ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  : '');

export function nadacWhen(sources) {
  const t = fmtDate(sources?.nadac?.asOf);
  return t ? `week of ${t}` : NO_DATE;
}

const ends = (sources) => {
  const [from, to] = String(sources?.partd?.period || '').split(' to ');
  return isIsoDate(from) && isIsoDate(to) ? [from, to] : null;
};

// Q4 Part D files carry the following year's plans.
export function planYear(period) {
  const m = /^(\d{4})-(\d{2})-\d{2}/.exec(period || '');
  return m && isIsoDate(m[0]) ? +m[1] + (m[2] >= '10' ? 1 : 0) : null;
}

export function partdWhen(sources) {
  const p = ends(sources);
  if (!p) return NO_DATE;
  const [from, to] = p.map(fmtDate);
  return `${p[0].slice(0, 4) === p[1].slice(0, 4) ? from.replace(/, \d{4}$/, '') : from} to ${to}`;
}

export const priceWhen = (kind, sources) => (kind === 'medicare' ? partdWhen(sources) : nadacWhen(sources));

export const todayIso = (d = new Date()) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');

export function staleNotes(sources, today = todayIso()) {
  const age = (iso) => (Date.parse(today) - Date.parse(iso)) / DAY;
  const out = [];
  const week = sources?.nadac?.asOf;
  if (!isIsoDate(week)) out.push('We don’t know how old these pharmacy prices are.');
  else if (age(week) > NADAC_DAYS) out.push(`These pharmacy prices are old: they’re from the week of ${fmtDate(week)}, and new ones come out every week. Today’s may differ.`);
  if (!sources?.partd) return out;
  const p = ends(sources);
  if (!p) return [...out, 'We don’t know how old this Medicare plan data is.'];
  const year = planYear(p[0]);
  if (+today.slice(0, 4) > year) out.push(`The Medicare plan data here is for ${year}, which is over. Premiums, drug lists and costs may have changed: check Medicare’s Plan Finder.`);
  else if (age(p[1]) > PARTD_DAYS) out.push(`The Medicare plan data here is old: it covers ${partdWhen(sources)}, and a newer file should be out. Check Medicare’s Plan Finder.`);
  return out;
}
