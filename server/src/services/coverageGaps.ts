import { query } from '../db/pool.js';
import type { Standing } from '../domain/types.js';

/**
 * Products we have a price for and no competitor does, newest first.
 *
 * Each says why in the same words as every other page: a competitor lists it
 * but no price could be read, it was looked for everywhere and nobody sells it,
 * or it has not been looked for everywhere yet. (The rule is standingOf's, in
 * comparison.ts, for the only three answers a product like this can have.)
 */
export interface CoverageGap {
  productId: number;
  internalSku: string;
  productName: string;
  brand: string;
  category: string | null;
  eanMpn: string | null;
  ourPrice: number;
  currency: string;
  /** When the product first arrived in one of our feeds. */
  firstSeenAt: string;
  ageDays: number;
  standing: Extract<Standing, 'listed' | 'not_sold' | 'not_checked'>;
}

export interface CoverageGapReport {
  fascia: { id: number; code: string; name: string } | null;
  generatedAt: string;
  /** Every product we price that has no competitor price, listed below or not. */
  total: number;
  /** Of those, the ones that first arrived within the window. */
  newlyAdded: number;
  windowDays: number;
  /** The newest of them. */
  gaps: CoverageGap[];
}

const MAX_GAPS = 25;

export async function getCoverageGaps(options: {
  fasciaId: number;
  windowDays?: number;
}): Promise<CoverageGapReport> {
  const windowDays = options.windowDays ?? 14;

  const { rows: fasciaRows } = await query<{ id: number; code: string; name: string }>(
    'SELECT id, code, name FROM fascias WHERE id = $1',
    [options.fasciaId],
  );

  const { rows } = await query<{
    product_id: number;
    internal_sku: string;
    product_name: string;
    brand: string;
    category: string | null;
    ean_mpn: string | null;
    our_price: string;
    currency: string | null;
    first_seen_at: string;
    age_days: string | number;
    standing: CoverageGap['standing'];
    total: number;
    newly_added: number;
  }>(
    `WITH uncovered AS MATERIALIZED (
       SELECT p.id, p.created_at, fp.price, fp.currency
         FROM products p
         JOIN our_live_prices fp ON fp.product_id = p.id AND fp.fascia_id = $1
        WHERE p.delisted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM current_competitor_prices po WHERE po.product_id = p.id)
     ),
     watched AS (
       SELECT array_agg(id) AS ids FROM competitors WHERE enabled
     )
     SELECT p.id AS product_id, p.internal_sku, p.product_name, p.brand, p.category, p.ean_mpn,
            u.price AS our_price,
            COALESCE(u.currency, p.currency) AS currency,
            u.created_at AS first_seen_at,
            EXTRACT(EPOCH FROM (now() - u.created_at)) / 86400 AS age_days,
            CASE
              WHEN EXISTS (SELECT 1 FROM product_matches m JOIN competitors c ON c.id = m.competitor_id AND c.enabled
                            WHERE m.product_id = p.id AND m.status = 'confirmed' AND m.flagged_at IS NULL) THEN 'listed'
              WHEN p.looked_for @> watched.ids THEN 'not_sold'
              ELSE 'not_checked'
            END AS standing,
            (SELECT count(*)::int FROM uncovered) AS total,
            (SELECT count(*)::int FROM uncovered
              WHERE created_at > now() - ($2::float8 * interval '1 day')) AS newly_added
       FROM (SELECT * FROM uncovered ORDER BY created_at DESC, id DESC LIMIT ${MAX_GAPS}) u
       JOIN products p ON p.id = u.id
      CROSS JOIN watched
      ORDER BY u.created_at DESC, u.id DESC`,
    [options.fasciaId, windowDays],
  );

  return {
    fascia: fasciaRows[0] ?? null,
    generatedAt: new Date().toISOString(),
    total: rows[0]?.total ?? 0,
    newlyAdded: rows[0]?.newly_added ?? 0,
    windowDays,
    gaps: rows.map((row) => ({
      productId: Number(row.product_id),
      internalSku: row.internal_sku,
      productName: row.product_name,
      brand: row.brand,
      category: row.category,
      eanMpn: row.ean_mpn,
      ourPrice: Number(row.our_price),
      currency: row.currency ?? 'GBP',
      firstSeenAt: new Date(row.first_seen_at).toISOString(),
      ageDays: Math.floor(Number(row.age_days)),
      standing: row.standing,
    })),
  };
}
