// Weekly build: NADAC + RxNorm + Part D + price history -> site/data/* and site/sitemap.xml.
// Usage: node pipeline/build.mjs [--nadac ...] [--rxnorm ...] [--partd ...] [--history ...] [--first-time ...] [--out ...]
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileLines, parseCsvLine, isoDate, parseArgs, readJson } from './lib/io.mjs';
import { loadRxNorm } from './lib/rxnorm.mjs';
import { drugOf, uniqueLabels, pickDefault } from './lib/group.mjs';
import { prettyName, shardOf, ASSUMPTIONS } from '../site/js/core.mjs';
import { readNadacWeeks, keyOfRow, brandKey, median, weeklyMedians, mergeHistory, cutoffFor } from './lib/history.mjs';
import { loadHistory, saveHistory } from './history.mjs';

const args = parseArgs();
const ROOT = new URL('..', import.meta.url).pathname;
const NADAC = args.nadac || join(ROOT, 'data/raw/nadac.csv');
const RX = args.rxnorm || join(ROOT, 'data/raw/rxnorm/rrf');
const PARTD = args.partd || join(ROOT, 'data/derived/partd.json');
const OUT = args.out || join(ROOT, 'site/data');
const HISTORY = args.history || join(ROOT, 'data/derived/nadac-history.json');
const FIRST_TIME = args['first-time'] || join(ROOT, 'data/raw/first-time.csv');
export const SHARDS = 64;
export const SITE = 'https://drug-prices.usefulailab.org';

const NADAC_COLS = ['NDC Description', 'NDC', 'NADAC Per Unit', 'Effective Date', 'Pricing Unit', 'Pharmacy Type Indicator', 'OTC', 'Explanation Code', 'Classification for Rate Setting', 'Corresponding Generic Drug NADAC Per Unit', 'Corresponding Generic Drug Effective Date', 'As of Date'];
const titleCase = (s) => String(s || '').toLowerCase().replace(/(^|\s)([a-z])/g, (_, a, b) => a + b.toUpperCase());

function headlinePrice(d) {
  if (d.nadac) return d.nadac.perUnit;
  if (d.brandNadac) return d.brandNadac[0].perUnit;
  const row = (d.partd?.g || d.partd?.b)?.['30'];
  return row && row[3] >= 5 ? row[1] : null;
}

export function lastChanged(d, hist, partdDate) {
  const dates = hist ? [hist.p.at(-1)[0]] : [...(d.nadac ? [d.nadac.effective] : []), ...(d.brandNadac || []).map((b) => b.effective)];
  if (d.partd && partdDate) dates.push(partdDate);
  return dates.filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x || '')).sort().pop() || null;
}

function partdRelease(src) {
  const m = /_(\d{4})(\d{2})(\d{2})\.zip$/.exec(src?.file || '');
  return m ? `${m[1]}-${m[2]}-${m[3]}` : src?.built || null;
}

async function readNadac(path) {
  let checked = false, latest = '', latestRows = [];
  for await (const line of fileLines(path)) {
    if (!checked) {
      const header = parseCsvLine(line.replace(/^\uFEFF/, ''));
      if (NADAC_COLS.some((w, i) => header[i] !== w)) throw new Error(`NADAC columns changed: ${header.join(', ')}`);
      checked = true; continue;
    }
    const f = parseCsvLine(line), asOf = isoDate(f[11]);
    if (asOf < latest) continue;
    if (asOf > latest) { latest = asOf; latestRows = []; }
    latestRows.push(f);
  }
  return {
    asOf: latest,
    rows: latestRows.map((f) => ({
      desc: f[0], ndc: f[1].padStart(11, '0'), perUnit: parseFloat(f[2]), effective: isoDate(f[3]),
      unit: f[4], otc: f[6] === 'Y', cls: f[8], genericPerUnit: f[9] ? parseFloat(f[9]) : null,
    })),
  };
}

async function readFirstTime(path) {
  const out = new Map();
  if (!existsSync(path)) return out;
  let col = null;
  for await (const line of fileLines(path)) {
    const f = parseCsvLine(line.replace(/^\uFEFF/, ''));
    if (!col) {
      col = { desc: f.indexOf('Drug Product'), why: f.indexOf('Primary Reason Code'), date: f.indexOf('As of Date') };
      if (Object.values(col).some((i) => i < 0)) throw new Error(`First Time NADAC Rates columns changed: ${f.join(', ')}`);
      continue;
    }
    const date = isoDate(f[col.date]), prev = out.get(f[col.desc]);
    if (!prev || prev.date < date) out.set(f[col.desc], { date, isNew: /new drug|new generic/i.test(f[col.why] || '') });
  }
  return out;
}

