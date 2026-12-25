import { Router } from 'express';
import { query } from '../db/pool.js';
import { env } from '../config/env.js';
import { inspectRobots } from '../scraping/robots.js';
import { surveySitemaps } from '../scraping/sitemap.js';
import { buildSearchUrl, listCompetitors } from '../scraping/competitorRegistry.js';
import { getScrapeHealth } from '../services/scrapeHealth.js';
import { catalogueCoverage } from '../scraping/catalogue.js';
import { verifyCompetitor } from '../services/competitorVerification.js';
import { feedJobStatus, ingestFeedsFromSource, startFeedJob } from '../import/feedIngest.js';
import { isFeedSourceConfigured, listFeedDirectory } from '../import/feedSource.js';
import { runNightlyJob, schedulerStatus } from '../scheduler.js';
import { isAnyRunInFlight } from '../scraping/runner.js';
import { startAfresh } from '../services/startAfresh.js';
import { capacity, heapLimitMb } from '../lib/capacity.js';

export const adminRouter: Router = Router();

/** Windows offered for the scrape-health report. Whitelisted, not free-form. */
const HEALTH_WINDOWS = [7, 30, 90];

/**
 * Scrape health per competitor (Spec §3). See services/scrapeHealth.ts for why
 * skipped items are excluded from the success denominator.
 */
adminRouter.get('/scrape-health', async (req, res, next) => {
  try {
    const requested = Number(req.query.days);
    const days = HEALTH_WINDOWS.includes(requested) ? requested : 7;
    res.json(await getScrapeHealth(days));
  } catch (err) {
    next(err);
  }
});

/**
 * How much of each competitor's catalogue has been read, and how much of it
 * turned out to be ours. The first number a person needs when asking "why is
 * there no price for X at Y" — either their catalogue has not been read that
 * far yet, or it has and they do not list it.
 */
