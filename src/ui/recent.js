import { h } from './dom.js';

// The last few maps you drew, kept in this browser so the first screen can
// offer the way back to them. Only the address and the title are stored; the
// maps themselves are in the response cache, which is why they reopen quickly.
const KEY = 'subtext:recent';
const KEEP = 4;
const ROWS = 2;

function read() {
  try {
    const list = JSON.parse(window.localStorage.getItem(KEY) || '[]');
    return Array.isArray(list) ? list.filter((x) => x && typeof x.hash === 'string' && typeof x.title === 'string') : [];
  } catch {
    return []; // Storage is off or holds something unreadable: no history, no harm.
  }
}

function write(list) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* private browsing or a full disk: the feature quietly isn't there */
  }
}

/** Puts a map at the front of the list, moving it there if it's already known. */
export function rememberMap(hash, title) {
  if (!hash || !title) return;
  write([{ hash, title }, ...read().filter((x) => x.hash !== hash)].slice(0, KEEP));
}

export function forgetMaps() {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    /* nothing to forget */
  }
}

/**
 * Fills the first screen's "Recently" row, or hides it when there's no history.
 * It measures what it drew, so the first screen has to be showing when it runs.
 */
export function renderRecent(root) {
  const list = read();
  root.hidden = list.length === 0;
  const links = list.map((item) => h('a', { class: 'recent-link', href: item.hash, title: item.title, text: item.title }));
  root.replaceChildren(h('span', { class: 'recent-label', text: 'Recently' }), ...links);

  // The first screen is one screen: the row gets two lines and no more. Short
  // titles share a line, so how many maps that is depends on what they're called.
  // The stylesheet clips the rest; this takes the clipped links out of the tab
  // order too, and does it again once the real fonts have arrived and moved things.
  const trim = () => {
    for (const link of links) link.hidden = false;
    // Measured in one pass, before anything is hidden: hiding a link moves the rest.
    const tops = links.map((link) => link.offsetTop);
    const rows = [...new Set(tops)].sort((a, b) => a - b);
    links.forEach((link, i) => (link.hidden = rows.length > ROWS && tops[i] > rows[ROWS - 1]));
  };
  trim();
  document.fonts?.ready.then(() => {
    if (links[0]?.isConnected) trim();
  });
}
