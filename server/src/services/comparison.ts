import { query } from '../db/pool.js';
import type { ComparisonBasis, ComparisonRow, PricePosition, Product, RowCompetitorPrice, Standing } from '../domain/types.js';

/** Treat sub-penny differences as level rather than a spurious "higher". */
const EQUALITY_EPSILON = 0.005;

/**
 * Is this comparison like for like?
 *
 * A promotion on either side makes the gap temporary rather than structural,
 * and which side is promoting decides which way it is misleading. Reported per
 * competitor rather than per product, because we can be mid-promotion against
 * one retailer's sale and another's regular price at the same moment.
 */
export function comparisonBasis(ourOnSale: boolean, theirsPromo: boolean): ComparisonBasis {
  if (ourOnSale && theirsPromo) return 'both_promotional';
  if (ourOnSale) return 'ours_promotional';
  if (theirsPromo) return 'theirs_promotional';
  return 'like_for_like';
}

export function classifyPosition(ourPrice: number, competitorPrice: number): PricePosition {
  const delta = ourPrice - competitorPrice;
  if (Math.abs(delta) < EQUALITY_EPSILON) return 'equal';
  return delta < 0 ? 'lower' : 'higher';
}

/**
 * The one place "how much cheaper/dearer" gets computed, so the Comparison
 * page and an undercut alert for the identical pair of prices always agree.
 * They used to compute this separately with different denominators —
 * comparison.ts against the competitor's price, alerts.ts against ours — so
 * the same £20-cheaper gap read as two different percentages depending on
 * which page you were looking at. Percentage is always relative to *our*
 * price: "they are 20% cheaper than us" naturally means 20% of what we
 * charge, and that is the number an undercut alert already promised.
 */
export function priceDelta(
  ourPrice: number,
  competitorPrice: number,
): { deltaAbs: number; deltaPct: number } {
  const deltaAbs = round2(ourPrice - competitorPrice);
  const deltaPct = ourPrice !== 0 ? round2((deltaAbs / ourPrice) * 100) : 0;
  return { deltaAbs, deltaPct };
}

/** The order products are listed in, and every state there is. */
export const STANDINGS: Standing[] = [
  'higher',
  'equal',
  'lower',
  'unavailable',
  'listed',
  'ours_out_of_stock',
  'no_price',
  'not_sold',
  'not_checked',
];

/**
 * Where one product stands, from what is known of it.
 *
 * The same rule as the SQL in selectProducts below, which settles it for a
 * whole range at once; allProducts.test.ts holds the two to the same answers.
 */
export function standingOf(row: {
  /** Our live price: null when there is none, or when we are out of stock. */
  ourPrice: number | null;
  /** False when our own site lists it as out of stock. */
  ourInStock: boolean | null;
  /** The cheapest competitor price that can be bought today. */
  cheapest: number | null;
  /** At least one competitor has a price for it, in stock or not. */
  priced: boolean;
  /** At least one competitor lists it. */
  listed: boolean;
  /** It has been looked for at every competitor. */
  lookedForEverywhere: boolean;
}): Standing {
  if (row.ourPrice == null) return row.ourInStock === false ? 'ours_out_of_stock' : 'no_price';
  if (row.cheapest != null) return classifyPosition(row.ourPrice, row.cheapest);
  if (row.priced) return 'unavailable';
  if (row.listed) return 'listed';
  return row.lookedForEverywhere ? 'not_sold' : 'not_checked';
}

export interface ComparisonFilters {
  /** Which of our fascias to price against. Defaults to the first enabled one. */
  fasciaCode?: string | null;
  brand?: string | null;
  category?: string | null;
  /** Only the products in this one state. */
  standing?: Standing | null;
  search?: string | null;
  limit?: number;
  offset?: number;
}

/** A competitor that is switched on, in the order its column appears. */
export interface WatchedCompetitor {
  id: number;
  name: string;
  slug: string;
  hasLogo: boolean;
}

export interface ComparisonPage {
  rows: ComparisonRow[];
  /** How many products are being shown, of which `rows` is one page. */
  total: number;
  /** How many the site, brand, category and search select, whichever state is being shown. */
  products: number;
  /** How many of those are in each state. They always add up to `products`. */
  counts: Record<Standing, number>;
  competitors: WatchedCompetitor[];
}

