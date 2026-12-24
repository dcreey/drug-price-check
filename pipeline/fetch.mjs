// Downloads the public sources into data/raw/ (never committed), only when a newer file is published.
//   NADAC   weekly   data.medicaid.gov catalog -> newest "NADAC (National Average Drug Acquisition Cost) YYYY" CSV
//   First Time NADAC Rates  weekly  (pinned dataset, small) -> data/raw/first-time.csv
//   NADAC history  only with --history: the pinned yearly datasets in NADAC_YEARS -> data/raw/history/YYYY.csv,
//                    for pipeline/history.mjs (the weekly build extends the stored history by itself)
//   RxNorm  monthly  nlm.nih.gov RxNorm files page -> newest "RxNorm_full_prescribe_MMDDYYYY.zip" (no license needed)
//   Part D  quarterly data.cms.gov catalog -> newest "Quarterly Prescription Drug Plan Formulary, Pharmacy Network,
//                    and Pricing Information" zip (about 2.5 GB). Only with --partd; skipped when
//                    data/derived/partd.json was already built from that file.
// One request at a time, a plain User-Agent, and nothing re-downloaded that hasn't changed.
//
// Usage: node pipeline/fetch.mjs [--partd] [--history]
// Prints "PARTD_NEW=1" when a new Part D quarter was downloaded (the workflow then runs pipeline/partd.mjs).
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, renameSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const RAW = join(ROOT, 'data/raw');
const MANIFEST = join(RAW, 'manifest.json');
const UA = 'drug-price-check/0.1 (open-source public data pipeline)';
const ALLOWED = new Set(['data.medicaid.gov', 'download.medicaid.gov', 'www.nlm.nih.gov', 'download.nlm.nih.gov', 'data.cms.gov']);

function checkHost(url) {
  const h = new URL(url).hostname;
  if (!ALLOWED.has(h)) throw new Error(`Refusing to download from ${h}: not one of the known public sources`);
}

async function getText(url) {
  checkHost(url);
  const r = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.text();
}

async function download(url, dest) {
  checkHost(url);
  const r = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  const tmp = dest + '.part';
  await pipeline(Readable.fromWeb(r.body), createWriteStream(tmp));
  renameSync(tmp, dest);
}

// data.medicaid.gov (DKAN) dataset identifiers, resolved through the metastore API to their CSV. Listed in SOURCES.md.
// The current year is found by title in the catalog (below), so a new year needs no code change; add it here when
// it becomes history.
export const NADAC_YEARS = {
  2023: '4a00010a-132b-4e4d-a611-543c9521280f',
  2024: '99315a95-37ac-4eee-946a-3c523b4c481e',
  2025: 'f38d0706-1239-442c-a3cc-40ef1b686ac0',
  2026: 'fbb83258-11c7-47f5-8b18-5f8e79f7e704',
};
export const FIRST_TIME_NADAC = 'e3af839d-8175-5be0-b94e-4a302ed7a035';

/** A data.medicaid.gov dataset's CSV, from its metastore entry. */
export async function datasetCsv(id) {
  const item = JSON.parse(await getText(`https://data.medicaid.gov/api/1/metastore/schemas/dataset/items/${id}`));
  const dist = (item.distribution || []).find((d) => /\.csv$/i.test(d.downloadURL || ''));
  if (!dist) throw new Error(`data.medicaid.gov dataset ${id} has no CSV`);
  return { id, title: item.title, url: dist.downloadURL, modified: item.modified };
}

/** Download a dataset's CSV unless the manifest says we already have that version. */
async function fetchDataset(m, key, id, dest) {
  const d = await datasetCsv(id);
  if (m[key] && m[key].url === d.url && m[key].modified === d.modified && existsSync(dest)) { console.log(`${d.title} unchanged`); return; }
  console.log(`Downloading ${d.title}: ${d.url}`);
  await download(d.url, dest);
  m[key] = { ...d, fetched: new Date().toISOString() };
  writeManifest(m);
}

const readManifest = () => (existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : {});
const writeManifest = (m) => writeFileSync(MANIFEST, JSON.stringify(m, null, 1));

export async function latestNadac() {
  const s = JSON.parse(await getText('https://data.medicaid.gov/api/1/search?fulltext=NADAC%20National%20Average%20Drug%20Acquisition%20Cost&page-size=50'));
  const items = Array.isArray(s.results) ? s.results : Object.values(s.results || {});
  const years = items
    .map((x) => ({ id: x.identifier, m: /^NADAC \(National Average Drug Acquisition Cost\) (\d{4})$/.exec(x.title || '') }))
    .filter((x) => x.m)
    .sort((a, b) => b.m[1] - a.m[1]);
  if (!years.length) throw new Error('No NADAC dataset found in the data.medicaid.gov catalog');
  const item = JSON.parse(await getText(`https://data.medicaid.gov/api/1/metastore/schemas/dataset/items/${years[0].id}`));
  const dist = (item.distribution || []).find((d) => /\.csv$/i.test(d.downloadURL || ''));
  if (!dist) throw new Error('NADAC dataset has no CSV');
  return { url: dist.downloadURL, year: years[0].m[1], modified: item.modified };
}

