# Working on this project

## Keep the user guide current

The in-app user guide lives at `web/src/pages/GuidePage.tsx` (Help → User guide).
It is written for whoever runs price monitoring, not for a developer.

**Any change a user can notice must update the guide in the same commit.** That
includes:

- a new or removed page, tab or button
- a change to what a number, badge or status word means
- a change to what a file must contain, or how an import behaves
- a new failure mode worth warning about, or an old one that no longer applies

Also bump the `GUIDE_UPDATED` constant at the top of that file, which is shown at
the foot of the page so staleness is visible rather than assumed.

If a change is purely internal — a refactor, a query rewritten, a test added —
the guide does not need touching. Say so rather than editing it for the sake of
it.

Keep the register plain and factual. Explain what something means to someone
using it, not how it is implemented. The "Things that will bite you" section is
for problems that have actually happened, with the real numbers.

## Verifying work

- Both workspaces must typecheck and build: `npm run build`.
- `npm test` runs the unit suite. Database-backed tests skip unless
  `DATABASE_URL` is set; run them with it set before claiming an import or query
  change works.
- For anything user-visible, drive the real app in a browser rather than
  trusting the build. Full-page screenshots misrepresent sticky elements — check
  the scrolled state instead.
- Clear test fixtures out of the database when finished. Leaving fake products
  or fake logos behind is worse than not testing.
- A claim about speed or memory is measured with `server/bench`, in the
  server's own image held to the plan's limits — not on a development machine,
  which has forty times the processor.

## Facts worth not rediscovering

- **Prices are per fascia**, never per product. Goldsmiths (197), Mappin & Webb
  (439) and Watches of Switzerland (470) each carry their own price for the same
  SKU. Anything showing "our price" must join `fascia_prices` for a chosen site.
- **A Google feed is authoritative for its site.** Importing one delists
  anything absent from it. An *import* marks products delisted and never deletes
  them: `price_observations` cascade from `products`, so deleting destroys the
  price history the app exists to collect. A *person* asking to delete a product
  does delete it — that is how test data gets cleared — but nothing automatic
  may.
- **`products.source` is `feed` or `manual`.** A manual product was looked up on
  Check prices or typed in on Check history. Feed delisting skips it, since the
  feed has never heard of it. The first feed that does mention it takes it over
  (`source` becomes `feed`), or its price would outlive the feed saying it is
  out of stock.
- **Every competitor disallows `/search`** in robots.txt. Discovery reads the
  sitemaps they publish for crawlers instead. Fetches are always checked against
  robots.txt first, and a site that actively blocks us is a source to drop, not
  a block to work around.
- **Excel destroys the feeds.** Long numbers arrive as `7.32E+11`, timestamps as
  `00:00.0`. Refuse damaged identifiers rather than storing them, and report the
  count so the export can be fixed at source.
- **A discovery run item can say "ok" and still have matched nothing.** "OK"
  means nothing went wrong technically, not that a price was recorded — a
  candidate can be found, opened, and rejected (brand not identified, a
  different EAN, too little in common) and that is still "ok". Without a
  reason attached this looked identical to nothing having been found at all,
  which is what `discovery.ts`'s `bestAttempt`/`rejectionReason` and the
  detail text in `runner.ts` exist to fix. Keep populating that detail on any
  future change to the discovery loop — an "ok" with no explanation is the bug
  this fixed.
- **A single-product run reuses cached sitemap URLs; it does not re-harvest.**
  `refreshCompetitorUrls` used to run unconditionally for every enabled
  competitor on every discovery pass. Beaverbrooks alone caches 15,000+ URLs,
  so testing one SKU against "all enabled" meant walking every competitor's
  full sitemap tree first — a run that should answer one question in seconds
  took minutes and read as hung. `runner.ts` now skips the harvest when
  products are named and a list of their pages less than a week old is held
  (`PAGE_LIST_REUSED_DAYS`, `competitors.pages_listed_at`), unless `forceHarvest`
  is passed. Older than that it is read again: pages missing from an old list
  would be reported as "Not sold here". A full run (no product named) always
  harvests fresh — that is what keeps the cache current for everyone else, so
  do not extend the skip to that path.
- **A discovery candidate is opened once, not retried, and the whole
  competitor has a time budget.** This followed a real production incident:
  a single-product run took 8+ minutes and Render restarted the app because
  its health check (`GET /api/health`, `await query('SELECT 1')`) stopped
  getting answered. `fetchPage` takes an optional `maxAttempts` (see
  `FetchPageOptions`); `discovery.ts` passes `{ maxAttempts: 1 }` for every
  candidate it opens, because an unproven URL guess doesn't deserve the same
  retry budget as a confirmed match's price re-check (which still uses the
  competitor's configured retry policy — do not change that call). At most
  `MAX_CANDIDATES` (25) unread pages are opened for a product, and
  `DISCOVERY_BUDGET_MS` (150 s) only stops the *next* candidate from starting,
  so the true worst case is the budget plus one more in-flight request timeout.
  Pages already held (`pagesHeld`) are scored from the store and never opened.
