import { createStore, get, set, clear } from 'idb-keyval';

// Results are cached in memory for the session and in IndexedDB for a week, so
// maps you've already explored load instantly and Open Library isn't asked the
// same question twice. What's stored is the tidied-up result, not the raw
// response: Open Library search results carry hundreds of subjects per book,
// and keeping those would fill the cache with text nothing reads.
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Bumped when the shape of what's stored changes, so a week-old answer missing
// a field the app now reads is asked for again rather than trusted.
const VERSION = 2;
const memory = new Map();
let store = null;

function getStore() {
  if (store) return store;
  try {
    if (typeof indexedDB !== 'undefined') store = createStore('subtext', 'responses');
  } catch {
    store = null; // Private browsing or disabled storage: fall back to memory only.
  }
  return store;
}

/**
 * `keepNull` is for the rare fetcher whose null is an answer rather than a
 * shrug — a record that has been deleted — and so worth remembering. `ttl` is
 * for answers that go stale faster than a week, like what's trending.
 */
export async function cached(key, fetcher, { keepNull = false, ttl = TTL_MS } = {}) {
  if (memory.has(key)) return memory.get(key);

  const db = getStore();
  if (db) {
    try {
      const hit = await get(key, db);
      if (hit && hit.ver === VERSION && Date.now() - hit.t < ttl) {
        memory.set(key, hit.v);
        return hit.v;
      }
    } catch {
      /* ignore storage errors */
    }
  }

  // Store the in-flight promise so simultaneous requests for the same key share one fetch.
  const pending = fetcher();
  memory.set(key, pending);
  try {
    const value = await pending;
    // Null is how the Wikidata and Wikipedia clients say "couldn't ask", and a
    // shrug isn't worth remembering for a week: a busy afternoon at the query
    // service would otherwise leave a map without its genres until next Tuesday.
    if (value == null && !keepNull) {
      memory.delete(key);
      return value;
    }
    memory.set(key, value);
    if (db) set(key, { t: Date.now(), ver: VERSION, v: value }, db).catch(() => {});
    return value;
  } catch (err) {
    memory.delete(key);
    throw err;
  }
}

export async function clearCache() {
  memory.clear();
  const db = getStore();
  if (db) await clear(db);
}
