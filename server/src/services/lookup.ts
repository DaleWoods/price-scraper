import { query } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import {
  ownSiteFor,
  readOwnProductBySku,
  readOwnProductPage,
  type OwnProduct,
} from '../ownSite/readOwnProduct.js';
import { skusForReference } from '../ownSite/ownIndex.js';
import { listCompetitors } from '../scraping/competitorRegistry.js';
import { startRun } from '../scraping/runner.js';
import type { Standing } from '../domain/types.js';
import { FAILED_CHECK, notReadAgain, priceDelta, standingOf } from './comparison.js';
import { resolveProducts } from './productLookup.js';

/**
 * Check a product: paste one of our URLs, a SKU, a manufacturer reference or a
 * barcode, and see which competitors sell the same product and for how much.
 *
 * The product is read from our own website — name, brand, price, reference —
 * so nothing has to be typed in. Each enabled competitor is then checked for
 * an exact match (same barcode, or same reference on a page naming the
 * brand). Nothing is reported on likeness of name alone.
 */

/** A message meant for the person using the page. */
export class LookupError extends Error {}

export async function startLookup(
  input: string,
  preferredFasciaCode?: string | null,
  startedBy: string | null = null,
): Promise<{ productId: number }> {
  const text = input.trim();
  if (!text) throw new LookupError('Enter a product URL, SKU, manufacturer reference or barcode.');

  let own: OwnProduct | null = null;
  let productId: number | null = null;

  if (/^https?:\/\//i.test(text)) {
    if (!ownSiteFor(text)) {
      throw new LookupError(
        "That address isn't one of our sites. Paste a product page from Goldsmiths, Mappin & Webb or Watches of Switzerland.",
      );
    }
    own = await readOwnProductPage(text);
    if (!own) throw new LookupError('There is no product at that address on our site.');
  } else {
    const { productIds } = await resolveProducts([text]);
    productId = productIds[0] ?? null;

    // Read the live page for the price on the site today and the reference,
    // which a feed does not always carry. By SKU — ours, or the one a
    // reference or barcode led to.
    let sku: string | null = /^[0-9]{6,10}$/.test(text) ? text : null;
    if (productId != null) {
      const { rows } = await query<{ internal_sku: string }>('SELECT internal_sku FROM products WHERE id = $1', [productId]);
      sku = rows[0]?.internal_sku ?? sku;
    }
    if (sku) {
      try {
        own = await readOwnProductBySku(sku, preferredFasciaCode);
      } catch (err) {
        // Our site being slow is no reason to refuse a product we already hold.
        if (productId == null) throw err;
        logger.warn('lookup', `could not read our own page for ${sku}: ${(err as Error).message}`);
      }
    }
    // A reference we do not hold: our own addresses carry the reference, so
    // find the product there.
    if (!own && productId == null && !/^[0-9]{12,14}$/.test(text.replace(/[\s-]/g, ''))) {
      for (const hit of await skusForReference(text, preferredFasciaCode)) {
        own = await readOwnProductBySku(hit.sku, hit.fasciaCode);
        if (own) break;
      }
    }
    if (!own && productId == null) {
      throw new LookupError(
        /^[0-9]{12,14}$/.test(text.replace(/[\s-]/g, ''))
          ? `We don't hold a product with barcode ${text} yet, and our website doesn't show barcodes to search by. Try its SKU, reference or address.`
          : `We couldn't find "${text}" on our sites or in our product feeds. Try its SKU, or paste the product's address from our website.`,
      );
    }
  }

  if (own) productId = await saveOwnProduct(own, productId);
  await query('UPDATE products SET looked_up_at = now(), delisted_at = NULL WHERE id = $1', [productId]);
  await startRun({ mode: 'both', productId, trigger: 'lookup', exclusive: false, startedBy });
  return { productId: productId! };
}

