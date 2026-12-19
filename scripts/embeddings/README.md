# The "described alike" database

`public/embeddings/` holds a small, static database of text embeddings for about fifty thousand well-known books. The site reads it as one more opinion on which books belong together: alongside shared subjects, shelves and Wikidata genres, it knows which books are *described* alike.

The site never runs a model. Everything here was computed once, on a laptop, by the script in this folder, and committed. **If nobody ever rebuilds it, the committed files are used exactly as they are** — they don't expire and nothing fetches them from anywhere but the site itself. If the folder is missing or broken, the site simply behaves as if this layer didn't exist.

## Rebuilding it

```bash
npm install
npm run embeddings
```

That's all; no account, no key. The model runtime (`@huggingface/transformers` and the ONNX runtime under it, a few hundred megabytes) is this folder's own dependency, kept out of the site's install: `npm run embeddings` installs it into `scripts/embeddings/node_modules/` the first time, and the site's `npm install`, its build and its deploy never touch it. A first run takes roughly a quarter of an hour on a four-core laptop: about five minutes to read the corpus from Open Library, five to ten to embed it, and a few to find every book's neighbours. A re-run reuses everything cached and only embeds books whose text changed, so it takes a few minutes. Check the result with:

```bash
node scripts/embeddings/check.mjs
```

which re-reads the files through the format alone, checks them, and prints the closest books to a dozen famous ones and three random ones so you can see whether they make sense (a `·` marks a book with no description). When the build's `works.jsonl` and vector cache are still in `.cache/`, it also checks the rules below against them: lists run best first once undescribed books are demoted, no list names one book twice, and every stored similarity is the centred cosine it should be. Then commit `public/embeddings/`.

Options (`npm run embeddings -- --help`):

