import { Router } from 'express';
import { LONG_MS, query } from '../db/pool.js';
import { refuse } from '../middleware/refuse.js';
import { forgetLookedFor } from '../scraping/lookedFor.js';
import { record } from '../services/activity.js';
import { downloadComparison, getComparison, STANDINGS, type ComparisonFilters } from '../services/comparison.js';
import { resolveAlertsForPair, resolveAlertsForProduct, resolveAllOpenAlerts } from '../services/alerts.js';
import { linesFromComparison, sendPriceReport, STANDING_WORDS } from '../services/priceReport.js';
import type { Standing } from '../domain/types.js';

export const comparisonRouter: Router = Router();

/**
 * Remove one competitor's price for one product.
 *
 * Deletes the observations and the match together: leaving the match behind
 * would have the next run re-record the same stale price, and leaving
 * observations behind would keep showing a price with nothing to explain it.
 *
 * A rejected match survives. It carries no price — it records a human deciding
 * this candidate is the wrong product — and deleting it would let a later run
 * offer the same wrong candidate all over again.
 */
comparisonRouter.delete('/product/:productId/competitor/:competitorId', async (req, res, next) => {
  try {
    const productId = Number.parseInt(req.params.productId ?? '', 10);
    const competitorId = Number.parseInt(req.params.competitorId ?? '', 10);
    if (!Number.isFinite(productId) || !Number.isFinite(competitorId)) {
      res.status(400).json({ error: 'Invalid product or competitor id' });
      return;
    }

    const observations = await query(
      'DELETE FROM price_observations WHERE product_id = $1 AND competitor_id = $2',
      [productId, competitorId],
    );
    const matches = await query(
      `DELETE FROM product_matches
       WHERE product_id = $1 AND competitor_id = $2 AND status <> 'rejected'`,
      [productId, competitorId],
    );
    await resolveAlertsForPair(productId, competitorId);
    // With its match gone, only looking again can say whether they sell it.
    await forgetLookedFor(productId, competitorId);
    const { rows: named } = await query<{ sku: string; competitor: string }>(
      `SELECT p.internal_sku AS sku, c.display_name AS competitor
         FROM products p, competitors c WHERE p.id = $1 AND c.id = $2`,
      [productId, competitorId],
    );
    if (named[0]) await record(req, `Removed ${named[0].competitor}'s price for ${named[0].sku}`);

    res.json({
      observationsRemoved: observations.rowCount ?? 0,
      matchesRemoved: matches.rowCount ?? 0,
    });
  } catch (err) {
    refuse(err, res, next);
  }
});

/**
 * Remove every competitor price for one product.
 *
 * The row-level version of the above: one product is wrong or stale across the
 * board, and re-running it from scratch beats picking off competitors one by
 * one. Rejections survive, for the same reason.
 */
comparisonRouter.delete('/product/:productId', async (req, res, next) => {
  try {
    const productId = Number.parseInt(req.params.productId ?? '', 10);
    if (!Number.isFinite(productId)) {
      res.status(400).json({ error: 'Invalid product id' });
      return;
    }

    const observations = await query('DELETE FROM price_observations WHERE product_id = $1', [
      productId,
    ]);
    const matches = await query(
      `DELETE FROM product_matches WHERE product_id = $1 AND status <> 'rejected'`,
      [productId],
    );
    await resolveAlertsForProduct(productId);
    const { rows: named } = await query<{ sku: string }>(
      `UPDATE products SET looked_for = '{}' WHERE id = $1 RETURNING internal_sku AS sku`,
      [productId],
    );
    if (named[0]) await record(req, `Removed every competitor price for ${named[0].sku}`);

    res.json({
      observationsRemoved: observations.rowCount ?? 0,
      matchesRemoved: matches.rowCount ?? 0,
    });
  } catch (err) {
    refuse(err, res, next);
  }
});

/**
 * Clear every recorded comparison: all competitor observations, and the matches
 * that produced them.
 *
 * Three things survive deliberately. Products and our own prices, because those
 * come from the feed rather than from scraping. Rejections, because they are
 * human decisions and a run that could re-suggest them would undo the review
 * queue. And the sitemap URL cache, because rebuilding it means re-fetching
 * every competitor's sitemap for no benefit.
 */
comparisonRouter.delete('/observations', async (req, res, next) => {
  try {
    const observations = await query('DELETE FROM price_observations', [], LONG_MS);
    const matches = await query(`DELETE FROM product_matches WHERE status <> 'rejected'`, [], LONG_MS);
    const alertsResolved = await resolveAllOpenAlerts();
    await query(`UPDATE products SET looked_for = '{}' WHERE looked_for <> '{}'`);
    await record(req, 'Removed every competitor price for every product');
    res.json({
      observationsRemoved: observations.rowCount ?? 0,
      matchesRemoved: matches.rowCount ?? 0,
      alertsResolved,
    });
  } catch (err) {
    refuse(err, res, next);
  }
});

function parseFilters(queryParams: Record<string, unknown>): ComparisonFilters {
  const text = (name: string) => {
    const value = queryParams[name];
    return typeof value === 'string' && value !== '' ? value : null;
  };
  const standing = text('standing');
  return {
    fasciaCode: text('fascia'),
    brand: text('brand'),
    category: text('category'),
    standing: standing && (STANDINGS as string[]).includes(standing) ? (standing as Standing) : null,
    search: text('search'),
    limit: queryParams.limit ? Number(queryParams.limit) : 100,
    offset: queryParams.offset ? Number(queryParams.offset) : 0,
  };
}

comparisonRouter.get('/', async (req, res, next) => {
  try {
    res.json(await getComparison(parseFilters(req.query as Record<string, unknown>)));
  } catch (err) {
    next(err);
  }
});

/**
 * What All products is showing, as an Excel file: every product the filters
 * select, not only the page on screen.
 */
comparisonRouter.get('/export.xlsx', async (req, res, next) => {
  try {
    const filters = parseFilters(req.query as Record<string, unknown>);
    const { total, competitors, siteName, rows } = await downloadComparison(filters);
    await sendPriceReport(res, {
      lines: linesFromComparison(rows, competitors, siteName),
      total,
      competitors,
      title: siteName ?? 'All products',
      showing: [
        filters.standing ? STANDING_WORDS[filters.standing] : null,
        filters.brand ? `Brand: ${filters.brand}` : null,
        filters.category ? `Category: ${filters.category}` : null,
        filters.search ? `Search: ${filters.search}` : null,
      ].filter((part): part is string => part != null),
    });
  } catch (err) {
    next(err);
  }
});
