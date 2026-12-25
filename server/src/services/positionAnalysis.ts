import { query } from '../db/pool.js';

/**
 * Our prices against competitors' across a whole range: how many products are
 * cheaper with us, cheaper with them or the same, by brand, category and
 * competitor.
 *
 * Two conventions carried over from comparison.ts so the numbers agree with
 * every other page: a sub-penny difference is the same price rather than a
 * spurious "higher", and a percentage gap is always relative to *our* price,
 * because "they are 20% cheaper" naturally means 20% of what we charge.
 */

export interface PositionBreakdown {
  /** The brand, category or competitor this row describes. */
  key: string;
  /** Products where we hold a price and at least one competitor does too. */
  compared: number;
  lower: number;
  equal: number;
  higher: number;
  /** Share of compared products where a competitor is cheaper than us, 0–100. */
  higherPct: number;
  /** Median gap in pounds. Negative means we are cheaper. */
  medianGapAbs: number | null;
  /** Median gap as a percentage of our price. Negative means we are cheaper. */
  medianGapPct: number | null;
  /** The single widest gap where a competitor is cheaper than us. */
  worstGapAbs: number | null;
  worstGapSku: string | null;
}

export interface PositionTrendPoint {
  /** ISO date of the week beginning. */
  weekStart: string;
  compared: number;
  lower: number;
  equal: number;
  higher: number;
  higherPct: number;
}

/**
 * The same comparison, split by who was running a sale.
 *
 * "We are cheaper" is a different statement when it is only true because we
 * are mid-sale, or when it holds against competitors who are. The four rows
 * always add up to the overall figure.
 */
export interface BasisSplit {
  basis: 'like_for_like' | 'ours_promotional' | 'theirs_promotional' | 'both_promotional';
  compared: number;
  lower: number;
  equal: number;
  higher: number;
  higherPct: number;
}

export interface PositionAnalysis {
  fascia: { id: number; code: string; name: string } | null;
  generatedAt: string;
  overall: PositionBreakdown;
  byBrand: PositionBreakdown[];
  byCategory: PositionBreakdown[];
  byCompetitor: PositionBreakdown[];
  trend: PositionTrendPoint[];
  /** The same position, split by whether anyone was on promotion. */
  byBasis: BasisSplit[];
  /** Products we sell at this site but have no competitor price for at all. */
  uncovered: number;
}

const num = (value: string | number | null | undefined): number | null =>
  value == null ? null : Number(value);

interface BreakdownRow {
  key: string | null;
  compared: string | number;
  lower: string | number;
  equal: string | number;
  higher: string | number;
  median_gap_abs: string | number | null;
  median_gap_pct: string | number | null;
  worst_gap_abs: string | number | null;
  worst_gap_sku: string | null;
}

function toBreakdown(row: BreakdownRow, fallbackKey = 'Unspecified'): PositionBreakdown {
  const compared = Number(row.compared);
  const higher = Number(row.higher);
  return {
    key: row.key ?? fallbackKey,
    compared,
    lower: Number(row.lower),
    equal: Number(row.equal),
    higher,
    // Null would be more honest than 0 for an empty group, but a group only
    // exists here because it has at least one compared product.
    higherPct: compared === 0 ? 0 : Math.round((higher / compared) * 1000) / 10,
    medianGapAbs: num(row.median_gap_abs),
    medianGapPct: num(row.median_gap_pct),
    worstGapAbs: num(row.worst_gap_abs),
    worstGapSku: row.worst_gap_sku,
  };
}

/**
 * The shared base: one row per product, against the cheapest competitor who
 * actually has it in stock.
 *
 * Cheapest rather than average, because that is the price a customer compares
 * us to. Out of stock is excluded for the same reason — an unbuyable price is
 * not a competitive position, it is a listing.
 */
const BEST_PER_PRODUCT = `
  WITH pairs AS (
    SELECT p.id AS product_id,
           p.internal_sku,
           nullif(btrim(p.brand), '')    AS brand,
           nullif(btrim(p.category), '') AS category,
           fp.price AS our_price,
           fp.on_sale IS TRUE AS ours_promotional,
           l.competitor_id,
           l.price  AS their_price,
           l.promo IS TRUE AS theirs_promotional
    FROM products p
    JOIN our_live_prices fp ON fp.product_id = p.id AND fp.fascia_id = $1
    JOIN current_competitor_prices l ON l.product_id = p.id
    WHERE p.delisted_at IS NULL
      AND fp.price IS NOT NULL
      AND l.price IS NOT NULL
      AND l.in_stock IS DISTINCT FROM FALSE
  ),
  best AS (
    SELECT DISTINCT ON (product_id) *
    FROM pairs
    ORDER BY product_id, their_price ASC
  )
`;

