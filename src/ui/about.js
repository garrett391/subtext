import { clearCache } from '../api/cache.js';
import { embeddingIndex } from '../api/embeddings.js';
import { forgetMaps } from './recent.js';
import { h, icons } from './dom.js';

/**
 * Undertone opened with a dialog asking for an API key. Subtext has nothing to
 * ask for: Open Library, Wikidata and Wikipedia are all open, so this is only
 * here to say where the data comes from and to let someone clear what's been
 * saved.
 */
export function createAbout() {
  const dialog = h('dialog', { class: 'settings', 'aria-labelledby': 'about-title' });
  document.body.append(dialog);

  const link = (href, label) =>
    h('a', { class: 'text-link', href, target: '_blank', rel: 'noopener noreferrer' }, label, h('span', { class: 'link-icon', html: icons.external }));

  function render() {
    const clearButton = h(
      'button',
      {
        type: 'button',
        class: 'button',
        onClick: async () => {
          clearButton.disabled = true;
          await clearCache();
          forgetMaps();
          clearButton.textContent = 'Saved results cleared';
          clearButton.disabled = false;
        },
      },
      'Clear saved results',
    );

    // What this copy of the site shipped with, filled in once the manifest is read.
    const indexStatus = h('p', { class: 'hint' });
    embeddingIndex()
      .then((index) => {
        indexStatus.textContent = index
          ? `This copy of the site carries ${index.rows.toLocaleString('en')} books in it, built on ${String(index.version).split('.')[0]}.`
          : 'This copy of the site has no description index, so every map is drawn from the catalogue and Wikidata alone.';
      })
      .catch(() => {});

    dialog.replaceChildren(
      h('h2', { id: 'about-title', text: 'Where this comes from' }),
      h('p', {
        class: 'dialog-lead',
        text: 'Subtext draws maps of books from three open sources. None needs an account or an API key, which is why there is nothing to set up here.',
      }),
      h(
        'section',
        { class: 'section' },
        h('h3', { text: 'Open Library' }),
        h('p', {
          class: 'hint',
          text: 'The Internet Archive’s catalogue: titles, authors, covers, and the subject headings every map is built from, plus how many of its readers have shelved each book, how many course syllabi assign it (counted by Open Syllabus), and what was most read this week. Similarity here means two books are catalogued under the same specific subjects — which is a real signal, and a different one from what readers think goes together.',
        }),
        link('https://openlibrary.org', 'openlibrary.org'),
      ),
      h(
        'section',
        { class: 'section' },
        h('h3', { text: 'Wikidata' }),
        h('p', {
          class: 'hint',
          text: 'Supplies the influence arrows, from claims editors have recorded that one writer shaped another, the arrows between books, from claims that one is based on, inspired by or follows another, and four controlled vocabularies that can each be mapped in their own right: genres, main subjects, settings, and awards. It also knows when a book was first published and in what language. Coverage is deep for well-documented books and writers and empty for many others, and influence is an argument rather than a measurement. When Wikidata is busy, those pieces are missing and nothing else changes.',
        }),
        link('https://www.wikidata.org', 'wikidata.org'),
      ),
      h(
        'section',
        { class: 'section' },
        h('h3', { text: 'Wikipedia' }),
        h('p', {
          class: 'hint',
          text: 'The opening paragraph of a book’s or a writer’s article, shown when Open Library has no description of its own. Only articles Wikidata has already matched to the book are asked for, so nothing is guessed from a title. The text is Wikipedia’s, under CC BY-SA, and is credited where it appears.',
        }),
        link('https://en.wikipedia.org', 'en.wikipedia.org'),
      ),
      h(
        'section',
        { class: 'section' },
        h('h3', { text: 'The description index' }),
        h('p', {
          class: 'hint',
          text: 'A static file shipped with the site: for about fifty thousand well-known works, a list of numbers worked out ahead of time from each one’s Open Library description and subjects by all-MiniLM-L6-v2, an open language model (Apache 2.0). About a quarter had no usable description and were read from their subjects alone. Authors’ names and most titles are left out of what it read, so books are matched more on what they’re about than on who wrote them. It is an extra opinion on how alike two books are: it can strengthen or weaken a link, bring a few books described like a book onto its map, and draw a map of books described like one. Your browser only reads the file, a dozen or two small pieces of it for a map; the site never runs a model, and nothing about what you look at is sent anywhere. Niche books are often not in it, and then nothing changes. Whoever runs Subtext can rebuild it on their own machine with npm run embeddings; otherwise it stays exactly as it was shipped.',
        }),
        indexStatus,
      ),
      h(
        'section',
        { class: 'section' },
        h('h3', { text: 'Saved results' }),
        h('p', {
          class: 'hint',
          text: 'Answers are kept in this browser for a week, so maps you have already opened come back instantly and three free services aren’t asked the same question twice. The first screen also lists the last few maps you drew. Nothing leaves your machine, and clearing forgets both.',
        }),
        clearButton,
      ),
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'button primary', onClick: () => dialog.close() }, 'Close')),
    );
  }

  return {
    open() {
      render();
      dialog.showModal();
    },
  };
}
