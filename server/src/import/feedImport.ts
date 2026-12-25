import { withTransaction } from '../db/pool.js';
import { canonicalAttributeName } from '../matching/attributes.js';
import { ownSiteFor } from '../ownSite/readOwnProduct.js';
import { openTabular } from './parseTabular.js';

/**
 * Google Shopping feed import.
 *
 * One feed per fascia, carrying both product content and the price that fascia
 * actually shows. This is a better source than the SAP exports it replaces: the
 * prices are the ones on the website rather than condition records needing
 * precedence rules applied, and every row carries the live product URL.
 */

export interface FeedImportResult {
  totalRows: number;
  /** Blank padding rows and stray repeated header rows, skipped silently. */
  skippedBlank: number;
  skippedHeaderRepeat: number;
  productsCreated: number;
  productsUpdated: number;
  pricesWritten: number;
  onSale: number;
  /** Cheaper sale prices whose effective window has not opened, or has closed. */
  saleNotYetActive: number;
  /** Rows whose price could not be read, or which had no usable SKU. */
  failed: number;
  errors: { row: number; id: string | null; error: string }[];
  /** Identifiers Excel destroyed into scientific notation, so unusable for matching. */
  damagedGtin: number;
  damagedMpn: number;
  /** Products carrying a usable EAN/MPN — the strongest matching key. */
  withUsableIdentifier: number;
  /** price_visible=FALSE: no price shown to customers, so none recorded. */
  priceHidden: number;
  /** availability is not an in-stock value: no price recorded, same as price_visible=FALSE. */
  outOfStock: number;
  availability: Record<string, number>;
  fascia: { code: string; name: string };
  /** Prices this fascia no longer lists, removed because the feed is authoritative. */
  stalePricesRemoved: number;
  /** Products no longer in any fascia's latest feed, so no longer scanned. */
  productsDelisted: number;
  /** Products the feed brought back after a previous absence. */
  productsRelisted: number;
  feedImportId: number;
}

/**
 * Excel turns long numeric identifiers into scientific notation ("7.32E+11"),
 * destroying them. Such a value must never be stored as an EAN: it would not
 * match the real barcode, and could collide with another mangled one.
 */
export function isDamagedIdentifier(value: string): boolean {
  return /^\d(\.\d+)?E\+\d+$/i.test(value.trim());
}

/**
 * Google's availability values are usually underscored ("out_of_stock"); this
 * feed's exports space them ("out of stock"). Either reads fine once
 * normalised. A value that isn't recognised at all is treated as in stock
 * rather than silently dropping every row of a feed that doesn't populate the
 * column — the same fail-open choice already made for a blank field.
 */
export function isInStock(rawAvailability: string): boolean {
  const value = rawAvailability.trim().toLowerCase().replace(/[\s_-]+/g, '_');
  if (!value) return true;
  const outOfStockValues = new Set(['out_of_stock', 'preorder', 'backorder']);
  return !outOfStockValues.has(value);
}

/**
 * Is a feed sale window open right now?
 *
 * Google states the window as two ISO timestamps separated by a slash. A sale
 * that has not started, or has finished, must not be applied — otherwise a
 * scheduled promotion becomes today's price and we report ourselves cheaper
 * than we are. An empty or unparseable window means "no restriction", matching
 * Google's own treatment of an absent field.
 */
export function isSaleWindowOpen(raw: string | undefined, now: Date = new Date()): boolean {
  const value = (raw ?? '').trim();
  if (!value) return true;

  const [from, to] = value.split('/').map((part) => part.trim());
  const start = from ? new Date(from) : null;
  const end = to ? new Date(to) : null;

  if (start && !Number.isNaN(start.getTime()) && now < start) return false;
  if (end && !Number.isNaN(end.getTime()) && now > end) return false;
  return true;
}

/** "1900.0 GBP" -> { amount: 1900, currency: 'GBP' } */
export function parseFeedPrice(raw: string): { amount: number; currency: string | null } | null {
  const value = (raw ?? '').trim();
  if (!value) return null;

  const match = value.match(/^([\d.,]+)\s*([A-Z]{3})?$/i);
  if (!match) return null;

  const amount = Number.parseFloat((match[1] ?? '').replace(/,/g, ''));
  if (!Number.isFinite(amount) || amount < 0) return null;

  return { amount: Math.round(amount * 100) / 100, currency: match[2]?.toUpperCase() ?? null };
}