- **A non-JSON API response must never be shown to the user verbatim.**
  `web/src/api.ts`'s `request()` used to fall back to `{ error: text }` when
  a response failed to parse as JSON — which meant a platform's own error
  page (Render's "Bad Gateway" HTML, a Cloudflare block page) was rendered
  whole inside an `<Alert>`, tags and inline CSS included. It now logs the
  real body to the console and shows a short, fixed message naming the HTTP
  status instead. Keep it that way if `ask()`, which now does that for
  `request()`, is touched again.
- **Undercut alerts are per (product, competitor, fascia) and self-resolving.**
  `services/alerts.ts`'s `syncUndercutAlerts` runs after every price
  observation and checks it against *every* fascia that prices the product —
  one observation can open an alert for Goldsmiths and not Mappin & Webb.
  `state` is `open` / `acknowledged` / `resolved`, not just the two the table
  shipped with in 001_init.sql: `resolved` means the system found the
  undercut no longer holds; `acknowledged` means a person dismissed it while
  it may still be true. A partial unique index (`alerts_open_undercut_idx`,
  `WHERE state = 'open'`) is the dedupe — the same still-cheaper price
  observed again is a no-op, not a second alert. Deleting a comparison by
  hand (`comparison.ts`'s three DELETE routes) resolves the matching alerts
  too, via `resolveAlertsForPair` / `resolveAlertsForProduct` /
  `resolveAllOpenAlerts` — an open alert with its underlying price deleted
  out from under it is worse than no alert.
- **The price-history chart shows our price as it is now, not as it was.**
  `PriceHistoryChart` draws competitors as lines from the prices recorded and
  ours as a dashed line at today's figure, and says so in its legend. Our past
  prices are kept from migration 019 on (`fascia_price_history`, below), so a
  real line could be drawn from that date. Do not make one up for before it.
- **Out-of-stock is checked separately from `price_visible`, on the same
  footing.** Reported directly against a real Mappin & Webb export: 93 of 99
  rows were "out of stock" but all had `price_visible=TRUE`, and every one of
  those 93 got priced and compared anyway. `isInStock()` gates price-writing
  alongside `price_visible`: `out of stock`, `preorder` and `backorder` get no
  `fascia_prices` row but a `fascia_out_of_stock` one, holding the price and
  page the feed gave. Such a product is delisted, so checks of everything leave
  it out, yet it **stays on All products** as "Out of stock on our site"; it
  used to vanish. Looking it up or putting it on a list clears `delisted_at`,
  so it is checked like any other until the next feed. An unrecognised `availability` string fails open (still
  priced) rather than breaking the import — see the "fails open" test in
  `feedImportDb.test.ts` before tightening that set.
- **A full run reads each competitor's catalogue; it does not search for our
  products one at a time.** `scraping/catalogue.ts` reads every product page in
  a competitor's sitemap once into `competitor_products`, and
  `matching/catalogueMatch.ts` joins our products to it by barcode, then
  manufacturer reference, then closest title — no requests. A new match is
  priced from the page just read (`priceIfReadSince`), and the price pass skips
  any match already priced in the same run, so a page is never fetched twice in
  one run. The old per-product search (`discoverUnmatchedProducts`) now runs
  **only for runs scoped to named products**, and only for the ones the
  catalogue did not settle: five or more of those are answered by reading every
  page of their brands first (`readBrandsFor`). Do not put the search back on
  the full-run path: it opens guessed pages product by product, every night,
  for products that will never match.
- **Measured on 13 November 2026 against the live sites**, not estimated: five
  retailers read side by side at 30–43 pages a minute each (1,166 pages in six
  minutes, no failures, no refusals), all over plain HTTP. About 34,400 product
  pages between them, so a first complete read is about four and a half hours.
  Matching 269 products against all five stored catalogues took 2.3 seconds.
  Seventy per cent of pages publish a barcode; on branded watches nearly all.
- **Matches are exact or nothing (since 16 November 2026).** The user tested a
  real product and got three wrong Berry's watches in a review queue while the
  right one was missed. Now a competitor page counts only on the same barcode,
  or the same maker's reference with the brand visible; title likeness is never
  stored, there is no review queue (page and route removed, pending rows deleted
  by migration 022). Do not reintroduce name-based suggestions.
- **References compare through `refKey` / `ref_key()`**, which drops a brand's
  one- or two-letter prefix before a long number: Goldsmiths and Fraser Hart
  write `O21030422004001`, Berry's and Beaverbrooks `21030422004001` /
  `210.30.42.20.04.001`. That one letter was the cause of the miss above.
- **Where each site shows the maker's reference** (the user's point: it is on
  every product page): Ernest Jones and H.Samuel under "Model Number" and as
  `watchModelNumber` in page data — their JSON-LD `mpn` is their own stock
  number; Fraser Hart "MPN" and JSON-LD `mpn`; Berry's "Code"/"Product code"
  and JSON-LD `sku`; Beaverbrooks JSON-LD `mpn`. `labelledReference()` in
  extract.ts reads the labels; a label must open the element's text, or
  "Supplier Code M140194" is read as a "Code".
- **Our own sites are read directly** (`ownSite/readOwnProduct.ts`): all three
  serve `/p/<SKU>`, with name/brand/price/stock in a `dataLayerProduct` div and
  the reference in `<script id="ng-state">`. They publish no barcode; one is
  taken from a competitor matched by reference (`adoptBarcode`), and the run
  re-checks barcode-only competitors once with it. `own_site_urls` indexes our
  ~300,000 product addresses so a bare reference finds our SKU.
- **SQL functions used in an index may call built-ins only.** Render's
  Postgres (17) builds indexes with the search path cut to `pg_catalog`, so a
  function calling another of ours by short name (`ref_key` calling
  `ident_key`) fails there — it stopped a deploy on 16 November 2026 — while
  working everywhere else, including local Postgres 16. `sqlFunctions.test.ts`
  reproduces the restriction; add any new index function to it.
- **Check a product runs alongside the nightly job** (`exclusive: false`), so a
  lookup never waits hours. The browser is closed only when no run is in flight.
- **GTIN and MPN are different things and are never compared with each other.**
  `matching/identifiers.ts` is the only place that decides whether two
  identifiers agree; `gtin_key()` / `ident_key()` in migration 021 are its SQL
  mirror and must change with it. Things real pages taught us: Ernest Jones and
  H.Samuel publish **their own stock number** in JSON-LD `mpn` (and their own
  name as `brand`); Berry's puts the maker's reference in `sku`; Beaverbrooks
  and Fraser Hart publish both properly. So a differing *reference* proves
  nothing, and only two differing *barcodes* reject a candidate or flag a
  match. Which of a competitor's fields is a real manufacturer reference is
  learned from the catalogue (`trustedReferenceFields`): a field that has
  matched three of ours is trusted, and only then does a difference in it rule
  a title candidate out.
- **Beaverbrooks' response headers exceed Node's 16 KB limit.** Built-in
  `fetch` rejects the response as a bare "fetch failed" — which reads exactly
  like the site being down. Every request to a competitor therefore goes
  through `scraping/httpClient.ts` (`siteFetch`), an undici Agent with a larger
  `maxHeaderSize`. Do not call global `fetch` for a competitor page, sitemap or
  robots.txt.
- **A robots.txt answered with anything but 200 is not permission.** Watchfinder
  answers 202 with an empty body (an AWS WAF challenge); `response.ok` is true
  for that and an empty file parses as "nothing disallowed". `robots.ts` treats
  every non-200 except 404/410 as unreachable.
- **`productUrlPattern` in a competitor config says which sitemap URLs are
  products.** Without it the harvest tries every URL once (categories and
  articles included) and remembers the non-products for a month. The five
  verified competitors have one; each file's `_notes` records what the live
  site showed and when.
- **Where each site keeps its previous price** (verified on real sale pages):
  Fraser Hart `.price-content .strike-through .value`; Berry's
  `compare-at-price:not([hidden])`; Beaverbrooks only in embedded JSON
  (`"price":{"value":67,"wasPrice":75,…}`), read by `product.patterns.wasPrice`
  with `{price}` standing for the page's own price so a recommended product's
  block further up the page is not read instead. Signet's `priceData.msrp`
  pattern is configured from the field's meaning but has **not** been seen on a
  reduced line — none turned up in thirty pages each. Check it on a real sale
  page before relying on Ernest Jones or H.Samuel promotion flags.
- **The global politeness floor is 1 second, not 3.** It is the pause after one
  request to a site ends before the next begins, one request at a time — about
  a page every two seconds in practice. Tests that go through the runner are
  correspondingly quicker than the comments in `runner.test.ts` suggest;
  `catalogue.test.ts` sets `SCRAPER_MIN_DELAY_MS=0` before importing anything.
- **A competitor scan runs up to six competitors concurrently, not one at a
  time.** `runner.ts`'s `executeRun` used to loop over enabled competitors
  sequentially; with every competitor config on `rendering: "browser"` and a
  5-8s per-request rate limit, a run against several competitors took the
  *sum* of all of them. `mapWithConcurrency` now runs `runCompetitor` for up
  to `COMPETITOR_CONCURRENCY` (6 — raised from 3 once pages were read over plain HTTP; the browser has its own limit of two pages in `fetcher.ts`) competitors at once — each competitor's own
  requests are still fully sequential and rate-limited exactly as before,
  this only overlaps *different* competitors' waits. Bounded rather than
  unbounded deliberately: this is the same Chromium-contention failure mode
  already documented above (the 8-minute run that got the app restarted
  mid-scrape) — running every enabled competitor's browser at once on a
  small deployment would risk repeating it. Verified against three stand-in
  competitors each with an artificial 2s-per-request delay: a run against all
  three completed in ~6s (≈ one competitor's own sequential total), not the
  ~18s three of them would take one after another.
- **Competitor coverage for one product is computed fresh, not stored.**
  `getProductCoverage` (comparison.ts) drives the panel that opens beside All
  products. For every enabled competitor it says one of `priced`, `listed`,
  `not_sold`, `could_not_check` or `not_checked`, in that order of precedence,
  by the same rules as the table itself (`looked_for`, `FAILED_CHECK`), and why.
  Keep it that way: the panel and the row it opened from must not disagree.
- **Scanning by our product URL matches `our_product_url` verbatim, modulo a
  trailing slash.** `POST /api/runs`'s `productUrl` field (used when the SKU
  field is empty) does `rtrim(our_product_url, '/') = rtrim($1, '/')` — no
  other normalisation. This is deliberate: the value comes straight from the
  feed's `link` column and the box asks for a URL copied from our own site,
  so anything more forgiving (case-folding, query-string stripping) would
  risk matching the wrong product rather than being a convenience. A URL not
  in the last imported feed returns 404 with a message saying so, the same
  pattern as an unknown SKU.
- **Price age is coloured at 3 and 14 days, client-side only.**
  `components/ui.tsx`'s `PriceAge` (backed by `priceAgeTone`) turns a
  competitor's "Seen" figure amber from 3 days old and bold red from 14 —
  a price is only as fresh as the last check, and the nightly job may be off
  or asleep, so staleness has to be visible wherever a price is shown. It is
  purely a display computation against `observedAt`/`Date.now()` — nothing
  is stored or computed server-side, so there is no cache to invalidate and
  no migration needed if the thresholds change. Only applied where a price
  actually exists: when a competitor was last *looked at* is shown plain,
  since an old attempt is not the same claim as an old price.
- **A run's product scope is one list internally, `productIds: number[] | null`
  — `productId` only exists at the API boundary for backward compatibility.**
  `runner.ts`'s `startRun` normalises `options.productId` and the newer
  `options.productIds` into a single list before anything else touches it;
  every SQL query downstream (`discoverUnmatchedProducts`,
  `scrapeConfirmedMatches`) filters with `p.id = ANY($n::bigint[])`, not a
  scalar `=`. `scrape_runs.product_id` (a single FK) is only set when that
  list has exactly one entry, so the existing single-product test UI keeps
  working unchanged; a longer list sets `product_count` instead (added in
  012_bulk_product_scope.sql) purely for the Recent runs list to say "47
  products" rather than looking like an untargeted full run. Nothing stores
  the actual list beyond the run — it doesn't need to: `scrape_run_items`
  already records which products a run touched, same as every other run.
  A bulk list is resolved from uploaded SKUs the same way a single SKU is
  (case-insensitive, against currently-listed products) but partially: an
  unmatched SKU is reported back in the response rather than failing the
  whole request, since the rest of the list is still worth scanning — unlike
  a single unknown SKU, which still 404s outright.
- **A page of results is only a page: counts are made in SQL over everything
  the filters select.** `getComparison` once counted the 200 rows it had been
  asked for, so "they are cheaper" was short on any bigger range and a filter
  could hide a genuine undercut; fetching the whole range to count it in
  JavaScript was the next answer, and too much for 512 MB. `selectProducts`
  settles where every product stands in the database, the tiles count that, and
  only the page's own rows are loaded in full. The Excel download walks the
  same selection page by page.
- **Undercut alerts and the Comparison page used to compute `deltaPct`
  against different reference prices for the identical £ gap.**
  `alerts.ts`'s `raiseAlert` divided by our own price; `comparison.ts`
  divided by the competitor's price — same £100-vs-£80 gap read as 20% on
  the Alerts page and 25% on Comparison. `comparison.ts` now exports
  `priceDelta(ourPrice, competitorPrice)` as the one place this is computed,
  always relative to our price ("they are 20% cheaper than us" means 20% of
  what we charge), and both call sites use it — a future third consumer
  should too, rather than reimplementing the formula again.
- **The same `internal_sku` sold at more than one fascia only had one shared
  `products.our_product_url`.** Every feed import overwrote it
  unconditionally (`ON CONFLICT ... SET our_product_url = EXCLUDED...`), so
  whichever fascia's feed was imported last silently won — pasting an
  earlier-imported site's own product URL into "Scan by URL" 404'd even
  though it came straight from that site's feed, because the column no
  longer held it. `fascia_prices.product_url` (013_fascia_product_url.sql)
  is now the correct, per-fascia value, written alongside price on every
  import; `products.our_product_url` stays as a fallback for a product with
  no `fascia_prices` row at all (out of stock, or added by hand) rather than
  being removed outright. `routes/runs.ts`'s URL lookup and the `comparison`/
  `matches` SELECTs all check the per-fascia column first now. See the
  "keeps a separate product URL per fascia for the same SKU" test in
  `feedImportDb.test.ts` before changing this again.
- **`textSupports` in `matching/score.ts` built a `RegExp` straight from a
  normalised attribute value without escaping it.** `normaliseCaseSize`
  returns a literal decimal point for a size like "40.5", and an unescaped
  `.` in a regex matches *any* character — a title containing "40X5mm" would
  have wrongly counted as agreeing with a case size of "40.5mm". Fixed with
  a small `escapeRegExp` used only for that interpolation; the deliberate,
  intentional pattern-building elsewhere (`normaliseColour`'s
  `word.replace(/_/g, '\\s*')`, matching whitespace-flexibly against a fixed
  set of known synonym words, not attacker- or catalogue-controlled data) is
  a different case and was left alone.
- **Rendering is HTTP-first: `auto` fetches over plain HTTP and escalates to
  Chromium only on two specific extraction failures.** Every competitor config
  used to say `rendering: "browser"`, so every page fetch launched a browser
  context — the dominant compute cost, and what took the Render deploy over its
  compute-time quota. Spec §5.4 always asked for the opposite. `auto` (now the
  schema default) lives in `scraping/fetchAndExtract.ts`, which is a separate
  module *because* `extract.ts` imports `FetchedPage` from `fetcher.ts` —
  pairing them anywhere else is an import cycle. Three rules it must keep:
  (1) escalate **only** on `layout_changed` and `no_price_found`. A `blocked`
  403 escalated is working around a refusal (Spec §9); a `not_found` escalated
  doubles the cost of the commonest failure; a timeout escalated pays twice to
  fail. (2) Never mutate `competitor.config.rendering` — the same object is
  shared across every product for that competitor and three competitors run
  concurrently, so it is copied per attempt instead. (3) A bare `fetchPage`
  call resolves `auto` to the browser, because only a caller that also extracts
  can judge whether cheap HTML was usable; `discovery.ts`'s search path relies
  on that. `price_observations.rendered_with` records what actually produced
  each price, so "does this competitor really need a browser" is a query rather
  than a guess.
- **`scrape_run_items.status` has three values and only two of them are an
  attempt.** Anything computing a rate from that table must know:
  `ok` = we asked and it worked; `error` = we asked and it failed;
  `skipped` = **we never asked** (the competitor does not stock the brand, or
  nothing in their sitemap resembled the product). Most of our range is not
  carried by most competitors, so `skipped` is the normal majority outcome by a
  wide margin — including it in a denominator makes a healthy competitor read
  as single-digit percent and produces a dashboard nobody believes.
  `services/scrapeHealth.ts` is the reference implementation: attempts are
  `ok + error`, `robots_disallowed` is counted separately because honouring a
  site's rules is policy rather than breakage, and a competitor with zero
  attempts returns `successPct: null` (shown as "not checked") because never
  tried and tried-and-always-failed are opposite states. Two more traps in that
  query: the window filter belongs in the `LEFT JOIN ... ON` clause, since in a
  `WHERE` clause it silently becomes an inner join and drops exactly the quiet
  competitors you most need to see; and an `ok` discovery item is not proof a
  price was recorded (a candidate can be found, opened and rejected), so the
  column is labelled "worked", not "priced".
- **`ERROR_KIND_COPY` lives in `web/src/errorKinds.ts` and nowhere else.** It is
  shared by the run-detail table and the scrape-health card. A second copy
  drifts, and then one failure reads as two different things depending which
  page you are on.
- **Postgres treats NULLs as DISTINCT in a unique index, which silently broke
  dedupe for the two non-fascia alert types.** `alerts_open_undercut_idx`
  covers `(type, product_id, competitor_id, fascia_id) WHERE state = 'open'`.
  `price_drop` and `listing_gone` are facts about a competitor's own listing
  rather than about one of our sites, so they carry `fascia_id NULL` — and a
  NULL never equals a NULL, so that index (and any `ON CONFLICT` targeting it)
  provides them **no dedupe at all**: every run would insert another copy of
  the same still-true open alert, forever. `alerts_open_no_fascia_idx`
  (015_alert_settings_and_types.sql) is the partial unique index that actually
  covers them, and `insertAlert` in `services/alerts.ts` targets *that* index's
  column list. There is a test for exactly this ("raises exactly one
  listing_gone however many runs report it") — dropping the index makes four
  tests fail, which is how it should be.
- **The two undercut thresholds are ANDed, and both default to 0.** Spec §5.5
  words it as "by more than X% (or £Y)", which reads like OR, but AND with
  zero defaults is the reading that is safe either way: both at zero preserves
  the old alert-on-anything behaviour exactly, and setting one applies only
  that one. The Admin form and the guide both say so explicitly, because two
  fields side by side otherwise read as OR. Raising a threshold **resolves**
  open alerts that no longer qualify rather than stranding them.
- **`inStock === null` means the page did not say, and must not raise
  `listing_gone`.** Plenty of sites never publish availability; alerting on
  unknown would fire constantly. Only an explicit `false` counts. Every alert
  call in `runner.ts` is also `.catch()`-wrapped and logged: a failed alert
  write must never lose a price that was scraped successfully.
- **`syncPriceDropAlert` compares against `OFFSET 1`, not the latest
  observation.** By the time alerts run, the new observation has already been
  inserted — comparing to "the most recent" compares the price to itself and
  never fires. It also returns early when there is no previous price, since a
  first sighting is not a drop from zero.
- **Runner tests talk to a real local site, because `runner.ts` has no
  injection seam.** Competitors come from the database and are reached over
  HTTP, so `server/test/helpers/standInCompetitor.ts` starts a stand-in
  retailer (robots.txt, sitemap, product pages) on port 0 and the test inserts
  a competitor row pointing at it. Four things about that helper are load-
  bearing. Its JSON-LD offer needs its own `"@type": "Offer"`, because
  `extract.ts` finds the offer node by type and an unlabelled object reads as a
  page with no price — a fixture bug that has twice looked like an app bug.
  Its product URLs are realistic slugs (`/p/testbrand-runner-watch-a`, built by
  `slugFor`), never the short handle, because sitemap discovery ranks cached
  URLs by full-text search over the slug words and `/p/a` carries no searchable
  word at all. It records every request, which is the only way to assert that a
  non-retryable failure was not retried and that the brand gate skipped a
  product *before* any network call. And every run must be scoped by
  `competitorId`, or a real competitor left enabled in a dev database sends the
  suite out to the internet.
- **`startRun` is fire-and-forget, so a test must poll the run row.** It
  returns as soon as the row exists and the scrape continues in the background.
  Poll `scrape_runs.status` rather than `getActiveRunId()`: the in-memory flag
  is cleared in a `finally` that can win the race against the final UPDATE, so
  a test waiting on it can read counters that are not written yet. Related: all
  runner tests live in **one file**, since `activeRunId` is module-level and two
  test files would fight over it.
- **The no-concurrent-runs guard needs a synchronous reservation.**
  `activeRunId` alone cannot enforce it: the id only exists after the INSERT
  that creates the run row, and awaiting that INSERT yields the event loop, so
  two callers arriving together (a double-clicked "Run now", two tabs, a
  retried request) both saw `null` and both started a run — double-scraping
  every competitor and racing the counters. `runStarting` is set in the same
  tick as the check, which is what actually closes the window.
- **"Blocked" is four different problems and only one of them is a wall.**
  `blockDiagnosis.ts` tells them apart: a 429 is ours to fix by slowing down, a
  bare 403 is usually just our user agent, a Cloudflare/DataDome/Akamai
  interstitial is a gate on what we are that politeness cannot clear, and a 451
  or login wall is final. The cause is stored on `scrape_run_items.block_cause`
  and shown per competitor in scrape health, because the remedies are unrelated
  and the expensive one (paying an unblocking vendor) is only right for one of
  them. Diagnosis is deliberately conservative — an unrecognised refusal comes
  back `unclassified` rather than guessed at, since a wrong guess sends someone
  off to buy a subscription for a config problem.
- **A soft block is a 200 that hides an interstitial, and it is the one that
  wastes days.** The status is healthy, the HTML is valid, and every layer above
  reads it as a layout change — so someone rewrites selectors that were never
  wrong. `fetchAndExtract` re-checks after the browser attempt also fails to
  find a price, and only re-labels when the page actually carries challenge
  markers. A genuine redesign must stay `layout_changed`; there is a test for
  exactly that, because the tempting shortcut (any 200 that fails extraction is
  a soft block) would report every redesign as a block.
- **robots.txt is always evaluated against our own identity, never a browser
  string.** `competitor.config.identity` may be set to `'browser'` so the
  browser transport sends a normal Chrome user agent — some edge rules reject
  any non-browser agent outright, and on that path the fetch really is Chromium.
  But `checkRobots` is called with `env.scraperUserAgent` regardless. Picking
  the identity that gets past a Disallow would be circumvention, which this app
  does not do, and a rule written for us still applies when we happen to be
  driving a browser.
- **`SCRAPER_USER_AGENT` ships with a placeholder contact address.** The default
  is `...contact: trading@example.com`, which is both useless to a retailer
  wanting to reach us and a plausible reason to be refused outright. Setting a
  real address on the deployment costs nothing and is the first thing to try
  against a bare 403 — before any conversation about proxies or vendors.
- **The runner tests poll for up to 60s, not 10s.** `env.minRequestDelayMs`
  puts a 3s floor under every request whatever the competitor config says, so a
  run touching a handful of pages legitimately takes tens of seconds. Timing out
  early does not just fail one test: the next `beforeEach` deletes the run row
  out from under the still-running scrape, and the foreign-key violation that
  follows looks like a runner bug rather than an impatient test.
- **The server suite runs `--test-concurrency=1`, and must keep doing so.** Every
  database-backed test file shares one Postgres database, and two of them share
  a single *row*: `alert_settings` is a singleton, so `alertThresholds.test.ts`
  raising a threshold while `alerts.test.ts` runs concurrently makes the latter
  see no alerts and fail with "expected 1, actual 0" — a failure that points at
  the alerts code, where nothing is wrong. It passed for a while purely on
  scheduling luck and surfaced only when new test files shifted the timing.
  Fixture prefixes keep the *rows* apart; they cannot keep shared singletons or
  a shared schema apart.
- **The paid unblocking backend is opt-in, and every guard against spending
  lives in `unblockOrThrow`.** Unset `UNBLOCKER_PROVIDER` and the app is exactly
  what it was: nothing costs money. Configured, it becomes a third rung after
  HTTP and browser, reached only from a `blocked` error whose diagnosis says a
  vendor could plausibly help. That last condition is the point — retrying a
  429 through a paid backend is paying not to slow down, and retrying a 451 or
  a login wall is paying for a request that cannot succeed. The decision reads
  `vendorWouldHelp` off the diagnosis rather than restating the rule per call
  site.
- **Only confirmed matches may spend; discovery never does.** A confirmed match
  is a page already known to be the right product, so unblocking it buys a
  price we want. Discovery opens several still-unproven candidates per product
  and rejects most of them, so unblocking one buys a maybe. It is simply passed
  no `UnblockerBudget`, and `options.unblockerBudget?.take()` being undefined
  is what stops it — there is no second code path to keep in step.
- **`UnblockerBudget` is per run, not global or per competitor.** A run is the
  unit a person starts and watches, so it is the unit whose cost they can
  reason about. Per competitor it would silently multiply by however many are
  enabled. Hitting the ceiling does not fail the run: it carries on unblocked,
  because a partial scan beats a stopped one and beats a surprise invoice.
- **A failure of the paid fetch is thrown as its own error, never folded back
  into the original block.** A subscription that has expired or run out of
  credit otherwise looks exactly like the retailer blocking us, and nobody ever
  goes and looks at the billing page.
- **The verification check runs one competitor per request, from the browser.**
  Eleven competitors each fetching robots, a sitemap and three product pages is
  minutes of work; as a single server call it sits behind whatever proxy the
  host puts in front of it and a timeout loses every result, including the ones
  already gathered. `POST /api/admin/verify-competitor/:slug` does one, and the
  Admin panel loops so rows fill in as they finish.
- **"Needs config" and "refused us" must never be confused, in either
  direction.** A site that serves us happily but publishes no readable price is
  a selector problem worth ten minutes; calling it blocked starts a conversation
  about paying for proxies to solve a config bug. And a site that refuses us is
  not fixed by editing selectors. `verifyCompetitor` distinguishes them by
  whether the failure was a `blocked` ScrapeError, and there is a test for each
  direction.
- **Two priced samples out of three is the bar for "working", not one.** A
  single simple product with clean JSON-LD passes by luck on sites where
  everything else fails. The check also returns the prices it read and the URLs
  it read them from, because a verdict nobody can check against the live page is
  a verdict nobody should act on.
- **A verification sample stops at the first refusal.** Three pages are lined up
  but a `blocked` on the first ends it: the rest would be refused identically,
  and making a site that just said no say it twice more is both pointless and
  rude. There is a test asserting exactly one request reaches a walled site.
- **Collecting the feed off FTP is a matching-quality fix, not a convenience.**
  Feeds that arrive via a person have usually been opened in Excel on the way,
  which turns a 13-digit GTIN into `7.32E+11` — 263 of 266 in the first
  Goldsmiths feed. `importFeed` refuses a damaged identifier rather than storing
  a mangled barcode, so those products lose the strongest matching key there is
  and fall back to fuzzy name matching. Taking the file off the server untouched
  keeps it. `FeedImportResult.withUsableIdentifier` is the number that says
  whether a feed arrived intact, and it is what the Admin panel reports.
- **A feed import is deduplicated on `(fascia, source_signature)`, not on
  filename.** These feeds are republished under the same name every day, so the
  signature carries size and modified time too. Re-importing an identical feed
  is not harmless: a feed is authoritative for its fascia, so it rewrites that
  site's prices and churns the delist/relist counters for no new information.
- **`recordSignature` releases the signature from the previous holder before
  claiming it.** Without that release a forced re-import is impossible — the
  unique index rejects the second claim, and the import fails *after* the data
  has already been written, so the run reports a failure for work that
  succeeded. A test covers exactly this. The old `feed_imports` row is kept as
  the audit trail; it just stops holding the signature.
- **Feed filename patterns use `*` only, and may not contain a path.** A naive
  glob-to-regex leaves `.` meaning "any character", so `feed.csv` would also
  match `feedxcsv`; and a pattern containing `/` would walk out of the
  configured directory. `patternToRegExp` refuses both.
- **A pattern with no match, or one fascia's feed failing, must not cost the
  others their refresh.** One site's feed being late or half-written is a normal
  morning. Each fascia is caught separately.
- **The runner test helper's FTP equivalent is `ftp-srv`.** `feedIngest.test.ts`
  runs a real FTP server over a temp directory, because the connect/list/download
  path cannot be reasoned about — a wrong path join or an unflushed stream gives
  an empty buffer that looks exactly like an empty feed. Env must be set *before*
  importing anything that reads it: `config/env.ts` snapshots `process.env` at
  import time.
- **The scheduler works in local wall-clock time, not UTC.** "Run at 03:00"
  means 03:00 as the business reads it, in summer and winter alike. A scheduler
  reasoning in UTC drifts an hour twice a year, so half the year the nightly
  job runs at a different time than anyone configured. `localStamp` renders a
  sortable local stamp and `isDue` compares those; there are tests for both
  clock changes. Note `hourCycle: 'h23'` rather than `hour12: false` — the
  latter renders midnight as "24" in some runtimes, which sorts after
  everything and would make a job near midnight never look due.
- **The schedule is claimed before the work, not recorded after it.** A scan
  takes hours; writing the timestamp on completion would leave every tick in
  between seeing a job that had not run and starting another one. The claim is
  a conditional UPDATE, so two ticks cannot both win.
- **A night that was cut off is taken over after five minutes, up to three
  times.** While the job is being worked on, `tick` writes that down every
  minute (`scheduled_jobs.updated_at`). A claim nobody has signed for in five
  minutes belongs to an app that was restarted, and the next tick begins the
  night again; after three goes (`goes`) it is given up until tomorrow, so that
  a job which brings the app down cannot do so till morning. It used to wait
  twelve hours, which was longer than the catch-up window: a restart at five
  past three lost the night, and Admin said "running" until the afternoon.
- **The nightly job scans even if the feed import failed.** A stale catalogue is
  a much smaller problem than a night with no competitor prices at all, and
  yesterday's products are still broadly the right ones.
- **`startScheduler()` is called after the port is bound**, not before. A scan
  beginning before the health check can answer makes the platform conclude the
  deploy failed. The interval is `unref`'d so it never holds the process open
  on shutdown.
- **Our own prices have a history now, written by a trigger rather than by the
  importer.** `fascia_prices` is overwritten on every feed import, so "did they
  drop their price or did we raise ours?" used to be unanswerable — and a report
  that can only describe one side of a comparison is half a report.
  `fascia_price_history` is filled by a trigger on `fascia_prices` so a price
  changed by *any* route is recorded; the importer is the only writer today, but
  "remember to also write history" is exactly the instruction that gets missed
  when a second one appears. The trigger compares with `IS DISTINCT FROM`, not
  `<>`, because price is nullable (`price_visible=FALSE`) and `<>` would
  silently miss both a price disappearing and one appearing.
- **An INSERT writes a baseline history row with `previous_price` NULL, and
  that is not a change.** What changed leaves it out. Without the baseline, the
  first price we ever held would appear from nowhere at its first change.
- **What changed sets now beside then; it does not list every change on the
  way.** `priceChanges.ts` compares today's price, stock and position with the
  last reading before the period (or the first one in it), a line per product
  and competitor and one per product for our own price. The page it replaced
  listed movements, so over a month a price cut and since put back still counted
  as "Now cheaper than us". Its test compares the SQL with an independent
  calculation over 1,000 made-up histories. The tiles count everything the other
  filters select, whichever tile is pressed.
- **"Nothing has changed" may only be said of what was read.** `read` on the
  answer counts, per competitor, the prices read in the period, how many of them
  for the first time, and how many were not. `aboutTheReading` (web/src/changes.ts)
  puts that in words above the table and in its empty states. The old page said
  "Nothing moved" after a night on which nothing had been checked at all.
- **A competitor cutting their price is red, not green.** Everywhere in this app
  green means we are in the better position, so colouring by direction instead
  of by impact would put the alarming change in the reassuring colour — and
  contradict the summary tiles sitting directly above the same table. One of our
  own changes is neutral: moving our price is a margin decision, not a win or a
  loss.
- **`.btn--primary:hover`, `.btn--accent:hover` and `.btn--ok:hover` must each
  restate their own `background`.** `.btn:hover:not(:disabled)` is more specific
  than `.btn--primary`, so without it the button repaints near-white on hover
  while its white label stays — and the text disappears under the cursor. It
  hid for a long time because it only happens while hovering; it became obvious
  in a segmented control, where the selected button sits under the pointer right
  after you click it. Any new solid button variant needs the same treatment.
- **The comparison row carries every competitor's answer, not just the
  cheapest.** The headline fields say whether we are being beaten;
  `ComparisonRow.competitors` says by whom and where everyone else sits, and the
  row also names the competitors that list it without a price and those that
  could not be checked. The table and the Excel download both need all of it.
- **A competitor with no price for a product says why, and never shows a zero.**
  "They do not list this", "we could not look" and "they sell it for nothing"
  are different facts, and a zero would sort and average as though it were real.
  The table and the download use the same words.
- **Every competitor that is switched on has a column, and nobody else does**,
  whether or not they priced anything (`watchedCompetitors`). A retailer that
  sells none of a range is an answer, and a column that comes and goes with the
  filter reads as a fault.
- **Market position measures against the cheapest *in-stock* competitor, per
  product.** Cheapest rather than average, because that is the price a customer
  compares us to — averaging two rivals at 120 and 80 against our 100 reports
  "level" and hides the undercut outright. Out of stock is excluded for the same
  reason: an unbuyable price is a listing, not a competitive position. Both have
  tests.
- **The per-competitor breakdown uses every pair, not the cheapest-wins set.**
  The question there is "how does this retailer price against us across
  everything we both sell", which a cheapest-only filter would answer solely for
  the products they happen to win.
- **Products nobody has priced are reported as `uncovered`, never folded into
  the percentages.** A product with no competitor price is not a tie, and
  counting it as one flatters every figure on the page. The UI warns when the
  uncovered count exceeds the compared count, because the shape is then barely
  indicative.
- **The position trend uses a fixed 0–100 axis.** Scaling a percentage chart to
  its own maximum makes a series sitting between 63% and 69% fill the frame and
  look dramatic; the honest picture is a high, fairly steady figure. On a
  percentage chart the bar height should mean the percentage.
- **Aggregate SQL shares one `AGGREGATES` constant across every breakdown.**
  Brand, category, competitor and overall all select the identical expressions,
  so the counts and medians cannot drift apart between tabs of the same page —
  which is exactly the kind of inconsistency nobody notices until someone
  reconciles two figures by hand.
- **A price comparison is qualified by who was on promotion.** "We are cheaper"
  means something entirely different depending on which side is discounting:
  cheaper at full price against their full price is a position we hold, while
  cheaper only because we are mid-sale reverses the week it ends. `on_sale` and
  `regular_price` (ours, from the feed) and `promo` and `was_price` (theirs, per
  observation) were all captured from the start and never used — `comparisonBasis`
  turns them into four states, and Market position splits the headline by them.
  The four always sum to the overall figure, so the split describes the same
  population rather than a different question; there is a test asserting exactly
  that.
- **The product-by-product search takes products nobody has priced first**,
  then in the order they arrived. It only runs for named products now; the order
  matters when a limit or a refusal cuts it short.
- **A product with no competitor price is one of three things**: listed without
  a price, looked for everywhere and not sold, or not looked for everywhere yet.
  `coverageGaps.ts` says which, in the same words as every other page. They mean
  different things, and only the last is put right by another check.
- **A product we hold no price for is not a coverage gap.** It is a pricing gap,
  which is a different problem on a different page. The query requires a
  fascia price before a missing competitor price counts as uncovered.
- **A confirmed match is re-checked against the EAN on every scrape, not just at
  discovery.** A stored URL outlives the page it pointed at: a redirect to a
  replacement model, a slug reused next season, or a category page served after
  a discontinuation would otherwise have us recording a plausible price for the
  wrong product indefinitely — and invisibly, because a plausible price looks
  exactly like a correct one. `identityMismatch` compares normalised
  identifiers; on disagreement no price is stored, the match is flagged, and the
  run item reads `identity_mismatch`.
- **Only an explicit disagreement flags a match.** A page publishing no
  identifier tells us nothing, and a product of ours without an EAN cannot be
  checked either way — treating either as a mismatch would flag most of the web.
  Both return "not mismatched" deliberately, and there is a test for the silent
  case as well as the disagreeing one.
- **A page found to be a different product is dropped, and looked for again.**
  The match becomes `rejected` with its reason in `flag_reason`, its prices stop
  counting everywhere (the views leave them out), and `forgetLookedFor` reopens
  whether that competitor sells it, so the product says "Not checked yet" there
  until the next check finds the right page or finds none. Nobody has to resolve
  anything: there is no review page.
- **The evidence strip ages the latest price per pair, not the whole table.**
  Averaging every observation ever recorded drags the figure back through every
  superseded price and makes the data look far staler than the numbers people
  are actually reading. Age `current_competitor_prices`. There is a test with a month-old price
  superseded by a day-old one asserting the answer is a day.
- **Coverage is of what we price, not of everything in the catalogue.** A
  product we hold no price for cannot be compared and is not part of the
  denominator — including it would understate coverage for a reason that has
  nothing to do with the scraper.
- **The stock-opportunity query requires that no *in-stock* competitor beats
  us.** Otherwise the "window" is imaginary: a customer can still buy it cheaper
  from someone who has stock, so nothing has moved in our favour. It reports one
  row per product at the cheapest unavailable price, not one row per rival.
- **Any new analytical page gets the `EvidenceStrip`.** The same figures
  described differently in two places is how a meeting stops trusting all of
  them, so the answer to "how much is this based on" has to be identical
  wherever it is read.
- **On the free plan the app's own work, not the pause between requests, used to
  set the pace of a full check.** Render's free instance has 512 MB and a tenth
  of a processor (Render's own figures). Reading one competitor page cost about
  0.2 seconds of processor time at full speed — two seconds on a tenth of one,
  with the whole app unable to answer anything meanwhile — so three competitors
  together managed under 7 pages a minute, where the polite pacing (one page at
  a time per site, a second's pause after each) allows about 105. Measured with
  `server/bench`, in the server's own image held to those limits, replaying
  thirty saved real pages for three minutes: **6.9 pages a minute before, 91
  after — a steady 100 once warmed up** (25 December 2026). Each stand-in site
  saw the same thing both times: one request at a time, never under 1.7 seconds
  apart. The pause is now what sets the pace, so the only way left to go faster
  is to ask competitors for pages faster, which is the owner's decision and not
  a tuning knob. `pagesPerSite` on a small server is not a free win either:
  0.08 of the 0.1 of a processor is already in use. The live app has **not**
  yet done a full read; the first should take four to five hours for the three
  competitors' ~19,100 pages.
- **Pages are parsed the quick way first, and the careful way for a second
  opinion.** `cheerio.load(html)` uses parse5, which repairs HTML as a browser
  does and took 60–180 ms on these pages (0.6–1.6 MB, mostly script). With
  `{ xml: { xmlMode: false } }` cheerio uses htmlparser2: 3–15 ms. The two
  build the same tree for well-formed HTML. `extractListing` reads the quick
  tree, and reads again with parse5 whenever the quick read fails, so "there is
  no price here" is always parse5's verdict. A quick read that *succeeds* can
  still be wrong where a browser would have repaired the HTML (a stock message
  only a `table > tbody > tr` selector finds), and that looks fine — so the
  first page of every competitor after a start, and one in a hundred after
  that, is read both ways. A disagreement uses the careful reading, logs what
  differed ("the quick page reader disagreed"), and reads that competitor the
  careful way until the app restarts. Do not remove either safety net, and use
  `readListingWith('quick' | 'careful', …)` when comparing the two: through
  `extractListing` the check hides the difference you are looking for.
  Compared with the original code before this shipped: 330 readings of 30 real
  pages, 840 of real pages with their structured data removed or broken, and
  89,000 of generated pages. The only difference on well-formed HTML is a title
  broken across two lines, which now reads as one.
- **What is inside a `<noscript>` or `<iframe>` is not on the page.** parse5
  treats it as text, as a browser running scripts does; htmlparser2 parses it
  as markup, so a "Sale" badge or an "Out of stock" line put there for browsers
  without JavaScript would have been read as real. `indexPage` empties those
  elements before anything is read. All three competitors have none that
  matters today (Fraser Hart's hold stylesheets and a tracking frame).
- **Never measure an element by writing it out.** `labelledReference` used
  `$.html(element)` on every li/dd/dt/p/span/div/td/tr to see whether its text
  was a short labelled line. Nearly every element is a container, so the page
  was written out once per level of nesting: 230 ms a page on Fraser Hart, two
  thirds of the time spent reading it. It is now one pass that adds up each
  element's text (`shortElements`), and only elements holding 7–80 characters
  that open with M, R, P or C are read as a line. `identifiers.test.ts` keeps
  the first version as a yardstick and compares the two on 4,000 generated
  pages. Add a label to `REFERENCE_LABELS` and its first letter must go in
  `LABEL_FIRST_LETTERS` and in the yardstick's copy of the pattern.
- **A selector is only put to the selector engine if the page could match it.**
  `pageIndex.ts` walks the page once, noting every tag, class, id and attribute
  name, and collecting the `h1`s, the JSON-LD scripts, `dl dt` and `table tr`.
  `couldMatch` then rules out a fallback selector that names something the page
  does not contain — which is nearly all of them on a site whose JSON-LD reads
  fine — instead of walking five thousand elements two dozen times to learn
  that. The one thing it must never do is say no to a selector that matches;
  `pageIndex.test.ts` holds it to the real engine for every selector in every
  competitor config, on both parsers. When it cannot tell — a negation, an
  attribute that may be absent, an invalid selector — it must answer yes.
  Price and barcode selectors are also only consulted when JSON-LD did not
  supply the value they are the fallback for.
- **`visibleText` in leadTime.ts is one walk and must equal the four regex
  passes it replaced.** Each pass copied a page of up to 1.5 MB. The test
  compares the two on 40,000 awkward inputs (unclosed tags, comments inside
  tags, `</SCRIPT >`); keep that test if the function is touched.
- **Every full scan of the page text costs about half a millisecond per
  megabyte, and there are a dozen of them** (one per regular expression over
  `page.html`). A plain-text pre-check before an expression is not free: four
  `includes()` calls measured slower than the expression they guarded. Measure
  before adding one.
- **The app is started by `server/start.sh`, not `npm start`, and the script
  sets Node's memory.** Two measured reasons. `npm start` (which runs a second
  `npm`) leaves two idle npm processes in memory, about 110 MB of the 512. And
  on a fraction of a processor Node's defaults are slow: its helper threads for
  tidying memory took 40% of the processor time, and its small default
  short-lived space meant constant sorting. `--max-semi-space-size=32
  --single-threaded-gc` took the new code from 54 to 83 pages a minute in the
  server image, at the cost of memory (117 MB in use → 265 MB), which is why
  the heap limit is set lower than Node would pick (35% of the server; 128 MB
  was tried and was slower, 230 MB no faster). The two tuning flags are V8's
  and an unknown flag stops Node starting, so the script tries them first and
  leaves them off if refused. The boot log and Admin → System status show the
  resulting limit ("512 MB — the app's working memory is capped at 275 MB":
  179 MB of long-lived heap plus 96 MB of short-lived).
- **Node 24 notices a container's memory limit; Node 22 under a bare cgroup did
  not.** In the server image (Node 24) `heap_size_limit` in a 512 MB container
  is 259 MB without any flag. On the development sandbox (Node 22, a cgroup
  made by hand) it was 8 GB, and the original code was killed for running out
  of memory within a minute. A benchmark run outside the server image can
  therefore mislead about memory in either direction: run it in the image.
- **Render's free plan puts the app to sleep after 15 minutes with no incoming
  request, and takes about a minute to wake** (Render's FAQ; 750 free hours a
  month across the workspace). A sleeping app runs nothing: the nightly timer in
  `scheduler.ts` cannot fire, and a check in progress is cut off. An open Check
  prices or All products page asks for progress every three seconds, which is
  what keeps a long check alive. Whether to keep the app awake some other way,
  or pay for a plan that does not sleep, is the owner's decision and was put to
  them on 25 December 2026.
- **Render can suspend a free app itself.** From its page on free apps
  (render.com/docs/free, read 25 December 2026): once a workspace's 750 free
  hours for the month are used up, every free app in it is suspended until the
  1st; and it "may suspend a Free web service that initiates an uncommonly high
  volume of traffic over the public internet", which is put right by moving to a
  paid plan. A full check asks for about 19,100 pages. The live app was found
  suspended on 25 December 2026, and why is not known. The same page says a free
  Render database closes 30 days after it is made and is deleted 14 days later.
  Which provider holds the live database is not recorded in this repository.
- **A check of every product carries on by itself after a restart.** Lists always
  did (`resumeBatches`); a full check used to be marked "Stopped when the app
  restarted" and simply stop, although the owner had been told it resumed.
  `resumeInterruptedCheck` (runner.ts) runs 45 seconds after the port is bound:
  if the newest full check was cut off by a restart within the last day, it
  starts another with `trigger = 'resumed'`. What makes it cheap is
  `freshSince`: pages and prices read in the last 12 hours are used as they
  stand. A full check is recognised by its trigger — `full` (the button),
  `scheduled`, `resumed` — so the button's runs must keep being recorded as
  `full`, and a run somebody limited on Check history as `manual`. It stops after
  twelve in a day, so a check that itself brings the app down cannot do so for
  ever. The nightly job stands aside if a check is already going.
- **A price is as old as the page it was read from.** A match priced from a
  stored catalogue page passes the page's `fetched_at` as `seenAt`; recording
  it as "now" made a price read hours earlier look fresh.
- **A test that starts a check of every product must switch the real competitors
  off first**, and back on in `after` — it covers every enabled competitor, and
  would otherwise go out to their live sites. `resumeCheck.test.ts` does this;
  every other runner test is scoped by `competitorId`.
- **The rate limiter gives turns strictly one after another.** `withRateLimit`
  used to let every caller read the next free moment, sleep until it, and only
  then move it on. Two callers arriving while one was already waiting read the
  same moment and sent their requests together — pairs 0.2 seconds apart where
  the site was promised a second, found 24 December 2026 by the benchmark's
  stand-in sites recording what they were actually sent. It only happens where
  two pages are read at once (`pagesPerSite` is 2 on a server with over about
  1 GB; the free plan reads one at a time and never did it), which is exactly
  the case that would arrive unnoticed with a bigger plan. Now each caller
  waits for the one before it to *begin*, and the next moment is counted from
  when a request really began, so a timer firing late cannot shorten the gap.
  `rateLimiter.test.ts` reproduces the fault with two readers side by side. A
  test that fires all its requests at once does **not** reproduce it — the
  first version of that test passed against the broken code.
- **Saved competitor pages must never be committed.** The benchmark needs real
  pages to mean anything, and they live outside the repository: they are the
  retailers' content and a megabyte each. `server/bench/README.md` says how to
  fetch a few politely and how to run the comparison.
- **The app reports. It never recommends.** Asked how much cheaper a competitor
  must be before we price match, whether sale prices count and when we could
  raise ours, the owner answered: "We just report. No suggesting" (25 December
  2026). So no "price match", "hold" or "raise", and no threshold for what is
  worth acting on. State who is cheaper, by how much, and what differs beside
  it: sale, stock, delivery.
- **Where a product stands is settled in one place and said in one set of
  words.** Nine states, exactly one per product, adding up to the total:
  `selectProducts` decides them in SQL for a range and `standingOf` for a
  lookup, both in comparison.ts, and `allProducts.test.ts` holds the two
  together. The words are in `web/src/standing.ts` and, for the download, in
  `services/priceReport.ts`; `priceReport.test.ts` holds those together. Both
  tables are drawn by `components/prices.tsx`. Before this, the same product
  could be "cheaper elsewhere" on one page and not on another.
- **Read competitor prices from the views, never from `price_observations`.**
  `current_competitor_prices` (one per product and competitor),
  `competitor_prices` (every price that counts, for history) and
  `our_live_prices`, all from migration 031. The raw table still holds prices of
  competitors since switched off and of pages found to be another product, and
  five pages were counting them. `price_observations.superseded` is kept by a
  trigger and is what makes the newest price quick to find: without it, 1.6 to
  2.5 seconds a time over 1.08 million prices.
- **"Not sold here" may only be said where a product has been looked for.**
  `products.looked_for` holds the competitors it was properly looked for at, and
  only `recordLookedFor` writes it, when that competitor's part of a check ended
  as it should. A check cut short, a site that refused, a page list that could
  not be read, pages that would not open (`rangeRead` allows one in fifty): each
  leaves it alone, and the product says "Not checked yet" or "Couldn't check".
  Every one of those used to read as "Not sold here". `lookedFor.test.ts` has a
  case for each; add one for any new way a check can end early.
- **A page that names a product and shows no price is a product without a
  price.** It used to be put down as "not a product", so one of ours on such a
  page was reported as not sold there. `ScrapeError.product` carries what the
  page said it was, `recordCatalogueFailure` keeps it with a NULL price, and it
  matches like any other: "Listed, no price read". It is asked for once in a
  check and never opened in a browser. How common it is on the real sites is not
  known: all thirty saved pages have a price.
- **A page is asked for once in a check.** The price of everything already
  matched is read first, for a list as well as a full check, and `answered`
  carries what has had its say to the pass at the end: a price, a page that has
  gone, a refusal. Only a failure that may pass, such as a slow page, is tried
  again there. Pages that had gone used to be fetched twice in every full check.
- **A page of theirs that is missing twice, half a day apart, has been taken
  down** (`scraping/missingPages.ts`, migration 032). The match becomes `gone`:
  its prices stay in the history and count for nothing else, and the product is
  looked for on their other pages. Before, a price from a page that no longer
  existed counted for ever. Two things it must keep: other pages of theirs have
  to have opened since the first miss, or a bad night or a new site of theirs
  would empty the comparison; and a page we are *forwarded* from to one that is
  not a product's (by `productUrlPattern`), and that does not name our product,
  counts as missing, because the price on it is something else's. Asked for a
  made-up product on 25 December 2026, all three competitors answered 404.
  Fraser Hart forwards a renamed product to its new address, which is a product
  page and is read as usual.
- **Five refusals in a row are five for the whole check, not five for each part
  of it.** One `Refusals` (refusals.ts) is shared by the price pass, the reading
  of a range and the search for single products. Each used to keep its own count
  and start asking again where another had been told to stop.
- **A list is answered in the order of its file**, on the page and in the
  download. `resolveProducts` returns `byValue`, in the order given, a SKU before
  a barcode or reference that happens to be the same number.
- **A feed says whose it is.** `importFeed` refuses one whose links mostly go to
  another of our sites, before anything is written: a feed replaces everything
  held for its site, and the Import page starts with Goldsmiths chosen.
- **Downloads for people are Excel files, not CSV** (`services/excel.ts`,
  written a row at a time to keep memory flat). In a workbook a barcode is text;
  in a CSV, Excel turns it into 7.61E+12 on opening.
- **PostgreSQL's own compiling of queries (JIT) is off for the app's
  connections** (`onConnect` in db/pool.ts). It compiles any query it expects to
  be long before running it, and ours are short: with a year of prices (20,000
  products, 1.08 million prices, on the development machine) What changed took
  4 to 5.6 seconds with it and about 0.4 without, Market position 1.7 to 2.1 and
  0.8 to 0.9. `EXPLAIN ANALYZE` shows it as a "JIT" section at the foot. Look
  there first when a query is slow out of proportion to what it reads.
- **The words for a check's progress are in `web/src/runProgress.ts`, tested.**
  They are read as statements about a competitor's site. "No product pages could
  be listed for this site" was once shown whenever there was simply nothing new
  to read.
- **On Check history, only what was never asked counts as "Not tried".** Pages
  read count as worked or went wrong. A brand not stocked, nothing to try and a
  site that is refusing are the only ways to be skipped.
- **Chart lines take their colour from the competitor's place in the list**
  (`LINE_COLORS`), never from a hash of its name, which gave two of three
  competitors the same blue. Never red or green: here those mean cheaper and
  dearer.
- **Sticky table headings need `overflow: clip` on the card around them.**
  `hidden` makes the card a scroll container and the heading sticks to that
  instead of the window. On a narrow screen the pages under "More" are a menu in
  the top bar; check a new page can be reached there too. The bar on a phone has
  room for three items and More: Admin moves under More there (`only` in
  App.tsx), and a fourth item wraps it onto two lines.
- **Who may do what is one list, `middleware/permissions.ts`, and it lists what
  is allowed.** A route that changes something and is not on it is for Admins
  only. `permissions.test.ts` reads every route from `ROUTERS` in app.ts and
  asks each one as an Admin, as anybody else and as nobody, so a new one that
  is opened to everybody has to be added there on purpose. A new router goes in
  `ROUTERS`, never straight onto the app, or it is outside both checks. The
  owner's rule (27 December 2026): the team may do "everything except Admin";
  settings and deleting stay with Admins. Hiding a button (`useIsAdmin`) only
  tidies the screen. Say "an Admin deletes it", not "you delete it", on any page
  the team can open.
- **`APP_PASSWORD` is not a way to sign in.** It makes the first Admin, once. The
  whole team used to share it, so the one that was used never works again
  (`app_password_used` holds its hash); changed in the hosting settings, it
  works once more, for an Admin who is locked out. On a server with none set and
  no Admin nobody can get in, and the page says which setting is missing. On a
  developer's machine that means nobody has to sign in, until there is an
  account.
- **The app sends no email, and no Admin ever knows a password.** An Admin
  passes on a one-time link. Its secret comes after a `#`, which a browser sends
  to nobody: it is in no log, and a mail system that opens every link to check it
  does not use it up. Only hashes of links and sessions are stored.
- **Sessions are rows, not signed cookies**, and are looked up on every request,
  so removing somebody or taking Admin away from them works from the next thing
  they press.
- **Checking a password is slow on purpose**: about 130 ms of a processor and
  16 MB. Held to the free plan's limits (27 December 2026) that is 1.4 seconds to
  sign in and 2.9 to make the first account. They are done one at a time, or
  somebody sending hundreds at once would take the app down: with ten signing in
  together the last waited 13 seconds, and a health check meanwhile was answered
  in 50 ms. `signInLimit.ts` counts wrong ones by email address and place together:
  behind Render's servers everybody can look like one visitor, and counting by
  place alone would let one person's mistakes lock out the team. Known and
  accepted: somebody sending sign-ins for made-up addresses without end can keep
  that queue full, and nobody else can sign in while they do. Whoever is signed in
  already is not affected.
- **The app stays up without its database, and says so.** It listens first, then
  waits for a database for as long as that takes (`db/availability.ts`), then
  migrates. `/api/health` answers 200 with `degraded` when there is none, on
  purpose: Render restarts an app whose health check fails and shows its own
  error page instead of ours, which is the one with the steps on it. It gives the
  database three seconds: Render counts five as a failure, and restarts the app
  after a minute of them (render.com/docs/health-checks, read 27 December 2026). A
  migration that fails still stops the app, so that Render keeps the version
  before it; one that loses its database part-way is begun again. What the last
  restart cut off is tidied up before anybody is let in, or a check started in
  that second is marked as stopped while it is running. A database that answers
  with none of our tables in it, as a new one does, is set up from nothing
  without a restart: the health check notices. Whatever is added to `start()` in
  index.ts has to wait for the database as well: a question asked only for the
  log once stopped the app. `startingUp.test.ts` starts the real app and takes
  its database away at four moments. On 28 December 2026 it was tried at each of
  the 169 questions a new database is asked.
- **Every question to the database has a time limit** (`db/pool.ts`): one minute
  for a page, ten for work in the background and for clearing whole tables. A
  database can stop answering without hanging up. With no limit, each question
  asked meanwhile held on to one of the ten connections for ever, and the app was
  still cut off after the database was working again. Give a limit to anything
  asked of a client directly, and three seconds to the health check. So a check
  can stand still for up to ten minutes before it notices, and then carries on.
- **What says it is running while nothing is working on it is closed every two
  minutes** (`closeLeftOverRuns`, `closeLeftOverLists`). A check is written down
  and the app never hears so, or ends and that cannot be written down. It goes by
  what this copy of the app is working on, and leaves anything under five minutes
  old alone: while an update goes live, the copy before it is still running, with
  checks of its own.
- **Stopping is told to whoever is being answered.** On SIGTERM nothing new is
  begun, what is under way gets five seconds, and both waits have an end: a
  question to a silent database never finishes, and Render kills the app after
  thirty seconds.
- **A new column that points at another table needs an index in the same
  migration.** PostgreSQL does not make one, and deleting then reads the whole
  pointing table once for every row deleted. With 964,800 prices on a development
  machine (28 December 2026), deleting 200 matches took 43 seconds without the
  indexes in migration 034 and under one with them; 1,600 took seven.
- **In a route, `next(err)` or `refuse(err, …)`, never a 400 or 500 of its own.**
  What is wrong with the app or its database is said in one place, the error
  handler in app.ts, with a `kind` the page goes by. Routes that answered for
  themselves showed a database that was away as "that file could not be read".
- **Work in the background waits for its database; a page does not.** Everything
  asked of it inside `waitingForDatabase` (`db/pool.ts`) is asked again once it
  answers, so a check, a list, a feed being collected or the nightly job carries on
  from where it was. Without it, a check that lost its database could not even be
  recorded as having failed, and said "running" for ever, because nothing restarts
  the app any more. Start new background work inside it. A transaction is not
  repeated by itself: use `askingAgain` round the whole of what fills it, as the
  feed import does. `databaseCutOff.test.ts` cuts a real check off part-way.
- **A connection that is lent out has to be listened to.** The pool stops
  listening once it hands one over, and losing it with nobody listening stops the
  whole app. `withTransaction` listens; do not take a client from the pool
  anywhere else.
- **A page that is open waits too, and only presses again what does no harm.**
  What a page asks to *see* is asked again once the app or its database is back
  (`request()` in web/src/api.ts). Something to be *done* may have been done before
  the answer was lost. If doing it twice changes nothing, mark it `harmless` and it
  is sent again; if not, the person is told that nobody can tell, and the page
  loads again what would show them. The server says `nothingDone` when it turned
  them away at the door, and only then may "that wasn't done" be said.
- **One thing failing is not the app being away.** The bar along the bottom
  (`TroublePage.tsx`) is shown only when the question every page starts with
  (`/api/auth/session`) fails too. It used to go by any failed request, so one bad
  address kept it up while everything else worked. A page that asks every few
  seconds must join what is already waiting, or hours of questions arrive at once;
  `outage.test.ts` holds it to that. What was left hanging is dropped once the app
  answers again.
- **Whatever a page loads, it loads with `useLoaded`** (web/src/loading.ts), and
  shows `NotLoaded` when it fails. Each page used to do this for itself and each
  got something different wrong: following a check ended at the first failed look,
  an older answer replaced a newer one, and a failure read as "No competitors
  switched on". `ask` has to stay the same function for as long as it asks the same
  thing (`useCallback` or a constant), or it asks for ever. The feed location is
  `once`: every look signs in to the FTP server.
- **While a check runs, the table it refreshes keeps the site and filters
  chosen.** From 25 to 28 December 2026 it did not: `RunProgress` kept the first
  `onChange` it was given, so All products and What changed went back to Goldsmiths
  with nothing filtered, under a menu that still said Mappin & Webb. A callback
  kept past one render goes in a ref.
- **Pages are tested as they are used** (`web/test/openPages.test.ts`):
  `openApp` in test/helpers/app.ts draws the real app in a pretend browser
  (happy-dom) with a made-up server and a clock that can be hurried along. Every
  test there was a real fault, and fails on the code that had it. It does no
  layout, so anything about where things are still needs a real browser.
- **"The database cannot be reached" is decided in `db/pool.ts`**
  (`DatabaseUnreachableError`), never from an error code further up: a competitor
  or the feed server refusing a connection gives the same code.
- **Everything under `/api` is `Cache-Control: private, no-cache`.** Render's
  servers can keep a copy of a file by its name, so an Excel download could have
  been given to somebody who was not signed in. Do not set a longer one on a route.
- **A request that cannot be read is answered and not logged.** The error carries
  what was sent, and that can be a password.
- **What a stranger may send is kept to 10 kB, and nothing is read before it is
  known who is asking.** Thirty-five sign-ins of 1.9 MB each stopped the app at the
  free plan's memory (27 December 2026). `express.json` therefore comes after the
  sign-in check for everything but `/api/auth`.
- **A link is stored only if it is a web address** (`lib/webAddress.ts`), and the
  page runs no script but our own (`script-src 'self'` in app.ts). One beginning
  "javascript:", on a product somebody added by hand, would have run as whichever
  Admin pressed it. A script written into index.html will not run either.
- **Starting up asks only switched-on competitors for a logo.** On an empty
  database it used to ask all eleven, eight of which the owner has switched off.
- **A test that needs there to be nobody uses `useEmptyDatabase`**
  (test/helpers/emptyDatabase.ts), called before anything that asks the database
  is imported. It has every table in a schema of its own, so no developer's
  account is deleted, and it proves the app sets itself up from nothing.
- **`render.yaml` can spend money.** Where the live app is linked to it (not known
  from here), Render applies a change to it by itself, and what the file says wins
  over what was chosen in the dashboard. It asked for a paid plan until 27
  December 2026, while the owner was on the free one. It now says `free`: change
  it in the same step as an agreed move to a paid plan, or the next change to the
  file would put the app back.