function collectProducts(nadac, rx, partd) {
  const products = new Map();
  const get = (id) => products.get(id) || (products.set(id, { id, generic: [], brands: new Map(), descs: new Set(), units: new Set(), otc: false, ndcs: 0 }), products.get(id));
  let unmapped = 0;
  for (const r of nadac.rows) {
    const cui = rx.ndc.get(r.ndc), pr = cui ? rx.productOfCui(cui) : null;
    const p = pr ? get(pr.product) : (unmapped++, Object.assign(get('n' + r.desc.toLowerCase().replace(/[^a-z0-9]+/g, '-')), { nadacOnly: r.desc }));
    p.units.add(r.unit);
    p.otc ||= r.otc;
    p.ndcs++;
    if (!r.cls.startsWith('B')) { p.generic.push(r); p.descs.add(r.desc); }
    else {
      const key = brandKey(pr, r);
      const b = p.brands.get(key) || (p.brands.set(key, { name: (pr?.brandCui && rx.brandNameOf(pr.brandCui)) || null, rows: [] }), p.brands.get(key));
      b.rows.push(r);
    }
  }
  if (partd) for (const cui of Object.keys(partd.products)) if (partd.products[cui].price && rx.name.has(cui)) get(cui);
  return { products, unmapped };
}

function buildRecords(products, rx, partd, history, firstTime) {
  const members = [], shards = Array.from({ length: SHARDS }, () => ({})), histOut = new Map();
  const partdDate = partd ? partdRelease(partd.source) : null;
  let histMismatch = 0, withPartD = 0;
  for (const p of products.values()) {
    const rxName = p.nadacOnly ? null : rx.name.get(p.id);
    const name = rxName ? prettyName(rxName) : titleCase(p.nadacOnly);
    const ing = p.nadacOnly ? [] : rx.ingredientNames(p.id);
    const brands = p.nadacOnly ? [] : [...new Set([...rx.brandNames(p.id), ...[...p.brands.values()].map((b) => b.name).filter(Boolean)])].sort();
    if (!p.nadacOnly && rx.tty.get(p.id) === 'SBD') { const bn = rx.brandNameOf(p.id); if (bn && !brands.includes(bn)) brands.push(bn); }
    const salts = p.nadacOnly ? [] : rx.saltNames(p.id).filter((s) => !ing.includes(s));
    const pd = partd?.products[p.id];

    const d = { id: p.id, name };
    if (rxName) d.rx = rxName;
    if (ing.length) d.ing = ing;
    if (salts.length) d.salts = salts;
    if (brands.length) d.brands = brands;
    const unit = [...p.units][0] || (rxName && /Oral (Tablet|Capsule)|Tablet|Capsule|Lozenge|Suppository|Transdermal/.test(rxName) ? 'EA' : null);
    if (unit) d.unit = unit;
    if (p.units.size > 1) d.unitsMixed = [...p.units];
    if (p.otc) d.otc = 1;
    if (p.generic.length) {
      const vals = p.generic.map((r) => r.perUnit);
      d.nadac = { perUnit: +median(vals).toFixed(5), min: Math.min(...vals), max: Math.max(...vals), ndcs: p.generic.length, effective: p.generic.map((r) => r.effective).sort().pop(), desc: [...p.descs].slice(0, 3) };
    }
    if (p.brands.size) {
      d.brandNadac = [...p.brands.values()].map((b) => {
        const vals = b.rows.map((r) => r.perUnit), gen = b.rows.map((r) => r.genericPerUnit).filter((x) => x != null);
        return {
          name: b.name || titleCase(b.rows[0].desc), desc: b.rows[0].desc, perUnit: +median(vals).toFixed(5),
          effective: b.rows.map((r) => r.effective).sort().pop(), ...(gen.length ? { genericPerUnit: +median(gen).toFixed(5) } : {}),
        };
      }).sort((a, b) => a.perUnit - b.perUnit);
    }
    const hp = history.products[p.id];
    let series = null, descs = [];
    if (d.nadac && hp?.g) { series = hp.g; descs = [...p.descs]; }
    else if (!d.nadac && d.brandNadac && hp?.b) {
      const cheapest = [...p.brands.entries()].map(([k, b]) => [k, median(b.rows.map((r) => r.perUnit)), b.rows]).sort((a, b) => a[1] - b[1])[0];
      if (hp.b[cheapest[0]]) { series = hp.b[cheapest[0]]; descs = [...new Set(cheapest[2].map((r) => r.desc))]; }
    }
    if (series) {
      const lead = d.nadac ? d.nadac.perUnit : d.brandNadac[0].perUnit, last = series.at(-1);
      if (last[1] == null || Math.abs(last[1] - lead) > 0.0006 * lead) { histMismatch++; console.warn(`History differs from this week for ${p.id}: ${JSON.stringify(last)} vs ${lead}`); }
      const rec = { p: series };
      // Match First Time NADAC Rates only within 8 weeks of series start (descriptions can be shared).
      const start = Date.parse(series.find((x) => x[1] != null)[0]);
      const ft = descs.map((x) => firstTime.get(x)).filter((f) => f?.isNew && f.date >= history.weeks[0] && Math.abs(Date.parse(f.date) - start) <= 56 * 86400000).map((f) => f.date).sort()[0];
      if (ft) rec.n = ft;
      histOut.set(p.id, rec);
    }
    if (pd) {
      if (pd.price) { d.partd = pd.price; withPartD++; }
      if (pd.tiers) d.tiers = pd.tiers;
      if (pd.flags) d.flags = pd.flags;
      if (pd.selected) d.selected = 1;
    }
    shards[shardOf(p.id, SHARDS)][p.id] = d;
    const flags = (d.nadac ? 1 : 0) | (d.brandNadac ? 2 : 0) | (d.partd ? 4 : 0) | (d.otc ? 8 : 0);
    const drug = drugOf({ id: p.id, name, rxName, tty: rx.tty.get(p.id), doseForm: rxName ? rx.doseFormOf(p.id) : null });
    members.push({
      id: p.id, name, ing, brands, extra: salts.map((s) => s.toLowerCase()).join(' '), flags, unit: d.unit || '', price: headlinePrice(d),
      drug, strength: drug.strength, lastmod: lastChanged(d, histOut.get(p.id), partdDate), ndcs: p.ndcs,
      formularies: d.tiers ? [...d.tiers].filter((t) => t !== '0').length : 0,
    });
  }
  return { members, shards, histOut, histMismatch, withPartD, partdDate };
}

