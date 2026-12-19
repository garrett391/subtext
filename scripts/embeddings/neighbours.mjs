/**
 * Neighbours: for every work, the works whose cards read most alike, by cosine
 * on the full-precision vectors after centring (the corpus mean subtracted,
 * then each vector made unit length again). Centring takes out the direction
 * every card shares, so unrelated books score near zero; it is also what the
 * PCA in pack.mjs does, so the stored similarities sit on much the same scale
 * as the int8 cosines the manifest's calibration was measured on. The
 * all-pairs search is split across worker threads; the choosing happens here.
 *
 * Four rules shape the lists:
 *  - two records that are near-identical (centred cosine above 0.98) and share
 *    an author or a title, or that share a title and an author's surname
 *    whatever their cosine, are the same book catalogued twice, and are left
 *    out of each other's lists;
 *  - within one list, two candidates that are the same book catalogued twice
 *    (one title, and an author surname in common or a cosine above 0.95)
 *    are listed once: the better placed one stays and the next candidate fills
 *    the gap. Without this, 12% of lists named some book twice;
 *  - at most three of a row's neighbours share an author with it, so a
 *    prolific writer's other books can't crowd out everyone else's;
 *  - a card with no description to speak of (a subject line only; see
 *    DESCRIBED_WORDS in cards.mjs) is ranked at 0.85 of its cosine in the
 *    list of a book that has one. Such cards are subject lists re-embedded:
 *    they match each other far more readily than real descriptions do, and
 *    would otherwise crowd described books out of described books' lists.
 *    Rows that are undescribed themselves rank everything at face value.
 *    Only the ranking changes: the similarity stored is the honest cosine,
 *    so a demoted neighbour can carry a higher similarity than the one
 *    listed above it.
 */
import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { progress } from './util.mjs';

export const SAME_AUTHOR_LIMIT = 3;
// On centred vectors. The old raw-cosine threshold was 0.985; with unrelated
// cards near 0.22 raw, that maps to about 0.98 centred.
export const DUPLICATE_COSINE = 0.98;
// Two candidates with the same title but no author in common are taken for
// one book catalogued twice only when their cards are all but identical.
// Different books that share a title sit lower: the two "Traction"s, one on
// running a company and one on finding customers, are far apart, and even
// same-titled textbooks ("Organic chemistry", "Calculus with analytic
// geometry") mostly fall between 0.8 and 0.95. Above 0.95 it is one book
// under two spellings of its author, or two subject-only cards that read
// identically, and either way the second adds nothing to a list.
export const SAME_TITLE_COSINE = 0.95;
// How much an undescribed card's cosine counts for in a described book's list.
export const UNDESCRIBED_FACTOR = 0.85;

/**
 * Centres the vectors on the corpus mean and makes each unit length again.
 * Returns a new Float32Array; the input is left alone.
 */
export function centre(vectors, rows, dims) {
  const mean = new Float64Array(dims);
  for (let i = 0; i < rows; i++) for (let d = 0; d < dims; d++) mean[d] += vectors[i * dims + d];
  for (let d = 0; d < dims; d++) mean[d] /= rows || 1;
  const out = new Float32Array(rows * dims);
  for (let i = 0; i < rows; i++) {
    let norm = 0;
    for (let d = 0; d < dims; d++) {
      const x = vectors[i * dims + d] - mean[d];
      out[i * dims + d] = x;
      norm += x * x;
    }
    norm = Math.sqrt(norm) || 1;
    for (let d = 0; d < dims; d++) out[i * dims + d] /= norm;
  }
  return out;
}

/** Best `candidates` matches for every row: { idx: Int32Array, sim: Float32Array } of rows*candidates. */
export async function allPairsTopM(vectors, rows, dims, candidates, threads = availableParallelism()) {
  const shared = new SharedArrayBuffer(rows * dims * 4);
  new Float32Array(shared).set(vectors.subarray(0, rows * dims));
  const workers = Math.max(1, Math.min(threads, Math.ceil(rows / 256)));
  const idx = new Int32Array(rows * candidates);
  const sim = new Float32Array(rows * candidates);
  const done = new Array(workers).fill(0);
  const per = Math.ceil(rows / workers);
  await Promise.all(
    Array.from({ length: workers }, (_, w) => {
      const start = w * per;
      const end = Math.min(rows, start + per);
      return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./neighbours-worker.mjs', import.meta.url), {
          workerData: { buffer: shared, rows, dims, start, end, candidates },
        });
        worker.on('message', (message) => {
          if (message.type === 'progress') {
            done[w] = message.done;
            progress('neighbours', done.reduce((a, b) => a + b, 0), rows, `(${workers} threads)`);
          } else if (message.type === 'done') {
            idx.set(message.topIdx, start * candidates);
            sim.set(message.topSim, start * candidates);
            resolve();
          }
        });
        worker.on('error', reject);
        worker.on('exit', (code) => code !== 0 && reject(new Error(`neighbour worker exited with ${code}`)));
      });
    }),
  );
  return { idx, sim };
}

