// Weekly build: NADAC (Medicaid's weekly survey of what pharmacies pay) + RxNorm (names) + the last Part D
// quarter (data/derived/partd.json, from pipeline/partd.mjs) -> the small static files the site reads, in
// site/data/:
//   index.json        every drug product: id, readable name, ingredients, brand names (for search), its drug
//                     (the strengths of one ingredient and form, pipeline/lib/group.mjs), strength label and the
//                     per-unit price shown in search results; and every drug, with the strength it opens with
//   p/<n>.json        price details, split into 64 files so a lookup loads ~1/64 of the data
//   plans/<ST>.json   Medicare drug plans offered in each state, with cost sharing per tier
//   meta.json         where each number came from and how old it is; the assumptions used
// and site/sitemap.xml: the search page and every drug's page (no dates, so it only changes when the drugs do).
//
// Usage: node pipeline/build.mjs [--nadac data/raw/nadac.csv] [--rxnorm data/raw/rxnorm/rrf]
//                                [--partd data/derived/partd.json] [--out site/data]
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileLines, parseCsvLine, isoDate } from './lib/io.mjs';
import { loadRxNorm } from './lib/rxnorm.mjs';
import { drugOf, uniqueLabels, pickDefault } from './lib/group.mjs';
import { prettyName, percentile, shardOf, ASSUMPTIONS } from '../site/js/core.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? a.concat([[v.slice(2), all[i + 1]]]) : a), []));
const ROOT = new URL('..', import.meta.url).pathname;
const NADAC = args.nadac || join(ROOT, 'data/raw/nadac.csv');
const RX = args.rxnorm || join(ROOT, 'data/raw/rxnorm/rrf');
const PARTD = args.partd || join(ROOT, 'data/derived/partd.json');
const OUT = args.out || join(ROOT, 'site/data');
export const SHARDS = 64;
export const SITE = 'https://drug-prices.usefulailab.org';


function median(values) {
  const s = values.slice().sort((a, b) => a - b);
  return percentile(s, 0.5);
}

async function readNadac(path) {
  // The yearly file holds every week so far; keep only the newest week ("As of Date").
  let header = null;
  const byDate = new Map();
  for await (const line of fileLines(path)) {
    if (!header) { header = parseCsvLine(line); continue; }
    const f = parseCsvLine(line);
    const asOf = isoDate(f[11]);
    if (!byDate.has(asOf)) byDate.set(asOf, []);
    byDate.get(asOf).push(f);
  }
  const want = ['NDC Description', 'NDC', 'NADAC Per Unit', 'Effective Date', 'Pricing Unit', 'Pharmacy Type Indicator', 'OTC', 'Explanation Code', 'Classification for Rate Setting', 'Corresponding Generic Drug NADAC Per Unit', 'Corresponding Generic Drug Effective Date', 'As of Date'];
  if (want.some((w, i) => header[i] !== w)) throw new Error(`NADAC columns changed: ${header.join(', ')}`);
  const latest = [...byDate.keys()].sort().pop();
  const rows = byDate.get(latest).map((f) => ({
    desc: f[0], ndc: f[1].padStart(11, '0'), perUnit: parseFloat(f[2]), effective: isoDate(f[3]), unit: f[4],
    otc: f[6] === 'Y', cls: f[8], genericPerUnit: f[9] ? parseFloat(f[9]) : null,
  }));
  return { asOf: latest, rows, weeks: byDate.size };
}

