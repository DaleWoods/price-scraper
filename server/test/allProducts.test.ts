import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import ExcelJS from 'exceljs';
import express from 'express';
import type { Standing } from '../src/domain/types.ts';

/**
 * All products lists every product we sell, not only those a competitor has
 * priced. The first real use showed why: the feeds had loaded the Tudor being
 * searched for, the tile counted it, and the table — which only drew products
 * with a competitor price — said there was nothing there.
 *
 * Every product is in exactly one state. The database settles which, for a
 * whole range at once; Check prices settles it in code, for one product at a
 * time. The two have to give the same answer about the same product, so each
 * state below is asked of both.
 *
 * Needs a database. Skipped when DATABASE_URL is unset.
 */
const DATABASE_URL = process.env.DATABASE_URL;

describe('All products', { skip: !DATABASE_URL && 'DATABASE_URL not set' }, () => {
  let comparison: typeof import('../src/services/comparison.ts');
  let query: typeof import('../src/db/pool.ts').query;
  let closePool: typeof import('../src/db/pool.ts').closePool;

  const prefix = 'tst-allp-';
  const brand = 'AllProductsTestBrand';
  let here = { id: 0, code: '' };
  let elsewhere = { id: 0, code: '' };
  const competitors: { one: number; two: number } = { one: 0, two: 0 };
  let everyCompetitor: number[] = [];
  const ids = new Map<string, number>();

  async function cleanup(): Promise<void> {
    await query(`DELETE FROM products WHERE internal_sku LIKE $1`, [`${prefix}%`]);
    await query('DELETE FROM competitors WHERE slug LIKE $1', [`${prefix}%`]);
  }

  async function product(sku: string, options: { price?: number | null; lookedFor?: number[]; site?: number } = {}): Promise<number> {
    const { price = 100, lookedFor = [], site = here.id } = options;
    const { rows } = await query<{ id: number }>(
      `INSERT INTO products (internal_sku, brand, product_name, source, looked_for)
       VALUES ($1, $2, $3, 'manual', $4) RETURNING id`,
      [`${prefix}${sku}`, brand, `Test ${sku}`, lookedFor],
    );
    const id = Number(rows[0]!.id);
    ids.set(sku, id);
    if (price != null) {
      await query(`INSERT INTO fascia_prices (product_id, fascia_id, price, currency) VALUES ($1, $2, $3, 'GBP')`, [id, site, price]);
    }
    return id;
  }

  /** A competitor's page for it, and the price read from it when there is one. */
  async function sells(sku: string, competitorId: number, price: number | null, inStock: boolean | null = true): Promise<void> {
    const { rows } = await query<{ id: number }>(
      `INSERT INTO product_matches (product_id, competitor_id, competitor_url, confidence, status)
       VALUES ($1, $2, $3, 100, 'confirmed') RETURNING id`,
      [ids.get(sku), competitorId, `http://127.0.0.1:9/${competitorId}/${sku}`],
    );
    if (price == null) return;
    await query(
      `INSERT INTO price_observations (product_id, competitor_id, match_id, price, currency, in_stock, source_url, lead_text, lead_days)
       VALUES ($1, $2, $3, $4, 'GBP', $5, 'http://127.0.0.1:9/p', '3 days', 3)`,
      [ids.get(sku), competitorId, rows[0]!.id, price, inStock],
    );
  }

  /** What each product is, and where it should be said to stand. */
  const EXPECTED: Record<string, Standing> = {
    undercut: 'higher',
    'small-undercut': 'higher',
    // Out of stock at the cheaper one, so the comparison is with the other.
    'cheaper-one-is-out': 'lower',
    level: 'equal',
    dearer: 'lower',
    'all-out': 'unavailable',
    'stock-not-said': 'higher',
    'no-price-read': 'listed',
    'ours-out-in-feed': 'ours_out_of_stock',
    'ours-out-on-page': 'ours_out_of_stock',
    'typed-in': 'no_price',
    'not-sold': 'not_sold',
    'part-looked': 'not_checked',
    'not-checked': 'not_checked',
  };

  before(async () => {
    comparison = await import('../src/services/comparison.ts');
    ({ query, closePool } = await import('../src/db/pool.ts'));
    const { rows: fascias } = await query<{ id: number; code: string }>('SELECT id, code FROM fascias WHERE enabled ORDER BY code LIMIT 2');
    here = fascias[0]!;
    elsewhere = fascias[1]!;
    await cleanup();

    for (const key of ['one', 'two'] as const) {
      const { rows } = await query<{ id: number }>(
        `INSERT INTO competitors (slug, display_name, base_url, search_url_pattern, enabled, config)
         VALUES ($1, $2, 'http://127.0.0.1:9', 'http://127.0.0.1:9/s?q={query}', TRUE, '{}'::jsonb) RETURNING id`,
        [`${prefix}${key}`, `All Products ${key}`],
      );
      competitors[key] = Number(rows[0]!.id);
    }
    everyCompetitor = (await comparison.watchedCompetitors()).map((competitor) => competitor.id);

    await product('undercut');
    await sells('undercut', competitors.one, 80);
    await sells('undercut', competitors.two, 90);
    await product('small-undercut');
    await sells('small-undercut', competitors.one, 95);
    await product('cheaper-one-is-out');
    await sells('cheaper-one-is-out', competitors.one, 60, false);
    await sells('cheaper-one-is-out', competitors.two, 130);
    await product('level');
    await sells('level', competitors.one, 100);
    await product('dearer');
    await sells('dearer', competitors.one, 120);
    await product('all-out');
    await sells('all-out', competitors.one, 70, false);
    await product('stock-not-said');
    await sells('stock-not-said', competitors.one, 99, null);
    await product('no-price-read', { lookedFor: everyCompetitor });
    await sells('no-price-read', competitors.one, null);
    await product('typed-in', { price: null });
    await product('not-sold', { lookedFor: everyCompetitor });
    await product('part-looked', { lookedFor: [competitors.one] });
    await product('not-checked');

    // Out of stock with us, in the two ways that is known: the feed says so,
    // or our own page did. Both keep the price they are listed at.
    await product('ours-out-in-feed', { price: null });
    await query(`INSERT INTO fascia_out_of_stock (product_id, fascia_id, price) VALUES ($1, $2, 100)`, [ids.get('ours-out-in-feed'), here.id]);
    await sells('ours-out-in-feed', competitors.one, 80);
    await product('ours-out-on-page');
    await query(`UPDATE fascia_prices SET in_stock = FALSE WHERE product_id = $1`, [ids.get('ours-out-on-page')]);
    await sells('ours-out-on-page', competitors.one, 80);

    // Not part of this site's range at all.
    await product('other-site', { site: elsewhere.id });
    await product('other-site-out', { price: null });
    await query(`INSERT INTO fascia_out_of_stock (product_id, fascia_id, price) VALUES ($1, $2, 100)`, [ids.get('other-site-out'), elsewhere.id]);
    await product('gone');
    await query('UPDATE products SET delisted_at = now() WHERE id = $1', [ids.get('gone')]);
  });

  after(async () => {
    await cleanup();
    await closePool();
  });

  const filters = () => ({ fasciaCode: here.code, brand, limit: 50 });
  const skuOf = (row: { product: { internal_sku: string } }) => row.product.internal_sku.replace(prefix, '');

  it('says where every product stands, and lists only this site’s range', async () => {
    const page = await comparison.getComparison(filters());
    assert.deepEqual(Object.fromEntries(page.rows.map((row) => [skuOf(row), row.standing])), EXPECTED);
    assert.equal(page.total, Object.keys(EXPECTED).length);
  });

  it('puts the widest gap first, and what cannot be compared after what can', async () => {
    const { rows } = await comparison.getComparison(filters());
    assert.deepEqual(rows.slice(0, 7).map(skuOf), [
      'undercut', 'small-undercut', 'stock-not-said', 'level', 'cheaper-one-is-out', 'dearer', 'all-out',
    ]);
  });

  it('counts every product once: the states add up to the whole', async () => {
    const { counts, products } = await comparison.getComparison({ ...filters(), limit: 1 });
    const expected: Record<string, number> = Object.fromEntries(comparison.STANDINGS.map((standing) => [standing, 0]));
    for (const standing of Object.values(EXPECTED)) expected[standing]! += 1;
    assert.deepEqual(counts, expected);
    assert.equal(products, Object.keys(EXPECTED).length);
  });

  it('shows exactly the products in the state asked for, and still counts the rest', async () => {
    for (const standing of comparison.STANDINGS) {
      const page = await comparison.getComparison({ ...filters(), standing });
      const expected = Object.keys(EXPECTED).filter((sku) => EXPECTED[sku] === standing);
      assert.deepEqual(new Set(page.rows.map(skuOf)), new Set(expected), standing);
      assert.equal(page.total, expected.length, standing);
      assert.equal(page.products, Object.keys(EXPECTED).length);
    }
  });

  it('compares with the cheapest competitor that has it in stock', async () => {
    const { rows } = await comparison.getComparison(filters());
    const row = (sku: string) => rows.find((entry) => skuOf(entry) === sku)!;
    assert.deepEqual(
      [row('undercut').bestCompetitorPrice, row('undercut').deltaAbs, row('undercut').deltaPct],
      [80, 20, 20],
    );
    assert.deepEqual([row('cheaper-one-is-out').bestCompetitorPrice, row('cheaper-one-is-out').deltaAbs], [130, -30]);
    // The one that is out of stock is still shown, with its price.
    assert.deepEqual(row('cheaper-one-is-out').competitors.map((entry) => [entry.price, entry.inStock]), [[60, false], [130, true]]);
    // A delivery promise is not shown for something out of stock.
    assert.deepEqual(row('cheaper-one-is-out').competitors.map((entry) => entry.leadText), [null, '3 days']);
  });

  it('keeps the price of something out of stock with us, without comparing it', async () => {
    const { rows } = await comparison.getComparison(filters());
    for (const sku of ['ours-out-in-feed', 'ours-out-on-page']) {
      const row = rows.find((entry) => skuOf(entry) === sku)!;
      assert.deepEqual([row.product.our_price, row.product.our_out_of_stock_price, row.product.our_in_stock], [null, 100, false], sku);
      assert.equal(row.deltaAbs, null, sku);
      assert.equal(row.competitors[0]!.deltaAbs, 20, sku);
    }
  });

  it('tells "not sold here" apart from "not checked yet", competitor by competitor', async () => {
    const { rows } = await comparison.getComparison(filters());
    const row = rows.find((entry) => skuOf(entry) === 'part-looked')!;
    assert.deepEqual(row.lookedFor, [competitors.one]);
    const listed = rows.find((entry) => skuOf(entry) === 'no-price-read')!.listedNoPrice;
    assert.deepEqual(listed.map((page) => page.competitorId), [competitors.one]);
    assert.match(listed[0]!.url, /no-price-read$/);
  });

  it('agrees with Check prices about every product', async () => {
    const { getLookups } = await import('../src/services/lookup.ts');
    const { rows } = await comparison.getComparison(filters());
    const results = await getLookups(rows.map((row) => row.product.id), null);
    assert.equal(results.length, rows.length);
    for (const [index, row] of rows.entries()) {
      const result = results[index]!;
      assert.equal(result.standing, row.standing, skuOf(row));
      assert.equal(result.cheapest?.price ?? null, row.bestCompetitorPrice, skuOf(row));
      assert.equal(result.cheapest?.deltaAbs ?? null, row.deltaAbs, skuOf(row));
    }
  });

  it('is another set of products at another of our sites', async () => {
    const page = await comparison.getComparison({ ...filters(), fasciaCode: elsewhere.code });
    // Its own, and the one typed in by hand, which belongs to no site.
    assert.deepEqual(page.rows.map(skuOf).sort(), ['other-site', 'other-site-out', 'typed-in']);
  });

  it('finds a product with no competitor price by searching for it', async () => {
    const page = await comparison.getComparison({ ...filters(), search: `${prefix}not-checked` });
    assert.deepEqual(page.rows.map(skuOf), ['not-checked']);
  });

  it('pages through every product without losing or repeating any', async () => {
    const seen: string[] = [];
    for (let offset = 0; offset < 20; offset += 4) {
      const page = await comparison.getComparison({ ...filters(), limit: 4, offset });
      seen.push(...page.rows.map(skuOf));
    }
    const everything = await comparison.getComparison(filters());
    assert.deepEqual(seen, everything.rows.map(skuOf));
  });

  it('a download holds every product, in the order of the page', async () => {
    const download = await comparison.downloadComparison({ fasciaCode: here.code, brand });
    const skus: string[] = [];
    for await (const row of download.rows) skus.push(skuOf(row));
    const everything = await comparison.getComparison(filters());
    assert.deepEqual(skus, everything.rows.map(skuOf));
    assert.equal(download.total, skus.length);

    const some = await comparison.downloadComparison({ fasciaCode: here.code, brand, standing: 'higher' });
    const higher: string[] = [];
    for await (const row of some.rows) higher.push(skuOf(row));
    assert.deepEqual(higher, ['undercut', 'small-undercut', 'stock-not-said']);
  });

  it('the Download Excel button gives what the filters on the page select', async () => {
    const { comparisonRouter } = await import('../src/routes/comparison.ts');
    const app = express();
    app.use('/api/comparison', comparisonRouter);
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const open = async (params: Record<string, string>) => {
      const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/comparison/export.xlsx`;
      const response = await fetch(`${address}?${new URLSearchParams({ fascia: here.code, brand, ...params })}`);
      assert.equal(response.status, 200);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(await response.arrayBuffer());
      const sheet = book.getWorksheet('Prices')!;
      const column = (header: string) => (sheet.getRow(1).values as unknown[]).indexOf(header);
      const rows: string[][] = [];
      for (let row = 2; row <= sheet.actualRowCount; row += 1) {
        const text = (header: string) => String(sheet.getRow(row).getCell(column(header)).value ?? '');
        rows.push([text('SKU').slice(prefix.length), text('Where it stands')]);
      }
      return rows;
    };
    try {
      assert.deepEqual(await open({ standing: 'higher' }), [
        ['undercut', "They're cheaper"],
        ['small-undercut', "They're cheaper"],
        ['stock-not-said', "They're cheaper"],
      ]);
      // Everything, not only the first page: the page itself asks for 100 at a time.
      const all = await open({ limit: '3' });
      assert.equal(all.length, (await comparison.getComparison(filters())).total);
      assert.deepEqual(await open({ search: `${prefix}not-sold` }), [['not-sold', 'No competitor sells it']]);
    } finally {
      server.close();
    }
  });

  it('a competitor switched on since has not been looked at yet, so nothing is "not sold" by everybody', async () => {
    await query('UPDATE competitors SET enabled = FALSE WHERE id = $1', [competitors.two]);
    try {
      await query('UPDATE products SET looked_for = array_remove(looked_for, $2::bigint) WHERE id = $1', [ids.get('not-sold'), competitors.two]);
      const without = await comparison.getComparison({ ...filters(), standing: 'not_sold' });
      assert.deepEqual(without.rows.map(skuOf), ['not-sold']);
      await query('UPDATE competitors SET enabled = TRUE WHERE id = $1', [competitors.two]);
      const again = await comparison.getComparison({ ...filters(), standing: 'not_checked' });
      assert.ok(again.rows.map(skuOf).includes('not-sold'));
    } finally {
      await query('UPDATE competitors SET enabled = TRUE WHERE id = $1', [competitors.two]);
      await query('UPDATE products SET looked_for = $2 WHERE id = $1', [ids.get('not-sold'), everyCompetitor]);
    }
  });
});
