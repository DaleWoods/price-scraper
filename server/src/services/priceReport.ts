import type { Response } from 'express';
import type { ComparisonRow } from '../domain/types.js';
import type { WatchedCompetitor } from './comparison.js';
import { fileNameFor, sendWorkbook, type SheetColumn } from './excel.js';
import type { LookupCompetitor, LookupResult, LookupStanding } from './lookup.js';

/**
 * The price report as an Excel file: what All products and a checked list
 * both download, in one layout.
 *
 * It holds what the screen shows and says it in the same words. It reports; it
 * does not say what to do about any of it.
 */

/** Where a product stands, in words. The web app's standing.ts says the same. */
export const STANDING_WORDS: Record<LookupStanding, string> = {
  higher: "They're cheaper",
  equal: 'Same price',
  lower: "We're cheaper",
  unavailable: 'Out of stock at competitors',
  listed: 'Listed, no price read',
  ours_out_of_stock: 'Out of stock on our site',
  no_price: 'No price in our feed',
  not_sold: 'No competitor sells it',
  not_checked: 'Not checked yet',
  checking: 'Still being checked',
  could_not_check: "Couldn't check every competitor",
};

/** What one competitor has for one product. `words` says why there is no price. */
interface ReportCell {
  price: number | null;
  words: string | null;
  onSale: boolean;
  wasPrice: number | null;
  inStock: boolean | null;
  delivery: string | null;
  seenAt: string | Date | null;
  url: string | null;
}

export interface ReportLine {
  sku: string;
  brand: string;
  name: string;
  reference: string | null;
  barcode: string | null;
  category: string | null;
  site: string | null;
  standing: LookupStanding;
  ourPrice: number | null;
  ourOnSale: boolean;
  ourWasPrice: number | null;
  ourInStock: boolean | null;
  ourDelivery: string | null;
  ourUrl: string | null;
  cheapestName: string | null;
  cheapestPrice: number | null;
  /** By competitor slug. */
  competitors: Map<string, ReportCell>;
}

const NO_PRICE: Omit<ReportCell, 'words'> = {
  price: null,
  onSale: false,
  wasPrice: null,
  inStock: null,
  delivery: null,
  seenAt: null,
  url: null,
};

/** An identifier is a barcode when it is all digits and as long as one. */
const isBarcode = (value: string) => /^[0-9]{12,14}$/.test(value);

/** All products, a row at a time as the rows are loaded. */
export async function* linesFromComparison(
  rows: AsyncIterable<ComparisonRow>,
  competitors: WatchedCompetitor[],
  site: string | null,
): AsyncGenerator<ReportLine> {
  for await (const row of rows) yield lineFromRow(row, competitors, site);
}

export function lineFromRow(row: ComparisonRow, competitors: WatchedCompetitor[], site: string | null): ReportLine {
  const { product } = row;
  const byId = new Map(row.competitors.map((entry) => [entry.competitorId, entry]));
  return {
    sku: product.internal_sku,
    brand: product.brand,
    name: product.product_name,
    reference: product.mpn ?? (product.ean_mpn && !isBarcode(product.ean_mpn) ? product.ean_mpn : null),
    barcode: product.gtin ?? (product.ean_mpn && isBarcode(product.ean_mpn) ? product.ean_mpn : null),
    category: product.category,
    site,
    standing: row.standing,
    ourPrice: product.our_price ?? product.our_out_of_stock_price ?? null,
    ourOnSale: product.our_on_sale === true,
    ourWasPrice: product.our_was_price ?? null,
    ourInStock: product.our_in_stock ?? null,
    ourDelivery: product.our_lead_text ?? null,
    ourUrl: product.our_product_url,
    cheapestName: row.bestCompetitorName,
    cheapestPrice: row.bestCompetitorPrice,
    competitors: new Map(
      competitors.map((competitor): [string, ReportCell] => {
        const entry = byId.get(competitor.id);
        if (!entry || entry.price == null) {
          const listing = row.listedNoPrice.find((page) => page.competitorId === competitor.id);
          if (listing) return [competitor.slug, { ...NO_PRICE, words: 'Listed, no price read', url: listing.url }];
          const words = row.lookedFor.includes(competitor.id)
            ? 'Not sold here'
            : row.couldNotCheck.some((failure) => failure.competitorId === competitor.id)
              ? "Couldn't check"
              : 'Not checked yet';
          return [competitor.slug, { ...NO_PRICE, words }];
        }
        return [
          competitor.slug,
          {
            price: entry.price,
            words: null,
            onSale: entry.promo,
            wasPrice: entry.wasPrice,
            inStock: entry.inStock,
            delivery: entry.leadText,
            seenAt: entry.observedAt,
            url: entry.sourceUrl,
          },
        ];
      }),
    ),
  };
}