/** Every competitor that is switched on, in the order their columns appear. */
export async function watchedCompetitors(): Promise<WatchedCompetitor[]> {
  const { rows } = await query<{ id: number; display_name: string; slug: string; has_logo: boolean }>(
    `SELECT id, display_name, slug, (logo_data IS NOT NULL) AS has_logo
     FROM competitors WHERE enabled ORDER BY display_name`,
  );
  return rows.map((row) => ({ id: Number(row.id), name: row.display_name, slug: row.slug, hasLogo: row.has_logo }));
}

export interface Selection {
  /** A SELECT of id, standing, gap, brand and product_name for every product the filters select. */
  sql: string;
  params: unknown[];
  fascia: { id: number; code: string; name: string } | null;
  competitors: WatchedCompetitor[];
}

/**
 * Every product the filters select, and where each one stands.
 *
 * Settled in the database rather than here, over the whole selection: the
 * tiles must count every product and not just the page being looked at, and a
 * range is tens of thousands of products on a server with a tenth of a
 * processor. Only the rows about to be shown are then loaded in full.
 */
export async function selectProducts(filters: ComparisonFilters): Promise<Selection> {
  // Prices are per fascia, so which one we are comparing against decides
  // "our price" for every row on the page.
  const { rows: fasciaRows } = await query<{ id: number; code: string; name: string }>(
    `SELECT id, code, name FROM fascias
     WHERE enabled AND ($1::text IS NULL OR code = $1)
     ORDER BY code LIMIT 1`,
    [filters.fasciaCode ?? null],
  );
  const fascia = fasciaRows[0] ?? null;
  const competitors = await watchedCompetitors();

  const params: unknown[] = [fascia?.id ?? null, competitors.map((competitor) => competitor.id)];

  const conditions: string[] = [
    // What none of our feeds has any more is left out. What this site's feed
    // lists as out of stock is not: with no price to sell it at anywhere it
    // counts as delisted, and is not checked, but it is still in the range.
    '(p.delisted_at IS NULL OR oos.product_id IS NOT NULL)',
    // The range of the site that was chosen: what it has a price for, and what
    // it lists as out of stock. A product sold only at another of our sites is
    // not part of it, and counting it here made "All products" the same number
    // whichever site was picked. One that no site has (added by hand) belongs
    // to none, so it shows whichever is chosen rather than nowhere.
    `(own.price IS NOT NULL OR oos.product_id IS NOT NULL
      OR NOT EXISTS (SELECT 1 FROM fascia_prices x WHERE x.product_id = p.id AND x.price IS NOT NULL
                     UNION ALL
                     SELECT 1 FROM fascia_out_of_stock x WHERE x.product_id = p.id))`,
  ];
  if (filters.brand) {
    params.push(filters.brand);
    conditions.push(`lower(p.brand) = lower($${params.length})`);
  }
  if (filters.category) {
    params.push(filters.category);
    conditions.push(`lower(coalesce(p.category, '')) = lower($${params.length})`);
  }
  if (filters.search) {
    params.push(`%${filters.search}%`);
    const index = params.length;
    params.push(filters.search);
    conditions.push(
      // Barcodes and references are also compared on their letters and digits
      // alone, so "220.13.41" finds a product held as "22013412110001", and a
      // barcode typed without its leading zero still finds it. $n holds the
      // term wrapped in % for ILIKE; the raw term is $n + 1.
      `(p.product_name ILIKE $${index} OR p.internal_sku ILIKE $${index} OR p.brand ILIKE $${index}
        OR coalesce(p.ean_mpn, '') ILIKE $${index} OR coalesce(p.gtin, '') ILIKE $${index}
        OR coalesce(p.mpn, '') ILIKE $${index}
        OR (length(ident_key($${index + 1})) >= 5
            AND strpos(ident_key(p.mpn), ident_key($${index + 1})) > 0)
        OR (length(gtin_key($${index + 1})) >= 8
            AND gtin_key(coalesce(p.gtin, p.ean_mpn)) = gtin_key($${index + 1})))`,
    );
  }

  const sql = `SELECT p.id, p.brand, p.product_name,
            CASE
              WHEN live.price IS NULL AND (own.in_stock IS FALSE OR oos.product_id IS NOT NULL) THEN 'ours_out_of_stock'
              WHEN live.price IS NULL THEN 'no_price'
              WHEN abs(live.price - theirs.price) < ${EQUALITY_EPSILON} THEN 'equal'
              WHEN theirs.price < live.price THEN 'higher'
              WHEN theirs.price > live.price THEN 'lower'
              WHEN theirs.product_id IS NOT NULL THEN 'unavailable'
              WHEN listed.product_id IS NOT NULL THEN 'listed'
              WHEN cardinality($2::bigint[]) > 0 AND p.looked_for @> $2::bigint[] THEN 'not_sold'
              ELSE 'not_checked'
            END AS standing,
            abs(live.price - theirs.price) / NULLIF(live.price, 0) AS gap
       FROM products p
       LEFT JOIN fascia_prices own ON own.product_id = p.id AND own.fascia_id = $1
       LEFT JOIN our_live_prices live ON live.product_id = p.id AND live.fascia_id = $1
       LEFT JOIN fascia_out_of_stock oos ON oos.product_id = p.id AND oos.fascia_id = $1
       -- The cheapest that can be bought today. Null, with the row still
       -- there, when every one of them is out of stock.
       LEFT JOIN (SELECT product_id, min(price) FILTER (WHERE in_stock IS NOT FALSE) AS price
                    FROM current_competitor_prices GROUP BY product_id) theirs ON theirs.product_id = p.id
       LEFT JOIN (SELECT DISTINCT m.product_id
                    FROM product_matches m JOIN competitors c ON c.id = m.competitor_id AND c.enabled
                   WHERE m.status = 'confirmed' AND m.flagged_at IS NULL) listed ON listed.product_id = p.id
      WHERE ${conditions.join(' AND ')}`;
  return { sql, params, fascia, competitors };
}

