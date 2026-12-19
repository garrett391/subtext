import assert from 'node:assert/strict';
import { installFakeNetwork, ctx, calls } from './harness.mjs';

installFakeNetwork();

const {
  normalizeSubject,
  facetsOf,
  vectorOf,
  normOf,
  similarity,
  distinctiveSubjects,
} = await import('../src/graph/subjects.js');

const {
  parseLcc,
  parseShelf,
  shelfAgreement,
  lengthFactor,
} = await import('../src/graph/classification.js');

const {
  buildBookMap,
  buildAuthorMap,
  buildSubjectMap,
  buildCollectionMap,
  buildInfluenceMap,
  buildPathMap,
  buildTrendingMap,
  expandNode,
  relatedBooks,
  connectionBetween,
  genresBetween,
  authorDamping,
  bookId,
  authorId,
} = await import('../src/graph/build.js');

const { genreAgreement, genreWeights, sharedGenres } = await import('../src/graph/genres.js');
const wd = await import('../src/api/wikidata.js');
const wp = await import('../src/api/wikipedia.js');
const { cached } = await import('../src/api/cache.js');

let passed = 0;
const test = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.log(`FAIL  ${name}\n      ${err.message}`);
    process.exitCode = 1;
  }
};

console.log('\nSubjects');

await test('drops scanning metadata but keeps real headings', () => {
  assert.equal(normalizeSubject('Accessible book'), '');
  assert.equal(normalizeSubject('Protected DAISY'), '');
  assert.equal(normalizeSubject('nyt:graphic_books=2010-04-25'), '');
  assert.equal(normalizeSubject('  Graphic Novels. '), 'graphic novels');
});

await test('splits compound headings into facets', () => {
  const facets = facetsOf('Superheroes -- Comic books, strips, etc.').map((f) => f.facet);
  assert.ok(facets.includes('superheroes -- comic books, strips, etc'));
  assert.ok(facets.includes('superheroes'));
  assert.ok(facets.includes('comic books, strips, etc'));
});

await test('a specific heading outweighs a generic one', () => {
  const specific = vectorOf(['Autobiographical comics'], null);
  const generic = vectorOf(['Fiction'], null);
  assert.ok([...specific.values()][0] > [...generic.values()][0]);
});

await test('similar books score above unrelated ones', () => {
  const watchmen = vectorOf(['Superheroes', 'Graphic novels', 'Dystopias', 'Vigilantes'], null);
  const darkKnight = vectorOf(['Superheroes', 'Graphic novels', 'Vigilantes', 'Dystopias'], null);
  const cookery = vectorOf(['Cookery, French', 'Sauces'], null);
  const near = similarity(watchmen, darkKnight, normOf(watchmen), normOf(darkKnight));
  const far = similarity(watchmen, cookery, normOf(watchmen), normOf(cookery));
  assert.ok(near > 0.9, `expected a strong match, got ${near.toFixed(2)}`);
  assert.equal(far, 0);
});

await test("an uploader's namespace comes off a heading", () => {
  // "genre:high fantasy" is a private tag on 98 works; "high fantasy" is the
  // heading on nearly nine hundred.
  assert.equal(normalizeSubject('genre:high fantasy'), 'high fantasy');
  assert.equal(normalizeSubject('form:novel'), 'novel');
  assert.equal(normalizeSubject('collection:favourites'), '');
  assert.equal(normalizeSubject('series:A_Court_of_Thorns_and_Roses'), 'series:a court of thorns and roses');
  const picks = distinctiveSubjects(['genre:high fantasy', 'Thieves'], null, 4);
  assert.equal(picks.find((p) => p.key === 'high fantasy').subject, 'high fantasy');
});

await test('a series heading counts towards similarity but is never searched', () => {
  const a = vectorOf(['series:The Mistborn Saga', 'Magic'], null);
  const b = vectorOf(['series:The Mistborn Saga', 'Thieves'], null);
  assert.ok(similarity(a, b, normOf(a), normOf(b)) > 0, 'sharing a series should link two books');
  const picks = distinctiveSubjects(['series:The Mistborn Saga', 'Courts and courtiers'], null, 4).map((p) => p.key);
  assert.deepEqual(picks, ['courts and courtiers']);
});

await test('a long series under one heading is damped after its second volume', () => {
  assert.equal(authorDamping(1), 1);
  assert.equal(authorDamping(2), 1);
  assert.ok(authorDamping(3) < 1);
  assert.ok(authorDamping(28) < 0.1, 'the twenty-eighth volume should count for almost nothing');
});

await test('distinctive subjects drop restatements of each other', () => {
  const picks = distinctiveSubjects(
    ['Superheroes', 'Superheroes -- Comic books', 'Fiction', 'Dystopias'],
    null,
    4,
  ).map((p) => p.key);
  assert.ok(picks.includes('dystopias'));
  assert.equal(picks.filter((p) => p.includes('superheroes')).length, 1);
});

console.log('\nGenres');

await test('a pair nobody can check is left alone, not marked different', () => {
  assert.equal(genreAgreement([], [{ label: 'space opera' }]), null);
  assert.equal(genreAgreement([{ label: 'space opera' }], [{ label: 'memoir' }]), 0);
  assert.equal(genreAgreement([{ label: 'space opera' }], [{ label: 'space opera' }]), 1);
});

await test('a genre that only names the form counts for nothing', () => {
  assert.equal(genreAgreement([{ label: 'novel' }], [{ label: 'novel' }]), null);
  assert.deepEqual(sharedGenres([{ label: 'novel' }, { label: 'gothic fiction' }], [{ label: 'novel' }, { label: 'gothic fiction' }]), ['gothic fiction']);
});

await test('a genre on two books says more than one on the whole map', () => {
  const lists = [
    [{ label: 'science fiction' }, { label: 'planetary romance' }],
    [{ label: 'science fiction' }, { label: 'planetary romance' }],
    [{ label: 'science fiction' }],
    [{ label: 'science fiction' }],
    [{ label: 'science fiction' }],
  ];
  const weights = genreWeights(lists);
  assert.ok(weights.get('planetary romance') > weights.get('science fiction'));
  const rare = genreAgreement(lists[0], lists[1], weights);
  const common = genreAgreement(lists[2], lists[3], weights);
  assert.ok(rare > common, `${rare} should beat ${common}`);
});

console.log('\nShelves');

await test('reads a call number into class, number and author', () => {
  const mistborn = parseLcc('PS-3619.00000000.A533 M57 2006');
  assert.equal(mistborn.subclass, 'PS');
  assert.equal(mistborn.root, 'P');
  assert.equal(mistborn.number, 3619);
  assert.equal(mistborn.cutter, 'A533');
  // PS3600-3626 is "individual authors who began publishing in 2001 or later",
  // numbered by surname initial. The number is a person, not a subject.
  assert.equal(mistborn.biographical, true);
  assert.equal(mistborn.period, '2001-');
});

await test('a number nobody assigned reads as no number at all', () => {
  assert.equal(parseLcc('LC-0000.000000'), null);
  assert.equal(parseLcc(''), null);
});