| Flag | Default | |
| --- | --- | --- |
| `--min-readers N` | 20 | Only works at least N Open Library members have put on a reading shelf (about 69,000 at 20). |
| `--dims N` | 128 | Dimensions stored after PCA. `0` (or the model's own size) stores the vectors whole. |
| `--neighbours N` | 24 | Neighbours stored per book. |
| `--refresh` | off | Fetch the corpus again instead of reusing the cached copy. |
| `--limit N` | off | Only the N most-read works: a quick try-out. Written to `.cache/embeddings/preview/` unless `--out` says otherwise. |
| `--model DIR` | all-MiniLM-L6-v2 | Any local model directory in the Hugging Face layout (`config.json`, `tokenizer.json`, `onnx/model.onnx`). Its name, size and checksum are recorded in the manifest. |
| `--out DIR` | `public/embeddings` | Where to write. |
| `--threads N` | all cores | Worker threads for the neighbour search. |

## What it does

1. **Corpus** (`corpus.mjs`). Every work with at least `--min-readers` readers, from Open Library's search, a thousand at a time, most-read first. Each response already carries the description, subjects, people, places and times, so there are no per-book requests. Requests are sequential, identify themselves only as a generic client, and back off on 429 and 5xx.
2. **Cards** (`cards.mjs`). One text per book, at most 190 words (about the 256 word pieces the model reads): a `Subjects:` line, then the description. Subjects go through the app's own cleaning (`src/graph/subjects.js`), plus a little more: compound headings are split, broad and foreign-language headings dropped, and so are headings about the edition rather than the book — "Correspondence", "Essays", "Authors and publishers", "Collected works", anthologies, readers and reading levels, "Juvenile literature" and its variants, large print, adaptations and tie-ins, prizes, "Classic literature", "… - general". These came in from omnibus and special editions: *Nineteen Eighty-Four*'s line carried "correspondence; authors and publishers; essays" from a volume of Orwell's letters. A card whose description is under ten words (or missing) is flagged as **undescribed**: to the model it is a subject list. About 28% of cards are. The description loses links, markup, anything after a `----` rule, `Contains:` lists, review quotes and edition or bestseller blurbs. **Titles and author names are left out on purpose** — and replaced with "this book" and "the author" in the description, including the shortened forms blurbs use ("Winston Churchill" for Winston S. Churchill) — because they would make *The Road* match *On the Road* and gather each writer's books into a clump. Books with neither a 25-word description nor three usable subjects are left out, as are non-English descriptions (the model reads English); a book with a non-English description stays if its subjects alone are enough.
3. **Embed** (`embed.mjs`). [all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) (Apache-2.0, 384 dimensions), run locally with transformers.js. The ONNX export is downloaded once from Chroma's public mirror, checked against a fixed sha256, and unpacked into `.cache/models/`; after that, loading anything remote is switched off. Inputs are cut at 256 word pieces, as the model was trained.
4. **Pack** (`pack.mjs`, `neighbours.mjs`). PCA to `--dims` fitted on the corpus (centred, so unrelated books score near zero), each vector scaled to int8. Neighbours come from an exact all-pairs search over the full 384-dimension vectors **after centring them the same way** (the corpus mean subtracted, then each made unit length again), split across worker threads. Centring matters: on the raw vectors every pair of cards shares a common direction, so unrelated books score about 0.22 and a raw similarity can't be read on the calibration's scale; centred, the stored similarities sit on the scale the calibration describes, about 0.06 below the int8 cosine of the same pair. Four rules then shape each list:
   - two records of the same book (same title and author surname, or near-identical text) don't list each other;
   - nor does a list name one book twice: when two candidates share a title and an author surname, or a title and a cosine above 0.95, the better placed stays and the next candidate takes the other's place (before this, 12% of lists named some book twice, such as two records of *Traction*);
   - at most three neighbours may share an author with the book (the same author record, or the same name spelled the same way);
   - in the list of a described book, an undescribed candidate is ranked at **0.85** of its cosine. Undescribed cards match each other far more readily than real descriptions do (their median best match is 0.79 against 0.57 between described cards), and a book that has a description is better served by others that do. The factor comes from the build's own corpus checked against Wikidata genres and main subjects: in the 0.5–0.6 band where most described books' closest matches sit, an undescribed neighbour agrees with Wikidata about as often as a described one at 0.82 of its cosine. At 0.85 undescribed books fill 3% of a described book's top six instead of 15%, and the share of top-six neighbours agreeing with Wikidata moves by less than half a point. An undescribed book's own list is ranked at face value: it has nothing better to offer. Only the order changes; the similarity stored is still the honest cosine, so a demoted neighbour can carry a higher similarity than the one above it.

   Books are grouped into shards of 150–400 by repeated two-way k-means splits, so the books on one map tend to share a few shards. Calibration percentiles are measured on the stored int8 vectors. The output directory is replaced whole, through a temp directory, so an interrupted run never leaves a half-written database.

## What is cached where

Everything lives under `.cache/` (git-ignored):

- `.cache/embeddings/corpus/min-20/` — the raw search pages. Delete, or pass `--refresh`, to refetch.
- `.cache/models/` — the model archive and its unpacked files.
- `.cache/embeddings/vectors-<model>-<hash>-<dims>.bin` — every vector computed so far, keyed by sha1 of the model and the card text.
- `.cache/embeddings/works.jsonl` — one line per book in the database: key, title, authors, author keys, reader count, raw subjects, the exact card that was embedded and `described` (whether the card has a description, which decides the demotion above, so the lists can be reproduced and checked). `dropped.jsonl` lists what was left out and why. Useful for judging the results.

## The files

All little-endian. `public/embeddings/`:

- `manifest.json` — format, `version` (the build date and the first eight hex digits of a sha1 over the shards in order and then `lookup.bin`, so no two builds share one; the site puts it on every file's URL to bust caches), the model with its source, checksum and licence, stored dimensions, row and shard counts, bytes per row, the corpus query, what a card contains, and calibration: cosine percentiles of random pairs (`random.p50`, `p90`, `p99`) and of each book's closest neighbour (`neighbour1.p50`, `p90`), measured on the stored int8 vectors the way the site measures them. `neighbour1.p90` was added later and is optional for a reader: a scale that ends at `neighbour1.p50` puts a third of the closest books at the top, and `p90` lets the very closest be told apart.
- `lookup.bin` — 8 bytes per book, sorted by work number: `uint32` the digits of `OL<n>W`, `uint16` shard, `uint16` row.
- `shards/000.bin`, `001.bin`, … — rows of `dims + 5 × neighbours` bytes: the int8 vector (largest component ±127; cosine is taken on these values directly), then `neighbours` × `uint32` work numbers (0 = empty, and only at the end), then `neighbours` × `uint8` similarities, `round(255 × max(0, cosine))`, where the cosine is taken on the full-precision vectors **centred on the corpus mean and renormalised**. That is the same centring the PCA applies before the int8 vectors are made, so a stored similarity reads on the manifest's calibration scale; it runs about 0.06 below the int8 cosine of the same pair (`check.mjs` reports the figure), because the small components PCA drops are mostly noise on which even close books disagree. Neighbours are in ranked order, best first, but the ranking demotes undescribed books (see above), so the similarities are not always in descending order: sort by them if you need that.