/** By state, in the order of STANDINGS; within one, the widest gap first; then by name. */
const LISTING_ORDER = `array_position(ARRAY['${STANDINGS.join("','")}'], standing),
  gap DESC NULLS LAST, brand, product_name, id`;

/**
 * Comparison view (Spec §5.5): our price against each competitor's latest, with
 * the gap in pounds and per cent, and where each product stands.
 */
export async function getComparison(filters: ComparisonFilters = {}): Promise<ComparisonPage> {
  const selection = await selectProducts(filters);
  const params = [...selection.params, filters.standing ?? null, Math.max(filters.offset ?? 0, 0), Math.max(filters.limit ?? 100, 1)];
  const at = selection.params.length;

  // One query for the counts and the page, so both describe the same moment.
  const { rows } = await query<{ standing: Standing; products: number | null; id: number | null }>(
    `WITH selected AS MATERIALIZED (${selection.sql}),
     shown AS (
       SELECT id, standing, row_number() OVER (ORDER BY ${LISTING_ORDER}) AS place
         FROM selected WHERE $${at + 1}::text IS NULL OR standing = $${at + 1}
     )
     SELECT standing, count(*)::int AS products, NULL::bigint AS id, 0::bigint AS place FROM selected GROUP BY standing
     UNION ALL
     SELECT standing, NULL, id, place FROM shown
      WHERE place > $${at + 2}::bigint AND place <= $${at + 2}::bigint + $${at + 3}::bigint
     ORDER BY place`,
    params,
  );

  const counts = Object.fromEntries(STANDINGS.map((standing) => [standing, 0])) as Record<Standing, number>;
  const page: { id: number; standing: Standing }[] = [];
  for (const row of rows) {
    if (row.id == null) counts[row.standing] = row.products ?? 0;
    else page.push({ id: Number(row.id), standing: row.standing });
  }
  const products = Object.values(counts).reduce((sum, count) => sum + count, 0);

  return {
    rows: await buildRows(page, selection.fascia?.id ?? null),
    total: filters.standing ? counts[filters.standing] : products,
    products,
    counts,
    competitors: selection.competitors,
  };
}

