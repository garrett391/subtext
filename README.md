# Subtext

Explore books as a map. Search for a book, a writer, or a subject, and Subtext draws a network where things catalogued alike sit close together and share colours.

Book maps, author maps, subject maps, genre maps, award maps, theme maps, setting maps, and influence maps — who read whom — plus paths that connect any two books, and a map of what Open Library's readers picked up this week.

## Setup

You need [Node.js](https://nodejs.org) 20 or newer. That's all: Open Library, Wikidata and Wikipedia are all open, so there's no account to make and no API key to paste.

```bash
npm install
npm run dev
```

Open <http://127.0.0.1:5173>.

## Using it

- **Search** for a book, a writer, or a subject. Pick a subject to add it as a chip, and add up to four to combine them, like `graphic novels` + `autobiography`.
- Anything already drawn shows up under **On this map** at the top of the results, with no network call. Picking it jumps to that dot instead of starting a new map — handy once a map gets dense, or on touch where there's no hover.
- Type the name of a genre or a prize — `planetary romance`, `Booker Prize` — and it turns up under **On Wikidata**, as a map of everything filed under it.
- **Hover** a dot to see its neighbourhood. **Click** it for details, subjects, and a ranked list of everything else filed under the same headings.
- That list is the full ranking, not only what the map drew, so it doubles as a way to read a map on a phone where few labels fit. Rows already on the map take you to them; rows that aren't have a **+** and get added right where you are, which makes "show me more like this" one at a time instead of ten.
- **Double-click** a dot (or use "Show more like this") to grow the map outward from it.
- **Map books described like this**, on a book that's in the description index, draws the books whose Open Library descriptions read most like it (`#like/OL…W`). See *Description index* below.
- **Show me something different** jumps to whatever sits farthest from the dot you selected.
- Click a subject on any book or writer to map that subject. Click a book under "Best known for" to switch to a book map.
- Under a book's subjects, up to four rows of pills come from Wikidata: its **genres**, its **themes** (what Wikidata gives as the book's main subject), where it is **set**, and the **awards** it won, each with the year. Click any of them to map everything Wikidata files under it — every planetary romance, everything about totalitarianism, everything set in Tokyo, every Hugo winner.
- Type a place into the search box and it offers **Books set in** that place.
- A book's line of small print says when it was first published and, if it wasn't English, in what language: *First published 1961 in Polish*. That comes from Wikidata too, because the catalogue's earliest year is usually a reprint's.
- Where Open Library has no description of a book or a writer, Wikipedia's opening paragraph stands in, credited and linked.
- The overview panel lists everything on the map, ranked by closeness to your starting point. Tap a row to go to that dot.
- **Copy as a reading list** puts the whole map on the clipboard as a numbered list with Open Library links — a map is already a ranked list of things to read, so it may as well be able to become a handout.
- On a phone, the details panel is a bottom sheet. Drag the grip at its top to resize it, or tap the grip to collapse it down to the grip alone and get nearly the whole screen for the map. It rests at three heights: peek, half, and full.
- **Save as a picture** on a map's overview downloads the whole map as a titled PNG, with its sources named, for a slide or a handout.
- The first screen lists the last few maps you drew, newest first, so you can pick up where you left off. They're kept in your browser only.
- Press `/` to jump to search and `Esc` to clear a selection. The arrow keys walk the map, opening the nearest dot in that direction. The browser's back button works, and every map has its own URL you can bookmark.

### Influence

**Trace their influence** builds a different kind of map. Every other line in Subtext is symmetric — two books resemble each other — but influence points one way, so those maps are drawn with arrows, and the layout reads left to right: writers who came before sit to the left of your writer, writers who came after sit to the right. A second hop reaches back another generation, which is where it stops being a list and starts being a line of descent.

This is the one thing here a catalogue can't give you. It comes from Wikidata's "influenced by" property, which is an editorial claim rather than a measurement: someone read the biographies and recorded that one writer shaped another. Coverage runs deep for well-documented writers and stops dead for many others. Read the arrows as arguments, which for a writing class is the interesting part.

