// Checks a freshly built site/data before it is proposed: fixed shapes, sane counts and prices, and limits on how
// much can change in one week. The weekly workflow runs this version (from main) on the files the reading job
// produced, so a broken source or a broken pipeline can't slip nonsense onto the site.
//
// Usage: node pipeline/validate.mjs --dir <folder with site/data and data/derived> [--previous <repo root>]
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? a.concat([[v.slice(2), all[i + 1]]]) : a), []));
const ROOT = new URL('..', import.meta.url).pathname;
const DIR = args.dir || ROOT;
const PREV = args.previous || ROOT;
const errors = [];
const fail = (m) => errors.push(m);

function load(base, rel) {
  const p = join(base, rel);
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, 'utf8'));
}

const SAFE_ID = /^(\d{1,9}|n[a-z0-9-]{1,120})$/;
const meta = load(DIR, 'site/data/meta.json');
const index = load(DIR, 'site/data/index.json');
if (!meta || !index) {
  console.error('Missing site/data/meta.json or index.json');
  process.exit(1);
}

// Shapes
if (!/^\d{4}-\d{2}-\d{2}$/.test(meta.sources?.nadac?.asOf || '')) fail('meta.sources.nadac.asOf is not a date');
if (meta.shards !== 64) fail('meta.shards should be 64');
if (!Array.isArray(index.products)) fail('index.products is not an array');
const ids = new Set();
for (const row of index.products || []) {
  if (!Array.isArray(row) || row.length !== 6) { fail(`bad index row ${JSON.stringify(row).slice(0, 80)}`); continue; }
  const [id, name, ing, brands, extra, flags] = row;
  if (!SAFE_ID.test(id)) fail(`bad id ${id}`);
  for (const s of [name, ing, brands, extra]) if (typeof s !== 'string' || s.length > 2000 || /[<>]/.test(s)) fail(`bad text in ${id}`);
  if (!Number.isInteger(flags) || flags < 0 || flags > 15) fail(`bad flags in ${id}`);
  ids.add(id);
}

// Files: only the expected names, and not too big.
const pDir = join(DIR, 'site/data/p');
const pFiles = readdirSync(pDir);
if (pFiles.length !== 64 || pFiles.some((f) => !/^\d{1,2}\.json$/.test(f))) fail('site/data/p should hold exactly 0.json..63.json');
let priced = 0;
for (const f of pFiles) {
  if (statSync(join(pDir, f)).size > 1_000_000) fail(`${f} is over 1 MB`);
  const shard = JSON.parse(readFileSync(join(pDir, f), 'utf8'));
  for (const [id, d] of Object.entries(shard)) {
    if (!ids.has(id)) fail(`details for ${id} not in index`);
    if (d.nadac) {
      priced++;
      const v = d.nadac.perUnit;
      if (!(v > 0 && v < 100000)) fail(`${id}: NADAC per unit ${v} out of range`);
    }
  }
}
const planDir = join(DIR, 'site/data/plans');
if (existsSync(planDir)) for (const f of readdirSync(planDir)) if (!/^[A-Z]{2}\.json$/.test(f)) fail(`unexpected plan file ${f}`);

// Counts and change limits against what's on main now.
if (index.products.length < 3000) fail(`only ${index.products.length} products`);
if (priced < 2500) fail(`only ${priced} products with a NADAC price`);
const prevMeta = load(PREV, 'site/data/meta.json');
if (prevMeta && PREV !== DIR) {
  const was = prevMeta.counts?.withNadac || 0;
  if (was && priced < was * 0.9) fail(`NADAC-priced products fell from ${was} to ${priced} (more than 10%)`);
  if (meta.sources.nadac.asOf < prevMeta.sources.nadac.asOf) fail(`NADAC week went backwards: ${prevMeta.sources.nadac.asOf} -> ${meta.sources.nadac.asOf}`);
}

if (errors.length) {
  console.error(`Data check failed (${errors.length}):\n` + errors.slice(0, 50).join('\n'));
  process.exit(1);
}
console.log(`Data check passed: ${index.products.length} products, ${priced} with NADAC, week of ${meta.sources.nadac.asOf}.`);
