/**
 * The description index: a static file of text embeddings for about fifty
 * thousand well-known works, built ahead of time from their Open Library
 * descriptions and subjects by `npm run embeddings` and served alongside the
 * app. The site never runs a model. It reads numbers someone else's machine
 * already worked out, and only for the books on the map in front of you.
 *
 * Everything here is optional. If the files aren't there, or aren't the
 * format this code reads, `embeddingIndex()` says null, `vectorsFor()` says
 * nothing, and every map is drawn exactly as it would be without them.
 *
 * The layout is three kinds of file under `embeddings/`:
 *
 *   manifest.json   what's in the index, and how alike is alike for it
 *   lookup.bin      work number → shard and row, 8 bytes a book, sorted
 *   shards/NNN.bin  rows of int8 vector components, then each book's nearest
 *                   neighbours and how near they are
 *
 * Shards group books that read alike, so the books on one map tend to share
 * a dozen or two files rather than one each. They're fetched as plain static files and left to the
 * browser's HTTP cache, rather than copied into IndexedDB alongside the
 * catalogue answers: they never go stale until the index is rebuilt, and the
 * version in the manifest is on every URL for when it is.
 */

const FORMAT = 1;
const LOOKUP_BYTES = 8;
const TIMEOUT_MS = 20000;
const WORK_ID = /^OL(\d+)W$/;

// Vite fills `import.meta.env` in the browser; under Node, in the tests, it
// isn't there at all, and the site's base is taken to be the root.
const env = import.meta.env || {};

// How many shards' bytes are kept to hand, and how many books read out of
// them. A map touches a dozen or two of each; these are a few maps' worth, so
// a long session of browsing doesn't end up holding the whole index. Anything
// let go is in the browser's HTTP cache if it's wanted again.
const SHARDS_KEPT = 48;
const ENTRIES_KEPT = 3000;

const settings = { enabled: true, base: null };
// Bumped whenever the index is reconfigured, so a question still in flight
// from before can't write what it read into the new index's memory.
let generation = 0;
let manifestPromise = null;
let manifest = null;
let lookupPromise = null;
const shardPromises = new Map();
// Every book read out of a shard lately, by work key, so a book seen on one
// map is known on the next without asking again. Oldest first, so the ones
// to forget are at the front.
const entries = new Map();

/** Keeps a map in order of use, forgetting the least recently used past a limit. */
function remember(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value);
}

/**
 * Where the files are, and whether to look for them at all. The tests use this
 * to point at a fixture or to switch the index off; it also forgets everything
 * read so far, so the next question starts from the manifest again.
 */
export function configureEmbeddings({ enabled = true, base = null } = {}) {
  settings.enabled = enabled;
  settings.base = base;
  generation += 1;
  manifestPromise = null;
  manifest = null;
  lookupPromise = null;
  shardPromises.clear();
  entries.clear();
}

function switchedOff() {
  if (!settings.enabled) return true;
  // A way to compare a map with and without the index in a real browser.
  try {
    return globalThis.localStorage?.getItem('subtext:embeddings') === 'off';
  } catch {
    return false;
  }
}

function baseUrl() {
  if (settings.base) return settings.base;
  const root = env.BASE_URL || '/';
  return new URL(`${root}embeddings/`, globalThis.location?.href || 'http://localhost/').href;
}

/**
 * A file's contents, or null if the site answered without it: a 404, or a
 * page that isn't JSON where JSON was asked for, as a host that answers every
 * path with the app itself will send. Throws only when the request itself
 * failed — offline, or timed out — which is worth asking again later.
 */
