// Drug page (/drug/): selections live in the URL; the copay stays in memory only.
import {
  ASSUMPTIONS, money, defaultQuantity, unitLabel, acquisitionCost, fairCashPrice, costPlusEstimate,
  medicarePlanCost, compareCopay, memberCost, readDrugParams, drugQuery, costPlusLink, costPlusTerm, headlineKind, SUPPLIES,
} from './core.mjs';
import { $, h, opt, ext, setUrl, loadCatalog, loadMeta, loadProduct, loadPlans, loadHistory, staleWarnings, renderSources, aiRow } from './ui.mjs';
import { drugText } from './share.mjs';
import { fmtDate, nadacWhen, partdWhen, planYear, staleNotes } from './dates.mjs';
import { costRowObj, restrictions } from './medicare.mjs';
import { trend, sparkPoints, monthYear } from './trend.mjs';
import { cheaperForms, SPLIT_NOTE, NO_IR_HINT } from './forms.mjs';
import { supplyCosts, supplyAdvice, FEE_NOTE } from './supply.mjs';

export const DEEPER = { href: 'https://46brooklyn.com/nadac', text: '46brooklyn’s NADAC dashboard' };

const BEFORE_CASH = [
  'Ask: “What is your cash price for this?” Pharmacists may tell you when cash is cheaper (federal “gag clause” bans since 2018).',
  'A cash purchase usually doesn’t count toward your deductible or out-of-pocket maximum.',
  'On Medicare, drugs bought outside your plan usually don’t count toward the yearly cap ($2,100 in 2026, $2,400 in 2027).',
  'Free discount cards set their own cash prices, often lower for cheap generics.',
  'This compares prices only. Don’t stop or change a medicine without talking to your pharmacist or doctor.',
];

const A = ASSUMPTIONS;
const state = {
  catalog: null, meta: null, group: null, product: null, d: null,
  days: 30, qty: null, copay: null, planState: '', planId: '', planResult: null, ai: null, trend: null,
};

const src = () => state.meta.sources;
const dName = () => state.d.rx || state.d.name;
const defaultQty = () => defaultQuantity(state.d.unit, state.days, dName());
const label = (n) => unitLabel(state.d.unit, dName(), n);
const writeUrl = () => setUrl(location.pathname + drugQuery({
  drug: state.group.slug, strength: state.product.id, days: state.days,
  qty: state.qty, defaultQty: defaultQty(), state: state.planState, plan: state.planId,
}));
const partdRow = (d, days, allowBrand = true) => {
  const pd = d.partd && (d.partd.g || (allowBrand ? d.partd.b : null));
  return pd && (pd[String(days)] || pd['30']);
};

async function init() {
  try {
    [state.catalog, state.meta] = await Promise.all([loadCatalog(), loadMeta()]);
  } catch {
    return fail('Could not load the price files. Reload the page to try again.');
  }
  window.addEventListener('popstate', fromUrl);
  window.addEventListener('pageshow', (e) => { if (e.persisted) fromUrl(); });
  await fromUrl();
}

function fail(msg) {
  $('#drug-name').textContent = 'Drug not found';
  $('#drug').replaceChildren(h('p', { class: 'status' }, msg, ' ', h('a', { href: '/' }, 'Search for a drug'), '.'));
}

async function fromUrl() {
  const p = readDrugParams(location.search), c = state.catalog;
  const byId = c.byId.get(p.strength);
  const group = c.bySlug.get(p.drug) || (byId && c.groups[byId.g]); // fallback by strength if RxNorm renamed the drug
  if (!group) return fail('That drug isn’t in the current price files.');
  Object.assign(state, { group, days: p.days, planState: p.state, planId: p.state ? p.plan : '' });
  await select(byId && byId.g === group.i ? byId : group.default, p.qty);
  // Pin strength in URL so shared links stay stable if the default changes.
  writeUrl();
}

