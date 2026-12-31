// Streaming file/zip line readers, CSV parser, and shared pipeline helpers.
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export const readJson = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null);

export async function* fileLines(path) {
  for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) yield line;
}

export async function* zipLines(zipPath, inner) {
  const child = spawn('unzip', inner ? ['-p', zipPath, inner] : ['-p', zipPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => (err += d));
  const done = new Promise((resolve) => child.on('close', resolve));
  for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) yield line.replace(/\r$/, '');
  const code = await done;
  if (code !== 0) throw new Error(`unzip ${zipPath} failed (${code}): ${err.slice(0, 300)}`);
}

export function parseCsvLine(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

export function isoDate(us) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(us || '');
  return m ? `${m[3]}-${m[1]}-${m[2]}` : us;
}

export function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1];
  return out;
}
