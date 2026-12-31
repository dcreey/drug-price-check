// Download public sources (NADAC, First Time NADAC, RxNorm, optional Part D/history) into data/raw/.
// Usage: node pipeline/fetch.mjs [--partd] [--history]
import { createWriteStream, existsSync, mkdirSync, writeFileSync, rmSync, renameSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { readJson } from './lib/io.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const RAW = join(ROOT, 'data/raw');
const MANIFEST = join(RAW, 'manifest.json');
const UA = 'drug-price-check/0.1 (open-source public data pipeline)';
const ALLOWED = new Set(['data.medicaid.gov', 'download.medicaid.gov', 'www.nlm.nih.gov', 'download.nlm.nih.gov', 'data.cms.gov']);

export const NADAC_YEARS = {
  2023: '4a00010a-132b-4e4d-a611-543c9521280f', 2024: '99315a95-37ac-4eee-946a-3c523b4c481e',
  2025: 'f38d0706-1239-442c-a3cc-40ef1b686ac0', 2026: 'fbb83258-11c7-47f5-8b18-5f8e79f7e704',
};
export const FIRST_TIME_NADAC = 'e3af839d-8175-5be0-b94e-4a302ed7a035';

function checkHost(url) {
  const h = new URL(url).hostname;
  if (!ALLOWED.has(h)) throw new Error(`Refusing to download from ${h}: not one of the known public sources`);
}

async function fetchChecked(url) {
  checkHost(url);
  const r = await fetch(url, { headers: { 'User-Agent': UA } });
  if (r.url) checkHost(r.url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r;
}

const getText = async (url) => (await fetchChecked(url)).text();

async function download(url, dest) {
  const r = await fetchChecked(url);
  const tmp = dest + '.part';
  await pipeline(Readable.fromWeb(r.body), createWriteStream(tmp));
  renameSync(tmp, dest);
}

const writeManifest = (m) => writeFileSync(MANIFEST, JSON.stringify(m, null, 1));
const saveEntry = (m, key, info) => { m[key] = { ...info, fetched: new Date().toISOString() }; writeManifest(m); };

export async function datasetCsv(id) {
  const item = JSON.parse(await getText(`https://data.medicaid.gov/api/1/metastore/schemas/dataset/items/${id}`));
  const dist = (item.distribution || []).find((d) => /\.csv$/i.test(d.downloadURL || ''));
  if (!dist) throw new Error(`data.medicaid.gov dataset ${id} has no CSV`);
  return { id, title: item.title, url: dist.downloadURL, modified: item.modified };
}

async function fetchDataset(m, key, id, dest) {
  const d = await datasetCsv(id);
  if (m[key]?.url === d.url && m[key]?.modified === d.modified && existsSync(dest)) { console.log(`${d.title} unchanged`); return; }
  console.log(`Downloading ${d.title}: ${d.url}`);
  await download(d.url, dest);
  saveEntry(m, key, d);
}

export async function latestNadac() {
  const s = JSON.parse(await getText('https://data.medicaid.gov/api/1/search?fulltext=NADAC%20National%20Average%20Drug%20Acquisition%20Cost&page-size=50'));
  const items = Array.isArray(s.results) ? s.results : Object.values(s.results || {});
  const years = items.map((x) => ({ id: x.identifier, m: /^NADAC \(National Average Drug Acquisition Cost\) (\d{4})$/.exec(x.title || '') }))
    .filter((x) => x.m).sort((a, b) => b.m[1] - a.m[1]);
  if (!years.length) throw new Error('No NADAC dataset found in the data.medicaid.gov catalog');
  const d = await datasetCsv(years[0].id);
  return { url: d.url, year: years[0].m[1], modified: d.modified };
}

export async function latestRxNorm() {
  const html = await getText('https://www.nlm.nih.gov/research/umls/rxnorm/docs/rxnormfiles.html');
  const links = [...html.matchAll(/https:\/\/download\.nlm\.nih\.gov\/rxnorm\/RxNorm_full_prescribe_(\d{2})(\d{2})(\d{4})\.zip/g)]
    .map((m) => ({ url: m[0], date: `${m[3]}-${m[1]}-${m[2]}` })).sort((a, b) => (a.date < b.date ? 1 : -1));
  if (!links.length) throw new Error('No RxNorm prescribable release found');
  return links[0];
}

export async function latestPartD() {
  const catalog = JSON.parse(await getText('https://data.cms.gov/data.json'));
  const prefix = 'Quarterly Prescription Drug Plan Formulary, Pharmacy Network, and Pricing Information : ';
  const found = (catalog.dataset || []).filter((d) => d.title?.startsWith(prefix)).flatMap((d) =>
    (d.distribution || []).filter((dist) => /\.zip$/i.test(dist.downloadURL || '')).map((dist) => {
      const t = dist.temporal?.[0] || {};
      return { url: dist.downloadURL, label: d.title.slice(prefix.length), period: t.startDate ? `${t.startDate} to ${t.endDate}` : null };
    })).sort((a, b) => (a.label < b.label ? 1 : -1));
  if (!found.length) throw new Error('No Part D quarterly file found in the data.cms.gov catalog');
  return found[0];
}

async function main() {
  mkdirSync(RAW, { recursive: true });
  const m = readJson(MANIFEST) || {};
  const n = await latestNadac();
  if (m.nadac?.url === n.url && m.nadac?.modified === n.modified && existsSync(join(RAW, 'nadac.csv'))) console.log(`NADAC unchanged (${n.url})`);
  else { console.log(`Downloading NADAC ${n.year}: ${n.url}`); await download(n.url, join(RAW, 'nadac.csv')); saveEntry(m, 'nadac', n); }

  await fetchDataset(m, 'firstTime', FIRST_TIME_NADAC, join(RAW, 'first-time.csv'));
  if (process.argv.includes('--history')) {
    mkdirSync(join(RAW, 'history'), { recursive: true });
    for (const [year, id] of Object.entries(NADAC_YEARS)) {
      if (+year < +n.year) await fetchDataset(m, `nadac${year}`, id, join(RAW, 'history', `${year}.csv`));
    }
  }

  const rx = await latestRxNorm();
  if (m.rxnorm?.url === rx.url && existsSync(join(RAW, 'rxnorm/rrf/RXNCONSO.RRF'))) console.log(`RxNorm unchanged (${rx.url})`);
  else {
    console.log(`Downloading RxNorm ${rx.date}: ${rx.url}`);
    const zip = join(RAW, 'rxnorm.zip');
    await download(rx.url, zip);
    rmSync(join(RAW, 'rxnorm'), { recursive: true, force: true });
    execFileSync('unzip', ['-q', '-o', zip, 'rrf/RXNCONSO.RRF', 'rrf/RXNSAT.RRF', 'rrf/RXNREL.RRF', '-d', join(RAW, 'rxnorm')]);
    rmSync(zip);
    saveEntry(m, 'rxnorm', rx);
  }

  if (process.argv.includes('--partd')) {
    const p = await latestPartD();
    const built = readJson(join(ROOT, 'data/derived/partd.json'))?.source;
    if (built?.url === p.url) { console.log(`Part D unchanged: data/derived/partd.json is from ${p.url}`); return; }
    console.log(`Downloading Part D ${p.label} (about 2.5 GB): ${p.url}`);
    const dir = join(RAW, 'spuf'), file = p.url.split('/').pop(), zip = join(RAW, file);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    await download(p.url, zip);
    // Extract only needed inner archives; skip the ~2 GB pharmacy network files.
    for (const inner of ['pricing file*', 'basic drugs formulary file*', 'beneficiary cost file*', 'plan information*', 'geographic locator file*']) {
      execFileSync('unzip', ['-q', '-o', zip, inner, '-d', dir]);
    }
    rmSync(zip);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ url: p.url, file, period: p.period, label: p.label }));
    saveEntry(m, 'partd', p);
    console.log('PARTD_NEW=1');
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message || e); process.exit(1); });
