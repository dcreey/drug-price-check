import { parseIndex, shardOf } from './core.mjs';
import { aiLinks } from './share.mjs';
import { nadacWhen, partdWhen, staleNotes, fmtDate } from './dates.mjs';

export const $ = (sel) => document.querySelector(sel);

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

export const opt = (value, text, selected = false) => h('option', { value, selected }, text);
export const ext = (href, text, attrs) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', ...attrs }, text);
export const setUrl = (url) => { if (url !== location.pathname + location.search) history.replaceState(null, '', url); };

export async function getJson(path) {
  const r = await fetch(path, { credentials: 'omit' });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

let catalog = null;
let meta = null;
const shards = new Map();
const plans = new Map();
const histories = new Map();

const cached = (map, key, load, dropOnErr = true) => {
  if (!map.has(key)) map.set(key, load().catch((e) => { if (dropOnErr) { map.delete(key); throw e; } return null; }));
  return map.get(key);
};

export const loadCatalog = () => (catalog ||= getJson('/data/index.json').then(parseIndex));
export const loadMeta = () => (meta ||= getJson('/data/meta.json'));
export async function loadProduct(id, m) {
  const s = shardOf(id, m ? m.shards : 64);
  return (await cached(shards, s, () => getJson(`/data/p/${s}.json`)))[id] || null;
}
export const loadHistory = (slug) => cached(histories, slug, () => getJson(`/data/h/${encodeURIComponent(slug)}.json`), false);
export const loadPlans = (st) => cached(plans, st, () => getJson(`/data/plans/${st}.json`).then((x) => (Array.isArray(x) ? { plans: x, counties: {} } : x)));
export const staleWarnings = (m) => staleNotes(m.sources).map((t) => h('p', { class: 'warn slim' }, t));

export function renderSources(el, m) {
  const s = m.sources;
  const built = fmtDate(m.built);
  const lnk = (href, text) => h('a', { href, rel: 'noopener noreferrer' }, text);
  el.replaceChildren(...[
    'Sources: ', lnk('https://data.medicaid.gov/', 'NADAC'), ` (${nadacWhen(s)})`,
    s.partd ? ['; ', lnk('https://data.cms.gov/provider-summary-by-type-of-service/medicare-part-d-prescribers/quarterly-prescription-drug-plan-formulary-pharmacy-network-and-pricing-information', 'Medicare Part D plan files'), ` (${partdWhen(s)})`] : '',
    '; ', lnk('https://www.nlm.nih.gov/research/umls/rxnorm/', 'RxNorm'), '. ',
    built ? `Data files built ${built}.` : ''].flat());
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const ta = h('textarea', { class: 'sr-only', readonly: true, 'aria-hidden': 'true' });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  ta.remove();
  return ok;
}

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
  const refresh = () => {
    current = build(mine ? mine.checked : false);
    pre.textContent = current.text;
    links.replaceChildren(...aiLinks(current.text, { personal: current.personal }).flatMap((l, i) => [
      i ? ' · ' : '', ext(l.href, l.name, { onclick: l.copyFirst ? () => copy(current.text).then(flash) : null }),
    ]));
  };
  if (mine) mine.addEventListener('change', refresh);
  return { el, refresh };
}
