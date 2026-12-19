/**
 * Step 4: pack. Shrinks the vectors, groups similar books into shards, and
 * writes the static database the site reads. The file layout is a contract
 * with the app (see README.md in this folder); check.mjs reads it back through
 * that contract alone.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { ensureDir } from './util.mjs';

export const FORMAT = 1;
const SHARD_MAX = 400;
// A node bigger than SHARD_MAX is split no more unevenly than 37.5/62.5, so
// neither half of a 401-row node drops below 150.
const SPLIT_MIN_SHARE = 0.375;

/** Deterministic random numbers, so two builds of the same input agree. */
export function rng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Eigen-decomposition of a symmetric matrix (row-major Float64Array n*n) by
 * cyclic Jacobi rotations. Returns eigenvalues and eigenvectors as rows,
 * largest eigenvalue first.
 */
function symmetricEigen(input, n) {
  const a = Float64Array.from(input);
  const v = new Float64Array(n * n);
  for (let i = 0; i < n; i++) v[i * n + i] = 1;
  let size = 0;
  for (let i = 0; i < n * n; i++) size += a[i] * a[i];
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p * n + q] ** 2;
    if (off <= 1e-24 * size) break;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p * n + q];
        if (Math.abs(apq) < 1e-300) continue;
        const theta = (a[q * n + q] - a[p * n + p]) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k * n + p];
          const akq = a[k * n + q];
          a[k * n + p] = c * akp - s * akq;
          a[k * n + q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p * n + k];
          const aqk = a[q * n + k];
          a[p * n + k] = c * apk - s * aqk;
          a[q * n + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k * n + p];
          const vkq = v[k * n + q];
          v[k * n + p] = c * vkp - s * vkq;
          v[k * n + q] = s * vkp + c * vkq;
        }
      }
    }
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((x, y) => a[y * n + y] - a[x * n + x]);
  const values = order.map((i) => a[i * n + i]);
  const vectors = order.map((i) => {
    const out = new Float64Array(n);
    for (let k = 0; k < n; k++) out[k] = v[k * n + i];
    return out;
  });
  return { values, vectors };
}

/**
 * PCA to `dims` dimensions, fitted on the corpus itself: centre, project onto
 * the top components, renormalise. Centring also takes out the direction every
 * card shares, so unrelated books score near zero rather than near 0.3.
 * Returns the projected unit vectors and the share of variance kept.
 */
export function pca(vectors, rows, inDims, dims) {
  const mean = new Float64Array(inDims);
  for (let i = 0; i < rows; i++) for (let k = 0; k < inDims; k++) mean[k] += vectors[i * inDims + k];
  for (let k = 0; k < inDims; k++) mean[k] /= rows;
  const cov = new Float64Array(inDims * inDims);
  const centred = new Float64Array(inDims);
  for (let i = 0; i < rows; i++) {
    for (let k = 0; k < inDims; k++) centred[k] = vectors[i * inDims + k] - mean[k];
    for (let p = 0; p < inDims; p++) {
      const x = centred[p];
      const row = p * inDims;
      for (let q = p; q < inDims; q++) cov[row + q] += x * centred[q];
    }
  }
  for (let p = 0; p < inDims; p++) {
    for (let q = p; q < inDims; q++) {
      cov[p * inDims + q] /= rows;
      cov[q * inDims + p] = cov[p * inDims + q];
    }
  }
  const { values, vectors: components } = symmetricEigen(cov, inDims);
  const total = values.reduce((a, b) => a + Math.max(0, b), 0);
  const kept = values.slice(0, dims).reduce((a, b) => a + Math.max(0, b), 0);
  const out = new Float32Array(rows * dims);
  for (let i = 0; i < rows; i++) {
    for (let k = 0; k < inDims; k++) centred[k] = vectors[i * inDims + k] - mean[k];
    let norm = 0;
    for (let d = 0; d < dims; d++) {
      const c = components[d];
      let s = 0;
      for (let k = 0; k < inDims; k++) s += c[k] * centred[k];
      out[i * dims + d] = s;
      norm += s * s;
    }
    norm = Math.sqrt(norm) || 1;
    for (let d = 0; d < dims; d++) out[i * dims + d] /= norm;
  }
  return { vectors: out, varianceKept: total ? kept / total : 1 };
}