### Trending, readers and syllabi

**Trending** on the first screen (`#trending`) maps the books Open Library's readers logged most in the past week, in order, linked the way every other map is. Bigger dots are higher on the list. The list mixes novels with self-help and textbooks, which is the point: it is what people are reading, not what a catalogue thinks belongs together. Editions sometimes appear on it and are skipped, since only works can be drawn, and the ranks count only what is left.

On any map of books, the control beside the zoom buttons changes what dot size means. **Match** (or **Fame** on a collection, **Rank** on Trending) is the map's own measure. **Readers** sizes each book by how many Open Library members have put it on a reading shelf; **Taught** by how many course syllabi assign it, a count Open Library takes from [Open Syllabus](https://www.opensyllabus.org). Both arrive with the search results the map is built from, so they cost no extra requests, and both are read on a log scale, since *Pride and Prejudice* sits on thousands of syllabi and most books on none. A book whose count search didn't return gets the smallest dot rather than a guess. The choice is kept between visits; maps of writers have no counts, and the control steps aside on them.

### Paths

**Find a path from here** draws a route between two books, following the strongest connections all the way: a lineage from one book to another without an abrupt jump.

Once you've started a path, the other end can be a dot on the current map, or anything found through the search bar. Subtext routes between books, so a writer at either end becomes the book of theirs that stayed in print longest.

Paths have their own URLs, so `#path/book/OL2163089W/to/book/OL3521805W` can be bookmarked or shared. **Clear the path** puts the surrounding map back.

## How it works

