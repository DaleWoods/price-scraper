import { query } from '../db/pool.js';
import { logger } from '../lib/logger.js';

/**
 * Remembering where each product has been properly looked for.
 *
 * "Not sold here" and "No competitor sells it" are statements about somebody
 * else's shop, and the only thing that makes them true is having looked. So
 * they are read from this record (`products.looked_for`) and nothing else: a
 * check that was cut off by a restart, ran out of time, or was turned away
 * part-way leaves it as it was, and the product goes on saying "Not checked
 * yet".
 */

/**
 * One competitor has been looked through for these products (all of them, when
 * `productIds` is null). Left out are those it went wrong for: a search that
 * failed, one that was never made because the site was refusing, or a page
 * that turned out to be another product, which nothing has looked beyond yet.
 */
export async function recordLookedFor(check: {
  runId: number;
  competitorId: number;
  productIds: number[] | null;
  /** When this competitor's part of the check began: anything added since was not in it. */
  since: Date;
}): Promise<void> {
  try {
    await query(
      `WITH failed AS (
         SELECT product_id FROM (
           SELECT DISTINCT ON (product_id) product_id, status, error_kind
             FROM scrape_run_items
            WHERE run_id = $1 AND competitor_id = $2 AND product_id IS NOT NULL
              -- A price that could not be read says nothing about whether it
              -- is sold there: it is.
              AND (match_id IS NULL OR error_kind = 'identity_mismatch')
            ORDER BY product_id, id DESC
         ) last WHERE status = 'error' OR error_kind = 'blocked'
       ),
       -- Locked in one fixed order, so that two competitors finishing at the
       -- same moment wait for each other rather than block each other.
       due AS (
         SELECT p.id FROM products p
          WHERE p.delisted_at IS NULL
            AND CASE WHEN $3::bigint[] IS NULL THEN p.created_at <= $4::timestamptz ELSE p.id = ANY($3::bigint[]) END
            AND NOT ($2::bigint = ANY(p.looked_for))
            AND NOT EXISTS (SELECT 1 FROM failed WHERE failed.product_id = p.id)
          ORDER BY p.id FOR UPDATE
       )
       UPDATE products p SET looked_for = array_append(p.looked_for, $2::bigint) FROM due WHERE p.id = due.id`,
      [check.runId, check.competitorId, check.productIds, check.since],
    );
  } catch (err) {
    // The prices are the valuable part of a check, and they are already saved.
    // Without this the products simply go on saying "Not checked yet".
    logger.warn('runner', `could not record what competitor ${check.competitorId} was looked through for: ${(err as Error).message}`);
  }
}

/**
 * The page held for a product there turned out to be a different one. Whether
 * they sell the right one is open again until the next check has looked.
 */
export async function forgetLookedFor(productId: number, competitorId: number): Promise<void> {
  await query('UPDATE products SET looked_for = array_remove(looked_for, $2::bigint) WHERE id = $1', [
    productId,
    competitorId,
  ]);
}