function lookupWords(entry: LookupCompetitor): string {
  switch (entry.status) {
    case 'checking':
      return 'Still being checked';
    case 'not_checked':
      return 'Not checked yet';
    case 'blocked':
    case 'error':
      return entry.url ? 'Listed, no price read' : "Couldn't check";
    default:
      return 'Not sold here';
  }
}

export function linesFromLookups(results: LookupResult[]): ReportLine[] {
  return results.map((result) => ({
    sku: result.product.sku,
    brand: result.product.brand,
    name: result.product.name,
    reference: result.product.mpn,
    barcode: result.product.gtin,
    category: result.product.category,
    site: result.product.siteName,
    standing: result.standing,
    ourPrice: result.product.price,
    ourOnSale: result.product.onSale,
    ourWasPrice: result.product.wasPrice,
    ourInStock: result.product.inStock,
    ourDelivery: result.product.leadText,
    ourUrl: result.product.url,
    cheapestName: result.cheapest?.name ?? null,
    cheapestPrice: result.cheapest?.price ?? null,
    competitors: new Map(
      result.competitors.map((entry): [string, ReportCell] => [
        entry.slug,
        entry.status === 'found' && entry.price != null
          ? {
              price: entry.price,
              words: null,
              onSale: entry.onSale,
              wasPrice: entry.wasPrice,
              inStock: entry.inStock,
              delivery: entry.leadText,
              seenAt: entry.seenAt,
              url: entry.url,
            }
          : { ...NO_PRICE, words: lookupWords(entry), url: entry.url },
      ]),
    ),
  }));
}

export const stockWords = (inStock: boolean | null) => (inStock === false ? 'Out of stock' : inStock ? 'In stock' : null);

/** The price before a sale. Some pages say "Sale" and not what it was. */
export const beforeSale = (onSale: boolean, wasPrice: number | null) => (onSale ? (wasPrice ?? 'On sale') : null);

