import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import ExcelJS from 'exceljs';
import express from 'express';
import type { LookupCompetitor, LookupStatus } from '../src/services/lookup.ts';

/**
 * What a check says about a product: competitor by competitor, and in one line.
 *
 * The line at the top is the part people read, so it must not run ahead of the
 * answers. It used to say "We are the cheapest" while two of three competitors
 * were still being asked.
 */
describe('the one line on where a product stands', () => {
  const competitor = (status: LookupStatus, price: number | null = null, inStock: boolean | null = true): LookupCompetitor => ({
    slug: `c-${price ?? status}`,
    name: `C ${price ?? status}`,
    hasLogo: false,
    status,
    price,
    wasPrice: null,
    onSale: false,
    inStock,
    leadText: null,
    leadDays: null,
    url: status === 'found' ? 'http://127.0.0.1:9/p' : null,
    title: null,
    seenAt: null,
    matchedOn: null,
    note: null,
  });
  const found = (price: number, inStock: boolean | null = true) => competitor('found', price, inStock);
  const stands = async (competitors: LookupCompetitor[], ours: { price?: number | null; inStock?: boolean | null } = {}) => {
    const { standingOfLookup } = await import('../src/services/lookup.ts');
    return standingOfLookup({ price: 100, inStock: true, ...ours }, competitors);
  };

  it('waits for every competitor before saying we are cheapest, or that nobody sells it', async () => {
    assert.equal((await stands([found(120), competitor('checking')])).standing, 'checking');
    assert.equal((await stands([found(100), competitor('checking')])).standing, 'checking');
    assert.equal((await stands([competitor('not_found'), competitor('checking')])).standing, 'checking');
    assert.equal((await stands([found(120), competitor('not_found')])).standing, 'lower');
    assert.equal((await stands([competitor('not_found'), competitor('not_found')])).standing, 'not_sold');
  });

  it('says someone is cheaper as soon as one is: nothing still to come can change that', async () => {
    const { standing, cheapest } = await stands([found(80), found(120), competitor('checking')]);
    assert.equal(standing, 'higher');
    assert.deepEqual([cheapest!.price, cheapest!.deltaAbs, cheapest!.deltaPct], [80, 20, 20]);
  });

  it('counts only a competitor that has it in stock', async () => {
    const { standing, cheapest } = await stands([found(60, false), found(120)]);
    assert.equal(standing, 'lower');
    assert.equal(cheapest!.price, 120);
    assert.equal((await stands([found(60, false), competitor('not_found')])).standing, 'unavailable');
    // A page that does not mention stock is taken as having it.
    assert.equal((await stands([found(60, null)])).standing, 'higher');
  });

  it('does not say "nobody sells it" when a site did not answer', async () => {
    assert.equal((await stands([competitor('not_found'), competitor('blocked')])).standing, 'could_not_check');
    assert.equal((await stands([competitor('not_found'), competitor('error')])).standing, 'could_not_check');
    // There is a page for it, though no price came off it: they do list it.
    const page = { ...competitor('error'), url: 'http://127.0.0.1:9/p' };
    assert.equal((await stands([competitor('not_found'), page])).standing, 'listed');
    assert.equal((await stands([competitor('not_found'), competitor('not_checked')])).standing, 'not_checked');
    assert.equal((await stands([])).standing, 'not_checked');
  });

  it('with no live price of ours there is nothing to compare, but their price is still given', async () => {
    const out = await stands([found(80)], { inStock: false });
    assert.equal(out.standing, 'ours_out_of_stock');
    assert.deepEqual([out.cheapest!.price, out.cheapest!.deltaAbs], [80, null]);
    assert.equal((await stands([found(80)], { price: null, inStock: null })).standing, 'no_price');
  });
});

const DATABASE_URL = process.env.DATABASE_URL;

