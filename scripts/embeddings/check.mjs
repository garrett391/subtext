#!/usr/bin/env node
/**
 * Reads a built database back through the file contract alone and checks it.
 *
 *   node scripts/embeddings/check.mjs [--dir public/embeddings] [--works .cache/embeddings/works.jsonl] [--random 3]
 *
 * Checks: the manifest is complete and consistent; lookup.bin is sorted and
 * reaches every row of every shard exactly once; every neighbour key resolves;
 * vectors are scaled as promised; calibration can be reproduced.
 *
 * If the build's works.jsonl is around, also: similarities run best first
 * once undescribed neighbours are demoted the way neighbours.mjs ranks them;
 * no list names one book twice (one title and an author's surname, or one
 * title and near-identical cards, the rule neighbours.mjs applies). If the
 * vector cache is around too, the stored similarities are re-derived as
 * centred full-precision cosines and must match to the byte's rounding.
 *
 * Then prints the top neighbours of a few famous books and a few random ones,
 * with titles, so a person can judge them. A "·" marks an undescribed card.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CACHE, PUBLIC_OUT, parseArgs } from './util.mjs';
import { rng, contentHash } from './pack.mjs';
import { centre, normTitle, surnameOf, SAME_TITLE_COSINE, UNDESCRIBED_FACTOR } from './neighbours.mjs';
import { cachedVectors } from './embed.mjs';

const args = parseArgs(process.argv.slice(2), {
  dir: { type: 'string', default: PUBLIC_OUT },
  works: { type: 'string', default: join(CACHE, 'works.jsonl') },
  show: { type: 'number', default: 8 },
  random: { type: 'number', default: 3 },
});
const dir = resolve(args.dir);
const problems = [];
const fail = (message) => problems.push(message);

// --- manifest
const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
for (const field of ['format', 'version', 'model', 'dims', 'pca', 'rows', 'shards', 'neighbours', 'rowBytes', 'corpus', 'card', 'calibration']) {
  if (manifest[field] == null) fail(`manifest has no ${field}`);
}
for (const field of ['name', 'source', 'sha256', 'licence', 'dims']) if (manifest.model?.[field] == null) fail(`manifest.model has no ${field}`);
if (manifest.format !== 1) fail(`unknown format ${manifest.format}`);
if (!/^\d{4}-\d{2}-\d{2}\.[0-9a-f]{8}$/.test(manifest.version)) fail(`version ${manifest.version} is not a date and a content hash`);
else if (manifest.version.split('.')[1] !== contentHash(dir, manifest.shards)) fail(`version ${manifest.version} doesn't match the files' hash`);
const D = manifest.dims;
const K = manifest.neighbours;
const R = manifest.rowBytes;
if (R !== D + 5 * K) fail(`rowBytes ${R} != dims + 5 * neighbours (${D + 5 * K})`);
if (manifest.pca !== D < manifest.model.dims) fail(`pca flag ${manifest.pca} disagrees with dims ${D} vs model ${manifest.model.dims}`);
if (manifest.corpus?.works !== manifest.rows) fail('corpus.works != rows');
const cal = manifest.calibration || {};
for (const [name, value] of [['random.p50', cal.random?.p50], ['random.p90', cal.random?.p90], ['random.p99', cal.random?.p99], ['neighbour1.p50', cal.neighbour1?.p50], ['neighbour1.p90', cal.neighbour1?.p90]]) {
  if (typeof value !== 'number' || !(value >= -1 && value <= 1)) fail(`calibration.${name} is ${value}`);
}
if (!(cal.random?.p50 <= cal.random?.p90 && cal.random?.p90 <= cal.random?.p99)) fail('calibration.random percentiles out of order');
if (!(cal.random?.p50 < cal.neighbour1?.p50 && cal.neighbour1?.p50 <= cal.neighbour1?.p90)) fail('calibration.neighbour1 percentiles out of order, or below random.p50');

// --- shards
const shardFiles = readdirSync(join(dir, 'shards')).filter((f) => /^\d{3}\.bin$/.test(f)).sort();
if (shardFiles.length !== manifest.shards) fail(`${shardFiles.length} shard files, manifest says ${manifest.shards}`);
shardFiles.forEach((f, i) => f !== `${String(i).padStart(3, '0')}.bin` && fail(`shard files not numbered 000..: found ${f} at ${i}`));
const shards = shardFiles.map((f) => readFileSync(join(dir, 'shards', f)));
const shardRows = shards.map((b, i) => {
  if (b.length % R) fail(`shard ${i} is ${b.length} bytes, not a multiple of ${R}`);
  return Math.floor(b.length / R);
});
const totalRows = shardRows.reduce((a, b) => a + b, 0);
if (totalRows !== manifest.rows) fail(`shards hold ${totalRows} rows, manifest says ${manifest.rows}`);

// --- lookup
const lookup = readFileSync(join(dir, 'lookup.bin'));
if (lookup.length !== manifest.rows * 8) fail(`lookup.bin is ${lookup.length} bytes, expected ${manifest.rows * 8}`);
const n = Math.floor(lookup.length / 8);
const numbers = new Uint32Array(n);
const where = new Map();
const seenSlot = shards.map((_, i) => new Uint8Array(shardRows[i]));
for (let i = 0; i < n; i++) {
  const number = lookup.readUInt32LE(i * 8);
  const shard = lookup.readUInt16LE(i * 8 + 4);
  const row = lookup.readUInt16LE(i * 8 + 6);
  numbers[i] = number;
  if (i && number <= numbers[i - 1]) fail(`lookup not strictly ascending at ${i} (${numbers[i - 1]}, ${number})`);
  if (shard >= shards.length || row >= shardRows[shard]) {
    fail(`lookup ${number} points past the data (shard ${shard} row ${row})`);
    continue;
  }
  if (seenSlot[shard][row]++) fail(`two works share shard ${shard} row ${row}`);
  where.set(number, { shard, row });
}
seenSlot.forEach((slots, s) => slots.forEach((v, r) => !v && fail(`shard ${s} row ${r} is unreachable from lookup`)));

const vectorOf = (number) => {
  const at = where.get(number);
  if (!at) return null;
  const b = shards[at.shard];
  return new Int8Array(b.buffer, b.byteOffset + at.row * R, D);
};
const neighboursOf = (number) => {
  const at = where.get(number);
  const b = shards[at.shard];
  const base = at.row * R;
  const out = [];
  for (let m = 0; m < K; m++) {
    const key = b.readUInt32LE(base + D + 4 * m);
    const sim = b.readUInt8(base + D + 4 * K + m);
    out.push({ key, sim });
  }
  return out;
};
const cosine = (a, b) => {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let d = 0; d < D; d++) {
    dot += a[d] * b[d];
    na += a[d] * a[d];
    nb += b[d] * b[d];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};

// --- rows
let unresolved = 0;
let unordered = 0;
let gaps = 0;
let selfLinks = 0;
let badScale = 0;
let filled = 0;
for (const number of numbers) {
  const v = vectorOf(number);
  let max = 0;
  for (const x of v) max = Math.max(max, Math.abs(x));
  if (max !== 127) badScale++;
  const list = neighboursOf(number);
  let ended = false;
  list.forEach(({ key, sim }, m) => {
    if (!key) {
      ended = true;
      if (sim) gaps++;
      return;
    }
    filled++;
    if (ended) gaps++;
    if (key === number) selfLinks++;
    if (!where.has(key)) unresolved++;
    // Without works.jsonl there's no telling which neighbours were demoted, so
    // only what demotion could explain is allowed here; the strict check is below.
    if (m && list[m - 1].key && sim > list[m - 1].sim / UNDESCRIBED_FACTOR + 1) unordered++;
  });
}
if (unresolved) fail(`${unresolved} neighbour keys are not in lookup.bin`);
if (unordered) fail(`${unordered} neighbour similarities are out of order`);
if (gaps) fail(`${gaps} neighbour slots are filled after an empty one (or empty with a similarity)`);
if (selfLinks) fail(`${selfLinks} rows list themselves`);
if (badScale) fail(`${badScale} rows are not scaled to max |component| 127`);

// --- calibration, re-measured with a different sample
const random = rng(99);
const sample = [];
while (sample.length < 20000 && n > 1) {
  const a = numbers[Math.floor(random() * n)];
  const b = numbers[Math.floor(random() * n)];
  if (a !== b) sample.push(cosine(vectorOf(a), vectorOf(b)));
}
sample.sort((a, b) => a - b);
const p50 = sample[Math.floor(sample.length / 2)];
if (Math.abs(p50 - manifest.calibration.random.p50) > 0.03) fail(`random p50 re-measured ${p50.toFixed(4)}, manifest says ${manifest.calibration.random.p50}`);

// --- the build's own records: ranking order, duplicates, stored similarities
const works = new Map();
if (existsSync(args.works)) {
  for (const line of readFileSync(args.works, 'utf8').split('\n')) {
    if (!line) continue;
    const w = JSON.parse(line);
    works.set(Number(/OL(\d+)W/.exec(w.key)[1]), w);
  }
  const missing = [...numbers].filter((x) => !works.has(x)).length;
  if (missing) fail(`${missing} rows are not in ${args.works}: is it from another build?`);
}
const strict = { rows: 0, misranked: 0, duplicateLists: 0, sameTitleLists: 0, compared: 0, mismatched: 0, worst: 0, int8Minus: 0 };
if (works.size && works.size === n && [...works.values()].every((w) => typeof w.described === 'boolean')) {
  const authorsOf = new Map();
  const authors = (x) => {
    if (!authorsOf.has(x)) {
      const w = works.get(x);
      authorsOf.set(x, new Set([...(w.authorKeys || []), ...(w.authorNames || []).map(surnameOf).filter(Boolean)]));
    }
    return authorsOf.get(x);
  };
  const sharesAuthor = (a, b) => [...authors(a)].some((k) => authors(b).has(k));

  // The vectors the neighbours were found on, if the cache still holds them.
  const order = [...numbers];
  const full = cachedVectors(order.map((x) => works.get(x).card), manifest.model);
  const centred = full && centre(full, n, manifest.model.dims);
  const position = new Map(order.map((x, i) => [x, i]));
  const centredCos = (a, b) => {
    const da = position.get(a) * manifest.model.dims;
    const db = position.get(b) * manifest.model.dims;
    let s = 0;
    for (let d = 0; d < manifest.model.dims; d++) s += centred[da + d] * centred[db + d];
    return s;
  };

  for (const number of numbers) {
    strict.rows++;
    const rowDescribed = works.get(number).described;
    const list = neighboursOf(number).filter((x) => x.key);
    // Ranked by the demoted value, which is what must run best first. One
    // step of the byte's rounding, scaled by the factor, is allowed.
    const ranked = list.map(({ key, sim }) => (rowDescribed && !works.get(key)?.described ? sim * UNDESCRIBED_FACTOR : sim));
    for (let m = 1; m < ranked.length; m++) if (ranked[m] > ranked[m - 1] + 1) strict.misranked++;
    // One book catalogued twice must not be listed twice.
    let duplicate = false;
    let sameTitle = false;
    for (let a = 0; a < list.length && !duplicate; a++) {
      for (let b = a + 1; b < list.length; b++) {
        const ta = normTitle(works.get(list[a].key)?.title);
        if (!ta || ta !== normTitle(works.get(list[b].key)?.title)) continue;
        sameTitle = true;
        if (sharesAuthor(list[a].key, list[b].key) || (centred && centredCos(list[a].key, list[b].key) > SAME_TITLE_COSINE)) {
          duplicate = true;
          break;
        }
      }
    }
    if (duplicate) strict.duplicateLists++;
    if (sameTitle) strict.sameTitleLists++;
  }
  if (strict.misranked) fail(`${strict.misranked} neighbours are out of order, even allowing for the demotion of undescribed cards`);
  if (strict.duplicateLists) fail(`${strict.duplicateLists} lists name one book twice (same title and author, or same title and near-identical cards)`);

  if (centred) {
    // Every 7th row in full: the stored byte against the centred cosine.
    const self = (a, b) => cosine(vectorOf(a), vectorOf(b));
    for (let i = 0; i < n; i += 7) {
      const number = numbers[i];
      for (const { key, sim } of neighboursOf(number)) {
        if (!key) break;
        const c = centredCos(number, key);
        const expected = Math.round(255 * Math.max(0, Math.min(1, c)));
        strict.compared++;
        strict.worst = Math.max(strict.worst, Math.abs(expected - sim));
        if (Math.abs(expected - sim) > 1) strict.mismatched++;
        strict.int8Minus += self(number, key) - sim / 255;
      }
    }
    if (strict.mismatched) fail(`${strict.mismatched} of ${strict.compared} stored similarities differ from the centred full-precision cosine (worst by ${strict.worst}/255)`);
  } else {
    console.log('(vector cache incomplete for this build; stored similarities not re-derived)');
  }
} else if (works.size) {
  console.log(`(${args.works} is not from this build, or predates the described flag; ranking and duplicate checks skipped)`);
}

// --- report
const bytes = ['manifest.json', 'lookup.bin', ...shardFiles.map((f) => `shards/${f}`)].reduce((a, f) => a + statSync(join(dir, f)).size, 0);
console.log(`${dir}`);
console.log(`  format ${manifest.format}, version ${manifest.version}, model ${manifest.model.name} (${manifest.model.dims}-d) stored ${D}-d${manifest.pca ? ' after PCA' : ''}`);
console.log(`  ${manifest.rows} rows in ${shards.length} shards (${Math.min(...shardRows)}-${Math.max(...shardRows)} rows), ${K} neighbours each (${(filled / n).toFixed(1)} filled on average), ${(bytes / 1024 / 1024).toFixed(2)} MB`);
console.log(`  calibration: random p50 ${manifest.calibration.random.p50} (re-measured ${p50.toFixed(4)}), p90 ${manifest.calibration.random.p90}, p99 ${manifest.calibration.random.p99}; top neighbour p50 ${manifest.calibration.neighbour1.p50}, p90 ${manifest.calibration.neighbour1.p90}`);
if (strict.rows) {
  console.log(`  ${strict.rows} lists checked against works.jsonl: ${strict.misranked} out of order, ${strict.duplicateLists} naming one book twice (${strict.sameTitleLists} hold two different books of one title)`);
}
if (strict.compared) {
  console.log(`  ${strict.compared} stored similarities re-derived from the centred vectors: ${strict.mismatched} off by more than 1/255 (worst ${strict.worst}/255); int8 cosine runs ${(strict.int8Minus / strict.compared).toFixed(3)} above them on average`);
}

// --- famous books
const titles = new Map();
for (const [number, w] of works) titles.set(number, { title: w.title, author: w.authorNames?.[0] || '', readers: w.readers, described: w.described });
const label = (number) => {
  const t = titles.get(number);
  return t ? `${t.described === false ? '· ' : ''}${t.title} — ${t.author}` : `OL${number}W`;
};
const FAMOUS = [
  ['moby dick', 'melville'], ['pride and prejudice', 'austen'], ['dune', 'herbert'], ['nineteen eighty-four', 'orwell'],
  ['the hobbit', 'tolkien'], ['beloved', 'morrison'], ['neuromancer', 'gibson'], ['the road', 'mccarthy'],
  ['jane eyre', 'bront'], ['the very hungry caterpillar', 'carle'], ['a brief history of time', 'hawking'], ['atomic habits', 'clear'],
  ['traction', 'wickman'], ['death note vol 1', 'ohba'],
];
const find = ([title, author]) => {
  let best = null;
  for (const [number, t] of titles) {
    if (!where.has(number)) continue;
    const name = t.title.toLowerCase().replace(/[^\p{L}\p{N} -]/gu, '');
    const matches = name === title || (title === 'nineteen eighty-four' && (name === '1984' || name === 'nineteen eightyfour'));
    if (matches && t.author.toLowerCase().includes(author) && (!best || t.readers > titles.get(best).readers)) best = number;
  }
  return best;
};
if (titles.size) {
  // A few random books too, the same ones each run, since famous books are
  // the best described and flatter the results.
  const pick = rng(2027);
  const randomOnes = Array.from({ length: Math.max(0, args.random) }, () => numbers[Math.floor(pick() * n)]);
  for (const famous of [...FAMOUS, ...randomOnes]) {
    const number = typeof famous === 'number' ? famous : find(famous);
    if (!number) {
      console.log(`\n${famous[0]}: not in this database`);
      continue;
    }
    console.log(`\n${typeof famous === 'number' ? '(random) ' : ''}${label(number)} (OL${number}W)`);
    const self = vectorOf(number);
    neighboursOf(number)
      .filter((x) => x.key)
      .slice(0, args.show)
      .forEach(({ key, sim }, i) => {
        const v = vectorOf(key);
        console.log(`  ${String(i + 1).padStart(2)}. ${(sim / 255).toFixed(2)} (int8 ${v ? cosine(self, v).toFixed(2) : '-'})  ${label(key)}`);
      });
  }
} else {
  console.log(`\n(no ${args.works}; skipping the famous-books listing)`);
}

if (problems.length) {
  console.error(`\n${problems.length} problem(s):`);
  for (const p of problems.slice(0, 50)) console.error(`  - ${p}`);
  process.exit(1);
}
console.log('\nOK: the database follows the contract.');