/** The aggregate columns, shared by every breakdown so they cannot drift. */
const AGGREGATES = `
  count(*)                                              AS compared,
  count(*) FILTER (WHERE our_price < their_price - 0.005) AS lower,
  count(*) FILTER (WHERE abs(our_price - their_price) <= 0.005) AS equal,
  count(*) FILTER (WHERE our_price > their_price + 0.005) AS higher,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY our_price - their_price) AS median_gap_abs,
  percentile_cont(0.5) WITHIN GROUP (
    ORDER BY ((our_price - their_price) / nullif(our_price, 0)) * 100
  )                                                     AS median_gap_pct,
  max(our_price - their_price)                          AS worst_gap_abs,
  (array_agg(internal_sku ORDER BY our_price - their_price DESC))[1] AS worst_gap_sku
`;

export async function getPositionAnalysis(fasciaId: number): Promise<PositionAnalysis> {
  const { rows: fasciaRows } = await query<{ id: number; code: string; name: string }>(
    'SELECT id, code, name FROM fascias WHERE id = $1',
    [fasciaId],
  );

  const { rows: overallRows } = await query<BreakdownRow>(
    `${BEST_PER_PRODUCT} SELECT 'All products' AS key, ${AGGREGATES} FROM best`,
    [fasciaId],
  );

  const { rows: brandRows } = await query<BreakdownRow>(
    `${BEST_PER_PRODUCT}
     SELECT brand AS key, ${AGGREGATES} FROM best GROUP BY brand ORDER BY count(*) DESC`,
    [fasciaId],
  );

  const { rows: categoryRows } = await query<BreakdownRow>(
    `${BEST_PER_PRODUCT}
     SELECT category AS key, ${AGGREGATES} FROM best GROUP BY category ORDER BY count(*) DESC`,
    [fasciaId],
  );

  // Per competitor uses every pair, not the cheapest-only set: the question
  // here is "how does this retailer price against us across their range",
  // which the cheapest-wins filter would answer only for the ones they win.
  const { rows: competitorRows } = await query<BreakdownRow>(
    `${BEST_PER_PRODUCT}
     SELECT c.display_name AS key, ${AGGREGATES}
     FROM pairs
     JOIN competitors c ON c.id = pairs.competitor_id
     GROUP BY c.display_name
     ORDER BY count(*) DESC`,
    [fasciaId],
  );

  // Products we price and no competitor does: none of the figures above
  // describe them, so how many there are is reported beside those figures.
  const { rows: uncoveredRows } = await query<{ uncovered: string }>(
    `SELECT count(*)::text AS uncovered
     FROM products p
     JOIN our_live_prices fp ON fp.product_id = p.id AND fp.fascia_id = $1
     WHERE p.delisted_at IS NULL
       AND fp.price IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM current_competitor_prices po WHERE po.product_id = p.id
       )`,
    [fasciaId],
  );

  return {
    fascia: fasciaRows[0] ?? null,
    generatedAt: new Date().toISOString(),
    overall: toBreakdown(overallRows[0] ?? ({ key: 'All products', compared: 0, lower: 0, equal: 0, higher: 0, median_gap_abs: null, median_gap_pct: null, worst_gap_abs: null, worst_gap_sku: null } as BreakdownRow)),
    byBrand: brandRows.map((row) => toBreakdown(row, 'Unspecified brand')),
    byCategory: categoryRows.map((row) => toBreakdown(row, 'Uncategorised')),
    byCompetitor: competitorRows.map((row) => toBreakdown(row)),
    trend: await getPositionTrend(fasciaId),
    byBasis: await getBasisSplit(fasciaId),
    uncovered: Number(uncoveredRows[0]?.uncovered ?? 0),
  };
}

/**
 * The position split four ways by who was on promotion.
 *
 * Uses the same cheapest-in-stock base as everything else, so the four rows
 * sum to the overall figure rather than describing a different population.
 */
