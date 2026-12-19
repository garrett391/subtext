/**
 * Boots the real interface in jsdom against the fake network, so the wiring
 * between routing, the map view and the panel is exercised rather than assumed.
 * It is a smoke test: it checks things appear and nothing throws, not that they
 * look right.
 */
import assert from 'node:assert/strict';
import './uienv.mjs';
import { installFakeNetwork } from './harness.mjs';

const { window } = globalThis.__dom;

installFakeNetwork();

let passed = 0;
const test = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.log(`FAIL  ${name}\n      ${err.stack?.split('\n').slice(0, 3).join('\n      ')}`);
    process.exitCode = 1;
  }
};

const settle = (ms = 220) => new Promise((r) => setTimeout(r, ms));
const $ = (id) => window.document.getElementById(id);
const text = () => $('panel').textContent;

console.log('\nInterface');

await test('boots to the empty state with examples and the influence sketch', async () => {
  // A size choice from an earlier visit, which the trending test checks was honoured.
  window.localStorage.setItem('subtext:size', 'readers');
  await import('../src/main.js');
  await settle(50);
  assert.equal($('empty').hidden, false);
  assert.equal(window.document.querySelectorAll('.example').length, 6);
  assert.ok($('empty-art').querySelectorAll('circle').length > 10, 'no sketch drawn');
  assert.ok($('empty-art').querySelectorAll('path[transform]').length > 0, 'no arrowheads drawn');
  assert.ok($('search').querySelector('input'), 'no search box');
});

