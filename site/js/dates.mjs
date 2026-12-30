// The date every price and plan shows (lab rule 38), and the warning once the data is older than its refresh
// schedule (lab rule 37). Pure functions, shared by the pages and the tests. Dates come from /data/meta.json:
// sources.nadac.asOf (the NADAC week) and sources.partd.period (the months Medicare's plan file covers).

export const NO_DATE = 'Not checked yet';
// NADAC posts weekly and a person merges the update within 10 days, so 14 days means a week was missed.
export const NADAC_DAYS = 14;
// Medicare's next quarterly file comes 3 to 4 months after the last one's period ends (2027-01-20 follows
// 2026-09-30), plus the days to merge it.
export const PARTD_DAYS = 120;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86400000;

export function fmtDate(iso) {
  if (!ISO.test(iso || '')) return '';
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** "week of Dec 23, 2026", for a price from NADAC. */
export function nadacWhen(sources) {
  const t = fmtDate(sources?.nadac?.asOf);
  return t ? `week of ${t}` : NO_DATE;
}

const ends = (sources) => {
  const [from, to] = String(sources?.partd?.period || '').split(' to ');
  return ISO.test(from) && ISO.test(to || '') ? [from, to] : null;
};

/** "Jul 1 to Sep 30, 2026", for anything from Medicare's plan files. */
export function partdWhen(sources) {
  const p = ends(sources);
  if (!p) return NO_DATE;
  const [from, to] = p.map(fmtDate);
  return `${p[0].slice(0, 4) === p[1].slice(0, 4) ? from.replace(/, \d{4}$/, '') : from} to ${to}`;
}

/** The date of one price, by what it's from: 'medicare' is the plan files, every other kind is NADAC. */
export const priceWhen = (kind, sources) => (kind === 'medicare' ? partdWhen(sources) : nadacWhen(sources));

/** Today where the person is, as "2026-12-30". */
export function todayIso(d = new Date()) {
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

/** Plain warnings for data older than its refresh schedule; none while it's current. */
export function staleNotes(sources, today = todayIso()) {
  const age = (iso) => (Date.parse(today) - Date.parse(iso)) / DAY;
  const out = [];
  const week = sources?.nadac?.asOf;
  if (!ISO.test(week || '')) out.push('We don’t know how old these pharmacy prices are.');
  else if (age(week) > NADAC_DAYS) out.push(`These pharmacy prices are old: they’re from the week of ${fmtDate(week)}, and new ones come out every week. Today’s may differ.`);
  if (!sources?.partd) return out;
  const p = ends(sources);
  if (!p) return [...out, 'We don’t know how old this Medicare plan data is.'];
  // The October to December file already carries the next year's plans (RESEARCH.md, "Timing").
  const year = +p[0].slice(0, 4) + (p[0].slice(5, 7) >= '10' ? 1 : 0);
  if (+today.slice(0, 4) > year) out.push(`The Medicare plan data here is for ${year}, which is over. Premiums, drug lists and costs may have changed: check Medicare’s Plan Finder.`);
  else if (age(p[1]) > PARTD_DAYS) out.push(`The Medicare plan data here is old: it covers ${partdWhen(sources)}, and a newer file should be out. Check Medicare’s Plan Finder.`);
  return out;
}