async function select(product, qty) {
  state.product = product;
  const d = await loadProduct(product.id, state.meta).catch(() => null);
  if (state.product !== product) return;
  if (!d) return fail('That strength isn’t in the current price files.');
  state.d = d;
  state.qty = qty ?? defaultQty();
  render();
}

function render() {
  const { group, product, d } = state;
  const strengthText = product.strength || '';
  document.title = `${group.name}${strengthText ? ' ' + strengthText : ''}: Drug Price Check`;
  $('#drug-name').textContent = group.name;
  $('#drug-sub').textContent = [group.brands.length && `Brand: ${group.brands.slice(0, 4).join(', ')}`, d.otc && 'also sold over the counter'].filter(Boolean).join(' · ');

  let strengthField;
  if (group.products.length > 1) {
    const sel = h('select', { id: 'strength' }, group.products.map((p) => opt(p.id, p.strength || p.name, p.id === product.id)));
    sel.addEventListener('change', async () => { await select(state.catalog.byId.get(sel.value), null); writeUrl(); $('#strength').focus(); });
    strengthField = h('div', { class: 'f-strength' }, h('label', { for: 'strength' }, 'Strength'), sel);
  } else {
    strengthField = h('div', { class: 'f-strength' }, h('span', { class: 'label' }, 'Strength'), h('p', { class: 'only' }, strengthText || product.name));
  }
  const days = h('select', { id: 'days' }, SUPPLIES.map((n) => opt(String(n), `${n} days`, state.days === n)));
  const qty = h('input', { id: 'qty', type: 'number', inputmode: 'decimal', min: '0', step: 'any', value: state.qty ?? '', placeholder: d.unit === 'EA' ? '' : 'from label' });
  days.addEventListener('change', () => {
    const wasDefault = state.qty === defaultQty();
    state.days = +days.value;
    if (wasDefault || state.qty == null) { state.qty = defaultQty(); qty.value = state.qty ?? ''; }
    writeUrl(); renderPrices();
  });
  qty.addEventListener('input', () => { const v = parseFloat(qty.value); state.qty = v > 0 ? v : null; writeUrl(); renderPrices(); });

  const copay = h('input', { id: 'copay', type: 'number', inputmode: 'decimal', min: '0', step: '0.01', value: state.copay ?? '', placeholder: '0.00', autocomplete: 'off', 'aria-describedby': 'copay-note' });
  copay.addEventListener('input', () => { const v = parseFloat(copay.value); state.copay = v >= 0 ? v : null; renderVerdict(); state.ai.refresh(); });

  state.ai ||= aiRow({ build: aiBuild, mineLabel: 'Include my copay and Medicare plan result (off unless you tick it)' });
  $('#drug').replaceChildren(
    ...staleWarnings(state.meta),
    h('div', { class: 'picks' }, strengthField,
      h('div', {}, h('label', { for: 'days' }, 'Supply'), days),
      h('div', {}, h('label', { for: 'qty' }, d.unit === 'EA' || !d.unit ? label(2).replace(/^./, (c) => c.toUpperCase()) : `Amount (${label(1)})`), qty)),
    h('div', { id: 'prices' }), h('div', { id: 'trend' }), h('div', { id: 'save' }),
    h('div', { class: 'copay' },
      h('div', { class: 'copay-in' }, h('label', { for: 'copay' }, 'Your copay ($)'), copay, h('span', { id: 'copay-note', class: 'hint' }, 'Not saved or sent.')),
      h('div', { id: 'verdict', role: 'status', 'aria-live': 'polite' })),
    medicareBox(), h('div', { id: 'explain' }), state.ai.el);
  renderPrices();
  renderTrend();
}

function sparkSvg(values) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 64 18', width: '64', height: '18', class: 'spark', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(k, v);
  const line = document.createElementNS(NS, 'polyline');
  line.setAttribute('points', sparkPoints(values, 64, 18));
  svg.append(line);
  return svg;
}

