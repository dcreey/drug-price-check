// Drug Price Check: rank a state's Medicare drug plans for a person's own drug list (/plans/?state=OH).
// The state and county (selections, like the state and plan on the drug page) go in the address; the drug list does not (DECISIONS 28): it
// lives in this page's memory only, is never saved or sent, and is gone on reload. The math is in medicare.mjs.
import { searchDrugs, defaultQuantity, unitLabel, money } from './core.mjs';
import { $, h, loadCatalog, loadMeta, loadProduct, loadPlans, staleWarnings } from './ui.mjs';
import { nadacWhen, partdWhen } from './dates.mjs';
import { rankPlans, planYear, PART_D } from './medicare.mjs';

const FINDER = 'https://www.medicare.gov/plan-compare/';
const EXTRA_HELP = 'https://www.ssa.gov/medicare/part-d-extra-help';
const SHOW = 10;
const state = { catalog: null, meta: null, st: '', county: '', drugs: [], type: 'all', snp: false, all: false, plans: null };

async function init() {
  try {
    [state.catalog, state.meta] = await Promise.all([loadCatalog(), loadMeta()]);
  } catch {
    $('#plans').replaceChildren(h('p', { class: 'status' }, 'Could not load the files. Reload the page to try again.'));
    return;
  }
  if (!state.meta.sources.partd) {
    $('#plans').replaceChildren(h('p', { class: 'status' }, 'Medicare plan files aren’t available right now.'));
    return;
  }
  const st = new URLSearchParams(location.search).get('state') || '';
  state.st = state.meta.sources.partd.states.includes(st) ? st : '';
  const county = new URLSearchParams(location.search).get('county') || '';
  state.county = state.st && /^\d{5}$/.test(county) ? county : '';
  render();
  if (state.st) await fillCounties();
}

function writeUrl() {
  const url = location.pathname + (state.st ? `?state=${state.st}${state.county ? `&county=${state.county}` : ''}` : '');
  if (url !== location.pathname + location.search) history.replaceState(null, '', url);
}

function render() {
  const states = state.meta.sources.partd.states;
  const stSel = h('select', { id: 'st' }, h('option', { value: '' }, 'Choose your state'), states.map((s) => h('option', { value: s, selected: s === state.st }, s)));
  stSel.addEventListener('change', async () => { state.st = stSel.value; state.county = ''; state.plans = null; writeUrl(); await fillCounties(); await rank(); });
  const coSel = h('select', { id: 'county', disabled: true }, h('option', { value: '' }, 'Choose your county'));
  coSel.addEventListener('change', () => { state.county = coSel.value; writeUrl(); rank(); });
  const q = h('input', { id: 'add', type: 'search', autocomplete: 'off', spellcheck: 'false', placeholder: 'Add a drug: “atorvastatin 20”', 'aria-controls': 'add-results' });
  const found = h('ul', { id: 'add-results', class: 'results compact' });
  q.addEventListener('input', () => {
    const v = q.value.trim();
    found.replaceChildren(...(v.length < 2 ? [] : searchDrugs(state.catalog, v, 6).map(({ group, product }) => h('li', {},
      h('button', { type: 'button', class: 'pick', onclick: async () => { q.value = ''; found.replaceChildren(); await addDrug(group, product); q.focus(); } },
        `${group.name}${product.strength ? `, ${product.strength}` : ''}`)))));
  });
  const type = h('select', { id: 'ptype' }, [['all', 'All plans with drug coverage'], ['pdp', 'Drug plans only (PDP)'], ['ma', 'Medicare Advantage only']].map(([v, t]) => h('option', { value: v, selected: v === state.type }, t)));
  type.addEventListener('change', () => { state.type = type.value; rank(); });
  const snp = h('input', { type: 'checkbox', id: 'snp', checked: state.snp });
  snp.addEventListener('change', () => { state.snp = snp.checked; rank(); });

  $('#plans').replaceChildren(
    ...staleWarnings(state.meta),
    h('div', { class: 'fill' },
      h('div', {}, h('label', { for: 'st' }, 'State'), stSel),
      h('div', {}, h('label', { for: 'county' }, 'County'), coSel),
      h('div', { class: 'grow' }, h('label', { for: 'add' }, 'Your drugs'), q, found)),
    h('ul', { id: 'mydrugs', class: 'mydrugs' }),
    h('div', { class: 'fill' }, h('div', { class: 'grow' }, h('label', { for: 'ptype' }, 'Plans'), type),
      h('div', {}, h('label', { class: 'inline', for: 'snp' }, snp, ' Include special needs plans'))),
    h('div', { id: 'ranked', role: 'status', 'aria-live': 'polite' }),
    h('div', { class: 'small notes' },
      h('p', {}, h('strong', {}, 'This is an estimate. '), 'Check and enroll on ', h('a', { href: FINDER, target: '_blank', rel: 'noopener noreferrer' }, 'Medicare’s Plan Finder'), ' (or call 1-800-MEDICARE): it uses each plan’s own prices and your pharmacy.'),
      h('p', {}, 'Limited income? ', h('a', { href: EXTRA_HELP, target: '_blank', rel: 'noopener noreferrer' }, 'Extra Help'), ' from Social Security lowers premiums, deductibles and copays; these estimates don’t include it.'),
      h('p', { id: 'how' })));
  renderDrugs();
  rank();
}