/** How many products are loaded at a time for a download. */
const DOWNLOAD_CHUNK = 500;

export interface ComparisonDownload {
  total: number;
  competitors: WatchedCompetitor[];
  siteName: string | null;
  /** The rows, in the order the page lists them, a few hundred at a time. */
  rows: AsyncGenerator<ComparisonRow>;
}

/**
 * Every row the filters select, for a download: all of them, however many.
 *
 * Only the list of products is held; the rows themselves are loaded a few
 * hundred at a time and let go once written. A whole range at once does not
 * fit beside a running check on the smallest server.
 */
export async function downloadComparison(filters: ComparisonFilters): Promise<ComparisonDownload> {
  const selection = await selectProducts(filters);
  const { rows: selected } = await query<{ id: number; standing: Standing }>(
    `WITH selected AS (${selection.sql})
     SELECT id, standing FROM selected
      WHERE $${selection.params.length + 1}::text IS NULL OR standing = $${selection.params.length + 1}
      ORDER BY ${LISTING_ORDER}`,
    [...selection.params, filters.standing ?? null],
  );

  async function* rows(): AsyncGenerator<ComparisonRow> {
    for (let from = 0; from < selected.length; from += DOWNLOAD_CHUNK) {
      yield* await buildRows(selected.slice(from, from + DOWNLOAD_CHUNK), selection.fascia?.id ?? null, false);
    }
  }
  return {
    total: selected.length,
    competitors: selection.competitors,
    siteName: selection.fascia?.name ?? null,
    rows: rows(),
  };
}

/**
 * A check that came back without an answer: it failed, or their site turned us
 * away before it got to this product. (A page that turned out to be a
 * different product is an answer, just not a useful one.) For a row of
 * scrape_run_items called `i`.
 */
export const FAILED_CHECK = `((i.status = 'error' AND i.error_kind IS DISTINCT FROM 'identity_mismatch') OR i.error_kind = 'blocked')`;

type ProductRow = Product & { looked_for: string[] };

interface LatestObservationRow {
  product_id: number;
  competitor_id: number;
  competitor_name: string;
  price: number;
  was_price: number | null;
  promo: boolean;
  in_stock: boolean | null;
  lead_text: string | null;
  lead_days: number | null;
  source_url: string;
  observed_at: string;
}