async function renderTrend() {
  state.trend = null;
  const { product, group, d } = state;
  const hist = await loadHistory(group.slug);
  if (state.product !== product || !$('#trend')) return;
  const rec = hist?.[product.id], s = src();
  const t = rec ? trend(rec.p, { asOf: s.nadac.asOf, brand: !d.nadac, newSince: rec.n || null, cutoff: s.nadacHistory?.from || null }) : null;
  if (!t) { $('#trend').replaceChildren(); renderExplain(prices()); state.ai.refresh(); return; }
  state.trend = { text: t.text, from: monthYear(rec.p[0][0]), to: fmtDate(s.nadac.asOf) };
  renderExplain(prices());
  $('#trend').replaceChildren(h('p', { class: 'trend' + (t.kind === 'jump' || /shortage/.test(t.text) ? ' alert' : '') },
    sparkSvg(t.values), ' ', h('span', {}, t.text), ' ', ext(DEEPER.href, 'Deeper analysis ↗', { title: `Deeper analysis: ${DEEPER.text}` })));
  state.ai.refresh();
}

function prices() {
  const { d, qty } = state, s = src();
  const per = (x) => `${money(x, true)} per ${label(1)}`;
  const qtyText = qty ? `${+qty.toFixed(2)} ${label(qty)}` : null;
  const mul = qtyText ? ` × ${qtyText}` : '';
  const nadac = nadacWhen(s);
  const out = { headline: null, lines: [], more: [] };
  if (d.nadac) {
    const p = d.nadac.perUnit, fair = fairCashPrice(p, qty), drug = acquisitionCost(p, qty), cp = costPlusEstimate(p, qty);
    out.headline = { key: 'fair', name: 'Cost-based cash price', amount: fair != null ? money(fair) : per(p), how: `NADAC ${per(p)}${mul} + ${money(A.dispensingFee)} dispensing fee`, source: 'NADAC', when: nadac, value: fair };
    out.lines.push(
      { key: 'nadac', name: 'Pharmacies pay', amount: drug != null ? money(drug) : per(p), how: `${per(p)}${mul}${d.nadac.min !== d.nadac.max ? ` (package codes ${money(d.nadac.min, true)}–${money(d.nadac.max, true)}; middle value)` : ''}`, source: 'NADAC', when: nadac, value: drug },
      { key: 'costplus', name: 'Low-markup mail order', amount: cp ? money(cp.total) : '—', how: cp ? `drug ${money(cp.drug)} + 15% ${money(cp.markup)} + pharmacy fee ${money(cp.pharmacyFee)} + shipping ${money(cp.shipping)}` : 'cost + 15% + pharmacy fee + shipping', source: 'Cost Plus Drugs’ published formula, with NADAC as their cost', when: nadac, value: cp ? cp.total : null });
  }
  const row = partdRow(d, state.days, !d.nadac);
  if (row && row[3] >= 5) {
    const [p10, med, p90, n] = row, total = medicarePlanCost(med, qty);
    out.lines.push({ key: 'medicare', name: 'Medicare plans pay', amount: total != null ? money(total) : per(med), how: `typical plan ${per(med)} (most ${money(p10, true)}–${money(p90, true)}; ${n.toLocaleString()} plans)${qty ? ` × ${qtyText} + about ${money(A.partDDispensingFee)} fee` : ''}`, source: 'Medicare Part D plan files', when: partdWhen(s), value: total });
  }
  (d.brandNadac || []).forEach((b, i) => {
    const tot = acquisitionCost(b.perUnit, qty);
    (i ? out.more : out.lines).push({ key: 'brand', name: `${b.name} (brand, before rebates)`, amount: tot != null ? money(tot) : per(b.perUnit), how: `${per(b.perUnit)}${mul}`, source: 'NADAC', when: nadac, value: tot });
  });
  if (!out.headline) {
    const i = out.lines.findIndex((l) => l.key === (headlineKind(d) === 'brand' ? 'brand' : 'medicare'));
    if (i >= 0) out.headline = out.lines.splice(i, 1)[0];
    else if (out.lines.length) out.headline = out.lines.shift();
  }
  return out;
}

