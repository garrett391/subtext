/**
 * Small shared helpers for the embeddings pipeline: where things live, how
 * flags are read, how progress is shown, and a polite fetch.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const CACHE = resolve(ROOT, '.cache/embeddings');
export const MODEL_CACHE = resolve(ROOT, '.cache/models');
export const PUBLIC_OUT = resolve(ROOT, 'public/embeddings');

// A generic client name. Nothing that identifies whoever runs the script.
export const USER_AGENT = 'book-map-embeddings/1.0';

export const sha1 = (text) => createHash('sha1').update(text).digest();
export const sha256Hex = (buffer) => createHash('sha256').update(buffer).digest('hex');

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function readJson(path, fallback = null) {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return fallback;
  }
}

/** Write through a temp file so an interrupted run never leaves half a file. */
export function writeFileAtomic(path, data) {
  ensureDir(dirname(path));
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isTTY = process.stderr.isTTY;
let lastProgress = 0;
/** One progress line, redrawn in place on a terminal and throttled otherwise. */
export function progress(label, done, total, extra = '') {
  const now = Date.now();
  const final = done >= total;
  if (!final && now - lastProgress < (isTTY ? 200 : 5000)) return;
  lastProgress = now;
  const pct = total ? ((100 * done) / total).toFixed(1) : '100';
  const line = `  ${label}: ${done}/${total} (${pct}%)${extra ? ` ${extra}` : ''}`;
  if (isTTY) process.stderr.write(`\r${line}\x1b[K${final ? '\n' : ''}`);
  else process.stderr.write(`${line}\n`);
}

export const log = (...args) => console.log(...args);

export function seconds(ms) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

/**
 * Fetch with a long timeout and patient retries. Open Library's search can
 * take a minute under load, and 429 or 5xx means "try again later", not "no".
 */
export async function politeFetch(url, { timeout = 90000, tries = 6, as = 'json' } = {}) {
  let wait = 5000;
  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: as === 'json' ? 'application/json' : '*/*' },
        signal: controller.signal,
      });
      if (response.ok) {
        return as === 'json' ? await response.json() : Buffer.from(await response.arrayBuffer());
      }
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= tries) throw new Error(`HTTP ${response.status} for ${url}`);
      const after = Number(response.headers.get('retry-after'));
      if (after > 0) wait = Math.max(wait, after * 1000);
      console.warn(`  HTTP ${response.status}; retrying in ${Math.round(wait / 1000)} s`);
    } catch (error) {
      if (attempt >= tries || /^HTTP \d/.test(error.message)) throw error;
      console.warn(`  ${error.name === 'AbortError' ? 'timed out' : error.message}; retrying in ${Math.round(wait / 1000)} s`);
    } finally {
      clearTimeout(timer);
    }
    await sleep(wait);
    wait = Math.min(wait * 2, 120000);
  }
}

/** --flag value / --flag=value / --switch. Unknown flags are an error. */
export function parseArgs(argv, spec) {
  const out = {};
  for (const [name, def] of Object.entries(spec)) out[name] = def.default;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      out.help = true;
      continue;
    }
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (!match || !(match[1] in spec)) throw new Error(`Unknown argument: ${arg}`);
    const [, name, inline] = match;
    const def = spec[name];
    if (def.type === 'boolean') {
      out[name] = inline == null ? true : !/^(0|false|no)$/i.test(inline);
      continue;
    }
    const raw = inline ?? argv[++i];
    if (raw == null) throw new Error(`--${name} needs a value`);
    if (def.type === 'number') {
      const n = Number(raw);
      if (!Number.isFinite(n)) throw new Error(`--${name} needs a number, got ${raw}`);
      out[name] = n;
    } else out[name] = raw;
  }
  return out;
}