await test('proximity counts in a topical range but not in an author range', () => {
  const comics = (n) => parseShelf([`PN-${n}.00000000`], null);
  const american = (n) => parseShelf([`PS-${n}.00000000`], null);
  // PN6727 and PN6737 are ten apart and both comics.
  const near = shelfAgreement(comics('6727'), comics('6737'));
  const far = shelfAgreement(comics('6072'), comics('6737'));
  assert.ok(near > 0.9, `neighbouring comics scored ${near.toFixed(2)}`);
  assert.ok(far < 0.45, `distant classes scored ${far.toFixed(2)}`);

  // PS3551 and PS3569 are eighteen apart, which is the distance from A to S.
  // Asimov and Simmons are not eighteen units of anything apart.
  const asimov = shelfAgreement(american('3551'), american('3569'));
  const sanderson = shelfAgreement(american('3551'), american('3619'));
  assert.ok(asimov < near, 'an author range was scored as though it were topical');
  // Same literature and the same generation of it still beats a later one.
  assert.ok(asimov > sanderson, `${asimov.toFixed(2)} should beat ${sanderson.toFixed(2)}`);
});

await test('separates a novel from a work of theory on the same subject', () => {
  // Both are catalogued under "feminism"; only the call number knows that one
  // of them is fiction.
  const stepfordWives = parseShelf(['PS-3523.00000000.E793 S8'], ['813.54']);
  const theory = parseShelf(['HQ-1154.00000000.F79'], ['305.42']);
  assert.equal(shelfAgreement(stepfordWives, theory), 0);
});

await test('an unclassified book is unknown rather than badly filed', () => {
  const shelved = parseShelf(['PN-6737.00000000'], ['741.5973']);
  assert.equal(parseShelf([], []), null);
  assert.equal(shelfAgreement(null, shelved), null);
});

await test('picks the commonest call number out of a pile of editions', () => {
  const watchmen = parseShelf(
    ['PN-6728.00000000.W3 M821 1987', 'PN-6738.00000000', 'PN-6737.00000000.M66 W38 1987', 'PN-6737.00000000.M66W38 2005'],
    ['741.5941', '741.5', '741.5942', '741.5973'],
  );
  assert.equal(watchmen.lcc.number, 6737);
  // Where the libraries disagree past 741.5, 741.5 is what they agree on.
  assert.equal(watchmen.ddc.digits, '7415');
});

await test('prefers the more specific Dewey number when nothing else separates them', () => {
  // The Stepford Wives is filed at both 813.54 and 810, once each.
  assert.equal(parseShelf([], ['813.54', '810']).ddc.digits, '81354');
  assert.equal(parseShelf([], ['810', '813.54']).ddc.digits, '81354');
});

await test('drops a single stray call number in favour of the majority', () => {
  // The real record for The Stepford Wives carries eight PS3523s, four PZ4s and
  // one PR6019 — Ira Levin filed, once, in the middle of James Joyce.
  const stepfordWives = parseShelf(
    [
      'PS-3523.00000000.E7993 S73 2004', 'PS-3523.00000000.E7993', 'PS-3523.00000000.E7993 St3',
      'PS-3523.00000000.E7993 St4', 'PS-3523.00000000.E7993 St', 'PZ-0004.00000000.L664 St4',
      'PZ-0004.00000000.L664', 'PR-6019.00000000.O9',
    ],
    ['813.54'],
  );
  assert.equal(stepfordWives.lcc.subclass, 'PS');
  assert.equal(stepfordWives.lcc.number, 3523);
});

await test('length holds back a mismatch but never invents a match', () => {
  assert.equal(lengthFactor(240, 280), 1);
  assert.equal(lengthFactor(300, 0), 1, 'a missing page count must not penalise');
  assert.ok(lengthFactor(96, 587) < 0.9, 'a mini-comic and a long graphic novel are different objects');
  assert.ok(lengthFactor(96, 587) > 0.8, 'length must stay a nudge, not a verdict');
});

console.log('\nBook maps');

const bookMap = await buildBookMap('OL1W', ctx);

await test('puts the seed at the centre and neighbours around it', () => {
  assert.equal(bookMap.seedLabel, 'Watchmen');
  assert.equal(bookMap.seedSubtitle, 'Alan Moore');
  assert.equal(bookMap.seedId, bookId('OL1W'));
  assert.ok(bookMap.graph.order > 4, `only ${bookMap.graph.order} nodes`);
  assert.ok(bookMap.graph.getNodeAttribute(bookMap.seedId, 'seed'));
});

await test('ranks the closest book highest', () => {
  const ranked = bookMap.graph
    .filterNodes((id) => id !== bookMap.seedId)
    .map((id) => ({ label: bookMap.graph.getNodeAttribute(id, 'label'), score: bookMap.graph.getNodeAttribute(id, 'score') }))
    .sort((a, b) => b.score - a.score);
  assert.ok(
    ['V for Vendetta', 'The Dark Knight Returns'].includes(ranked[0].label),
    `top match was ${ranked[0].label}`,
  );
});

await test('a book carries its shelf and its length onto the map', () => {
  const watchmen = bookMap.graph.getNodeAttributes(bookId('OL1W'));
  assert.equal(watchmen.shelf.lcc.subclass, 'PN');
  assert.equal(watchmen.pages, 416);
  // Jimmy Corrigan has no call number in the fixture, and still made the map.
  const unshelved = bookMap.graph.getNodeAttributes(bookId('OL9W'));
  assert.equal(unshelved.shelf, null);
  assert.ok(unshelved.score > 0, 'an unclassified book was scored out of existence');
});

await test('the shelf separates the comics from the prose novels', () => {
  // Watchmen, 1984 and Brave New World all share "Dystopias" and "Fiction", so
  // subjects alone put the two novels close to the comic. PN against PR says
  // one of these is not like the others.
  const link = (a, b) => {
    const edge = bookMap.graph.edge(bookId(a), bookId(b));
    return edge ? bookMap.graph.getEdgeAttribute(edge, 'weight') : 0;
  };
  const novelToNovel = link('OL7W', 'OL8W');
  const comicToNovel = link('OL1W', 'OL7W');
  assert.ok(novelToNovel > 0, '1984 and Brave New World should be linked');
  assert.ok(
    novelToNovel > comicToNovel,
    `two dystopian novels (${novelToNovel.toFixed(2)}) should sit closer than a novel and a comic (${comicToNovel.toFixed(2)})`,
  );
});

await test('links neighbours to each other, not only to the seed', () => {
  const withoutSeed = bookMap.graph.filterEdges(
    (_e, _a, source, target) => source !== bookMap.seedId && target !== bookMap.seedId,
  );
  assert.ok(withoutSeed.length > 0, 'the map is a star, not a network');
});

await test('caps how many links any one book carries', () => {
  let worst = 0;
  bookMap.graph.forEachNode((id) => {
    if (id !== bookMap.seedId) worst = Math.max(worst, bookMap.graph.degree(id));
  });
  assert.ok(worst <= 16, `one book carries ${worst} links`);
});