/** Store what our own page said, adding to a product we already hold rather than replacing it. */
export async function saveOwnProduct(own: OwnProduct, existingId: number | null): Promise<number> {
  const { rows } = await query<{ id: number }>(
    `INSERT INTO products
       (internal_sku, brand, product_name, ean_mpn, mpn, category, our_product_url, image_url, specs, source,
        our_lead_text, our_lead_days, our_lead_at)
     VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8::jsonb, 'manual', $9, $10, now())
     ON CONFLICT (internal_sku) DO UPDATE SET
       brand           = EXCLUDED.brand,
       product_name    = EXCLUDED.product_name,
       mpn             = COALESCE(products.mpn, EXCLUDED.mpn),
       ean_mpn         = COALESCE(products.ean_mpn, EXCLUDED.ean_mpn),
       category        = COALESCE(products.category, EXCLUDED.category),
       our_product_url = EXCLUDED.our_product_url,
       image_url       = EXCLUDED.image_url,
       our_lead_text   = EXCLUDED.our_lead_text,
       our_lead_days   = EXCLUDED.our_lead_days,
       our_lead_at     = now(),
       updated_at      = now()
     RETURNING id`,
    [
      own.sku,
      own.brand,
      own.name,
      own.mpn,
      own.category,
      own.url,
      own.imageUrl,
      JSON.stringify(own.mpn ? { reference_number: own.mpn } : {}),
      own.leadText ?? null,
      own.leadDays ?? null,
    ],
  );
  const id = existingId ?? rows[0]!.id;

  await query(
    `INSERT INTO fascia_prices (product_id, fascia_id, price, regular_price, on_sale, currency, product_url, in_stock)
     SELECT $1, f.id, $3, $4, $5, 'GBP', $6, $7 FROM fascias f WHERE f.code = $2
     ON CONFLICT (product_id, fascia_id) DO UPDATE SET
       price = EXCLUDED.price, regular_price = EXCLUDED.regular_price, on_sale = EXCLUDED.on_sale,
       product_url = EXCLUDED.product_url, in_stock = EXCLUDED.in_stock, imported_at = now()`,
    [id, own.fasciaCode, own.price, own.wasPrice, own.wasPrice != null, own.url, own.inStock],
  );
  return id;
}

export type CompetitorStatus = 'found' | 'checking' | 'not_found' | 'blocked' | 'error' | 'not_checked';

/**
 * Where a product stands in one particular check: the same facts as All
 * products, plus two that are about the check rather than the product.
 */
export type LookupStanding = Standing | 'checking' | 'could_not_check';

export interface LookupCompetitor {
  slug: string;
  name: string;
  /** Whether a logo is saved for this retailer; otherwise initials are shown. */
  hasLogo: boolean;
  status: CompetitorStatus;
  price: number | null;
  wasPrice: number | null;
  onSale: boolean;
  inStock: boolean | null;
  /** How soon it arrives, as their page states it, and that in days. */
  leadText: string | null;
  leadDays: number | null;
  url: string | null;
  title: string | null;
  seenAt: string | null;
  /** How the match was made: 'barcode' or 'reference'. */
  matchedOn: string | null;
  note: string | null;
}

export interface LookupResult {
  product: {
    id: number;
    sku: string;
    name: string;
    brand: string;
    category: string | null;
    mpn: string | null;
    gtin: string | null;
    url: string | null;
    imageUrl: string | null;
    siteName: string | null;
    price: number | null;
    wasPrice: number | null;
    /** Our price is a reduction on this site. */
    onSale: boolean;
    /** false: out of stock on our site. null: not known. */
    inStock: boolean | null;
    /** How soon it arrives, as our page states it, and that in days. */
    leadText: string | null;
    leadDays: number | null;
  };
  running: boolean;
  checkedAt: string | null;
  competitors: LookupCompetitor[];
  standing: LookupStanding;
  /** The cheapest competitor that has it in stock, and our price minus theirs. */
  cheapest: { slug: string; name: string; price: number; deltaAbs: number | null; deltaPct: number | null } | null;
}

/**
 * Where a product stands, from what this check has found so far.
 *
 * Worked out here, once, so the single result, the list, its totals and its
 * download cannot disagree with one another or with All products.
 */