function renderPrices() {
  const box = $('#prices');
  if (!box) return;
  const d = state.d, pr = prices(), kids = [];
  if (!d.nadac) kids.push(h('p', { class: 'warn slim' }, d.brandNadac
    ? 'No generic price. Brand prices are before confidential rebates; ask whether a generic exists.'
    : 'No pharmacy survey price (often a brand or specialty drug): Medicare plan prices only.'));
  if (pr.headline) {
    const hl = pr.headline;
    kids.push(h('div', { class: 'headline' }, h('p', { class: 'amount' }, hl.amount),
      h('p', { class: 'what' }, h('strong', {}, hl.name), state.qty ? ` for ${+state.qty.toFixed(2)} ${label(state.qty)}` : '', hl.key === 'fair' ? ' (pharmacy cost + fill fee)' : '', ' ', h('span', { class: 'when' }, hl.when))));
  } else kids.push(h('p', { class: 'note' }, 'No public price for this product yet.'));
  if (!state.qty && (d.nadac || d.brandNadac || pr.lines.length)) {
    kids.push(h('p', { class: 'note slim' }, d.unit && d.unit !== 'EA'
      ? `Priced per ${label(1)}: enter the total on your label${d.unit === 'ML' ? ' (a 5 mL × 100 bottle is 500 mL)' : ' (an inhaler or tube lists its grams)'}.`
      : `Enter how many ${label(2)} to see prices for your fill.`));
  }
  if (pr.lines.length) {
    const cpl = costPlusLink(costPlusTerm(state.group));
    kids.push(h('ul', { class: 'lines' }, pr.lines.map((l) => h('li', {},
      h('span', { class: 'l-name' }, l.name, ' ', h('span', { class: 'when' }, l.when)), h('span', { class: 'l-amt' }, l.amount),
      l.key === 'costplus' ? ext(cpl.href, `Cost Plus: search “${cpl.term}” ↗`, { class: 'l-link', title: cpl.text }) : null))));
  }
  box.replaceChildren(...kids);
  renderSave(); renderExplain(pr); renderVerdict(); renderPlan(); state.ai.refresh();
}

function savings() {
  const { d, product, qty, days } = state;
  if (!d.nadac || !qty) return { forms: [], supply: null, advice: [], all: [] };
  const perDay = qty / days;
  const forms = d.unit === 'EA' ? cheaperForms(state.catalog, product, perDay) : [];
  const supply = supplyCosts(d.nadac.perUnit, perDay);
  // Don't suggest 90-day fills for opioids/stimulants where supply length is restricted.
  const advice = NO_IR_HINT.test(state.group.name.toLowerCase()) ? [] : supplyAdvice(supply);
  return { forms, supply, advice, all: [...advice, ...forms].sort((a, b) => b.saves - a.saves) };
}

const perMonthText = (rows, key) => rows.map((r) => `${r.days}-day ${money(r[key])}`).join(' · ');

function renderSave() {
  const box = $('#save');
  if (!box) return;
  const s = savings();
  if (!s.supply) { box.replaceChildren(); return; }
  const best = s.all[0];
  const link = (p) => '/drug/' + drugQuery({ drug: state.catalog.groups[p.g].slug, strength: p.id });
  box.replaceChildren(h('details', { class: 'save' },
    h('summary', {}, best ? `Ways to pay less: about ${money(best.saves)} a month` : 'Cost per month by supply'),
    h('ul', { class: 'small' },
      h('li', {}, `Per month, cost-based cash: ${perMonthText(s.supply, 'cashMonth')}. Cost Plus-style mail order: ${perMonthText(s.supply, 'costPlusMonth')}.`),
      s.advice.map((a) => h('li', {}, a.text)),
      s.forms.map((f) => h('li', {}, f.text, ' ', h('a', { href: link(f.product) }, 'See its prices'), '.')),
      s.forms.length ? h('li', {}, SPLIT_NOTE) : null,
      h('li', {}, `${FEE_NOTE} Estimates from NADAC, ${nadacWhen(src())}. Don’t change how you take a medicine without your pharmacist or doctor.`))));
}