await test('explains a link with the subjects behind it', () => {
  const shared = connectionBetween(bookMap.graph, bookId('OL5W'), bookMap.seedId);
  assert.ok(shared.includes('superheroes'), `got ${JSON.stringify(shared)}`);
});

await test('lays Wikidata genres over the books and lifts the pairs that share one', async () => {
  // The overlay is fired without being awaited, so give it a turn to land.
  await new Promise((r) => setTimeout(r, 50));
  const orwell = bookMap.graph.getNodeAttributes(bookId('OL7W'));
  assert.ok(orwell.genres.some((g) => g.label === 'dystopian fiction'), `got ${JSON.stringify(orwell.genres)}`);
  const edge = bookMap.graph.edge(bookId('OL7W'), bookId('OL8W'));
  assert.ok(edge, '1984 and Brave New World should be linked');
  assert.ok(bookMap.graph.getEdgeAttribute(edge, 'genres'), 'the shared genre did not lift the link');
  assert.deepEqual(genresBetween(bookMap.graph, bookId('OL5W'), bookMap.seedId), ['superhero fiction']);
});

await test('draws Wikidata’s book-to-book claims as arrows from the earlier book', async () => {
  // This overlay fetches the books it brings along, so it lands after the genres do.
  for (let i = 0; i < 40 && !bookMap.graph.hasNode(bookId('OL11W')); i++) await new Promise((r) => setTimeout(r, 50));
  const edge = bookMap.graph.edge(bookId('OL7W'), bookId('OL2W'));
  assert.ok(edge, 'Nineteen Eighty-Four and V for Vendetta should be linked');
  const attrs = bookMap.graph.getEdgeAttributes(edge);
  assert.equal(attrs.relation, 'inspiredBy');
  assert.equal(attrs.influence, true);
  assert.equal(attrs.from, bookId('OL7W'));
  assert.equal(attrs.to, bookId('OL2W'));
});

await test('brings a book onto its source’s map on lineage alone', async () => {
  // Doomsday Clock shares no subject with anything, so only the claim put it here.
  const sequel = bookId('OL11W');
  assert.ok(bookMap.graph.hasNode(sequel), 'the sequel was not brought onto the map');
  assert.equal(bookMap.graph.getNodeAttribute(sequel, 'lineage'), true);
  assert.ok(!bookMap.graph.hasNode(bookId('OL110W')), 'a merged-away ID was drawn as a second book');
  const attrs = bookMap.graph.getEdgeAttributes(bookMap.graph.edge(bookMap.seedId, sequel));
  assert.equal(attrs.relation, 'follows');
  assert.equal(attrs.from, bookMap.seedId);
  assert.equal(attrs.overlap, null);
});