adminRouter.get('/catalogues', async (_req, res, next) => {
  try {
    const competitors = await listCompetitors(false);
    const coverage = await catalogueCoverage(competitors);
    const { rows: matched } = await query<{ competitor_id: number; matched: number }>(
      `SELECT m.competitor_id, count(DISTINCT m.product_id)::int AS matched
       FROM product_matches m JOIN products p ON p.id = m.product_id
       WHERE m.status = 'confirmed' AND p.delisted_at IS NULL
       GROUP BY m.competitor_id`,
    );
    const matchedBy = new Map(matched.map((row) => [Number(row.competitor_id), row.matched]));

    res.json({
      refreshDays: env.catalogueRefreshDays,
      competitors: competitors.map((competitor) => {
        const row = coverage.find((entry) => entry.competitorId === competitor.id);
        return {
          competitorId: competitor.id,
          competitorSlug: competitor.slug,
          competitorName: competitor.display_name,
          enabled: competitor.enabled,
          hasPattern: Boolean(competitor.config.productUrlPattern),
          productUrls: row?.productUrls ?? 0,
          read: row?.read ?? 0,
          products: row?.products ?? 0,
          withGtin: row?.withGtin ?? 0,
          withMpn: row?.withMpn ?? 0,
          matched: matchedBy.get(Number(competitor.id)) ?? 0,
          lastReadAt: row?.lastReadAt ?? null,
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

export interface SystemStatus {
  catalogue: {
    products: number;
    withPrice: number;
    awaitingPrice: number;
    brands: number;
    lastImportedAt: string | null;
    /** Imported previously but absent from the latest feed, so no longer scanned. */
    delisted: number;
  };
  competitors: { total: number; enabled: number; withLogo: number };
  /** Priced coverage per site, which is the only level at which it means anything. */
  fasciaCoverage: { code: string; name: string; priced: number; missing: number }[];
  matching: { confirmed: number; pending: number; rejected: number; productsMatched: number };
  observations: { total: number; lastObservedAt: string | null };
  runs: { total: number; lastRunAt: string | null; lastRunStatus: string | null };
  schema: { migrations: string[]; appliedAt: string | null };
  /** The server's memory, and how much of it Node may use for its own heap (see lib/capacity.ts). */
  server: { memoryMb: number; heapLimitMb: number };
}

/**
 * A read-only picture of what is actually in the system.
 *
 * Deliberately all counts and timestamps: this page is for answering "is the
 * data what I think it is" before trusting a comparison, so nothing here
 * changes state.
 */
/** Our own sites, for the comparison page's fascia selector. */
adminRouter.get('/fascias', async (_req, res, next) => {
  try {
    const { rows } = await query<{ code: string; name: string; currency: string; priced: number }>(
      `SELECT f.code, f.name, f.currency,
              (SELECT count(*)::int FROM fascia_prices fp WHERE fp.fascia_id = f.id) AS priced
       FROM fascias f WHERE f.enabled ORDER BY f.code`,
    );
    res.json({ fascias: rows });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/status', async (_req, res, next) => {
  try {
    const [catalogue, competitors, matching, observations, runs, schema, coverage] =
      await Promise.all([
      query<{
        products: number;
        delisted: number;
        with_price: number;
        brands: number;
        last_imported_at: string | null;
      }>(
        `SELECT count(*) FILTER (WHERE delisted_at IS NULL)::int    AS products,
                count(*) FILTER (WHERE delisted_at IS NOT NULL)::int AS delisted,
                (SELECT count(DISTINCT product_id)::int FROM fascia_prices) AS with_price,
                count(DISTINCT lower(brand))::int                  AS brands,
                max(updated_at)::text                              AS last_imported_at
         FROM products`,
      ),
      query<{ total: number; enabled: number; with_logo: number }>(
        `SELECT count(*)::int                                      AS total,
                count(*) FILTER (WHERE enabled)::int               AS enabled,
                count(logo_data)::int                              AS with_logo
         FROM competitors`,
      ),
      query<{ confirmed: number; pending: number; rejected: number; products_matched: number }>(
        `SELECT count(*) FILTER (WHERE status = 'confirmed')::int  AS confirmed,
                count(*) FILTER (WHERE status = 'pending')::int    AS pending,
                count(*) FILTER (WHERE status = 'rejected')::int   AS rejected,
                count(DISTINCT product_id) FILTER (WHERE status = 'confirmed')::int
                                                                   AS products_matched
         FROM product_matches`,
      ),
      query<{ total: number; last_observed_at: string | null }>(
        `SELECT count(*)::int AS total, max(observed_at)::text AS last_observed_at
         FROM price_observations`,
      ),
      query<{ total: number; last_run_at: string | null; last_run_status: string | null }>(
        `SELECT count(*)::int AS total,
                max(started_at)::text AS last_run_at,
                (SELECT status FROM scrape_runs ORDER BY started_at DESC LIMIT 1)
                  AS last_run_status
         FROM scrape_runs`,
      ),
      query<{ filename: string; applied_at: string }>(
        'SELECT filename, applied_at::text FROM schema_migrations ORDER BY filename',
      ),
      query<{ code: string; name: string; priced: number; missing: number }>(
        `SELECT f.code, f.name,
                count(fp.id)::int AS priced,
                ((SELECT count(*) FROM products WHERE delisted_at IS NULL) - count(fp.id))::int
                  AS missing
         FROM fascias f
         LEFT JOIN fascia_prices fp ON fp.fascia_id = f.id
         WHERE f.enabled
         GROUP BY f.code, f.name ORDER BY f.code`,
      ),
    ]);

    const c = catalogue.rows[0]!;
    const comp = competitors.rows[0]!;
    const m = matching.rows[0]!;
    const o = observations.rows[0]!;
    const r = runs.rows[0]!;

    const status: SystemStatus = {
      catalogue: {
        products: c.products,
        withPrice: c.with_price,
        awaitingPrice: c.products - c.with_price,
        brands: c.brands,
        lastImportedAt: c.last_imported_at,
        delisted: c.delisted,
      },
      competitors: { total: comp.total, enabled: comp.enabled, withLogo: comp.with_logo },
      fasciaCoverage: coverage.rows,
      matching: {
        confirmed: m.confirmed,
        pending: m.pending,
        rejected: m.rejected,
        productsMatched: m.products_matched,
      },
      observations: { total: o.total, lastObservedAt: o.last_observed_at },
      runs: { total: r.total, lastRunAt: r.last_run_at, lastRunStatus: r.last_run_status },
      schema: {
        migrations: schema.rows.map((row) => row.filename),
        appliedAt: schema.rows.at(-1)?.applied_at ?? null,
      },
      server: { memoryMb: capacity.memoryMb, heapLimitMb: heapLimitMb() },
    };

    res.json(status);
  } catch (err) {
    next(err);
  }
});

/**
 * Report what each competitor's robots.txt permits, without scraping anything.
 *
 * A run that reports "blocked" for every source does not say whether the source
 * is unusable or merely the chosen route is. This reads the rules directly and
 * shows the search URL decision alongside the sitemaps the site publishes —
 * a sitemap being the route intended for crawlers where search is closed.
 */
export interface RobotsCheckRow {
  slug: string;
  name: string;
  enabled?: boolean;
  error?: string;
  origin?: string;
  status?: 'ok' | 'absent' | 'unreachable';
  failureDetail?: string | null;
  probe?: { url: string; allowed: boolean }[];
  crawlDelaySeconds?: number | null;
  sitemaps?: string[];
  disallowRules?: string[];
}

/**
 * Verify one competitor end to end: allowed in, product pages findable, price
 * readable off a real listing.
 *
 * One competitor per request, deliberately. Checking all eleven in a single
 * call means a request running for minutes behind whatever proxy the host puts
 * in front of us — and a timeout would lose every result, including the ones
 * that had already succeeded. Per competitor, each call is short, the browser
 * shows results as they arrive, and a failure costs one competitor rather than
 * the whole survey.
 */
/**
 * Collect today's feeds from the FTP location and import them.
 *
 * Safe to call repeatedly: a file already imported is recognised and skipped,
 * so this can be scheduled and triggered by hand without anyone having to
 * work out whether it has already run.
 */
adminRouter.post('/fetch-feeds', (req, res) => {
  if (!isFeedSourceConfigured()) {
    res.status(400).json({
      error:
        'No feed location is configured. Set FEED_FTP_HOST, FEED_FTP_USER, ' +
        'FEED_FTP_PASSWORD and a FEED_FTP_PATTERN_<fascia code> per site.',
    });
    return;
  }
  // Starts the collection and answers at once; the page then asks for
  // progress at GET /fetch-feeds. See startFeedJob for why.
  res.status(202).json(startFeedJob({ force: req.query.force === '1' }));
});

adminRouter.get('/fetch-feeds', (_req, res) => {
  res.json(feedJobStatus() ?? { running: false, startedAt: null, finishedAt: null, report: null, error: null });
});

/**
 * What is actually in the feed directory.
 *
 * Exists so a pattern that matches nothing can be diagnosed by looking, rather
 * than by guessing at why an import found no file.
 */
/**
 * Clear every result of every check, to start again from nothing. Refused
 * while a check is running: it would go on writing into what was cleared.
 */
adminRouter.post('/start-afresh', async (req, res, next) => {
  try {
    if (req.query.confirm !== '1') {
      res.status(400).json({ error: 'Add ?confirm=1 to clear every check.' });
      return;
    }
    if (isAnyRunInFlight()) {
      res.status(409).json({ error: 'A check is still running. Wait for it to finish, then start afresh.' });
      return;
    }
    res.json(await startAfresh());
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/schedule', async (_req, res, next) => {
  try {
    res.json(await schedulerStatus());
  } catch (err) {
    next(err);
  }
});

/**
 * Run tonight's job now: collect feeds, then start a scan.
 *
 * Does not claim the schedule, so an on-demand run neither marks tonight as
 * done nor stops it happening. The runner's own guard is what prevents this
 * overlapping with a scan already in progress.
 */
adminRouter.post('/run-nightly', async (_req, res, next) => {
  try {
    res.json(await runNightlyJob());
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/feed-source', async (_req, res, next) => {
  try {
    if (!isFeedSourceConfigured()) {
      res.json({ configured: false, patterns: [], files: [] });
      return;
    }
    const files = await listFeedDirectory();
    res.json({
      configured: true,
      protocol: env.feedFtpProtocol,
      directory: env.feedFtpDirectory,
      patterns: env.feedPatterns,
      // Newest first: the one about to be imported is the one worth seeing.
      files: files.sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, 50),
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/verify-competitor/:slug', async (req, res, next) => {
  try {
    const competitors = await listCompetitors(false);
    const competitor = competitors.find((entry) => entry.slug === req.params.slug);
    if (!competitor) {
      res.status(404).json({ error: `No competitor with slug "${req.params.slug}"` });
      return;
    }

    res.json(await verifyCompetitor(competitor));
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/robots-check', async (_req, res) => {
  try {
    const competitors = await listCompetitors();
    const results: RobotsCheckRow[] = [];

    for (const competitor of competitors) {
      const searchUrl = buildSearchUrl(competitor, 'test product');
      let origin: string;
      try {
        origin = new URL(competitor.base_url).origin;
      } catch {
        results.push({
          slug: competitor.slug,
          name: competitor.display_name,
          error: `"${competitor.base_url}" is not a valid URL`,
        });
        continue;
      }

      try {
        const inspection = await inspectRobots(origin, env.scraperUserAgent, [searchUrl]);
        results.push({
          slug: competitor.slug,
          name: competitor.display_name,
          enabled: competitor.enabled,
          ...inspection,
        });
      } catch (err) {
        results.push({
          slug: competitor.slug,
          name: competitor.display_name,
          error: (err as Error).message,
        });
      }
    }

    res.json({
      userAgent: env.scraperUserAgent,
      results,
      summary: {
        searchAllowed: results.filter((r) => r.probe?.[0]?.allowed).length,
        searchBlocked: results.filter((r) => r.probe && !r.probe[0]?.allowed).length,
        unreachable: results.filter((r) => r.status === 'unreachable').length,
        withSitemaps: results.filter((r) => (r.sitemaps?.length ?? 0) > 0).length,
      },
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/**
 * Survey each competitor's sitemaps: what they declare, what those contain, and
 * a sample of the URLs. Bounded — reads the index and a few children rather
 * than walking a retailer's entire tree.
 */
export interface SitemapCheckRow {
  slug: string;
  name: string;
  error?: string | null;
  origin?: string;
  declared?: string[];
  fetched?: { url: string; ok: boolean; error: string | null; isIndex: boolean; urlCount: number }[];
  sampleUrls?: string[];
  totalUrls?: number;
}

adminRouter.post('/sitemap-check', async (_req, res) => {
  try {
    const competitors = await listCompetitors();
    const results: SitemapCheckRow[] = [];

    for (const competitor of competitors) {
      let origin: string;
      try {
        origin = new URL(competitor.base_url).origin;
      } catch {
        results.push({
          slug: competitor.slug,
          name: competitor.display_name,
          error: `"${competitor.base_url}" is not a valid URL`,
        });
        continue;
      }

      const survey = await surveySitemaps(origin, env.scraperUserAgent);
      results.push({ slug: competitor.slug, name: competitor.display_name, ...survey });
    }

    res.json({
      userAgent: env.scraperUserAgent,
      results,
      summary: {
        withUsableSitemap: results.filter((r) => (r.totalUrls ?? 0) > 0).length,
        declaringSitemaps: results.filter((r) => (r.declared?.length ?? 0) > 0).length,
        failed: results.filter((r) => r.error || (r.totalUrls ?? 0) === 0).length,
      },
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});