export function standingOfLookup(
  product: Pick<LookupResult['product'], 'price' | 'inStock'>,
  competitors: LookupCompetitor[],
): Pick<LookupResult, 'standing' | 'cheapest'> {
  const found = competitors.filter((entry) => entry.status === 'found' && entry.price != null);
  const best = found
    .filter((entry) => entry.inStock !== false)
    .reduce<LookupCompetitor | null>((least, entry) => (least == null || entry.price! < least.price! ? entry : least), null);
  // Out of stock on our site: the price is still shown, but it is not one a
  // customer can pay today, so it is not compared.
  const ourPrice = product.inStock === false ? null : product.price;

  const settled = standingOf({
    ourPrice,
    ourInStock: product.inStock,
    cheapest: best?.price ?? null,
    priced: found.length > 0,
    listed: competitors.some((entry) => entry.status === 'error' && entry.url != null),
    lookedForEverywhere: competitors.length > 0 && competitors.every((entry) => entry.status === 'not_found'),
  });

  // Somebody cheaper has been found: nothing still to come can change that.
  // Anything else might, so it is not said until every competitor has answered.
  const waiting = competitors.some((entry) => entry.status === 'checking');
  const ours = settled === 'ours_out_of_stock' || settled === 'no_price';
  const standing: LookupStanding =
    waiting && settled !== 'higher' && !ours
      ? 'checking'
      : settled === 'not_checked' && competitors.some((entry) => entry.status === 'blocked' || entry.status === 'error')
        ? 'could_not_check'
        : settled;

  const gap = best && ourPrice != null ? priceDelta(ourPrice, best.price!) : null;
  return {
    standing,
    cheapest: best
      ? { slug: best.slug, name: best.name, price: best.price!, deltaAbs: gap?.deltaAbs ?? null, deltaPct: gap?.deltaPct ?? null }
      : null,
  };
}

export async function getLookup(productId: number, runId?: number | null): Promise<LookupResult | null> {
  let run = runId ?? null;
  if (run == null) {
    // Not part of a list: the product's own most recent check.
    const { rows } = await query<{ id: number }>(
      'SELECT id FROM scrape_runs WHERE product_id = $1 ORDER BY id DESC LIMIT 1',
      [productId],
    );
    run = rows[0] ? Number(rows[0].id) : null;
  }
  return (await getLookups([productId], run))[0] ?? null;
}

/** Which of our sites an address belongs to, for a product with no price row to say. */
export function siteFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/goldsmiths\./i.test(url)) return 'Goldsmiths';
  if (/mappinandwebb\./i.test(url)) return 'Mappin & Webb';
  if (/watches-of-switzerland\./i.test(url)) return 'Watches of Switzerland';
  return null;
}

/**
 * The results for many products at once, all from the same check.
 *
 * Five queries however long the list. Loading each product on its own took
 * five queries apiece — about 1,200 for a list of 247, every three seconds
 * while the page watched it — and on a small server the page never got its
 * answer: it sat on "Finding our products — 248 of 249" while the check ran
 * unseen behind it.
 */
