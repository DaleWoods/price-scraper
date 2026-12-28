import { capacity } from '../lib/capacity.js';
import { query, waitingForDatabase } from '../db/pool.js';
import type { Competitor, Product, ScrapeRun } from '../domain/types.js';
import { logger } from '../lib/logger.js';
import { env } from '../config/env.js';
import { matchFromCatalogue } from '../matching/catalogueMatch.js';
import { brandUrlPattern, pagesAtOnce } from './catalogue.js';
import { beginRunProgress, finishRunProgress, updateCompetitorProgress } from './runProgress.js';
import { discoverMatchesForProduct } from '../matching/discovery.js';
import {
  compareIdentifiers,
  type OurIdentifiers,
  type TheirIdentifiers,
} from '../matching/identifiers.js';
import { pageListAge, refreshCompetitorUrls } from '../matching/sitemapDiscovery.js';
import { raiseListingGoneAlert, resolveAlertsForPair } from '../services/alerts.js';
import { closeBrowser } from './browser.js';
import {
  harvestCatalogue,
  isProductUrl,
  PAGE_LISTED_DAYS,
  rangeRead,
  recordCatalogueFailure,
  recordCatalogueListing,
  type CatalogueHarvestResult,
} from './catalogue.js';
import { listCompetitors } from './competitorRegistry.js';
import { forgetLookedFor, recordLookedFor } from './lookedFor.js';
import { recordMissingPage, recordPageBack } from './missingPages.js';
import { ScrapeError } from './errors.js';
import { Refusals } from './refusals.js';
import { fetchAndExtract } from './fetchAndExtract.js';
import { recordPriceObservation } from './observations.js';
import { refreshOurLeadTimes } from '../services/ourLeadTime.js';
import { UnblockerBudget, isUnblockerConfigured } from './unblocker.js';

export type RunMode = 'prices' | 'discover' | 'both';

export interface StartRunOptions {
  mode?: RunMode;
  competitorId?: number | null;
  trigger?: string;
  /** Cap on products processed, mainly to keep the first manual runs short. */
  limit?: number | null;
  /**
   * Scope the run to one product.
   *
   * The testing case: you know a competitor lists a particular watch and want
   * to see whether we pick it up, without waiting on the whole catalogue. A
   * named product is also re-discovered even if it already has candidates,
   * since otherwise the run you just asked for would do nothing.
   */
  productId?: number | null;
  /**
   * Scope the run to a specific, larger set of products — an uploaded list of
   * SKUs rather than the single-product test case above. Takes the same
   * "always re-discovered, cache reused unless forceHarvest" treatment as a
   * single product; the only difference is how many products it covers.
   * Mutually exclusive with productId — pass at most one of the two.
   */
  productIds?: number[] | null;
  /**
   * Re-harvest a competitor's sitemap even when the run is already scoped
   * (productId or productIds) and URLs are cached for them. Off by default: a
   * scoped run is meant to be quick, and Beaverbrooks alone lists 15,000+
   * URLs, so re-walking the whole tree to test a handful of SKUs took minutes
   * for no benefit most of the time. Tick it when the pages you're testing
   * against are new enough that they might not be in the cache yet.
   */
  forceHarvest?: boolean;
  /**
   * False for a one-product lookup from the Check a product page. Such a run
   * may start while another is in progress — the nightly job can take hours,
   * and someone checking one watch should not wait behind it. It is small, and
   * every request still goes through the same per-site rate limiter, so two
   * runs together never ask a competitor for pages any faster.
   */
  exclusive?: boolean;
  /** The name of whoever asked for it, shown on Check history. Null when the app did. */
  startedBy?: string | null;
  /**
   * This run carries on a check of every product that a restart cut off (see
   * resumeInterruptedCheck). What was read shortly before the restart is used
   * as it stands instead of being asked for a second time.
   */
  resuming?: boolean;
}

let activeRunId: number | null = null;

/**
 * Set synchronously the moment a run is accepted, and cleared once the run row
 * exists (or the insert fails).
 *
 * `activeRunId` cannot guard this on its own: it is only known *after* the
 * INSERT that creates the run row, and awaiting that INSERT yields the event
 * loop. Two callers arriving together — a double-clicked "Run now", two open
 * tabs, a retried request — would both read `activeRunId === null`, both pass
 * the guard, and both start a run, double-scraping every competitor and racing
 * the run counters. This flag closes that window, because the check and the
 * set happen in the same tick.
 */
let runStarting = false;

/** What a run is left saying when the app stopped underneath it. */
const CUT_OFF = 'Stopped when the app restarted.';

/**
 * Mark runs the app was working on when it last stopped as stopped. A run
 * lives in this process; after a restart nothing is running it, and one left
 * saying "running" would read as working for ever.
 */
export async function markInterruptedRuns(): Promise<number> {
  const { rowCount } = await query(
    `UPDATE scrape_runs SET status = 'failed', finished_at = now(), error = coalesce(error, $1)
     WHERE status = 'running'`,
    [CUT_OFF],
  );
  return rowCount ?? 0;
}

/** The checks being worked on here. */
const working = new Set<number>();

/**
 * Mark as stopped any check that says it is running while nothing is working on it.
 *
 * It takes the database going away at the wrong moment: a check is written down
 * and the app never hears so, or one ends and that cannot be written down. Left
 * alone for the first few minutes, because while an update goes live the copy of
 * the app before it is still there, and each has checks of its own.
 */
export async function closeLeftOverRuns(): Promise<number> {
  const { rowCount } = await query(
    `UPDATE scrape_runs SET status = 'failed', finished_at = now(), error = coalesce(error, $1)
     WHERE status = 'running' AND started_at < now() - interval '5 minutes' AND id <> ALL($2::bigint[])`,
    ['Stopped when the app lost touch with its database.', [...working]],
  );
  return rowCount ?? 0;
}

/**
 * How a check of every product is recorded as having been started: by a person
 * pressing the button, by the nightly job, or by the app itself carrying on
 * with one that was cut off.
 */
const FULL_CHECK_TRIGGERS = ['full', 'scheduled', 'resumed'];

/** A check cut off longer ago than this is history: the next one starts afresh. */
const RESUME_WITHIN_HOURS = 24;

/**
 * No more than this many in that time. Each one normally gets a little
 * further than the last, but if it is the check itself that brings the app
 * down, carrying on for ever would only bring it down again for ever.
 */
const MAX_RESUMES = 12;

/** A page or price read this recently is not read again by a run that is carrying on. */
const RESUME_FRESH_HOURS = 12;

/**
 * Carry on with a check of every product that the last restart cut off.
 *
 * A first full check takes hours, and on the free hosting plan the app is
 * put to sleep whenever nobody has used it for 15 minutes, and restarted by
 * every update to it. A list picked itself up again afterwards; a check of
 * every product simply stopped, and somebody had to notice and press the
 * button again. Every page already read is kept, so carrying on costs little.
 *
 * Only the newest check counts: if one has finished since, there is nothing
 * to carry on with. Returns null when there is nothing to do.
 */
