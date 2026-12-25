# Timing a catalogue read

How fast the app reads competitors' sites depends on the server it runs on, so
it is measured, not estimated. This folder holds what is needed to measure it
again: three stand-in retailers that replay saved product pages, and a script
that runs the app's real catalogue reading against them and reports pace,
processor time, memory, and how long the app was unable to answer anything.

Nothing here talks to the internet, and it is not part of the test suite.

## What you need

- **Saved product pages**, a few from each competitor, in a folder **outside
  this repository**. Name them `bb-1.html`, `bb-2.html` … (Beaverbrooks),
  `ej-1.html` … (Ernest Jones) and `fh-1.html` … (Fraser Hart). Fetch them the
  way the app would: check the site's robots.txt first, send the app's own
  user agent, and leave a couple of seconds between requests. A mix matters —
  watches and jewellery, something on sale, something out of stock.

  **Never commit them.** They are the retailers' pages, and at a megabyte each
  they would swamp the repository.

- **A local PostgreSQL** with the migrations applied (`npm run migrate`). The
  script adds three competitors called `bench-…` and removes them afterwards.
  Do not point it at the live database.

- **The server built** (`npm run build`). The script runs the compiled code in
  `server/dist`, which is what the server runs.

## Running it

```bash
node server/bench/standIn.mjs /path/to/saved-pages 700 &     # 700 ms per answer, like the real sites

DATABASE_URL=postgresql://…local… node server/bench/harvest.mjs
```

That shows the pace on the machine you are sitting at, which is not the pace on
the server. To hold it to what Render's free plan gives — 512 MB of memory and
a tenth of a processor — run it in the server's own image, under Docker:

```bash
docker run --rm --memory=512m --memory-swap=512m --cpus=0.1 --network=host \
  -e RENDER=true -e NODE_ENV=production -e LOG_LEVEL=warn \
  -e DATABASE_URL='postgresql://…local…?sslmode=disable' \
  -v "$PWD":"$PWD":ro -w "$PWD" \
  mcr.microsoft.com/playwright:v1.62.1-noble \
  node --max-old-space-size=179 --max-semi-space-size=32 --single-threaded-gc server/bench/harvest.mjs
```

(Use the image tag in the Dockerfile, and the flags `server/start.sh` prints
when it starts. `node_modules` must have been installed on Linux for this.)

Three minutes is enough to compare two versions; the first half minute is slow
while Node warms up, so look at `pagesEachHalfMinute` as well as the average.
Pace varies by a tenth or so from run to run. `processorMsPerPage` is the
steadier figure.

## What the figures mean

| | |
| --- | --- |
| `pagesPerMinute` | Across all three sites together |
| `whatTheSiteSaw` | Each stand-in's own count: the most requests it had at once and the shortest gap between two. This is the check that a faster app is not a ruder one — it should say 1 at once and a gap of at least a second plus the answer time |
| `processorShareUsed` | Of one processor. At 0.1 on the free plan the app is being held back by the processor; well under it, by the pauses between requests |
| `processorSecondsByThread` | `main` is the app. `engine helpers` is Node tidying memory and compiling on other threads, which a fraction of a processor has to pay for too |
| `peakMemoryMb` | Of the 512 MB. A browser, when a page needs one, comes on top |
| `appFrozenMs` | How long the app could answer nothing — no page load, no health check — while it was busy reading a page |

## What it showed on 24 and 25 December 2026

Thirty real pages (0.6 to 1.6 MB each), three minutes at a time, in the server's
own image held to 512 MB and a tenth of a processor:

| | Before | After |
| --- | --- | --- |
| Pages a minute, three sites together | 6.9 | 91 (a steady 100 after the first half minute) |
| Processor time per page | 865 ms | 56 ms |
| Longest the app was frozen | 14 seconds | 5 seconds, once, while starting up |
| Longest a health check waited | 8.4 seconds | 0.4 seconds |
| Pages lost to the app's own slowness | 2 of 22 timed out | none of 276 |
| Node's own memory at the peak | 311 MB | 337 MB |
| Idle copies of npm held in memory beside it | two, about 110 MB | none |

The pace the pauses alone allow, with answers taking 0.7 seconds, is about 105
pages a minute, so there is little left to gain on the app's side. Each stand-in
saw the same thing before and after: one request at a time, never less than 1.7
seconds apart.

The one long freeze is the first page of each site being read both the quick
and the careful way (see `extractListing`) while Node is still warming up.

Along the way, the same code was measured with and without the memory settings in
`server/start.sh`: 54 pages a minute without, 83 with. What changed is in
CLAUDE.md, under "On the free plan the app's own work, not the pause between
requests, used to set the pace of a full check".