function cashOptions() {
  const { d, qty } = state;
  if (!d.nadac || !qty) return [];
  return [
    { key: 'fair', label: 'a cost-based cash price', price: fairCashPrice(d.nadac.perUnit, qty) },
    { key: 'costplus', label: 'a Cost Plus-style mail-order price', price: costPlusEstimate(d.nadac.perUnit, qty).total },
  ];
}

function verdict() {
  if (state.copay == null) return null;
  const opts = cashOptions();
  if (!opts.length) return { cls: '', text: state.d.nadac ? 'Enter the quantity above to compare.' : 'No public cash price to compare with. Ask the pharmacy for its cash price, and check a discount card.' };
  const r = compareCopay(state.copay, opts);
  const price = `${r.cheapest.label} (${money(r.cheapest.price)}).`;
  if (r.verdict === 'cash-cheaper') return { cls: 'good', strong: `Cash could save about ${money(r.savings)}`, text: ` vs ${price}` };
  if (r.verdict === 'about-same') return { cls: '', strong: 'About the same', text: ` as ${price}` };
  return { cls: '', strong: 'Your copay looks better', text: ` than ${price}` };
}

function renderVerdict() {
  const v = $('#verdict');
  if (!v) return;
  const r = verdict();
  if (!r) { v.replaceChildren(); return; }
  v.replaceChildren(...[h('p', { class: 'verdict ' + r.cls }, r.strong ? h('strong', {}, r.strong) : null, r.text),
    r.strong ? h('details', { class: 'mini' }, h('summary', {}, 'Before you pay cash'), h('ul', { class: 'small caveats' }, BEFORE_CASH.map((t) => h('li', {}, t)))) : null].filter(Boolean));
}

function medicareBox() {
  const s = src();
  if (!s.partd || !state.d.tiers) return h('div');
  const sel = h('select', { id: 'plan-state' }, opt('', 'Choose your state'), s.partd.states.map((st) => opt(st, st, st === state.planState)));
  const planSel = h('select', { id: 'plan', disabled: !state.planState }, opt('', 'Choose your plan'));
  const filter = h('input', { id: 'plan-filter', type: 'search', placeholder: 'Filter by name or ID (H1234-001)', autocomplete: 'off', disabled: !state.planState });
  const compareLink = h('a', { href: `/plans/${state.planState ? `?state=${state.planState}` : ''}` }, 'Compare every plan in your state for all your drugs');
  const fillPlans = async () => {
    const st = state.planState;
    if (!st) return;
    planSel.replaceChildren(opt('', 'Loading plans…'));
    const data = await loadPlans(st).catch(() => null);
    if (state.planState !== st) return;
    if (!data) { planSel.replaceChildren(opt('', 'Could not load plans')); return; }
    const f = filter.value.trim().toLowerCase();
    const shown = data.plans.filter((p) => !f || p.name.toLowerCase().includes(f) || p.id.toLowerCase().includes(f) || p.org.toLowerCase().includes(f));
    planSel.replaceChildren(opt('', `Choose your plan (${shown.length})`), ...shown.slice(0, 400).map((p) => opt(p.id, `${p.name} (${p.id})`, p.id === state.planId)));
    planSel.disabled = filter.disabled = false;
  };
  sel.addEventListener('change', async () => {
    state.planState = sel.value; state.planId = '';
    compareLink.setAttribute('href', `/plans/${state.planState ? `?state=${state.planState}` : ''}`);
    writeUrl(); renderPlan();
    if (sel.value) await fillPlans();
    else { planSel.replaceChildren(opt('', 'Choose your plan')); planSel.disabled = filter.disabled = true; filter.value = ''; }
  });
  filter.addEventListener('input', fillPlans);
  planSel.addEventListener('change', () => { state.planId = planSel.value; writeUrl(); renderPlan(); });
  if (state.planState) fillPlans();
  const py = planYear(s.partd.period);
  const yearNote = py === 2026 ? ', plan year 2026; 2027 plans expected around January 20, 2027' : py ? `, plan year ${py}` : '';
  return h('details', { class: 'medicare', open: !!state.planId },
    h('summary', {}, 'On Medicare? Your plan’s tier and copay'),
    h('div', { class: 'fill' }, h('div', {}, h('label', { for: 'plan-state' }, 'State'), sel), h('div', { class: 'grow' }, h('label', { for: 'plan-filter' }, 'Plan'), filter, planSel)),
    h('div', { id: 'plan-result', role: 'status', 'aria-live': 'polite' }),
    h('p', { class: 'small' }, compareLink, '.'),
    h('p', { class: 'small' }, `Medicare’s public plan files (${partdWhen(s)}${yearNote}). Initial coverage phase only; Extra Help lowers these amounts. Your state and plan are kept in the page address so a reload or shared link keeps them; nothing is sent anywhere.`));
}