export async function resumeInterruptedCheck(): Promise<ScrapeRun | null> {
  const { rows } = await query<{
    id: number;
    status: string;
    error: string | null;
    recent: boolean;
    resumes: number;
    started_by: string | null;
  }>(
    `SELECT id, status, error, started_by,
            started_at > now() - make_interval(hours => $2) AS recent,
            (SELECT count(*)::int FROM scrape_runs
             WHERE trigger = 'resumed' AND started_at > now() - make_interval(hours => $2)) AS resumes
     FROM scrape_runs
     WHERE trigger = ANY($1::text[])
     ORDER BY id DESC LIMIT 1`,
    [FULL_CHECK_TRIGGERS, RESUME_WITHIN_HOURS],
  );
  const last = rows[0];
  if (!last || last.status !== 'failed' || last.error !== CUT_OFF || !last.recent) return null;
  if (last.resumes >= MAX_RESUMES) {
    logger.warn(
      'runner',
      `run ${last.id} was cut off by a restart, but checks have already been picked up ${last.resumes} times ` +
        `in ${RESUME_WITHIN_HOURS} hours; not carrying on again by itself`,
    );
    return null;
  }
  // Somebody, or the nightly job, got there first.
  if (activeRunId !== null || runStarting) return null;
  logger.info('runner', `run ${last.id} was cut off by a restart; carrying on with it`);
  return await startRun({ mode: 'both', trigger: 'resumed', resuming: true, startedBy: last.started_by });
}

/** True while any run, a full check or a single product's, is still working, or waiting for its database to. */
export function isAnyRunInFlight(): boolean {
  return runStarting || working.size > 0;
}

/** Whether this check is being worked on here, whatever the database says of it. */
export function isRunInFlight(runId: number): boolean {
  return working.has(runId);
}

export function getActiveRunId(): number | null {
  return activeRunId;
}

interface MatchRow {
  match_id: number;
  product_id: number;
  competitor_id: number;
  competitor_url: string;
  internal_sku: string;
  /** Ours, for re-checking the page is still the product we matched. */
  ean_mpn: string | null;
  gtin: string | null;
  mpn: string | null;
  /** Their page said what it was and gave no price, the last time it was read. */
  shows_no_price: boolean;
  /** Their page was not there, the last time it was asked for. */
  was_missing: boolean;
}

/**
 * Has this page stopped being the product we matched?
 *
 * Only an *explicit disagreement between two barcodes* counts. A page that
 * publishes no identifier tells us nothing, and treating silence as a mismatch
 * would flag most of the web; a product of ours with no barcode cannot be
 * checked either way. A differing reference does not count either: several
 * retailers publish their own stock code where the manufacturer's reference
 * belongs, and flagging those would flag every match they have. The check is
 * for catching a URL that now serves a different product, not for demanding
 * identifiers nobody publishes.
 *
 * Each side may be given as the older single value or as its separate parts.
 */
export function identityMismatch(
  ours: string | null | OurIdentifiers,
  theirs: string | null | undefined | TheirIdentifiers,
): { mismatched: boolean; ours: string; theirs: string } {
  const ourSide: OurIdentifiers = typeof ours === 'string' || ours == null ? { eanMpn: ours } : ours;
  const theirSide: TheirIdentifiers =
    typeof theirs === 'string' || theirs == null ? { ean: theirs } : theirs;

  const verdict = compareIdentifiers(ourSide, theirSide);
  if (verdict.verdict === 'conflict') {
    return { mismatched: true, ours: verdict.ours, theirs: verdict.theirs };
  }
  return { mismatched: false, ours: '', theirs: '' };
}

/**
 * Was the request for a product's page sent on to a page that is not one?
 *
 * Not every shop answers "not found" for a product it has taken down: some send
 * the visitor to a category, or the home page. That is the same news, and a
 * price on the page they are sent to is some other product's, unless the page
 * says it is this very one. Being sent to another product page is ordinary
 * (Fraser Hart does it when a product is renamed) and is judged by what that
 * page says it is.
 */
