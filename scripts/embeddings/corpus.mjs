/**
 * Step 1: the corpus. Every work on Open Library that at least `minReaders`
 * people have put on a reading shelf, with its description and subject facets,
 * straight from search.json — one request per thousand works, no per-work
 * lookups.
 *
 * Each page is cached as it arrives, so an interrupted run picks up where it
 * stopped and a re-run costs nothing. --refresh throws the cache away.
 */
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { CACHE, ensureDir, log, politeFetch, readJson, sha1, writeFileAtomic, progress } from './util.mjs';

const FIELDS = [
  'key', 'title', 'description', 'subject', 'person', 'place', 'time',
  'author_key', 'author_name', 'readinglog_count', 'language',
].join(',');
const PAGE_SIZE = 1000;

export const corpusQuery = (minReaders) => `readinglog_count:[${minReaders} TO *]`;

function searchUrl(query, page) {
  const params = new URLSearchParams({
    q: query,
    sort: 'readinglog',
    fields: FIELDS,
    limit: String(PAGE_SIZE),
    page: String(page),
  });
  return `https://openlibrary.org/search.json?${params}`;
}

/**
 * Returns the raw docs, de-duplicated by key, most-read first.
 *
 * Paging is by plain page number. If Open Library ever refuses to page that
 * deep, the query is narrowed instead: the rest of the corpus is everything
 * read no more than the last count seen, paged again from the top. Overlap
 * between the two is removed by key.
 */
export async function loadCorpus({ minReaders, refresh = false, limit = 0 }) {
  const dir = join(CACHE, 'corpus', `min-${minReaders}`);
  if (refresh && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  ensureDir(dir);

  const byKey = new Map();
  let query = corpusQuery(minReaders);
  let page = 1;
  let total = null;
  let fetched = 0;
  let fromCache = 0;
  let lastCount = null;
  const wanted = limit > 0 ? limit : Infinity;

  while (byKey.size < wanted) {
    const url = searchUrl(query, page);
    const file = join(dir, `${sha1(url).toString('hex').slice(0, 16)}.json`);
    let body = readJson(file);
    if (body) fromCache++;
    else {
      try {
        body = await politeFetch(url, { timeout: 90000 });
      } catch (error) {
        if (page > 1 && lastCount != null) {
          // Too deep for plain paging: restart below the last count seen.
          log(`  paging stopped at page ${page} (${error.message}); narrowing to readinglog_count <= ${lastCount}`);
          query = `readinglog_count:[${minReaders} TO ${lastCount}]`;
          page = 1;
          continue;
        }
        throw error;
      }
      writeFileAtomic(file, JSON.stringify({ url, fetchedAt: new Date().toISOString(), numFound: body.numFound, docs: body.docs }));
      fetched++;
    }
    if (total == null) total = body.numFound;
    const docs = body.docs || [];
    for (const doc of docs) {
      if (!doc?.key) continue;
      if (!byKey.has(doc.key)) byKey.set(doc.key, doc);
      if (doc.readinglog_count != null) lastCount = doc.readinglog_count;
    }
    progress('corpus', Math.min(byKey.size, total), Math.min(total, wanted), `(${fetched} fetched, ${fromCache} cached pages)`);
    if (docs.length < PAGE_SIZE) break;
    page++;
  }

  const docs = [...byKey.values()]
    .sort((a, b) => (b.readinglog_count || 0) - (a.readinglog_count || 0))
    .slice(0, wanted);
  return {
    docs,
    query: corpusQuery(minReaders),
    numFound: total,
    pages: { fetched, fromCache },
    cacheDir: dir,
  };
}

