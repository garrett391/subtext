/**
 * Step 3: embed. Turns cards into vectors with a small sentence model run
 * entirely on this machine.
 *
 * The default model is all-MiniLM-L6-v2 (Apache-2.0), fetched once from
 * Chroma's public mirror of its ONNX export, checked against a known sha256,
 * and unpacked into .cache/models/ in the layout transformers.js expects.
 * After that nothing is downloaded: remote model loading is switched off.
 * --model <dir> points at any other local model directory in the Hugging
 * Face layout (config.json, tokenizer.json, onnx/model.onnx) instead.
 *
 * Vectors are cached by sha1(model + card), so a rebuild only embeds cards
 * that are new or changed.
 */
import { existsSync, readFileSync, writeFileSync, appendFileSync, statSync, openSync, ftruncateSync, closeSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { CACHE, MODEL_CACHE, ensureDir, log, politeFetch, progress, sha1, sha256Hex, writeFileAtomic, seconds } from './util.mjs';

export const DEFAULT_MODEL = {
  name: 'all-MiniLM-L6-v2',
  source: 'https://chroma-onnx-models.s3.amazonaws.com/all-MiniLM-L6-v2/onnx.tar.gz',
  sha256: '913d7300ceae3b2dbc2c50d1de4baacab4be7b9380491c27fab7418616a16ec3',
  licence: 'Apache-2.0',
};
// sentence-transformers truncates this model's input at 256 word pieces; it
// was trained that way, so the same limit is used here.
const MAX_TOKENS = 256;
const MODEL_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json', 'vocab.txt', 'model.onnx'];

/** Reads the regular files out of a tar archive, by path. No extraction to disk. */
function untar(buffer) {
  const files = new Map();
  let offset = 0;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const field = (start, length) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '');
    const name = field(0, 100);
    const prefix = field(345, 155);
    const size = parseInt(field(124, 12).trim() || '0', 8);
    const type = String.fromCharCode(header[156] || 48);
    const path = prefix ? `${prefix}/${name}` : name;
    offset += 512;
    if (type === '0' || type === '\0') files.set(path.replace(/^\.\//, ''), buffer.subarray(offset, offset + size));
    offset += Math.ceil(size / 512) * 512;
  }
  return files;
}

/**
 * Makes sure the default model is on disk, verified, and laid out as
 * <MODEL_CACHE>/all-MiniLM-L6-v2/{config.json,...,onnx/model.onnx}.
 */
async function ensureDefaultModel() {
  const dir = join(MODEL_CACHE, DEFAULT_MODEL.name);
  const stamp = join(dir, '.verified');
  if (existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === DEFAULT_MODEL.sha256 && existsSync(join(dir, 'onnx/model.onnx'))) {
    return dir;
  }
  const archive = join(ensureDir(join(MODEL_CACHE, 'downloads')), `${DEFAULT_MODEL.name}-onnx.tar.gz`);
  let bytes = existsSync(archive) ? readFileSync(archive) : null;
  if (!bytes || sha256Hex(bytes) !== DEFAULT_MODEL.sha256) {
    log(`  downloading ${DEFAULT_MODEL.name} from ${new URL(DEFAULT_MODEL.source).host} ...`);
    bytes = await politeFetch(DEFAULT_MODEL.source, { as: 'buffer', timeout: 600000, tries: 3 });
    const got = sha256Hex(bytes);
    if (got !== DEFAULT_MODEL.sha256) {
      throw new Error(`Model archive checksum mismatch: expected ${DEFAULT_MODEL.sha256}, got ${got}. Not using it.`);
    }
    writeFileAtomic(archive, bytes);
  }
  const files = untar(gunzipSync(bytes));
  rmSync(dir, { recursive: true, force: true });
  ensureDir(join(dir, 'onnx'));
  for (const wanted of MODEL_FILES) {
    const entry = [...files.entries()].find(([path]) => basename(path) === wanted);
    if (!entry) throw new Error(`Model archive has no ${wanted}`);
    writeFileSync(join(dir, wanted === 'model.onnx' ? 'onnx/model.onnx' : wanted), entry[1]);
  }
  writeFileSync(stamp, `${DEFAULT_MODEL.sha256}\n`);
  log(`  model verified (sha256 ${DEFAULT_MODEL.sha256.slice(0, 12)}...) and unpacked into ${dir}`);
  return dir;
}

/**
 * Resolves the model to use. Returns what the manifest records about it plus
 * the directory to load it from.
 */
export async function resolveModel(modelDir) {
  if (!modelDir) {
    const dir = await ensureDefaultModel();
    const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
    return { ...DEFAULT_MODEL, dims: config.hidden_size, dir };
  }
  const dir = resolve(modelDir);
  for (const file of ['config.json', 'tokenizer.json', 'onnx/model.onnx']) {
    if (!existsSync(join(dir, file))) throw new Error(`--model ${modelDir}: missing ${file} (expected a Hugging Face layout with an ONNX export)`);
  }
  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  const dims = config.hidden_size || config.dim || config.d_model;
  if (!dims) throw new Error(`--model ${modelDir}: config.json gives no hidden size`);
  log(`  hashing ${basename(dir)}/onnx/model.onnx ...`);
  return {
    name: basename(dir),
    // Only the name: the directory is somewhere on this machine and means
    // nothing to anyone reading the manifest.
    source: 'local model directory',
    sha256: sha256Hex(readFileSync(join(dir, 'onnx/model.onnx'))),
    licence: config.license || config.licence || 'see the model card',
    dims,
    dir,
  };
}

/** The on-disk vector cache: 20-byte key, then dims float32s, repeated. */
function openVectorCache(model) {
  const file = join(ensureDir(CACHE), `vectors-${model.name}-${model.sha256.slice(0, 12)}-${model.dims}.bin`);
  const recordBytes = 20 + model.dims * 4;
  const vectors = new Map();
  const encode = (entries) => {
    const out = Buffer.alloc(entries.length * recordBytes);
    entries.forEach(([key, vector], i) => {
      Buffer.from(key, 'hex').copy(out, i * recordBytes);
      Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).copy(out, i * recordBytes + 20);
    });
    return out;
  };
  if (existsSync(file)) {
    const size = statSync(file).size;
    const whole = size - (size % recordBytes);
    if (whole !== size) {
      // A run that was killed mid-write leaves a partial record; drop it.
      const fd = openSync(file, 'r+');
      ftruncateSync(fd, whole);
      closeSync(fd);
    }
    const buffer = readFileSync(file);
    for (let offset = 0; offset + recordBytes <= buffer.length; offset += recordBytes) {
      const key = buffer.subarray(offset, offset + 20).toString('hex');
      const copy = new Float32Array(model.dims);
      new Uint8Array(copy.buffer).set(buffer.subarray(offset + 20, offset + recordBytes));
      vectors.set(key, copy);
    }
  }
  return {
    file,
    vectors,
    append(entries) {
      appendFileSync(file, encode(entries));
    },
    replace(entries) {
      writeFileAtomic(file, encode(entries));
    },
  };
}