await test('follows a merged record to the book it became', async () => {
  // Wikidata's ID for it is one Open Library has retired; the map has the survivor.
  const freighter = bookId('OL12W');
  for (let i = 0; i < 40 && !bookMap.graph.hasNode(freighter); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(bookMap.graph.hasNode(freighter), 'the merged record was not followed');
  assert.ok(!bookMap.graph.hasNode(bookId('OL120W')));
  const attrs = bookMap.graph.getEdgeAttributes(bookMap.graph.edge(bookMap.seedId, freighter));
  assert.equal(attrs.relation, 'basedOn');
  assert.equal(attrs.to, freighter);
});

await test('lineage only brings books to the map they belong to', async () => {
  const other = await buildBookMap('OL5W', ctx);
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(other.graph.hasNode(bookId('OL1W')), 'Watchmen should sit beside The Dark Knight Returns');
  assert.ok(!other.graph.hasNode(bookId('OL11W')), 'a neighbour’s sequel was brought along');
});

await test('reads a claim from either end and keeps one link per pair', async () => {
  const both = await wd.lineageOf(['OL1W', 'OL11W', 'OL2W']);
  assert.deepEqual(
    both.edges.map((e) => [e.from.key, e.to.key, e.relation]).sort(),
    [['OL1W', 'OL11W', 'follows'], ['OL1W', 'OL120W', 'basedOn'], ['OL7W', 'OL2W', 'inspiredBy']],
  );
  // One book under two IDs is one end, known by the ID it was asked about.
  const sequel = both.edges.find((e) => e.relation === 'follows').to;
  assert.equal(sequel.key, 'OL11W');
  assert.deepEqual(sequel.keys, ['OL11W', 'OL110W']);
  const unasked = (await wd.lineageOf(['OL1W'])).edges.find((e) => e.relation === 'follows').to;
  assert.deepEqual(unasked.keys, ['OL11W', 'OL110W'], 'the older record should come first');
  const orwell = both.edges.find((e) => e.from.key === 'OL7W');
  assert.equal(orwell.from.label, 'Nineteen Eighty-Four');
  assert.deepEqual((await wd.lineageOf([])).edges, []);
});

await test('a book Wikidata has never heard of keeps its place', () => {
  const unknown = bookMap.graph.getNodeAttributes(bookId('OL9W'));
  assert.deepEqual(unknown.genres, []);
  assert.ok(bookMap.graph.degree(bookId('OL9W')) > 0, 'an unresolved book lost its links');
  assert.deepEqual(genresBetween(bookMap.graph, bookId('OL9W'), bookMap.seedId), []);
});

await test('a book with no subjects on record says so', async () => {
  await assert.rejects(() => buildBookMap('OL999W', ctx), /no work with the ID/);
});

console.log('\nAuthor maps');

const authorMap = await buildAuthorMap('OL1A', ctx);

await test('maps writers rather than books', () => {
  assert.equal(authorMap.seedLabel, 'Alan Moore');
  authorMap.graph.forEachNode((_id, attrs) => assert.equal(attrs.kind, 'author'));
  assert.ok(authorMap.graph.order > 2);
});

await test('leaves the author off their own map', () => {
  assert.equal(authorMap.graph.filterNodes((_id, a) => a.key === 'OL1A' && !a.seed).length, 0);
});

await test('lays Wikidata influence over the subject links, pointing the right way', async () => {
  // The overlay is fired without being awaited, so give it a turn to land.
  await new Promise((r) => setTimeout(r, 50));
  const influence = authorMap.graph.filterEdges((_e, attrs) => attrs.influence);
  assert.ok(influence.length > 0, 'no influence edges were drawn');
  const edge = influence[0];
  const attrs = authorMap.graph.getEdgeAttributes(edge);
  assert.ok(attrs.from && attrs.to && attrs.from !== attrs.to);
  // Alan Moore influenced Frank Miller, not the other way round.
  const millerEdge = authorMap.graph.edge(authorId('OL1A'), authorId('OL4A'));
  if (millerEdge) {
    assert.equal(authorMap.graph.getEdgeAttribute(millerEdge, 'from'), authorId('OL1A'));
  }
});

console.log('\nSubject maps');

const subjectMap = await buildSubjectMap(['Graphic novels', 'Dystopias'], ctx);

await test('ranks books answering both subjects above books answering one', () => {
  const scored = subjectMap.graph.mapNodes((id, attrs) => ({ label: attrs.label, matches: attrs.matches, score: attrs.score }));
  const both = scored.filter((s) => s.matches === 2);
  const one = scored.filter((s) => s.matches === 1);
  assert.ok(both.length > 0, 'nothing matched both subjects');
  assert.ok(Math.min(...both.map((s) => s.score)) >= Math.max(...one.map((s) => s.score)) - 1e-9);
});

await test('reports how big each subject is', () => {
  assert.equal(subjectMap.counts.length, 2);
  assert.ok(subjectMap.counts.every((c) => c.workCount > 0));
});

await test('an unknown subject fails with an explanation', async () => {
  await assert.rejects(() => buildSubjectMap(['zzzz nothing'], ctx), /nothing filed under/i);
});

console.log('\nGenre maps');

const genreMap = await buildCollectionMap('genre', 'Q1', ctx);

await test('draws everything Wikidata files under a genre, named after it', () => {
  assert.equal(genreMap.seedLabel, 'superhero fiction');
  assert.equal(genreMap.seedId, null);
  assert.ok(genreMap.graph.hasNode(bookId('OL1W')), 'Watchmen missing');
  assert.ok(genreMap.graph.hasNode(bookId('OL5W')), 'The Dark Knight Returns missing');
  assert.equal(genreMap.collection.drawn, 2);
  assert.equal(genreMap.collection.kind, 'genre');
});

await test('a writer filed under the genre is not drawn as a book', () => {
  genreMap.graph.forEachNode((_id, attrs) => assert.equal(attrs.kind, 'book'));
  assert.ok(!genreMap.graph.hasNode(authorId('OL1A')));
  assert.ok(!genreMap.graph.hasNode(bookId('OL1A')));
});

await test('stale work IDs are followed to the merged record, and the better known sits bigger', async () => {
  const dystopias = await buildCollectionMap('genre', 'Q3', ctx);
  assert.equal(dystopias.graph.order, 2, `drew ${dystopias.graph.order} books`);
  assert.ok(dystopias.graph.hasNode(bookId('OL8W')), 'Brave New World missing');
  assert.ok(!dystopias.graph.hasNode(bookId('OL80W')) && !dystopias.graph.hasNode(bookId('OL81W')), 'a stale work ID was drawn');
  assert.equal(dystopias.collection.known, 2);
  const orwell = dystopias.graph.getNodeAttribute(bookId('OL7W'), 'score');
  const huxley = dystopias.graph.getNodeAttribute(bookId('OL8W'), 'score');
  assert.ok(orwell > huxley, `expected 1984 (${orwell}) above Brave New World (${huxley})`);
  assert.ok(dystopias.graph.edge(bookId('OL7W'), bookId('OL8W')), 'the two dystopias were not linked');
});

await test('a genre with nothing under it says so', async () => {
  await assert.rejects(() => buildCollectionMap('genre', 'Q999', ctx), /files nothing/i);
});

console.log('\nAward, theme and setting maps');

await test('an award map draws the winners, each with the year it won', async () => {
  const hugo = await buildCollectionMap('award', 'Q9', ctx);
  assert.equal(hugo.seedLabel, 'Hugo Award for Best Graphic Story');
  assert.equal(hugo.collection.kind, 'award');
  assert.ok(hugo.graph.hasNode(bookId('OL1W')) && hugo.graph.hasNode(bookId('OL5W')), 'a winner is missing');
  assert.equal(hugo.graph.getNodeAttribute(bookId('OL1W'), 'awarded'), 1988);
  assert.equal(hugo.graph.getNodeAttribute(bookId('OL5W'), 'awarded'), 1987);
  // An award is not a genre, so the genre pills stay honest.
  assert.ok(!hugo.graph.getNodeAttribute(bookId('OL1W'), 'genres').some((g) => g.qid === 'Q9'));
});

await test('a theme map draws everything with that main subject', async () => {
  const totalitarianism = await buildCollectionMap('theme', 'Q11', ctx);
  assert.equal(totalitarianism.seedLabel, 'totalitarianism');
  assert.ok(totalitarianism.graph.hasNode(bookId('OL7W')) && totalitarianism.graph.hasNode(bookId('OL8W')), 'a book is missing');
  assert.equal(totalitarianism.graph.getNodeAttribute(bookId('OL7W'), 'awarded'), null);
});

await test('a setting map draws everything Wikidata says is set there', async () => {
  const newYork = await buildCollectionMap('setting', 'Q60', ctx);
  assert.equal(newYork.seedLabel, 'New York City');
  assert.equal(newYork.collection.kind, 'setting');
  for (const key of ['OL1W', 'OL5W', 'OL3W']) assert.ok(newYork.graph.hasNode(bookId(key)), `${key} is missing`);
  assert.ok(!newYork.graph.hasNode(bookId('OL7W')), 'a book set in London turned up in New York');
  await assert.rejects(() => buildCollectionMap('setting', 'Q999', ctx), /as set in/);
});

await test('an empty award, and a kind of map that does not exist, both say so', async () => {
  await assert.rejects(() => buildCollectionMap('award', 'Q999', ctx), /records no book/i);
  await assert.rejects(() => buildCollectionMap('shelf', 'Q1', ctx), /doesn't draw maps/i);
});

await test('a genre, award or theme named rather than identified is told apart by its description', async () => {
  assert.equal((await wd.collectionByName('award', 'hugo award'))?.qid, 'Q9');
  assert.equal((await wd.collectionByName('theme', 'totalitarianism'))?.qid, 'Q11');
  assert.equal((await wd.collectionByName('genre', 'dystopian'))?.qid, 'Q3');
  assert.equal((await wd.collectionByName('setting', 'london'))?.qid, 'Q84');
  assert.equal(await wd.collectionByName('shelf', 'anything'), null);
});

await test('the search box is offered genres, awards and places, never writers or themes', async () => {
  assert.deepEqual((await wd.searchCollections('london')).map((h) => [h.kind, h.qid]), [['setting', 'Q84']]);
  assert.deepEqual((await wd.searchCollections('england')).map((h) => [h.kind, h.qid]), [['setting', 'Q21']]);
  assert.deepEqual((await wd.searchCollections('hugo')).map((h) => [h.kind, h.qid]), [['award', 'Q9']]);
  assert.deepEqual((await wd.searchCollections('superhero')).map((h) => [h.kind, h.qid]), [['genre', 'Q1']]);
  assert.deepEqual(await wd.searchCollections('moore'), []);
  assert.deepEqual(await wd.searchCollections('maus'), [], 'a book was offered as a genre');
  assert.deepEqual(await wd.searchCollections('totalitarianism'), []);
  assert.deepEqual(await wd.searchCollections('hu'), []);
});

console.log('\nOne book on Wikidata');

await test('reads first publication, language, series and awards in one query', async () => {
  const before = calls.sparql;
  const persepolis = await wd.workFacts('OL4W');
  assert.equal(calls.sparql, before + 1);
  assert.equal(persepolis.year, 2000);
  assert.equal(persepolis.language.label, 'French');
  assert.deepEqual(persepolis.series, { qid: 'Q13', label: 'Persepolis', ordinal: 1 });
  assert.equal(persepolis.article, 'https://en.wikipedia.org/wiki/Persepolis_(comics)');

  const watchmen = await wd.workFacts('OL1W');
  assert.deepEqual(watchmen.awards, [{ qid: 'Q9', label: 'Hugo Award for Best Graphic Story', year: 1988 }]);
  assert.ok(watchmen.themes.some((t) => t.label === 'vigilantism'));
  assert.deepEqual(watchmen.settings, [{ qid: 'Q60', label: 'New York City' }]);
  // The place more of the world has heard of comes first.
  assert.deepEqual((await wd.workFacts('OL3W')).settings.map((p) => p.label), ['New York City', 'Rego Park']);
  assert.ok(watchmen.genres.some((g) => g.label === 'superhero fiction'));
});

await test('a book Wikidata has never heard of comes back empty rather than null', async () => {
  const unknown = await wd.workFacts('OL2W');
  assert.ok(unknown && !unknown.qid && !unknown.year && !unknown.awards.length, JSON.stringify(unknown));
  assert.equal(await wd.workFacts('OL1A'), null);
});

await test("reads Wikidata's years, including the ones before the common era", () => {
  assert.equal(wd.yearOfTime('1965-01-01T00:00:00Z'), 1965);
  assert.equal(wd.yearOfTime('-0800-01-01T00:00:00Z'), -800);
  assert.equal(wd.yearOfTime('0800-01-01T00:00:00Z'), 800);
  assert.equal(wd.yearOfTime(''), null);
});

await test("a writer's prizes come back best known first, without the honorary doctorate", async () => {
  const moore = await wd.authorFacts('Q205721');
  assert.deepEqual(moore.awards, [{ qid: 'Q9', label: 'Hugo Award for Best Graphic Story', years: [1988] }]);
});

console.log('\nWikipedia');

await test('fetches the lead of an article Wikidata named, and nothing for one it did not', async () => {
  const summary = await wp.summaryFor('https://en.wikipedia.org/wiki/Jimmy_Corrigan,_the_Smartest_Kid_on_Earth');
  assert.match(summary.extract, /graphic novel by Chris Ware/);
  assert.equal(summary.url, 'https://en.wikipedia.org/wiki/Jimmy_Corrigan,_the_Smartest_Kid_on_Earth');
  assert.equal(await wp.summaryFor('https://en.wikipedia.org/wiki/Nobody_Wrote_This'), null);
  assert.equal(await wp.summaryFor('https://example.com/not-wikipedia'), null);
  assert.equal(wp.articleTitle('https://en.wikipedia.org/wiki/Dune_(novel)#Plot'), 'Dune_(novel)');
});

console.log('\nCache');

await test("a service that couldn't be asked is asked again next time", async () => {
  let shrugged = 0;
  const shrug = () => cached('test:shrug', async () => ((shrugged += 1), null));
  await shrug();
  await shrug();
  assert.equal(shrugged, 2);
  let answered = 0;
  const answer = () => cached('test:answer', async () => ((answered += 1), 'yes'));
  await answer();
  await answer();
  assert.equal(answered, 1);
});

console.log('\nInfluence maps');

const influenceMap = await buildInfluenceMap('OL1A', ctx);

await test('reaches back and forward from the seed', () => {
  assert.equal(influenceMap.seedLabel, 'Alan Moore');
  const gens = influenceMap.graph.mapNodes((_id, attrs) => attrs.gen);
  assert.ok(gens.some((g) => g < 0), 'nobody earlier than the seed');
  assert.ok(gens.some((g) => g > 0), 'nobody later than the seed');
});

await test('follows the line a second generation back', () => {
  const labels = influenceMap.graph.mapNodes((_id, attrs) => attrs.label);
  // Swift influenced Orwell, who influenced Moore.
  assert.ok(labels.includes('Jonathan Swift'), `second hop missing from ${JSON.stringify(labels)}`);
  const swift = influenceMap.graph.findNode((_id, a) => a.label === 'Jonathan Swift');
  assert.ok(influenceMap.graph.getNodeAttribute(swift, 'gen') <= -1);
});

await test('every edge is directed and carries its orientation', () => {
  influenceMap.graph.forEachEdge((_e, attrs) => {
    assert.ok(attrs.influence);
    assert.ok(attrs.from && attrs.to);
  });
});

await test('keeps a writer with no Open Library record, keyed by Wikidata', () => {
  const adams = influenceMap.graph.findNode((_id, a) => a.label === 'Douglas Adams');
  assert.ok(adams, 'Douglas Adams was dropped');
  assert.equal(influenceMap.graph.getNodeAttribute(adams, 'openLibrary'), null);
});

await test('sizes writers by how much runs through them', () => {
  const scores = influenceMap.graph.mapNodes((id, attrs) => (attrs.seed ? 1 : attrs.score));
  assert.ok(Math.max(...scores) <= 1 && Math.min(...scores) > 0);
});

console.log('\nPaths');

const path = await buildPathMap({ kind: 'book', key: 'OL1W' }, { kind: 'book', key: 'OL6W' }, ctx);

await test('finds a route and anchors both ends', () => {
  assert.equal(path.fromLabel, 'Watchmen');
  assert.equal(path.toLabel, 'Fun Home');
  assert.ok(path.path.length >= 2);
  assert.equal(path.path[0], bookId('OL1W'));
  assert.equal(path.path.at(-1), bookId('OL6W'));
  assert.equal(path.graph.getNodeAttribute(path.path[0], 'anchor'), 'start');
  assert.equal(path.graph.getNodeAttribute(path.path.at(-1), 'anchor'), 'end');
});

await test('every step of the route survives into the drawn map', () => {
  for (const id of path.path) assert.ok(path.graph.hasNode(id), `${id} was trimmed away`);
  for (let i = 0; i < path.path.length - 1; i++) {
    assert.ok(path.graph.edge(path.path[i], path.path[i + 1]), `no link between steps ${i} and ${i + 1}`);
  }
});

await test('an author at one end becomes their most republished book', async () => {
  const mixed = await buildPathMap({ kind: 'author', key: 'OL6A' }, { kind: 'book', key: 'OL6W' }, ctx);
  assert.equal(mixed.fromLabel, 'Nineteen Eighty-Four');
  assert.equal(mixed.converted.length, 1);
  assert.equal(mixed.converted[0].from, 'George Orwell');
  assert.equal(mixed.converted[0].to, 'Nineteen Eighty-Four');
});

console.log('\nReader signals');

await test('books carry how many readers logged them and how many syllabi assign them', () => {
  const watchmen = bookMap.graph.getNodeAttributes(bookId('OL1W'));
  assert.equal(watchmen.readers, 74 * 25);
  assert.equal(watchmen.syllabi, 120);
});

await test('a count search left out stays unknown, and an absent syllabus count reads as none', async () => {
  const ol = await import('../src/api/openlibrary.js');
  const [unread, untaught] = await ol.booksByKeys(['OL9W', 'OL2W']).then((books) => [
    books.find((b) => b.key === 'OL9W'),
    books.find((b) => b.key === 'OL2W'),
  ]);
  assert.equal(unread.readers, null);
  assert.equal(untaught.syllabi, null);
  assert.ok(untaught.readers > 0);
});

const trendingMap = await buildTrendingMap(ctx);

await test('the trending map draws the week in order, skipping what is not a work', () => {
  const ranks = trendingMap.graph
    .filterNodes((_id, attrs) => attrs.trending)
    .map((id) => trendingMap.graph.getNodeAttributes(id))
    .sort((a, b) => a.trending - b.trending);
  assert.equal(ranks[0].key, 'OL7W');
  assert.equal(ranks[0].trending, 1, 'the edition at the top is not counted as a rank');
  assert.ok(!trendingMap.graph.hasNode(bookId('OL404W')));
  assert.equal(trendingMap.trending.listed, 8);
  assert.equal(trendingMap.trending.drawn, 7);
  for (let i = 1; i < ranks.length; i += 1) assert.ok(ranks[i - 1].score > ranks[i].score, 'higher on the list, bigger');
  assert.equal(trendingMap.seedId, null);
});

await test('the trending books are wired together like any other map', () => {
  assert.ok(trendingMap.graph.size > 0);
});

console.log('\nGrowing a map');

await test('adds new books and wires them in', async () => {
  const before = bookMap.graph.order;
  const added = await expandNode(bookMap.graph, bookId('OL3W'), ctx, 5);
  assert.ok(bookMap.graph.order >= before);
  assert.ok(added >= 0);
  assert.ok(bookMap.graph.getNodeAttribute(bookId('OL3W'), 'expanded'));
});

await test('the panel list ranks by overlap and excludes the book itself', async () => {
  const seed = bookMap.graph.getNodeAttributes(bookId('OL1W'));
  const related = await relatedBooks(seed, ctx, { subjects: 3, limit: 6 });
  assert.ok(related.length > 0);
  assert.ok(!related.some((r) => r.book.key === 'OL1W'));
  assert.ok(related[0].score >= related.at(-1).score);
});

console.log('\nRequests');

await test('caches, so the same subject is never fetched twice', () => {
  const seen = new Map();
  for (const call of calls.openLibrary) seen.set(call, (seen.get(call) || 0) + 1);
  const repeated = [...seen.entries()].filter(([, n]) => n > 1);
  assert.equal(repeated.length, 0, `repeated: ${JSON.stringify(repeated.slice(0, 3))}`);
});

console.log('\nDescription index');

const { execFileSync } = await import('node:child_process');
const { readFileSync } = await import('node:fs');
const embeddings = await import('../src/api/embeddings.js');
const { buildLikeMap, withEmbedding, EMBED_WEIGHT, EmptyMapError } = await import('../src/graph/build.js');
const { serveEmbeddings } = await import('./harness.mjs');
const { buildEmbeddingFixture, FIXTURE_GUESTS, FIXTURE_VECTORS } = await import('./embeddings-fixture.mjs');

const golden = readFileSync(new URL('./no-embeddings.golden.json', import.meta.url), 'utf8');
const snapshotIn = (mode) => execFileSync(process.execPath, [new URL('./snapshot.mjs', import.meta.url).pathname, mode], { encoding: 'utf8' });

await test('without the index files every score is what it was before the index existed', () => {
  // A fresh process each, so nothing learned by the maps above leaks in.
  assert.equal(snapshotIn('absent'), golden, 'a map changed when the index files were missing');
  assert.equal(snapshotIn('disabled'), golden, 'a map changed with the index switched off');
});

await test('a missing index costs one request, once, and every question about it says nothing', async () => {
  // Every map above was built with the files missing.
  assert.deepEqual(calls.embeddings, ['manifest.json']);
  assert.equal(await embeddings.embeddingIndex(), null);
  assert.equal((await embeddings.vectorsFor(['OL1W'])).size, 0);
  assert.equal(await embeddings.inIndex('OL1W'), false);
  assert.equal(embeddings.calibrated(0.9), null);
  assert.deepEqual(calls.embeddings, ['manifest.json']);
});

const serveIndex = (files = buildEmbeddingFixture()) => {
  serveEmbeddings(files);
  embeddings.configureEmbeddings();
  calls.embeddings = [];
};

await test('a manifest in the wrong shape is treated as no index at all', async () => {
  const broken = (change) => {
    const files = buildEmbeddingFixture();
    files.set('manifest.json', change(structuredClone(files.get('manifest.json'))));
    return files;
  };
  for (const change of [
    (m) => ({ ...m, format: 2 }),
    (m) => ({ ...m, rowBytes: m.rowBytes + 1 }),
    (m) => ({ ...m, calibration: { random: { p50: 0.9 }, neighbour1: { p50: 0.4 } } }),
    () => 'not a manifest',
  ]) {
    serveIndex(broken(change));
    assert.equal(await embeddings.embeddingIndex(), null);
    assert.equal((await embeddings.vectorsFor(['OL1W'])).size, 0);
  }
  // A lookup table that doesn't match the manifest's count is no lookup.
  const short = buildEmbeddingFixture();
  short.set('lookup.bin', short.get('lookup.bin').slice(0, 8));
  serveIndex(short);
  assert.ok(await embeddings.embeddingIndex());
  assert.equal((await embeddings.vectorsFor(['OL1W'])).size, 0);
});

await test('reads vectors and neighbour lists, fetching each shard once however many ask', async () => {
  serveIndex();
  const index = await embeddings.embeddingIndex();
  assert.equal(index.format, 1);
  assert.equal(index.rows, 18);
  const [a, b] = await Promise.all([
    embeddings.vectorsFor(['OL1W', 'OL9W', 'OL7W', 'not a key']),
    embeddings.vectorsFor(['OL1W', 'OL5W', 'OL2W']),
  ]);
  assert.ok(a.has('OL1W') && a.has('OL7W') && b.has('OL5W') && b.has('OL2W'));
  assert.ok(!a.has('OL9W'), 'a book outside the index came back');
  const watchmen = a.get('OL1W');
  assert.ok(watchmen.vec instanceof Int8Array && watchmen.vec.length === index.dims);
  assert.equal(Math.max(...[...watchmen.vec].map(Math.abs)), 127);
  assert.equal(watchmen.neighbours[0].key, 'OL11W', 'the shared blurb should be its closest neighbour');
  for (let i = 1; i < watchmen.neighbours.length; i++) assert.ok(watchmen.neighbours[i - 1].sim >= watchmen.neighbours[i].sim);
  const shards = calls.embeddings.filter((p) => p.startsWith('shards/'));
  assert.deepEqual(shards.sort(), ['shards/000.bin?v=2026-12-01.0badc0de', 'shards/001.bin?v=2026-12-01.0badc0de']);
  assert.equal(calls.embeddings.filter((p) => p.startsWith('lookup.bin')).length, 1);
  assert.equal(await embeddings.inIndex('OL9W'), false);
  assert.equal(await embeddings.inIndex('OL20W'), true);
});

await test('calibration reads a random pair as nothing and a closest neighbour as everything', () => {
  assert.equal(embeddings.calibrated(0.2), 0);
  assert.equal(embeddings.calibrated(0.95), 1);
  assert.equal(embeddings.calibrated(-0.4), 0);
  assert.equal(embeddings.calibrated(0.99), 1);
  assert.ok(Math.abs(embeddings.calibrated(0.575) - 0.5) < 1e-9);
});

await test('with a 90th percentile, a typical closest neighbour reads 0.85 and the closest still rank', () => {
  const manifest = (neighbour1) => ({ calibration: { random: { p50: 0.2 }, neighbour1 } });
  const m = manifest({ p50: 0.95, p90: 0.99 });
  const at = (cos) => embeddings.calibrated(cos, m);
  assert.equal(at(0.2), 0);
  assert.equal(at(-0.4), 0);
  assert.ok(Math.abs(at(0.95) - 0.85) < 1e-9);
  assert.ok(Math.abs(at(0.97) - 0.925) < 1e-9);
  assert.equal(at(0.99), 1);
  assert.equal(at(1), 1);
  // Below the median, everything reads 0.85 of what it did without one.
  assert.ok(Math.abs(at(0.575) - 0.85 * 0.5) < 1e-9);
  for (let cos = 0.2; cos < 0.99; cos += 0.01) assert.ok(at(cos + 0.01) > at(cos), `flat at ${cos}`);
  // A threshold set as a share of the way to a closest neighbour means the
  // same cosine on either curve.
  const plain = manifest({ p50: 0.95 });
  assert.ok(Math.abs(embeddings.calibratedAt(0.8, m) - 0.68) < 1e-9);
  assert.ok(Math.abs(embeddings.calibratedAt(0.8, plain) - 0.8) < 1e-9);
  assert.ok(Math.abs(embeddings.calibratedAt(0.3, m) - 0.255) < 1e-9);
  // One that makes no sense is ignored, and the scale is the two-point one.
  for (const p90 of [0.9, 0.95, 1.5, '0.99', null]) {
    assert.equal(embeddings.calibrated(0.97, manifest({ p50: 0.95, p90 })), 1, `p90 ${p90}`);
    assert.ok(Math.abs(embeddings.calibrated(0.575, manifest({ p50: 0.95, p90 })) - 0.5) < 1e-9);
  }
  assert.equal(embeddings.calibratedAt(0.5, null), null);
});

await test('the description can raise a link, lower it, or leave it alone', async () => {
  const v = await embeddings.vectorsFor(['OL1W', 'OL7W', 'OL2W', 'OL11W']);
  const book = (key) => ({ embedding: v.get(key) || null });
  // Nineteen Eighty-Four is described like Watchmen; V for Vendetta isn't.
  assert.ok(withEmbedding(0.3, book('OL1W'), book('OL7W')) > 0.3 + 0.1);
  assert.ok(withEmbedding(0.7, book('OL1W'), book('OL2W')) < 0.7 - 0.1);
  // A book outside the index keeps the catalogue's score to the last digit.
  assert.equal(withEmbedding(0.4321, book('OL1W'), book('OL9W')), 0.4321);
  assert.equal(withEmbedding(0.4321, book('OL9W'), book('OL1W')), 0.4321);
  // The same blurb twice reads as a strong resemblance, not a perfect one.
  assert.ok(embeddings.cosine(v.get('OL1W'), v.get('OL11W')) > 0.97);
  assert.ok(Math.abs(withEmbedding(0, book('OL1W'), book('OL11W')) - EMBED_WEIGHT * 0.75) < 1e-9);
  // Four parts description to six parts everything else.
  assert.equal(EMBED_WEIGHT, 0.4);
  const sim = embeddings.calibrated(embeddings.cosine(v.get('OL1W'), v.get('OL7W')));
  assert.ok(Math.abs(withEmbedding(0.3, book('OL1W'), book('OL7W')) - (0.6 * 0.3 + 0.4 * sim)) < 1e-9);
});

await test('only books in the index move, and the rest keep their scores', () => {
  const before = JSON.parse(golden);
  const after = JSON.parse(snapshotIn('fixture'));
  const unindexed = /OL9W|OL12W/;
  let moved = 0;
  let checked = 0;
  for (const map of ['book', 'subject', 'trending', 'expanded']) {
    const old = new Map(before[map].edges.map((e) => [`${e[0]}|${e[1]}`, e[2]]));
    for (const edge of after[map].edges) {
      const was = old.get(`${edge[0]}|${edge[1]}`);
      if (was == null) continue;
      if (unindexed.test(edge[0] + edge[1])) {
        // Its score is the catalogue's; a link can only be newly kept, when
        // something it outranks was described apart.
        assert.equal(edge.length, 5, `${edge[0]}–${edge[1]} carries a description it doesn't have`);
        assert.ok(edge[2] >= was, `${edge[0]}–${edge[1]} fell from ${was} to ${edge[2]}`);
        checked += 1;
      } else if (edge[2] !== was) moved += 1;
    }
  }
  assert.ok(checked > 10 && moved > 10, `checked ${checked}, moved ${moved}`);
  // A route follows the catalogue, so a path map is left exactly as it was.
  assert.deepEqual(after.path, before.path);
});

let describedMap;
await test('a book map is re-scored by description and brings books described alike', async () => {
  describedMap = await buildBookMap('OL1W', ctx);
  const g = describedMap.graph;
  for (let i = 0; i < 40 && !g.someNode((_id, a) => a.describedGuest); i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 600));
  const seedLink = (key) => g.getEdgeAttributes(g.edge(describedMap.seedId, bookId(key)));
  assert.ok(seedLink('OL7W').describedDelta > 0.1, 'Nineteen Eighty-Four should be drawn closer');
  assert.ok(seedLink('OL2W').describedDelta < -0.1, 'V for Vendetta should be pushed away');
  assert.equal(seedLink('OL9W').described, undefined, 'Jimmy Corrigan is not in the index');
  assert.equal(g.getNodeAttribute(bookId('OL9W'), 'embedding'), null);

  const guests = g.filterNodes((_id, a) => a.describedGuest).map((id) => g.getNodeAttribute(id, 'key'));
  assert.ok(guests.length >= 3, `only ${guests.length} guests`);
  assert.ok(guests.length <= 6, `${guests.length} guests, past the cap`);
  assert.ok(guests.every((k) => k === 'OL11W' || FIXTURE_GUESTS.includes(k)), `unexpected guests ${guests}`);
  // Their descriptions brought them; the catalogue gives them nothing in common.
  const guest = guests.find((k) => k !== 'OL11W');
  assert.ok(seedLink(guest).describedOnly);
  assert.equal(connectionBetween(g, bookId(guest), describedMap.seedId).length, 0);
  // Linked to each other too, not only hung off the seed.
  assert.ok(g.degree(bookId(guest)) > 1, 'a guest was only linked to the seed');
});

await test('a book map drawn once the vectors are known needs no second pass', async () => {
  const before = calls.embeddings.length;
  const again = await buildBookMap('OL1W', ctx);
  const g = again.graph;
  // Already blended at first drawing: the overlay finds nothing new.
  const link = g.getEdgeAttributes(g.edge(again.seedId, bookId('OL2W')));
  assert.ok(link.describedDelta < -0.1);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(calls.embeddings.length, before, 'files were fetched twice');
});

await test('the panel list is re-ranked by description where both books are known', async () => {
  const seed = describedMap.graph.getNodeAttributes(describedMap.seedId);
  const related = await relatedBooks(seed, ctx, { subjects: 3, limit: 8 });
  const row = (key) => related.find((r) => r.book.key === key);
  assert.ok(row('OL5W').described > 0.8);
  assert.equal(row('OL9W').described, undefined);
  for (let i = 1; i < related.length; i++) assert.ok(related[i - 1].score >= related[i].score);
});

await test('a map of books described like one, most alike first', async () => {
  const like = await buildLikeMap('OL1W', ctx);
  const g = like.graph;
  assert.equal(like.seedLabel, 'Watchmen');
  assert.ok(g.getNodeAttribute(like.seedId, 'seed'));
  assert.ok(g.order >= 10, `only ${g.order} books`);
  assert.ok(!g.hasNode(bookId('OL9W')), 'a book outside the index was drawn');
  const alike = g
    .filterNodes((id) => id !== like.seedId)
    .map((id) => ({ key: g.getNodeAttribute(id, 'key'), score: g.getNodeAttribute(id, 'score'), sim: g.getEdgeAttribute(g.edge(like.seedId, id), 'described') }))
    .sort((a, b) => b.score - a.score);
  for (let i = 1; i < alike.length; i++) assert.ok(alike[i - 1].sim >= alike[i].sim, 'bigger dots should read more alike');
  // Nineteen Eighty-Four reads like Watchmen; V for Vendetta, catalogued
  // beside it, is described too differently to be found this way at all.
  assert.ok(alike.some((r) => r.key === 'OL7W'));
  assert.ok(!alike.some((r) => r.key === 'OL2W'));
  // The shared blurb is capped, so it doesn't top the list.
  assert.equal(alike.find((r) => r.key === 'OL11W').sim, 0.75);
  assert.ok(g.filterEdges((_e, _a, s, t) => s !== like.seedId && t !== like.seedId).length > 0, 'the map is a star');
  // Growing the map later weaves it the way it was drawn, description first.
  assert.equal(g.getAttribute('embedWeight'), 0.75);
});

// Guests on Watchmen's map, once its overlay has settled.
async function guestsOf(map) {
  const g = map.graph;
  for (let i = 0; i < 40 && !g.someNode((_id, a) => a.describedGuest); i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 600));
  return g.filterNodes((_id, a) => a.describedGuest).map((id) => g.getNodeAttribute(id, 'key'));
}