async function renderPlan() {
  const out = $('#plan-result');
  state.planResult = null;
  if (!out) return;
  const { d, planState: st, planId, days } = state;
  if (!st || !planId) { out.replaceChildren(); return; }
  const data = await loadPlans(st).catch(() => null);
  if (state.d !== d || state.planState !== st || state.planId !== planId) return;
  const plan = data?.plans.find((p) => p.id === planId);
  if (!plan) { out.replaceChildren(); return; }
  const tier = +(d.tiers[plan.f] || 0);
  if (!tier) {
    state.planResult = `${plan.name} (${plan.id}): not on the plan’s drug list.`;
    out.replaceChildren(h('p', { class: 'verdict' }, h('strong', {}, 'Not on this plan’s drug list.'), ' It may cover another strength or form, or by exception. Ask the plan or check Medicare’s Plan Finder.'));
    state.ai.refresh(); return;
  }
  const c = plan.cost?.[tier]?.[days] || plan.cost?.[tier]?.[30];
  const row = partdRow(d, days, true);
  const planPrice = row && state.qty ? medicarePlanCost(row[1], state.qty) : null;
  const desc = (r) => {
    if (!r) return 'not offered';
    if (r[0] === 1) return `${money(r[1])} copay`;
    const est = memberCost(costRowObj(r), planPrice);
    return `${Math.round(r[1] * 100)}% coinsurance${est != null ? ` (about ${money(est)})` : ''}`;
  };
  const restr = restrictions(+(d.flags?.[plan.f]) || 0);
  const parts = c ? [
    c.pref && `${c.std ? 'preferred pharmacy' : 'in network'}: ${desc(c.pref)}`,
    c.std && `${c.pref ? 'standard pharmacy' : 'in network'}: ${desc(c.std)}`,
    c.mail && `mail order: ${desc(c.mail)}`,
  ].filter(Boolean) : [];
  const lines = [h('p', {}, h('strong', {}, `Tier ${tier}`), restr.length ? ` (${restr.join(', ')})` : '', parts.length ? `: ${parts.join('; ')}.` : `. No cost-sharing row for a ${days}-day supply in the public file.`)];
  if (c?.ded && plan.deductible) lines.push(h('p', { class: 'small' }, `The ${money(plan.deductible)} deductible applies: until it’s met you pay the plan’s full price${planPrice ? ` (about ${money(planPrice)})` : ''}.`));
  const first = c ? memberCost(costRowObj(c.pref || c.std), planPrice) : null;
  if (first != null) {
    const r = compareCopay(first, cashOptions());
    if (r.verdict === 'cash-cheaper') lines.push(h('p', { class: 'verdict good' }, `Cash could be about ${money(r.savings)} cheaper than this plan’s ${money(first)}, but wouldn’t count toward your yearly cap.`));
  }
  state.planResult = `${plan.name} (${plan.id}): tier ${tier}${restr.length ? ` (${restr.join(', ')})` : ''}${parts.length ? `; ${parts.join('; ')}` : ''}.`;
  out.replaceChildren(...lines);
  state.ai.refresh();
}