function groupDrugs(members) {
  const drugs = new Map(), slugs = new Map();
  for (const m of members) (drugs.get(m.drug.key) || (drugs.set(m.drug.key, { name: m.drug.name, slug: m.drug.slug, members: [] }), drugs.get(m.drug.key))).members.push(m);
  for (const g of drugs.values()) {
    if (slugs.has(g.slug)) g.slug = `${g.slug}-${g.members.map((m) => m.id).sort()[0]}`;
    slugs.set(g.slug, g);
    uniqueLabels(g.members);
    g.default = pickDefault(g.members);
  }
  const groupList = [...drugs.values()].sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
  const index = groupList.flatMap((g, gi) => g.members.map((m) => [m.id, m.name, m.ing.join(' / '), m.brands.join(' / '), m.extra, m.flags, gi, m.strength, m.unit, m.price]))
    .sort((a, b) => a[1].localeCompare(b[1]));
  return { groupList, index, groups: groupList.map((g) => [g.slug, g.name, g.default]) };
}

function writeOutputs({ groupList, index, groups, shards, histOut, partd, nadac, partdDate }) {
  for (const sub of ['p', 'plans', 'h']) { rmSync(join(OUT, sub), { recursive: true, force: true }); mkdirSync(join(OUT, sub), { recursive: true }); }
  let histFiles = 0, histBytes = 0, planCount = 0;
  for (const g of groupList) {
    const out = {};
    for (const m of g.members.slice().sort((a, b) => a.id.localeCompare(b.id))) if (histOut.has(m.id)) out[m.id] = histOut.get(m.id);
    if (!Object.keys(out).length) continue;
    const text = JSON.stringify(out);
    writeFileSync(join(OUT, 'h', `${g.slug}.json`), text);
    histFiles++; histBytes += text.length;
  }
  for (let i = 0; i < SHARDS; i++) writeFileSync(join(OUT, 'p', `${i}.json`), JSON.stringify(shards[i]));
  const states = [];
  if (partd) {
    for (const [st, ids] of Object.entries(partd.byState).sort()) {
      const list = ids.map((id) => partd.plans[id]).filter((p) => p?.cost).map((p) => {
        const c = p.c ? p.c.filter((code) => partd.counties?.[code]?.[0] === st) : null;
        return { id: p.id, name: p.name, org: p.org, f: p.f, premium: p.premium, deductible: p.deductible, snp: p.snp, ...(c?.length ? { c } : {}), cost: p.cost };
      }).sort((a, b) => a.name.localeCompare(b.name));
      if (!list.length) continue;
      const counties = Object.fromEntries(Object.entries(partd.counties || {}).filter(([, v]) => v[0] === st).map(([code, v]) => [code, v[1]]).sort((a, b) => a[1].localeCompare(b[1])));
      writeFileSync(join(OUT, 'plans', `${st}.json`), JSON.stringify({ plans: list, counties }));
      states.push(st); planCount += list.length;
    }
  }
  writeFileSync(join(OUT, 'index.json'), JSON.stringify({ v: 2, products: index, groups }));
  const urls = [[`${SITE}/`, nadac.asOf], [`${SITE}/plans/`, partdDate || nadac.asOf], ...groupList.map((g) => [`${SITE}/drug/?drug=${g.slug}`, g.members.map((m) => m.lastmod).filter(Boolean).sort().pop() || nadac.asOf])];
  writeFileSync(join(OUT, '..', 'sitemap.xml'), '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + urls.map(([u, d]) => `<url><loc>${u.replace(/&/g, '&amp;')}</loc><lastmod>${d}</lastmod></url>`).join('\n') + '\n</urlset>\n');
  return { histFiles, histBytes, planCount, states };
}

export async function build() {
  const t0 = Date.now();
  const rx = await loadRxNorm(RX);
  const nadac = await readNadac(NADAC);
  console.log(`NADAC week ${nadac.asOf}: ${nadac.rows.length} NDCs; RxNorm: ${rx.ndc.size} NDCs (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  const weeks = await readNadacWeeks(NADAC, { fileLines, parseCsvLine, isoDate });
  const history = mergeHistory(loadHistory(HISTORY), [...weeks.keys()], weeklyMedians(weeks, keyOfRow(rx)), cutoffFor(nadac.asOf));
  weeks.clear();
  if (history.weeks.at(-1) !== nadac.asOf) throw new Error(`History ends ${history.weeks.at(-1)}, not this week (${nadac.asOf})`);
  saveHistory(history, HISTORY);
  const firstTime = await readFirstTime(FIRST_TIME);
  console.log(`History: ${history.weeks.length} weeks from ${history.weeks[0]}, ${Object.keys(history.products).length} products; ${firstTime.size} First Time NADAC Rates`);
  const partd = readJson(PARTD);
  if (!partd) console.warn(`No ${PARTD}: building without Medicare Part D (run pipeline/partd.mjs).`);

  const { products, unmapped } = collectProducts(nadac, rx, partd);
  const { members, shards, histOut, histMismatch, withPartD, partdDate } = buildRecords(products, rx, partd, history, firstTime);
  const { groupList, index, groups } = groupDrugs(members);
  const { histFiles, histBytes, planCount, states } = writeOutputs({ groupList, index, groups, shards, histOut, partd, nadac, partdDate });
  const manifest = readJson(join(ROOT, 'data/raw/manifest.json')) || {};
  const meta = {
    built: new Date().toISOString().slice(0, 10),
    shards: SHARDS,
    sources: {
      nadac: { name: 'NADAC (National Average Drug Acquisition Cost)', publisher: 'Centers for Medicare & Medicaid Services (data.medicaid.gov)', asOf: nadac.asOf, url: manifest.nadac?.url || 'https://data.medicaid.gov/', ndcs: nadac.rows.length },
      nadacHistory: { name: 'NADAC price history (the yearly NADAC datasets, weekly rows)', from: history.weeks[0], to: history.weeks.at(-1), weeks: history.weeks.length, drugs: histFiles, firstTime: firstTime.size ? 'First Time NADAC Rates (data.medicaid.gov)' : null },
      rxnorm: { name: 'RxNorm, Current Prescribable Content', publisher: 'U.S. National Library of Medicine', release: manifest.rxnorm?.url || null },
      partd: partd ? { ...partd.source, plans: planCount, states } : null,
    },
    formularies: partd ? partd.formularies.length : 0,
    assumptions: ASSUMPTIONS,
    counts: { products: index.length, drugs: groups.length, withNadac: index.filter((r) => r[5] & 1).length, withPartD, unmappedNdcs: unmapped },
  };
  writeFileSync(join(OUT, 'meta.json'), JSON.stringify(meta, null, 1));
  console.log(`History files: ${histFiles} drugs, ${(histBytes / 1e6).toFixed(2)} MB; ${histMismatch} products whose last history price differs from this week's`);
  if (histMismatch) throw new Error(`${histMismatch} products' history doesn't end at this week's price: pipeline/lib/history.mjs no longer aggregates as build.mjs does`);
  console.log(`Wrote ${OUT}: ${index.length} products (${meta.counts.withNadac} with NADAC, ${withPartD} with Part D), ${planCount} plans in ${states.length} states; ${unmapped} NADAC NDCs not in RxNorm (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  return meta;
}

if (import.meta.url === `file://${process.argv[1]}`) build().catch((e) => { console.error(e); process.exit(1); });
