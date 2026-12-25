import type { Response } from 'express';
import ExcelJS from 'exceljs';

/**
 * Sending a table as an Excel file.
 *
 * A real workbook rather than a CSV because of what Excel does to a CSV: it
 * opens a 13-digit barcode as 7.61E+12, which is how a feed once lost 263 of
 * its 266 barcodes. In a workbook a barcode is text and stays as it is, a
 * price is a number that adds up, and a link can be clicked.
 *
 * Written to the response a row at a time, giving way to everything else the
 * app is doing every hundred rows: a whole range is tens of thousands of rows,
 * on a server that may have a tenth of a processor.
 */
export type CellKind = 'text' | 'money' | 'gap' | 'gapPercent' | 'date' | 'link';

export interface SheetColumn<Row> {
  header: string;
  width: number;
  kind?: CellKind;
  /**
   * What goes in the cell. A gapPercent is given as a percentage (-5.2 for
   * 5.2% less). A price column may hold words instead of a number, where the
   * reason there is no price is the useful thing to say.
   */
  value: (row: Row) => string | number | Date | null | undefined;
}

const FORMATS: Partial<Record<CellKind, string>> = {
  text: '@',
  money: '"£"#,##0.00',
  // Red where the figure is below zero: they charge less than we do.
  gap: '+"£"#,##0.00;[Red]-"£"#,##0.00;"£"0.00',
  gapPercent: '+0.0%;[Red]-0.0%;0.0%',
  date: 'dd mmm yyyy',
};

export const EXCEL_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * How many links a sheet is given. Excel takes 65,530 and calls a file with
 * more than that damaged; past this the address is written out instead.
 */
const MAX_LINKS = 60_000;

const LONDON = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

/** The calendar day in London, as the date-only value Excel wants. */
export function londonDay(value: Date): Date {
  const parts = LONDON.formatToParts(value);
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value);
  return new Date(Date.UTC(part('year'), part('month') - 1, part('day')));
}

/** A name safe to use for a downloaded file, whatever a list was called. */
export function fileNameFor(...parts: string[]): string {
  const name = parts
    .map((part) =>
      part
        .toLowerCase()
        .replace(/\.(xlsx?|csv|tsv|txt)$/i, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60),
    )
    .filter(Boolean)
    .join('-');
  return `${name}-${londonDay(new Date()).toISOString().slice(0, 10)}.xlsx`;
}

export async function sendWorkbook<Row>(
  res: Response,
  options: {
    fileName: string;
    sheetName: string;
    columns: SheetColumn<Row>[];
    /** The rows, all at once or as they are loaded. */
    rows: Iterable<Row> | AsyncIterable<Row>;
    /** How many there will be. */
    rowCount: number;
    /** A second sheet saying what the first one is: a label and a sentence each. */
    about: [string, string][];
    /** Columns kept in view while scrolling sideways. */
    frozenColumns?: number;
  },
): Promise<void> {
  res.setHeader('Content-Type', EXCEL_MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${options.fileName}"`);

  // Somebody who closes the page part-way should not leave the app writing
  // the rest of the file to nobody.
  let gone = false;
  res.on('close', () => {
    gone = true;
  });

  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true, useSharedStrings: false });
  workbook.creator = 'WOSG Price Monitor';

  const sheet = workbook.addWorksheet(options.sheetName, {
    views: [{ state: 'frozen', ySplit: 1, xSplit: options.frozenColumns ?? 0 }],
  });
  const { columns } = options;
  const linked = options.rowCount * columns.filter((column) => column.kind === 'link').length <= MAX_LINKS;
  sheet.columns = columns.map((column, index) => ({
    key: `c${index}`,
    width: column.width,
    style: column.kind && FORMATS[column.kind] ? { numFmt: FORMATS[column.kind]! } : {},
  }));
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };

  const header = sheet.addRow(columns.map((column) => column.header));
  header.height = 32;
  header.eachCell((cell) => {
    cell.numFmt = 'General';
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3B2A7E' } };
    cell.alignment = { vertical: 'middle', wrapText: true };
  });
  header.commit();

  let written = 0;
  for await (const row of options.rows) {
    if (gone) return;
    const line = sheet.addRow(
      columns.map((column) => {
        const value = column.value(row);
        if (value == null || value === '') return null;
        if (column.kind === 'link') return linked ? { text: 'Open page', hyperlink: String(value) } : String(value);
        if (column.kind === 'date') return londonDay(value instanceof Date ? value : new Date(value));
        if (column.kind === 'gapPercent') return Number(value) / 100;
        return value;
      }),
    );
    columns.forEach((column, at) => {
      if (column.kind !== 'link' || !linked) return;
      const cell = line.getCell(at + 1);
      if (cell.value) cell.font = { color: { argb: 'FF2F5BD7' }, underline: true };
    });
    line.commit();
    written += 1;
    if (written % 100 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
  }
  sheet.commit();

  const about = workbook.addWorksheet('About this file');
  about.columns = [
    { key: 'label', width: 26 },
    { key: 'text', width: 100 },
  ];
  for (const [label, text] of options.about) {
    const entry = about.addRow([label, text]);
    entry.getCell(1).font = { bold: true };
    entry.getCell(2).alignment = { wrapText: true, vertical: 'top' };
    entry.getCell(1).alignment = { vertical: 'top' };
    entry.commit();
  }
  about.commit();
  await workbook.commit();
}