/** Load the products named, in the order given, with every competitor's latest price against ours. */
export async function buildRows(
  wanted: { id: number; standing: Standing }[],
  fasciaId: number | null,
  withSpecs = true,
): Promise<ComparisonRow[]> {
  if (wanted.length === 0) return [];
  const productIds = wanted.map((row) => Number(row.id));

  const [{ rows: products }, { rows: observations }, { rows: listed }, { rows: failed }] = await Promise.all([
    query<ProductRow>(
      `SELECT p.id, p.internal_sku, p.brand, p.product_name, p.ean_mpn, p.gtin, p.mpn, p.category, p.image_url, p.source,
              -- Per-fascia when we have it — the same SKU can have a different
              -- page at each of our sites — falling back to the single shared
              -- column for a product with no fascia_prices row at all.
              COALESCE(own.product_url, oos.product_url, p.our_product_url) AS our_product_url,
              ${withSpecs ? 'p.specs' : `'{}'::jsonb AS specs`}, p.created_at, p.updated_at, p.looked_for,
              live.price          AS our_price,
              live.regular_price  AS our_was_price,
              live.on_sale        AS our_on_sale,
              CASE WHEN live.price IS NOT NULL THEN TRUE
                   WHEN own.in_stock IS FALSE OR oos.product_id IS NOT NULL THEN FALSE END AS our_in_stock,
              CASE WHEN live.price IS NULL THEN COALESCE(own.price, oos.price) END AS our_out_of_stock_price,
              -- A delivery promise says nothing about something out of stock.
              CASE WHEN live.price IS NOT NULL THEN p.our_lead_text END AS our_lead_text,
              CASE WHEN live.price IS NOT NULL THEN p.our_lead_days END AS our_lead_days,
              COALESCE(own.currency, p.currency) AS currency
         FROM products p
         LEFT JOIN fascia_prices own ON own.product_id = p.id AND own.fascia_id = $2
         LEFT JOIN our_live_prices live ON live.product_id = p.id AND live.fascia_id = $2
         LEFT JOIN fascia_out_of_stock oos ON oos.product_id = p.id AND oos.fascia_id = $2
        WHERE p.id = ANY($1::bigint[])`,
      [productIds, fasciaId],
    ),
    // What each competitor charges now: the latest price that counts, by the
    // same definition every other page uses (migration 031).
    query<LatestObservationRow>(
      `SELECT o.product_id, o.competitor_id, c.display_name AS competitor_name,
              o.price, o.was_price, o.promo, o.in_stock, o.lead_text, o.lead_days, o.source_url, o.observed_at
         FROM current_competitor_prices o
         JOIN competitors c ON c.id = o.competitor_id
        WHERE o.product_id = ANY($1::bigint[])
        ORDER BY o.product_id, c.display_name`,
      [productIds],
    ),
    // Pages known to be this product that have given no price: "listed, no
    // price read", which is not the same as "not sold here".
    query<{ product_id: number; competitor_id: number; competitor_url: string }>(
      `SELECT m.product_id, m.competitor_id, m.competitor_url
         FROM product_matches m
         JOIN competitors c ON c.id = m.competitor_id AND c.enabled
        WHERE m.product_id = ANY($1::bigint[]) AND m.status = 'confirmed' AND m.flagged_at IS NULL`,
      [productIds],
    ),
    // Looked for, but the check failed: "couldn't check" is not "not checked yet".
    query<{ product_id: number; competitor_id: number; reason: string | null }>(
      `SELECT p.id AS product_id, c.id AS competitor_id, i.error AS reason
         FROM products p
         JOIN competitors c ON c.enabled AND NOT (c.id = ANY(p.looked_for))
         JOIN LATERAL (SELECT status, error_kind, error FROM scrape_run_items
                        WHERE product_id = p.id AND competitor_id = c.id
                        ORDER BY created_at DESC LIMIT 1) i ON TRUE
        WHERE p.id = ANY($1::bigint[]) AND ${FAILED_CHECK}`,
      [productIds],
    ),
  ]);

  const byId = new Map(products.map((product) => [Number(product.id), product]));
  const observationsOf = groupBy(observations, (row) => Number(row.product_id));
  const listedAt = groupBy(listed, (row) => Number(row.product_id));
  const failedAt = groupBy(failed, (row) => Number(row.product_id));

  return wanted.flatMap(({ id, standing }): ComparisonRow[] => {
    const found = byId.get(Number(id));
    // Deleted in the moment between choosing the page and loading it.
    if (!found) return [];
    const { looked_for: lookedFor, ...product } = found;

    // Out of stock with us, our listed price is still shown, and so is how far
    // each competitor is from it. It just does not count towards where we stand.
    const shownPrice = product.our_price ?? product.our_out_of_stock_price ?? null;
    const competitors = (observationsOf.get(Number(id)) ?? []).map((observation) =>
      competitorPrice(observation, shownPrice, product.our_on_sale === true),
    );

    // An unbuyable price is shown but is not somebody undercutting us.
    const cheapest = competitors
      .filter((entry) => entry.price != null && entry.inStock !== false)
      .reduce<RowCompetitorPrice | null>((best, entry) => (best == null || entry.price! < best.price! ? entry : best), null);
    const live = product.our_price != null;
    const pricedAt = new Set(competitors.map((entry) => entry.competitorId));
    const listedNoPrice = (listedAt.get(Number(id)) ?? [])
      .map((row) => ({ competitorId: Number(row.competitor_id), url: row.competitor_url }))
      .filter((page) => !pricedAt.has(page.competitorId));
    const answered = new Set([...pricedAt, ...listedNoPrice.map((page) => page.competitorId)]);

    return [
      {
        product: product as Product,
        standing,
        bestCompetitorPrice: cheapest?.price ?? null,
        bestCompetitorId: cheapest?.competitorId ?? null,
        bestCompetitorName: cheapest?.competitorName ?? null,
        observedAt: cheapest?.observedAt ?? null,
        deltaAbs: live ? (cheapest?.deltaAbs ?? null) : null,
        deltaPct: live ? (cheapest?.deltaPct ?? null) : null,
        competitors,
        listedNoPrice,
        couldNotCheck: (failedAt.get(Number(id)) ?? [])
          .map((row) => ({ competitorId: Number(row.competitor_id), reason: row.reason }))
          .filter((failure) => !answered.has(failure.competitorId)),
        lookedFor: lookedFor.map(Number),
      },
    ];
  });
}

