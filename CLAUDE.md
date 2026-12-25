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
- **`products.source` is `feed` or `manual`.** A manual product was typed in on
  Scrape runs to test with, so feed delisting skips it: no feed will ever mention
  it, and applying the feed's authority would delete the fixture mid-test.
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
  `productId` is set and something is already cached for that competitor,
  unless `forceHarvest` is passed. A full run (no product named) always
  harvests fresh — that is what keeps the cache current for everyone else, so
  do not extend the skip to that path.
- **A discovery candidate is opened once, not retried, and the whole
  competitor has a time budget.** This followed a real production incident:
  a single-product run took 8+ minutes and Render restarted the app because
  its health check (`GET /api/health`, `await query('SELECT 1')`) stopped
  getting answered — likely Chromium contending for CPU on a small instance
  while discovery burned through three candidates × three retries × a 30s
  timeout, per competitor. `fetchPage` now takes an optional `maxAttempts`
  (see `FetchPageOptions`); `discovery.ts` passes `{ maxAttempts: 1 }` for
  every candidate it opens, because an unproven URL guess doesn't deserve the
  same retry budget as a confirmed match's price re-check (which still uses
  the competitor's configured retry policy — do not change that call).
  `discovery.ts` also tracks `DISCOVERY_BUDGET_MS` (60s) across the candidate
  loop; it only stops the *next* candidate from starting, so the true worst
  case is the budget plus one more in-flight request timeout, not a hard
  ceiling — don't describe it as one. Verified against stand-in competitors:
  three unresponsive candidates went from ~369s observed in production down
  to ~64s with these two changes together.
