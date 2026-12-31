// Validate freshly built site/data/* and data/derived/nadac-history.json before publishing.
// Usage: node pipeline/validate.mjs --dir <folder> [--previous <repo root>]
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, readJson } from './lib/io.mjs';

const args = parseArgs();
const ROOT = new URL('..', import.meta.url).pathname;
const DIR = args.dir || ROOT, PREV = args.previous || ROOT;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_ID = /^(\d{1,9}|n[a-z0-9-]{1,120})$/;
const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,119}$/;
const errors = [];
const fail = (m) => errors.push(m);
const load = (base, rel) => readJson(join(base, rel));

const meta = load(DIR, 'site/data/meta.json'), index = load(DIR, 'site/data/index.json');
if (!meta || !index) { console.error('Missing site/data/meta.json or index.json'); process.exit(1); }

function checkIndex() {
  if (!ISO_DATE.test(meta.sources?.nadac?.asOf || '')) fail('meta.sources.nadac.asOf is not a date');
  if (meta.shards !== 64) fail('meta.shards should be 64');
  if (!Array.isArray(index.products)) fail('index.products is not an array');
  const ids = new Set(), groups = Array.isArray(index.groups) ? index.groups : [];
  if (index.v !== 2 || !groups.length) fail('index.json should be v2 with a groups list');
  const members = groups.map(() => []);
  for (const row of index.products || []) {
    if (!Array.isArray(row) || row.length !== 10) { fail(`bad index row ${JSON.stringify(row).slice(0, 80)}`); continue; }
    const [id, name, ing, brands, extra, flags, g, strength, unit, perUnit] = row;
    if (!SAFE_ID.test(id)) fail(`bad id ${id}`);
    for (const s of [name, ing, brands, extra, strength]) if (typeof s !== 'string' || s.length > 2000 || /[<>]/.test(s)) fail(`bad text in ${id}`);
    if (!Number.isInteger(flags) || flags < 0 || flags > 15) fail(`bad flags in ${id}`);
    if (!Number.isInteger(g) || g < 0 || g >= groups.length) fail(`bad drug for ${id}`);
    if (!['', 'EA', 'ML', 'GM'].includes(unit)) fail(`bad unit ${unit} in ${id}`);
    if (perUnit !== null && !(typeof perUnit === 'number' && perUnit >= 0 && perUnit < 100000)) fail(`bad price in ${id}`);
    ids.add(id);
    if (members[g]) members[g].push(row);
  }
  const slugs = new Set();
  groups.forEach((row, i) => {
    if (!Array.isArray(row) || row.length !== 3) { fail(`bad drug row ${JSON.stringify(row).slice(0, 80)}`); return; }
    const [slug, name, def] = row;
    if (!SAFE_SLUG.test(slug) || slugs.has(slug)) fail(`bad or repeated drug address ${slug}`);
    slugs.add(slug);
    if (typeof name !== 'string' || /[<>]/.test(name) || name.length > 2000) fail(`bad drug name ${slug}`);
    if (!members[i].length) fail(`drug ${slug} has no strengths`);
    if (!members[i].some((r) => r[0] === def)) fail(`drug ${slug} opens at ${def}, not one of its strengths`);
    if (new Set(members[i].map((r) => r[7])).size !== members[i].length) fail(`two strengths of ${slug} read the same`);
  });
  return { ids, groups, members };
}

function checkShards(ids) {
  const pDir = join(DIR, 'site/data/p'), pFiles = readdirSync(pDir);
  if (pFiles.length !== 64 || pFiles.some((f) => !/^\d{1,2}\.json$/.test(f))) fail('site/data/p should hold exactly 0.json..63.json');
  let priced = 0;
  for (const f of pFiles) {
    if (statSync(join(pDir, f)).size > 1_000_000) fail(`${f} is over 1 MB`);
    for (const [id, d] of Object.entries(readJson(join(pDir, f)))) {
      if (!ids.has(id)) fail(`details for ${id} not in index`);
      if (d.nadac) { priced++; if (!(d.nadac.perUnit > 0 && d.nadac.perUnit < 100000)) fail(`${id}: NADAC per unit ${d.nadac.perUnit} out of range`); }
    }
  }
  const planDir = join(DIR, 'site/data/plans');
  if (existsSync(planDir)) for (const f of readdirSync(planDir)) if (!/^[A-Z]{2}\.json$/.test(f)) fail(`unexpected plan file ${f}`);
  return priced;
}

