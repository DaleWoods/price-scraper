import { Router } from 'express';
import { query } from '../db/pool.js';
import { nameOf, record } from '../services/activity.js';
import { resolveProducts } from '../services/productLookup.js';
import { getActiveRunId, startRun, type RunMode } from '../scraping/runner.js';
import { getRunProgress, latestRunProgress } from '../scraping/runProgress.js';

export const runsRouter: Router = Router();

runsRouter.get('/', async (_req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT r.*, c.display_name AS competitor_name,
              p.internal_sku AS product_sku, p.product_name
       FROM scrape_runs r
       LEFT JOIN competitors c ON c.id = r.competitor_id
       LEFT JOIN products p    ON p.id = r.product_id
       ORDER BY r.started_at DESC
       LIMIT 25`,
    );
    res.json({ runs: rows, activeRunId: getActiveRunId() });
  } catch (err) {
    next(err);
  }
});

/**
 * How far the latest check of every product has got, competitor by
 * competitor. Null when none has run since the app started.
 */
runsRouter.get('/progress', (req, res) => {
  const kind = req.query.kind === 'full' || req.query.kind === 'list' ? req.query.kind : null;
  const progress = latestRunProgress(kind);
  res.json({ progress, running: progress != null && progress.finishedAt == null });
});

/** How far one run has got, e.g. a list being checked. */
runsRouter.get('/:id/progress', (req, res) => {
  const progress = getRunProgress(Number(req.params.id));
  res.json({ progress, running: progress != null && progress.finishedAt == null });
});

/** Manual "run now" trigger — MVP has no scheduler. */
runsRouter.post('/', async (req, res) => {
  try {
    const mode = (req.body?.mode ?? 'both') as RunMode;
    if (!['prices', 'discover', 'both'].includes(mode)) {
      res.status(400).json({ error: 'mode must be one of prices, discover, both' });
      return;
    }

    const competitorId = req.body?.competitorId ? Number(req.body.competitorId) : null;
    const limit = req.body?.limit ? Number(req.body.limit) : null;

    // A run can be aimed at one product, by id, by the SKU you have to hand,
    // or by pasting the product's own page URL — the last one means you never
    // have to look up the SKU at all. Resolving these here means an unknown
    // one fails immediately with a useful message, rather than starting a run
    // that scans nothing.
    let productId = req.body?.productId ? Number(req.body.productId) : null;
    const sku = typeof req.body?.sku === 'string' ? req.body.sku.trim() : '';
    // The box takes a SKU, a barcode or a manufacturer reference. One value
    // can be two of our products (the same barcode on two SKUs); both are
    // checked rather than picking one arbitrarily.
    let identifierIds: number[] | null = null;
    if (!productId && sku) {
      const { productIds: found } = await resolveProducts([sku]);
      if (found.length === 0) {
        res.status(404).json({
          error: `No product with SKU, barcode or reference "${sku}". Import its feed, or add it by hand.`,
        });
        return;
      }
      if (found.length === 1) productId = found[0]!;
      else identifierIds = found;
    }

    const productUrl = typeof req.body?.productUrl === 'string' ? req.body.productUrl.trim() : '';
    if (!productId && !sku && productUrl) {
      // The URL comes straight from a feed's link column, so a trailing-slash
      // difference is the only normalisation worth doing — anything pasted
      // from the site itself matches exactly. fascia_prices.product_url is
      // the correct source: the same SKU can be sold at more than one of our
      // sites, each with its own page, so products.our_product_url (a single
      // column, last-fascia-imported-wins) is only checked as a fallback —
      // it still matters for a product with no fascia_prices row at all
      // (out of stock, or added by hand rather than from a feed).
      const { rows } = await query<{ id: number }>(
        `SELECT product_id AS id FROM fascia_prices WHERE rtrim(product_url, '/') = rtrim($1, '/')
         UNION
         SELECT id FROM products WHERE rtrim(our_product_url, '/') = rtrim($1, '/')
         LIMIT 1`,
        [productUrl],
      );
      if (!rows[0]) {
        res.status(404).json({
          error:
            "That URL isn't in the last imported feed for any of our sites — check it's the right page, or re-import if it's a new product.",
        });
        return;
      }
      productId = rows[0].id;
    }

    // A larger, specific set of products — an uploaded list of SKUs rather
    // than one. Resolved the same way as a single SKU: case-insensitively,
    // and against products currently listed. Unlike a single SKU, one that
    // doesn't match isn't a hard failure — the rest of the list is still
    // worth scanning — so unmatched ones are reported back instead, the same
    // way a feed import reports rows it couldn't use rather than refusing
    // the whole file.
    const skusInput: string[] = Array.isArray(req.body?.skus)
      ? req.body.skus
          .filter((value: unknown): value is string => typeof value === 'string' && value.trim() !== '')
          .map((value: string) => value.trim())
      : [];
    let productIds: number[] | null = identifierIds;
    let unresolvedSkus: string[] = [];
    if (!productId && !sku && !productUrl && skusInput.length > 0) {
      const resolved = await resolveProducts(skusInput);
      productIds = resolved.productIds;
      unresolvedSkus = resolved.unresolved;

      if (productIds.length === 0) {
        res.status(404).json({
          error:
            `None of the ${skusInput.length} uploaded value(s) matched a product by SKU, barcode or ` +
            'reference. Check the file, or import its feed first.',
        });
        return;
      }
    }

    const forceHarvest = req.body?.forceHarvest === true;

    // "Check every product now": everything, everywhere, no cap. Recorded as
    // such so that one cut off by a restart can be carried on with, which a
    // run somebody limited on Check history should not be.
    const everything = mode === 'both' && !competitorId && !limit && !productId && !productIds;
    const run = await startRun({
      mode,
      competitorId,
      limit,
      productId,
      productIds,
      forceHarvest,
      startedBy: nameOf(req),
      trigger: everything ? 'full' : 'manual',
    });
    if (everything) await record(req, `Started a check of every product (check #${run.id})`);
    res.status(202).json({ run, ...(unresolvedSkus.length > 0 ? { unresolvedSkus } : {}) });
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

runsRouter.get('/:id', async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id ?? '', 10);
    const [{ rows: runRows }, { rows: items }] = await Promise.all([
      query('SELECT * FROM scrape_runs WHERE id = $1', [id]),
      query(
        `SELECT i.*, p.internal_sku, p.product_name, c.display_name AS competitor_name
         FROM scrape_run_items i
         LEFT JOIN products p    ON p.id = i.product_id
         LEFT JOIN competitors c ON c.id = i.competitor_id
         WHERE i.run_id = $1
         ORDER BY (i.status = 'error') DESC, i.id
         LIMIT 500`,
        [id],
      ),
    ]);

    if (!runRows[0]) {
      res.status(404).json({ error: 'Run not found' });
      return;
    }
    res.json({ run: runRows[0], items });
  } catch (err) {
    next(err);
  }
});