/** One competitor's latest price, against ours when there is one to set it against. */
function competitorPrice(observation: LatestObservationRow, ourPrice: number | null, ourOnSale: boolean): RowCompetitorPrice {
  const { deltaAbs, deltaPct } =
    ourPrice != null ? priceDelta(ourPrice, observation.price) : { deltaAbs: null, deltaPct: null };
  return {
    competitorId: Number(observation.competitor_id),
    competitorName: observation.competitor_name,
    price: observation.price,
    wasPrice: observation.was_price,
    promo: observation.promo,
    inStock: observation.in_stock,
    // A delivery promise on the page of something that is out of stock is the
    // shop's general one, not about this product.
    leadText: observation.in_stock === false ? null : observation.lead_text,
    leadDays: observation.in_stock === false ? null : observation.lead_days,
    position: ourPrice != null ? classifyPosition(ourPrice, observation.price) : null,
    basis: comparisonBasis(ourOnSale, observation.promo === true),
    deltaAbs,
    deltaPct,
    observedAt: observation.observed_at,
    // So every price on the page can be a link to the page it came from.
    sourceUrl: observation.source_url,
  };
}

function groupBy<T>(rows: T[], keyOf: (row: T) => number): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Why a price is older than the last check: their page was asked for again
 * since, and gave none. Null when the price is from the last time of asking.
 */
export function notReadAgain(
  lastTry: { failed: boolean | null; error_kind: string | null; created_at: string | null } | undefined,
  seenAt: string | null,
): string | null {
  if (!lastTry?.failed || lastTry.created_at == null || seenAt == null) return null;
  if (new Date(lastTry.created_at) <= new Date(seenAt)) return null;
  switch (lastTry.error_kind) {
    case 'not_found':
      return 'Their page was not there at the last check.';
    case 'no_price_found':
    case 'implausible_price':
      return 'Their page showed no price at the last check.';
    case 'blocked':
    case 'robots_disallowed':
      return 'They turned the last check away.';
    default:
      return 'Their page could not be read at the last check.';
  }
}

/** What one competitor has for one product, in the words the pages use. */
export type CoverageStatus = 'priced' | 'listed' | 'not_sold' | 'could_not_check' | 'not_checked';

export interface CoverageEntry {
  competitorId: number;
  competitorName: string;
  competitorSlug: string;
  competitorHasLogo: boolean;
  status: CoverageStatus;
  /** Why there is no price, or why the one there is was not read again, in a sentence. */
  reason: string | null;
  /** The page they list it on, when one is known. */
  url: string | null;
  /** When the app last looked at this competitor for this product, whatever came of it. */
  lastCheckedAt: string | null;
}

const dayOf = (at: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'long' }).format(new Date(at));

/**
 * Every competitor's outcome for one product, for the panel that opens beside
 * All products: the price itself is on the row already, so this is mostly why
 * the others have none.
 */