export const normTitle = (title) =>
  String(title || '')
    .toLowerCase()
    .replace(/\s*[:(].*$/, '')
    .replace(/^(the|a|an)\s+/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

// "J. R. R. Tolkien" and "J.R.R. Tolkien" are one writer with two author
// records; placeholders are nobody in particular.
const PLACEHOLDER_AUTHORS = new Set(['anonymous', 'unknown', 'various', 'anon']);
const letters = (text) =>
  String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}]+/gu, '');
export const normAuthor = (name) => {
  const out = letters(name);
  return PLACEHOLDER_AUTHORS.has(out) ? '' : out;
};
// Looser still, for telling whether two records of one title are one book:
// "Lisa Barrett" and "Lisa Feldman Barrett", "Lee, J. D." and "J. D. Lee".
const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'phd', 'md']);
export const surnameOf = (name) => {
  const text = String(name || '');
  const words = (text.includes(',') ? text.split(',')[0] : text).split(/\s+/).map(letters).filter((w) => w && !SUFFIXES.has(w));
  const last = words[words.length - 1] || '';
  return PLACEHOLDER_AUTHORS.has(last) || last.length < 2 ? '' : last;
};

/**
 * Applies the rules above to the raw candidate lists. `vectors` are the
 * centred unit vectors the search ran on, `described` one flag per row;
 * `factor` is there for trying other demotions.
 * Returns, per row, up to `k` { row, cos } in ranked order, plus counts of
 * what each rule removed or moved.
 */
export function chooseNeighbours(top, works, candidates, k, { vectors, dims, described, factor = UNDESCRIBED_FACTOR }) {
  const dot = (a, b) => {
    let s = 0;
    for (let d = 0; d < dims; d++) s += vectors[a * dims + d] * vectors[b * dims + d];
    return s;
  };
  const authorSets = works.map((w) => new Set([...w.authorKeys, ...(w.authorNames || []).map(normAuthor).filter(Boolean).map((n) => `name:${n}`)]));
  const surnameSets = works.map((w) => new Set([...w.authorKeys, ...(w.authorNames || []).map(surnameOf).filter(Boolean)]));
  const titles = works.map((w) => normTitle(w.title));
  const overlaps = (sets, a, b) => {
    for (const key of sets[a]) if (sets[b].has(key)) return true;
    return false;
  };
  const sharesAuthor = (a, b) => overlaps(authorSets, a, b);
  // Same title, and an author in common or cards all but identical.
  const sameBook = (a, b) => titles[a] !== '' && titles[a] === titles[b] && (overlaps(surnameSets, a, b) || dot(a, b) > SAME_TITLE_COSINE);
  const lists = [];
  const removed = { sameAuthorOverLimit: 0, duplicates: 0, duplicatesInList: 0, short: 0, undescribedInDescribed: 0, describedRows: 0 };
  for (let i = 0; i < works.length; i++) {
    const base = i * candidates;
    const demote = described[i];
    const score = (m) => {
      const cos = top.sim[base + m];
      return demote && !described[top.idx[base + m]] && cos > 0 ? cos * factor : cos;
    };
    const order = [];
    for (let m = 0; m < candidates; m++) if (top.idx[base + m] >= 0) order.push(m);
    order.sort((a, b) => score(b) - score(a) || top.sim[base + b] - top.sim[base + a]);
    const chosen = [];
    let sameAuthor = 0;
    for (const m of order) {
      const j = top.idx[base + m];
      const cos = top.sim[base + m];
      const author = sharesAuthor(i, j);
      const sameTitle = titles[i] !== '' && titles[i] === titles[j];
      if ((cos > DUPLICATE_COSINE && (author || sameTitle)) || (sameTitle && overlaps(surnameSets, i, j))) {
        removed.duplicates++;
        continue;
      }
      if (chosen.some((c) => sameBook(c.row, j))) {
        removed.duplicatesInList++;
        continue;
      }
      if (author) {
        if (sameAuthor >= SAME_AUTHOR_LIMIT) {
          removed.sameAuthorOverLimit++;
          continue;
        }
        sameAuthor++;
      }
      chosen.push({ row: j, cos });
      if (chosen.length >= k) break;
    }
    if (chosen.length < k) removed.short++;
    if (demote) {
      removed.describedRows++;
      removed.undescribedInDescribed += chosen.filter((c) => !described[c.row]).length;
    }
    lists.push(chosen);
  }
  return { lists, removed };
}