await test('opening a book draws a map and fills the panel', async () => {
  window.location.hash = '#book/OL1W';
  await settle(4000);
  assert.equal($('empty').hidden, true);
  assert.match($('map-title').textContent, /Books beside Watchmen/);
  const dots = window.document.querySelectorAll('.nodes g.node');
  assert.ok(dots.length > 4, `only ${dots.length} dots drawn`);
  assert.match(text(), /Books beside Watchmen/);
  assert.match(text(), /Everything on this map/);

  // Dots are sized the way they were on the last visit, until changed back.
  const readers = $('size').querySelector('[data-size="readers"]');
  assert.equal(readers.getAttribute('aria-checked'), 'true', 'the size choice from the last visit was lost');
  assert.match(text(), /more Open Library readers have logged/);
  $('size').querySelector('[data-size="match"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(300);
  assert.equal(window.localStorage.getItem('subtext:size'), 'match');
});

await test('selecting a dot shows the book, its subjects and its neighbours', async () => {
  const nodes = [...window.document.querySelectorAll('.nodes g.node')];
  const target = nodes.find((n) => (n.getAttribute('aria-label') || '').includes('Dark Knight'));
  assert.ok(target, 'The Dark Knight Returns was not drawn');
  target.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(2500);
  assert.match(text(), /The Dark Knight Returns/);
  assert.match(text(), /subject overlap with Watchmen/);
  assert.match(text(), /Superheroes/);
  assert.match(text(), /Shares subjects with/);
  // Wikidata's genre reaches the panel pills and the relation text.
  assert.match(text(), /Wikidata genres/);
  assert.ok(
    [...$('panel').querySelectorAll('.genres .tag')].some((b) => b.textContent === 'superhero fiction'),
    'the genre pills are missing',
  );
  assert.match(text(), /Wikidata files both as superhero fiction/);
  // So do the award it won and the theme Wikidata gives it, each a map of its own.
  assert.ok(
    [...$('panel').querySelectorAll('.awards .tag')].some((b) => b.textContent.startsWith('Hugo Award for Best Graphic Story')),
    'the award pill is missing',
  );
  assert.ok([...$('panel').querySelectorAll('.themes .tag')].some((b) => b.textContent === 'vigilantism'), 'the theme pill is missing');
  assert.ok([...$('panel').querySelectorAll('.settings .tag')].some((b) => b.textContent === 'New York City'), 'the setting pill is missing');
});

await test('arrow keys walk the map from dot to dot', async () => {
  const doc = window.document;
  const press = (key) => doc.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const nodes = [...doc.querySelectorAll('.nodes g.node')];
  const start = nodes.find((n) => (n.getAttribute('aria-label') || '').includes('Dark Knight'));
  const at = (el) => {
    const d = el.__data__;
    return [d.x, d.y];
  };

  // Every direction either leads somewhere that really is that way, or nowhere.
  const [x0, y0] = at(start);
  let moved = 0;
  for (const [key, dx, dy] of [['ArrowRight', 1, 0], ['ArrowLeft', -1, 0], ['ArrowDown', 0, 1], ['ArrowUp', 0, -1]]) {
    start.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    start.focus();
    press(key);
    const landed = doc.activeElement;
    if (landed === start) continue;
    moved += 1;
    assert.ok(landed.matches('g.node'), `${key} moved focus off the map`);
    const [x, y] = at(landed);
    assert.ok((x - x0) * dx + (y - y0) * dy > 0, `${key} went the wrong way`);
    const title = landed.__data__.label;
    assert.ok(text().includes(title), `${key} focused ${title} without opening it`);
  }
  assert.ok(moved >= 2, 'the arrows led nowhere');

  // In the search box the arrows belong to the suggestions, not the map.
  const before = text();
  $('search').querySelector('input').focus();
  press('ArrowRight');
  assert.equal(text(), before);

  $('search').querySelector('input').blur();
  start.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(2500);
});

await test('a genre on the panel opens a map of everything filed under it', async () => {
  const link = [...$('panel').querySelectorAll('.genres .tag')].find((b) => b.textContent === 'superhero fiction');
  assert.ok(link, 'the genre pill is missing');
  link.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(3000);
  assert.equal(window.location.hash, '#genre/Q1');
  assert.match($('map-title').textContent, /Books Wikidata files as superhero fiction/);
  assert.ok(window.document.querySelectorAll('.nodes g.node').length >= 2, 'too few dots');
  assert.match(text(), /carry this genre and have an Open Library record/);
  assert.match(text(), /Most widely known first/);
});

await test('a genre named in the address bar resolves to its Wikidata ID', async () => {
  window.location.hash = '#genre/q/dystopian%20fiction';
  await settle(3000);
  assert.equal(window.location.hash, '#genre/Q3');
  assert.match($('map-title').textContent, /dystopian fiction/);
});

await test('an award on the panel opens a map of its winners, in the order they won', async () => {
  window.location.hash = '#book/OL1W';
  await settle(4000);
  const nodes = [...window.document.querySelectorAll('.nodes g.node')];
  const target = nodes.find((n) => (n.getAttribute('aria-label') || '').includes('Dark Knight'));
  target.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(2500);
  const pill = [...$('panel').querySelectorAll('.awards .tag')].find((b) => b.textContent.startsWith('Hugo Award'));
  assert.ok(pill, 'the award pill is missing');
  pill.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(3000);
  assert.equal(window.location.hash, '#award/Q9');
  assert.match($('map-title').textContent, /Winners of the Hugo Award for Best Graphic Story/);
  assert.match(text(), /won this award and have an Open Library record/);
  assert.match(text(), /In the order they won/);
  const rows = [...$('panel').querySelectorAll('.link-list .list-main')].map((el) => el.textContent);
  assert.ok(rows.indexOf('The Dark Knight Returns') < rows.indexOf('Watchmen'), `1987 should come before 1988: ${JSON.stringify(rows)}`);
});

await test('a theme named in the address bar becomes a map of books about it', async () => {
  window.location.hash = '#theme/q/totalitarianism';
  await settle(3000);
  assert.equal(window.location.hash, '#theme/Q11');
  assert.match($('map-title').textContent, /Books about totalitarianism/);
  assert.match(text(), /have this as a main subject/);
});

await test("a book Open Library can't describe gets Wikipedia's paragraph, credited", async () => {
  window.location.hash = '#book/OL1W';
  await settle(4000);
  const nodes = [...window.document.querySelectorAll('.nodes g.node')];
  const target = nodes.find((n) => (n.getAttribute('aria-label') || '').includes('Jimmy Corrigan'));
  assert.ok(target, 'Jimmy Corrigan was not drawn');
  target.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(2500);
  assert.match(text(), /graphic novel by Chris Ware, published in 2000/);
  assert.match(text(), /From Wikipedia/);
  assert.ok([...$('panel').querySelectorAll('a')].some((a) => a.textContent.includes('Read on Wikipedia')), 'no link to the article');
});

await test("Wikidata's first publication and language replace the catalogue's reprint year", async () => {
  const nodes = [...window.document.querySelectorAll('.nodes g.node')];
  const target = nodes.find((n) => (n.getAttribute('aria-label') || '').includes('Persepolis'));
  assert.ok(target, 'Persepolis was not drawn');
  target.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(2500);
  assert.match(text(), /First published 2000 in French/);
  assert.match(text(), /Book 1 in the Persepolis series/);
  // A book Open Library does describe keeps its own description.
  assert.match(text(), /A description of Persepolis/);
  assert.doesNotMatch(text(), /From Wikipedia/);
});

await test('an influence map draws directed arrows', async () => {
  window.location.hash = '#influence/OL1A';
  await settle(4000);
  assert.match($('map-title').textContent, /Influence around Alan Moore/);
  assert.ok(window.document.querySelectorAll('.edges line.influence').length > 0, 'no influence lines');
  assert.ok(window.document.querySelectorAll('.arrows path.arrow').length > 0, 'no arrowheads');
  assert.match($('legend-text').textContent, /Arrows run from influence/);
});

await test('a subject map reads its subjects out of the address bar', async () => {
  window.location.hash = '#subject/Graphic%20novels/Dystopias';
  await settle(4000);
  assert.match($('map-title').textContent, /Graphic novels and Dystopias/);
  assert.ok(window.document.querySelectorAll('.chips .chip').length === 2, 'subject chips missing');
  assert.match(text(), /answer to more of your subjects/);
});

await test('a nonsense address falls back to the empty state', async () => {
  window.location.hash = '#nonsense/xyz';
  await settle(200);
  assert.equal($('empty').hidden, false);
});

await test('a named route rewrites itself to a stable ID', async () => {
  window.location.hash = '#book/q/Maus';
  await settle(4000);
  assert.equal(window.location.hash, '#book/OL3W');
  assert.match($('map-title').textContent, /Books beside Maus/);
});

await test('the wordmark leads back to the start', async () => {
  assert.equal($('empty').hidden, true);
  const wordmark = window.document.querySelector('.wordmark');
  assert.ok(wordmark, 'no wordmark');
  wordmark.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  await settle(300);
  assert.equal(window.location.hash, '');
  assert.equal($('empty').hidden, false);
  assert.equal($('crumb').hidden, true);
});


async function typeSearch(query) {
  window.location.hash = '';
  await settle(150);
  const input = $('search').querySelector('input');
  input.value = query;
  input.dispatchEvent(new window.Event('focus'));
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  await settle(2500);
  return [...window.document.querySelectorAll('.results .option')];
}

await test('the search box offers books, authors and subjects together', async () => {
  const rows = await typeSearch('Maus');
  const groups = [...window.document.querySelectorAll('.results .group-label')].map((g) => g.textContent);
  assert.ok(groups.includes('Books'), `groups were ${JSON.stringify(groups)}`);
  assert.ok(rows.some((r) => r.textContent.includes('Maus')), 'Maus was not offered');
  assert.ok(rows.every((r) => r.querySelector('.option-icon svg')), 'a row has no kind icon');
});

await test('things already drawn are offered before anything is fetched', async () => {
  window.location.hash = '#book/OL1W';
  await settle(4000);
  const input = $('search').querySelector('input');
  input.value = 'Maus';
  input.dispatchEvent(new window.Event('focus'));
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  await settle(400);
  const groups = [...window.document.querySelectorAll('.results .group-label')].map((g) => g.textContent);
  assert.ok(groups.includes('On this map'), `groups were ${JSON.stringify(groups)}`);
});

await test('picking an author from search opens their map', async () => {
  const rows = await typeSearch('Spiegelman');
  // A book row names its author too, so match on the row's own name.
  const row = rows.find((r) => r.querySelector('.option-name')?.textContent === 'Art Spiegelman');
  assert.ok(row, `Art Spiegelman was not offered; saw ${JSON.stringify(rows.map((r) => r.textContent))}`);
  row.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(4000);
  assert.equal(window.location.hash, '#author/OL2A');
  assert.match($('map-title').textContent, /Writers near Art Spiegelman/);
});

await test("the search box offers Wikidata's awards and genres as maps", async () => {
  const rows = await typeSearch('hugo');
  const groups = [...window.document.querySelectorAll('.results .group-label')].map((g) => g.textContent);
  assert.ok(groups.includes('On Wikidata'), `groups were ${JSON.stringify(groups)}`);
  const row = rows.find((r) => r.querySelector('.option-name')?.textContent === 'Hugo Award for Best Graphic Story');
  assert.ok(row, `the award was not offered; saw ${JSON.stringify(rows.map((r) => r.textContent))}`);
  row.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(3000);
  assert.equal(window.location.hash, '#award/Q9');
});

await test('a writer’s prizes and Wikipedia’s portrait reach the author panel', async () => {
  window.location.hash = '#author/OL1A';
  await settle(4000);
  const seed = window.document.querySelector('.nodes g.node.seed') || window.document.querySelector('.nodes g.node');
  seed.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(2500);
  assert.ok([...$('panel').querySelectorAll('.awards .tag')].some((b) => b.textContent.startsWith('Hugo Award')), 'the prize is missing');
  assert.doesNotMatch(text(), /Honorary doctorate/);
  // Open Library has a biography for Alan Moore, so Wikipedia's stays out.
  assert.match(text(), /About Alan Moore/);
  assert.doesNotMatch(text(), /From Wikipedia/);
});

await test('a map can be copied out as a reading list', async () => {
  let copied = '';
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: (t) => ((copied = t), Promise.resolve()) },
  });
  window.location.hash = '#book/OL1W';
  await settle(4000);
  const button = [...$('panel').querySelectorAll('.button')].find((b) =>
    b.textContent.includes('Copy as a reading list'),
  );
  assert.ok(button, 'no copy button in the overview');
  button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(200);
  assert.match(copied, /Books beside Watchmen/);
  assert.match(copied, /Watchmen — Alan Moore \(1986\)/);
  assert.match(copied, /openlibrary\.org\/works\/OL1W/);
  assert.match($('status').textContent, /Copied/);
});