export async function build() {
  const t0 = Date.now();
  const rx = await loadRxNorm(RX);
  const nadac = await readNadac(NADAC);
  console.log(`NADAC week ${nadac.asOf}: ${nadac.rows.length} NDCs; RxNorm: ${rx.ndc.size} NDCs (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  const partd = existsSync(PARTD) ? JSON.parse(readFileSync(PARTD, 'utf8')) : null;
  if (!partd) console.warn(`No ${PARTD}: building without Medicare Part D (run pipeline/partd.mjs).`);

  const products = new Map(); // id -> working record
  const get = (id) => {
    if (!products.has(id)) products.set(id, { id, generic: [], brands: new Map(), descs: new Set(), units: new Set(), otc: false, ndcs: 0 });
    return products.get(id);
  };

  let unmapped = 0;
  for (const r of nadac.rows) {
    const cui = rx.ndc.get(r.ndc);
    const pr = cui ? rx.productOfCui(cui) : null;
    let p;
    if (pr) p = get(pr.product);
    else {
      // Not in RxNorm's prescribable subset (mostly vitamins, water for injection): keep it under its NADAC name.
      unmapped++;
      p = get('n' + r.desc.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
      p.nadacOnly = r.desc;
    }
    p.units.add(r.unit);
    p.otc = p.otc || r.otc;
    p.ndcs++;
    const isBrand = r.cls.startsWith('B');
    if (!isBrand) {
      p.generic.push(r);
      p.descs.add(r.desc);
    } else {
      // Brand rows: grouped by RxNorm brand product; a "B" row on a generic product keeps its NADAC name.
      const key = pr && pr.brandCui ? pr.brandCui : 'desc:' + r.desc;
      if (!p.brands.has(key)) p.brands.set(key, { name: (pr && pr.brandCui && rx.brandNameOf(pr.brandCui)) || null, rows: [] });
      p.brands.get(key).rows.push(r);
    }
  }

  // Products that are only in Medicare data (mostly brand-name drugs NADAC doesn't survey) are still findable.
  if (partd) for (const cui of Object.keys(partd.products)) if (partd.products[cui].price && rx.name.has(cui)) get(cui);

  const index = [];
  const members = []; // per product, what grouping and the default strength need
  const shards = Array.from({ length: SHARDS }, () => ({}));
  let withPartD = 0;
  for (const p of products.values()) {
    const rxName = p.nadacOnly ? null : rx.name.get(p.id);
    const name = rxName ? prettyName(rxName) : titleCase(p.nadacOnly);
    const ing = p.nadacOnly ? [] : rx.ingredientNames(p.id);
    const brands = p.nadacOnly ? [] : [...new Set([...rx.brandNames(p.id), ...[...p.brands.values()].map((b) => b.name).filter(Boolean)])].sort();
    if (!p.nadacOnly && rx.tty.get(p.id) === 'SBD') { const bn = rx.brandNameOf(p.id); if (bn && !brands.includes(bn)) brands.push(bn); }
    const salts = p.nadacOnly ? [] : rx.saltNames(p.id).filter((s) => !ing.includes(s));
    const pd = partd && partd.products[p.id];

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
      d.nadac = {
        perUnit: +median(vals).toFixed(5),
        min: Math.min(...vals), max: Math.max(...vals),
        ndcs: p.generic.length,
        effective: p.generic.map((r) => r.effective).sort().pop(),
        desc: [...p.descs].slice(0, 3),
      };
    }
    if (p.brands.size) {
      d.brandNadac = [...p.brands.values()].map((b) => {
        const vals = b.rows.map((r) => r.perUnit);
        const gen = b.rows.map((r) => r.genericPerUnit).filter((x) => x != null);
        return {
          name: b.name || titleCase(b.rows[0].desc),
          desc: b.rows[0].desc,
          perUnit: +median(vals).toFixed(5),
          effective: b.rows.map((r) => r.effective).sort().pop(),
          ...(gen.length ? { genericPerUnit: +median(gen).toFixed(5) } : {}),
        };
      }).sort((a, b) => a.perUnit - b.perUnit);
    }
    if (pd) {
      if (pd.price) { d.partd = pd.price; withPartD++; }
      if (pd.tiers) d.tiers = pd.tiers;
      if (pd.flags) d.flags = pd.flags;
      if (pd.selected) d.selected = 1;
    }
    shards[shardOf(p.id, SHARDS)][p.id] = d;
    const flags = (d.nadac ? 1 : 0) | (d.brandNadac ? 2 : 0) | (d.partd ? 4 : 0) | (d.otc ? 8 : 0);
    const extra = salts.map((s) => s.toLowerCase()).join(' ');
    const drug = drugOf({ id: p.id, name, rxName, tty: rx.tty.get(p.id), doseForm: rxName ? rx.doseFormOf(p.id) : null });
    members.push({
      id: p.id, name, ing, brands, extra, flags, unit: d.unit || '', price: headlinePrice(d), drug, strength: drug.strength,
      ndcs: p.ndcs, formularies: d.tiers ? [...d.tiers].filter((t) => t !== '0').length : 0,
    });
  }

  // Drugs: the strengths of one ingredient (or combination) and form, and the strength each opens with.
  const drugs = new Map();
  for (const m of members) {
    if (!drugs.has(m.drug.key)) drugs.set(m.drug.key, { name: m.drug.name, slug: m.drug.slug, members: [] });
    drugs.get(m.drug.key).members.push(m);
  }
  const slugs = new Map();
  for (const g of drugs.values()) {
    if (slugs.has(g.slug)) g.slug = `${g.slug}-${g.members.map((m) => m.id).sort()[0]}`; // never happened with the 2026-12 data
    slugs.set(g.slug, g);
    uniqueLabels(g.members);
    g.default = pickDefault(g.members);
  }
  const groupList = [...drugs.values()].sort((a, b) => a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug));
  const groupIndex = new Map(groupList.map((g, i) => [g, i]));
  for (const g of groupList) {
    for (const m of g.members) {
      // index row: [id, name, ingredients, brands, extra search words, flags, drug, strength label, unit, per-unit price]
      index.push([m.id, m.name, m.ing.join(' / '), m.brands.join(' / '), m.extra, m.flags, groupIndex.get(g), m.strength, m.unit, m.price]);
    }
  }
  index.sort((a, b) => a[1].localeCompare(b[1]));
  // drug row: [slug, name, id of the strength it opens with]
  const groups = groupList.map((g) => [g.slug, g.name, g.default]);

  rmSync(join(OUT, 'p'), { recursive: true, force: true });
  rmSync(join(OUT, 'plans'), { recursive: true, force: true });
  mkdirSync(join(OUT, 'p'), { recursive: true });
  mkdirSync(join(OUT, 'plans'), { recursive: true });
  for (let i = 0; i < SHARDS; i++) writeFileSync(join(OUT, 'p', `${i}.json`), JSON.stringify(shards[i]));

  let planCount = 0;
  const states = [];
  if (partd) {
    for (const [st, ids] of Object.entries(partd.byState).sort()) {
      const list = ids.map((id) => partd.plans[id]).filter((p) => p && p.cost).map((p) => ({ id: p.id, name: p.name, org: p.org, f: p.f, premium: p.premium, deductible: p.deductible, snp: p.snp, cost: p.cost }));
      list.sort((a, b) => a.name.localeCompare(b.name));
      if (!list.length) continue;
      writeFileSync(join(OUT, 'plans', `${st}.json`), JSON.stringify(list));
      states.push(st);
      planCount += list.length;
    }
  }

  writeFileSync(join(OUT, 'index.json'), JSON.stringify({ v: 2, products: index, groups }));
  const urls = [`${SITE}/`, ...groups.map((g) => `${SITE}/drug/?drug=${g[0]}`)];
  writeFileSync(join(OUT, '..', 'sitemap.xml'), '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + urls.map((u) => `<url><loc>${u.replace(/&/g, '&amp;')}</loc></url>`).join('\n') + '\n</urlset>\n');
  const meta = {
    built: new Date().toISOString().slice(0, 10),
    shards: SHARDS,
    sources: {
      nadac: {
        name: 'NADAC (National Average Drug Acquisition Cost)',
        publisher: 'Centers for Medicare & Medicaid Services (data.medicaid.gov)',
        asOf: nadac.asOf,
        url: readManifestUrl('nadac') || 'https://data.medicaid.gov/',
        ndcs: nadac.rows.length,
      },
      rxnorm: { name: 'RxNorm, Current Prescribable Content', publisher: 'U.S. National Library of Medicine', release: readManifestUrl('rxnorm') || null },
      partd: partd ? { ...partd.source, plans: planCount, states } : null,
    },
    formularies: partd ? partd.formularies.length : 0,
    assumptions: ASSUMPTIONS,
    counts: { products: index.length, drugs: groups.length, withNadac: index.filter((r) => r[5] & 1).length, withPartD, unmappedNdcs: unmapped },
  };
  writeFileSync(join(OUT, 'meta.json'), JSON.stringify(meta, null, 1));
  console.log(`Wrote ${OUT}: ${index.length} products (${meta.counts.withNadac} with NADAC, ${withPartD} with Part D), ${planCount} plans in ${states.length} states; ${unmapped} NADAC NDCs not in RxNorm (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  return meta;
}

/**
 * The per-unit price a search result shows for a product: the generic NADAC; else the cheapest brand NADAC; else
 * the typical Medicare plan price for a 30-day fill (only when 5 or more plans price it, as on the drug page).
 * The page turns it into a fill price with the same functions as the drug page (site/js/core.mjs).
 */
function headlinePrice(d) {
  if (d.nadac) return d.nadac.perUnit;
  if (d.brandNadac) return d.brandNadac[0].perUnit;
  const pd = d.partd && (d.partd.g || d.partd.b);
  const row = pd && pd['30'];
  return row && row[3] >= 5 ? row[1] : null;
}

function readManifestUrl(key) {
  const path = join(ROOT, 'data/raw/manifest.json');
  if (!existsSync(path)) return null;
  const m = JSON.parse(readFileSync(path, 'utf8'));
  return m[key] ? m[key].url : null;
}

function titleCase(s) {
  return String(s || '').toLowerCase().replace(/(^|\s)([a-z])/g, (m, a, b) => a + b.toUpperCase());
}

if (import.meta.url === `file://${process.argv[1]}`) {
  build().catch((e) => { console.error(e); process.exit(1); });
}
