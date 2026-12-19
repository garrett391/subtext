/**
 * Step 2: cards. One short text per work, which is what gets embedded.
 *
 * A card is a line of subjects followed by the description, cleaned:
 *
 *   Subjects: whales, whaling, sea stories, ship captains, ahab (captain), ...
 *   <the description, without links, blurbs, edition notes or lists>
 *
 * Titles and author names are deliberately left out — and taken out of the
 * description where it names them — because they are the strongest thing in
 * a short text and the least useful here: they make "The Road" match "On the
 * Road" and pull every book by one writer into a single cluster.
 *
 * Subjects go through the app's own cleaning (src/graph/subjects.js), so the
 * noise the app ignores — "Accessible book", "nyt:..." — is ignored here too.
 */
import { normalizeSubject, facetWeight, isSeriesHeading } from '../../src/graph/subjects.js';

export const CARD_DESCRIPTION = 'Open Library subjects and person/place/time facets (cleaned the way the app cleans them), then the cleaned description; title and author names left out; at most 190 words, 256 tokens';

const MAX_WORDS = 190; // about 250 word pieces: the model reads 256
const MAX_SUBJECT_TERMS = 10;
const MIN_DESCRIPTION_WORDS = 25;
const MIN_TERMS = 3;
// A card whose description runs to fewer words than this is, to the model,
// a subject list: "Sequel to On the Steel Breeze." adds nothing to read. Such
// cards are flagged as undescribed and demoted in other books' neighbour
// lists (see neighbours.mjs). About 28% of the corpus.
export const DESCRIBED_WORDS = 10;

// Broad headings the app weights low. They don't say what a book is about, but
// fiction-or-not and children's-or-not are real differences, so the one a
// work's headings use most is kept at the end of the line.
const MARKERS = new Set([
  'fiction', 'nonfiction', 'non-fiction', 'juvenile fiction',
  'young adult fiction', 'poetry', 'biography', 'autobiography',
]);
// Broad words that only ever describe the edition or the shelf.
const GENERIC_PARTS = new Set([
  'drama', 'history', 'literature', 'english language', 'large type books', 'modern literature',
  'literature and fiction', 'fiction classics', 'classics', 'language and languages', 'historical',
]);
// Headings in another language that don't give themselves away with accents,
// and edition or reading-list labels that are not about the book.
const FOREIGN_OR_LABEL = new RegExp([
  'romans?', 'nouvelles?', 'novelas?', 'cuentos?', 'relatos?', 'ficci[oó]n', 'litt[ée]rature', 'literatura',
  'lieu imaginaire', 'personnage', 'fiktion', 'erz[äa]hlung', 'jugendbuch', 'kinderbuch', 'romanzo', 'narrativa',
  'jin dai', 'xiao shuo', 'dang dai', 'chang pian', 'ying yu', 'zhong guo', 'ri ben', 'wen xue', 'shi ji',
  'translations? into', 'open syllabus', 'great books of the western world', 'textbooks for foreign speakers',
  'readers for new literates', 'new literates', 'inglaterra', 'angleterre', 'londres', 'si[eè]cle', 'jahrhundert',
  'publication type', 'fictional works', 'incomplete scan', 'protected', 'spanish language materials', 'readers \\(', 'study guides?', 'english language',
].map((t) => `\\b${t}\\b`).join('|'));
const DROP_PARTS = new Set(['general', 'fiction in english', 'large print books', 'translations', 'textbooks', 'readers']);
// Headings about the form of an edition or an omnibus rather than about the
// book: "Correspondence", "Essays" and "Authors and publishers" ride along on
// Nineteen Eighty-Four because some record bundled it with Orwell's letters
// and essays, and they describe that volume, not the novel. Also
// reading-level, prize and shelf labels. Matched against a whole part. The
// app's own NOISE lists (src/graph/subjects.js) already catch "Accessible
// book", "Protected DAISY", "In library", "staff picks", "bestseller" and
// "large type"; they are repeated here only where a part survives them.
const FORM_NOISE = new RegExp(`^(${[
  // edition and omnibus forms
  '.*\\bcorrespondence\\b.*', 'authors and publishers', '(selected |collected )?(works|writings|letters|essays|speeches)',
  '(american|english|british|french|german|irish|russian|scottish) (essays|letters)', 'essay',
  'antholog(y|ies|ie)', '.*\\bcollections? (&|and) anthologies', 'selections', 'quotations(, maxims)?',
  'popular works', 'handbooks, manuals(, etc)?', 'problems, exercises(, etc)?', 'media tie-in', '(film( and video)? )?adaptations',
  'english translations', 'translations from .*', 'large (type|print)( books)?', 'unabridged audio.*', 'audiobooks?',
  // reading levels and readers
  '(college |beginning |graded )?readers?( - .*)?', 'accelerated reader', '(children|spanish|english): .*', 'ages \\d.*',
  'juvenile( literature| works| audience)?', '.*, juvenile literature', 'literature, juvenile', 'juvenile literature, .*',
  // shelf, prize and catalogue labels
  'accessible book', 'protected daisy', 'in library', '(open library )?staff picks', '(new york times )?best ?sellers?',
  '.*\\b(award|prize|medal)s?( winners?| books?)?', '.*\\b(newbery|caldecott|printz) honou?rs?( books?)?',
  'classic literature', 'literature - classics', 'british and irish (fiction|drama|poetry|literature)', 'language & literary studies',
].join('|')})$`);
const isFormNoise = (part) => FORM_NOISE.test(part);
const GENRE_PREFIX = /^(fiction|juvenile fiction|young adult fiction|juvenile nonfiction|young adult nonfiction|nonfiction), /;

