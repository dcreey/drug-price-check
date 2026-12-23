// Drug Price Check page. Loads static JSON from ./data (same site), never sends anything anywhere.
// The copay you type is kept in a variable on this page only: not in the address, not in storage.
import {
  ASSUMPTIONS, search, money, defaultQuantity, unitLabel, acquisitionCost, fairCashPrice, costPlusEstimate,
  medicarePlanCost, compareCopay, memberCost, shardOf,
} from './core.mjs';

const $ = (sel) => document.querySelector(sel);
const state = { products: [], meta: null, shards: new Map(), plans: new Map(), current: null, copay: null, qty: null, days: 30, planState: '', planId: '' };

/** Build an element: h('p', { class: 'x' }, 'text', child). Text is always set as text, never parsed as HTML. */
function h(tag, attrs, ...children) {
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


async function getJson(path) {
  const r = await fetch(path, { credentials: 'omit' });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

async function loadProduct(id) {
  const s = shardOf(id, state.meta ? state.meta.shards : 64);
  if (!state.shards.has(s)) state.shards.set(s, getJson(`data/p/${s}.json`));
  const shard = await state.shards.get(s);
  return shard[id] || null;
}

function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

// ---------------------------------------------------------------------------------------------- search
async function init() {
  try {
    const [index, meta] = await Promise.all([getJson('data/index.json'), getJson('data/meta.json')]);
    state.meta = meta;
    state.products = index.products.map(([id, name, ing, brands, extra, flags]) => ({
      id, name, ingredients: ing ? ing.split(' / ') : [], brands: brands ? brands.split(' / ') : [], terms: extra, flags, price: flags & 1,
    }));
    $('#search-status').textContent = `${state.products.length.toLocaleString()} drug products. Prices from the week of ${fmtDate(meta.sources.nadac.asOf)}.`;
    renderSources();
  } catch (e) {
    $('#search-status').textContent = 'Could not load the drug list. Reload the page to try again.';
    return;
  }
  const q = $('#q');
  q.addEventListener('input', () => renderResults(q.value));
  window.addEventListener('hashchange', route);
  $('#home').addEventListener('click', (e) => { e.preventDefault(); location.hash = ''; q.value = ''; renderResults(''); q.focus(); });
  route();
}

function renderResults(query) {
  const ul = $('#results');
  ul.replaceChildren();
  if (!query.trim()) { $('#search-status').textContent = ''; return; }
  const found = search(state.products, query, 40);
  $('#search-status').textContent = found.length ? found.length === 1 ? '1 match' : `${found.length === 40 ? 'First 40' : found.length} matches` : 'No match. Try the generic name, or fewer words.';
  for (const { product: p } of found) {
    const badges = [];
    if (p.flags & 1) badges.push(h('span', { class: 'badge ok' }, 'generic price'));
    else if (p.flags & 2) badges.push(h('span', { class: 'badge' }, 'brand price'));
    else if (p.flags & 4) badges.push(h('span', { class: 'badge muted' }, 'Medicare price only'));
    if (p.flags & 8) badges.push(h('span', { class: 'badge muted' }, 'over the counter'));
    ul.append(h('li', {}, h('a', { href: `#/drug/${encodeURIComponent(p.id)}` },
      h('span', { class: 'r-name' }, p.name),
      p.brands.length ? h('span', { class: 'r-brand' }, 'Brand: ' + p.brands.slice(0, 3).join(', ')) : null,
      h('span', { class: 'r-badges' }, badges))));
  }
}

async function route() {
  const m = /^#\/drug\/(.+)$/.exec(location.hash);
  const section = $('#drug');
  if (!m) { section.hidden = true; state.current = null; return; }
  const id = decodeURIComponent(m[1]);
  section.hidden = false;
  section.replaceChildren(h('p', { class: 'status' }, 'Loading prices…'));
  const d = await loadProduct(id).catch(() => null);
  if (!d) { section.replaceChildren(h('p', { class: 'status' }, 'That drug isn’t in the current price files.')); return; }
  if (!state.current || state.current.id !== d.id) {
    state.current = d;
    state.qty = defaultQuantity(d.unit, state.days, d.rx || d.name);
    state.copay = null;
  }
  renderDrug();
  section.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

// ---------------------------------------------------------------------------------------------- drug view
function renderDrug() {
  const d = state.current;
  const section = $('#drug');
  const A = ASSUMPTIONS;
  const label = (n) => unitLabel(d.unit, d.rx || d.name, n);
  const isGeneric = !!d.nadac;
  const qty = state.qty;

  const head = h('div', { class: 'drug-head' },
    h('h2', {}, d.name),
    d.brands ? h('p', { class: 'small' }, `Brand names: ${d.brands.join(', ')}`) : null,
    d.otc ? h('p', { class: 'small' }, 'Also sold over the counter. Over-the-counter prices vary a lot by store.') : null,
    d.selected ? h('p', { class: 'small' }, 'One of the drugs whose Medicare price was negotiated under the Drug Price Negotiation Program; Medicare plan prices for it may change.') : null,
    !isGeneric && d.brandNadac ? h('p', { class: 'warn' }, 'No generic price for this product. The prices below are for the brand-name drug, before the confidential rebates drug makers pay insurers, so the real net price is hidden. Ask whether a generic exists.') : null,
    !d.nadac && !d.brandNadac ? h('p', { class: 'warn' }, 'Medicaid’s pharmacy survey has no price for this product (often a brand-name or specialty drug). Only what Medicare drug plans pay is shown.') : null);

  // Fill: quantity and days supply
  const qtyInput = h('input', { id: 'qty', type: 'number', inputmode: 'decimal', min: '0', step: 'any', value: qty ?? '', placeholder: d.unit === 'EA' ? '' : 'amount on the label' });
  qtyInput.addEventListener('input', () => { const v = parseFloat(qtyInput.value); state.qty = v > 0 ? v : null; renderPrices(); });
  const daysSel = h('select', { id: 'days' }, h('option', { value: '30', selected: state.days === 30 }, '30 days'), h('option', { value: '90', selected: state.days === 90 }, '90 days'));
  daysSel.addEventListener('change', () => {
    const old = state.days;
    state.days = +daysSel.value;
    const def = defaultQuantity(d.unit, state.days, d.rx || d.name);
    if (def && state.qty === defaultQuantity(d.unit, old, d.rx || d.name)) { state.qty = def; qtyInput.value = def; }
    renderPrices();
  });
  const fill = h('div', { class: 'fill' },
    h('div', {}, h('label', { for: 'qty' }, `How many ${label(2)}`), qtyInput),
    h('div', {}, h('label', { for: 'days' }, 'Supply'), daysSel),
    d.unit && d.unit !== 'EA' ? h('p', { class: 'hint full' }, `This drug is priced per ${label(1)}. Enter the total on your prescription label or box (for example a 5 mL × 100 bottle is 500 mL; an inhaler lists its grams).`) :
      defaultQuantity(d.unit, 30, d.rx || d.name) ? null : h('p', { class: 'hint full' }, 'Enter how many units your prescription is for (for example 60 blisters, 4 pens, 10 patches).'));

  // Copay (kept in memory only)
  const copayInput = h('input', { id: 'copay', type: 'number', inputmode: 'decimal', min: '0', step: '0.01', value: state.copay ?? '', placeholder: '0.00', autocomplete: 'off' });
  copayInput.addEventListener('input', () => { const v = parseFloat(copayInput.value); state.copay = v >= 0 ? v : null; renderVerdict(); });
  const copay = h('div', { class: 'copay' },
    h('label', { for: 'copay' }, 'Your copay for this fill, if you know it ($)'),
    copayInput,
    h('p', { class: 'hint' }, 'Stays on this page. It isn’t saved or sent anywhere.'),
    h('div', { id: 'verdict', role: 'status', 'aria-live': 'polite' }));

  section.replaceChildren(head, fill, h('div', { id: 'prices' }), copay, medicareBox(d), explainBox(d));
  renderPrices();
}

function priceCard(title, amount, lines, cls = '') {
  return h('div', { class: 'card ' + cls }, h('h3', {}, title), h('p', { class: 'amount' }, amount), ...lines.map((l) => (l instanceof Node ? l : h('p', { class: 'small' }, l))));
}

/** The cash options a copay is compared with, for the current quantity. */
function cashOptions(d, qty) {
  const opts = [];
  if (d.nadac && qty) {
    opts.push({ key: 'fair', label: 'a cost-based cash price (pharmacy cost + typical fee)', price: fairCashPrice(d.nadac.perUnit, qty) });
    const cp = costPlusEstimate(d.nadac.perUnit, qty);
    opts.push({ key: 'costplus', label: 'a Cost Plus-style mail-order price', price: cp.total });
  }
  return opts;
}

function renderPrices() {
  const d = state.current;
  const box = $('#prices');
  if (!box) return;
  const A = ASSUMPTIONS;
  const qty = state.qty;
  const label = (n) => unitLabel(d.unit, d.rx || d.name, n);
  const qtyText = qty ? `${+qty.toFixed(2)} ${label(qty)}` : null;
  const cards = [];
  const nadacDate = state.meta.sources.nadac.asOf;

  if (d.nadac) {
    const per = d.nadac.perUnit;
    const drug = acquisitionCost(per, qty);
    cards.push(priceCard('What pharmacies pay for it', drug != null ? money(drug) : money(per, true) + ` per ${label(1)}`, [
      `${money(per, true)} per ${label(1)}${qtyText ? ` × ${qtyText}` : ''}. NADAC, Medicaid’s weekly survey of what pharmacies pay wholesalers, week of ${fmtDate(nadacDate)}.`,
      d.nadac.min !== d.nadac.max ? `Package codes for this drug range from ${money(d.nadac.min, true)} to ${money(d.nadac.max, true)} per ${label(1)}; the middle value is shown.` : null,
    ].filter(Boolean)));
    const fair = fairCashPrice(per, qty);
    cards.push(priceCard('Cost-based cash price', fair != null ? money(fair) : '—', [
      `What the pharmacy paid plus ${money(A.dispensingFee)} for filling it. Most state Medicaid programs pay pharmacies $${A.dispensingFeeRange[0]}–$${A.dispensingFeeRange[1]} per prescription for that work.`,
      'Many pharmacies charge more than this as their “usual and customary” cash price. For cheap generics, discount cards and $4 generic lists can be lower. Ask for the cash price.',
    ], 'main'));
    const cp = costPlusEstimate(per, qty);
    cards.push(priceCard('Low-markup mail order (Cost Plus-style)', cp ? money(cp.total) : '—', [
      cp ? `Drug ${money(cp.drug)} + 15% markup ${money(cp.markup)} + pharmacy fee ${money(cp.pharmacyFee)} + shipping ${money(cp.shipping)}.` : 'Cost + 15% + pharmacy fee + shipping.',
      h('p', { class: 'small' }, 'An estimate using Cost Plus Drugs’ published formula, with NADAC standing in for their own cost (theirs is often lower). They may not carry this drug. ', h('a', { href: 'https://costplusdrugs.com/', rel: 'noopener noreferrer', target: '_blank' }, 'Check their real price'), '.'),
    ]));
  }

  const pd = d.partd && (d.partd.g || (!d.nadac ? d.partd.b : null));
  const pdRow = pd && (pd[String(state.days)] || pd['30']);
  if (pdRow && pdRow[3] >= 5) {
    const [p10, med, p90, n] = pdRow;
    const total = medicarePlanCost(med, qty);
    cards.push(priceCard('What Medicare drug plans pay', total != null ? money(total) : money(med, true) + ` per ${label(1)}`, [
      `Typical plan: ${money(med, true)} per ${label(1)} (most plans between ${money(p10, true)} and ${money(p90, true)}; ${n.toLocaleString()} plans)${qty ? `, plus a dispensing fee of about ${money(A.partDDispensingFee)}` : ''}.`,
      'What plans pay the pharmacy, not what a member pays. Part of it may be paid by your copay. Medicare plan prices, ' + (state.meta.sources.partd ? `${state.meta.sources.partd.period}.` : ''),
    ]));
  }

  if (d.brandNadac) {
    const rows = d.brandNadac.map((b) => {
      const tot = acquisitionCost(b.perUnit, qty);
      return h('li', {}, h('strong', {}, b.name), `: ${money(b.perUnit, true)} per ${label(1)}${tot != null ? ` = ${money(tot)}` : ''}`,
        b.genericPerUnit != null && d.nadac ? h('span', { class: 'small' }, ` (generic: ${money(b.genericPerUnit, true)})`) : null);
    });
    const pb = d.partd && d.partd.b && (d.partd.b[String(state.days)] || d.partd.b['30']);
    cards.push(h('div', { class: 'card brand' }, h('h3', {}, 'Brand name: what pharmacies pay'), h('ul', {}, rows),
      pb && pb[3] >= 5 && d.nadac ? h('p', { class: 'small' }, `Medicare plans pay a typical ${money(pb[1], true)} per ${label(1)} for the brand (${pb[3]} plans).`) : null,
      h('p', { class: 'small' }, 'Before rebates. Drug makers pay insurers and their pharmacy benefit managers confidential rebates on brand-name drugs, so the real net price is lower and isn’t public. Your copay may be based on the higher price.')));
  }

  if (!qty && (d.nadac || d.brandNadac)) cards.unshift(h('p', { class: 'note' }, `Enter how many ${label(2)} to see prices for your fill.`));
  if (!cards.length) cards.push(h('p', { class: 'note' }, 'No public price for this product yet.'));
  box.replaceChildren(h('div', { class: 'cards' }, cards));
  renderVerdict();
  renderPlan();
}

function renderVerdict() {
  const v = $('#verdict');
  if (!v) return;
  const d = state.current;
  const opts = cashOptions(d, state.qty);
  if (state.copay == null) { v.replaceChildren(); return; }
  if (!opts.length) {
    v.replaceChildren(h('p', { class: 'note' }, d.nadac ? 'Enter the quantity above to compare.' : 'There’s no public cash price for this drug to compare with (no generic price). Ask the pharmacy for its cash price, and check a discount card.'));
    return;
  }
  const r = compareCopay(state.copay, opts);
  const caveats = h('ul', { class: 'small caveats' },
    h('li', {}, 'Ask the pharmacist: “What is your cash price for this?” Pharmacists are allowed to tell you when cash is cheaper (federal laws since 2018 ban the contract “gag clauses” that stopped them).'),
    h('li', {}, 'A cash purchase usually doesn’t count toward your insurance deductible or out-of-pocket maximum. If you’re close to reaching yours, the copay can be the better deal over the year.'),
    h('li', {}, 'On Medicare: drugs bought outside your plan usually don’t count toward the yearly out-of-pocket cap ($2,100 in 2026, $2,400 in 2027) unless the purchase is submitted to the plan. Ask your plan before you rely on it.'),
    h('li', {}, 'Free discount cards (from the pharmacy or websites) set their own cash prices, which can be lower than the pharmacy’s regular cash price and, for cheap generics, lower than the estimates here.'));
  let msg;
  if (r.verdict === 'cash-cheaper') msg = h('p', { class: 'verdict good' }, h('strong', {}, `Paying cash could save about ${money(r.savings)}.`), ` Your copay of ${money(state.copay)} is more than ${r.cheapest.label} (${money(r.cheapest.price)}).`);
  else if (r.verdict === 'about-same') msg = h('p', { class: 'verdict' }, h('strong', {}, 'About the same.'), ` Your copay of ${money(state.copay)} is close to ${r.cheapest.label} (${money(r.cheapest.price)}).`);
  else msg = h('p', { class: 'verdict' }, h('strong', {}, 'Your copay looks like the better deal.'), ` ${money(state.copay)} is less than ${r.cheapest.label} (${money(r.cheapest.price)}).`);
  v.replaceChildren(msg, caveats, h('p', { class: 'small' }, 'This compares prices only. Don’t stop or change a medicine to save money without talking to your pharmacist or doctor.'));
}

// ---------------------------------------------------------------------------------------------- Medicare plan
function medicareBox(d) {
  if (!state.meta.sources.partd || !d.tiers) return h('div');
  const states = state.meta.sources.partd.states;
  const sel = h('select', { id: 'plan-state' }, h('option', { value: '' }, 'Choose your state'), states.map((s) => h('option', { value: s, selected: s === state.planState }, s)));
  const planSel = h('select', { id: 'plan', disabled: !state.planState }, h('option', { value: '' }, 'Choose your plan'));
  const filter = h('input', { id: 'plan-filter', type: 'search', placeholder: 'Filter plans by name or ID (e.g. H1234-001)', autocomplete: 'off', disabled: !state.planState });
  const fillPlans = async () => {
    planSel.replaceChildren(h('option', { value: '' }, 'Loading plans…'));
    const list = await loadPlans(state.planState);
    const f = filter.value.trim().toLowerCase();
    const shown = list.filter((p) => !f || p.name.toLowerCase().includes(f) || p.id.toLowerCase().includes(f) || p.org.toLowerCase().includes(f));
    planSel.replaceChildren(h('option', { value: '' }, `Choose your plan (${shown.length})`), ...shown.slice(0, 400).map((p) => h('option', { value: p.id, selected: p.id === state.planId }, `${p.name} (${p.id})`)));
    planSel.disabled = false;
    filter.disabled = false;
  };
  sel.addEventListener('change', async () => { state.planState = sel.value; state.planId = ''; renderPlan(); if (sel.value) await fillPlans(); });
  filter.addEventListener('input', fillPlans);
  planSel.addEventListener('change', () => { state.planId = planSel.value; renderPlan(); });
  if (state.planState) fillPlans();
  return h('details', { class: 'medicare', open: !!state.planId },
    h('summary', {}, 'On Medicare? See what your drug plan charges for it'),
    h('p', { class: 'small' }, `From Medicare’s public plan files (${state.meta.sources.partd.period}, plan year 2026). Plans change every January; 2027 plans appear when Medicare publishes them (expected around January 20, 2027). Nothing you choose here is sent anywhere.`),
    h('div', { class: 'fill' }, h('div', {}, h('label', { for: 'plan-state' }, 'State'), sel), h('div', { class: 'grow' }, h('label', { for: 'plan-filter' }, 'Plan'), filter, planSel)),
    h('div', { id: 'plan-result', role: 'status', 'aria-live': 'polite' }));
}

async function loadPlans(st) {
  if (!state.plans.has(st)) state.plans.set(st, getJson(`data/plans/${st}.json`));
  return state.plans.get(st);
}

async function renderPlan() {
  const out = $('#plan-result');
  if (!out) return;
  const d = state.current;
  if (!state.planState || !state.planId) { out.replaceChildren(); return; }
  const plan = (await loadPlans(state.planState)).find((p) => p.id === state.planId);
  if (!plan) { out.replaceChildren(); return; }
  const tier = +(d.tiers[plan.f] || 0);
  if (!tier) {
    out.replaceChildren(h('p', { class: 'verdict' }, h('strong', {}, 'Not on this plan’s drug list.'), ' The plan may cover a different strength or form, or cover it through an exception. Call the plan or check Medicare’s Plan Finder.'));
    return;
  }
  const flags = +(d.flags ? d.flags[plan.f] : 0) || 0;
  const days = state.days;
  const c = plan.cost && plan.cost[tier] && (plan.cost[tier][days] || plan.cost[tier][30]);
  const pdRow = d.partd && (d.partd.g || d.partd.b);
  const row = pdRow && (pdRow[String(days)] || pdRow['30']);
  const planPrice = row && state.qty ? medicarePlanCost(row[1], state.qty) : null;
  const rowObj = (r) => (r ? { type: r[0], amt: r[1], min: r[2], max: r[3] } : null);
  const desc = (r) => {
    if (!r) return 'not offered';
    if (r[0] === 1) return `${money(r[1])} copay`;
    const est = memberCost(rowObj(r), planPrice);
    return `${Math.round(r[1] * 100)}% coinsurance${est != null ? ` (about ${money(est)} at a typical plan price)` : ''}`;
  };
  const restr = [];
  if (flags & 1) restr.push('needs prior authorization');
  if (flags & 2) restr.push('has a quantity limit');
  if (flags & 4) restr.push('step therapy (try another drug first)');
  const lines = [
    h('p', {}, h('strong', {}, `Tier ${tier}`), ` on ${plan.name}.`, restr.length ? ` This drug ${restr.join(', ')}.` : ''),
  ];
  if (c) {
    lines.push(h('ul', {},
      c.pref ? h('li', {}, `${c.std ? 'Preferred pharmacy' : 'In-network pharmacy'}: ${desc(c.pref)}`) : null,
      c.std ? h('li', {}, `${c.pref ? 'Standard pharmacy' : 'In-network pharmacy'}: ${desc(c.std)}`) : null,
      c.mail ? h('li', {}, `Mail order: ${desc(c.mail)}`) : null));
    if (c.ded && plan.deductible) lines.push(h('p', { class: 'small' }, `The plan’s ${money(plan.deductible)} deductible applies to this tier: until you’ve paid it this year, you pay the plan’s full price${planPrice ? ` (about ${money(planPrice)})` : ''}.`));
    const first = memberCost(rowObj(c.pref || c.std), planPrice);
    if (first != null) {
      const opts = cashOptions(d, state.qty);
      const r = compareCopay(first, opts);
      if (r.verdict === 'cash-cheaper') lines.push(h('p', { class: 'verdict good' }, `Cash could be about ${money(r.savings)} cheaper than this plan’s ${money(first)} — but a cash purchase usually wouldn’t count toward your yearly out-of-pocket cap.`));
    }
  } else lines.push(h('p', { class: 'small' }, `No cost-sharing row for tier ${tier} and a ${days}-day supply in the public file.`));
  lines.push(h('p', { class: 'small' }, 'Cost sharing in the initial coverage phase, from the plan’s filing. Extra Help (the Low-Income Subsidy) lowers these amounts. Confirm with the plan or Medicare’s Plan Finder.'));
  out.replaceChildren(...lines);
}

// ---------------------------------------------------------------------------------------------- explanations
function explainBox(d) {
  const A = ASSUMPTIONS;
  return h('details', { class: 'explain' },
    h('summary', {}, 'How these prices are worked out'),
    h('ul', { class: 'small' },
      h('li', {}, h('strong', {}, 'What pharmacies pay: '), 'NADAC (National Average Drug Acquisition Cost), Medicaid’s weekly survey of the invoice prices retail pharmacies pay. It is an average: a given pharmacy may pay more or less. NADAC leaves out off-invoice discounts and rebates.'),
      h('li', {}, h('strong', {}, 'Cost-based cash price: '), `NADAC × quantity + ${money(A.dispensingFee)}. The fee stands for the pharmacy’s cost of filling a prescription; state Medicaid programs pay $${A.dispensingFeeRange[0]}–$${A.dispensingFeeRange[1]}.`),
      h('li', {}, h('strong', {}, 'Cost Plus-style: '), `NADAC × quantity × ${1 + A.costPlus.markup} + ${money(A.costPlus.pharmacyFee)} pharmacy fee + ${money(A.costPlus.shipping)} shipping, the formula Cost Plus Drugs publishes (their own drug cost replaced by NADAC).`),
      h('li', {}, h('strong', {}, 'Medicare plans: '), 'The middle of what each Medicare drug plan says it pays in-area retail pharmacies per unit, from Medicare’s quarterly public file, plus their typical generic dispensing fee (about 30 cents). Leaves out manufacturer discounts and rebates.'),
      h('li', {}, h('strong', {}, 'Matching: '), 'Drugs are matched by ingredient, strength and form through RxNorm, the National Library of Medicine’s drug vocabulary. Different salts of the same drug (for example metoprolol tartrate and succinate) are different products.'),
      d.rx ? h('li', {}, h('strong', {}, 'This product: '), `RxNorm ${d.id}, “${d.rx}”.`) : null));
}

function renderSources() {
  const s = state.meta.sources;
  const p = $('#sources');
  p.replaceChildren(...[
    'Sources: ', h('a', { href: 'https://data.medicaid.gov/', rel: 'noopener noreferrer' }, 'NADAC'), ` (week of ${fmtDate(s.nadac.asOf)})`,
    s.partd ? ['; ', h('a', { href: 'https://data.cms.gov/provider-summary-by-type-of-service/medicare-part-d-prescribers/quarterly-prescription-drug-plan-formulary-pharmacy-network-and-pricing-information', rel: 'noopener noreferrer' }, 'Medicare Part D plan files'), ` (${s.partd.period})`] : '',
    '; ', h('a', { href: 'https://www.nlm.nih.gov/research/umls/rxnorm/', rel: 'noopener noreferrer' }, 'RxNorm'), '. ',
    `Data files built ${fmtDate(state.meta.built)}.`].flat());
}

init();
