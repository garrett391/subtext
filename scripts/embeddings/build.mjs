#!/usr/bin/env node
/**
 * Builds the static "described alike" database in public/embeddings/.
 *
 *   npm run embeddings                     full build (about 70k works read, ~15 minutes the first time)
 *   npm run embeddings -- --limit 2000     quick try-out, written to .cache/embeddings/preview/
 *
 * Steps: corpus (Open Library search) -> cards (subjects + cleaned description)
 * -> embed (a local sentence model) -> pack (PCA, int8, neighbours, shards).
 * Every step caches under .cache/, so re-runs only do what changed.
 * See scripts/embeddings/README.md.
 */
import { writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { loadCorpus } from './corpus.mjs';
import { cardOf, CARD_DESCRIPTION } from './cards.mjs';
import { resolveModel, embedCards } from './embed.mjs';
import { allPairsTopM, centre, chooseNeighbours, UNDESCRIBED_FACTOR } from './neighbours.mjs';
import { FORMAT, pca, quantise, shardRows, calibrate, writeDatabase } from './pack.mjs';
import { CACHE, PUBLIC_OUT, ROOT, ensureDir, formatBytes, log, parseArgs, seconds } from './util.mjs';

const SPEC = {
  'min-readers': { type: 'number', default: 20, help: 'only works at least this many readers have shelved' },
  dims: { type: 'number', default: 128, help: 'stored dimensions after PCA (0, or the model size, for none)' },
  neighbours: { type: 'number', default: 24, help: 'neighbours stored per work' },
  refresh: { type: 'boolean', default: false, help: 'fetch the corpus again instead of reusing .cache' },
  limit: { type: 'number', default: 0, help: 'only the N most-read works (a quick test; written to .cache/embeddings/preview)' },
  model: { type: 'string', default: '', help: 'a local model directory in Hugging Face layout, instead of all-MiniLM-L6-v2' },
  out: { type: 'string', default: '', help: 'output directory (default public/embeddings)' },
  threads: { type: 'number', default: 0, help: 'worker threads for the neighbour search (default: all cores)' },
};

function usage() {
  log('Usage: npm run embeddings -- [options]\n');
  for (const [name, def] of Object.entries(SPEC)) {
    log(`  --${name}${def.type === 'boolean' ? '' : ' <value>'}`.padEnd(26) + `${def.help}${def.default !== '' && def.default !== false && def.default !== 0 ? ` (default ${def.default})` : ''}`);
  }
}

const workNumber = (key) => Number(/OL(\d+)W$/.exec(key)?.[1] || 0);

async function main() {
  const args = parseArgs(process.argv.slice(2), SPEC);
  if (args.help) return usage();
  const timings = {};
  const time = async (label, fn) => {
    const t0 = Date.now();
    log(`\n${label}`);
    const result = await fn();
    timings[label] = Date.now() - t0;
    return result;
  };

  let out = args.out ? resolve(args.out) : args.limit ? join(CACHE, 'preview') : PUBLIC_OUT;
  if (args.limit && out === PUBLIC_OUT) {
    log(`WARNING: --limit ${args.limit} is writing a partial database over ${relative(ROOT, PUBLIC_OUT)}/. Rebuild without --limit before committing.`);
  }

  // 1. Corpus
  const corpus = await time('1/4 corpus', () => loadCorpus({ minReaders: args['min-readers'], refresh: args.refresh, limit: args.limit }));
  log(`  ${corpus.docs.length} works (Open Library reports ${corpus.numFound} for ${corpus.query}); pages fetched ${corpus.pages.fetched}, from cache ${corpus.pages.fromCache}`);

  // 2. Cards
  const { works, dropped } = await time('2/4 cards', () => {
    const works = [];
    const dropped = { thin: 0, 'non-english': 0, 'not a work': 0 };
    let subjectsOnly = 0;
    const droppedList = [];
    for (const doc of corpus.docs) {
      const number = workNumber(doc.key);
      if (!number || number > 0xffffffff) {
        dropped['not a work']++;
        continue;
      }
      const result = cardOf(doc);
      if (result.drop) {
        dropped[result.drop]++;
        droppedList.push({ key: doc.key, title: doc.title, reason: result.drop });
        continue;
      }
      if (!result.english) subjectsOnly++;
      works.push({
        key: doc.key.replace('/works/', ''),
        number,
        title: doc.title,
        authorKeys: doc.author_key || [],
        authorNames: doc.author_name || [],
        readers: doc.readinglog_count || 0,
        subjects: doc.subject || [],
        card: result.card,
        englishDescription: result.english,
        // Whether the card has a description worth the name; undescribed
        // cards are demoted in other books' neighbour lists (neighbours.mjs).
        described: result.described,
      });
    }
    log(`  ${works.length} cards; dropped ${dropped.thin} too thin, ${dropped['non-english']} non-English with too few subjects, ${dropped['not a work']} edition keys (not works)`);
    log(`  ${subjectsOnly} non-English descriptions left out, kept on their subjects alone`);
    const suffix = args.limit ? `-limit-${args.limit}` : '';
    ensureDir(CACHE);
    writeFileSync(join(CACHE, `works${suffix}.jsonl`), works.map((w) => JSON.stringify(w)).join('\n') + '\n');
    writeFileSync(join(CACHE, `dropped${suffix}.jsonl`), droppedList.map((w) => JSON.stringify(w)).join('\n') + '\n');
    log(`  metadata for evaluation: .cache/embeddings/works${suffix}.jsonl (dropped: dropped${suffix}.jsonl)`);
    dropped.subjectsOnly = subjectsOnly;
    return { works, dropped };
  });
  if (works.length < 2) throw new Error('Too few works to build anything.');

  // 3. Embed
  const { model, full } = await time('3/4 embed', async () => {
    const model = await resolveModel(args.model);
    log(`  model ${model.name} (${model.dims}-d, ${model.licence})`);
    // A try-out run sees only a slice of the corpus, so it must not prune the
    // cache down to that slice and cost the next full build every vector.
    const full = await embedCards(works.map((w) => w.card), model, { compact: !args.limit });
    return { model, full };
  });

  // 4. Pack
  const N = works.length;
  const K = Math.max(1, Math.min(255, Math.round(args.neighbours)));
  const wantDims = args.dims > 0 && args.dims < model.dims ? Math.round(args.dims) : model.dims;
  const usePca = wantDims < model.dims;
  const packed = await time('4/4 pack', async () => {
    const t0 = Date.now();
    let stored = full;
    let varianceKept = 1;
    if (usePca) {
      const result = pca(full, N, model.dims, wantDims);
      stored = result.vectors;
      varianceKept = result.varianceKept;
      log(`  PCA ${model.dims} -> ${wantDims} keeps ${(100 * varianceKept).toFixed(1)}% of the variance (${seconds(Date.now() - t0)})`);
    }
    const q = quantise(stored, N, wantDims);

    const t1 = Date.now();
    // Room for the rules to throw some away and still leave K.
    const candidates = Math.min(N - 1, Math.max(K * 5, 128));
    // Neighbours are found on the centred full vectors, so the similarities
    // stored with them are on the same footing as the (centred) PCA vectors.
    const centred = centre(full, N, model.dims);
    const top = await allPairsTopM(centred, N, model.dims, candidates, args.threads || undefined);
    const described = works.map((w) => w.described);
    const { lists, removed } = chooseNeighbours(top, works, candidates, K, { vectors: centred, dims: model.dims, described });
    timings.neighbours = Date.now() - t1;
    log(`  neighbours in ${seconds(timings.neighbours)}; left out ${removed.duplicates} links between records of one book, ${removed.duplicatesInList} second records within a list and ${removed.sameAuthorOverLimit} same-author links over the limit; ${removed.short} rows with fewer than ${K}`);
    const undescribed = N - described.filter(Boolean).length;
    log(`  ${undescribed} undescribed cards (${((100 * undescribed) / N).toFixed(1)}%), ranked at ${UNDESCRIBED_FACTOR} in described books' lists, where they now fill ${((100 * removed.undescribedInDescribed) / Math.max(1, removed.describedRows * K)).toFixed(1)}% of the slots`);

    const t2 = Date.now();
    const leaves = shardRows(stored, N, wantDims);
    log(`  ${leaves.length} shards, ${Math.min(...leaves.map((l) => l.length))}-${Math.max(...leaves.map((l) => l.length))} rows each (${seconds(Date.now() - t2)})`);

    const calibration = calibrate(q, N, wantDims, lists);
    log(`  calibration (int8, ${calibration.pairs} random pairs): random p50 ${calibration.random.p50}, p90 ${calibration.random.p90}, p99 ${calibration.random.p99}; top neighbour p50 ${calibration.neighbour1.p50}, p90 ${calibration.neighbour1.p90}`);
    delete calibration.pairs;

    const manifest = {
      format: FORMAT,
      version: new Date().toISOString().slice(0, 10),
      model: { name: model.name, source: model.source, sha256: model.sha256, licence: model.licence, dims: model.dims },
      dims: wantDims,
      pca: usePca,
      rows: N,
      shards: leaves.length,
      neighbours: K,
      rowBytes: wantDims + 5 * K,
      corpus: { source: 'Open Library search', query: corpus.query, works: N },
      card: CARD_DESCRIPTION,
      calibration,
    };
    return writeDatabase(out, { manifest, works, q, dims: wantDims, lists, neighbours: K, leaves });
  });

  const sizes = packed.shardBytes;
  log('\nSummary');
  log(`  rows ${N} of ${corpus.docs.length} works read (dropped: ${dropped.thin} thin, ${dropped['non-english']} non-English, ${dropped['not a work']} edition keys (not works); ${dropped.subjectsOnly} kept on subjects alone)`);
  log(`  stored ${wantDims}-d int8${usePca ? ' after PCA' : ''}, ${K} neighbours, ${packed.manifest.rowBytes} bytes a row`);
  log(`  ${packed.manifest.shards} shards: ${formatBytes(Math.min(...sizes))} to ${formatBytes(Math.max(...sizes))}, mean ${formatBytes(Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length))}`);
  log(`  lookup ${formatBytes(packed.lookupBytes)}; total ${formatBytes(packed.totalBytes)} in ${relative(ROOT, out) || out}/`);
  log(`  timings: ${Object.entries(timings).map(([k, v]) => `${k} ${seconds(v)}`).join(', ')}`);
}

main().catch((error) => {
  console.error(`\nembeddings: ${error.stack || error.message}`);
  process.exit(1);
});
