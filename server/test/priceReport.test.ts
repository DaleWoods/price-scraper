import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import express from 'express';
import ExcelJS from 'exceljs';
import { londonDay } from '../src/services/excel.ts';
import { linesFromLookups, reportColumns, sendPriceReport, STANDING_WORDS, type ReportLine } from '../src/services/priceReport.ts';
import type { LookupCompetitor, LookupResult } from '../src/services/lookup.ts';

/**
 * The download is what gets sent on to whoever changes the prices, so it is
 * read back here the way a spreadsheet would read it: are the prices numbers,
 * are the barcodes whole, does it say the same as the screen.
 */

const competitors = [
  { slug: 'bb', name: 'Beaverbrooks' },
  { slug: 'ej', name: 'Ernest Jones' },
];

function competitor(slug: string, over: Partial<LookupCompetitor>): LookupCompetitor {
  return {
    slug,
    name: slug === 'bb' ? 'Beaverbrooks' : 'Ernest Jones',
    hasLogo: false,
    status: 'not_found',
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
    ...over,
  };
}

function result(over: Partial<LookupResult['product']>, rest: Partial<LookupResult>): LookupResult {
  return {
    product: {
      id: 1,
      sku: '17330441',
      name: 'Seamaster Diver 300M 42mm',
      brand: 'OMEGA',
      category: 'Watches',
      mpn: '21030422004001',
      gtin: '0761234567890',
      url: 'https://www.goldsmiths.co.uk/p/17330441',
      imageUrl: null,
      siteName: 'Goldsmiths',
      inStock: true,
      leadText: 'Next day',
      leadDays: 1,
      price: 5600,
      wasPrice: null,
      onSale: false,
      ...over,
    },
    running: false,
    checkedAt: null,
    competitors: [competitor('bb', {}), competitor('ej', {})],
    standing: 'not_sold',
    cheapest: null,
    ...rest,
  };
}