export async function getLookups(productIds: number[], runId: number | null): Promise<LookupResult[]> {
  if (productIds.length === 0) return [];

  const { rows: products } = await query<{
    id: number;
    internal_sku: string;
    product_name: string;
    brand: string;
    mpn: string | null;
    gtin: string | null;
    ean_mpn: string | null;
    our_product_url: string | null;
    image_url: string | null;
    category: string | null;
    looked_for: string[];
    site_name: string | null;
    price: string | null;
    regular_price: string | null;
    on_sale: boolean | null;
    product_url: string | null;
    our_in_stock: boolean | null;
    oos_price: string | null;
    oos_url: string | null;
    oos_site: string | null;
    oos_known: boolean;
    our_lead_text: string | null;
    our_lead_days: number | null;
  }>(
    `SELECT p.*, f.name AS site_name, fp.price, fp.regular_price, fp.on_sale, fp.product_url,
            fp.in_stock AS our_in_stock,
            oos.price AS oos_price, oos.product_url AS oos_url, oos.site_name AS oos_site,
            (oos.product_id IS NOT NULL) AS oos_known
     FROM products p
     LEFT JOIN LATERAL (
       -- Goldsmiths first, then Mappin & Webb, then Watches of Switzerland:
       -- the same site for every product that site sells.
       SELECT x.* FROM fascia_prices x JOIN fascias xf ON xf.id = x.fascia_id
       WHERE x.product_id = p.id
       ORDER BY CASE xf.code WHEN '197' THEN 0 WHEN '439' THEN 1 WHEN '470' THEN 2 ELSE 3 END, x.imported_at DESC
       LIMIT 1
     ) fp ON TRUE
     LEFT JOIN fascias f ON f.id = fp.fascia_id
     LEFT JOIN LATERAL (
       SELECT o.product_id, o.price, o.product_url, ofa.name AS site_name
       FROM fascia_out_of_stock o JOIN fascias ofa ON ofa.id = o.fascia_id
       WHERE o.product_id = p.id
       ORDER BY CASE ofa.code WHEN '197' THEN 0 WHEN '439' THEN 1 WHEN '470' THEN 2 ELSE 3 END, o.recorded_at DESC
       LIMIT 1
     ) oos ON TRUE
     WHERE p.id = ANY($1::bigint[])`,
    [productIds],
  );

  const { rows: runs } =
    runId != null
      ? await query<{ id: number; status: string; started_at: string; finished_at: string | null }>(
          'SELECT id, status, started_at, finished_at FROM scrape_runs WHERE id = $1',
          [runId],
        )
      : { rows: [] };
  const run = runs[0] ?? null;
  const running = run?.status === 'running';

  const { rows: found } = await query<{
    product_id: number;
    competitor_id: number;
    competitor_url: string;
    competitor_title: string | null;
    evidence: { notes?: string[] } | null;
    price: string | null;
    was_price: string | null;
    promo: boolean | null;
    in_stock: boolean | null;
    lead_text: string | null;
    lead_days: number | null;
    observed_at: string | null;
    source_url: string | null;
  }>(
    `SELECT m.product_id, m.competitor_id, m.competitor_url, m.competitor_title, m.evidence,
            po.price, po.was_price, po.promo, po.in_stock, po.lead_text, po.lead_days,
            po.observed_at, po.source_url
     FROM product_matches m
     -- What they charge now, by the same definition every page uses. (It used
     -- to be looked up by match, which no index serves: every product on a
     -- list, every three seconds, read every price ever recorded.)
     LEFT JOIN current_competitor_prices po ON po.product_id = m.product_id AND po.competitor_id = m.competitor_id
     WHERE m.product_id = ANY($1::bigint[]) AND m.status = 'confirmed' AND m.flagged_at IS NULL`,
    [productIds],
  );
  const key = (productId: number, competitorId: number) => `${productId}:${competitorId}`;
  const foundBy = new Map(found.map((row) => [key(Number(row.product_id), Number(row.competitor_id)), row]));

  // While the check is running, what it has recorded so far. Once it is over,
  // the newest answer there is, whichever check that came from: a list opened
  // again next week should not still say a site didn't answer, when it has since.
  const { rows: items } = await query<{
    product_id: number;
    competitor_id: number;
    run_id: number;
    failed: boolean;
    error_kind: string | null;
    created_at: string;
  }>(
    `SELECT p.id AS product_id, c.id AS competitor_id, i.run_id, ${FAILED_CHECK} IS TRUE AS failed, i.error_kind, i.created_at
       FROM unnest($1::bigint[]) AS p(id)
       JOIN competitors c ON c.enabled
       JOIN LATERAL (
         SELECT run_id, status, error_kind, created_at FROM scrape_run_items
          WHERE product_id = p.id AND competitor_id = c.id AND ($2::bigint IS NULL OR run_id = $2)
          ORDER BY created_at DESC, id DESC LIMIT 1
       ) i ON TRUE`,
    [productIds, running ? run!.id : null],
  );
  const itemBy = new Map(items.map((row) => [key(Number(row.product_id), Number(row.competitor_id)), row]));

  const enabled = await listCompetitors(true);

  const byId = new Map(products.map((product) => [Number(product.id), product]));
  const results: LookupResult[] = [];
  // In the order asked for.
  for (const productId of productIds) {
    const product = byId.get(Number(productId));
    if (!product) continue;

    const competitors = enabled.map((competitor): LookupCompetitor => {
      const base: LookupCompetitor = {
        slug: competitor.slug,
        name: competitor.display_name,
        hasLogo: Boolean(competitor.has_logo),
        status: 'not_checked',
        price: null,
        wasPrice: null,
        onSale: false,
        inStock: null,
        leadText: null,
        leadDays: null,
        url: null,
        title: null,
        seenAt: null,
        matchedOn: null,
        note: null,
      };

      const match = foundBy.get(key(Number(product.id), Number(competitor.id)));
      const item = itemBy.get(key(Number(product.id), Number(competitor.id)));
      if (match) {
        const viaReference = (match.evidence?.notes ?? []).some((note) => /reference/i.test(note));
        return {
          ...base,
          status: match.price != null ? 'found' : running ? 'checking' : 'error',
          price: match.price != null ? Number(match.price) : null,
          wasPrice: match.was_price != null ? Number(match.was_price) : null,
          onSale: Boolean(match.promo),
          inStock: match.in_stock,
          leadText: match.in_stock === false ? null : match.lead_text,
          leadDays: match.in_stock === false ? null : match.lead_days,
          url: match.source_url ?? match.competitor_url,
          title: match.competitor_title,
          seenAt: match.observed_at,
          matchedOn: viaReference ? 'reference' : 'barcode',
          note:
            match.price != null
              ? notReadAgain(item, match.observed_at)
              : running
                ? null
                : 'Matched, but the price could not be read this time.',
        };
      }

      // "Not sold here" only once it has been properly looked for: a check cut
      // off by a restart, or by a site that stopped answering, has not
      // established anything. This check's own failure is always said, though,
      // even where an earlier one had looked and found nothing.
      const lookedFor = product.looked_for.some((id) => Number(id) === Number(competitor.id));
      if (item?.failed && (!lookedFor || Number(item.run_id) === Number(run?.id))) {
        if (item.error_kind === 'blocked' || item.error_kind === 'robots_disallowed') {
          return { ...base, status: 'blocked', note: 'This retailer turned the check away.' };
        }
        if (!running) return { ...base, status: 'error', note: 'The check failed this time.' };
      }
      return { ...base, status: running ? 'checking' : lookedFor ? 'not_found' : 'not_checked' };
    });

    // When any of this was last looked at, by this check or a later one.
    const looked = [
      run?.finished_at,
      ...enabled.flatMap((competitor) => {
        const pair = key(Number(product.id), Number(competitor.id));
        return [itemBy.get(pair)?.created_at, foundBy.get(pair)?.observed_at];
      }),
    ].flatMap((at) => (at ? [new Date(at).getTime()] : []));

    // No price to compare, but the feed says why: out of stock on our site.
    const outOfStock = product.price == null && product.oos_known;
    const price =
      product.price != null ? Number(product.price) : product.oos_price != null ? Number(product.oos_price) : null;
    const regular = product.regular_price != null ? Number(product.regular_price) : null;
    const inStock = outOfStock ? false : product.price != null ? (product.our_in_stock ?? true) : null;
    results.push({
      product: {
        id: Number(product.id),
        sku: product.internal_sku,
        name: product.product_name,
        brand: product.brand,
        category: product.category,
        mpn: product.mpn ?? (product.ean_mpn && !/^[0-9]{12,14}$/.test(product.ean_mpn) ? product.ean_mpn : null),
        gtin: product.gtin,
        url: product.product_url ?? product.oos_url ?? product.our_product_url,
        imageUrl: product.image_url,
        siteName:
          product.site_name ?? product.oos_site ?? siteFromUrl(product.product_url ?? product.our_product_url),
        inStock,
        // A delivery promise says nothing about something out of stock.
        leadText: inStock === false ? null : product.our_lead_text,
        leadDays: inStock === false ? null : product.our_lead_days,
        price,
        // A "was" price is only a sale when it is above today's price.
        wasPrice: regular != null && price != null && regular > price ? regular : null,
        onSale: product.on_sale === true || (regular != null && price != null && regular > price),
      },
      running,
      checkedAt: looked.length > 0 ? new Date(Math.max(...looked)).toISOString() : null,
      competitors,
      ...standingOfLookup({ price, inStock }, competitors),
    });
  }
  return results;
}

export async function recentLookups(limit = 12): Promise<
  { productId: number; sku: string; name: string; brand: string; lookedUpAt: string; found: number }[]
> {
  const { rows } = await query<{
    id: number;
    internal_sku: string;
    product_name: string;
    brand: string;
    looked_up_at: string;
    found: number;
    image_url: string | null;
  }>(
    `SELECT p.id, p.internal_sku, p.product_name, p.brand, p.looked_up_at, p.image_url,
            (SELECT count(*)::int FROM product_matches m
              WHERE m.product_id = p.id AND m.status = 'confirmed' AND m.flagged_at IS NULL) AS found
     FROM products p WHERE p.looked_up_at IS NOT NULL
     ORDER BY p.looked_up_at DESC LIMIT $1`,
    [limit],
  );
  return rows.map((row) => ({
    productId: Number(row.id),
    sku: row.internal_sku,
    name: row.product_name,
    brand: row.brand,
    lookedUpAt: row.looked_up_at,
    found: row.found,
    imageUrl: row.image_url,
  }));
}