/**
 * The cached vectors for `cards`, without loading the model, or null if any
 * card has never been embedded. `model` needs only name, sha256 and dims, as
 * the manifest records them. Used by check.mjs to re-derive the stored
 * similarities.
 */
export function cachedVectors(cards, model) {
  const cache = openVectorCache(model);
  const modelId = `${model.name}:${model.sha256}:${MAX_TOKENS}`;
  const out = new Float32Array(cards.length * model.dims);
  for (let i = 0; i < cards.length; i++) {
    const vector = cache.vectors.get(sha1(`${modelId}\n${cards[i]}`).toString('hex'));
    if (!vector) return null;
    out.set(vector, i * model.dims);
  }
  return out;
}

/**
 * Embeds every card, reusing cached vectors. Returns one Float32Array of
 * cards.length * dims, unit-length rows, in card order.
 */
export async function embedCards(cards, model, { batchSize = 32, compact = true } = {}) {
  const started = Date.now();
  const cache = openVectorCache(model);
  const modelId = `${model.name}:${model.sha256}:${MAX_TOKENS}`;
  const keys = cards.map((card) => sha1(`${modelId}\n${card}`).toString('hex'));
  const missing = [...new Set(keys.filter((key) => !cache.vectors.has(key)))];
  log(`  ${cards.length - keys.filter((k) => !cache.vectors.has(k)).length} vectors cached, ${missing.length} to embed`);

  if (missing.length) {
    const { pipeline, env } = await import('@huggingface/transformers');
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.localModelPath = `${dirname(model.dir)}/`;
    const extractor = await pipeline('feature-extraction', basename(model.dir), { dtype: 'fp32' });
    extractor.tokenizer.model_max_length = Math.min(extractor.tokenizer.model_max_length || MAX_TOKENS, MAX_TOKENS);

    const textOf = new Map();
    keys.forEach((key, i) => textOf.has(key) || textOf.set(key, cards[i]));
    // Similar lengths together, so a batch pads to little.
    const order = missing.sort((a, b) => textOf.get(a).length - textOf.get(b).length);
    const t0 = Date.now();
    for (let i = 0; i < order.length; i += batchSize) {
      const batch = order.slice(i, i + batchSize);
      const output = await extractor(batch.map((key) => textOf.get(key)), { pooling: 'mean', normalize: true });
      const data = output.data;
      const dims = output.dims[output.dims.length - 1];
      if (dims !== model.dims) throw new Error(`Model produced ${dims}-d vectors, expected ${model.dims}`);
      const entries = batch.map((key, j) => [key, Float32Array.from(data.subarray(j * dims, (j + 1) * dims))]);
      cache.append(entries);
      for (const [key, vector] of entries) cache.vectors.set(key, vector);
      const done = Math.min(i + batchSize, order.length);
      const rate = done / ((Date.now() - t0) / 1000);
      progress('embed', done, order.length, `${rate.toFixed(0)}/s, ~${seconds(((order.length - done) / rate) * 1000)} left`);
    }
    await extractor.dispose?.();
  }

  const out = new Float32Array(cards.length * model.dims);
  keys.forEach((key, i) => out.set(cache.vectors.get(key), i * model.dims));
  // Cards that changed leave their old vectors behind. Once those outnumber
  // the live ones by half, rewrite the cache with only what this build used.
  const live = new Set(keys);
  if (compact && cache.vectors.size > live.size * 1.5) {
    const kept = [...live].map((key) => [key, cache.vectors.get(key)]);
    cache.replace(kept);
    log(`  vector cache compacted to ${kept.length} entries`);
  }
  log(`  embedded in ${seconds(Date.now() - started)} (cache: ${cache.file.replace(`${CACHE}/`, '.cache/embeddings/')})`);
  return out;
}