await test('guests are chosen on the stored vectors before anything is asked of Open Library', async () => {
  // A neighbour list that disagrees with the vectors: Top Ten is listed first
  // and as close as can be, though its description reads only somewhat like
  // Watchmen's, and every stored similarity is at the top of the scale. The
  // manifest has the 90th percentile, so the floor is on the new curve.
  const vectors = { ...FIXTURE_VECTORS, OL20W: [0.6, 0.3, 0.5, 0.1, 0, 0, 0, 0.3] };
  const files = buildEmbeddingFixture({
    vectors,
    calibration: { random: { p50: 0.2 }, neighbour1: { p50: 0.95, p90: 0.99 } },
    neighbours: (key, near) => {
      const listed = key === 'OL1W' ? [near.find((n) => n.k === 'OL20W'), ...near.filter((n) => n.k !== 'OL20W')] : near;
      return listed.filter(Boolean).map((n) => ({ ...n, sim: 1 }));
    },
  });
  serveIndex(files);
  const v = await embeddings.vectorsFor(['OL1W', 'OL20W']);
  const topTen = embeddings.calibrated(embeddings.cosine(v.get('OL1W'), v.get('OL20W')));
  assert.ok(topTen > 0.4 && topTen < embeddings.calibratedAt(0.8), `Top Ten reads ${topTen}`);
  assert.ok(v.get('OL1W').neighbours.some((n) => n.key === 'OL20W'));

  const before = calls.openLibrary.length;
  const map = await buildBookMap('OL1W', ctx);
  const guests = await guestsOf(map);
  const newCalls = calls.openLibrary.slice(before);
  assert.ok(guests.length >= 3 && guests.length <= 6, `${guests.length} guests`);
  assert.ok(!guests.includes('OL20W'), 'a book below the floor was brought');
  assert.ok(!newCalls.some((call) => decodeURIComponent(call).includes('/works/OL20W')), 'a book below the floor was asked for');
  // The same blurb twice is not a guest, however close it reads.
  assert.ok(!guests.includes('OL13W'), 'an echo of the seed was brought as a guest');
  // Every guest clears the floor, measured the way the map measures links.
  const g = map.graph;
  for (const key of guests) {
    const sim = g.getEdgeAttribute(g.edge(map.seedId, bookId(key)), 'described');
    assert.ok(sim >= embeddings.calibratedAt(0.8) - 1e-9, `${key} reads ${sim}`);
  }
});

