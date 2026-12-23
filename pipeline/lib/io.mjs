// Reading big files line by line, from disk or from inside a zip (via the system `unzip`, which macOS and
// GitHub's Ubuntu runners both have). No dependencies.
import { createReadStream } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

/** Lines of a text file. */
export async function* fileLines(path) {
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const line of rl) yield line;
}

/** Lines of one file inside a zip archive (the archive's only file when `inner` is omitted). */
export async function* zipLines(zipPath, inner) {
  const args = ['-p', zipPath];
  if (inner) args.push(inner);
  const child = spawn('unzip', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => (err += d));
  const done = new Promise((resolve) => child.on('close', resolve));
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  for await (const line of rl) yield line.replace(/\r$/, '');
  const code = await done;
  if (code !== 0) throw new Error(`unzip ${zipPath} failed (${code}): ${err.slice(0, 300)}`);
}

/** Split one CSV line, honouring double quotes ("a, b" stays one field; "" is a quote). */
export function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

/** "MM/DD/YYYY" -> "YYYY-MM-DD" (NADAC dates); anything else unchanged. */
export function isoDate(us) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(us || '');
  return m ? `${m[3]}-${m[1]}-${m[2]}` : us;
}