const wordCount = (text) => (text.match(/\S+/g) || []).length;
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Surnames of a work's writers, for keeping them out of the subject line. */
function surnamesOf(authorNames) {
  const out = new Set();
  for (const name of authorNames || []) {
    const parts = String(name).toLowerCase().replace(/[.,]/g, ' ').split(/\s+/).filter(Boolean);
    const last = parts[parts.length - 1];
    if (last && last.length >= 4) out.add(last);
  }
  return out;
}

/** "Bennet, Elizabeth (Fictitious character)" -> "bennet, elizabeth". */
function tidyTerm(term) {
  return term
    .replace(/\s*[([][^)\]]*(fictional works|works by|publication type|collections|general|single author|english)[^)\]]*[)\]]/g, '')
    .replace(/\s*(\s-|:)\s*general$/g, '') // "management - general", "biography: general"
    .replace(/,\s*(juvenile |young adult )?(fiction|literature)$/g, '')
    .replace(/\s*\((fictitious|imaginary|legendary|mythical)[^)]*\)/g, '')
    .replace(/\s*\(\s*\d{0,4}\s*-?\s*\d{0,4}\s*\)/g, '') // "(1920-)", "()"

    .replace(/,?\s*\b\d{3,4}\s*-\s*(\d{3,4})?\b/g, '') // life or period dates on a name
    .replace(/,?\s*\b(b|d|fl|ca)\.\s*\d{3,4}/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s,;:-]+$/, '')
    .trim();
}

/**
 * Splits a heading into the parts worth reading. Library headings split on
 * "--", "/" and "|"; the "Fiction, science fiction, general" family is a
 * genre path written with commas instead, and splits on those.
 */
function partsOf(full) {
  const parts = full.split(/\s+--\s+|\s*\/\s*|\s+\|\s+/);
  const out = [];
  for (const part of parts) {
    const normal = normalizeSubject(part);
    if (!normal) continue;
    if (GENRE_PREFIX.test(normal)) {
      const [head] = normal.match(GENRE_PREFIX);
      out.push(head.replace(/, $/, ''));
      const rest = normal.slice(head.length).split(/,\s*/).filter((p) => p && !DROP_PARTS.has(p));
      if (rest.length) out.push(rest.join(' '));
    } else out.push(normal);
  }
  // Classification numbers that slipped through ("370.11") say nothing here.
  return out.map(tidyTerm).filter((p) => p.length >= 3 && !DROP_PARTS.has(p) && !isFormNoise(p) && !/^[\d.\s-]+$/.test(p));
}