/** Ask for the file over HTTP, as the page does, and open it. */
async function download(lines: ReportLine[], total = lines.length): Promise<{ book: ExcelJS.Workbook; headers: Headers }> {
  const app = express();
  app.get('/file', (_req, res, next) => {
    sendPriceReport(res, { lines, total, competitors, title: 'My list.xlsx', showing: ["They're cheaper"], notFound: ['ABC123'] }).catch(next);
  });
  const server = app.listen(0);
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/file`);
    assert.equal(response.status, 200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await response.arrayBuffer());
    return { book, headers: response.headers };
  } finally {
    server.close();
  }
}

/** One row by its column headings. */
function read(book: ExcelJS.Workbook, row: number): Record<string, ExcelJS.CellValue> {
  const sheet = book.getWorksheet('Prices')!;
  const entries: [string, ExcelJS.CellValue][] = [];
  sheet.getRow(1).eachCell((cell, column) => entries.push([String(cell.value), sheet.getRow(row).getCell(column).value]));
  return Object.fromEntries(entries);
}

describe('the words in the Excel report', () => {
  it('are the words on the pages', async () => {
    const page = await import('../../web/src/standing.ts');
    assert.deepEqual(STANDING_WORDS, page.STANDING_WORDS);
    // And each one is explained, and has its place in the order.
    assert.deepEqual(Object.keys(page.STANDING_HELP).sort(), Object.keys(STANDING_WORDS).sort());
    assert.deepEqual([...page.STANDING_ORDER].sort(), Object.keys(STANDING_WORDS).sort());
  });
});

describe('the Excel report', () => {
  const undercut = result(
    { wasPrice: 6000, onSale: true },
    {
      standing: 'higher',
      cheapest: { slug: 'ej', name: 'Ernest Jones', price: 5040, deltaAbs: 560, deltaPct: 10 },
      competitors: [
        competitor('bb', { status: 'found', price: 4999.5, inStock: false, url: 'https://bb.test/p/1', seenAt: '2026-07-01T23:30:00Z' }),
        competitor('ej', {
          status: 'found', price: 5040, inStock: true, onSale: true, wasPrice: 5300,
          leadText: '2-3 days', url: 'https://ej.test/p/1', seenAt: '2026-12-24T03:10:00Z',
        }),
      ],
    },
  );

  it('keeps prices as numbers, barcodes whole and pages as links', async () => {
    const { book, headers } = await download(linesFromLookups([undercut]));
    assert.match(headers.get('content-disposition') ?? '', /filename="prices-my-list-\d{4}-\d\d-\d\d\.xlsx"/);

    const row = read(book, 2);
    assert.equal(row.SKU, '17330441');
    assert.equal(row.Barcode, '0761234567890');
    assert.equal(row['Where it stands'], "They're cheaper");
    assert.equal(row['Our price'], 5600);
    assert.equal(row['Our price before sale'], 6000);
    assert.deepEqual(row['Our page'], { text: 'Open page', hyperlink: 'https://www.goldsmiths.co.uk/p/17330441' });
    assert.equal(row['Cheapest competitor in stock'], 'Ernest Jones');
    assert.equal(row['Their price'], 5040);
    assert.equal(row['Their price minus ours (£)'], -560);
    assert.equal(row['Their price minus ours (%)'], -0.1);
    assert.equal(row['Beaverbrooks price'], 4999.5);
    assert.equal(row['Beaverbrooks stock'], 'Out of stock');
    assert.equal(row['Ernest Jones price before sale'], 5300);
    assert.equal(row['Ernest Jones delivery'], '2-3 days');
    // Half past midnight on the 2nd in London, in summer.
    assert.equal((row['Beaverbrooks price seen on'] as Date).toISOString().slice(0, 10), '2026-07-02');
    assert.equal((row['Ernest Jones price seen on'] as Date).toISOString().slice(0, 10), '2026-12-24');
  });

  it('says why there is no price, in the words the screen uses', async () => {
    const lines = linesFromLookups([
      result({}, { competitors: [competitor('bb', {}), competitor('ej', { status: 'blocked' })], standing: 'could_not_check' }),
      result({}, { competitors: [competitor('bb', { status: 'not_checked' }), competitor('ej', { status: 'checking' })], standing: 'checking' }),
      result({}, { competitors: [competitor('bb', { status: 'error', url: 'https://bb.test/p/2' }), competitor('ej', {})], standing: 'listed' }),
      result({ inStock: false }, { standing: 'ours_out_of_stock', cheapest: { slug: 'bb', name: 'Beaverbrooks', price: 5000, deltaAbs: null, deltaPct: null } }),
    ]);
    const { book } = await download(lines);
    const cells = [2, 3, 4].map((row) => [read(book, row)['Beaverbrooks price'], read(book, row)['Ernest Jones price']]);
    assert.deepEqual(cells, [
      ['Not sold here', "Couldn't check"],
      ['Not checked yet', 'Still being checked'],
      ['Listed, no price read', 'Not sold here'],
    ]);
    const ours = read(book, 5);
    assert.equal(ours['Where it stands'], 'Out of stock on our site');
    assert.equal(ours['Our stock'], 'Out of stock');
    assert.equal(ours['Our price'], 5600);
    // Shown, but not worked out: nobody can buy ours today.
    assert.equal(ours['Their price'], 5000);
    assert.equal(ours['Their price minus ours (£)'], null);
  });

  it('says something is on sale even where the page does not say what it was before', async () => {
    const line = linesFromLookups([
      result({ onSale: true }, { competitors: [competitor('bb', { status: 'found', price: 90, onSale: true, inStock: null }), competitor('ej', {})] }),
    ]);
    const row = read((await download(line)).book, 2);
    assert.equal(row['Our price before sale'], 'On sale');
    assert.equal(row['Beaverbrooks price before sale'], 'On sale');
    assert.equal(row['Beaverbrooks stock'], null);
  });

  it('explains itself on a second sheet, with what was not found', async () => {
    const { book } = await download(linesFromLookups([undercut]), 1);
    const about = new Map<string, string>();
    book.getWorksheet('About this file')!.eachRow((row) => about.set(String(row.getCell(1).value), String(row.getCell(2).value)));
    assert.equal(about.get('Products'), '1');
    assert.equal(about.get('Showing'), "They're cheaper");
    assert.equal(about.get('Not found on our sites'), 'ABC123');
    assert.equal(about.get('Competitors'), 'Beaverbrooks, Ernest Jones');
  });

  it('writes addresses out in full once there are more links than Excel allows', async () => {
    const { book } = await download(linesFromLookups([undercut]), 30_000);
    assert.equal(read(book, 2)['Our page'], 'https://www.goldsmiths.co.uk/p/17330441');
  });

  it('reports, and never says what to do about it', () => {
    const words = [...Object.values(STANDING_WORDS), ...reportColumns(competitors).map((column) => column.header)].join(' ');
    assert.doesNotMatch(words, /should|match(ing)? (the|this) price|price match|raise|hold|recommend|suggest|action/i);
  });

  it('takes the day in London, not the server’s', () => {
    assert.equal(londonDay(new Date('2026-06-30T23:30:00Z')).toISOString(), '2026-07-01T00:00:00.000Z');
    assert.equal(londonDay(new Date('2026-12-31T23:30:00Z')).toISOString(), '2026-12-31T00:00:00.000Z');
  });
});