/** The county list for the chosen state (Medicare Advantage plans are offered county by county). */
async function fillCounties() {
  const sel = $('#county');
  if (!state.st) { sel.replaceChildren(h('option', { value: '' }, 'Choose your county')); sel.disabled = true; return; }
  const data = state.plans || (state.plans = await loadPlans(state.st));
  const names = Object.entries(data.counties || {});
  if (!names.some(([c]) => c === state.county)) state.county = '';
  sel.replaceChildren(h('option', { value: '' }, names.length ? 'Choose your county' : 'Whole state'), ...names.map(([c, n]) => h('option', { value: c, selected: c === state.county }, n)));
  sel.disabled = !names.length;
}

async function addDrug(group, product) {
  const d = await loadProduct(product.id, state.meta).catch(() => null);
  if (!d) return;
  state.drugs.push({ group, product, d, qty: defaultQuantity(d.unit, 30, d.rx || d.name), name: `${group.name}, ${product.strength || product.name}` });
  renderDrugs();
  rank();
}

function renderDrugs() {
  const ul = $('#mydrugs');
  ul.replaceChildren(...state.drugs.map((dr, i) => {
    const sel = h('select', { 'aria-label': `Strength of ${dr.group.name}` }, dr.group.products.map((p) => h('option', { value: p.id, selected: p.id === dr.product.id }, p.strength || p.name)));
    sel.addEventListener('change', async () => {
      const p = state.catalog.byId.get(sel.value);
      const d = await loadProduct(p.id, state.meta).catch(() => null);
      if (!d) return;
      Object.assign(dr, { product: p, d, qty: defaultQuantity(d.unit, 30, d.rx || d.name) ?? dr.qty, name: `${dr.group.name}, ${p.strength || p.name}` });
      renderDrugs();
      rank();
    });
    const qty = h('input', { type: 'number', inputmode: 'decimal', min: '0', step: 'any', value: dr.qty ?? '', placeholder: 'from label', 'aria-label': `Amount of ${dr.group.name} per 30 days` });
    qty.addEventListener('input', () => { const v = parseFloat(qty.value); dr.qty = v > 0 ? v : null; rank(); });
    const remove = h('button', { type: 'button', class: 'remove', 'aria-label': `Remove ${dr.group.name}`, onclick: () => { state.drugs.splice(i, 1); renderDrugs(); rank(); } }, '×');
    return h('li', {}, h('span', { class: 'dname' }, dr.group.name), sel,
      h('span', { class: 'dqty' }, qty, ` ${unitLabel(dr.d.unit, dr.d.rx || dr.d.name, 2)} / 30 days`), remove);
  }));
}