function renderExplain(pr) {
  const d = state.d, all = [pr.headline, ...pr.lines, ...pr.more].filter(Boolean);
  $('#explain').replaceChildren(h('details', { class: 'explain' },
    h('summary', {}, 'How these prices are worked out'),
    h('ul', { class: 'small' },
      all.map((p) => h('li', {}, h('strong', {}, `${p.name}: `), `${p.how}. ${p.source}, ${p.when}.`)),
      h('li', {}, 'NADAC is Medicaid’s weekly survey of the invoice prices retail pharmacies pay; it leaves out off-invoice discounts. Many pharmacies charge more as their “usual” cash price; discount cards and $4 lists can be lower.'),
      h('li', {}, `Cost Plus-style: an estimate with their published formula (their own cost, often lower, isn’t public). They may not carry this drug. Their search has no address of its own, so the link opens it and you type “${costPlusTerm(state.group)}”.`),
      h('li', {}, 'Medicare plans: the middle of what each plan says it pays in-area retail pharmacies, before manufacturer rebates. Not what a member pays.'),
      state.trend ? h('li', {}, `Price trend: NADAC every week since ${state.trend.from} (the middle value across package codes, which wobbles as codes come and go, so the wording compares several weeks at a time). A jump of 1.75× or more can come with a shortage, but NADAC doesn’t say why prices move.`) : null,
      d.brandNadac ? h('li', {}, 'Brand-name prices are before the confidential rebates drug makers pay insurers and benefit managers; the real net price is lower and isn’t public, and your copay may be based on the higher price.') : null,
      d.selected ? h('li', {}, 'Medicare negotiated this drug’s price under the Drug Price Negotiation Program; plan prices may change.') : null,
      h('li', {}, `Matched by ingredient, strength and form through RxNorm${d.rx ? ` (RxNorm ${d.id}, “${d.rx}”)` : ''}. The strength a drug opens with is a guess at the usual one; pick yours.`)),
    h('p', { id: 'sources', class: 'small' })));
  renderSources($('#sources'), state.meta);
}

function aiBuild(includeMine) {
  const pr = prices(), s = src(), all = [pr.headline, ...pr.lines, ...pr.more].filter(Boolean);
  const qtyText = state.qty ? `${+state.qty.toFixed(2)} ${label(state.qty)}` : 'quantity not entered';
  const mine = [];
  if (includeMine) {
    if (state.copay != null) {
      const v = verdict();
      mine.push(`My copay for this fill: ${money(state.copay)}.${v?.strong ? ` The site says: ${v.strong}${v.text}` : ''}`);
    }
    if (state.planResult) mine.push(`My Medicare plan (Medicare’s plan files, ${partdWhen(s)}): ${state.planResult}`);
  }
  const cpl = costPlusLink(costPlusTerm(state.group)), sv = savings();
  const save = sv.supply ? [`From NADAC, ${nadacWhen(s)}. Cost per month, cost-based cash: ${perMonthText(sv.supply, 'cashMonth')}; Cost Plus-style mail order: ${perMonthText(sv.supply, 'costPlusMonth')}.`, ...sv.all.map((f) => f.text)] : [];
  return {
    personal: mine.length > 0,
    text: drugText({
      name: state.group.name, strength: state.product.strength || state.product.name, supply: `${state.days}-day supply, ${qtyText}`, url: location.href,
      prices: all.map(({ name, amount, how, source, when }) => ({ name, amount, how, source, when })),
      stale: staleNotes(s), costPlus: `${cpl.text} at ${cpl.href}`, save, mine,
      trend: state.trend ? `${state.trend.text} (Weekly NADAC history, ${state.trend.from} to ${state.trend.to}. Deeper analysis: ${DEEPER.text}, ${DEEPER.href}.)` : null,
      caveats: [
        'Estimates from public data, not a quote: pharmacies set their own cash prices, and discount cards can be lower for cheap generics.',
        'Brand-name prices are before the confidential rebates drug makers pay insurers, so the real net price is hidden.',
      ],
    }),
  };
}

init();
