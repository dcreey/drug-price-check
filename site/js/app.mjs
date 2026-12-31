// Search page (/): loads static JSON from /data and keeps ?q=... in sync with the address bar.
import { searchDrugs, fillEstimate, money, drugQuery } from './core.mjs';
import { $, h, setUrl, loadCatalog, loadMeta, staleWarnings, renderSources, aiRow } from './ui.mjs';
import { searchText } from './share.mjs';
import { nadacWhen, partdWhen, priceWhen, staleNotes } from './dates.mjs';

const state = { catalog: null, meta: null, found: [], query: '', ai: null };

async function init() {
  const q = $('#q');
  try {
    [state.catalog, state.meta] = await Promise.all([loadCatalog(), loadMeta()]);
  } catch {
    $('#search-status').textContent = 'Could not load the drug list. Reload the page to try again.';
    return;
  }
  // Redirect v1 links (/#/drug/<RxNorm id>) to the drug page at that strength.
  const old = /^#\/drug\/(.+)$/.exec(location.hash);
  if (old) {
    let id = '';
    try { id = decodeURIComponent(old[1]); } catch {}
    const p = state.catalog.byId.get(id);
    if (p) { location.replace('/drug/' + drugQuery({ drug: state.catalog.groups[p.g].slug, strength: p.id })); return; }
  }
  state.ai = aiRow({ build: () => ({ text: aiSearchText(), personal: false }) });
  $('#ai-search').replaceChildren(state.ai.el);
  renderSources($('#sources'), state.meta);
  $('#stale').replaceChildren(...staleWarnings(state.meta));
  q.addEventListener('input', () => {
    setUrl(q.value.trim() ? '?q=' + encodeURIComponent(q.value).replace(/%20/g, '+') : location.pathname);
    render(q.value);
  });
  const fromUrl = () => { q.value = new URLSearchParams(location.search).get('q') || ''; render(q.value); };
  window.addEventListener('popstate', fromUrl);
  window.addEventListener('pageshow', (e) => { if (e.persisted) fromUrl(); });
  fromUrl();
}

function priceText(p) {
  const e = fillEstimate(p), s = state.meta.sources;
  if (!e) return { line: 'No public price', basis: '', when: `looked in NADAC (${nadacWhen(s)}) and Medicare’s files (${partdWhen(s)})` };
  const when = priceWhen(e.kind, s);
  if (e.amount != null) return { line: `${money(e.amount)} for ${e.qty} ${e.units}`, basis: e.label, amount: money(e.amount), when };
  const per = `${money(e.perUnit, true)} per ${e.unit}`;
  return { line: per, basis: `${e.label}; enter your amount on the drug page`, amount: per, when };
}

function render(query) {
  state.query = query;
  const ul = $('#results'), status = $('#search-status');
  ul.replaceChildren();
  $('#ai-search').hidden = true;
  if (!query.trim()) {
    status.textContent = `${state.catalog.groups.length.toLocaleString()} drugs. Pharmacy prices: ${nadacWhen(state.meta.sources)}.`;
    state.found = [];
    return;
  }
  state.found = searchDrugs(state.catalog, query, 40);
  const n = state.found.length;
  status.textContent = n ? (n === 1 ? '1 drug' : `${n === 40 ? 'First 40' : n} drugs`) : 'No match. Try the generic name, or fewer words.';
  for (const { group, product: p } of state.found) {
    const badges = [];
    if (p.flags & 1) badges.push(h('span', { class: 'badge ok' }, 'generic price'));
    else if (p.flags & 2) badges.push(h('span', { class: 'badge' }, 'brand price'));
    else if (p.flags & 4) badges.push(h('span', { class: 'badge muted' }, 'Medicare price only'));
    if (p.flags & 8) badges.push(h('span', { class: 'badge muted' }, 'over the counter'));
    const price = priceText(p), others = group.products.length - 1;
    ul.append(h('li', {}, h('a', { href: '/drug/' + drugQuery({ drug: group.slug, strength: p.id }) },
      h('span', { class: 'r-top' }, h('span', { class: 'r-name' }, group.name), h('span', { class: 'r-price' }, price.line)),
      h('span', { class: 'r-sub' },
        p.strength ? `${p.strength}${others ? ` · ${others} other strength${others > 1 ? 's' : ''}` : ''}` : '',
        price.basis ? `${p.strength ? ' · ' : ''}${price.basis}` : ''),
      h('span', { class: 'r-sub' }, `Prices: ${price.when}`),
      group.brands.length ? h('span', { class: 'r-brand' }, 'Brand: ' + group.brands.slice(0, 3).join(', ')) : null,
      h('span', { class: 'r-badges' }, badges))));
  }
  if (n) { $('#ai-search').hidden = false; state.ai.refresh(); }
}

const aiSearchText = () => searchText({
  query: state.query.trim(), url: location.href, total: state.found.length, stale: staleNotes(state.meta.sources),
  results: state.found.map(({ group, product }) => {
    const t = priceText(product);
    return { drug: group.name, strength: product.strength || '—', price: t.amount || '—', basis: t.basis, when: t.when };
  }),
});

init();