function checkHistory(groups, members) {
  const hDir = join(DIR, 'site/data/h'), slugIndex = new Map(groups.map((row, i) => [row?.[0], i])), histMeta = meta.sources?.nadacHistory;
  if (!existsSync(hDir) || !histMeta) { fail('missing site/data/h or meta.sources.nadacHistory'); return; }
  if (!ISO_DATE.test(histMeta.from || '') || histMeta.to !== meta.sources.nadac.asOf) fail(`history should end at this NADAC week (${histMeta.to})`);
  let total = 0, histFiles = 0;
  for (const f of readdirSync(hDir)) {
    const m = /^([a-z0-9][a-z0-9-]{0,119})\.json$/.exec(f);
    if (!m || !slugIndex.has(m[1])) { fail(`unexpected history file ${f}`); continue; }
    const size = statSync(join(hDir, f)).size;
    total += size; histFiles++;
    if (size > 60_000) fail(`history ${f} is ${size} bytes`);
    const own = new Set(members[slugIndex.get(m[1])].map((r) => r[0]));
    for (const [id, rec] of Object.entries(readJson(join(hDir, f)))) {
      if (!own.has(id)) { fail(`history ${f} holds ${id}, not one of its strengths`); continue; }
      const pts = rec?.p;
      if (!Array.isArray(pts) || !pts.length) { fail(`history ${f} ${id}: no points`); continue; }
      let prev = '';
      for (const pt of pts) {
        if (!Array.isArray(pt) || pt.length !== 2 || !ISO_DATE.test(pt[0]) || pt[0] <= prev || pt[0] < histMeta.from || pt[0] > histMeta.to
          || !(pt[1] === null || (typeof pt[1] === 'number' && pt[1] > 0 && pt[1] < 100000))) { fail(`history ${f} ${id}: bad point ${JSON.stringify(pt)}`); break; }
        prev = pt[0];
      }
      if (rec.n != null && !ISO_DATE.test(rec.n)) fail(`history ${f} ${id}: bad first-priced date`);
    }
  }
  if (total > 6_000_000) fail(`price history is ${(total / 1e6).toFixed(1)} MB (limit 6 MB)`);
  if (histFiles < 1500) fail(`only ${histFiles} drugs have price history`);
  // Guard stored history against silent truncation (e.g. a lost file dropping 3 years to 1).
  const stored = load(DIR, 'data/derived/nadac-history.json');
  if (!stored || !Array.isArray(stored.weeks)) { fail('missing data/derived/nadac-history.json'); return; }
  if (stored.weeks.length < 150) fail(`stored history has only ${stored.weeks.length} weeks`);
  if (stored.weeks[0] !== histMeta.from || stored.weeks.at(-1) !== histMeta.to) fail('stored history and meta.sources.nadacHistory disagree');
  const prevStored = PREV !== DIR ? load(PREV, 'data/derived/nadac-history.json') : null;
  if (prevStored?.weeks.length) {
    if ((Date.parse(stored.weeks[0]) - Date.parse(prevStored.weeks[0])) / 86400000 > 100) fail(`stored history now starts ${stored.weeks[0]}, more than a quarter after ${prevStored.weeks[0]}`);
    if (stored.weeks.length < prevStored.weeks.length - 14) fail(`stored history fell from ${prevStored.weeks.length} to ${stored.weeks.length} weeks`);
  }
}

function checkSitemap(groups) {
  const smPath = join(DIR, 'site/sitemap.xml');
  if (!existsSync(smPath)) { fail('missing site/sitemap.xml'); return; }
  const sm = readFileSync(smPath, 'utf8');
  const locs = [...sm.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
  if (locs.length !== groups.length + 2) fail(`sitemap lists ${locs.length} addresses, expected ${groups.length + 2}`);
  for (const l of locs) if (!/^https:\/\/drug-prices\.usefulailab\.org\/(drug\/\?drug=[a-z0-9-]+|plans\/)?$/.test(l)) { fail(`unexpected sitemap address ${l}`); break; }
  const mods = [...sm.matchAll(/<lastmod>([^<]*)<\/lastmod>/g)].map((m) => m[1]);
  if (mods.length !== locs.length || mods.some((d) => !ISO_DATE.test(d) || d > meta.built)) fail('every sitemap address needs a <lastmod> date, not after the build');
}

function checkCounts(groups, priced) {
  if (index.products.length < 3000) fail(`only ${index.products.length} products`);
  if (groups.length < 2000) fail(`only ${groups.length} drugs`);
  if (priced < 2500) fail(`only ${priced} products with a NADAC price`);
  const prevMeta = PREV !== DIR ? load(PREV, 'site/data/meta.json') : null;
  if (prevMeta) {
    const was = prevMeta.counts?.withNadac || 0;
    if (was && priced < was * 0.9) fail(`NADAC-priced products fell from ${was} to ${priced} (more than 10%)`);
    if (meta.sources.nadac.asOf < prevMeta.sources.nadac.asOf) fail(`NADAC week went backwards: ${prevMeta.sources.nadac.asOf} -> ${meta.sources.nadac.asOf}`);
  }
}

const { ids, groups, members } = checkIndex();
const priced = checkShards(ids);
checkHistory(groups, members);
checkSitemap(groups);
checkCounts(groups, priced);

if (errors.length) { console.error(`Data check failed (${errors.length}):\n` + errors.slice(0, 50).join('\n')); process.exit(1); }
console.log(`Data check passed: ${index.products.length} products in ${groups.length} drugs, ${priced} with NADAC, week of ${meta.sources.nadac.asOf}.`);