export async function getProductCoverage(productId: number): Promise<{ competitors: CoverageEntry[] }> {
  const { rows } = await query<{
    competitor_id: number;
    competitor_name: string;
    competitor_slug: string;
    competitor_has_logo: boolean;
    competitor_brands: string[] | null;
    brand: string;
    looked_for: boolean;
    price_url: string | null;
    priced_at: string | null;
    match_url: string | null;
    gone_at: string | null;
    item_failed: boolean | null;
    item_error_kind: string | null;
    item_error: string | null;
    item_at: string | null;
  }>(
    `SELECT c.id AS competitor_id, c.display_name AS competitor_name, c.slug AS competitor_slug,
            (c.logo_data IS NOT NULL) AS competitor_has_logo, c.brands AS competitor_brands,
            p.brand, (c.id = ANY(p.looked_for)) AS looked_for,
            o.source_url AS price_url, o.observed_at AS priced_at, m.competitor_url AS match_url,
            (SELECT max(g.gone_at) FROM product_matches g
              WHERE g.product_id = p.id AND g.competitor_id = c.id AND g.status = 'gone') AS gone_at,
            ${FAILED_CHECK} AS item_failed, i.error_kind AS item_error_kind, i.error AS item_error,
            i.created_at AS item_at
       FROM products p
       CROSS JOIN competitors c
       LEFT JOIN current_competitor_prices o ON o.product_id = p.id AND o.competitor_id = c.id
       LEFT JOIN product_matches m ON m.product_id = p.id AND m.competitor_id = c.id
             AND m.status = 'confirmed' AND m.flagged_at IS NULL
       LEFT JOIN LATERAL (
         SELECT status, error_kind, error, created_at FROM scrape_run_items
          WHERE product_id = p.id AND competitor_id = c.id
          ORDER BY created_at DESC LIMIT 1
       ) i ON TRUE
      WHERE p.id = $1 AND c.enabled
      ORDER BY c.display_name`,
    [productId],
  );

  return {
    competitors: rows.map((row): CoverageEntry => {
      const base = {
        competitorId: Number(row.competitor_id),
        competitorName: row.competitor_name,
        competitorSlug: row.competitor_slug,
        competitorHasLogo: row.competitor_has_logo,
        url: row.price_url ?? row.match_url,
        lastCheckedAt: row.item_at,
      };
      if (row.price_url != null) {
        const lastTry = { failed: row.item_failed, error_kind: row.item_error_kind, created_at: row.item_at };
        return { ...base, status: 'priced', reason: notReadAgain(lastTry, row.priced_at), lastCheckedAt: row.priced_at };
      }
      if (row.match_url != null) {
        return {
          ...base,
          status: 'listed',
          reason: `${row.competitor_name} lists it, but their page has not given a price we could read.`,
        };
      }
      const gone = row.gone_at ? `Their page for it was taken down (${dayOf(row.gone_at)}). ` : '';
      if (row.looked_for) {
        const brands = row.competitor_brands ?? [];
        const stocksBrand = brands.length === 0 || brands.some((brand) => brand.toLowerCase() === row.brand.toLowerCase());
        return {
          ...base,
          status: 'not_sold',
          reason: !stocksBrand
            ? `${row.competitor_name} is set up here as not selling ${row.brand}.`
            : gone
              ? `${gone}Nothing else they list has the same barcode or reference.`
              : 'Looked for, and nothing they list has the same barcode or reference.',
        };
      }
      if (row.item_error_kind === 'identity_mismatch') {
        return {
          ...base,
          status: 'not_checked',
          reason:
            'The page we had for it now shows a different product, so its price no longer counts. ' +
            'The next check looks for the right page.',
        };
      }
      if (row.item_failed) {
        return {
          ...base,
          status: 'could_not_check',
          reason: row.item_error ? `The last check failed: ${row.item_error}` : 'The last check failed.',
        };
      }
      return {
        ...base,
        status: 'not_checked',
        reason: gone || row.item_at ? `${gone}To be looked for again at the next check.` : 'Not looked for here yet.',
      };
    }),
  };
}

/** Observation history for one product, for the drill-in panel. */
export async function getProductHistory(productId: number, limit = 200) {
  const { rows } = await query(
    `SELECT o.id, o.competitor_id, c.display_name AS competitor_name, c.slug AS competitor_slug,
            (c.logo_data IS NOT NULL) AS competitor_has_logo,
            o.price, o.was_price, o.promo, o.in_stock, o.source_url, o.observed_at
     FROM competitor_prices o
     JOIN competitors c ON c.id = o.competitor_id
     WHERE o.product_id = $1
     ORDER BY o.observed_at DESC
     LIMIT $2`,
    [productId, Math.min(limit, 1000)],
  );
  return rows;
}