/** Recent scrape failures across all runs — the "fail loudly" surface (Spec §5.4). */
/**
 * Delete a run and its per-target detail.
 *
 * Price observations survive: they reference the run with ON DELETE SET NULL,
 * so clearing out noisy runs never destroys price history. A run still in
 * flight is refused rather than pulled out from under the runner.
 */
runsRouter.delete('/:id', async (req, res) => {
  try {
    const id = Number.parseInt(req.params.id ?? '', 10);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: 'Invalid run id' });
      return;
    }
    if (getActiveRunId() === id) {
      res.status(409).json({ error: 'That run is still in progress. Wait for it to finish first.' });
      return;
    }

    const { rows } = await query<{ id: number; observations: number }>(
      `WITH kept AS (
         SELECT count(*)::int AS observations FROM price_observations WHERE scrape_run_id = $1
       ), gone AS (
         DELETE FROM scrape_runs WHERE id = $1 RETURNING id
       )
       SELECT gone.id, kept.observations FROM gone, kept`,
      [id],
    );
    if (!rows[0]) {
      res.status(404).json({ error: 'Run not found' });
      return;
    }
    await record(req, `Deleted check #${rows[0].id}`);
    res.json({ deleted: rows[0].id, observationsKept: rows[0].observations });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/** Clear every run that is not still going. Price observations are untouched. */
runsRouter.delete('/', async (req, res) => {
  try {
    const activeId = getActiveRunId();
    const { rows } = await query<{ id: number }>(
      `DELETE FROM scrape_runs
       WHERE status <> 'running' AND ($1::bigint IS NULL OR id <> $1)
       RETURNING id`,
      [activeId],
    );
    await record(req, `Deleted ${rows.length.toLocaleString('en-GB')} finished check${rows.length === 1 ? '' : 's'}`);
    res.json({ deleted: rows.length, skippedRunning: activeId !== null });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

runsRouter.get('/errors/recent', async (_req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT i.id, i.run_id, i.url, i.error_kind, i.error, i.created_at,
              p.internal_sku, p.product_name, c.display_name AS competitor_name
       FROM scrape_run_items i
       LEFT JOIN products p    ON p.id = i.product_id
       LEFT JOIN competitors c ON c.id = i.competitor_id
       WHERE i.status = 'error'
       ORDER BY i.created_at DESC
       LIMIT 100`,
    );
    res.json({ errors: rows });
  } catch (err) {
    next(err);
  }
});