// Headings in another language (the model reads English). Accented letters are
// a cheap and decent tell for the French, Spanish and Portuguese ones that
// dominate; names of people and places are exempt.
const NON_ASCII = /[^\x00-\x7f]/;

/** The ranked subject terms, people, places and times for one work. */
export function subjectTerms(doc) {
  const surnames = surnamesOf(doc.author_name);
  const mentionsAuthor = (term) => [...surnames].some((s) => new RegExp(`\\b${escapeRegExp(s)}\\b`).test(term));

  const counts = new Map();
  const markers = new Map();
  for (const raw of doc.subject || []) {
    const full = normalizeSubject(raw);
    if (!full || isSeriesHeading(full) || NON_ASCII.test(full)) continue;
    const seen = new Set();
    for (const whole of partsOf(full)) {
      if (MARKERS.has(whole)) {
        markers.set(whole, (markers.get(whole) || 0) + 1);
        continue;
      }
      // "American literature, history and criticism": a comma inside a part
      // is either a name ("Bennet, Elizabeth") or a qualifier; the broad
      // pieces go and the rest stays together.
      const part = whole
        .split(/,\s*/)
        .filter((p) => p.length >= 3 && !MARKERS.has(p) && !GENERIC_PARTS.has(p) && !DROP_PARTS.has(p) && !isFormNoise(p) && facetWeight(p) > 0.22)
        .join(', ');
      if (!part || seen.has(part)) continue;
      seen.add(part);
      if (MARKERS.has(part)) {
        markers.set(part, (markers.get(part) || 0) + 1);
        continue;
      }
      if (facetWeight(part) <= 0.22 || GENERIC_PARTS.has(part) || isFormNoise(part) || FOREIGN_OR_LABEL.test(part) || mentionsAuthor(part)) continue;
      counts.set(part, (counts.get(part) || 0) + 1);
    }
  }
  // Rarer-looking and more often repeated first: a term several headings agree
  // on ("whales" in "Whales -- Fiction" and "Whaling -- Fiction") is central.
  const ranked = [...counts.entries()]
    .map(([term, n], i) => ({ term, score: facetWeight(term) * (1 + Math.log2(n)), i }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  const subjects = [];
  for (const { term } of ranked) {
    if (subjects.some((k) => k.includes(term) || term.includes(k))) continue;
    subjects.push(term);
    if (subjects.length >= MAX_SUBJECT_TERMS) break;
  }

  const facet = (list, limit) => {
    const out = [];
    for (const raw of list || []) {
      const term = tidyTerm(normalizeSubject(raw));
      if (!term || term.length < 3 || mentionsAuthor(term) || isFormNoise(term) || FOREIGN_OR_LABEL.test(term)) continue;
      if (out.includes(term) || subjects.includes(term)) continue;
      out.push(term);
      if (out.length >= limit) break;
    }
    return out;
  };
  const people = facet(doc.person, 3);
  const places = facet(doc.place, 2);
  const times = facet(doc.time, 1);
  const kept = [...markers.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([m]) => m)
    .filter((m) => !subjects.some((s) => s.includes(m)))
    .slice(0, 1);
  return { subjects, people, places, times, markers: kept, usable: subjects.length + people.length + places.length + times.length };
}

// Paragraphs that are about the edition or the book's reception rather than
// what happens in it.
const BLURB_PARAGRAPH = /^(praise for|advance praise|acclaim for|reviews?:|editorial reviews?|about the author|from the (publisher|back cover|dust jacket))/i;
const BLURB_SENTENCE = new RegExp([
  'bestsell', 'best-sell', 'new york times', '#\\s?1\\b', 'pulitzer prize[- ]winning', 'award[- ]winning',
  'best books of', 'goodreads choice', 'book of the year', 'now a major', 'soon to be a major', 'tv series',
  'netflix', 'hbo', 'motion picture', 'this (new |special |deluxe |stunning |beautiful |updated |revised )*edition',
  'boxed set', 'box set', 'copyright', 'reprinted', 'translated by', 'introduction by', 'foreword by',
  'first published', 'originally published', 'publishers weekly', 'kirkus', 'booklist', 'library journal',
  'available (now|as|in)', 'includes? (a|an) (new )?(introduction|afterword|reader)', 'readers? guide',
  'over [\\d,.]+ (million )?copies', 'million copies', 'in print', '\\d+\\s*(pages|p\\.)\\s*[:;,]', '\\d+\\s*cm\\b',
].map((t) => (/^[a-z]/i.test(t) ? `\\b${t}` : t)).join('|'), 'i');
const QUOTE_BLURB = /^["“'‘].{10,}["”'’]\s*[—–-]{1,2}\s*\S/;

/** Strips markup, links, lists and blurbs. Returns plain prose. */
export function cleanDescription(raw) {
  let text = typeof raw === 'string' ? raw : raw?.value || '';
  if (!text) return '';
  text = text
    .replace(/\r/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&[lr]squo;/g, "'")
    .replace(/&[lr]dquo;/g, '"')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&[a-z]+;/g, ' ');
  // A rule of dashes (or underscores, or asterisks) separates the description
  // from whatever a contributor appended: contents, sources, other editions.
  text = text.split(/\n\s*([-_*=]\s*){3,}\s*(\n|$)|\s-{4,}\s?/)[0];
  // "Contains:" introduces a list of titles, never prose.
  text = text.split(/\b(contains|also contained in|contents|table of contents)\s*:/i)[0];
  text = text
    .replace(/^\s*\[[^\]]+\]:\s*\S+.*$/gm, '') // [1]: https://... reference definitions
    .replace(/\(\s*(\[?source\]?|from)\s*[:[]?[^)]*\)\s*$/gim, '') // ([source][1]) / (from [Wikipedia](...))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // [text](url)
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1') // [text][1]
    .replace(/\b(https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|\W)[*_]([^*_\n]+)[*_](?=\W|$)/g, '$1$2')
    .replace(/^\s*[-*•]\s+/gm, '');

  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p && !BLURB_PARAGRAPH.test(p));
  const kept = [];
  for (const paragraph of paragraphs) {
    // Sentence split: end punctuation (maybe closed by a quote or bracket),
    // then space, then something that starts a sentence. Also the glued
    // "chapter.Today" that pasted descriptions are full of.
    const sentences = paragraph
      .replace(/([a-z][.!?])([A-Z][a-z])/g, '$1 $2')
      .split(/(?<=[.!?…]["”’)]?)\s+(?=["“‘(]?[A-Z0-9])/);
    const good = sentences.filter((s) => {
      if (BLURB_SENTENCE.test(s) || QUOTE_BLURB.test(s)) return false;
      if ((s.match(/•/g) || []).length >= 2) return false;
      return /[a-z]/i.test(s);
    });
    if (good.length) kept.push(good.join(' '));
  }
  return kept.join(' ').replace(/\s+/g, ' ').trim();
}

/** Replaces the work's own title and its writers' names with neutral words. */
export function withoutNames(text, doc) {
  let out = text;
  const names = [...new Set(doc.author_name || [])].filter((n) => n && n.length >= 4).sort((a, b) => b.length - a.length);
  for (const name of names) {
    out = out.replace(new RegExp(`\\b${escapeRegExp(name)}('s|’s)?`, 'g'), (_, s) => (s ? "the author's" : 'the author'));
    // The name as descriptions shorten or lengthen it: "Winston S. Churchill"
    // is "Winston Churchill" in the blurb, "Ursula K. Le Guin" "Ursula K Le
    // Guin". Missed, the first name stays behind: Churchill's war memoir kept
    // a "Winston" that matched it to every other card with one, Nineteen
    // Eighty-Four's Winston Smith included.
    const words = name.split(/\s+/);
    const [first, last] = [words[0], words[words.length - 1]];
    if (words.length >= 2 && /^\p{Lu}\p{Ll}{2,}$/u.test(first) && last.length >= 4) {
      const between = '(?:(?:\\p{Lu}\\.?|\\p{Lu}\\p{Ll}+)\\s+){0,2}';
      out = out.replace(new RegExp(`\\b${escapeRegExp(first)}\\s+${between}${escapeRegExp(last)}('s|’s)?(?![\\p{L}])`, 'gu'), (_, s) => (s ? "the author's" : 'the author'));
    }
    const surname = name.split(/\s+/).pop();
    if (surname && surname.length >= 4 && /^[A-Z]/.test(surname)) {
      out = out.replace(new RegExp(`\\b${escapeRegExp(surname)}('s|’s)\\b`, 'g'), "the author's");
    }
    // A first name left stranded in front of what replaced the rest
    // ("Winston's Churchill's", as one blurb has it, became "Winston's the
    // author's") goes too.
    if (words.length >= 2 && /^\p{Lu}\p{Ll}{2,}$/u.test(first)) {
      out = out.replace(new RegExp(`\\b${escapeRegExp(first)}(?:'s|’s)?\\s+(the author)`, 'gu'), '$1');
    }
  }
  const title = String(doc.title || '').replace(/\s*[:(].*$/, '').trim();
  // Only titles of two words or more: a one-word title ("Dune", "Beloved") is
  // usually also a name or a word the description needs.
  if (title.length >= 4 && /\s/.test(title)) {
    out = out.replace(new RegExp(`(^|[^\\w])${escapeRegExp(title)}(?![\\w])`, 'gi'), '$1this book');
  }
  return out;
}

// English function words. A description where few of its words are these is
// almost certainly in another language, and the model only reads English.
const ENGLISH = new Set('the and of to a in is his her that with for as was on by from it an are be this who their he she they its at into when but has have not one all her him will after an or what'.split(' '));
export function looksEnglish(text) {
  const words = text.toLowerCase().match(/[\p{L}']+/gu) || [];
  if (words.length < 5) return true;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  const letters = (text.match(/\p{L}/gu) || []).length;
  if (letters && latin / letters < 0.7) return false;
  const hits = words.filter((w) => ENGLISH.has(w)).length;
  return hits / words.length >= 0.12;
}

function clampWords(text, limit) {
  const words = text.split(/\s+/);
  if (words.length <= limit) return text;
  const cut = words.slice(0, limit).join(' ');
  // End on a sentence if one ends in the last third.
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > cut.length * 0.66 ? cut.slice(0, end + 1) : cut;
}

/**
 * The card for one work, or a reason it has none. Returns
 * { card, terms, english, descriptionWords, described } or { drop: 'thin' | 'non-english' }.
 * `described` says whether the card carries a description of DESCRIBED_WORDS
 * or more, as opposed to being a subject line with at most a scrap of prose.
 */
export function cardOf(doc) {
  const terms = subjectTerms(doc);
  const description = withoutNames(cleanDescription(doc.description), doc);
  const english = !description || looksEnglish(description);
  const usableDescription = english ? description : '';
  const descriptionWords = wordCount(usableDescription);

  if (descriptionWords < MIN_DESCRIPTION_WORDS && terms.usable < MIN_TERMS) {
    return { drop: english ? 'thin' : 'non-english' };
  }
  const line = [...terms.subjects, ...terms.people, ...terms.places, ...terms.times, ...terms.markers];
  const subjectLine = line.length ? `Subjects: ${line.join('; ')}.` : '';
  const budget = MAX_WORDS - wordCount(subjectLine);
  const body = usableDescription ? clampWords(usableDescription, budget) : '';
  const card = [subjectLine, body].filter(Boolean).join('\n');
  return { card, terms, english, descriptionWords, described: wordCount(body) >= DESCRIBED_WORDS };
}
