// Lab rules 37 and 38: every entry shows its date without opening anything, and old data says it's old.
// The real page scripts run here on a small stand-in for the browser, with the committed data files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { nadacWhen, partdWhen, staleNotes, todayIso, NO_DATE } from '../site/js/dates.mjs';
import { searchText, drugText } from '../site/js/share.mjs';

const SITE = new URL('../site', import.meta.url).pathname;
const have = existsSync(`${SITE}/data/meta.json`);
const sources = (asOf, period) => ({ nadac: { asOf }, partd: { period } });
const Q3 = '2026-07-01 to 2026-09-30';

class El {
  constructor(tag) { this.tag = tag; this.kids = []; this.attrs = {}; this.on = {}; this.value = ''; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  setAttribute(k, v) { this.attrs[k] = v; if (k === 'value') this.value = v; }
  addEventListener(k, f) { this.on[k] = f; }
  focus() {}
  set textContent(t) { this.kids = [String(t)]; }
  get textContent() { return this.kids.map((k) => (k instanceof El ? k.textContent : String(k))).join(''); }
  set className(c) { this.attrs.class = c; }
  all(f) { return [...(f(this) ? [this] : []), ...this.kids.flatMap((k) => (k instanceof El ? k.all(f) : []))]; }
  /** What a person sees without opening anything: a closed <details> shows only its summary. */
  get seen() {
    if (this.hidden) return '';
    const kids = this.tag === 'details' && this.attrs.open == null ? this.kids.filter((k) => k.tag === 'summary') : this.kids;
    return kids.map((k) => (k instanceof El ? k.seen : String(k))).join(' ');
  }
}
const cls = (c) => (e) => (e.attrs.class || '').split(' ').includes(c);
const tag = (t) => (e) => e.tag === t;

/** Run one page's script at an address. The meta object is shared by all pages (ui.mjs keeps it), so tests can change it. */
const meta = have ? JSON.parse(readFileSync(`${SITE}/data/meta.json`, 'utf8')) : null;
let runs = 0;
async function open(page, script, search, ids) {
  const root = new El('body');
  for (const id of ids) { const e = new El('div'); e.setAttribute('id', id); root.append(e); }
  Object.assign(globalThis, {
    Node: El,
    window: new El('window'),
    location: { search, pathname: page, hash: '', href: `https://drug-prices.usefulailab.org${page}${search}` },
    history: { replaceState() {} },
    document: { createElement: (t) => new El(t), createElementNS: (_, t) => new El(t), querySelector: (s) => root.all((e) => e.attrs.id === s.slice(1))[0] || null },
    fetch: async (p) => ({ ok: existsSync(SITE + p), json: async () => (p === '/data/meta.json' ? meta : JSON.parse(readFileSync(SITE + p, 'utf8'))) }),
  });
  await import(`../site/js/${script}?run=${++runs}`);
  return { root, $: (id) => document.querySelector(`#${id}`) };
}
async function until(f) {
  for (let i = 0; i < 400; i++) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('the page never showed it');
}
const search = async (q) => {
  const p = await open('/', 'app.mjs', `?q=${encodeURIComponent(q)}`, ['q', 'search-status', 'stale', 'results', 'ai-search', 'sources']);
  await until(() => p.$('results').kids.length);
  return p;
};
const drug = async (query) => {
  const p = await open('/drug/', 'drug.mjs', query, ['drug-name', 'drug-sub', 'drug', 'back']);
  await until(() => p.root.all(cls('headline')).length);
  return p;
};
const index = have ? JSON.parse(readFileSync(`${SITE}/data/index.json`, 'utf8')) : null;
const rowWith = (kind) => index.products.find((r) => (kind === 'generic' ? r[5] & 1 : kind === 'brand' ? (r[5] & 3) === 2 : (r[5] & 7) === 4) && r[9] != null && r[8] === 'EA');

test('every entry shows its date', { skip: !have }, async () => {
  const check = async (week, period) => {
    // Search results and their copied text: a generic, a brand-only and a Medicare-only drug.
    for (const kind of ['generic', 'brand', 'medicare']) {
      const r = rowWith(kind);
      const s = await search(r[1]);
      const rows = s.$('results').kids;
      for (const li of rows) assert.ok(li.seen.includes(week) || li.seen.includes(period), `no date on: ${li.seen}`);
      const mine = rows.find((li) => li.all(tag('a'))[0].attrs.href.includes(index.groups[r[6]][0]));
      assert.ok(mine.seen.includes(kind === 'medicare' ? period : week), mine.seen);
      const copied = s.root.all(cls('ai-text'))[0].textContent.split('\n').filter((l) => l.startsWith('| ')).slice(2);
      assert.equal(copied.length, rows.length);
      for (const l of copied) assert.ok(l.endsWith(`| ${week} |`) || l.endsWith(`| ${period} |`) || l.includes('looked in'), l);

      // The drug's own page: the main price and every line under it, and the copied table.
      const d = await drug(`?drug=${index.groups[r[6]][0]}&strength=${r[0]}`);
      const main = d.root.all(cls('headline'))[0].seen;
      assert.ok(main.includes(kind === 'medicare' ? period : week), main);
      for (const li of d.root.all(cls('lines')).flatMap((u) => u.kids)) assert.ok(li.seen.includes(/Medicare/.test(li.seen) ? period : week), li.seen);
      const table = d.root.all(cls('ai-text'))[0].textContent.split('\n').filter((l) => l.startsWith('| ')).slice(2);
      assert.ok(table.length);
      for (const l of table) assert.ok(l.endsWith(`| ${/Medicare plans pay/.test(l) ? period : week} |`), l);
    }

    // A person's plan on a drug's page, and in the text they copy.
    const plan = JSON.parse(readFileSync(`${SITE}/data/plans/OH.json`, 'utf8')).plans[0];
    const m = await drug(`?drug=atorvastatin-oral-tablet&strength=617310&state=OH&plan=${plan.id}`);
    await until(() => m.$('plan-result').kids.length);
    assert.ok(m.root.all(cls('medicare'))[0].seen.includes(period));
    const box = m.$('ai-mine');
    box.checked = true;
    box.on.change();
    assert.ok(m.root.all(cls('ai-text'))[0].textContent.split('\n').some((l) => l.includes('My Medicare plan') && l.includes(period)));

    // The ranked plans: one date for all of them, above the list.
    const p = await open('/plans/', 'plans.mjs', '?state=OH&county=36000', ['plans']);
    const q = await until(() => p.$('add'));
    await until(() => p.$('county').kids.length > 1);
    q.value = 'atorvastatin 20';
    q.on.input();
    await p.root.all(cls('pick'))[0].on.click();
    const list = await until(() => p.root.all(cls('ranked'))[0]);
    assert.ok(list.kids.length > 1);
    const ranked = p.$('ranked');
    const above = ranked.kids.slice(0, ranked.kids.indexOf(list)).map((k) => k.seen).join(' ');
    assert.ok(above.includes(period) && above.includes(week), above);
  };
  const s = meta.sources;
  await check(nadacWhen(s), partdWhen(s));

  // With no date, every one of them says so, and nothing fills the gap.
  const real = [s.nadac.asOf, s.partd.period];
  s.nadac.asOf = null;
  s.partd.period = null;
  try { await check(NO_DATE, NO_DATE); } finally { [s.nadac.asOf, s.partd.period] = real; }
  const row = { drug: 'X', name: 'X', strength: '1 mg', price: '$1', amount: '$1', basis: 'b', how: 'h', source: 's' };
  assert.match(searchText({ query: 'x', url: 'u', results: [row], total: 1 }), /\| Not checked yet \|/);
  assert.match(drugText({ name: 'X', strength: '1', supply: 's', url: 'u', prices: [row], caveats: [] }), /\| Not checked yet \|/);
});

test('dates in plain words', () => {
  assert.equal(nadacWhen(sources('2026-12-23')), 'week of Dec 23, 2026');
  assert.equal(partdWhen(sources(null, Q3)), 'Jul 1 to Sep 30, 2026');
  for (const bad of [null, '', 'soon', '2026-07-01']) assert.equal(partdWhen(sources(null, bad)), NO_DATE);
  assert.equal(nadacWhen(sources('Dec 23')), NO_DATE);
  assert.equal(todayIso(new Date(2026, 0, 5)), '2026-01-05');
});

test('data older than its refresh schedule gets a warning', () => {
  const at = (today, asOf, period) => staleNotes(sources(asOf, period), today).join(' ');
  // Weekly prices: fine for 14 days, then a warning.
  assert.equal(at('2026-12-30', '2026-12-23', Q3), '');
  assert.equal(at('2026-12-31', '2026-12-17', Q3), '');
  assert.match(at('2026-12-31', '2026-12-16', Q3), /pharmacy prices are old.*week of Dec 16, 2026/);
  // Medicare's quarterly file: fine until the next one is overdue (120 days after its period ends).
  const Q1 = '2026-01-01 to 2026-03-31';
  assert.equal(at('2026-07-29', '2026-07-29', Q1), '');
  assert.match(at('2026-07-30', '2026-07-29', Q1), /plan data here is old: it covers Jan 1 to Mar 31, 2026/);
  // Last year's plans, from January 1. The October to December file carries the next year's plans.
  assert.match(at('2027-01-01', '2026-12-30', Q3), /is for 2026, which is over/);
  assert.equal(at('2027-01-25', '2027-01-20', '2026-10-01 to 2026-12-31'), '');
  // Unknown dates say so.
  assert.match(at('2026-12-30', null, null), /don’t know how old these pharmacy prices.*don’t know how old this Medicare/);
  assert.deepEqual(staleNotes({ nadac: { asOf: '2026-12-23' } }, '2026-12-30'), []);
});

test('the warning shows on every page and in the copied text', { skip: !have }, async () => {
  const s = meta.sources;
  const real = s.nadac.asOf;
  s.nadac.asOf = '2025-01-01';
  try {
    const p = await search('atorvastatin');
    assert.match(p.$('stale').seen, /prices are old/);
    assert.match(p.root.all(cls('ai-text'))[0].textContent, /prices are old/);
    const d = await drug('?drug=atorvastatin-oral-tablet');
    assert.match(d.$('drug').seen, /prices are old/);
    assert.match(d.root.all(cls('ai-text'))[0].textContent, /prices are old/);
    const l = await open('/plans/', 'plans.mjs', '', ['plans']);
    await until(() => l.$('add'));
    assert.match(l.$('plans').seen, /prices are old/);
  } finally { s.nadac.asOf = real; }
});

test('invalid calendar dates read as unknown, and /plans/ never prints null when period is missing', { skip: !have }, async () => {
  assert.equal(nadacWhen(sources('2026-99-99')), NO_DATE);
  assert.equal(partdWhen(sources(null, '2026-13-01 to 2026-12-31')), NO_DATE);
  const s = meta.sources;
  const real = s.partd.period;
  s.partd.period = null;
  try {
    const p = await open('/plans/', 'plans.mjs', '', ['plans']);
    const how = await until(() => p.$('how'));
    assert.ok(!/\bnull\b/.test(how.textContent), how.textContent);
    assert.ok(how.textContent.includes(NO_DATE), how.textContent);
  } finally { s.partd.period = real; }
});