/** Needs a database. Skipped when DATABASE_URL is unset. */
describe('what each competitor answered', { skip: !DATABASE_URL && 'DATABASE_URL not set' }, () => {
  let query: typeof import('../src/db/pool.ts').query;
  let closePool: typeof import('../src/db/pool.ts').closePool;
  let lookup: typeof import('../src/services/lookup.ts');
  let comparison: typeof import('../src/services/comparison.ts');

  const prefix = 'tst-result-';
  const slug = `${prefix}shop`;
  let shop = 0;
  let productId = 0;
  const runs: number[] = [];

  before(async () => {
    ({ query, closePool } = await import('../src/db/pool.ts'));
    lookup = await import('../src/services/lookup.ts');
    comparison = await import('../src/services/comparison.ts');
    await query('DELETE FROM competitors WHERE slug = $1', [slug]);
    const { rows } = await query<{ id: number }>(
      `INSERT INTO competitors (slug, display_name, base_url, search_url_pattern, enabled, config, brands)
       VALUES ($1, 'Result Shop', 'http://127.0.0.1:9', 'http://127.0.0.1:9/s?q={query}', TRUE, '{}'::jsonb, '{}') RETURNING id`,
      [slug],
    );
    shop = Number(rows[0]!.id);
  });

  beforeEach(async () => {
    await query('DELETE FROM products WHERE internal_sku LIKE $1', [`${prefix}%`]);
    const { rows } = await query<{ id: number }>(
      `INSERT INTO products (internal_sku, brand, product_name, source) VALUES ($1, 'ResultBrand', 'Result Watch', 'manual') RETURNING id`,
      [`${prefix}1`],
    );
    productId = Number(rows[0]!.id);
    await query(
      `INSERT INTO fascia_prices (product_id, fascia_id, price) SELECT $1, id, 100 FROM fascias WHERE enabled ORDER BY code LIMIT 1`,
      [productId],
    );
  });

  after(async () => {
    await query('DELETE FROM products WHERE internal_sku LIKE $1', [`${prefix}%`]);
    await query('DELETE FROM scrape_runs WHERE id = ANY($1)', [runs]);
    await query('DELETE FROM competitors WHERE slug = $1', [slug]);
    await closePool();
  });

  /** A check that ended some hours ago, and what it recorded for this product at the shop. */
  async function check(
    hoursAgo: number,
    outcome: { status: 'ok' | 'error' | 'skipped'; kind?: string; error?: string } | null,
    options: { single?: boolean; status?: 'completed' | 'running' } = {},
  ): Promise<number> {
    const { rows } = await query<{ id: number }>(
      `INSERT INTO scrape_runs (trigger, status, product_id, started_at, finished_at)
       VALUES ('manual', $1, $2, now() - make_interval(hours => $3), CASE WHEN $1 = 'completed' THEN now() - make_interval(hours => $3) END)
       RETURNING id`,
      [options.status ?? 'completed', options.single ? productId : null, hoursAgo],
    );
    const id = Number(rows[0]!.id);
    runs.push(id);
    if (outcome) {
      await query(
        `INSERT INTO scrape_run_items (run_id, product_id, competitor_id, status, error_kind, error, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() - make_interval(hours => $7))`,
        [id, productId, shop, outcome.status, outcome.kind ?? null, outcome.error ?? null, hoursAgo],
      );
    }
    return id;
  }
  const lookedFor = () => query('UPDATE products SET looked_for = ARRAY[$1::bigint] WHERE id = $2', [shop, productId]);
  const answer = async (runId: number | null = null) => {
    const result = (await lookup.getLookups([productId], runId))[0]!;
    return { ...result.competitors.find((entry) => entry.slug === slug)!, checkedAt: result.checkedAt };
  };
  const hoursSince = (at: string | null) => (at == null ? null : Math.round((Date.now() - new Date(at).getTime()) / 3_600_000));
  /** The same product on All products: the word in the table, and the panel beside it. */
  const onAllProducts = async () => {
    const { rows } = await comparison.getComparison({ search: `${prefix}1` });
    const row = rows[0]!;
    const { competitors } = await comparison.getProductCoverage(productId);
    const panel = competitors.find((entry) => entry.competitorId === shop)!;
    const table = row.competitors.some((entry) => entry.competitorId === shop)
      ? 'priced'
      : row.listedNoPrice.some((entry) => entry.competitorId === shop)
        ? 'listed'
        : row.lookedFor.includes(shop)
          ? 'not_sold'
          : row.couldNotCheck.some((entry) => entry.competitorId === shop)
            ? 'could_not_check'
            : 'not_checked';
    assert.equal(table, panel.status, 'the table and the panel beside it');
    return panel;
  };

  it('nothing recorded: not checked yet, and no date for a check that never was', async () => {
    const said = await answer();
    assert.deepEqual([said.status, said.checkedAt], ['not_checked', null]);
    assert.equal((await onAllProducts()).status, 'not_checked');
  });

  it('a check that failed is "couldn\'t check", whether it broke or was turned away', async () => {
    const broke = await check(5, { status: 'error', kind: 'timeout', error: 'Timed out' });
    assert.equal((await answer(broke)).status, 'error');
    const panel = await onAllProducts();
    assert.equal(panel.status, 'could_not_check');
    assert.match(panel.reason!, /Timed out/);

    // Turned away part-way: what it had not got to is "skipped", not "error".
    const turnedAway = await check(2, { status: 'skipped', kind: 'blocked', error: 'Refused' });
    assert.equal((await answer(turnedAway)).status, 'blocked');
    assert.equal((await onAllProducts()).status, 'could_not_check');
  });

  it('a list opened again later gives the newest answer, not the one it had at the time', async () => {
    const list = await check(48, { status: 'skipped', kind: 'blocked' });
    await check(3, { status: 'skipped', kind: 'not_listed' });
    await lookedFor();
    const said = await answer(list);
    assert.equal(said.status, 'not_found');
    assert.equal(hoursSince(said.checkedAt), 3);
    const panel = await onAllProducts();
    assert.equal(panel.status, 'not_sold');
    assert.match(panel.reason!, /nothing they list has the same barcode or reference/);
  });

  it('a check that has just failed says so, even where an earlier one had looked', async () => {
    await lookedFor();
    const now = await check(0, { status: 'error', kind: 'timeout' }, { single: true });
    assert.equal((await answer(now)).status, 'error');
    // Looked at any other way, what was established before still stands.
    assert.equal((await answer()).status, 'not_found');
    assert.equal((await onAllProducts()).status, 'not_sold');
  });

  it('while it runs, only this check\'s own answers count', async () => {
    await check(48, { status: 'error', kind: 'timeout' });
    const running = await check(0, null, { status: 'running' });
    assert.equal((await answer(running)).status, 'checking');
    await query('UPDATE scrape_runs SET status = \'completed\', finished_at = now() WHERE id = $1', [running]);
  });

  it('a page that became another product is not an answer about this one', async () => {
    await check(1, { status: 'error', kind: 'identity_mismatch' });
    assert.equal((await answer()).status, 'not_checked');
    const panel = await onAllProducts();
    assert.equal(panel.status, 'not_checked');
    assert.match(panel.reason!, /now shows a different product/);
  });

  it('a page with no price is listed, and linked to', async () => {
    await query(
      `INSERT INTO product_matches (product_id, competitor_id, competitor_url, confidence, status)
       VALUES ($1, $2, 'http://127.0.0.1:9/its-page', 100, 'confirmed')`,
      [productId, shop],
    );
    await check(1, { status: 'error', kind: 'no_price_found' });
    const said = await answer();
    assert.deepEqual([said.status, said.url], ['error', 'http://127.0.0.1:9/its-page']);
    const panel = await onAllProducts();
    assert.deepEqual([panel.status, panel.url], ['listed', 'http://127.0.0.1:9/its-page']);
  });

  it('a brand we have said they do not sell is explained as that', async () => {
    await query(`UPDATE competitors SET brands = '{SomethingElse}' WHERE id = $1`, [shop]);
    await lookedFor();
    assert.match((await onAllProducts()).reason!, /not selling ResultBrand/);
    await query(`UPDATE competitors SET brands = '{}' WHERE id = $1`, [shop]);
  });

  it('a list downloads with the same answers, and says what was not found', async () => {
    const checked = await check(1, { status: 'error', kind: 'timeout' });
    const { rows } = await query<{ id: number }>(
      `INSERT INTO lookup_batches (file_name, input_values, product_ids, unresolved, processed, status, run_id)
       VALUES ('tst list.xlsx', ARRAY['a', 'nothing-like-it'], ARRAY[$1::bigint], ARRAY['nothing-like-it'], 2, 'done', $2) RETURNING id`,
      [productId, checked],
    );
    const { lookupRouter } = await import('../src/routes/lookup.ts');
    const app = express();
    app.use('/api/lookup', lookupRouter);
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/lookup/batch`;
    try {
      const response = await fetch(`${address}/${rows[0]!.id}/export.xlsx`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-disposition') ?? '', /prices-tst-list-/);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(await response.arrayBuffer());
      const sheet = book.getWorksheet('Prices')!;
      const cell = (header: string) => sheet.getRow(2).getCell((sheet.getRow(1).values as unknown[]).indexOf(header)).value;
      assert.equal(cell('SKU'), `${prefix}1`);
      assert.equal(cell('Our price'), 100);
      assert.equal(cell('Result Shop price'), "Couldn't check");
      const everything = book.worksheets.flatMap((page) => page.getSheetValues().flat()).map(String);
      assert.ok(everything.includes('nothing-like-it'), 'what we could not find is in the file too');

      assert.equal((await fetch(`${address}/0/export.xlsx`)).status, 404);
    } finally {
      server.close();
      await query('DELETE FROM lookup_batches WHERE id = $1', [rows[0]!.id]);
    }
  });
});