async function getBasisSplit(fasciaId: number): Promise<BasisSplit[]> {
  const { rows } = await query<{
    basis: BasisSplit['basis'];
    compared: string;
    lower: string;
    equal: string;
    higher: string;
  }>(
    `${BEST_PER_PRODUCT}
     SELECT CASE
              WHEN ours_promotional AND theirs_promotional THEN 'both_promotional'
              WHEN ours_promotional                        THEN 'ours_promotional'
              WHEN theirs_promotional                      THEN 'theirs_promotional'
              ELSE 'like_for_like'
            END AS basis,
            count(*)::text AS compared,
            count(*) FILTER (WHERE our_price < their_price - 0.005)::text AS lower,
            count(*) FILTER (WHERE abs(our_price - their_price) <= 0.005)::text AS equal,
            count(*) FILTER (WHERE our_price > their_price + 0.005)::text AS higher
     FROM best
     GROUP BY 1`,
    [fasciaId],
  );

  return rows.map((row) => {
    const compared = Number(row.compared);
    const higher = Number(row.higher);
    return {
      basis: row.basis,
      compared,
      lower: Number(row.lower),
      equal: Number(row.equal),
      higher,
      higherPct: compared === 0 ? 0 : Math.round((higher / compared) * 1000) / 10,
    };
  });
}

/**
 * The same comparison as it stood at the end of each week.
 *
 * Rebuilt rather than stored: each competitor's price is the last one read by
 * then, and ours is the last one recorded in `fascia_price_history` by then, or
 * what we charge now if our price has not changed since that record began. So
 * the earliest weeks understate how much our own side was moving, and the page
 * says so.
 *
 * Out of stock is judged on that last reading, like everywhere else: the last
 * price they *had stock at* could be months older than the week in question.
 *
 * One lookup by index for each price wanted. Working forwards from every price
 * ever read took 80 seconds on a year of nightly checks (20,000 products, 1.08
 * million prices), which is to say the page never opened.
 */
async function getPositionTrend(fasciaId: number, weeks = 12): Promise<PositionTrendPoint[]> {
  const { rows } = await query<{
    week_start: string;
    compared: string;
    lower: string;
    equal: string;
    higher: string;
  }>(
    `WITH weeks AS (
       SELECT week_start, week_start + interval '1 week' AS week_end
         FROM generate_series(
           date_trunc('week', now()) - ($2::int - 1) * interval '1 week',
           date_trunc('week', now()),
           interval '1 week'
         ) AS week_start
     ),
     pairs AS MATERIALIZED (
       SELECT fp.product_id, fp.price AS price_now, l.competitor_id
         FROM our_live_prices fp
         JOIN products p ON p.id = fp.product_id AND p.delisted_at IS NULL
         JOIN current_competitor_prices l ON l.product_id = fp.product_id
        WHERE fp.fascia_id = $1
     ),
     theirs AS (
       SELECT w.week_start, w.week_end, pairs.product_id, pairs.price_now, min(seen.price) AS their_price
         FROM weeks w
        CROSS JOIN pairs
        CROSS JOIN LATERAL (
          SELECT po.price, po.in_stock FROM competitor_prices po
           WHERE po.product_id = pairs.product_id AND po.competitor_id = pairs.competitor_id
             AND po.observed_at <= w.week_end
           ORDER BY po.observed_at DESC LIMIT 1
        ) seen
        WHERE seen.in_stock IS DISTINCT FROM FALSE
        GROUP BY w.week_start, w.week_end, pairs.product_id, pairs.price_now
     ),
     snapshots AS (
       SELECT theirs.week_start, theirs.their_price,
              CASE WHEN held.id IS NULL THEN theirs.price_now ELSE held.price END AS our_price
         FROM theirs
         LEFT JOIN LATERAL (
           SELECT h.id, h.price FROM fascia_price_history h
            WHERE h.product_id = theirs.product_id AND h.fascia_id = $1 AND h.recorded_at <= theirs.week_end
            ORDER BY h.recorded_at DESC LIMIT 1
         ) held ON TRUE
     )
     SELECT to_char(week_start, 'YYYY-MM-DD') AS week_start,
            count(*)::text AS compared,
            count(*) FILTER (WHERE our_price < their_price - 0.005)::text AS lower,
            count(*) FILTER (WHERE abs(our_price - their_price) <= 0.005)::text AS equal,
            count(*) FILTER (WHERE our_price > their_price + 0.005)::text AS higher
     FROM snapshots
     WHERE our_price IS NOT NULL
     GROUP BY week_start
     ORDER BY week_start`,
    [fasciaId, weeks],
  );

  return rows.map((row) => {
    const compared = Number(row.compared);
    const higher = Number(row.higher);
    return {
      weekStart: row.week_start,
      compared,
      lower: Number(row.lower),
      equal: Number(row.equal),
      higher,
      higherPct: compared === 0 ? 0 : Math.round((higher / compared) * 1000) / 10,
    };
  });
}