**Data.** [Open Library](https://openlibrary.org) supplies titles, writers, covers, the subject headings every map is built from, reader and syllabus counts, and the weekly trending list. [Wikidata](https://www.wikidata.org) supplies the influence arrows, the links between one book and another, four controlled vocabularies — genres, main subjects, settings, awards — and the year and language a book first appeared in. [Wikipedia](https://en.wikipedia.org) supplies a paragraph of prose where the catalogue has none. None needs a key.

**Similarity.** Open Library has no "books like this book" endpoint, so similarity is computed rather than looked up. It rests mostly on subjects, with where a book is shelved and how long it is as second opinions. Every work carries a list of subjects, and three things happen to that list before it's usable:

1. *The metadata goes.* A lot of what's filed under "subjects" describes the scan rather than the book — "Accessible book", "Protected DAISY", "nyt:graphic_books=2010-04-25".
2. *Compound headings are split into facets.* Library subjects arrive as compounds: `Superheroes -- Comic books, strips, etc.`, or the publisher's `COMICS & GRAPHIC NOVELS / Superheroes`. Splitting on the separators means a book catalogued one way still matches a book catalogued the other.
3. *They're weighted by rarity.* "Fiction" says almost nothing; "Autobiographical comics" says almost everything. Every subject search reports how many books carry that heading, and that count becomes the weight. Subtext remembers what it learns, so later maps in a session are sharper than earlier ones.

Which headings get *searched* matters separately. Some uploaders file under a namespace of their own, and that spelling is a private vocabulary: `genre:high fantasy` sits on 98 works, 36 of them volumes of two Japanese series, where plain `high fantasy` sits on nearly nine hundred. The prefix comes off. `series:` headings are kept for similarity but never searched, since one returns the series and nothing else. And because a long series is catalogued a volume at a time with identical headings, one manga can take twenty-eight of the forty places under a heading — so past a writer's second book in a list, each counts for less than the last.

Two books are then compared by cosine similarity over those weighted facets.

**Shelves.** A subject heading is a flat label — "feminism" is stamped on the theory and on the novel alike — where a call number is a hierarchy that can tell them apart. Open Library sends two along with every search result at no extra cost, and *The Stepford Wives* at PS3523 and *The Politics of Reality* at HQ1154 are the same subject on different floors of the building.

What a number means depends on where in the scheme it sits, which is the part worth getting right. Usually it's the topic, so neighbouring numbers are neighbouring subjects. But class P, where most fiction lands, numbers its national literatures by *individual author*: Mistborn is PS3619.A533 — American literature, "began publishing 2001 or later, surname S", cutter for "anderson". The next number along is the next letter of the alphabet, so proximity is switched off there and the period is read instead, which puts contemporaries together in a way a publication year can't, being full of reprints.

Cataloguers disagree, so the commonest number wins: the real record for *The Stepford Wives* has eight PS3523s, four PZ4s, and one PR6019 filing Ira Levin in the middle of James Joyce. A book nobody classified — about one in ten — is scored on subjects alone rather than penalised, since treating it as filed somewhere else would push exactly the thinnest records off the map.

**Length.** Page counts arrive in the same response. Length is poor evidence of resemblance, so it only holds back a pairing that is obviously the wrong size and never creates one: nothing until one book is twice the other, and never more than a fifteen per cent penalty. A ninety-six-page mini-comic and a five-hundred-page graphic novel can share every heading they have and still be different objects.

**Genres.** Wikidata files works under a controlled vocabulary of genres, one item per genre, where a library heading is whatever a cataloguer typed. That catches what cataloguing misses: *Solaris* and *Dune* are both `planetary romance`, *Frankenstein* is `epistolary novel` and `body horror literature`, and no library heading says any of that. The join is the same Open Library ID that finds a writer for the influence map, so a whole map's worth of books is looked up in one batched query.

Run backwards, the same property is a map of its own: see *Collection maps* below.

It reaches roughly half a map — four books in ten resolve to an item, five in six of those carry a genre — so it is additive only. A pair that shares a genre is lifted towards each other; a pair that can't be checked is left exactly as the catalogue scored it, and a pair that was checked and shares nothing is left alone too, because a Wikidata genre list is usually one entry long and a missing match says more about the list than about the books. Genres describing the form rather than the story (`novel`, `graphic novel`) count for nothing, and the rest are weighted by how many books on the map carry them: `science fiction` on a map seeded from *Dune* is the common ground, `planetary romance` on two of them is the finding. The map is drawn from the catalogue first and lifted once Wikidata answers, the same way influence arrives.

**Lineage.** Wikidata also records links between one book and another, as opposed to between their writers: that a book is based on another, was inspired by it, or follows it. A catalogue can't hold these — *Wide Sargasso Sea* and *Jane Eyre* share almost no headings. On any map of books, a link between two books already drawn becomes an arrow from the earlier to the later. On a book's own map, the books its links lead to are brought onto the map even when no shared subject put them there, up to six. The far end has to have an Open Library work ID, which keeps the films and operas "based on" famous novels out. "Follows" only counts between two books in the same series, because on a novel Wikidata uses it as often for the author's next book as for a sequel. Wikidata sometimes holds an ID that Open Library has since merged into another record; those are followed to the record they became. A book's panel lists the same links under **Lineage**, whether or not the other book is drawn. Most books have none, and then nothing is shown.

**Description index.** Subject headings say what a cataloguer filed a book under; a description says what the book is. Subtext ships a static file, `public/embeddings/`, that turns the descriptions of about 53,000 well-known works — the roughly 69,000 works at least twenty Open Library readers have shelved, less those with too little description or too few subjects to read — into vectors with [all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2), an open sentence-embedding model under Apache 2.0. Each book's description is read together with its subjects; about a quarter of the books have no usable description and are read from their subjects alone. Authors' names and titles of more than one word are left out, so books are matched more on what they're about than on who wrote them or what they're called — though characters' names stay, which is why *Nineteen Eighty-Four*, whose hero is called Winston, sits closer than it should to books about Churchill. Alongside each vector the file stores the book's closest neighbours, worked out when it was built.

The site never runs the model. It reads the manifest, a sorted lookup table, and only the shards holding the books on the map in front of you — similar books share shards, so a book map usually touches a dozen or two of about 70 KB each, around a megabyte, plus a 420 KB lookup table once a visit — and leaves them to the browser's HTTP cache. Nothing is sent anywhere.

It is used three ways, all on maps of books:

- *Links.* Where both books are in the index, how alike their descriptions read is blended into the link between them, at 40 per cent. Unlike genres it can lower a link as well as raise it: *V for Vendetta* is catalogued like *Watchmen* and described like a dystopian novel. A book that isn't in the index keeps the catalogue's score — unknown is never dissimilar — and two descriptions that are nearly word for word the same, which is usually one series blurb on every volume, count as a strong resemblance rather than the strongest there is. The panel says so when the description moved a link by more than a tenth and the descriptions really are alike, or really aren't: *Their Open Library descriptions read alike*, or *Catalogued alike, described differently*.
- *Guests.* On a book's own map, up to six books whose descriptions read most like it are brought on even when no shared subject put them there, the way lineage brings books along. They come from the seed's stored neighbour list, but each is measured on the stored vectors, the same way every link is, before it's asked for from Open Library, and it has to read at least eight tenths as alike as a book usually does to its closest neighbour. Two records with the same blurb aren't guests.
- *Described-like maps* (`#like/OL…W`). The seed and the two dozen books nearest it in the index (a few of their nearest stand by in case Open Library can't return one), woven with the description counting for most and the subjects still drawn.

How alike is alike is read off the index itself: the manifest records what a random pair of books scores and what a book scores against its closest neighbour, and similarity is placed between the two. Where it also records how close the closest tenth of closest neighbours get, a typical closest neighbour reads as 85 per cent alike and the scale keeps rising to 100 there, so the very closest books can still be told apart. Path maps are left out: a route follows the catalogue's links.

The file is what it is. If you never rebuild it, the copy committed with the site is used as shipped; if you want a fresher one, `npm run embeddings` rebuilds it on your own machine — see [scripts/embeddings/README.md](scripts/embeddings/README.md). If the files are missing or unreadable, every map is drawn exactly as it would be without them.

**Collection maps.** Any of Wikidata's vocabularies run backwards — everything filed as `planetary romance` that also has an Open Library work ID — is a subject map from a vocabulary no library has, and it reaches every book Wikidata knows rather than the half of a map that happens to resolve. Three of them are drawn the same way:

- *Genre maps* (`#genre/Q2630193`) come from the genre property above.
- *Award maps* (`#award/Q255032`) come from "award received", which is where Wikidata records that *Dune* won the Hugo Award for Best Novel in 1966. The Hugo, the Nebula, the Booker, the Pulitzer and the Prix Goncourt each have fifty to ninety winners with an Open Library record. Canonical lists are recorded the same way, so *Le Monde's 100 Books of the Century* is an award map too; a number in the name is how one is told from a prize. Where Wikidata recorded the year, the panel lists the winners in the order they won.
- *Theme maps* (`#theme/Q128135`) come from "main subject": everything Wikidata says is *about* totalitarianism, or orphans, or artificial intelligence, fiction and non-fiction alike. Main subjects are recorded on about a quarter of the books Wikidata links to Open Library, so these maps are smaller and lean towards the well known.
- *Setting maps* (`#setting/Q84`) come from "narrative location": everything Wikidata says is set in London, or Tokyo, or Middle-earth. About seven thousand books with an Open Library record carry one. London, Paris and New York each run past two hundred, Vienna to about thirty, Tokyo to under twenty, and many cities to none. Wikidata records the setting at whatever grain an editor chose — *Pride and Prejudice* is set in Hertfordshire and also at Netherfield — and a book set in London isn't also filed under England, so a bigger place is not a bigger map. On a book's panel the best-known places come first.

One query returns the works, best known first, judged by how many Wikipedias have an article on each; Open Library's search accepts a batch of work IDs OR'd together, so the top sixty are read back with subjects, call numbers and page counts in two round trips, and then linked the way every other map is linked. Dots are sized by fame rather than by closeness, since every book here answers to the collection equally, and the size is read on a log scale because one book sits on a hundred Wikipedias and most sit on a handful.

Two things need cleaning on the way. Wikidata records an Open Library ID on writers and on single editions as well as on works, and both are left out, since this map is books. And one item can carry several work IDs — Dune's carries three, one of which is Dune Messiah — so the work whose catalogue title matches the item's name is the one drawn, and the rest are dropped rather than duplicated. Open Library also merges duplicate records and leaves redirects behind, which Wikidata goes on citing: two of Dune's three IDs lead, by way of each other, to a fourth that only the search index knows. An item that comes back with nothing, or with a title that isn't its own, has its dead IDs followed to wherever they went, a few at a time.

**One book, on Wikidata.** Selecting a book asks Wikidata one more question, in one query: when it was first published, in what language, what it's about, what it won, what series it belongs to, and where its Wikipedia article is. The first-publication date replaces the catalogue's year on the panel, because Open Library's earliest year is the earliest *edition* it has catalogued, which for anything older than a few decades is a reprint. The language is only mentioned when it isn't English — that *Solaris* was written in Polish is the fact; that *Dune* was written in English isn't — and where Wikidata lists two, as it does for *Nineteen Eighty-Four* (English and Newspeak), the one with the lower item number wins, since the established languages were entered first. Awards come best known first, judged the same way books are.

**Wikipedia.** Open Library's descriptions are whatever a contributor pasted in, and most works have none. Wikipedia's lead paragraph is edited prose, and its summary endpoint hands it over in one small response. Subtext only ever asks for an article Wikidata has already matched to the book or writer in hand, so nothing is guessed from a title, and it only fills gaps: a description Open Library does have is kept. The text is Wikipedia's, under CC BY-SA, and is credited and linked where it appears. When Open Library has no cover or photograph either, Wikipedia's picture stands in.

**Building a map.** Subtext takes the subjects that make the seed specific, reads what else is filed under each, and ranks what comes back on two things: how much of the seed's subject profile it shares, and how many of those subject lists it turned up in, and how high. Because every candidate arrives with its own subject list, the links *between* candidates cost nothing extra — a recommendation API would need one request per connection. Each dot keeps only its strongest handful of links, which is what separates a map you can read from a ball of yarn.

**Colour.** Colours come from the layout itself. The seed sits near-white at the centre, and colour gets more vivid with distance, with the direction setting the hue. Since the force layout pulls similar books together, neighbours share hues and distant corners of the map land on opposite sides of the colour wheel. Colours use OKLCH so every hue has the same perceived brightness. On an influence map this has a useful side effect: because generations are laid out left to right, ancestors and descendants land in opposite hue families.

**Paths between two books.** Subtext reads outward from both ends at once, strongest links first, checking after each round whether the two sides have met. Every step also links back to what's already been found, so by the time they touch there's a real weighted graph to search, and the route returned is the smoothest one through it rather than the first one that closed the gap. The map then shows the route plus the closest books around each step.

The budget counts books opened, not requests: 12 by default, up to 30. Opening a book means reading the two subjects that lead out of it, and since neighbouring books share subjects heavily, most of those reads come back from the cache.

**Graph algorithms** (in `src/graph/analysis.js`):

- *Clusters* come from Louvain community detection.
- *Bridges* are dots with high betweenness centrality whose neighbours span more than one cluster — usually the most interesting thing on a map.
- *Paths* use Dijkstra's algorithm, where a strong resemblance counts as a short distance.

**Caching.** Results are saved in your browser (IndexedDB) for a week, so maps you've seen load instantly and three free services aren't asked the same question twice. A service that couldn't be reached is the exception: a shrug isn't remembered, so a busy afternoon at Wikidata's query service doesn't leave a map without its genres for a week. Requests are paced at about four a second. You can clear saved results from the info button in the top bar.

**Addresses.** Books and writers live in the URL by their Open Library ID rather than their name, because titles collide constantly, and genres, awards, themes and settings by their Wikidata ID. A URL can also name something instead — `#book/q/Watchmen`, `#author/q/Ursula K. Le Guin`, `#genre/q/planetary romance`, `#award/q/Booker Prize`, `#theme/q/totalitarianism`, `#setting/q/Tokyo` — which gets resolved once and rewritten to the stable form. Wikidata's one-line descriptions do the disambiguating: "fantasy" is a genre, a film and a band.

## Project structure

```
src/
  api/
    openlibrary.js  Open Library client: pacing, caching, error messages, clean data shapes
    wikidata.js     Influence, genres, awards, themes, and what one book is — over SPARQL, with graceful failure
    wikipedia.js    The opening paragraph of an article Wikidata has already named
    cache.js        Memory and IndexedDB cache
    embeddings.js   Reads the description index's static files: manifest, lookup, shards, calibration
  graph/
    subjects.js     Subject cleaning, faceting and weighting — the similarity model
    classification.js  Library of Congress and Dewey numbers, read for what they mean where
    genres.js       Wikidata genres as an additive third opinion: form words dropped, rarity weighted
    build.js        Builds book, author, subject, collection, influence, described-like and path maps; grows maps from a dot
    analysis.js     Clusters, bridges, paths, farthest dot
    color.js        Spectral colouring
  ui/
    graphView.js    D3 rendering, force layout, directed influence arrows, zoom, hover, labels
    search.js       Search box with book, author, subject, genre and award results
    panel.js        Details panel
    sheet.js        Bottom-sheet behaviour for the panel on small screens
    about.js        Where the data comes from, and clearing the cache
    status.js       Status line
    dom.js          Small DOM helper and icons
  main.js           Routing and app state
  style.css         All styles
test/
  run.mjs           The subject model and every map builder, against a fake catalogue
  ui.mjs            The interface booted in jsdom and driven through real flows
  harness.mjs       Stand-in Open Library, Wikidata and Wikipedia, and the site's own index files
  embeddings-fixture.mjs  A tiny description index in the real file format
  snapshot.mjs      Every score on a set of maps, compared against no-embeddings.golden.json
```

## Tests

```bash
npm test
```

None of the three services is contacted, and the description index is a fixture in the same format. One test builds a set of maps with the index switched off and with its files missing, and checks every score against a snapshot taken before the index existed. `test/harness.mjs` answers in the same shapes the real ones do, which means the scoring, the weaving, the direction of every influence arrow, and the whole routing-to-panel path are all exercised offline. There's also `npm run render`, which dumps the empty-state sketch and a live map to SVG so the drawing code can be looked at rather than only asserted about.

## Known limits

- Open Library's cataloguing is uneven. A well-known book has dozens of useful subjects; an obscure one may have three, and a recent one may have none, in which case Subtext says so and suggests mapping the writer instead.
- Subject headings are phrased in ways nobody guesses — half of comics history sits under `Comic books, strips, etc`. The search box carries a starting vocabulary of headings that do return books, and shows how many books are behind each suggestion.
- Shared subjects are a real signal but a different one from what readers think goes together. Two books can be catalogued identically and read nothing alike.
- Call numbers are assigned one edition at a time and disagree. Taking the commonest throws out the worst of it, but a book with a single odd record is filed by that record. Where the LC schedule wasn't checked, ranges err towards reading a number as an author rather than a topic, which loses signal rather than inventing it.
- Wikidata's influence coverage is thin outside well-documented writers, and absent for most living ones. Its book-to-book links are thinner still, and what counts as "based on" or "inspired by" is whatever an editor recorded. Its genres reach about half of any map, and lean the same way: the famous corner of a map gets pulled together a little more than the rest. A collection map inherits the lean outright — it is the well-known corner, ranked by how well known. Themes reach about a quarter of the books genres do, and an award only reaches what won it: a prize given to a writer rather than a book, like the Nobel, comes back empty.
- Wikipedia's paragraph is the lead of the article, which for a famous book can run to a screenful; it's clamped to a few lines. It only appears where Wikidata has linked the article, so a book Wikidata doesn't know gets neither.
- The description index covers the well-known corner of the catalogue, about 53,000 works, so niche and new books are often not in it; it only knows a book's description as it stood when the file was built, and some books were read from their subjects alone. A shared description is a different signal from a shared subject, and an embedding model's idea of "alike" is its own: it notices tone and setting and plot shape, and can miss what a reader would call the point.
- Open Library's search can be slow under load. Requests time out after twenty seconds with a message saying so.

## Next steps
- **Bugs:** 
    * 