await test('guests still come when the stored similarities run lower than the vectors', async () => {
  // A neighbour list on a stricter scale than the calibration: everything
  // stored as nothing alike. The floor is checked on the vectors, so the
  // books that qualify are still found.
  serveIndex(buildEmbeddingFixture({ neighbours: (_key, near) => near.map((n) => ({ ...n, sim: 0 })) }));
  const map = await buildBookMap('OL1W', ctx);
  const guests = await guestsOf(map);
  assert.ok(guests.length >= 3, `only ${guests.length} guests`);
  assert.ok(guests.every((k) => FIXTURE_GUESTS.includes(k)), `unexpected guests ${guests}`);
});

await test('a shard that is not the size the lookup says is read as missing', async () => {
  // As when the files are swapped for a new build under a session that
  // already holds the old lookup: shard 1 gains a row.
  const files = buildEmbeddingFixture();
  const shard = files.get('shards/001.bin');
  const longer = new Uint8Array(shard.length + files.get('manifest.json').rowBytes);
  longer.set(shard);
  files.set('shards/001.bin', longer);
  serveIndex(files);
  const found = await embeddings.vectorsFor(['OL1W', 'OL2W', 'OL4W']);
  assert.ok(found.has('OL1W'), 'the good shard should still be read');
  assert.ok(!found.has('OL2W') && !found.has('OL4W'), 'rows were read from a shard of the wrong size');
  // And it isn't remembered as missing: asked again, it's fetched again.
  const shardCalls = () => calls.embeddings.filter((c) => c.startsWith('shards/001.bin')).length;
  const was = shardCalls();
  await embeddings.vectorsFor(['OL2W']);
  assert.equal(shardCalls(), was + 1);
  serveIndex();
});

await test('a described-like map of a book outside the index says so', async () => {
  await assert.rejects(() => buildLikeMap('OL9W', ctx), (err) => err instanceof EmptyMapError && /isn't in the description index\./.test(err.message));
  serveIndex(new Map());
  await assert.rejects(() => buildLikeMap('OL1W', ctx), /description index isn't available/);
});

console.log(`\n${passed} passed${process.exitCode ? ', with failures above' : ''}\n`);
