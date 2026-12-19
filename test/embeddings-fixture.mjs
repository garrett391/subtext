/**
 * A tiny description index in exactly the format `npm run embeddings` writes,
 * so the app's reader can be tested without the real thing. The vectors are
 * made up, eight dimensions instead of hundreds, and chosen so each case the
 * tests care about is there:
 *
 * - Watchmen and The Dark Knight Returns are described alike, and so are
 *   Watchmen and Nineteen Eighty-Four, which the catalogue keeps well apart.
 * - V for Vendetta is catalogued like Watchmen but described like the two
 *   dystopian novels, so its link to Watchmen should fall.
 * - Doomsday Clock carries Watchmen's description nearly word for word, the
 *   way a series blurb does.
 * - Eight more books no subject search reaches are described like Watchmen,
 *   more than a book's map may bring along.
 * - Jimmy Corrigan and Tales of the Black Freighter aren't in it at all.
 */

const DIMS = 8;
const NEIGHBOURS = 12;

// Axes, loosely: superheroes, dystopia, memoir, crime and history, then four
// of texture.
export const FIXTURE_VECTORS = {
  OL1W: [1, 0.3, 0, 0.1, 0.2, 0, 0, 0], // Watchmen
  OL11W: [1, 0.3, 0, 0.1, 0.21, 0.02, 0, 0], // Doomsday Clock: the same blurb
  OL5W: [0.9, 0.2, 0, 0.35, 0, 0.3, 0, 0], // The Dark Knight Returns
  OL3W: [0.75, 0.15, 0.45, 0.35, 0.1, 0, 0, 0], // Maus
  OL2W: [0.05, 1, 0, 0, 0, 0, 0.45, 0], // V for Vendetta, described as a dystopia
  OL7W: [0.75, 0.6, 0, 0.1, 0.1, 0, 0.1, 0], // Nineteen Eighty-Four, described like Watchmen
  OL8W: [0, 1, 0, 0, 0, 0, 0.1, 0.4], // Brave New World
  OL4W: [0, 0.2, 1, 0, 0, 0.1, 0, 0], // Persepolis
  OL6W: [0, 0, 1, 0, 0, 0, 0, 0.25], // Fun Home
  OL10W: [0.15, 0, 0, 1, 0, 0.25, 0, 0], // From Hell
};
// Books only the index can bring: superhero stories, each a little different.
export const FIXTURE_GUESTS = ['OL13W', 'OL14W', 'OL15W', 'OL16W', 'OL17W', 'OL18W', 'OL19W', 'OL20W'];
FIXTURE_GUESTS.forEach((key, i) => {
  FIXTURE_VECTORS[key] = [0.95, 0.25, 0, 0.15, 0.1, 0.1 + 0.05 * i, 0.15 * (i % 3), 0.1 * (i % 2)];
});

// Set by hand rather than measured, so the tests can reason about them: a
// random pair is read as 0 at a cosine of 0.2, a closest neighbour as 1 at
// 0.95.
export const FIXTURE_CALIBRATION = { random: { p50: 0.2, p90: 0.5, p99: 0.8 }, neighbour1: { p50: 0.95 } };

const workNumber = (key) => Number(/^OL(\d+)W$/.exec(key)[1]);
const cos = (a, b) => {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return dot / Math.sqrt(aa * bb);
};

/**
 * The files, keyed by their path under `embeddings/`: manifest.json as an
 * object, the rest as bytes. Superhero books go in shard 0 and everything
 * else in shard 1, the way the real build groups books that read alike.
 *
 * Each neighbour list is the closest books by cosine, best first, with that
 * cosine stored. `neighbours(key, near)` can rewrite a list — reorder it, or
 * store similarities on some other scale — the way a build that measured
 * neighbours differently from the stored vectors would.
 */
export function buildEmbeddingFixture({
  vectors = FIXTURE_VECTORS,
  calibration = FIXTURE_CALIBRATION,
  version = '2026-12-01.0badc0de',
  neighbours = (_key, near) => near,
} = {}) {
  const keys = Object.keys(vectors);
  const shardOf = (key) => (vectors[key][0] >= 0.7 ? 0 : 1);
  const shards = [[], []];
  for (const key of keys) shards[shardOf(key)].push(key);

  const rowBytes = DIMS + 5 * NEIGHBOURS;
  const files = new Map();
  const places = new Map();

  shards.forEach((members, s) => {
    const bytes = new Uint8Array(members.length * rowBytes);
    const view = new DataView(bytes.buffer);
    members.forEach((key, row) => {
      places.set(key, { shard: s, row });
      const v = vectors[key];
      const scale = 127 / Math.max(...v.map(Math.abs));
      v.forEach((x, i) => view.setInt8(row * rowBytes + i, Math.round(x * scale)));
      const near = neighbours(
        key,
        keys
          .filter((k) => k !== key)
          .map((k) => ({ k, sim: cos(v, vectors[k]) }))
          .sort((a, b) => b.sim - a.sim)
          .slice(0, NEIGHBOURS),
      ).slice(0, NEIGHBOURS);
      near.forEach(({ k, sim }, j) => {
        view.setUint32(row * rowBytes + DIMS + 4 * j, workNumber(k), true);
        view.setUint8(row * rowBytes + DIMS + 4 * NEIGHBOURS + j, Math.round(255 * Math.max(0, sim)));
      });
    });
    files.set(`shards/${String(s).padStart(3, '0')}.bin`, bytes);
  });

  const sorted = [...keys].sort((a, b) => workNumber(a) - workNumber(b));
  const lookup = new Uint8Array(sorted.length * 8);
  const lookupView = new DataView(lookup.buffer);
  sorted.forEach((key, i) => {
    lookupView.setUint32(i * 8, workNumber(key), true);
    lookupView.setUint16(i * 8 + 4, places.get(key).shard, true);
    lookupView.setUint16(i * 8 + 6, places.get(key).row, true);
  });
  files.set('lookup.bin', lookup);

  files.set('manifest.json', {
    format: 1,
    version,
    model: { name: 'all-MiniLM-L6-v2', source: 'test fixture', sha256: '0'.repeat(64), licence: 'Apache-2.0', dims: 384 },
    dims: DIMS,
    pca: true,
    rows: keys.length,
    shards: shards.length,
    neighbours: NEIGHBOURS,
    rowBytes,
    corpus: { source: 'Open Library search', query: 'test fixture', works: keys.length },
    card: 'Made-up vectors for the tests.',
    calibration,
  });
  return files;
}
