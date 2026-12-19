/**
 * Builds a fixed set of maps against the fake network in a fresh process and
 * prints every node's score and every link's weight as JSON. The regression
 * lock in run.mjs runs this with the description index switched off and with
 * its files missing, and compares both against `no-embeddings.golden.json`,
 * which was captured from the code as it was before the index existed. If the
 * files aren't there, nothing about a map may change.
 *
 *   node test/snapshot.mjs [none|absent|disabled|fixture]
 *
 * `none` never loads the embeddings module at all (how the golden file was
 * made), `absent` lets the app look for the files and find a 404, and
 * `disabled` switches the index off before anything asks. `fixture` serves
 * the test index instead, so the lock can check which scores it may move.
 */
import { installFakeNetwork, serveEmbeddings, ctx } from './harness.mjs';
import { buildEmbeddingFixture } from './embeddings-fixture.mjs';

const mode = process.argv[2] || 'absent';
installFakeNetwork();

if (mode === 'disabled') {
  const embeddings = await import('../src/api/embeddings.js');
  embeddings.configureEmbeddings({ enabled: false });
}
// With the fixture index served, for checking what it may and may not touch.
if (mode === 'fixture') serveEmbeddings(buildEmbeddingFixture());

const build = await import('../src/graph/build.js');
const settle = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (x) => (typeof x === 'number' ? Number(x.toFixed(10)) : x);

function snapshot(g) {
  const nodes = g
    .mapNodes((id, attrs) => [id, round(attrs.score), attrs.hop ?? null])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const edges = g
    .mapEdges((_e, attrs, s, t) => {
      const [a, b] = s < t ? [s, t] : [t, s];
      // The description's part only appears where it had one, which is never
      // when the index is missing, so the golden file's shape is unchanged.
      const described = attrs.described != null ? [round(attrs.described)] : [];
      return [a, b, round(attrs.weight), attrs.relation || null, Boolean(attrs.genres), ...described];
    })
    .sort((x, y) => (x[0] + x[1] < y[0] + y[1] ? -1 : 1));
  return { nodes, edges };
}

const out = {};
// Each build is left to settle so the overlays it fires have all landed.
const book = await build.buildBookMap('OL1W', ctx);
await settle(1200);
out.book = snapshot(book.graph);

const subject = await build.buildSubjectMap(['Comic books, strips, etc'], ctx);
await settle(800);
out.subject = snapshot(subject.graph);

const genre = await build.buildCollectionMap('genre', 'Q1', ctx);
await settle(800);
out.genre = snapshot(genre.graph);

const trending = await build.buildTrendingMap(ctx);
await settle(800);
out.trending = snapshot(trending.graph);

const path = await build.buildPathMap({ kind: 'book', key: 'OL1W' }, { kind: 'book', key: 'OL6W' }, ctx);
out.path = { steps: path.path, ...snapshot(path.graph) };

const seed = book.graph.getNodeAttributes(book.seedId);
const related = await build.relatedBooks(seed, ctx, { subjects: 3, limit: 8 });
out.related = related.map((r) => [r.book.key, round(r.score)]);

await build.expandNode(book.graph, build.bookId('OL3W'), ctx, 5);
await settle(300);
out.expanded = snapshot(book.graph);

process.stdout.write(JSON.stringify(out));
