// Page helpers shared by the search page (app.mjs) and the drug page (drug.mjs). Everything is loaded from this
// site's own /data folder; nothing is sent anywhere.
import { parseIndex, shardOf } from './core.mjs';
import { aiLinks } from './share.mjs';
import { nadacWhen, partdWhen, staleNotes, fmtDate } from './dates.mjs';

export const $ = (sel) => document.querySelector(sel);

/** Build an element: h('p', { class: 'x' }, 'text', child). Text is always set as text, never parsed as HTML. */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

export async function getJson(path) {
  const r = await fetch(path, { credentials: 'omit' });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

let catalog = null;
let meta = null;
const shards = new Map();
const plans = new Map();
export const loadCatalog = () => (catalog ||= getJson('/data/index.json').then(parseIndex));
export const loadMeta = () => (meta ||= getJson('/data/meta.json'));
export async function loadProduct(id, m) {
  const s = shardOf(id, m ? m.shards : 64);
  if (!shards.has(s)) shards.set(s, getJson(`/data/p/${s}.json`));
  const shard = await shards.get(s);
  return shard[id] || null;
}
const histories = new Map();
/** A drug's NADAC price history (/data/h/<slug>.json), or null if it has none. */
export function loadHistory(slug) {
  if (!histories.has(slug)) histories.set(slug, getJson(`/data/h/${encodeURIComponent(slug)}.json`).catch(() => null));
  return histories.get(slug);
}
/** A state's Medicare plans: { plans: [...], counties: { code: name } }. */
export function loadPlans(st) {
  if (!plans.has(st)) plans.set(st, getJson(`/data/plans/${st}.json`).then((x) => (Array.isArray(x) ? { plans: x, counties: {} } : x)));
  return plans.get(st);
}

/** The warnings for data older than its refresh schedule, as paragraphs (none while it's current). */
export const staleWarnings = (m) => staleNotes(m.sources).map((t) => h('p', { class: 'warn slim' }, t));

export function renderSources(el, m) {
  const s = m.sources;
  el.replaceChildren(...[
    'Sources: ', h('a', { href: 'https://data.medicaid.gov/', rel: 'noopener noreferrer' }, 'NADAC'), ` (${nadacWhen(s)})`,
    s.partd ? ['; ', h('a', { href: 'https://data.cms.gov/provider-summary-by-type-of-service/medicare-part-d-prescribers/quarterly-prescription-drug-plan-formulary-pharmacy-network-and-pricing-information', rel: 'noopener noreferrer' }, 'Medicare Part D plan files'), ` (${partdWhen(s)})`] : '',
    '; ', h('a', { href: 'https://www.nlm.nih.gov/research/umls/rxnorm/', rel: 'noopener noreferrer' }, 'RxNorm'), '. ',
    `Data files built ${fmtDate(m.built)}.`].flat());
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { class: 'sr-only', readonly: true, 'aria-hidden': 'true' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

/**
 * The "Copy for AI" row. build(includeMine) returns { text, personal } for the current view; mineLabel, if given,
 * adds an "Include my numbers" box (off by default). Call refresh() whenever the view changes.
 */
export function aiRow({ build, mineLabel = null }) {
  const status = h('span', { class: 'ai-status', role: 'status', 'aria-live': 'polite' });
  const pre = h('pre', { class: 'ai-text' });
  const mine = mineLabel ? h('input', { type: 'checkbox', id: 'ai-mine' }) : null;
  let current = { text: '', personal: false };
  const flash = (ok) => {
    status.textContent = ok ? 'Copied' : 'Couldn’t copy: select the text under “See what’s copied”';
    clearTimeout(flash.t);
    flash.t = setTimeout(() => { status.textContent = ''; }, 2000);
  };
  const button = h('button', { type: 'button', class: 'ai-copy', onclick: async () => flash(await copy(current.text)) }, 'Copy for AI');
  const links = h('span', { class: 'ai-links' });
  const el = h('div', { class: 'ai' },
    h('div', { class: 'ai-bar' }, button, h('span', { class: 'ai-ask' }, 'Ask ', links), h('span', { class: 'ai-note' }, 'Opens the AI’s own site, where its terms apply.'), status),
    h('details', { class: 'ai-more' },
      h('summary', {}, 'See what’s copied'),
      mine ? h('p', { class: 'small' }, h('label', { class: 'inline', for: 'ai-mine' }, mine, ` ${mineLabel}`)) : null,
      h('p', { class: 'small' }, 'This site sends nothing anywhere: you copy the text, or an Ask link opens the AI with it.'),
      pre));
  function refresh() {
    current = build(mine ? mine.checked : false);
    pre.textContent = current.text;
    const list = aiLinks(current.text, { personal: current.personal });
    links.replaceChildren(...list.flatMap((l, i) => [i ? ' · ' : '', h('a', {
      href: l.href, target: '_blank', rel: 'noopener noreferrer',
      onclick: l.copyFirst ? () => { copy(current.text).then(flash); } : null,
    }, l.name)]));
  }
  if (mine) mine.addEventListener('change', refresh);
  return { el, refresh };
}