function sentElsewhere(
  competitor: Competitor,
  match: MatchRow,
  finalUrl: string | undefined,
  published: TheirIdentifiers,
): ScrapeError | null {
  if (finalUrl == null || !isProductUrl(competitor, match.competitor_url)) return null;
  if (isProductUrl(competitor, finalUrl) || isProductUrl(competitor, finalUrl.replace(/[?#].*$/, ''))) return null;
  const ours = { gtin: match.gtin, mpn: match.mpn, eanMpn: match.ean_mpn };
  if (compareIdentifiers(ours, published).verdict === 'match') return null;
  return new ScrapeError(
    'not_found',
    `Their page for this product now leads to ${finalUrl}, which is not a product page.`,
    { url: match.competitor_url, retryable: false },
  );
}

/**
 * Manual "run now" trigger (MVP — no scheduler yet).
 *
 * Returns as soon as the run row exists; the scrape itself continues in the
 * background and its progress is readable from scrape_runs / scrape_run_items.
 */
/** Runs executing now, exclusive or not; the browser is freed only when none are. */
let runsInFlight = 0;

export async function startRun(options: StartRunOptions = {}): Promise<ScrapeRun> {
  if (options.exclusive === false) return await startLookupRun(options);
  if (activeRunId !== null || runStarting) {
    // The id is only available once the row exists, so a caller that loses the
    // race by a few milliseconds is told a run is in progress without one.
    const which = activeRunId !== null ? ` (check #${activeRunId})` : '';
    throw new Error(`A check is already in progress${which}. Wait for it to finish.`);
  }
  runStarting = true;

  try {
    const mode = options.mode ?? 'both';
    // Normalise the two scoping options into one list, so everything past this
    // point only has to reason about "a set of product ids, or none". A single
    // product still gets its own product_id column (existing single-product
    // test UI reads that); a list of several gets product_count instead, since
    // there is no one product to point a foreign key at.
    const productIds =
      options.productIds && options.productIds.length > 0
        ? options.productIds
        : options.productId != null
          ? [options.productId]
          : null;
    const singleProductId = productIds && productIds.length === 1 ? productIds[0] : null;
    const productCount = productIds && productIds.length > 1 ? productIds.length : null;

    const { rows } = await query<ScrapeRun>(
      `INSERT INTO scrape_runs (trigger, status, competitor_id, product_id, product_count, started_by)
       VALUES ($1, 'running', $2, $3, $4, $5)
       RETURNING *`,
      [
        options.trigger ?? 'manual',
        options.competitorId ?? null,
        singleProductId,
        productCount,
        options.startedBy ?? null,
      ],
    );

    const run = rows[0];
    if (!run) throw new Error('Failed to create scrape run');
    activeRunId = run.id;

    // Deliberately not awaited: the HTTP caller gets the run id immediately.
    void inBackground(run.id, () => executeRun(run.id, mode, productIds, options)).finally(() => {
      activeRunId = null;
    });

    return run;
  } finally {
    // By here `activeRunId` is set (or the insert threw and no run exists), so
    // the reservation has done its job either way.
    runStarting = false;
  }
}

/** A non-exclusive run: see StartRunOptions.exclusive. */
async function startLookupRun(options: StartRunOptions): Promise<ScrapeRun> {
  const productIds =
    options.productIds && options.productIds.length > 0
      ? options.productIds
      : options.productId != null
        ? [options.productId]
        : null;
  // Any length of named list may run alongside another run. A long one reads
  // catalogues like the nightly job does, but every request still passes the
  // same per-site rate limiter, so two runs together never ask a competitor
  // for pages any faster than one would.
  if (!productIds) {
    throw new Error('Only named products can be checked alongside another run.');
  }
  const { rows } = await query<ScrapeRun>(
    `INSERT INTO scrape_runs (trigger, status, competitor_id, product_id, product_count, started_by)
     VALUES ($1, 'running', $2, $3, $4, $5)
     RETURNING *`,
    [
      options.trigger ?? 'lookup',
      options.competitorId ?? null,
      productIds.length === 1 ? productIds[0] : null,
      productIds.length > 1 ? productIds.length : null,
      options.startedBy ?? null,
    ],
  );
  const run = rows[0]!;
  void inBackground(run.id, () => executeRun(run.id, options.mode ?? 'both', productIds, options));
  return run;
}

/**
 * Do a run's work, and write it down if it fails. If the database goes away
 * part-way the run waits for it and carries on: one that failed because of it
 * could not even be recorded as having failed, and said "running" for ever.
 */
async function inBackground(runId: number, work: () => Promise<void>): Promise<void> {
  working.add(runId);
  await waitingForDatabase(async () => {
    try {
      await work();
    } catch (err) {
      logger.error('runner', `run ${runId} failed: ${(err as Error).message}`, err);
      await query(`UPDATE scrape_runs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [
        runId,
        (err as Error).message,
      ]);
    }
  }).catch((err) => logger.error('runner', `run ${runId} could not be marked as failed: ${(err as Error).message}`));
  working.delete(runId);
}

async function executeRun(
  runId: number,
  mode: RunMode,
  productIds: number[] | null,
  options: StartRunOptions,
): Promise<void> {
  const all = await listCompetitors(true);
  const competitors = options.competitorId
    ? all.filter((competitor) => competitor.id === options.competitorId)
    : all;

  // A list: our own lead times are read from our pages while the competitors
  // are being checked, so both sides of the comparison fill in together.
  if (productIds != null && productIds.length > 0) void refreshOurLeadTimes(productIds);

  if (competitors.length === 0) {
    await query(
      `UPDATE scrape_runs
       SET status = 'completed', finished_at = now(),
           error = 'No enabled competitors — nothing to scrape.'
       WHERE id = $1`,
      [runId],
    );
    return;
  }

  // A check of every product, or of a list, is shown with a progress bar per
  // competitor. A single product's check answers in a minute and needs none.
  if (!productIds) beginRunProgress(runId, competitors, 'full');
  else if (productIds.length > 1) beginRunProgress(runId, competitors, 'list');
  let failed = true;

  runsInFlight += 1;
  try {
    // Competitors are independent of each other — nothing about scanning
    // Beaverbrooks depends on Ernest Jones having finished — so they run
    // concurrently rather than one after another. Each competitor's own
    // requests stay sequential and rate-limited exactly as before; this only
    // overlaps *different* competitors' waits with each other, which is where
    // almost all of a run's wall-clock time was going. Bounded rather than
    // unbounded: Playwright's Chromium is real memory and CPU per concurrent
    // page, and letting every enabled competitor render at once on a small
    // deployment is exactly what starved the process enough to fail its own
    // health check once already (see CLAUDE.md).
    // One allowance for the whole run, shared across competitors. Per
    // competitor it would multiply by however many are enabled, which is
    // exactly the number nobody thinks about when setting a ceiling.
    const unblockerBudget = new UnblockerBudget();
    // Carrying on after a restart: what was read shortly before it still stands.
    const freshSince = options.resuming ? new Date(Date.now() - RESUME_FRESH_HOURS * 3_600_000) : null;
    const barcodesBefore = productIds ? await barcodesOf(productIds) : new Map<number, string | null>();

    const results = await mapWithConcurrency(competitors, COMPETITOR_CONCURRENCY, async (competitor) => {
      const since = new Date();
      const result = await runCompetitor(
        runId,
        competitor,
        mode,
        options.limit ?? null,
        productIds,
        options.forceHarvest,
        unblockerBudget,
        freshSince,
      );
      // As each competitor finishes, rather than at the end: what one of them
      // has settled stands even if the app is restarted during the next.
      if (result.lookedThrough) await recordLookedFor({ runId, competitorId: competitor.id, productIds, since });
      return result;
    });

    if (isUnblockerConfigured() && unblockerBudget.spent > 0) {
      logger.info(
        'runner',
        `run ${runId} used ${unblockerBudget.spent} paid unblocking call(s)` +
          `${unblockerBudget.exhausted ? ' and hit the per-run ceiling' : ''}`,
      );
    }

    // A product checked by its reference can pick up a barcode along the way,
    // from a retailer that publishes both (see adoptBarcode). Competitors that
    // publish only a barcode — Ernest Jones, H.Samuel — have already been
    // checked without it by then, so they are checked once more with it.
    if (productIds && productIds.length <= SCOPED_SEARCH_MAX) {
      const answering = competitors.filter((_, index) => !results[index]!.refused);
      const retry = await competitorsWorthRetrying(answering, productIds, barcodesBefore);
      if (retry.length > 0) {
        logger.info(
          'runner',
          `run ${runId}: barcode learned during the run; checking ${retry.map((c) => c.slug).join(', ')} again`,
        );
        results.push(
          ...(await mapWithConcurrency(retry, COMPETITOR_CONCURRENCY, async (competitor) => {
            const since = new Date();
            const result = await runCompetitor(runId, competitor, mode, null, productIds, false, unblockerBudget);
            if (result.lookedThrough) await recordLookedFor({ runId, competitorId: competitor.id, productIds, since });
            return result;
          })),
        );
      }
    }

    let ok = 0;
    let errored = 0;
    let skipped = 0;
    for (const result of results) {
      ok += result.ok;
      errored += result.errored;
      skipped += result.skipped;
    }

    await query(
      `UPDATE scrape_runs
       SET status = 'completed', finished_at = now(),
           ok_count = $2, error_count = $3, skipped_count = $4
       WHERE id = $1`,
      [runId, ok, errored, skipped],
    );
    logger.info('runner', `run ${runId} completed: ${ok} ok, ${errored} error, ${skipped} skipped`);
    failed = false;

    // A full check: our lead time for every product a competitor also sells.
    if (productIds == null && !options.competitorId) void refreshOurLeadTimes(null);
  } finally {
    finishRunProgress(runId, failed);
    runsInFlight -= 1;
    // Free the Chromium process once nothing is using it. Another run may
    // still be in flight — a lookup during the nightly job — and closing the
    // browser under it would fail every page it had open.
    if (runsInFlight === 0) await closeBrowser();
  }
}

async function barcodesOf(productIds: number[]): Promise<Map<number, string | null>> {
  const { rows } = await query<{ id: number; gtin: string | null }>(
    'SELECT id, gtin FROM products WHERE id = ANY($1::bigint[])',
    [productIds],
  );
  return new Map(rows.map((row) => [Number(row.id), row.gtin]));
}

/** Competitors with no confirmed match for a product that gained a barcode during this run. */
async function competitorsWorthRetrying(
  competitors: Competitor[],
  productIds: number[],
  before: Map<number, string | null>,
): Promise<Competitor[]> {
  const after = await barcodesOf(productIds);
  const gained = productIds.filter((id) => !before.get(id) && after.get(id));
  if (gained.length === 0) return [];
  const { rows } = await query<{ competitor_id: number }>(
    `SELECT DISTINCT competitor_id FROM product_matches
     WHERE product_id = ANY($1::bigint[]) AND status = 'confirmed'`,
    [gained],
  );
  const matched = new Set(rows.map((row) => Number(row.competitor_id)));
  return competitors.filter((competitor) => !matched.has(Number(competitor.id)));
}

/**
 * The longest named list still searched for product by product.
 *
 * The per-product search opens up to three guessed pages per product per
 * competitor: fine for checking a handful, ruinous for an uploaded list of
 * thousands (2,500 products at five competitors is up to 37,500 page loads,
 * against about 34,000 to read all five catalogues outright — once). Above
 * this, a scoped run reads catalogues like a full run and matches only the
 * named products against them.
 */
const SCOPED_SEARCH_MAX = 500;

/**
 * How many competitors run concurrently within one scrape run.
 *
 * Every enabled one on a server with the memory for it, three on a small one
 * (see lib/capacity.ts). Each competitor is a different website, read one page at
 * a time with its own pause between pages, so reading all of them at once adds
 * nothing to any one retailer's load. It only stops some of them waiting
 * hours for a turn. Pages are read over plain HTTP almost everywhere; the
 * browser, when a page does need it, has its own much tighter limit in
 * fetcher.ts, so this is mostly waiting, and waiting on twelve sites costs the
 * same as waiting on one.
 */
const COMPETITOR_CONCURRENCY = capacity.competitorsAtOnce;

/** Run every array item through fn, never more than `limit` in flight at once. */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;

  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]!);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** One competitor's full contribution to a run: discovery, then prices. */
async function runCompetitor(
  runId: number,
  competitor: Competitor,
  mode: RunMode,
  limit: number | null,
  productIds: number[] | null,
  forceHarvest: boolean | undefined,
  unblockerBudget: UnblockerBudget,
  /** Set when carrying on after a restart: what was read since then is not read again. */
  freshSince: Date | null = null,
): Promise<{
  ok: number;
  errored: number;
  skipped: number;
  /** Its whole range has been looked through, so what was not found there is not sold there. */
  lookedThrough: boolean;
  /** They turned away request after request, so nothing more was asked of them. */
  refused: boolean;
}> {
  let ok = 0;
  let errored = 0;
  let skipped = 0;
  // A short list is searched for product by product, and each that could not
  // be looked for is recorded as an error of its own. A check of prices alone
  // looks for nothing, and one somebody capped may stop before the end.
  let lookedThrough = mode !== 'prices' && limit == null;
  // Shared by everything below that asks them for a page.
  const refusals = new Refusals();
  /** Matches whose page has had its say in this check, and is not asked again. */
  const answered = new Set<number>();
  const runStartedAt = new Date();

  // The price of everything already matched here is re-read first. That is the
  // answer people come back for in the morning — has anyone changed a price
  // overnight — and it takes minutes, where reading the catalogue for new
  // products can take hours. Done first, it is done even if the night's
  // reading is cut short by the time limit or a restart. Anything the
  // catalogue reading then finds new is priced from the page it reads, and the
  // pass at the end picks up whatever is left. A list goes the same way: the
  // products on it that are known here are answered before the rest are looked
  // for.
  if (mode === 'prices' || mode === 'both') {
    updateCompetitorProgress(runId, competitor.slug, { stage: 'repricing' });
    const known = await scrapeConfirmedMatches(
      runId,
      runStartedAt,
      competitor,
      limit,
      productIds,
      unblockerBudget,
      refusals,
      answered,
      (done, total) =>
        updateCompetitorProgress(runId, competitor.slug, { pricesChecked: done, pricesTotal: total }),
      freshSince,
    );
    ok += known.ok;
    errored += known.errored;
  }

  // Discovery first, then prices. A match auto-confirmed by this run is then
  // priced by this run, so one scan answers "is it listed there, and for how
  // much" — which is the whole question. The other order left a freshly
  // matched product showing no competitor price until someone ran the scan a
  // second time.
  if (mode === 'discover' || mode === 'both') {
    // Sitemap discovery searches a cached index of the competitor's URLs.
    // Harvested once per run rather than per product: it is the same
    // sitemap every time, and re-walking it thousands of times would be
    // both slow and rude.
    //
    // A run scoped to a named set of products (one, or an uploaded list) is a
    // targeted check, not a catalogue-wide sweep, so it reuses the list it
    // already holds rather than re-harvesting — a large competitor's full
    // tree can run to tens of thousands of URLs and take minutes to walk,
    // which turns "check these products" into a wait that looks like the app
    // has hung. Only for a week, though: pages not seen for a fortnight are
    // left out as no longer listed, so going by an old list for ever would
    // end in reading nothing and finding nothing. A full run (no products
    // named) always harvests fresh.
    let unlisted: string | null = null;
    if ((competitor.config?.discovery ?? 'sitemap') === 'sitemap') {
      const age = await pageListAge(competitor.id);
      if (productIds != null && !forceHarvest && age != null && age < PAGE_LIST_REUSED_DAYS) {
        logger.info(
          'runner',
          `[${competitor.slug}] scoped run (${productIds.length} product(s)) — using the list of ` +
            `their pages read ${age.toFixed(1)} day(s) ago rather than re-harvesting the sitemap`,
        );
      } else {
        const refresh = await refreshCompetitorUrls(competitor);
        if (refresh.error) {
          if (age == null || age >= PAGE_LISTED_DAYS) {
            unlisted = refresh.error;
            updateCompetitorProgress(runId, competitor.slug, {
              note: 'The list of their pages could not be read, so nothing new could be looked for.',
            });
          }
          logger.warn(
            'runner',
            `[${competitor.slug}] sitemap unavailable (${refresh.error}); ` +
              (unlisted ? 'no recent list of their pages is held' : `falling back on the list read ${age?.toFixed(1)} day(s) ago`),
          );
        }
      }
    }

    // A full run reads the competitor's catalogue: every product page not yet
    // read, plus the slice due a re-read. So does a run over a long uploaded
    // list — for a few hundred products, reading the catalogue is far cheaper
    // than guessing pages product by product. A run over a handful of named
    // products does not: it is meant to answer quickly, from what is held.
    const smallList = productIds != null && productIds.length <= SCOPED_SEARCH_MAX;
    if (!smallList) {
      const harvest = await harvestCatalogue(competitor, {
        runId,
        maxPages: limit,
        deadline: Date.now() + env.catalogueHarvestMinutes * 60_000,
        refusals,
        onQueue: (pages) =>
          updateCompetitorProgress(runId, competitor.slug, {
            stage: 'reading',
            pagesTotal: pages,
            pagesRead: 0,
            readingSince: new Date().toISOString(),
          }),
        onMore: (pages) =>
          updateCompetitorProgress(runId, competitor.slug, (entry) => {
            entry.pagesTotal += pages;
          }),
        // Counters move as pages are read, so a harvest of several thousand
        // pages shows progress rather than a run that looks stuck for hours.
        // A page that is not a product, or has gone, was still read without
        // trouble: only what was never asked for counts as skipped, which the
        // page calls "Not tried".
        onPage: async (status) => {
          const column = status === 'error' ? 'error_count' : 'ok_count';
          if (status === 'error') errored += 1;
          else ok += 1;
          updateCompetitorProgress(runId, competitor.slug, (entry) => {
            entry.pagesRead += 1;
          });
          await query(`UPDATE scrape_runs SET ${column} = ${column} + 1 WHERE id = $1`, [runId]);
        },
      });

      lookedThrough = unlisted == null && (await rangeRead(competitor)).complete;

      if (harvest.stopped === 'deadline' || harvest.stopped === 'blocked') {
        updateCompetitorProgress(runId, competitor.slug, {
          note:
            harvest.stopped === 'blocked'
              ? 'The site started turning requests away, so reading stopped early.'
              : `Stopped at the time limit; ${harvest.remaining} page(s) left for the next check.`,
        });
      }

      if (harvest.attempted > 0 || harvest.stopped) {
        const blocked = harvest.stopped === 'blocked';
        await recordRunItem(runId, {
          competitorId: competitor.id,
          status: blocked ? 'error' : 'ok',
          errorKind: blocked ? 'blocked' : null,
          error:
            `Read ${harvest.attempted} of their pages: ${whatWasRead(harvest)}.` +
            (harvest.remaining > 0 ? ` ${harvest.remaining} still to read next time.` : '') +
            (harvest.detail ? ` ${harvest.detail}` : ''),
        });
        if (blocked) errored += 1;
        else ok += 1;
      }
    }

    // Match against the catalogue we hold — a database lookup, no requests.
    // On a full run a new match is priced from the page just read, so the
    // price pass below does not fetch the same page a second time.
    updateCompetitorProgress(runId, competitor.slug, { stage: 'matching' });
    const matched = await matchFromCatalogue(competitor, {
      runId,
      productIds,
      priceIfReadSince: smallList ? null : (freshSince ?? runStartedAt),
    });
    updateCompetitorProgress(runId, competitor.slug, (entry) => {
      entry.matched += matched.byIdentifier;
      entry.priced += matched.priced;
    });
    if (matched.byIdentifier > 0) {
      await recordRunItem(runId, {
        competitorId: competitor.id,
        status: 'ok',
        error:
          `Found ${matched.byIdentifier} more of our products on the pages read, by barcode or reference. ` +
          `Priced from the page already read: ${matched.priced}.`,
      });
      ok += 1;
    }

    // The older route — guess which of their URLs might be the product, open
    // the likeliest few — is kept for runs scoped to named products, where the
    // catalogue may not have been read yet and an answer is wanted now. A full
    // run does not need it: the harvest above reads those same pages, all of
    // them, and matches on what they say rather than on their address.
    if (smallList && productIds != null) {
      // Only what this competitor has no confirmed match for: a product
      // matched here before is priced below, not searched for again.
      const { rows: settledRows } = await query<{ product_id: number }>(
        `SELECT product_id FROM product_matches
         WHERE competitor_id = $1 AND status = 'confirmed' AND product_id = ANY($2::bigint[])`,
        [competitor.id, productIds],
      );
      const settled = new Set(settledRows.map((row) => Number(row.product_id)));
      let remaining = productIds.filter((id) => !settled.has(id));

      if (unlisted != null && remaining.length > 0) {
        // Without a list of their pages there is nowhere to look, which is not
        // the same as having looked and not found it.
        await recordNotLookedFor(runId, competitor.id, remaining, {
          status: 'error',
          kind: 'pages_unavailable',
          why: `The list of ${competitor.display_name}'s pages could not be read (${unlisted}).`,
        });
        errored += remaining.length;
        remaining = [];
      }

      // A list is answered brand by brand: every page this competitor has for
      // a brand on the list is read, then matched exactly by barcode or
      // reference. Opening the few pages whose address resembles a product's
      // name — the search below — misses a product the competitor names
      // differently; reading the brand cannot. A brand's pages are read once
      // and kept, so the next list with that brand is answered at once.
      if (remaining.length >= BRAND_READ_MIN) {
        const read = await readBrandsFor(runId, competitor, remaining, runStartedAt, refusals);
        ok += read.ok;
        errored += read.errored;
        skipped += read.skipped;
        remaining = read.unanswered;
      }

      if (remaining.length > 0) {
        updateCompetitorProgress(runId, competitor.slug, {
          stage: 'searching',
          pagesRead: 0,
          pagesTotal: remaining.length,
          readingSince: new Date().toISOString(),
        });
        const result = await discoverUnmatchedProducts(runId, competitor, limit, remaining, refusals, (found) =>
          updateCompetitorProgress(runId, competitor.slug, (entry) => {
            entry.pagesRead += 1;
            if (found) entry.matched += 1;
          }),
        );
        ok += result.ok;
        errored += result.errored;
        skipped += result.skipped;
      }
    }
  }

  if (mode === 'prices' || mode === 'both') {
    updateCompetitorProgress(runId, competitor.slug, { stage: 'pricing' });
    const result = await scrapeConfirmedMatches(
      runId,
      runStartedAt,
      competitor,
      limit == null ? null : Math.max(0, limit - answered.size),
      productIds,
      unblockerBudget,
      refusals,
      answered,
      undefined,
      freshSince,
    );
    ok += result.ok;
    errored += result.errored;
    if (refusals.stopped && result.unasked > 0) {
      // The prices already held stay as they were, with the date they were seen.
      updateCompetitorProgress(runId, competitor.slug, {
        note: 'The site started turning requests away, so some prices were not read again.',
      });
      await recordRunItem(runId, {
        competitorId: competitor.id,
        status: 'error',
        errorKind: 'blocked',
        error:
          `${competitor.display_name} was turning requests away, so nothing more was asked of them in this check. ` +
          `Prices not read again: ${result.unasked}.`,
      });
      errored += 1;
    }
  }

  updateCompetitorProgress(runId, competitor.slug, { stage: 'done' });
  return { ok, errored, skipped, lookedThrough, refused: refusals.stopped };
}

/** "25 products (1 showing no price), 1 not a product": what there was some of, and no noughts. */
function whatWasRead(harvest: CatalogueHarvestResult): string {
  const products = `${harvest.products} product${harvest.products === 1 ? '' : 's'}`;
  return [
    harvest.unpriced > 0 ? `${products} (${harvest.unpriced} showing no price)` : products,
    ...(harvest.notProducts > 0 ? [`${harvest.notProducts} not a product`] : []),
    ...(harvest.gone > 0 ? [`${harvest.gone} no longer there`] : []),
    ...(harvest.errors > 0 ? [`${harvest.errors} that could not be read`] : []),
  ].join(', ');
}

/** How long a check of a few products goes by the list of a competitor's pages already held. */
const PAGE_LIST_REUSED_DAYS = 7;

/**
 * Say of each of these products that it was not looked for at this competitor,
 * and why. What is left unsaid reads as "not sold here".
 *
 * `error` when we asked and it failed; `skipped` when we did not ask, so that
 * the success rate on Admin counts only what was tried.
 */
async function recordNotLookedFor(
  runId: number,
  competitorId: number,
  productIds: number[],
  reason: { status: 'error' | 'skipped'; kind: string; why: string },
): Promise<void> {
  if (productIds.length === 0) return;
  await query(
    `INSERT INTO scrape_run_items (run_id, product_id, competitor_id, status, error_kind, error)
     SELECT $1, id, $2, $4, $5, $6 FROM unnest($3::bigint[]) AS id`,
    [runId, competitorId, productIds, reason.status, reason.kind, reason.why],
  );
  const column = reason.status === 'error' ? 'error_count' : 'skipped_count';
  await query(`UPDATE scrape_runs SET ${column} = ${column} + $2 WHERE id = $1`, [runId, productIds.length]);
}

/** A list this long or longer is answered by reading its brands' pages. */
const BRAND_READ_MIN = 5;

/**
 * Read every page a competitor has for the brands of these products, matching
 * each brand as soon as its pages are in. Returns the products left
 * unanswered: those with no usable brand, and those whose brand could not be
 * read through before time ran out — the address search is their fallback. A
 * product whose brand was read through and still has no match is answered: the
 * competitor does not list it.
 *
 * Where the site began refusing there is no fallback, only asking them for
 * more; and where too many of a brand's pages would not open, the product may
 * be on one of them. Both are recorded as not having been looked for.
 */
async function readBrandsFor(
  runId: number,
  competitor: Competitor,
  productIds: number[],
  runStartedAt: Date,
  refusals: Refusals,
): Promise<{ ok: number; errored: number; skipped: number; unanswered: number[] }> {
  const { rows } = await query<{ id: number; brand: string | null }>(
    'SELECT id, brand FROM products WHERE id = ANY($1::bigint[])',
    [productIds],
  );
  const byBrand = new Map<string, { pattern: RegExp; ids: number[] }>();
  const unanswered: number[] = [];
  for (const row of rows) {
    const pattern = brandUrlPattern(row.brand);
    if (!pattern) {
      unanswered.push(Number(row.id));
      continue;
    }
    const entry = byBrand.get(pattern.source) ?? { pattern, ids: [] };
    entry.ids.push(Number(row.id));
    byBrand.set(pattern.source, entry);
  }
  // The brands with the most products on the list first.
  const brands = [...byBrand.values()].sort((a, b) => b.ids.length - a.ids.length);

  let ok = 0;
  let errored = 0;
  let skipped = 0;
  let stopped = false;
  const refused: number[] = [];
  const deadline = Date.now() + env.catalogueHarvestMinutes * 60_000;
  updateCompetitorProgress(runId, competitor.slug, {
    stage: 'reading',
    pagesRead: 0,
    pagesTotal: 0,
    readingSince: new Date().toISOString(),
  });

  for (const brand of brands) {
    if (stopped) {
      (refusals.stopped ? refused : unanswered).push(...brand.ids);
      continue;
    }
    const addPages = (pages: number) =>
      updateCompetitorProgress(runId, competitor.slug, (entry) => {
        entry.pagesTotal += pages;
      });
    const harvest = await harvestCatalogue(competitor, {
      runId,
      only: brand.pattern,
      unreadOnly: true,
      deadline,
      refusals,
      onQueue: addPages,
      onMore: addPages,
      onPage: (status) => {
        if (status === 'error') errored += 1;
        else ok += 1;
        updateCompetitorProgress(runId, competitor.slug, (entry) => {
          entry.pagesRead += 1;
        });
      },
    });
    // Whatever was read is matched, complete or not.
    const matched = await matchFromCatalogue(competitor, {
      runId,
      productIds: brand.ids,
      priceIfReadSince: runStartedAt,
    });
    updateCompetitorProgress(runId, competitor.slug, (entry) => {
      entry.matched += matched.byIdentifier;
      entry.priced += matched.priced;
    });
    const found = new Set(matched.matchedProductIds);
    const notFound = brand.ids.filter((id) => !found.has(id));
    if (harvest.stopped === 'deadline' || harvest.stopped === 'blocked') {
      stopped = true;
      (harvest.stopped === 'blocked' ? refused : unanswered).push(...notFound);
      updateCompetitorProgress(runId, competitor.slug, {
        note:
          harvest.stopped === 'blocked'
            ? 'The site started turning requests away, so reading stopped early.'
            : 'Stopped at the time limit; the rest is read on the next check.',
      });
      continue;
    }
    if (notFound.length === 0) continue;
    const range = await rangeRead(competitor, brand.pattern);
    if (!range.complete) {
      await recordNotLookedFor(runId, competitor.id, notFound, {
        status: 'error',
        kind: 'pages_unavailable',
        why: `${range.missing} of ${competitor.display_name}'s ${range.pages} pages for this brand could not be opened, and it may be on one of them.`,
      });
      errored += notFound.length;
    }
  }
  await recordNotLookedFor(runId, competitor.id, refused, {
    status: 'skipped',
    kind: 'blocked',
    why: `${competitor.display_name} was turning requests away, so this product was not asked about.`,
  });
  skipped += refused.length;
  return { ok, errored, skipped, unanswered };
}

/** Scrape the stored URL of every confirmed match (Spec §5.4 — direct-URL path). */
/**
 * Re-read the price for every confirmed match.
 *
 * This is the only path that may spend on the paid unblocking backend, and
 * deliberately so: a confirmed match is a page we already know is the right
 * product, so an unblocked fetch of it buys a price we actually want.
 * Discovery, by contrast, opens candidates that are still guesses — several
 * per product, most of which are rejected — so paying to unblock one would be
 * paying for a maybe. It is given no budget and therefore never reaches the
 * paid path at all.
 */
async function scrapeConfirmedMatches(
  runId: number,
  runStartedAt: Date,
  competitor: Competitor,
  limit: number | null,
  productIds: number[] | null,
  unblockerBudget: UnblockerBudget,
  refusals: Refusals,
  /**
   * Matches already dealt with in this check. Added to here with everything but
   * a failure that may pass, such as a page that was slow: those are asked for
   * once more by the pass at the end. A page that has gone, or a refusal, is an
   * answer, and used to be asked for twice in every check of everything.
   */
  answered: Set<number>,
  onProgress?: (done: number, total: number) => void,
  /** Leave out matches already priced since then, by whatever run (see StartRunOptions.resuming). */
  freshSince: Date | null = null,
): Promise<{ ok: number; errored: number; unasked: number }> {
  const { rows: matches } = await query<MatchRow>(
    `SELECT m.id AS match_id, m.product_id, m.competitor_id, m.competitor_url,
            p.internal_sku, p.ean_mpn, p.gtin, p.mpn, (unpriced.url IS NOT NULL) AS shows_no_price,
            (m.missing_since IS NOT NULL) AS was_missing
     FROM product_matches m
     JOIN products p ON p.id = m.product_id
     LEFT JOIN competitor_products unpriced
       ON unpriced.competitor_id = m.competitor_id AND unpriced.url = m.competitor_url
      AND unpriced.status = 'ok' AND unpriced.price IS NULL
     -- A delisted product is no longer sold by us, so re-checking a
     -- competitor's price for it would only add noise.
     WHERE m.competitor_id = $1 AND m.status = 'confirmed' AND p.delisted_at IS NULL
       -- A match already flagged as pointing at the wrong product is skipped
       -- until someone resolves it, rather than failing identically every
       -- night and burying the real errors.
       AND m.flagged_at IS NULL
       AND ($2::bigint[] IS NULL OR m.product_id = ANY($2::bigint[]))
       -- Already priced by this run, from the catalogue page read moments ago.
       -- Fetching it again would be a second request for the same answer.
       AND NOT EXISTS (
         SELECT 1 FROM price_observations po
         WHERE po.match_id = m.id AND po.scrape_run_id = $3
       )
       -- Or read by this check, and showing no price.
       AND (unpriced.url IS NULL OR unpriced.fetched_at < $5)
       AND NOT (m.id = ANY($6::bigint[]))
       -- Or, when carrying on after a restart, priced shortly before it.
       AND ($4::timestamptz IS NULL OR NOT EXISTS (
         SELECT 1 FROM price_observations po
         WHERE po.product_id = m.product_id AND po.competitor_id = m.competitor_id
           AND po.match_id = m.id AND po.observed_at >= $4
       ))
     ORDER BY m.id
     ${limit != null ? 'LIMIT ' + Number(limit) : ''}`,
    [competitor.id, productIds, runId, freshSince, runStartedAt, [...answered]],
  );

  let ok = 0;
  let errored = 0;

  // As many at once as the competitor allows, like the catalogue reading.
  let done = 0;
  let nextMatch = 0;
  const priceOne = async (match: MatchRow): Promise<void> => {
    const startedAt = Date.now();
    try {
      const { page, listing } = await fetchAndExtract(competitor, match.competitor_url, {
        unblockerBudget,
        // Known to show no price: look whether it does now, without starting a
        // browser every night to be told again that it does not.
        escalate: !match.shows_no_price,
      });
      refusals.note(null);
      const elsewhere = sentElsewhere(competitor, match, page.finalUrl, listing);
      if (elsewhere) throw elsewhere;

      // Is this still the product we matched? Checked here rather than only at
      // discovery, because a stored URL outlives the page it pointed at: a
      // redirect to a replacement model, or a slug reused next season, would
      // otherwise have us recording a plausible price for the wrong watch
      // indefinitely.
      const identity = identityMismatch(
        { gtin: match.gtin, mpn: match.mpn, eanMpn: match.ean_mpn },
        { gtin: listing.gtin, mpn: listing.mpn, sku: listing.sku, ean: listing.ean },
      );
      answered.add(Number(match.match_id));
      if (identity.mismatched) {
        await query(
          `UPDATE product_matches SET flagged_at = now(), flag_reason = $2, status = 'rejected' WHERE id = $1`,
          [
            match.match_id,
            `Page now publishes ${identity.theirs}, but this product is ${identity.ours}. ` +
              'The URL may have been reused or redirected.',
          ],
        );

        await forgetLookedFor(match.product_id, match.competitor_id);
        // Its last price no longer counts, so an alert built on it does not either.
        await resolveAlertsForPair(match.product_id, match.competitor_id).catch((alertErr) => {
          logger.warn('runner', `alerts not resolved for ${match.internal_sku}: ${(alertErr as Error).message}`);
        });

        await recordRunItem(runId, {
          matchId: match.match_id,
          productId: match.product_id,
          competitorId: competitor.id,
          url: match.competitor_url,
          status: 'error',
          errorKind: 'identity_mismatch',
          error:
            `${match.internal_sku}: the page now identifies as ${identity.theirs}, not ` +
            `${identity.ours}. No price recorded; the match is set aside and the next check looks for the right page.`,
          durationMs: Date.now() - startedAt,
        });
        errored += 1;
        logger.warn(
          'runner',
          `[${competitor.slug}] ${match.internal_sku} identity mismatch: ours ${identity.ours}, page ${identity.theirs}`,
        );
        return;
      }

      await recordPriceObservation(
        {
          matchId: match.match_id,
          productId: match.product_id,
          competitorId: match.competitor_id,
          internalSku: match.internal_sku,
        },
        listing,
        { runId, sourceUrl: page.finalUrl, renderedWith: page.renderedWith },
      );
      if (match.was_missing) await recordPageBack(match.match_id);

      // Keep the stored catalogue page in step with what was just read, so the
      // catalogue never lags the prices taken from the same pages.
      await recordCatalogueListing(competitor.id, match.competitor_url, page, listing).catch((err) => {
        logger.warn('runner', `catalogue update failed for ${match.internal_sku}: ${(err as Error).message}`);
      });

      await recordRunItem(runId, {
        matchId: match.match_id,
        productId: match.product_id,
        competitorId: competitor.id,
        url: match.competitor_url,
        status: 'ok',
        durationMs: Date.now() - startedAt,
      });
      ok += 1;
      updateCompetitorProgress(runId, competitor.slug, (entry) => {
        entry.priced += 1;
      });
    } catch (failure) {
      refusals.note(failure);
      const nothingRead =
        failure instanceof ScrapeError && (failure.kind === 'layout_changed' || failure.kind === 'no_price_found');
      const err =
        (nothingRead ? sentElsewhere(competitor, match, failure.url, failure.product ?? {}) : null) ?? failure;
      const kind = err instanceof ScrapeError ? err.kind : 'unknown';
      if (err instanceof ScrapeError && !err.retryable) answered.add(Number(match.match_id));
      // Loud, attributable failure — never a silently wrong price (Spec §5.4).
      logger.error(
        'runner',
        `[${competitor.slug}] ${match.internal_sku} ${match.competitor_url} failed (${kind}): ${(err as Error).message}`,
      );

      // A page that no longer shows a price is kept as that (see
      // recordCatalogueFailure). Anything else that went wrong says nothing
      // about the page, and what is known of it stands.
      if (err instanceof ScrapeError && err.product) {
        await recordCatalogueFailure(competitor.id, match.competitor_url, err).catch((storeErr) => {
          logger.warn('runner', `catalogue update failed for ${match.internal_sku}: ${(storeErr as Error).message}`);
        });
      }

      // A confirmed match whose page has gone is a signal the team wants, not
      // just a run error to scroll past (Spec §5.5).
      let gone = false;
      if (kind === 'not_found') {
        gone = await recordMissingPage(
          { id: match.match_id, productId: match.product_id, competitorId: match.competitor_id, url: match.competitor_url },
          err,
        ).catch((storeErr) => {
          logger.warn('runner', `missing page not recorded for ${match.internal_sku}: ${(storeErr as Error).message}`);
          return false;
        });
        await raiseListingGoneAlert(
          match.product_id,
          match.competitor_id,
          'the listing no longer exists',
        ).catch((alertErr) => {
          logger.warn('runner', `listing-gone alert failed: ${(alertErr as Error).message}`);
        });
      }

      await recordRunItem(runId, {
        matchId: match.match_id,
        productId: match.product_id,
        competitorId: competitor.id,
        url: match.competitor_url,
        status: 'error',
        errorKind: kind,
        blockCause: err instanceof ScrapeError ? (err.diagnosis?.cause ?? null) : null,
        error: gone
          ? `Their page was not there at two checks, so it has been taken down. Its price no longer counts, and ` +
            'the product is looked for on their other pages.'
          : (err as Error).message,
        durationMs: Date.now() - startedAt,
      });
      errored += 1;
    }
  };
  const priceWorker = async (): Promise<void> => {
    while (!refusals.stopped) {
      const index = nextMatch;
      nextMatch += 1;
      if (index >= matches.length) return;
      onProgress?.(done, matches.length);
      await priceOne(matches[index]!);
      done += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(pagesAtOnce(competitor), matches.length) }, priceWorker));
  onProgress?.(done, matches.length);
  return { ok, errored, unasked: matches.length - done };
}

/** Search for products that have no confirmed match yet and propose candidates. */
async function discoverUnmatchedProducts(
  runId: number,
  competitor: Competitor,
  limit: number | null,
  productIds: number[] | null,
  refusals: Refusals,
  /** Told after each product has been searched for, and whether it was found. */
  onProduct?: (found: boolean) => void,
): Promise<{ ok: number; errored: number; skipped: number }> {
  const { rows: products } = await query<Product>(
    `SELECT p.* FROM products p
     -- Only products the latest feed still lists. Without this a one-product
     -- test feed would still scan everything imported before it.
     WHERE p.delisted_at IS NULL
       AND ($2::bigint[] IS NULL OR p.id = ANY($2::bigint[]))
       -- Naming products means "look at these now". Skipping one for already
       -- having a candidate would make the run you just asked for silently do
       -- nothing for it, which is the opposite of what a targeted run is for.
       AND ($2::bigint[] IS NOT NULL OR NOT EXISTS (
         SELECT 1 FROM product_matches m
         WHERE m.product_id = p.id
           AND m.competitor_id = $1
           AND m.status IN ('confirmed', 'pending')
       ))
     -- Products nobody has ever priced come first. Discovery works through the
     -- catalogue, so without this a line that went live this morning sits
     -- behind everything added before it — and new lines are exactly where
     -- pricing decisions get made. Within each group the order is by id, so a
     -- backlog still drains in the order it formed rather than reshuffling
     -- every run.
     ORDER BY (EXISTS (
                SELECT 1 FROM price_observations po
                WHERE po.product_id = p.id AND po.price IS NOT NULL
              )), p.id
     ${limit ? 'LIMIT ' + Number(limit) : ''}`,
    [competitor.id, productIds],
  );

  let ok = 0;
  let errored = 0;
  let skipped = 0;
  let confirmed = 0;

  for (const [index, product] of products.entries()) {
    if (refusals.stopped) {
      const rest = products.slice(index).map((entry) => Number(entry.id));
      await recordNotLookedFor(runId, competitor.id, rest, {
        status: 'skipped',
        kind: 'blocked',
        why: `${competitor.display_name} was turning requests away, so this product was not asked about.`,
      });
      skipped += rest.length;
      break;
    }
    const confirmedBefore = confirmed;
    await searchOne(product);
    onProduct?.(confirmed > confirmedBefore);
  }

  return { ok, errored, skipped };

  async function searchOne(product: Product): Promise<void> {
    // Only search competitors that stock the brand, when they've told us.
    if (
      competitor.brands.length > 0 &&
      !competitor.brands.some((brand) => brand.toLowerCase() === product.brand.toLowerCase())
    ) {
      await recordRunItem(runId, {
        productId: product.id,
        competitorId: competitor.id,
        status: 'skipped',
        errorKind: 'brand_not_stocked',
        error: `${competitor.display_name} is not configured as stocking ${product.brand}`,
      });
      skipped += 1;
      return;
    }

    const startedAt = Date.now();
    const outcome = await discoverMatchesForProduct(product, competitor, { runId, refusals });

    if (outcome.error) {
      // A competitor simply not stocking one of our products is the normal
      // case, not a failure — most of our range is not carried by most of them.
      // Counting it as an error would bury the real failures under thousands of
      // rows saying nothing more than "they don't sell this".
      const notStocked = outcome.error.kind === 'not_found';
      if (notStocked) {
        await recordRunItem(runId, {
          productId: product.id,
          competitorId: competitor.id,
          status: 'skipped',
          errorKind: 'not_listed',
          error: outcome.error.message,
          durationMs: Date.now() - startedAt,
        });
        skipped += 1;
        return;
      }

      logger.warn(
        'runner',
        `[${competitor.slug}] discovery for ${product.internal_sku} failed (${outcome.error.kind}): ${outcome.error.message}`,
      );
      await recordRunItem(runId, {
        productId: product.id,
        competitorId: competitor.id,
        status: 'error',
        errorKind: outcome.error.kind,
        blockCause: outcome.error.blockCause ?? null,
        error: outcome.error.message,
        durationMs: Date.now() - startedAt,
      });
      errored += 1;
      return;
    }

    if (outcome.autoConfirmed > 0) confirmed += 1;

    // A zero here is not necessarily "nothing found" — a page may have been
    // opened and rejected. Say which, so a test run explains itself instead
    // of reporting a bare zero that looks identical to never trying.
    const detail =
      outcome.candidatesStored > 0
        ? 'Found on their site, by barcode or reference.'
        : outcome.bestAttempt
          ? `Pages whose address resembles it: ${outcome.candidatesFound}. The closest, ` +
            `${outcome.bestAttempt.url}, is not it: ${outcome.bestAttempt.reason}.`
          : `Pages whose address resembles it: ${outcome.candidatesFound}. None has a product on it.`;

    await recordRunItem(runId, {
      productId: product.id,
      competitorId: competitor.id,
      status: 'ok',
      error: detail,
      durationMs: Date.now() - startedAt,
    });
    ok += 1;
  }
}

interface RunItemInput {
  matchId?: number | null;
  productId?: number | null;
  competitorId?: number | null;
  url?: string | null;
  status: 'ok' | 'error' | 'skipped';
  errorKind?: string | null;
  /** Set only on a block: which kind of wall, so the remedy is knowable. */
  blockCause?: string | null;
  error?: string | null;
  durationMs?: number | null;
}

async function recordRunItem(runId: number, item: RunItemInput): Promise<void> {
  await query(
    `INSERT INTO scrape_run_items
       (run_id, match_id, product_id, competitor_id, url, status, error_kind, error,
        duration_ms, block_cause)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      runId,
      item.matchId ?? null,
      item.productId ?? null,
      item.competitorId ?? null,
      item.url ?? null,
      item.status,
      item.errorKind ?? null,
      item.error ?? null,
      item.durationMs ?? null,
      item.blockCause ?? null,
    ],
  );

  // Keep the counters live so the UI can show progress mid-run.
  const column =
    item.status === 'ok' ? 'ok_count' : item.status === 'error' ? 'error_count' : 'skipped_count';
  await query(`UPDATE scrape_runs SET ${column} = ${column} + 1 WHERE id = $1`, [runId]);
}