export async function latestRxNorm() {
  const html = await getText('https://www.nlm.nih.gov/research/umls/rxnorm/docs/rxnormfiles.html');
  const links = [...html.matchAll(/https:\/\/download\.nlm\.nih\.gov\/rxnorm\/RxNorm_full_prescribe_(\d{2})(\d{2})(\d{4})\.zip/g)]
    .map((m) => ({ url: m[0], date: `${m[3]}-${m[1]}-${m[2]}` }))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  if (!links.length) throw new Error('No RxNorm prescribable release found');
  return links[0];
}

export async function latestPartD() {
  const catalog = JSON.parse(await getText('https://data.cms.gov/data.json'));
  const prefix = 'Quarterly Prescription Drug Plan Formulary, Pharmacy Network, and Pricing Information : ';
  const found = [];
  for (const d of catalog.dataset || []) {
    if (!d.title || !d.title.startsWith(prefix)) continue;
    for (const dist of d.distribution || []) {
      if (/\.zip$/i.test(dist.downloadURL || '')) {
        const t = (dist.temporal && dist.temporal[0]) || {};
        found.push({ url: dist.downloadURL, label: d.title.slice(prefix.length), period: t.startDate ? `${t.startDate} to ${t.endDate}` : null });
      }
    }
  }
  found.sort((a, b) => (a.label < b.label ? 1 : -1));
  if (!found.length) throw new Error('No Part D quarterly file found in the data.cms.gov catalog');
  return found[0];
}

async function main() {
  mkdirSync(RAW, { recursive: true });
  const m = readManifest();
  const wantPartD = process.argv.includes('--partd');

  const n = await latestNadac();
  if (m.nadac && m.nadac.url === n.url && m.nadac.modified === n.modified && existsSync(join(RAW, 'nadac.csv'))) console.log(`NADAC unchanged (${n.url})`);
  else {
    console.log(`Downloading NADAC ${n.year}: ${n.url}`);
    await download(n.url, join(RAW, 'nadac.csv'));
    m.nadac = { ...n, fetched: new Date().toISOString() };
    writeManifest(m);
  }

  await fetchDataset(m, 'firstTime', FIRST_TIME_NADAC, join(RAW, 'first-time.csv'));
  if (process.argv.includes('--history')) {
    mkdirSync(join(RAW, 'history'), { recursive: true });
    for (const [year, id] of Object.entries(NADAC_YEARS)) {
      if (+year >= +n.year) continue; // the current year is data/raw/nadac.csv
      await fetchDataset(m, `nadac${year}`, id, join(RAW, 'history', `${year}.csv`));
    }
  }

  const rx = await latestRxNorm();
  if (m.rxnorm && m.rxnorm.url === rx.url && existsSync(join(RAW, 'rxnorm/rrf/RXNCONSO.RRF'))) console.log(`RxNorm unchanged (${rx.url})`);
  else {
    console.log(`Downloading RxNorm ${rx.date}: ${rx.url}`);
    const zip = join(RAW, 'rxnorm.zip');
    await download(rx.url, zip);
    rmSync(join(RAW, 'rxnorm'), { recursive: true, force: true });
    execFileSync('unzip', ['-q', '-o', zip, 'rrf/RXNCONSO.RRF', 'rrf/RXNSAT.RRF', 'rrf/RXNREL.RRF', '-d', join(RAW, 'rxnorm')]);
    rmSync(zip);
    m.rxnorm = { ...rx, fetched: new Date().toISOString() };
    writeManifest(m);
  }

  if (wantPartD) {
    const p = await latestPartD();
    const derived = join(ROOT, 'data/derived/partd.json');
    const built = existsSync(derived) ? JSON.parse(readFileSync(derived, 'utf8')).source : null;
    if (built && built.url === p.url) console.log(`Part D unchanged: data/derived/partd.json is from ${p.url}`);
    else {
      console.log(`Downloading Part D ${p.label} (about 2.5 GB): ${p.url}`);
      const dir = join(RAW, 'spuf');
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const file = p.url.split('/').pop();
      const zip = join(RAW, file);
      await download(p.url, zip);
      // Only the inner archives the pipeline reads; the pharmacy network files (2 GB) stay zipped and are skipped.
      for (const inner of ['pricing file*', 'basic drugs formulary file*', 'beneficiary cost file*', 'plan information*', 'geographic locator file*']) {
        execFileSync('unzip', ['-q', '-o', zip, inner, '-d', dir]);
      }
      rmSync(zip);
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ url: p.url, file, period: p.period, label: p.label }));
      m.partd = { ...p, fetched: new Date().toISOString() };
      writeManifest(m);
      console.log('PARTD_NEW=1');
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e.message || e); process.exit(1); });
}
