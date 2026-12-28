# Competitor Price Monitor

Imports WOSG's live product feeds, finds the same products on competitors'
sites, records what they charge, and shows where we are cheaper, dearer or
level — per site, with history, and with alerts when something moves.

Built to the WOSG Competitor Price Monitoring spec. Our prices come from the
Google Shopping feeds each fascia already produces. Our own product pages are
read only for a product somebody looks up, and for how soon we deliver.

It reports; it never says what to do about a price.

- [Status at a glance](#status-at-a-glance)
- [Requirements and what is delivered](#requirements-and-what-is-delivered)
- [What is not built yet](#what-is-not-built-yet)
- [Architecture](#architecture)
- [Architecture decisions](#architecture-decisions)
- [Running locally](#running-locally)
- [Deploying to Render.com](#deploying-to-rendercom)
- [Adding a competitor](#adding-a-competitor-config-not-code)
- [Scraping conduct](#scraping-conduct-spec-9)
- [When a site refuses us](#when-a-site-refuses-us)
- [API reference](#api-reference)
- [Feature notes](#feature-notes)
- [Where the rest of the documentation lives](#where-the-rest-of-the-documentation-lives)

---

## Status at a glance

**Seven of the eleven competitors are verified against their live sites and
read cleanly — including Ernest Jones, Beaverbrooks and Fraser Hart, the three
that matter most.**
On 13 November 2026 the app was run against the real retailers for the first
time from a host with ordinary internet access. The results below are measured,
not estimated.

| | |
| --- | --- |
| **Working end to end** | Feed import, per-fascia pricing, reading each competitor's range, exact matching by barcode or reference, single and list look-ups, comparison with sale, stock and delivery, Excel downloads, price history, three alert types, per-competitor verification, nightly schedule |
| **Verified readable (7)** | **Ernest Jones, H.Samuel, Beaverbrooks, Fraser Hart, Berry's** — about 34,400 product pages between them, every one publishing a price in JSON-LD and most a barcode. **77 Diamonds** (1,767 UK pages, plain HTTP) and **Purely Diamonds** (about 6,700, needs the browser: roughly 12 seconds a page) also read, but sell only their own label and publish no barcode, so they can only ever be matched by title |
| **Refuse an automated visitor (2)** | **Chisholm Hunter** — a Cloudflare challenge on every page but robots.txt. **Watchfinder** — an AWS WAF challenge on everything; pre-owned stock in any case |
| **Inconclusive (2)** | **Watch Shop** and **Austen & Blake** reset the connection before answering anything, from every client tried. That is a refusal of the *test machine's address* (a US data centre), not of this app — re-check from the deployed app before concluding either way |
| **Switched on (3)** | **Beaverbrooks, Ernest Jones and Fraser Hart**, by the owner's choice. The rest stay off until a full check has been proven on these |
| **The next action** | Complete one full check on the deployed app — measured on a test copy, not yet done live — then switch the nightly job on |

### Measured against the live sites

| | Before | Now |
| --- | --- | --- |
| How a product is found at a competitor | Guess up to three of their URLs from the words in the address, open each | Read their whole catalogue once; match by barcode in the database |
| Requests to match 5,000 products at five competitors | up to 75,000, repeated for anything unmatched | about 34,400, **once** |
| Pages read per competitor per minute | about 9 | **30–43** (1,166 pages across five sites in six minutes; no failures, no refusals) |
| First complete read of all five | — | about **4½ hours**, all five side by side |
| Matching, once a catalogue is held | minutes to hours of page loads | **2.3 seconds** for 269 products against five catalogues; no requests |
| A normal night afterwards | every matched page, at 9 a minute | matched pages + new pages + a seventh of the rest, at 30–43 a minute |

Of the 1,166 real pages read, 70% published a barcode — and on branded watches
nearly all do. Forty-seven products were already found at two or more
retailers by barcode alone from that six-minute sample, thirteen of them at
different prices (a Longines Conquest at £1,920 at one retailer and £2,400 at
another).

> **Reading a refusal correctly.** If a verification run reports *every*
> competitor as unreachable, suspect the host's own network before the
> retailers: the sandbox this was first built in refused all outbound HTTPS,
> and for months every "block" in this project was that proxy. Conclusions
> about a retailer should come from a host with ordinary internet access.

---

## Requirements and what is delivered

| Spec | Status | Delivered |
| --- | --- | --- |
| **§5.1** Product import | ✅ Done | Google Shopping feed per fascia, uploaded by hand **or collected automatically from the FTP location they are delivered to** — which also keeps GTINs intact, since a feed routed via a desktop usually arrives Excel-damaged. Authoritative for its site: prices from an earlier feed are replaced, and products absent from every latest feed are **delisted** rather than deleted. Format detected from magic bytes; damaged identifiers, padding rows and repeated headers are reported rather than hidden. |
| **§5.2** Competitor config | ✅ Five verified | Competitors are JSON files in `competitors/`. Adding a retailer is config plus a sync — **never a code change**. Eleven are configured; **seven are verified against the live sites** (each file's `_notes` records what was found and when), two refuse automated visitors, and two could not be judged from the test machine. Enabling a competitor remains a deliberate act in Admin. |
| **§5.3** Matching | ✅ Done | **Exact or nothing.** Each competitor's catalogue is read once into `competitor_products`; our products are matched to it by GTIN, then by manufacturer reference on a page that names the brand, in one indexed join — no requests. A similar name is never a match, so there is no review queue. Barcodes and references are compared like with like, never with each other. |
| **§5.4** Scraping | ✅ Done | Sitemap-led catalogue harvest, robots.txt honoured, per-domain rate limiting with jitter, retry with backoff, typed loud failures. Fetches over plain HTTP — which read every page on all five verified sites — and escalates to a browser only where needed. Refusals are diagnosed by cause, and five in a row stop a harvest. Sale prices are flagged from each site's own previous-price markup. |
| **§5.5** Comparison | ✅ Done | **All products**: our price beside every competitor's in one table, with sale, stock, delivery and the age of each price, and one line saying where we stand. Nine states, one per product, counted over the whole selection. Filter by state, brand or category; search by SKU, name, brand, **EAN or reference**. Downloads as Excel. An uploaded list of SKUs, references or barcodes gets the same table and the same download, in its own order. Every observation is stored, so history accumulates from day one. |
| **§5.5b** Market position | ✅ Done | Aggregate standing by brand, category and competitor, **split by who was on promotion** so a sale week cannot read as a market shift, plus the live products nothing has compared yet: share cheaper/level/dearer, median gap, widest gap, and a weekly trend. Measured against the cheapest in-stock competitor. Products nobody prices are counted as uncovered rather than as ties. |
| **§5.5a** Movement report | ✅ Done | A **What changed** page: prices now against what they were 1/7/30/90 days ago — **theirs and ours** — with who became cheaper than us or stopped being, what sold out or came back, and what was taken down. It says how many prices were read in the period, so silence is not mistaken for no change. Downloads as Excel. Our own prices are historised for this (`fascia_price_history`). |
| **§5.6** Alerts | ✅ Done (in-app) | Three types: **undercut** (a competitor cheaper than us at one of our sites), **price drop** (a competitor cutting their own price sharply) and **listing gone** (a matched product out of stock or 404ing). Undercut and listing-gone resolve themselves. Thresholds are configurable in Admin. **In-app only** — no email or Slack delivery. |
| **§5.7** Visual design | ✅ Done | Tokenised palette, typography and spacing; colour-coded price position; tables, cards, drawer drill-in, skeleton loading and toasts. |
| **§8** Retention | ❌ Pending | Nothing prunes `price_observations`. A retention window still needs agreeing. |
| **§9** Scraping conduct | ✅ Done | robots.txt respected and failing closed, honest user agent, public data only, no defeat-of-protection logic, no media downloads. See [Scraping conduct](#scraping-conduct-spec-9). |
| Manual trigger | ✅ Done | Run now, scoped to one product, an uploaded list of SKUs, or everything. |
| Scheduling | ✅ Done | One nightly job: collect the day's feeds, then scan. Local wall-clock time so it holds through the clock changes, with a bounded catch-up after a restart. **Off by default** — turning it on is deliberate. |

---

## What is not built yet

Ordered by how much it matters.

1. **A source for the competitors that will not be read directly.** Chisholm
   Hunter and Watchfinder put a bot challenge in front of every page; Watch
   Shop and Austen & Blake are still to be judged from the deployed app. This
   app does not disguise itself to get past a challenge. The two routes that do not involve the retailer's site at all are a
   **Google Shopping price API queried by barcode** (one lookup returns every
   retailer advertising that product, including ones never configured here) and
   the retailers' own **affiliate product feeds**. Both are paid or need an
   account, and neither is built. See
   [`docs/competitor-data-sources-brief.md`](docs/competitor-data-sources-brief.md).
2. **A retention policy for `price_observations`** (§8). The table only grows.
3. **Alert delivery.** Alerts are raised and resolved in-app; nothing is sent
   anywhere.
4. **Competitor feed import.** Proposed, not built: several of these retailers
   publish licensed product feeds through affiliate networks, which would
   replace scraping them entirely. See
   [`docs/competitor-data-sources-brief.md`](docs/competitor-data-sources-brief.md).
5. **SAP Commerce integration, and signing in with a company Microsoft
   account.** Everybody has an account in the app itself, as an Admin or not
   (see [Accounts](#accounts)). A company sign-in needs IT to register the app.

---

## Architecture

Node + TypeScript API and scraping engine, React + Vite frontend, PostgreSQL,
one npm workspace repo, deployed as a single Docker image.

### Repository layout

```
.
├── competitors/                    # One JSON file per competitor — config, not code
│   ├── ernest-jones.json           #   five are verified against the live sites;
│   └── … 10 more                   #   each file's _notes says what was found
├── migrations/                     # Plain SQL, applied in order on boot (001…035)
├── docs/
│   ├── competitor-verification.md  #   Per-competitor evidence record and procedure
│   ├── competitor-data-sources-brief.md
│   └── plan-1…5-*.md               #   Delivered implementation plans, kept for the reasoning
├── sample-data/
├── server/src/
│   ├── config/env.ts               # All configuration from the environment
│   ├── db/                         # Pool, migrations, seed
│   ├── domain/types.ts             # Core entities (Spec §6)
│   ├── import/                     # Google feed import, tabular parsing
│   ├── matching/
│   │   ├── attributes.ts           #   Appendix A rulebook + value normalisation
│   │   ├── catalogueMatch.ts       #   Our products joined to the pages read
│   │   ├── identifiers.ts          #   What makes two barcodes or references agree
│   │   ├── score.ts                #   Whether one page is our product, and why not
│   │   ├── sitemapDiscovery.ts     #   Rank cached URLs against a product
│   │   └── discovery.ts            #   Open candidates, score, store
│   ├── scraping/
│   │   ├── robots.ts               #   robots.txt, cached per origin, fails closed
│   │   ├── rateLimiter.ts          #   Per-domain delay + jitter + concurrency cap
│   │   ├── fetcher.ts              #   HTTP or Playwright, retry with backoff
│   │   ├── fetchAndExtract.ts      #   The escalation ladder (see below)
│   │   ├── extract.ts              #   JSON-LD first, CSS selectors as fallback
│   │   ├── blockDiagnosis.ts       #   What kind of wall, and what would clear it
│   │   ├── unblocker.ts            #   Optional paid backend — off by default
│   │   ├── sitemap.ts              #   Harvest and survey sitemaps
│   │   ├── catalogue.ts            #   Read a competitor's range, a page at a time
│   │   ├── lookedFor.ts            #   Where each product has been looked for
│   │   ├── missingPages.ts         #   When a page of theirs counts as taken down
│   │   └── runner.ts               #   Run orchestration and per-target outcomes
│   ├── services/                   # Comparison, look-ups and lists, Excel
│   │                               #   downloads, alerts, competitor verification
│   └── routes/                     # REST API
└── web/src/
    ├── styles.css                  # The design system (tokens + components)
    ├── errorKinds.ts               # One shared vocabulary for failure kinds
    ├── standing.ts                 # The words for where a product stands
    ├── components/                 # The price table, progress, logos, history chart
    └── pages/                      # Check, Comparison, Changes, Position, Alerts, Runs, Import, Admin, Guide
```

### Data model (Spec §6)

| Table | Purpose |
| --- | --- |
| `products` | Our catalogue row. Spec attributes live in a `specs` JSONB column, so the import accepts an open set of fields. `delisted_at` marks a product no feed still lists. |
| `fascias` | Our sites — Goldsmiths (197), Mappin & Webb (439), Watches of Switzerland (470). |
| `fascia_prices` | **Our price, per site per product.** One row per `(product, fascia)`. |
| `competitors` | A monitored site plus its JSONB config, loaded from `competitors/*.json`. |
| `competitor_urls` | Cached sitemap URLs per competitor, with the path reduced to searchable words. This is the index discovery searches. |
| `competitor_products` | What each competitor page said when last read: name, barcode, reference, price, stock, delivery. Matching joins to this. |
| `product_matches` | Product ↔ competitor listing URL, with the evidence for it. A partial unique index enforces one confirmed listing per product per competitor. `gone` is a page they have taken down: its prices stay in the history and count for nothing else. |
| `price_observations` | One scraped price point: price, was-price, promo, stock, delivery, source URL, which transport read it, timestamp. **This is the price-history time series.** Read it through the views `current_competitor_prices` and `competitor_prices`, which leave out competitors that are switched off, pages found to be another product and, for today's prices, pages that have been taken down. |
| `scrape_runs` / `scrape_run_items` | A run and its per-target outcome, so failures are attributable rather than aggregate. Items carry an error kind and, for a refusal, a `block_cause`. |
| `alerts` | Open/acknowledged/resolved alerts of three types. Two partial unique indexes provide dedupe — see the decisions below. |
| `alert_settings` | Single-row table holding the thresholds. |
| `fascia_price_history` | Our own price changes per site, written by a trigger on `fascia_prices`. Without it the report could say "they moved" but never "we did". |
| `scheduled_jobs` | When each scheduled job last ran, and how it went. Outlives the process, so a restart neither repeats nor skips a night. |
| `feed_imports` | One row per feed import, for the audit trail. `source_signature` identifies the remote file, so the same one is never imported twice. |
| `users` | Who can use the app: an `admin` or a `member`. Holds hashes of their password and of a one-time link, never either itself. |
| `user_sessions` | Who is signed in, a row for each browser. Kept here rather than in a signed cookie, so removing somebody signs them out at once. |
| `app_password_used` | A hash of the `APP_PASSWORD` that made the last Admin, so that a changed one can be told from it. |
| `activity` | Who deleted or changed what, loaded a feed or started a full check, with their name as it was then. Admin shows the last 50 as "Who did what". |
| `schema_migrations` | Applied migration filenames. |

---

## Architecture decisions

The reasoning behind the choices that are not obvious from the code. `CLAUDE.md`
carries the full list; these are the ones that shape the system.

### Prices are per fascia, never per product

The same watch is a different price at Goldsmiths and at Mappin & Webb, so
"our price" is meaningless without naming a site. Every page showing one carries
a site selector, and every figure — position, deltas, summaries — is measured
against that site's price. `products.our_price` was removed rather than kept as
a convenience, because it invited exactly the bug it caused: the review queue
selected it and showed NULL for every row.

### A feed is authoritative for its site

Importing a feed makes that file exactly what the site sells. Anything absent is
**delisted, not deleted** — `price_observations` cascade from `products`, so
deleting would destroy the history the app exists to collect. A person deleting
a product still deletes it; nothing automatic may.

### Discovery reads sitemaps, not on-site search

Every competitor examined disallows `/search` in robots.txt. A sitemap is
published *for* crawlers and lists the same product pages, so it is the
sanctioned route rather than a way around the block. Sitemaps are harvested
**once per run** into `competitor_urls`, then each product is ranked against
that cache using Postgres full-text search — no extension required, which
matters on managed databases. The alternative, walking the sitemap per product,
is the difference between one request and thousands.

Every product page fetch is still checked against robots.txt. Being in a
sitemap grants no exemption.

### A competitor's catalogue is read once, and matching is a join

The original design took our products one at a time: rank the competitor's
cached URLs by the words in them, open the likeliest three, score each. Run
against real sites that has three faults. It is slow — up to three page loads
per product per competitor, so 75,000 for 5,000 products at five retailers. It
repeats — a product with no match is searched for again every night. And it
misses — a page whose address shares no words with our title is never opened.

A competitor's catalogue is a few thousand pages, and every one states its own
barcode. So `scraping/catalogue.ts` reads each product page **once** into
`competitor_products`, and `matching/catalogueMatch.ts` joins our products to
it on `gtin_key()` and `ident_key()` — two SQL functions mirrored exactly by
`matching/identifiers.ts`. A new match is priced from the page already held, so
"never seen" becomes "matched, with a price" without another request. Our own
new lines are matched the night they arrive, against catalogues already read.

The harvest reads pages mentioning a brand we sell first, so the first night
already yields most of the comparisons that will ever exist. It stops after
`CATALOGUE_HARVEST_MINUTES` (default 300) and resumes the next run; once
complete it re-reads a seventh of the catalogue per night
(`CATALOGUE_REFRESH_DAYS`). Five refusals in a row end it for that run.

The older per-product search survives for runs scoped to named products, where
an answer is wanted immediately and the catalogue may not have been read yet.

### Barcodes and references are compared like with like

A GTIN and a manufacturer reference are different numbers for the same watch.
The first version held one "EAN/MPN" value per side and compared them as
strings, which read our barcode against a page publishing only its reference as
*a different product* — an outright rejection of a genuine match. Real pages
made it worse: Ernest Jones and H.Samuel publish their own stock number in the
`mpn` field, and Berry's puts the maker's reference in `sku`.

`compareIdentifiers` now returns one of three verdicts. **Match**: the barcodes
agree, or our reference equals their `mpn` or `sku` (and the caller can see the
brand on the listing). **Conflict**: both publish a barcode and they differ —
the only thing that can prove a page is a different product. **Unknown**:
everything else. Which of a competitor's fields holds real manufacturer
references is learned from the catalogue itself — a field that has matched
several of ours is trusted; one that never has is a stock code.

### The fetch is a three-rung ladder, cheapest first

`fetchAndExtract.ts` tries a **plain HTTP request**, escalates to a **real
browser** only when extraction fails in a way a browser could fix, and — only
if configured — falls back to a **paid unblocking service** for a genuine
refusal.

Chromium is by far the most expensive thing this app does and was the dominant
cost behind a compute-quota outage. Most retail pages publish their price in
server-rendered JSON-LD that a plain fetch reads perfectly well. A block, a 404
or a timeout is **not** escalated to a browser, because it would fail
identically and cost the launch.

### "Blocked" was hiding four unrelated problems

A rate limit is ours to fix by slowing down. A bare 403 is usually just our user
agent. A bot challenge cannot be cleared by politeness at all. A 451 or login
wall is final. `blockDiagnosis.ts` tells them apart from what the response says
about itself, stores the cause on the run item, and pairs each with its remedy.
It is deliberately conservative: an unrecognised refusal is reported as
`unclassified` rather than guessed at, because a wrong guess sends someone off
to buy a subscription to fix a config bug.

The nastiest case is a **soft block** — a challenge page served under HTTP 200.
The status is healthy and the HTML is valid, so it otherwise reads as a layout
change and someone rewrites selectors that were never wrong.

### The paid backend is opt-in and cannot run away

Unset `UNBLOCKER_PROVIDER` and nothing costs money. Configured, every guard
against spending lives in one function: it is reached only from a block, only
from a block a vendor could plausibly clear, only for **confirmed matches**
(discovery opens guesses, so unblocking one buys a maybe), and only within a
per-run ceiling. Reaching the ceiling does not fail the run — a partial scan
beats a stopped one and beats a surprise invoice.

### Extraction prefers JSON-LD to CSS selectors

Most UK retailers publish schema.org `Product`/`Offer` markup, which is far more
stable than class names. Selectors are the fallback, not the primary path.

### Failures are loud, and a wrong price is worse than no price

A competitor changing their layout must never surface as a silently wrong
figure. Extraction that cannot be trusted throws rather than storing something
plausible, and an implausible price is refused outright.

### "Not stocked" is not a failure

Most of our range is not carried by most competitors, so a competitor not
listing a product is recorded as **skipped**, never as an error. Counting it as
failure would bury the real errors under thousands of rows saying nothing more
than "they don't sell this", and would make every competitor's success rate read
as roughly 5%. Success rates therefore count **attempts** — ok plus error — and
never skipped.

It is also only said once it is known. `products.looked_for` records the
competitors each product has been properly looked for at; a check that was cut
short, or a site that turned us away, leaves it alone and the product reads "Not
checked yet" rather than "Not sold here".

### Postgres treats NULLs as distinct in a unique index

This silently broke dedupe for two alert types. `price_drop` and `listing_gone`
are facts about a competitor's listing rather than about one of our sites, so
they carry `fascia_id NULL` — and a NULL never equals a NULL, so the original
index gave them no dedupe at all. A second partial index covers the no-fascia
case. There is a test that fails if it is dropped.

### robots.txt is evaluated against our own identity, always

A competitor may be set to present a normal browser user agent, for sites whose
edge rules reject non-browser agents outright — on that path the fetch really
is Chromium. But robots.txt is checked against our own crawler identity
regardless. Choosing an identity to slip past a `Disallow` would be
circumvention, and this app does not do that. Nothing behind a login is read
either.

### Deployed as Docker, not Render's native Node runtime

Chromium needs system libraries absent from Render's Node image.
`playwright install --with-deps` shells out to `apt-get` as root, which
Render's build sandbox forbids. The Dockerfile starts from
`mcr.microsoft.com/playwright`, where browser and libraries are installed and
tested together.

### Migrations run on boot

`src/index.ts` listens first, so that there is a page to say so when the database
cannot be reached, and applies pending migrations before anybody is let in. They
are tracked in `schema_migrations`, so re-running is a no-op and a normal deploy
needs no release step. One that fails stops the app, and Render keeps the version
before it. One that only lost its database is begun again.

---

## Running locally

**Prerequisites:** Node 20+, a PostgreSQL database.

```bash
git clone https://github.com/dalewoods/price-scraper.git
cd price-scraper

npm install
npx playwright install --with-deps chromium   # required for scraping

cp .env.example .env                           # then set DATABASE_URL
npm run seed                                   # applies migrations + loads competitors
npm run dev                                    # API on :3001, UI on :5173
```

Open <http://localhost:5173>.

### First run, end to end

1. **Import feed** — upload a Google Shopping feed, choosing which of our sites
   it belongs to. The feed carries both products and prices; there is no
   separate catalogue importer.
2. **Admin → Can we read each competitor?** — confirm the competitor you intend
   to use can actually be read before scanning anything.
3. **Check prices** — look up one product you know they sell, or choose a short
   list of SKUs, references or barcodes.
4. **Check prices → Check every product now** — reads each competitor's whole
   range. Hours the first time; it carries on after a restart.
5. **All products** — the results, which fill in while it runs.

### Useful commands

```bash
npm run dev          # API + UI with hot reload
npm run build        # Build frontend, then compile the server
npm start            # Serve the built app (API + static UI on one port)
npm run migrate      # Apply pending migrations only
npm run seed         # Migrate, then sync competitors/*.json into the database
npm test             # Full test suite (set DATABASE_URL for the DB-backed tests)
npm run typecheck    # Typecheck both workspaces
```

> `npm test` runs the server suite with `--test-concurrency=1`. Every
> database-backed test shares one database, and two share a single row, so
> concurrent files corrupt each other's fixtures. Do not remove that flag.
>
> The web suite draws the real pages in a pretend browser (`happy-dom`), with a
> made-up server and a clock that can be hurried along: see `openApp` in
> `web/test/helpers/app.ts`. It does no layout, so anything about where things
> are on the screen still has to be looked at in a real one.

---

## Deploying to Render.com

The database is an **external Postgres** (Neon, Supabase, Aiven or similar)
reached by connection string. Nothing about it is hardcoded, and no credentials
are committed.

### 1. Provision the database

Create a Postgres instance with your provider and copy its connection string:

```
postgresql://user:password@host.provider.com:5432/dbname?sslmode=require
```

Hosted providers require SSL; the pool enables it by default. Use
`sslmode=verify-full` for strict certificate verification.

### 2. Create the Render web service

**Option A — blueprint (recommended).** This repo contains `render.yaml`. In
Render: **New → Blueprint**, point it at this repository.

**Option B — manual.** **New → Web Service**, connect the repo, then set:

| Setting | Value |
| --- | --- |
| Root directory | *(leave blank — the app is at the repo root)* |
| Runtime | **Docker** |
| Dockerfile path | `./Dockerfile` |
| Health check path | `/api/health` |
| Instance type | **Free** works, slowly, and only while somebody has it open. The cheapest paid one has the same memory, five times the processor, and does not sleep |

There is no build or start command to set: the Dockerfile defines both. It
starts the app through `server/start.sh`, which starts Node directly (not
through `npm`, which would hold about 110 MB of memory idle) and sets Node's
memory to suit the size of the server. Leave Render's own "Docker Command"
setting empty so that script is what runs. **Admin → System status → Server
memory** shows the result on the running app.

> **On the free plan** the app has a tenth of a processor and is put to sleep
> after 15 minutes with nobody using it. A full read of the three competitors
> is expected to take four to five hours (measured on a test server with those
> limits, not yet on the live app), and only runs while the app is awake — an
> open Check prices or All products page keeps it so. A check cut off by a
> restart or by sleeping carries on by itself afterwards. A paid plan does not
> sleep. See `server/bench/README.md` for how the pace was measured.
>
> Render suspends every free app in an account once their 750 hours for the
> month are used up, until the 1st, and says it may suspend one that sends a
> lot of traffic, which a full read does. A database on Render's free plan stops
> working 30 days after it is made and is deleted 14 days later, with every
> price, setting and account in it. The app stays up without one, says what is
> wrong and how to put it right, and sets a new empty one up by itself.

> **Keep the image tag and the Playwright version in step.** The tag in the
> Dockerfile must match the `playwright` version resolved in
> `package-lock.json`. If they drift, scrapes fail with
> "Executable doesn't exist at …".

The first Docker build is slow; later builds reuse cached layers.

### 3. Set environment variables

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Your external Postgres connection string |
| `APP_PASSWORD` | A long password of your choice. It makes the first Admin account, once — see [Accounts](#accounts) |
| `NODE_ENV` | `production` |
| `SCRAPER_USER_AGENT` | **Include a real contact address** — see below |

The blueprint marks `DATABASE_URL` and `APP_PASSWORD` as `sync: false`, so set
them by hand. Without `DATABASE_URL` the app starts and says it has not been
given one. `SESSION_SECRET`, from earlier versions, is no longer used.

`PORT` is injected by Render — don't set it. Do **not** set
`PLAYWRIGHT_BROWSERS_PATH`: the Docker image already points it at the right
place. Full list in `.env.example`.

> With `APP_PASSWORD` unset and nobody added yet, a server lets **nobody** in and
> says which setting is missing. On a developer's machine (`NODE_ENV` not
> `production`) it means nobody has to sign in, until there is an account.

> `SCRAPER_USER_AGENT` defaults to a placeholder contact address
> (`trading@example.com`). That is useless to a retailer wanting to reach us and
> is a plausible reason to be refused outright. Setting a real one is free and
> is the first thing to try against a bare 403.

### 4. Migrations

Migrations run **automatically on every boot**. To run them by hand, from the
service's **Shell** tab:

```bash
npm run migrate:prod --workspace server   # apply pending migrations
npm run seed --workspace server           # migrate + reload competitors/*.json
```

Adding a migration means dropping a new numbered file into `migrations/`; they
apply in filename order, each in its own transaction.

### 5. After deploying

1. Open the app **straight away** and make your own account with the app
   password. Until somebody does, anybody who knows it could be the first.
2. Add everybody else in **Admin → People**.
3. Run **Admin → Can we read each competitor?**, which is the first thing worth
   knowing about a fresh deploy.

`/api/health` answers 503 while the app is starting, then 200 with `ok`, or with
`degraded` when the database cannot be reached. It is deliberately still a 200
then: Render restarts an app whose health check fails and shows its own error
page in place of the one that says what to do.

### Accounts

Everybody signs in with their own email address and a password only they know.

- An **Admin** can do everything. Everybody else can do everything except change
  settings, delete, and manage people. `server/src/middleware/permissions.ts` is
  the whole list. It names what is allowed, so a new route that changes something
  is for Admins only until it is added there.
- **The app sends no email.** Adding somebody gives the Admin a one-time link to
  pass on, which works once and for seven days. **New link** beside their name
  makes another, for somebody who has forgotten their password.
- **`APP_PASSWORD` is not a way to sign in.** It makes the first Admin and then
  does nothing. If every Admin is locked out, change it: it works once more. The
  sign-in page has the steps. The one used before never works again, because it may
  be the password the whole team used to share.
- Accounts are in the database, so a new empty database starts again with the
  first one.

---

## Adding a competitor (config, not code)

1. Copy an existing file to `competitors/<slug>.json`.
2. Set `slug`, `displayName`, `baseUrl`, `searchUrlPattern` (must contain
   `{query}`), and the brands they stock.
3. Leave `rendering` on `auto`. It fetches over plain HTTP and starts a browser
   only for pages that need one. Pin it to `browser` if every page on the site
   needs one, so it stops paying for the failed attempt each time.
4. Leave `useJsonLd` on. Selectors are the fallback.
5. **Fill in `brands`.** An empty list means "assume they stock everything", so
   discovery opens candidates for every product in the catalogue against that
   competitor. Filling it in is the cheapest accuracy and compute win available.
6. Restart the app, or hit **Re-sync from config** on the Competitors page.
7. Verify with **Admin → Can we read each competitor?**, then tune selectors
   with **Test a product URL**.

Optional per-competitor settings: `identity` (`bot` or `browser`), `unblocker`
(`auto` or `never`), `discovery` (`sitemap` or `search`), rate limits and retry
counts.

> Re-syncing **preserves `enabled` overrides made in the Admin UI**. A
> competitor toggled off there stays off even after you set `"enabled": true` in
> the file.

### What counts as the same product

The same barcode, or the same manufacturer's reference on a page that names the
brand. Nothing else: a similar name is never stored as a match, however close,
because the likeliest wrong answer is the same model with another dial.

`server/src/matching/identifiers.ts` decides whether two identifiers agree, and
`gtin_key()` / `ref_key()` in the migrations are its SQL mirror. Brand
disagreement rejects a page outright, and so does a different barcode. The
Appendix A weights in `attributes.ts` still score a page found by the
product-by-product search, but only to explain a near miss.

---

## Scraping conduct (Spec §9)

Built in, not bolted on:

- **robots.txt is respected** and cached per origin. If it cannot be retrieved,
  the fetch is **skipped rather than assumed permitted**. A site-declared
  `Crawl-delay` overrides ours when longer. It is always evaluated against our
  own crawler identity, never a browser string.
- **Rate limited per domain** with randomised jitter and a concurrency cap, with
  a global floor beneath whatever a competitor config says: one request at a
  time per site, a second's pause after each — about a page every two seconds.
  None of the verified sites declares a `Crawl-delay`; one that did would get it.
- **Stops when refused.** Five refusals in a row end a catalogue harvest for
  that run rather than pressing on through thousands more requests.
- **Identifies itself honestly** via `SCRAPER_USER_AGENT`.
- **Public data only.** Nothing login-gated, no personal data.
- **No defeat-of-protection logic.** A refusal is recorded, diagnosed and never
  worked around.
- **Images, fonts and media are not downloaded** — they add nothing to price
  extraction and cost the competitor bandwidth.

### Failures are loud

Every failure is typed and recorded against the run:

| Kind | Meaning |
| --- | --- |
| `robots_disallowed` | robots.txt forbids it, or could not be read |
| `blocked` | The site refused us — see the block cause below |
| `not_found` | A previously-matched listing now 404s |
| `layout_changed` | Expected product-page markers are gone — selectors need review |
| `no_price_found` | Neither JSON-LD nor selectors produced a price |
| `implausible_price` | A price outside the sane range — refused rather than stored |
| `identity_mismatch` | The page now publishes a different barcode — no price stored, and the right page is looked for again |
| `pages_unavailable` | Their list of pages, or too many of the pages, could not be read — so nothing is claimed about what they sell |
| `invalid_url` | Not a usable http(s) URL |
| `timeout` / `http_error` / `navigation_failed` | Transient; retried with backoff |
| `unknown` | Unclassified — investigate rather than assume |

Prices are only ever written when extraction fully succeeds.

---

## When a site refuses us

`blocked` is recorded with a **cause**, shown per competitor in Admin → How well
each competitor can be read, and in the page tester. The remedies are unrelated, and three of the five
are free:

| Cause | What it means | What to do | Ours to fix? |
| --- | --- | --- | --- |
| `rate_limited` | We asked too fast. They will serve us | Raise `minDelayMs`, drop concurrency, spread the scan | ✅ Yes |
| `ua_or_waf` | A 403 with no challenge page — usually our identity | Set a real contact address, or the browser identity | ✅ Yes |
| `bot_challenge` | Cloudflare/DataDome/Akamai gating on *what we are* | Politeness cannot clear it — feed, or paid service | ❌ No |
| `soft_block` | A normal 200 hiding an interstitial | Not a selector problem. Compare the HTML against the page | ❌ No |
| `geo_or_legal`, `login_required` | Final | Drop the source | ❌ No |

### The optional paid backend

For a genuine gate with no licensed feed available, the app can route a blocked
request through a commercial unblocking service. **It is off unless configured**,
and configuring it is two environment variables:

```
UNBLOCKER_PROVIDER=zyte | brightdata | scrapingbee | scraperapi
UNBLOCKER_API_KEY=…
UNBLOCKER_MAX_CALLS_PER_RUN=250
```

This is a commercial and legal decision rather than a technical one and should
have sign-off, because it means paying to get past a measure a site put up
deliberately. The guards are described under
[Architecture decisions](#the-paid-backend-is-opt-in-and-cannot-run-away) and in
[`docs/competitor-verification.md`](docs/competitor-verification.md).

**The stronger route is a licensed product feed.** Several of these retailers
run affiliate programmes that publish exactly the data we are reconstructing —
see [`docs/competitor-data-sources-brief.md`](docs/competitor-data-sources-brief.md).

---

## Before going live

- [ ] **Run Admin → Can we read each competitor?** and record the results in
      `docs/competitor-verification.md`. Nothing else should be decided first.
- [ ] Fill in each verified competitor's `brands` list.
- [ ] Review each retailer's terms of use and confirm sign-off covers this
      deployment.
- [ ] Set `APP_PASSWORD`, make your own account with it straight away, and make a
      second person an Admin.
- [ ] Put a **real contact address** in `SCRAPER_USER_AGENT`.
- [ ] Enable competitors in small batches, checking hosting compute usage
      between each.
- [ ] Set alert thresholds in Admin. They default to zero, which alerts on any
      difference at all — a penny off a five-figure watch is not news.
- [ ] Agree a retention window for `price_observations` (§8) — nothing prunes it.

---

## API reference

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Whether the app is up, and whether it can reach its database |
| `GET` | `/api/auth/session` | Who is signed in, or what is needed before anybody can be |
| `POST` | `/api/auth/login` \| `/logout` \| `/password` | Sign in, sign out, change your own password |
| `POST` | `/api/auth/set-up` | Make the first Admin, or let a locked-out one in, with the app password |
| `POST` | `/api/auth/link` \| `/link/accept` | Whose one-time link this is; choose a password with it |
| `GET` \| `POST` | `/api/people` | Everybody who can use the app; add somebody (Admins) |
| `PATCH` \| `DELETE` | `/api/people/:id` | Make somebody an Admin or not; remove them (Admins) |
| `POST` | `/api/people/:id/link` | A new one-time link (Admins) |
| `GET` | `/api/people/activity` | The last 50 things deleted, changed or loaded, and full checks started, by whom (Admins) |
| `POST` | `/api/products/import-feed` | Upload a Google feed for one fascia (`?fascia=<code>`) |
| `GET` | `/api/products` \| `/:id` \| `/facets` | Catalogue browse and filter facets |
| `GET` | `/api/products/:id/history` | Observation history for one product |
| `GET` | `/api/products/:id/coverage` | Per-competitor coverage for one product |
| `POST` | `/api/products` | Add a single manual product for testing |
| `DELETE` | `/api/products/:id` \| `/api/products` | Delete a product, or the catalogue |
| `POST` | `/api/lookup` \| `/lookup/batch` | Look up one product, or a list of them |
| `GET` | `/api/lookup/:productId` \| `/lookup/batch/:id` | How a look-up or a list is getting on, and its answers |
| `GET` | `/api/lookup/batch/:id/export.xlsx` | A list's answers as an Excel file |
| `GET` | `/api/comparison` | All products; filter by site, brand, category, where it stands, search |
| `GET` | `/api/comparison/export.xlsx` | Everything the filters select, as an Excel file |
| `DELETE` | `/api/comparison/observations` \| `/product/:id` \| `/product/:id/competitor/:id` | Clear observations at three scopes |
| `GET` | `/api/matches` | Every match and the evidence for it (`?status=`, `?fascia=`). No page uses it |
| `POST` | `/api/matches/:id/confirm` \| `/reject` \| `/unflag` \| `/bulk` | Correct matches by hand |
| `POST` | `/api/matches` | Manually link a product to a competitor URL (verified on save) |
| `GET` | `/api/alerts` | Alerts (`?state=`, `?type=`) |
| `POST` | `/api/alerts/:id/acknowledge` \| `/acknowledge-all` | Acknowledge |
| `GET` \| `PUT` | `/api/alerts/settings` | Read and change alert thresholds |
| `GET` | `/api/competitors` | Configured competitors |
| `PATCH` | `/api/competitors/:slug` | Enable or disable one |
| `POST` | `/api/competitors/sync` | Reload `competitors/*.json` |
| `POST` | `/api/competitors/:slug/test-url` | Dry-run extraction on one URL; stores nothing |
| `GET` \| `POST` \| `DELETE` | `/api/competitors/:slug/logo` | Competitor logo |
| `POST` | `/api/competitors/refresh-logos` | Fetch missing logos (`?force=1` re-fetches all) |
| `POST` | `/api/runs` | Trigger a run (`mode`: `prices` \| `discover` \| `both`; scope by product, SKU list, or none) |
| `GET` | `/api/runs` \| `/:id` | Check history and per-target detail |
| `GET` | `/api/runs/progress` \| `/:id/progress` | How far a check has got, competitor by competitor |
| `GET` | `/api/runs/errors/recent` | Recent scrape failures across all runs |
| `DELETE` | `/api/runs/:id` \| `/api/runs` | Delete a run, or every finished run; prices are kept |
| `GET` | `/api/admin/status` | Read-only counts and timestamps |
| `GET` | `/api/admin/fascias` | Our sites, for the fascia selectors |
| `GET` | `/api/admin/scrape-health` | Success rate and failures per competitor (`?days=7\|30\|90`) |
| `POST` | `/api/admin/verify-competitor/:slug` | End-to-end verification of one competitor |
| `GET` | `/api/report/position` | Aggregate market position, including the promotion split (`?fascia=`) |
| `GET` | `/api/report/evidence` | Coverage, freshness and contributing competitors behind every figure (`?fascia=`) |
| `GET` | `/api/report/stock-opportunities` | Products where only an out-of-stock rival beats us (`?fascia=`) |
| `GET` | `/api/report/gaps` | Live products with no competitor price yet (`?fascia=`, `?windowDays=`) |
| `GET` | `/api/report/changes` | What changed (`?fascia=`, `?days=1\|7\|30\|90`, `?kind=`, `?competitor=`, `?brand=`, `?search=`) |
| `GET` | `/api/report/changes.xlsx` | The same changes as an Excel download |
| `GET` | `/api/admin/schedule` | Whether the nightly job is on, and how the last run went |
| `POST` | `/api/admin/run-nightly` | Run the nightly job now, without affecting the schedule |
| `GET` | `/api/admin/feed-source` | What is in the feed FTP directory, and the configured patterns |
| `POST` | `/api/admin/fetch-feeds` | Collect and import today's feeds (`?force=1` re-imports) |
| `POST` | `/api/admin/robots-check` | What each competitor's robots.txt permits |
| `POST` | `/api/admin/sitemap-check` | Survey the sitemaps each competitor declares |

---

## Feature notes

### Admin

**Configure → Admin** holds setup and housekeeping, separate from the monitoring
pages. Nothing on it changes a price.

- **System status** — what is actually in the database: catalogue and pricing
  counts, coverage per site, confirmed matches, observations, run history and
  applied migrations.
- **How well each competitor can be read** — over 7, 30 or 90 days: how much of
  what we asked actually worked, what is failing, which walls went up, and when each
  last produced a price. The percentage counts **attempts only**.
- **Alert thresholds** — how big a difference is worth raising an alert.
- **Can we read each competitor?** — the verification check. Each row expands to
  the robots and sitemap detail behind its verdict: what is disallowed, any
  crawl-delay, and what their sitemap URLs actually look like. These were two
  separate panels until the verification subsumed them.
- **Test a product URL** — dry-run extraction on one page. Reports which
  transport read it and, on a refusal, what refused us and what would get past.
- **Competitor logos** — upload, replace, remove, or fetch from the retailers.

### Everything priced is per fascia

Every page that compares prices carries an *Our site* selector, and every figure
is measured against that site's price. A product with no price at the
selected site reads as awaiting a price rather than silently borrowing another
site's. Admin reports coverage per site for the same reason: a single "priced"
figure cannot distinguish "every site has this" from "one site does".

### Competitor price age

Every competitor price is shown with how long ago it was seen — fresh under
three days, ageing after that, and marked stale past a fortnight. A price nobody
has checked in a month must not read as today's.

### Google Shopping feed

The feed each site sends to Google is the single source for **both product
content and price**. Upload one per fascia. A product sold by more than one site
keeps a price per site; the content is shared and refreshed by whichever feed
was imported last.

| Feed column | Used as |
| --- | --- |
| `id` | SKU (`internal_sku`) |
| `title` | Product name |
| `brand` | Brand |
| `gtin`, else `mpn` | EAN/MPN, when not damaged |
| `link` | Our product URL |
| `product_type` | Category |
| `price`, `sale_price` | The fascia's price; a sale only when genuinely cheaper |
| `price_visible=FALSE` | No price recorded — customers are not shown one |
| everything else | Spec attributes for matching |

**What it reports rather than hides:** identifiers destroyed by Excel (long
numbers as `7.32E+11` — in the first Goldsmiths feed this was 263 of 266 GTINs,
refused rather than stored), blank padding rows, repeated header rows, rows with
no title, and prices that could not be read.

### File formats and column names

`.csv`, `.tsv`, `.txt`, `.xlsx`, `.xlsm`, `.xltx` and `.xls` are accepted. The
format is identified from **magic bytes**, not the extension, because exports
routinely arrive as `.xls` that are really tab-separated text. A genuine Excel
97-2003 binary `.xls` is refused with a message saying to re-save — reading it
would mean adding SheetJS, pinned at 0.18.5 with unpatched advisories.

Headings are matched after stripping export decorations, so `Article Number*^`,
`Identifier[en]` and `Supercategories†` all match as written plainly. Where two
columns could serve the same field the earlier alias wins, and a populated
column beats an empty one.

### Competitor logos

Each competitor shows its mark beside its name; until a logo is fetched — and
permanently, for any retailer whose site offers no usable icon — a **monogram
badge** stands in, on a colour derived from the slug. The palette is restricted
to 190°–330° to stay clear of the red/green this app uses for dearer/cheaper: a
logo must never read as a price signal.

Logos are cached in our own database and served from our own origin rather than
hotlinked — which keeps the dashboard working without egress, and avoids sending
these retailers a request every time someone opens the page. Uploads are
identified by their bytes, not the declared MIME type, and served with
`default-src 'none'; sandbox` because an SVG is an active document.

### Deleting runs

Runs can be deleted individually or cleared in bulk. A run still in progress is
refused. Deleting removes the run and its detail rows; **price observations
survive** — they reference the run with `ON DELETE SET NULL`, so clearing noisy
runs never destroys price history.

### User guide

The app carries its own guide at **Help → User guide**
(`web/src/pages/GuidePage.tsx`): what each page is for, what the numbers mean,
and the failure modes worth knowing. It is written for whoever is running price
monitoring, not for a developer.

It ships with the behaviour it describes, so **it must be updated in the same
commit as any user-visible change** — see `CLAUDE.md`.

---

## Where the rest of the documentation lives

| File | What it holds |
| --- | --- |
| `CLAUDE.md` | Working notes for anyone changing this code: verification steps, and a long list of traps that have already cost time once |
| `docs/competitor-verification.md` | The per-competitor evidence record, the verification procedure, and the ranked routes for a competitor that genuinely blocks us |
| `docs/competitor-data-sources-brief.md` | A one-pager for the business on where competitor prices come from and the affiliate-feed route |
| `docs/plan-1…5-*.md` | Implementation plans from an earlier round. All five are delivered; kept for the reasoning behind the choices |
| `web/src/pages/GuidePage.tsx` | The in-app user guide |
| `server/bench/README.md` | How to time a catalogue read on a server the size of the live one, and what it showed |