await test('a map can be saved as a picture that stands on its own', async () => {
  // jsdom can't rasterise, which is the case the SVG fallback exists for.
  globalThis.XMLSerializer = window.XMLSerializer;
  globalThis.Image = class {
    set src(_url) {
      setTimeout(() => this.onerror?.(), 0);
    }
  };
  const saved = [];
  const realCreate = URL.createObjectURL;
  URL.createObjectURL = (blob) => (saved.push(blob), 'blob:test');
  URL.revokeObjectURL = () => {};
  let filename = '';
  window.HTMLAnchorElement.prototype.click = function () {
    filename = this.download;
  };

  const button = [...$('panel').querySelectorAll('.button')].find((b) => b.textContent.includes('Save as a picture'));
  assert.ok(button, 'no save button in the overview');
  button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(200);
  URL.createObjectURL = realCreate;

  assert.equal(filename, 'subtext-books-beside-watchmen.svg');
  const picture = await saved.at(-1).text();
  assert.match(picture, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1600"/);
  assert.match(picture, />Books beside Watchmen<\/text>/);
  assert.match(picture, />by Alan Moore<\/text>/);
  assert.match(picture, /Open Library/);
  const dots = window.document.querySelectorAll('.nodes g.node').length;
  assert.equal(picture.match(/<circle[^>]*r="/g).length, dots * 3, 'not every dot made it into the picture');
  assert.ok(!/tabindex|class=/.test(picture), 'the picture still leans on the page');
  assert.match($('status').textContent, /Saved the map/);
});

await test('the first screen offers the way back to recent maps', async () => {
  window.location.hash = '#author/OL2A';
  await settle(4000);
  const second = $('map-title').textContent;
  window.location.hash = '#book/OL1W';
  await settle(4000);
  window.location.hash = '';
  await settle(200);

  assert.equal($('recent').hidden, false);
  const links = [...$('recent').querySelectorAll('a')];
  assert.ok(links.length >= 2 && links.length <= 4, `${links.length} recent maps listed`);
  // Newest first, each map once however often it was opened.
  assert.equal(links[0].textContent, 'Books beside Watchmen');
  assert.equal(links[0].getAttribute('href'), '#book/OL1W');
  assert.equal(links[1].textContent, second);
  assert.equal(new Set(links.map((a) => a.getAttribute('href'))).size, links.length);

  // Clearing what's saved forgets them too.
  $('about-button').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const clear = [...window.document.querySelectorAll('dialog .button')].find((b) => b.textContent.includes('Clear saved results'));
  clear.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(200);
  window.document.querySelector('dialog').close();
  window.location.hash = '#book/OL1W';
  await settle(4000);
  assert.equal(JSON.parse(window.localStorage.getItem('subtext:recent')).length, 1);
});

await test('Wikidata’s book-to-book claims reach the map and the panel', async () => {
  window.location.hash = '#book/OL1W';
  await settle(5000);
  const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const dot = (title) =>
    [...window.document.querySelectorAll('.nodes g.node')].find((n) => (n.getAttribute('aria-label') || '').startsWith(title));

  // The sequel shares no subject with anything; the claim alone drew it, and
  // the overview caught up with the map when it arrived.
  assert.ok(dot('Doomsday Clock'), 'the sequel was not drawn');
  assert.match(text(), /Arrows run from a book to one Wikidata records/);
  assert.match(text(), /Doomsday Clock/);
  assert.ok(window.document.querySelectorAll('.arrows path').length >= 2, 'no arrows on a map of books');

  click(dot('Doomsday Clock'));
  await settle(1500);
  assert.match(text(), /Wikidata records that Doomsday Clock follows Watchmen\./);
  assert.doesNotMatch(text(), /% subject overlap/);
  assert.match(text(), /Comes from/);

  // A book Wikidata knows only by a retired ID still gets its lineage listed.
  click(dot('Tales of the Black Freighter'));
  await settle(1500);
  assert.match(text(), /Wikidata records that Tales of the Black Freighter is based on Watchmen\./);
  assert.ok(
    [...$('panel').querySelectorAll('.lineage .list-button')].some((b) => /Watchmen.*Its source/.test(b.textContent)),
    'its source is not listed',
  );

  // A book that was already on the map keeps what the catalogue said about it.
  click(dot('V for Vendetta'));
  await settle(1500);
  assert.match(text(), /% subject overlap with Watchmen/);
  assert.match(text(), /Wikidata records that V for Vendetta was inspired by Nineteen Eighty-Four\./);
  const source = [...$('panel').querySelectorAll('.lineage .list-button')].find((b) => b.textContent.includes('Nineteen Eighty-Four'));
  assert.ok(source, 'the inspiration is not listed under Lineage');
  assert.match(source.textContent, /An inspiration/);

  // The row leads to the book where it sits on this map.
  click(source);
  await settle(1500);
  assert.match($('panel').querySelector('.panel-title').textContent, /Nineteen Eighty-Four/);
  assert.match(text(), /Led to/);
});

await test('a place on a book opens a map of everything set there', async () => {
  window.location.hash = '#book/OL1W';
  await settle(4000);
  const dot = [...window.document.querySelectorAll('.nodes g.node')].find((n) => (n.getAttribute('aria-label') || '').startsWith('Watchmen'));
  dot.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(1500);
  const pill = [...$('panel').querySelectorAll('.settings .tag')].find((b) => b.textContent === 'New York City');
  assert.ok(pill, 'no setting pill');
  pill.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(4000);
  assert.equal(window.location.hash, '#setting/Q60');
  assert.equal($('map-title').textContent, 'Books set in New York City');
  assert.match(text(), /are set here/);
  assert.match(text(), /Maus/);

  const maus = [...window.document.querySelectorAll('.nodes g.node')].find((n) => (n.getAttribute('aria-label') || '').startsWith('Maus'));
  maus.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(1500);
  assert.match(text(), /Wikidata records it as set in New York City\./);

  // Named in the address bar, a place resolves the way a genre does.
  window.location.hash = '#setting/q/London';
  await settle(4000);
  assert.equal(window.location.hash, '#setting/Q84');
  assert.match($('map-title').textContent, /Books set in London/);
});

await test('the search box offers a place as the books set there', async () => {
  const input = $('search').querySelector('input');
  input.focus();
  input.value = 'london';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  await settle(1200);
  const options = [...window.document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
  const option = [...window.document.querySelectorAll('[role="option"]')].find((o) => o.textContent.includes('Books set in London'));
  assert.ok(option, `got ${JSON.stringify(options)}`);
  assert.match(option.textContent, /Setting/);

  // Picking it opens the map, not just offers it.
  window.location.hash = '#book/OL1W';
  await settle(4000);
  input.focus();
  input.value = 'london';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  await settle(1200);
  const pick = [...window.document.querySelectorAll('[role="option"]')].find((o) => o.textContent.includes('Books set in London'));
  pick.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
  pick.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(4000);
  assert.equal(window.location.hash, '#setting/Q84');
  input.blur();
});

await test("this week's trending list is a starting map, and dots can be sized by readers or syllabi", async () => {
  window.location.hash = '';
  await settle(300);
  window.document.querySelector('[data-example="trending"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(4000);
  assert.equal(window.location.hash, '#trending');
  assert.equal($('map-title').textContent, 'Trending on Open Library this week');
  assert.match(text(), /logged most this week/);
  assert.match(text(), /In the order they’re trending/);
  assert.match(text(), /#1\b/);

  // The size control names the map's own measure, and starts on it.
  assert.equal($('size').hidden, false);
  const option = (mode) => $('size').querySelector(`[data-size="${mode}"]`);
  assert.equal(option('match').textContent, 'Rank');
  assert.equal(option('match').getAttribute('aria-checked'), 'true');

  const radius = (title) =>
    Number(
      [...window.document.querySelectorAll('.nodes g.node')]
        .find((n) => (n.getAttribute('aria-label') || '').startsWith(title))
        .querySelector('circle.core')
        .getAttribute('r'),
    );
  // 1984 is first this week; Watchmen is second but on far fewer syllabi.
  assert.ok(radius('Nineteen Eighty-Four') > radius('Watchmen'));
  option('taught').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(300);
  assert.equal(option('taught').getAttribute('aria-checked'), 'true');
  assert.equal($('legend-text').textContent, 'Bigger dots, on more syllabi');
  assert.match(text(), /on more course syllabi/);
  const untaught = radius('V for Vendetta');
  assert.ok(radius('Nineteen Eighty-Four') > radius('Watchmen'), 'more syllabi, bigger dot');
  assert.ok(radius('Watchmen') > untaught, 'a book on no syllabus is the smallest');
  assert.equal(window.localStorage.getItem('subtext:size'), 'taught');

  option('readers').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(300);
  assert.ok(radius('Watchmen') > radius('V for Vendetta'), 'more readers, bigger dot');

  // The count shows on the book itself.
  const watchmen = [...window.document.querySelectorAll('.nodes g.node')].find((n) => (n.getAttribute('aria-label') || '').startsWith('Watchmen'));
  watchmen.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(1500);
  assert.match(text(), /Number 2 on Open Library’s trending list this week/);
  assert.match(text(), /1.9K readers on Open Library/);
  assert.match(text(), /on 120 syllabi/);

  // Maps of writers have no counts, so the control steps aside — and the
  // choice comes back on the next map of books.
  window.location.hash = '#author/OL1A';
  await settle(4000);
  assert.equal($('size').hidden, true);
  window.location.hash = '#book/OL1W';
  await settle(4000);
  assert.equal($('size').hidden, false);
  assert.equal(option('match').textContent, 'Match');
  assert.equal(option('readers').getAttribute('aria-checked'), 'true');
  option('match').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(300);
  assert.equal($('legend-text').textContent, 'Closer colours, closer subjects');
});

console.log('\nDescription index');

const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const dotFor = (title) =>
  [...window.document.querySelectorAll('.nodes g.node')].find((n) => (n.getAttribute('aria-label') || '').startsWith(title));
const likeButton = () => [...$('panel').querySelectorAll('button')].find((b) => b.textContent === 'Map books described like this');

await test('without the index files, nothing about the description index shows', async () => {
  window.location.hash = '#book/OL1W';
  await settle(4000);
  assert.doesNotMatch(text(), /description index/);
  click(dotFor('V for Vendetta'));
  await settle(1500);
  assert.ok(likeButton(), 'the button should be there to be revealed');
  assert.equal(likeButton().hidden, true, 'offered a map the index cannot draw');
  assert.doesNotMatch(text(), /described differently|descriptions read alike/);
});

// From here on the site has a description index: the test fixture, in the
// real format. The app's module is the one main.js loaded, so forgetting what
// it learned while the files were missing is one call.
const { serveEmbeddings } = await import('./harness.mjs');
const { buildEmbeddingFixture } = await import('./embeddings-fixture.mjs');
const embeddings = await import('../src/api/embeddings.js');
serveEmbeddings(buildEmbeddingFixture());
embeddings.configureEmbeddings();

await test('a book map explains what the descriptions did to each link', async () => {
  window.location.hash = '';
  await settle(300);
  window.location.hash = '#book/OL1W';
  await settle(5000);
  // Books no subject reaches, brought by their descriptions, and said so.
  assert.ok(dotFor('Astro City') || dotFor('Swamp Thing'), 'no described-alike guest was drawn');
  assert.match(text(), /because their Open Library descriptions and subjects read like it/);

  click(dotFor('V for Vendetta'));
  await settle(1500);
  assert.match(text(), /% subject overlap with Watchmen/);
  assert.match(text(), /Catalogued alike, described differently/);

  click(dotFor('Nineteen Eighty-Four'));
  await settle(1500);
  assert.match(text(), /Their Open Library descriptions and subjects, read together, come out alike, which draws them closer/);
  assert.equal(likeButton().hidden, false, 'a book in the index should offer its map');

  // A book the index doesn't cover gets the catalogue's account alone, and no button.
  click(dotFor('Jimmy Corrigan'));
  await settle(1500);
  assert.match(text(), /% subject overlap with Watchmen/);
  assert.doesNotMatch(text(), /described differently|descriptions read alike/);
  assert.equal(likeButton().hidden, true);

  const guest = dotFor('Astro City') || dotFor('Swamp Thing');
  click(guest);
  await settle(1500);
  assert.match(text(), /description and subjects, read together, come out like Watchmen’s \(\d+% alike\), though the two share few subject headings; the description index brought it here/);
  assert.doesNotMatch(text(), /% subject overlap/);
});

await test('the panel button opens a map of books described like it', async () => {
  click(dotFor('The Dark Knight Returns'));
  await settle(1500);
  click(likeButton());
  await settle(4000);
  assert.equal(window.location.hash, '#like/OL5W');
  assert.equal($('map-title').textContent, 'Books described like The Dark Knight Returns');
  assert.match(text(), /from the description index/);
  assert.match(text(), /chosen without a search\. Each is then read from Open Library/);
  assert.match(text(), /Most alike first/);
  assert.match(text(), /\d+% alike/);
  assert.equal($('size').querySelector('[data-size="match"]').textContent, 'Alike');

  // The list reads most alike first.
  const subs = [...$('panel').querySelectorAll('.link-list .list-sub')]
    .map((el) => /^(\d+)% alike$/.exec(el.textContent))
    .filter(Boolean)
    .map((m) => Number(m[1]));
  assert.ok(subs.length > 5, `only ${subs.length} rows`);
  for (let i = 1; i < subs.length; i++) assert.ok(subs[i - 1] >= subs[i], `the list is out of order: ${subs}`);

  click(dotFor('Watchmen'));
  await settle(1500);
  assert.match(text(), /Read with its subjects, its Open Library description comes out \d+% like The Dark Knight Returns’s\./);
  // The seed of this map doesn't offer the map it's already on.
  click(dotFor('The Dark Knight Returns'));
  await settle(1500);
  assert.match(text(), /This map starts from this book/);
  assert.equal(likeButton().hidden, true);
});

await test('a described-like map of a book outside the index says so kindly', async () => {
  window.location.hash = '#like/OL9W';
  await settle(3000);
  assert.match($('status').textContent, /isn't in the description index\. It covers 18 well-known works/);
  assert.equal($('empty').hidden, false);
});

await test('the about dialog explains the description index and what this copy carries', async () => {
  click($('about-button'));
  await settle(300);
  const dialog = window.document.querySelector('dialog.settings');
  assert.match(dialog.textContent, /The description index/);
  assert.match(dialog.textContent, /never runs a model, and nothing about what you look at is sent anywhere/);
  assert.match(dialog.textContent, /npm run embeddings/);
  assert.match(dialog.textContent, /carries 18 books in it, built on 2026-12-01/);
  dialog.close();
});

console.log(`\n${passed} passed${process.exitCode ? ', with failures above' : ''}\n`);
process.exit(process.exitCode || 0);
