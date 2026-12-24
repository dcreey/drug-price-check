// NADAC price history -> data/derived/nadac-history.json (committed, like partd.json), the weekly price of every
// product for the last ~3 years (pipeline/lib/history.mjs). The weekly build (pipeline/build.mjs) adds the weeks of
// the current year's file by itself, so this script is only needed to fill in earlier years, once or after a reset:
//
//   node pipeline/fetch.mjs --history     # the yearly NADAC files for the last 3 years into data/raw/history/
//   node pipeline/history.mjs             # reads them (and data/raw/nadac.csv), merges into the stored history
//
// Usage: node pipeline/history.mjs [--rxnorm data/raw/rxnorm/rrf] [files.csv ...]
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileLines, parseCsvLine, isoDate } from './lib/io.mjs';
import { loadRxNorm } from './lib/rxnorm.mjs';
import { readNadacWeeks, keyOfRow, weeklyMedians, mergeHistory, cutoffFor } from './lib/history.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
export const HISTORY_FILE = join(ROOT, 'data/derived/nadac-history.json');

export function loadHistory(path = HISTORY_FILE) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { weeks: [], products: {} };
}

export function saveHistory(h, path = HISTORY_FILE) {
  // One product per line, so a weekly diff shows which products changed.
  const lines = Object.entries(h.products).map(([id, v]) => `${JSON.stringify(id)}:${JSON.stringify(v)}`);
  writeFileSync(path, `{"weeks":${JSON.stringify(h.weeks)},\n"products":{\n${lines.join(',\n')}\n}}\n`);
}

/** Read yearly NADAC files one at a time and merge their weeks into the stored history. */
export async function addFiles(history, files, rx) {
  const key = keyOfRow(rx);
  let h = history;
  for (const f of files) {
    const weeks = await readNadacWeeks(f, { fileLines, parseCsvLine, isoDate });
    const dates = [...weeks.keys()].sort();
    const latest = [...new Set([...h.weeks, ...dates])].sort().pop();
    h = mergeHistory(h, dates, weeklyMedians(weeks, key), cutoffFor(latest));
    console.log(`${f}: ${dates.length} weeks (${dates[0]} to ${dates.at(-1)}); history now ${h.weeks.length} weeks, ${Object.keys(h.products).length} products`);
  }
  return h;
}

async function main() {
  const args = process.argv.slice(2);
  const rxAt = args.indexOf('--rxnorm');
  const rxDir = rxAt >= 0 ? args.splice(rxAt, 2)[1] : join(ROOT, 'data/raw/rxnorm/rrf');
  let files = args;
  if (!files.length) {
    const dir = join(ROOT, 'data/raw/history');
    files = (existsSync(dir) ? readdirSync(dir).filter((f) => /^\d{4}\.csv$/.test(f)).sort().map((f) => join(dir, f)) : []);
    if (existsSync(join(ROOT, 'data/raw/nadac.csv'))) files.push(join(ROOT, 'data/raw/nadac.csv'));
  }
  if (!files.length) throw new Error('No NADAC files: run node pipeline/fetch.mjs --history first');
  const rx = await loadRxNorm(rxDir);
  const h = await addFiles(loadHistory(), files, rx);
  saveHistory(h);
  console.log(`Wrote ${HISTORY_FILE}: ${h.weeks.length} weeks from ${h.weeks[0]}, ${Object.keys(h.products).length} products`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
