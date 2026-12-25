import type { Response } from 'express';
import { fileNameFor, sendWorkbook, type SheetColumn } from './excel.js';
import type { ChangeFilters, ChangeKind, downloadPriceChanges, PriceChange } from './priceChanges.js';
import { beforeSale, lineFromRow, madeNow, STANDING_WORDS, stockWords, type ReportLine } from './priceReport.js';

/**
 * What changed, as an Excel file: a line for each change, in the words the
 * page uses, with the same facts about the product that All products gives.
 */

/** The kinds of change, in words. The web app's changes.ts says the same. */
export const CHANGE_WORDS: Record<ChangeKind, string> = {
  cut: 'They cut their price',
  raised: 'They raised their price',
  now_cheaper: 'Now cheaper than us',
  no_longer_cheaper: 'No longer cheaper than us',
  ours: 'We changed our price',
  out_of_stock: 'Now out of stock',
  back_in_stock: 'Back in stock',
  gone: 'No longer listed',
};

/**
 * What there is to say of a change. One of ours may have left a competitor
 * cheaper than us, or no longer so, and then it says which.
 */
export function changeWords(change: Pick<PriceChange, 'kinds' | 'turned'>, nameOf: (id: number) => string | undefined): string[] {
  return change.kinds.map((kind) => {
    const who = change.turned.filter((turn) => turn.kind === kind).map((turn) => nameOf(turn.competitorId));
    const words = CHANGE_WORDS[kind];
    return who.length > 0 ? `${who.join(' and ')} ${words[0]!.toLowerCase()}${words.slice(1)}` : words;
  });
}

const periodWords = (days: number) => (days === 1 ? '24 hours' : `${days} days`);

interface ChangeLine {
  change: PriceChange;
  line: ReportLine;
  /** Whose price it is. Null for ours. */
  competitor: { slug: string; name: string } | null;
  words: string[];
}

function changeColumns(days: number): SheetColumn<ChangeLine>[] {
  const theirs = ({ line, competitor }: ChangeLine) => (competitor ? line.competitors.get(competitor.slug) : undefined);
  return [
    { header: 'SKU', width: 14, kind: 'text', value: ({ line }) => line.sku },
    { header: 'Brand', width: 18, kind: 'text', value: ({ line }) => line.brand },
    { header: 'Product', width: 46, kind: 'text', value: ({ line }) => line.name },
    { header: 'Reference', width: 20, kind: 'text', value: ({ line }) => line.reference },
    { header: 'Barcode', width: 16, kind: 'text', value: ({ line }) => line.barcode },
    { header: 'Category', width: 18, kind: 'text', value: ({ line }) => line.category },
    { header: 'Our site', width: 20, kind: 'text', value: ({ line }) => line.site },
    { header: 'Whose price', width: 18, kind: 'text', value: ({ competitor }) => competitor?.name ?? 'Ours' },
    {
      header: 'What changed',
      width: 34,
      kind: 'text',
      value: ({ words }) => words.join(', '),
    },
    { header: `Price ${periodWords(days)} ago`, width: 13, kind: 'money', value: ({ change }) => change.before.price },
    {
      header: 'Price now',
      width: 16,
      kind: 'money',
      value: ({ change }) => change.price ?? CHANGE_WORDS.gone,
    },
    { header: 'Change (£)', width: 14, kind: 'gap', value: ({ change }) => change.deltaAbs || null },
    { header: 'Change (%)', width: 12, kind: 'gapPercent', value: ({ change }) => change.deltaPct || null },
    { header: 'First seen', width: 14, kind: 'date', value: ({ change }) => change.changedAt && new Date(change.changedAt) },
    {
      header: 'Price before sale',
      width: 13,
      kind: 'money',
      value: (entry) =>
        entry.competitor
          ? beforeSale(theirs(entry)?.onSale ?? false, theirs(entry)?.wasPrice ?? null)
          : beforeSale(entry.line.ourOnSale, entry.line.ourWasPrice),
    },
    {
      header: 'Stock',
      width: 13,
      kind: 'text',
      value: (entry) => stockWords(entry.competitor ? (theirs(entry)?.inStock ?? null) : entry.line.ourInStock),
    },
    {
      header: 'Delivery',
      width: 18,
      kind: 'text',
      value: (entry) => (entry.competitor ? theirs(entry)?.delivery : entry.line.ourDelivery),
    },
    { header: 'Our price now', width: 13, kind: 'money', value: ({ line }) => line.ourPrice },
    { header: 'Where it stands now', width: 24, kind: 'text', value: ({ line }) => STANDING_WORDS[line.standing] },
    { header: 'Cheapest competitor in stock', width: 20, kind: 'text', value: ({ line }) => line.cheapestName },
    { header: 'Their price', width: 13, kind: 'money', value: ({ line }) => line.cheapestPrice },
    { header: 'Our page', width: 12, kind: 'link', value: ({ line }) => line.ourUrl },
    { header: 'Their page', width: 12, kind: 'link', value: (entry) => theirs(entry)?.url },
  ];
}

export async function sendChangesReport(
  res: Response,
  { days, siteName, competitors, total, read, rows }: Awaited<ReturnType<typeof downloadPriceChanges>>,
  filters: ChangeFilters,
): Promise<void> {
  const byId = new Map(competitors.map((competitor) => [competitor.id, competitor]));
  async function* lines(): AsyncGenerator<ChangeLine> {
    for await (const { change, row } of rows) {
      yield {
        change,
        line: lineFromRow(row, competitors, siteName),
        competitor: change.competitorId == null ? null : (byId.get(change.competitorId) ?? null),
        words: changeWords(change, (id) => byId.get(id)?.name),
      };
    }
  }
  const only = competitors.find((competitor) => competitor.slug === filters.competitor);
  const showing = [
    filters.kind ? CHANGE_WORDS[filters.kind] : null,
    only ? only.name : null,
    filters.brand ? `Brand: ${filters.brand}` : null,
    filters.search ? `Search: ${filters.search}` : null,
  ].filter((part): part is string => part != null);
  const notRead = read.filter((entry) => entry.read < entry.prices);

  await sendWorkbook(res, {
    fileName: fileNameFor('what-changed', siteName ?? 'all'),
    sheetName: 'What changed',
    columns: changeColumns(days),
    rows: lines(),
    rowCount: total,
    frozenColumns: 3,
    about: [
      ['Report', `What changed in the last ${periodWords(days)}`],
      ['Our site', siteName ?? 'None set up'],
      ['Made', madeNow()],
      ['Changes', total.toLocaleString('en-GB')],
      ['Showing', showing.length > 0 ? showing.join(' · ') : 'Everything'],
      [
        'How it is worked out',
        `Each price now beside what it was ${periodWords(days)} ago, one line for each product at each competitor. A price that moved and moved back is not a change.`,
      ],
      ...(notRead.length > 0
        ? [
            [
              'Not read in this period',
              `${notRead
                .map((entry) => `${byId.get(entry.competitorId)?.name}: ${(entry.prices - entry.read).toLocaleString('en-GB')} of ${entry.prices.toLocaleString('en-GB')} prices`)
                .join('. ')}. If any of those has changed, it is not here.`,
            ] as [string, string],
          ]
        : []),
      ['Change', 'A minus, in red, is a price cut. The percentage is of the earlier price.'],
      ['First seen', 'The day a price was first read as it is now. It may have changed earlier, between two checks.'],
      [
        'Where it stands now',
        'Our price against the cheapest competitor that has it in stock. A competitor that is out of stock is shown but not counted.',
      ],
    ],
  });
}