async function getFile(path, as) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null;
  try {
    const response = await fetch(new URL(path, baseUrl()).href, controller ? { signal: controller.signal } : undefined);
    if (!response?.ok) return null;
    if (as !== 'json') return await response.arrayBuffer();
    try {
      return await response.json();
    } catch (err) {
      if (err?.name === 'SyntaxError') return null;
      throw err;
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const isCosine = (x) => typeof x === 'number' && Number.isFinite(x) && x >= -1 && x <= 1;

/** A manifest this code can read, or null. Anything half-right is treated as absent. */
function validManifest(m) {
  if (!m || typeof m !== 'object' || m.format !== FORMAT) return null;
  const whole = (x) => Number.isInteger(x) && x >= 0;
  if (!whole(m.dims) || m.dims < 1 || !whole(m.rows) || m.rows < 1 || !whole(m.shards) || m.shards < 1) return null;
  if (!whole(m.neighbours) || m.rowBytes !== m.dims + 5 * m.neighbours) return null;
  const low = m.calibration?.random?.p50;
  const high = m.calibration?.neighbour1?.p50;
  if (!isCosine(low) || !isCosine(high) || high <= low) return null;
  return m;
}

/**
 * The three cosines the calibrated scale is drawn through: a random pair's
 * median, a book's closest neighbour's median, and, if the manifest records
 * it, the closest neighbour's 90th percentile. That last one is optional, and
 * one that makes no sense is ignored rather than costing the whole index.
 */
function curveOf(m) {
  const low = m.calibration.random.p50;
  const mid = m.calibration.neighbour1.p50;
  const top = m.calibration.neighbour1.p90;
  return { low, mid, top: isCosine(top) && top > mid ? top : null };
}

/**
 * The index's manifest, or null when there's no index to read: the files are
 * missing, unreachable, in a format this code doesn't know, or switched off.
 * Asked once per session; never throws.
 */
export function embeddingIndex() {
  if (switchedOff()) return Promise.resolve(null);
  if (!manifestPromise) {
    const asked = generation;
    const pending = getFile('manifest.json', 'json')
      .then((m) => {
        const valid = validManifest(m);
        if (asked === generation) manifest = valid;
        return valid;
      })
      .catch(() => {
        // A file that isn't there is remembered as not there: that's the
        // usual case, and it should cost one request a session. A request
        // that failed on the way — offline, timed out — is asked again next
        // time instead.
        if (manifestPromise === pending) manifestPromise = null;
        return null;
      });
    manifestPromise = pending;
  }
  return manifestPromise;
}

/** The manifest if it has already been read, without waiting for it. */
export const currentIndex = () => (switchedOff() ? null : manifest);

const versioned = (path, m = manifest) => `${path}?v=${encodeURIComponent(m?.version || '')}`;

/**
 * lookup.bin, with the manifest it was read against and how many rows it
 * places in each shard, or null if it is missing or the wrong size. The
 * contract has every row of every shard reached from the lookup exactly once,
 * so those counts are what each shard's size has to be.
 */
function loadLookup() {
  if (!lookupPromise) {
    const pending = embeddingIndex()
      .then(async (m) => {
        if (!m) {
          // Asked again next time, so a manifest that failed on the way can
          // still bring its lookup; when it's simply missing, that costs
          // nothing, as the manifest's answer is remembered.
          if (lookupPromise === pending) lookupPromise = null;
          return null;
        }
        const buffer = await getFile(versioned('lookup.bin', m), 'binary');
        if (!buffer || buffer.byteLength !== m.rows * LOOKUP_BYTES) return null;
        const view = new DataView(buffer);
        const rowsIn = new Uint32Array(m.shards);
        for (let i = 0; i < m.rows; i++) {
          const shard = view.getUint16(i * LOOKUP_BYTES + 4, true);
          if (shard < m.shards) rowsIn[shard] += 1;
        }
        return { view, rowsIn, m };
      })
      .catch(() => {
        // As with the manifest: missing stays missing, a failed request is
        // tried again by the next map.
        if (lookupPromise === pending) lookupPromise = null;
        return null;
      });
    lookupPromise = pending;
  }
  return lookupPromise;
}

/** Where a work sits, by binary search over the sorted work numbers. */
function locate(lookup, number) {
  let lo = 0;
  let hi = lookup.byteLength / LOOKUP_BYTES - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const at = lookup.getUint32(mid * LOOKUP_BYTES, true);
    if (at === number) {
      return { shard: lookup.getUint16(mid * LOOKUP_BYTES + 4, true), row: lookup.getUint16(mid * LOOKUP_BYTES + 6, true) };
    }
    if (at < number) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

/**
 * One shard's bytes, fetched once however many maps ask for it at the same
 * time. A shard has to be exactly as long as the lookup says: one that isn't
 * is truncated, or from a different build of the index than the lookup in
 * hand (the version on the URL busts caches, but a static host serves
 * whatever is there now), and its rows would be other books' vectors.
 */
function loadShard(index, { rowsIn, m }) {
  const held = shardPromises.get(index);
  if (held) {
    remember(shardPromises, index, held, SHARDS_KEPT);
    return held;
  }
  const name = String(index).padStart(3, '0');
  const pending = getFile(versioned(`shards/${name}.bin`, m), 'binary')
    .then((buffer) => {
      if (!buffer || buffer.byteLength !== rowsIn[index] * m.rowBytes) throw new Error('bad shard');
      return buffer;
    })
    .catch(() => {
      // A shard that didn't arrive isn't remembered as missing; the books in
      // it just go without for now.
      if (shardPromises.get(index) === pending) shardPromises.delete(index);
      return null;
    });
  remember(shardPromises, index, pending, SHARDS_KEPT);
  return pending;
}

function readRow(buffer, row, m) {
  const { dims, neighbours: k, rowBytes } = m;
  if ((row + 1) * rowBytes > buffer.byteLength) return null;
  const offset = row * rowBytes;
  // A copy, so a book remembered doesn't keep its whole shard in memory.
  const vec = new Int8Array(buffer, offset, dims).slice();
  let sum = 0;
  for (let i = 0; i < dims; i++) sum += vec[i] * vec[i];
  const view = new DataView(buffer, offset + dims, 5 * k);
  const neighbours = [];
  for (let j = 0; j < k; j++) {
    const number = view.getUint32(4 * j, true);
    if (!number) continue;
    neighbours.push({ key: `OL${number}W`, sim: view.getUint8(4 * k + j) / 255 });
  }
  return { vec, norm: Math.sqrt(sum), neighbours };
}

/**
 * The vectors and neighbour lists for whichever of these works are in the
 * index. Works it doesn't cover are simply absent from the answer. Only the
 * shards those works live in are fetched. Never throws.
 */
export async function vectorsFor(keys) {
  const found = new Map();
  if (switchedOff()) return found;
  const asked = generation;
  try {
    const wanted = [...new Set(keys)].filter((key) => WORK_ID.test(key || ''));
    const missing = [];
    for (const key of wanted) {
      if (entries.has(key)) {
        found.set(key, entries.get(key));
        remember(entries, key, entries.get(key), ENTRIES_KEPT);
      } else missing.push(key);
    }
    if (!missing.length) return found;

    const lookup = await loadLookup();
    if (!lookup || asked !== generation) return found;

    const byShard = new Map();
    for (const key of missing) {
      const at = locate(lookup.view, Number(WORK_ID.exec(key)[1]));
      if (!at || at.shard >= lookup.m.shards) continue;
      if (!byShard.has(at.shard)) byShard.set(at.shard, []);
      byShard.get(at.shard).push({ key, row: at.row });
    }

    await Promise.all(
      [...byShard.entries()].map(async ([shard, rows]) => {
        const buffer = await loadShard(shard, lookup);
        if (!buffer || asked !== generation) return;
        for (const { key, row } of rows) {
          // Another question may have read it meanwhile; the same object
          // either way, so a map can tell a vector it already has.
          const entry = entries.get(key) || readRow(buffer, row, lookup.m);
          if (!entry || !entry.norm) continue;
          remember(entries, key, entry, ENTRIES_KEPT);
          found.set(key, entry);
        }
      }),
    );
  } catch {
    /* whatever was found before the trouble is still good */
  }
  return found;
}

/** A work's vector if it has already been read, without waiting. */
export const knownVector = (key) => (switchedOff() ? null : entries.get(key) || null);

/** Whether the index covers a work at all. Reads only the lookup, never a shard. */
export async function inIndex(key) {
  const match = WORK_ID.exec(key || '');
  if (!match) return false;
  if (knownVector(key)) return true;
  const lookup = await loadLookup();
  return Boolean(lookup && locate(lookup.view, Number(match[1])));
}

/**
 * Cosine similarity between two stored vectors, computed on the int8 values
 * directly — the same way the calibration in the manifest was measured.
 * Accepts entries from `vectorsFor` or bare Int8Arrays.
 */
export function cosine(a, b) {
  const x = a?.vec || a;
  const y = b?.vec || b;
  if (!x?.length || !y?.length || x.length !== y.length) return 0;
  let dot = 0;
  let xx = 0;
  let yy = 0;
  for (let i = 0; i < x.length; i++) {
    dot += x[i] * y[i];
    xx += x[i] * x[i];
    yy += y[i] * y[i];
  }
  return xx && yy ? dot / Math.sqrt(xx * yy) : 0;
}

/**
 * A raw cosine means little on its own: with this kind of model two unrelated
 * blurbs still score well above zero. The manifest says what a random pair
 * scores (the median, read as 0) and what a book scores against its closest
 * neighbour (the median), and everything is placed against the two.
 *
 * With only those two, a typical closest neighbour reads as 1 and anything
 * closer is clipped to it, which leaves a third or so of every book's nearest
 * few reading exactly 1 and the very closest impossible to tell apart. So
 * where the manifest also records the closest neighbour's 90th percentile,
 * the typical closest neighbour reads as 0.85 instead, and the scale goes on
 * rising to 1 at that 90th percentile: below the median, everything reads
 * 0.85 of what it did; above it, there's room left to rank.
 *
 * Null when there's no index to calibrate against.
 */
export function calibrated(cos, m = currentIndex()) {
  if (!m) return null;
  const { low, mid, top } = curveOf(m);
  const share = (cos - low) / (mid - low);
  if (top == null) return Math.max(0, Math.min(1, share));
  if (cos <= mid) return Math.max(0, NEIGHBOUR_MEDIAN * share);
  return Math.min(1, NEIGHBOUR_MEDIAN + ((1 - NEIGHBOUR_MEDIAN) * (cos - mid)) / (top - mid));
}

// Where a typical closest neighbour sits on the calibrated scale, when the
// manifest leaves room above it.
const NEIGHBOUR_MEDIAN = 0.85;

/**
 * What the calibrated scale reads for a cosine this share of the way from a
 * random pair's median to a closest neighbour's: 0.8 is "eight tenths as
 * alike as a book usually is to its closest neighbour", whichever curve the
 * manifest allows. Thresholds are set this way, so they mean the same thing
 * however the scale above them is drawn. Null when there's no index.
 */
export function calibratedAt(share, m = currentIndex()) {
  if (!m) return null;
  const { low, mid } = curveOf(m);
  return calibrated(low + share * (mid - low), m);
}