/** Scales each row so its largest component is ±127, then rounds. */
export function quantise(vectors, rows, dims) {
  const out = new Int8Array(rows * dims);
  for (let i = 0; i < rows; i++) {
    let max = 0;
    for (let d = 0; d < dims; d++) max = Math.max(max, Math.abs(vectors[i * dims + d]));
    const scale = max ? 127 / max : 0;
    for (let d = 0; d < dims; d++) out[i * dims + d] = Math.max(-127, Math.min(127, Math.round(vectors[i * dims + d] * scale)));
  }
  return out;
}

/** Cosine between two int8 rows, the way the app computes it. */
export function int8Cosine(q, dims, a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let d = 0; d < dims; d++) {
    const x = q[a * dims + d];
    const y = q[b * dims + d];
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * Groups rows into shards of similar books by recursive two-means bisection:
 * split each group along the line between its two centroids, at the natural
 * boundary but never more unevenly than 37.5/62.5, until every group holds at
 * most SHARD_MAX rows. Leaves come out in tree order, so neighbouring shard
 * numbers hold neighbouring parts of the space too.
 */
export function shardRows(vectors, rows, dims, seed = 7) {
  const random = rng(seed);
  const leaves = [];
  const dot = (i, c) => {
    let s = 0;
    for (let d = 0; d < dims; d++) s += vectors[i * dims + d] * c[d];
    return s;
  };
  const centroidOf = (members) => {
    const c = new Float64Array(dims);
    for (const i of members) for (let d = 0; d < dims; d++) c[d] += vectors[i * dims + d];
    for (let d = 0; d < dims; d++) c[d] /= members.length || 1;
    return c;
  };
  const split = (members) => {
    if (members.length <= SHARD_MAX) {
      leaves.push(members);
      return;
    }
    // Seed with a random member and the member least like it.
    const first = members[Math.floor(random() * members.length)];
    const firstVec = vectors.subarray(first * dims, first * dims + dims);
    let far = members[0];
    let farScore = Infinity;
    for (const i of members) {
      const s = dot(i, firstVec);
      if (s < farScore) {
        farScore = s;
        far = i;
      }
    }
    let c1 = Float64Array.from(firstVec);
    let c2 = Float64Array.from(vectors.subarray(far * dims, far * dims + dims));
    let scores = null;
    let threshold = 0;
    for (let iter = 0; iter < 8; iter++) {
      const diff = c1.map((x, d) => x - c2[d]);
      threshold = (c1.reduce((a, x) => a + x * x, 0) - c2.reduce((a, x) => a + x * x, 0)) / 2;
      scores = members.map((i) => dot(i, diff));
      const a = members.filter((_, m) => scores[m] > threshold);
      const b = members.filter((_, m) => scores[m] <= threshold);
      if (!a.length || !b.length) break;
      c1 = centroidOf(a);
      c2 = centroidOf(b);
    }
    const order = members.map((i, m) => ({ i, s: scores[m] })).sort((x, y) => y.s - x.s);
    const natural = order.filter((x) => x.s > threshold).length;
    const lo = Math.ceil(members.length * SPLIT_MIN_SHARE);
    const cut = Math.max(lo, Math.min(members.length - lo, natural));
    split(order.slice(0, cut).map((x) => x.i));
    split(order.slice(cut).map((x) => x.i));
  };
  split(Array.from({ length: rows }, (_, i) => i));
  return leaves;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}
const round4 = (x) => Math.round(x * 1e4) / 1e4;

/**
 * Calibration on the stored int8 vectors: random pairs, and each row's top
 * neighbour. neighbour1.p90 lets a reader tell the very closest pairs apart
 * where a scale ending at neighbour1.p50 would put them all at the top.
 */
export function calibrate(q, rows, dims, lists, { pairs = 50000, seed = 11 } = {}) {
  const random = rng(seed);
  const randomCos = [];
  while (randomCos.length < pairs && rows > 1) {
    const a = Math.floor(random() * rows);
    const b = Math.floor(random() * rows);
    if (a !== b) randomCos.push(int8Cosine(q, dims, a, b));
  }
  const firstCos = [];
  lists.forEach((list, i) => list.length && firstCos.push(int8Cosine(q, dims, i, list[0].row)));
  randomCos.sort((a, b) => a - b);
  firstCos.sort((a, b) => a - b);
  return {
    random: { p50: round4(percentile(randomCos, 0.5)), p90: round4(percentile(randomCos, 0.9)), p99: round4(percentile(randomCos, 0.99)) },
    neighbour1: { p50: round4(percentile(firstCos, 0.5)), p90: round4(percentile(firstCos, 0.9)) },
    pairs: randomCos.length,
  };
}

/**
 * Writes manifest.json, lookup.bin and shards/NNN.bin into `out`, atomically:
 * everything goes to a sibling temp directory first, which then replaces the
 * old one whole, so stale shards from a bigger build can't linger.
 */
/** sha1 over the shards in order, then lookup.bin; the first eight hex digits. */
export function contentHash(dir, shards) {
  const hash = createHash('sha1');
  for (let s = 0; s < shards; s += 1) hash.update(readFileSync(join(dir, 'shards', `${String(s).padStart(3, '0')}.bin`)));
  hash.update(readFileSync(join(dir, 'lookup.bin')));
  return hash.digest('hex').slice(0, 8);
}

export function writeDatabase(out, { manifest, works, q, dims, lists, neighbours, leaves }) {
  const rowBytes = dims + 5 * neighbours;
  const shardOf = new Uint16Array(works.length);
  const rowOf = new Uint16Array(works.length);
  const orderedLeaves = leaves.map((leaf) => [...leaf].sort((a, b) => works[a].number - works[b].number));
  orderedLeaves.forEach((leaf, s) => leaf.forEach((i, r) => ((shardOf[i] = s), (rowOf[i] = r))));

  const parent = dirname(out);
  ensureDir(parent);
  const tmp = join(parent, `.${basename(out)}.tmp-${process.pid}`);
  rmSync(tmp, { recursive: true, force: true });
  ensureDir(join(tmp, 'shards'));

  const shardBytes = [];
  orderedLeaves.forEach((leaf, s) => {
    const buffer = Buffer.alloc(leaf.length * rowBytes);
    leaf.forEach((i, r) => {
      const base = r * rowBytes;
      for (let d = 0; d < dims; d++) buffer.writeInt8(q[i * dims + d], base + d);
      const list = lists[i];
      for (let m = 0; m < neighbours; m++) {
        const entry = list[m];
        buffer.writeUInt32LE(entry ? works[entry.row].number : 0, base + dims + 4 * m);
        buffer.writeUInt8(entry ? Math.round(255 * Math.max(0, Math.min(1, entry.cos))) : 0, base + dims + 4 * neighbours + m);
      }
    });
    writeFileSync(join(tmp, 'shards', `${String(s).padStart(3, '0')}.bin`), buffer);
    shardBytes.push(buffer.length);
  });

  const byNumber = works.map((w, i) => i).sort((a, b) => works[a].number - works[b].number);
  const lookup = Buffer.alloc(works.length * 8);
  byNumber.forEach((i, n) => {
    lookup.writeUInt32LE(works[i].number, n * 8);
    lookup.writeUInt16LE(shardOf[i], n * 8 + 4);
    lookup.writeUInt16LE(rowOf[i], n * 8 + 6);
  });
  writeFileSync(join(tmp, 'lookup.bin'), lookup);
  // The version is the cache-buster on every file's URL, so two builds must
  // never share one: the build date, then a hash of exactly what was written.
  const finalManifest = { ...manifest, version: `${manifest.version}.${contentHash(tmp, orderedLeaves.length)}`, rowBytes, shards: orderedLeaves.length };
  writeFileSync(join(tmp, 'manifest.json'), `${JSON.stringify(finalManifest, null, 2)}\n`);

  // Swap: old out aside, new one in, old one gone.
  const old = join(parent, `.${basename(out)}.old-${process.pid}`);
  if (existsSync(out)) renameSync(out, old);
  renameSync(tmp, out);
  rmSync(old, { recursive: true, force: true });

  const files = [join(out, 'manifest.json'), join(out, 'lookup.bin'), ...readdirSync(join(out, 'shards')).map((f) => join(out, 'shards', f))];
  const totalBytes = files.reduce((a, f) => a + statSync(f).size, 0);
  return { manifest: finalManifest, shardBytes, lookupBytes: lookup.length, totalBytes, shardOf, rowOf };
}