async function rank() {
  const out = $('#ranked');
  const year = planYear(state.meta.sources.partd.period);
  const rules = PART_D[year] || PART_D[2026];
  $('#how').textContent = `How it’s worked out: one 30-day fill of each drug a month at a retail pharmacy (preferred cost sharing where the plan has it), 12 months of premium, the plan’s deductible on the tiers where it applies, then its copay or coinsurance (coinsurance on the middle of what plans pay), until what you’ve paid for covered drugs reaches the ${year} cap of ${money(rules.cap)}. A drug a plan doesn’t list counts at its cash price, outside the cap. Premiums are those in Medicare’s plan files (${partdWhen(state.meta.sources)}, plan year ${year}); a Medicare Advantage plan’s medical premium may differ.`;
  if (!state.st) { out.replaceChildren(h('p', { class: 'note' }, 'Choose your state and county, and add your drugs.')); return; }
  const data = state.plans || (state.plans = await loadPlans(state.st));
  if (!state.county && Object.keys(data.counties || {}).length) { out.replaceChildren(h('p', { class: 'note' }, 'Choose your county: Medicare Advantage plans are offered county by county.')); return; }
  const ready = state.drugs.filter((d) => d.qty > 0);
  if (!state.drugs.length) { out.replaceChildren(h('p', { class: 'note' }, 'Add your drugs to rank the plans.')); return; }
  if (ready.length < state.drugs.length) { out.replaceChildren(h('p', { class: 'note' }, 'Enter the amount per 30 days for each drug (from the label).')); return; }
  out.replaceChildren(h('p', { class: 'status' }, 'Ranking plans…'));
  const ranked = rankPlans(data.plans, ready, { year, type: state.type, snp: state.snp, county: state.county });
  if (!ranked.length) { out.replaceChildren(h('p', { class: 'note' }, 'No plans of this kind in the file for this state.')); return; }
  const shown = state.all ? ranked : ranked.slice(0, SHOW);
  const more = ranked.length > SHOW ? h('button', { type: 'button', class: 'ai-copy', onclick: () => { state.all = !state.all; rank(); } }, state.all ? `Show the ${SHOW} cheapest` : `Show all ${ranked.length} plans`) : null;
  out.replaceChildren(
    h('p', { class: 'small' }, `${ranked.length} plans in ${state.county ? `${data.counties[state.county]} County, ` : ''}${state.st}, cheapest estimate first, for ${ready.length} drug${ready.length > 1 ? 's' : ''}. Every plan’s details are from Medicare’s files for ${partdWhen(state.meta.sources)}; cash prices are from NADAC, ${nadacWhen(state.meta.sources)}.`),
    h('ol', { class: 'ranked' }, shown.map((r) => h('li', {},
      h('div', { class: 'r-top' }, h('span', { class: 'r-name' }, `${r.plan.name}`), h('span', { class: 'r-price' }, `about ${money(r.total)} a year`)),
      h('div', { class: 'r-sub' }, `${r.plan.id} · ${r.plan.org} · premiums ${money(r.premiums)} · your drug costs ${money(r.covered + r.uncovered)}${r.capReached ? ` (cap reached in month ${r.capReached})` : ''}${r.plan.deductible ? ` · deductible ${money(r.plan.deductible)}` : ''}`),
      r.notCovered.length ? h('div', { class: 'r-warn' }, `Not on its drug list: ${r.notCovered.join('; ')} (counted at cash price).`) : null,
      r.restricted.length ? h('div', { class: 'r-sub' }, `Restrictions: ${r.restricted.join('; ')}.`) : null,
      r.unknown.length ? h('div', { class: 'r-sub' }, `No price in the file for: ${r.unknown.join('; ')} (left out).`) : null))),
    more);
}

init();