- **A non-JSON API response must never be shown to the user verbatim.**
  `web/src/api.ts`'s `request()` used to fall back to `{ error: text }` when
  a response failed to parse as JSON — which meant a platform's own error
  page (Render's "Bad Gateway" HTML, a Cloudflare block page) was rendered
  whole inside an `<Alert>`, tags and inline CSS included. It now logs the
  real body to the console and shows a short, fixed message naming the HTTP
  status instead. Keep it that way if `request()` is touched again.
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
- **The price-history chart has no history for our own price.** `fascia_prices`
  is overwritten on every feed import (`UNIQUE (product_id, fascia_id)`,
  `ON CONFLICT ... DO UPDATE`) — there has never been anywhere our own price's
  past values were kept. `PriceHistoryChart` draws competitors as real lines
  from `price_observations` and our price as a dashed *current-value*
  reference line. Do not fabricate a historical line for it; if that history
  is ever wanted, it needs its own table, not a reinterpretation of this one.
- **Out-of-stock is checked separately from `price_visible`, on the same
  footing.** Reported directly against a real Mappin & Webb export: 93 of 99
  rows were "out of stock" but all had `price_visible=TRUE`, and
  `feedImport.ts` only ever checked that flag — every one of those 93 got
  priced and compared anyway. `isInStock()` now gates price-writing
  alongside the `price_visible` check, treating anything not recognised as an
  in-stock value (`out of stock`, `preorder`, `backorder` after
  normalisation) the same way: no price row, so the product falls out via the
  existing "no price anywhere = discontinued" delisting path rather than
  needing one of its own. An unrecognised `availability` string fails open
  (still priced) rather than breaking the import — see the "fails open" test
  in `feedImportDb.test.ts` before tightening that set.
- **A full run reads each competitor's catalogue; it does not search for our
  products one at a time.** `scraping/catalogue.ts` reads every product page in
  a competitor's sitemap once into `competitor_products`, and
  `matching/catalogueMatch.ts` joins our products to it by barcode, then
  manufacturer reference, then closest title — no requests. A new match is
  priced from the page just read (`priceIfReadSince`), and the price pass skips
  any match already priced in the same run, so a page is never fetched twice in
  one run. The old per-product search (`discoverUnmatchedProducts`) now runs
  **only for runs scoped to named products**, and only for the ones the
  catalogue did not settle. Do not put it back on the full-run path: it opens
  up to three guessed pages per product per competitor, every night, for
  products that will never match.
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
- **A title-only match from the catalogue needs 60+, not 25.** Tried on live
  data, the old floor filled the review queue with different models from the
  same collection (102 suggestions from 269 products, none right). With the
  whole catalogue read, the best title is known, so only the single strongest
  is offered and only at 60 or above; a pre-owned listing is never offered
  against a new product. `MIN_CANDIDATE_THRESHOLD` (25) still applies to the
  scoped per-product search.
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
  `services/comparison.ts`'s `getProductCoverage` drives the product drawer's
  coverage table: for every *enabled* competitor it resolves one status by
  checking, in order, (1) the latest `price_observations` row — priced; (2)
  the latest `product_matches` row's status — confirmed-awaiting-price,
  pending-review, or rejected; (3) the competitor's configured `brands` list
  against the product's brand — not-stocked, before ever looking at run
  history, since a brand-restricted competitor's discovery never even runs
  for that product; (4) the latest `scrape_run_items` row for that
  (product, competitor) pair — not-listed, error, or rejected (found
  candidates, nothing cleared the confidence bar so no match row exists);
  (5) otherwise not-scanned. Keep that order if this is touched — a contrived
  test that skips straight to inserting a `scrape_run_items` row for a
  brand-restricted competitor will read as not-stocked, not whatever the
  test row says, and that is correct: real discovery never produces a run
  item for a brand it was never asked to check.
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
  chosen because there is still no scheduler: a price is only as fresh as
  the last manual run, so staleness needs to be visible everywhere a price
  is shown, not just inferred. It is
  purely a display computation against `observedAt`/`Date.now()` — nothing
  is stored or computed server-side, so there is no cache to invalidate and
  no migration needed if the thresholds change. Only applied where a price
  actually exists: the drawer's coverage table deliberately falls back to a
  plain, uncoloured `lastScannedAt` for a competitor with no price recorded,
  since an old *attempt* is not the same claim as an old *price*.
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
- **`getComparison`'s summary tiles and position filter used to only see one
  page of the catalogue, not the whole filtered set.** The products query
  carried the request's `LIMIT`/`OFFSET` directly, so `summarise(rows)` and
  the `position` filter — both computed from that same paginated `rows`
  array — silently missed anything past the page. A catalogue bigger than
  the frontend's 200-row request had the "they are cheaper" stat tile
  undercounting past the first 200 (alphabetically by brand/name), and
  filtering to `position=higher` could hide a genuine undercut on product
  #350 entirely. Fixed by decoupling paging from filtering: the products
  query now always fetches the whole filtered set up to `PRODUCT_SAFETY_CAP`
  (5000 — a ceiling against a pathological query, not a real page size), and
  `limit`/`offset` are applied with `.slice()` as the very last step, after
  `summary` and the position filter have both already seen everything.
  `/export.csv` used to reuse this same page-limited path with a hardcoded
  `limit: 500` (so a bigger catalogue's CSV export was silently incomplete,
  too) — it now passes no limit at all, which this function treats as "give
  me everything the safety cap allows."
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
- **A comparison row's full per-competitor price breakdown was computed and
  serialised for every product on every request, but nothing has read it
  since the drawer got its coverage table.** `getComparison` used to return
  `competitorPrices` (every competitor's price, position and delta for that
  product) on each `ComparisonRow` — needed once to build the old drawer
  section, now only used internally to pick the cheapest purchasable
  competitor for `bestCompetitorPrice` and friends. The array is still built
  (that reduction needs it) but no longer put on the object returned to
  callers, cutting the JSON response and the CSV-export computation down to
  what is actually used. `CompetitorPrice` (`web/src/api.ts`) and the
  matching nested type in `server/src/domain/types.ts` were removed with it
  — if a future feature needs a specific competitor's price on a comparison
  row again, prefer sourcing it from `getProductCoverage`
  (`services/comparison.ts`), which already exists for exactly that.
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
  attempts returns `successPct: null` (rendered "not scanned") because never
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
- **A claim expires after 12 hours, and that escape hatch is load-bearing.**
  Without it the claim is a one-way door: a process killed mid-scan — a deploy,
  an OOM, a platform restart — leaves the row saying 'running' with nothing
  running, and the nightly job never fires again. Completely silently, which is
  the worst kind. There is a test for the abandoned case and one for a long but
  genuinely live run.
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
  that is not a movement.** The report filters it out. Without the baseline, the
  first price we ever held would appear from nowhere at its first change.
- **`lag()` in the movements query runs over the whole series, not the
  window.** Filtering observations to the window *before* taking the previous
  one makes last night's change look like a first sighting, and it vanishes from
  the report entirely. The window filter belongs in the outer query. The
  existing `(product_id, competitor_id, observed_at DESC)` index covers this.
- **The movement summary is computed before any filter is applied.** The
  headline counts describe what actually happened overnight, not what survived
  the filter the reader happens to have on. There is a test for exactly this.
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
- **The comparison row carries every competitor's price, not just the cheapest.**
  `ComparisonRow.competitors` was being computed and then thrown away. The
  headline fields answer "are we being beaten"; the array answers "by whom, and
  where does everyone else sit", which is what the "Every competitor" layout and
  the CSV export both need. No extra query — it was already in hand.
- **A competitor with no price for a product gets a blank cell, never a zero.**
  "They do not list this" and "they sell it for nothing" are different facts, and
  a zero would sort and average as though it were real. Same rule in the grid and
  in the CSV.
- **Grid and CSV columns come from the competitors present in the result**, not
  from the configured list, so a retailer that priced nothing does not occupy a
  column of dashes.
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
- **Discovery orders uncovered products first.** It works through the catalogue,
  so without that ordering a line that went live this morning sits behind
  everything added before it — and new lines are where pricing decisions get
  made. Within each group the order stays by id, so a backlog drains in the
  order it formed rather than reshuffling every run.
- **A coverage gap has three distinct causes and they need different fixes.**
  Nothing has looked for it (needs a discovery run), candidates are waiting
  (needs Match review), or it is matched and unpriced (needs a scan). Reporting
  them identically would send someone to the wrong remedy, so `coverageGaps.ts`
  separates them.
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
- **A flagged match is skipped by future scrapes until someone resolves it.**
  Otherwise it fails identically every night and buries the real errors. It
  keeps `status = 'confirmed'` rather than being demoted to pending, because
  somebody did confirm it and that decision is worth keeping; Match review has
  its own `flagged` view with two ways out — "Still correct" clears the flag,
  Reject drops the match so discovery can find the right one. A flag with no
  resolution path is just an obstacle.
- **The evidence strip ages the latest price per pair, not the whole table.**
  Averaging every observation ever recorded drags the figure back through every
  superseded price and makes the data look far staler than the numbers people
  are actually reading. `DISTINCT ON (product_id, competitor_id) … ORDER BY
  observed_at DESC` first, then age that. There is a test with a month-old price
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
- **A check of every product carries on by itself after a restart.** Lists always
  did (`resumeBatches`); a full check used to be marked "Stopped when the app
  restarted" and simply stop, although the owner had been told it resumed.
  `resumeInterruptedCheck` (runner.ts) runs 45 seconds after the port is bound:
  if the newest full check was cut off by a restart within the last day, it
  starts another with `trigger = 'resumed'`. What makes it cheap is
  `freshSince`: pages and prices read in the last 12 hours are used as they
  stand. A full check is recognised by its trigger — `full` (the button),
  `scheduled`, `resumed` — so the button's runs must keep being recorded as
  `full`, and a run somebody limited on Scrape runs as `manual`. It stops after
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