/** The columns, left to right: what it is, where it stands, us, the cheapest, then each competitor in full. */
export function reportColumns(competitors: { slug: string; name: string }[]): SheetColumn<ReportLine>[] {
  // Their price against ours, only where both sides can sell it today — the
  // same comparison "Where it stands" is made from.
  const comparable = (line: ReportLine) =>
    ['higher', 'equal', 'lower'].includes(line.standing) && line.ourPrice != null && line.cheapestPrice != null;
  const round = (value: number) => Math.round(value * 100) / 100;

  return [
    { header: 'SKU', width: 14, kind: 'text', value: (line) => line.sku },
    { header: 'Brand', width: 18, kind: 'text', value: (line) => line.brand },
    { header: 'Product', width: 46, kind: 'text', value: (line) => line.name },
    { header: 'Reference', width: 20, kind: 'text', value: (line) => line.reference },
    { header: 'Barcode', width: 16, kind: 'text', value: (line) => line.barcode },
    { header: 'Category', width: 18, kind: 'text', value: (line) => line.category },
    { header: 'Our site', width: 20, kind: 'text', value: (line) => line.site },
    { header: 'Where it stands', width: 24, kind: 'text', value: (line) => STANDING_WORDS[line.standing] },
    { header: 'Our price', width: 13, kind: 'money', value: (line) => line.ourPrice },
    { header: 'Our price before sale', width: 13, kind: 'money', value: (line) => beforeSale(line.ourOnSale, line.ourWasPrice) },
    { header: 'Our stock', width: 13, kind: 'text', value: (line) => stockWords(line.ourInStock) },
    { header: 'Our delivery', width: 18, kind: 'text', value: (line) => line.ourDelivery },
    { header: 'Our page', width: 12, kind: 'link', value: (line) => line.ourUrl },
    { header: 'Cheapest competitor in stock', width: 20, kind: 'text', value: (line) => line.cheapestName },
    { header: 'Their price', width: 13, kind: 'money', value: (line) => line.cheapestPrice },
    {
      header: 'Their price minus ours (£)',
      width: 14,
      kind: 'gap',
      value: (line) => (comparable(line) ? round(line.cheapestPrice! - line.ourPrice!) : null),
    },
    {
      header: 'Their price minus ours (%)',
      width: 14,
      kind: 'gapPercent',
      value: (line) =>
        comparable(line) && line.ourPrice !== 0
          ? ((line.cheapestPrice! - line.ourPrice!) / line.ourPrice!) * 100
          : null,
    },
    ...competitors.flatMap(({ slug, name }): SheetColumn<ReportLine>[] => {
      const cell = (line: ReportLine) => line.competitors.get(slug);
      return [
        { header: `${name} price`, width: 18, kind: 'money', value: (line) => cell(line)?.price ?? cell(line)?.words },
        {
          header: `${name} price before sale`,
          width: 13,
          kind: 'money',
          value: (line) => beforeSale(cell(line)?.onSale ?? false, cell(line)?.wasPrice ?? null),
        },
        { header: `${name} stock`, width: 13, kind: 'text', value: (line) => stockWords(cell(line)?.inStock ?? null) },
        { header: `${name} delivery`, width: 18, kind: 'text', value: (line) => cell(line)?.delivery },
        {
          header: `${name} price seen on`,
          width: 14,
          kind: 'date',
          value: (line) => {
            const seenAt = cell(line)?.seenAt;
            return seenAt ? new Date(seenAt) : null;
          },
        },
        { header: `${name} page`, width: 12, kind: 'link', value: (line) => cell(line)?.url },
      ];
    }),
  ];
}

/** When a file was made, in words. */
export const madeNow = () =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', dateStyle: 'long', timeStyle: 'short' }).format(new Date());

export async function sendPriceReport(
  res: Response,
  options: {
    lines: Iterable<ReportLine> | AsyncIterable<ReportLine>;
    total: number;
    competitors: { slug: string; name: string }[];
    /** What this is a report of: a site's name, or a list's. */
    title: string;
    /** What was chosen on screen, in words: "They're cheaper", "Brand: Omega". */
    showing: string[];
    /** Values on a list that are not products we sell. */
    notFound?: string[];
  },
): Promise<void> {
  await sendWorkbook(res, {
    fileName: fileNameFor('prices', options.title),
    sheetName: 'Prices',
    columns: reportColumns(options.competitors),
    rows: options.lines,
    rowCount: options.total,
    frozenColumns: 3,
    about: [
      ['Report', options.title],
      ['Made', madeNow()],
      ['Products', options.total.toLocaleString('en-GB')],
      ['Showing', options.showing.length > 0 ? options.showing.join(' · ') : 'Everything'],
      ...(options.notFound?.length
        ? [['Not found on our sites', options.notFound.join(', ')] as [string, string]]
        : []),
      ['Competitors', options.competitors.map((competitor) => competitor.name).join(', ')],
      [
        'What counts as the same',
        "A competitor's page with the same barcode, or the same manufacturer's reference and the brand's name. Nothing is matched because its name looks similar.",
      ],
      [
        'Where it stands',
        'Our price against the cheapest competitor that has it in stock. A competitor that is out of stock is shown but not counted.',
      ],
      ['Their price minus ours', 'A minus, in red, means they charge less than we do. The percentage is of our price.'],
      ['Price before sale', 'Filled in only for something on sale. "On sale" means the page says so without giving the earlier price.'],
      ['Price seen on', "The day the competitor's page was read. They may have changed it since."],
      ['Delivery', 'What each product page says. Blank means it did not say, or the product is out of stock there.'],
    ],
  });
}