/**
 * Rows written per statement. Large enough that the round trips stop mattering,
 * small enough to stay well inside Postgres' 65535 bound on bind parameters
 * (the widest statement here binds 7 per row).
 */
const WRITE_CHUNK = 500;

function* chunked<T>(items: T[], size: number): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}

/** Columns that are content or plumbing rather than product attributes. */
const NON_SPEC_COLUMNS = new Set([
  'id',
  'title',
  'description',
  'google_product_category',
  'product_type',
  'link',
  'imagelink',
  'additional_image_link',
  'condition',
  'availability',
  'delivery_time',
  'price',
  'sale_price',
  'sale_price_effective_date',
  'price_visible',
  'brand',
  'gtin',
  'mpn',
  'offers',
  'item_group_id',
]);

export async function importFeed(
  source: Buffer | { path: string },
  filename: string,
  fasciaCode: string,
  /** Told how far through the file the import is, after each batch written. */
  onProgress?: (progress: { rows: number; fraction: number }) => void,
): Promise<FeedImportResult> {
  const table = await openTabular(source, filename);
  const { headers, rows } = table;
  const report = (): void =>
    onProgress?.({
      rows: result.totalRows,
      fraction: table.totalBytes > 0 ? table.bytesRead() / table.totalBytes : 0,
    });
  if (headers.length === 0) {
    throw new Error('The uploaded feed appears to be empty — no header row was found.');
  }
  if (!headers.includes('id') || !headers.includes('price')) {
    throw new Error(
      `This does not look like a Google feed: expected "id" and "price" columns. ` +
        `Found: ${headers.filter(Boolean).slice(0, 15).join(', ')}`,
    );
  }

  const fasciaRows = await withTransaction(async (client) =>
    client.query<{ id: number; code: string; name: string; currency: string }>(
      'SELECT id, code, name, currency FROM fascias WHERE code = $1',
      [fasciaCode],
    ),
  );
  const fascia = fasciaRows.rows[0];
  if (!fascia) throw new Error(`No fascia configured with code "${fasciaCode}".`);

  const result: FeedImportResult = {
    totalRows: 0,
    stalePricesRemoved: 0,
    productsDelisted: 0,
    productsRelisted: 0,
    feedImportId: 0,
    skippedBlank: 0,
    skippedHeaderRepeat: 0,
    productsCreated: 0,
    productsUpdated: 0,
    pricesWritten: 0,
    onSale: 0,
    saleNotYetActive: 0,
    failed: 0,
    errors: [],
    damagedGtin: 0,
    damagedMpn: 0,
    withUsableIdentifier: 0,
    priceHidden: 0,
    outOfStock: 0,
    availability: {},
    fascia: { code: fascia.code, name: fascia.name },
  };

  /** One product's worth of parsed feed row, ready to write. */
  interface ParsedProduct {
    sku: string;
    brand: string;
    title: string;
    identifier: string | null;
    gtin: string | null;
    mpn: string | null;
    category: string | null;
    link: string | null;
    /** The product's main photo, as the feed gives it. */
    image: string | null;
    specs: string;
    price: { amount: number; regular: number | null; onSale: boolean; currency: string } | null;
    /** Set when the feed marks the product out of stock: the price it gave, if readable. */
    outOfStock: { amount: number | null } | null;
  }

  const parsed: ParsedProduct[] = [];

  // One transaction for the whole write: the import record, the rows it writes
  // and the cleanup that follows all land together or not at all. Recording the
  // import separately used to leave an orphan row behind a failed load.
  await withTransaction(async (client) => {
    const { rows: importRows } = await client.query<{ id: number }>(
      'INSERT INTO feed_imports (fascia_id, filename, rows_read) VALUES ($1, $2, $3) RETURNING id',
      [fascia.id, filename, 0],
    );
    const feedImportId = importRows[0]!.id;
    result.feedImportId = feedImportId;


    // A feed replaces everything held for its site, so one loaded against the
    // wrong site would wipe that site's range. Its links say whose it is.
    let ownerKnown = false;
    const refuseAnothersFeed = (): void => {
      const owners = parsed.map((product) => ownSiteFor(product.link ?? '')).filter((site) => site !== null);
      const others = owners.filter((site) => site.fasciaCode !== fascia.code);
      if (others.length > owners.length / 2) {
        throw new Error(
          `This is the ${others[0]!.name} feed, not ${fascia.name}: its links go to ${others[0]!.name}. ` +
            'Nothing has been changed.',
        );
      }
      ownerKnown = owners.length > 0;
    };

    // Written in batches as the file streams in, rather than all at the end:
    // holding every row of a 388 MB feed until the end is what would not fit.
    const flush = async (): Promise<void> => {
      if (parsed.length === 0) return;
      if (!ownerKnown) refuseAnothersFeed();
      // The same SKU twice in one batch cannot be upserted in one statement.
      const batch = [...new Map(parsed.map((product) => [product.sku, product])).values()];
      parsed.length = 0;
      const skuToId = new Map<string, number>();
      for (const chunk of chunked(batch, WRITE_CHUNK)) {
        const values: unknown[] = [];
        const tuples = chunk.map((product, index) => {
          const base = index * 10;
          values.push(
            product.sku,
            product.brand,
            product.title,
            product.identifier,
            product.category,
            product.link,
            product.specs,
            product.gtin,
            product.mpn,
            product.image,
          );
          return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}::jsonb, $${base + 8}, $${base + 9}, $${base + 10})`;
        });

        const { rows: upserted } = await client.query<{
          id: number;
          internal_sku: string;
          existed: boolean;
        }>(
          `INSERT INTO products
             (internal_sku, brand, product_name, ean_mpn, category, our_product_url, specs, gtin, mpn, image_url)
           VALUES ${tuples.join(', ')}
           ON CONFLICT (internal_sku) DO UPDATE SET
             brand           = EXCLUDED.brand,
             product_name    = EXCLUDED.product_name,
             ean_mpn         = COALESCE(EXCLUDED.ean_mpn, products.ean_mpn),
             gtin            = COALESCE(EXCLUDED.gtin, products.gtin),
             mpn             = COALESCE(EXCLUDED.mpn, products.mpn),
             image_url       = COALESCE(EXCLUDED.image_url, products.image_url),
             category        = EXCLUDED.category,
             our_product_url = EXCLUDED.our_product_url,
             specs           = products.specs || EXCLUDED.specs,
             -- Looked up or typed in before a feed mentioned it: from here on
             -- the feed speaks for it, or its price would outlive the feed
             -- saying it is out of stock.
             source          = 'feed',
             updated_at      = now()
           RETURNING id, internal_sku, (xmax <> 0) AS existed`,
          values,
        );

        for (const product of upserted) {
          skuToId.set(product.internal_sku, product.id);
          if (product.existed) result.productsUpdated += 1;
          else result.productsCreated += 1;
        }
      }

      const priced = batch.filter((product) => product.price !== null);
      for (const chunk of chunked(priced, WRITE_CHUNK)) {
        const values: unknown[] = [];
        const tuples: string[] = [];
        for (const product of chunk) {
          const productId = skuToId.get(product.sku);
          if (productId === undefined) continue;
          const base = values.length;
          values.push(
            productId,
            fascia.id,
            product.price!.amount,
            product.price!.regular,
            product.price!.onSale,
            product.price!.currency,
            feedImportId,
            product.link,
          );
          tuples.push(
            `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, now(), $${base + 7}, $${base + 8})`,
          );
        }
        if (tuples.length === 0) continue;

        // product_url is per fascia, not just per product: the same internal_sku
        // can be sold at more than one of our sites, each with its own page.
        // products.our_product_url (written above) stays a single, "last feed
        // imported" value — good enough as a fallback for a delisted or manual
        // product with no fascia_prices row — but this is the value that is
        // actually correct for whichever fascia is being looked at.
        await client.query(
          `INSERT INTO fascia_prices
             (product_id, fascia_id, price, regular_price, on_sale, currency,
              imported_at, feed_import_id, product_url)
           VALUES ${tuples.join(', ')}
           ON CONFLICT (product_id, fascia_id) DO UPDATE SET
             feed_import_id = EXCLUDED.feed_import_id,
             price          = EXCLUDED.price,
             regular_price  = EXCLUDED.regular_price,
             on_sale        = EXCLUDED.on_sale,
             currency       = EXCLUDED.currency,
             imported_at    = now(),
             in_stock       = NULL,
             product_url    = EXCLUDED.product_url`,
          values,
        );
        result.pricesWritten += tuples.length;
      }

      // Out of stock: no price to compare, but remembered as out of stock —
      // with its price and page — so it is shown as that and not as a blank.
      const unavailable = batch.filter((product) => product.outOfStock !== null);
      for (const chunk of chunked(unavailable, WRITE_CHUNK)) {
        const values: unknown[] = [];
        const tuples: string[] = [];
        const seen = new Set<number>();
        for (const product of chunk) {
          const productId = skuToId.get(product.sku);
          if (productId === undefined || seen.has(productId)) continue;
          seen.add(productId);
          const base = values.length;
          values.push(productId, fascia.id, product.outOfStock!.amount, product.link, feedImportId);
          tuples.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, now())`);
        }
        if (tuples.length === 0) continue;
        await client.query(
          `INSERT INTO fascia_out_of_stock (product_id, fascia_id, price, product_url, feed_import_id, recorded_at)
           VALUES ${tuples.join(', ')}
           ON CONFLICT (product_id, fascia_id) DO UPDATE SET
             price = EXCLUDED.price, product_url = EXCLUDED.product_url,
             feed_import_id = EXCLUDED.feed_import_id, recorded_at = now()`,
          values,
        );
      }
    };

    for await (const { rowNumber, values } of rows) {
      result.totalRows += 1;
      const get = (key: string) => (values[key] ?? '').trim();
      const sku = get('id');

      if (!sku) {
        result.skippedBlank += 1;
        continue;
      }
      // The export repeats its own header part-way through the file.
      if (sku === 'id') {
        result.skippedHeaderRepeat += 1;
        continue;
      }

      const title = get('title');
      if (!title) {
        result.failed += 1;
        result.errors.push({ row: rowNumber, id: sku, error: 'title is missing' });
        continue;
      }

      // Prefer GTIN — a real barcode is the strongest match — but only when it
      // survived export intact.
      const rawGtin = get('gtin');
      const rawMpn = get('mpn');
      if (rawGtin && isDamagedIdentifier(rawGtin)) result.damagedGtin += 1;
      if (rawMpn && isDamagedIdentifier(rawMpn)) result.damagedMpn += 1;

      const identifier =
        rawGtin && !isDamagedIdentifier(rawGtin)
          ? rawGtin
          : rawMpn && !isDamagedIdentifier(rawMpn)
            ? rawMpn
            : null;
      if (identifier) result.withUsableIdentifier += 1;

      const availability = get('availability') || 'unknown';
      result.availability[availability] = (result.availability[availability] ?? 0) + 1;

      const specs: Record<string, string> = {};
      for (const header of headers) {
        if (!header || NON_SPEC_COLUMNS.has(header)) continue;
        const value = get(header);
        if (value) specs[canonicalAttributeName(header)] = value;
      }
      // Kept as an attribute so ring-size variants of one product stay linked.
      const groupId = get('item_group_id');
      if (groupId) specs.item_group_id = groupId;

      let price: ParsedProduct['price'] = null;
      let outOfStock: ParsedProduct['outOfStock'] = null;
      if (get('price_visible').toUpperCase() === 'FALSE') {
        // Not shown to customers, so there is nothing to compare.
        result.priceHidden += 1;
      } else if (!isInStock(availability)) {
        // Not currently sellable, so a competitor being cheaper on it is not
        // useful information — treated the same as a hidden price. Delisted
        // like any other product the feed has stopped pricing (Spec: the feed
        // is authoritative for what a fascia sells).
        result.outOfStock += 1;
        const regular = parseFeedPrice(get('price'));
        const sale = parseFeedPrice(get('sale_price'));
        const useSale =
          regular !== null &&
          sale !== null &&
          sale.amount < regular.amount &&
          isSaleWindowOpen(get('sale_price_effective_date'));
        outOfStock = { amount: useSale ? sale!.amount : (regular?.amount ?? null) };
      } else {
        const regular = parseFeedPrice(get('price'));
        if (!regular) {
          result.failed += 1;
          result.errors.push({
            row: rowNumber,
            id: sku,
            error: `price "${get('price')}" could not be read`,
          });
        } else {
          const sale = parseFeedPrice(get('sale_price'));
          // A sale counts only when genuinely cheaper AND its window is open: the
          // feed carries scheduled promotions that are not live yet.
          const cheaper = sale !== null && sale.amount < regular.amount;
          const windowOpen = isSaleWindowOpen(get('sale_price_effective_date'));
          if (cheaper && !windowOpen) result.saleNotYetActive += 1;
          const useSale = cheaper && windowOpen;
          if (useSale) result.onSale += 1;

          price = {
            amount: useSale ? sale!.amount : regular.amount,
            regular: useSale ? regular.amount : null,
            onSale: useSale,
            currency: regular.currency ?? fascia.currency,
          };
        }
      }

      parsed.push({
        sku,
        brand: get('brand') || 'Unknown',
        title,
        identifier,
        // Both halves are kept, not just the preferred one: several competitors
        // publish only the manufacturer reference, and a product held by barcode
        // alone could never be matched to them exactly.
        gtin: rawGtin && !isDamagedIdentifier(rawGtin) ? rawGtin : null,
        mpn: rawMpn && !isDamagedIdentifier(rawMpn) ? rawMpn : null,
        category: get('product_type') || null,
        link: get('link') || null,
        // Feeds spell it either way. Only a web address is kept.
        image: /^https?:\/\//i.test(get('image_link') || get('imagelink'))
          ? get('image_link') || get('imagelink')
          : null,
        specs: JSON.stringify(specs),
        price,
        outOfStock,
      });
      if (parsed.length >= WRITE_CHUNK) {
        await flush();
        report();
      }
    }
    await flush();


    // The feed is authoritative for its fascia, so anything it did not mention
    // is no longer sold there. Done after the writes so a failure part-way
    // through cannot delist products the feed actually contained.
    // Hand-added products are exempt. They are test fixtures with no feed to
    // appear in, so applying the feed's authority to them would delete the very
    // thing you are testing with.
    const { rowCount: stale } = await client.query(
      `DELETE FROM fascia_prices fp
       USING products p
       WHERE fp.product_id = p.id
         AND fp.fascia_id = $1
         AND fp.feed_import_id IS DISTINCT FROM $2
         AND p.source <> 'manual'`,
      [fascia.id, feedImportId],
    );
    result.stalePricesRemoved = stale ?? 0;

    // Back in stock, or gone from the feed: no longer "out of stock".
    await client.query(
      `DELETE FROM fascia_out_of_stock o
       WHERE o.fascia_id = $1
         AND (o.feed_import_id IS DISTINCT FROM $2
              OR EXISTS (SELECT 1 FROM fascia_prices fp
                         WHERE fp.product_id = o.product_id AND fp.fascia_id = o.fascia_id))`,
      [fascia.id, feedImportId],
    );

    // A product with no price at any fascia is not currently sold by us.
    const { rowCount: delisted } = await client.query(
      `UPDATE products p SET delisted_at = now(), updated_at = now()
       WHERE p.delisted_at IS NULL
         AND p.source <> 'manual'
         AND NOT EXISTS (SELECT 1 FROM fascia_prices fp WHERE fp.product_id = p.id)`,
    );
    result.productsDelisted = delisted ?? 0;

    // And one that has a price again is back on sale.
    const { rowCount: relisted } = await client.query(
      `UPDATE products p SET delisted_at = NULL, updated_at = now()
       WHERE p.delisted_at IS NOT NULL
         AND EXISTS (SELECT 1 FROM fascia_prices fp WHERE fp.product_id = p.id)`,
    );
    result.productsRelisted = relisted ?? 0;

    await client.query(
      `UPDATE feed_imports
       SET products_seen = $2, prices_written = $3, delisted = $4, rows_read = $5
       WHERE id = $1`,
      [
        feedImportId,
        result.productsCreated + result.productsUpdated,
        result.pricesWritten,
        result.productsDelisted,
        result.totalRows,
      ],
    );
  });

  result.errors = result.errors.slice(0, 200);
  return result;
}
