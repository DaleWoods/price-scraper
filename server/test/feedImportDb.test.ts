import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

/**
 * End-to-end cover for the riskiest part of the importer: a feed being
 * authoritative for its fascia.
 *
 * Needs a database. Skipped when DATABASE_URL is unset so the unit suite still
 * runs anywhere, rather than failing for a missing service.
 */
const DATABASE_URL = process.env.DATABASE_URL;

describe('importFeed against a database', { skip: !DATABASE_URL && 'DATABASE_URL not set' }, () => {
  let importFeed: typeof import('../src/import/feedImport.ts').importFeed;
  let query: typeof import('../src/db/pool.ts').query;
  let closePool: typeof import('../src/db/pool.ts').closePool;
  let fasciaCode: string;
  let secondFasciaCode: string;

  const HEADER =
    'id\ttitle\tdescription\tproduct_type\tlink\tavailability\tprice\tsale_price\t' +
    'sale_price_effective_date\tprice_visible\tbrand\tgtin\tmpn\tmetal_type';

  function feed(rows: string[]): Buffer {
    return Buffer.from([HEADER, ...rows].join('\n'), 'utf8');
  }

  /** One product row; blanks for the fields a given test does not care about. */
  function row(
    id: string,
    price: string,
    {
      sale = '',
      window = '',
      visible = 'TRUE',
      availability = 'in stock',
      link = `https://example.test/${id}`,
    } = {},
  ): string {
    return [
      id, `Test ${id}`, 'desc', 'Watches', link, availability,
      price, sale, window, visible, 'TestBrand', '', `MPN-${id}`, 'Steel',
    ].join('\t');
  }

  const skus = ['tst-90000001', 'tst-90000002', 'tst-90000003'];

  /** Highest feed_imports id that existed before this suite ran. */
  let feedImportWatermark = 0;

  before(async () => {
    ({ importFeed } = await import('../src/import/feedImport.ts'));
    ({ query, closePool } = await import('../src/db/pool.ts'));
    const { rows } = await query<{ code: string }>(
      'SELECT code FROM fascias WHERE enabled ORDER BY code LIMIT 2',
    );
    fasciaCode = rows[0]!.code;
    secondFasciaCode = rows[1]?.code ?? rows[0]!.code;
    await query('DELETE FROM products WHERE internal_sku = ANY($1)', [skus]);

    // Every import writes an audit row, and those are fixtures too. A
    // watermark rather than a list of filenames, so adding a test later cannot
    // quietly start leaving rows behind again.
    const { rows: watermark } = await query<{ max: string | null }>(
      'SELECT max(id)::text AS max FROM feed_imports',
    );
    feedImportWatermark = Number(watermark[0]?.max ?? 0);
  });

  after(async () => {
    await query('DELETE FROM products WHERE internal_sku = ANY($1)', [skus]);
    await query('DELETE FROM feed_imports WHERE id > $1', [feedImportWatermark]);
    await closePool();
  });

  async function listedSkus(): Promise<string[]> {
    const { rows } = await query<{ internal_sku: string }>(
      'SELECT internal_sku FROM products WHERE internal_sku = ANY($1) AND delisted_at IS NULL ORDER BY 1',
      [skus],
    );
    return rows.map((r) => r.internal_sku);
  }

  it('refuses the feed of another of our sites, and changes nothing', async () => {
    await importFeed(feed([row(skus[0]!, '100.0 GBP'), row(skus[1]!, '200.0 GBP')]), 'right.tsv', fasciaCode);
    const other = fasciaCode === '439' ? 'https://www.goldsmiths.co.uk' : 'https://www.mappinandwebb.com';
    const imports = async () => (await query<{ n: string }>('SELECT count(*) AS n FROM feed_imports')).rows[0]!.n;
    const before = await imports();
    await assert.rejects(
      importFeed(
        feed([row(skus[2]!, '300.0 GBP', { link: `${other}/p/1` }), row(skus[1]!, '400.0 GBP', { link: `${other}/p/2` })]),
        'wrong.tsv',
        fasciaCode,
      ),
      /This is the (Mappin & Webb|Goldsmiths) feed, not .+Nothing has been changed\./,
    );
    assert.deepEqual(await listedSkus(), [skus[0], skus[1]], 'their site keeps what it had');
    assert.equal(await imports(), before);

    // One stray address is no reason to refuse a site its own feed.
    const own = fasciaCode === '439' ? 'https://www.mappinandwebb.com' : 'https://www.goldsmiths.co.uk';
    await importFeed(
      feed([
        row(skus[0]!, '100.0 GBP', { link: `${other}/p/1` }),
        row(skus[1]!, '200.0 GBP', { link: `${own}/p/2` }),
        row(skus[2]!, '300.0 GBP', { link: `${own}/p/3` }),
      ]),
      'stray.tsv',
      fasciaCode,
    );
    assert.deepEqual(await listedSkus(), [skus[0], skus[1], skus[2]]);
  });

  it('imports every product in the file', async () => {
    const result = await importFeed(
      feed([row(skus[0]!, '100.0 GBP'), row(skus[1]!, '200.0 GBP'), row(skus[2]!, '300.0 GBP')]),
      'three.tsv',
      fasciaCode,
    );
    assert.equal(result.pricesWritten, 3);
    assert.deepEqual(await listedSkus(), skus);
  });

  it('delists products a later feed leaves out', async () => {
    // The reported bug: a one-product feed did not narrow what gets scanned.
    const result = await importFeed(feed([row(skus[1]!, '250.0 GBP')]), 'one.tsv', fasciaCode);

    assert.equal(result.pricesWritten, 1);
    assert.equal(result.stalePricesRemoved, 2);
    assert.equal(result.productsDelisted, 2);
    assert.deepEqual(await listedSkus(), [skus[1]]);
  });

  it('keeps the delisted rows rather than deleting them', async () => {
    const { rows } = await query<{ count: number }>(
      'SELECT count(*)::int AS count FROM products WHERE internal_sku = ANY($1)',
      [skus],
    );
    assert.equal(rows[0]!.count, 3, 'price history must survive a delisting');
  });

  it('relists a product that comes back in a later feed', async () => {
    const result = await importFeed(
      feed([row(skus[0]!, '100.0 GBP'), row(skus[1]!, '200.0 GBP'), row(skus[2]!, '300.0 GBP')]),
      'three-again.tsv',
      fasciaCode,
    );
    assert.equal(result.productsRelisted, 2);
    assert.equal(result.productsDelisted, 0);
    assert.deepEqual(await listedSkus(), skus);
  });

  it('applies a sale price that is cheaper and currently open', async () => {
    const result = await importFeed(
      feed([
        row(skus[0]!, '100.0 GBP', { sale: '80.0 GBP' }),
        row(skus[1]!, '200.0 GBP'),
        row(skus[2]!, '300.0 GBP'),
      ]),
      'sale.tsv',
      fasciaCode,
    );
    assert.equal(result.onSale, 1);

    const { rows } = await query<{ price: string; regular_price: string; on_sale: boolean }>(
      `SELECT fp.price, fp.regular_price, fp.on_sale FROM fascia_prices fp
       JOIN products p ON p.id = fp.product_id WHERE p.internal_sku = $1`,
      [skus[0]],
    );
    assert.equal(Number(rows[0]!.price), 80);
    assert.equal(Number(rows[0]!.regular_price), 100);
    assert.equal(rows[0]!.on_sale, true);
  });

  it('refuses a cheaper sale whose window has not opened', async () => {
    const result = await importFeed(
      feed([
        row(skus[0]!, '100.0 GBP', {
          sale: '80.0 GBP',
          window: '2099-01-01T00:00:00Z/2099-02-01T00:00:00Z',
        }),
        row(skus[1]!, '200.0 GBP'),
        row(skus[2]!, '300.0 GBP'),
      ]),
      'future-sale.tsv',
      fasciaCode,
    );
    assert.equal(result.onSale, 0);
    assert.equal(result.saleNotYetActive, 1);

    const { rows } = await query<{ price: string; on_sale: boolean }>(
      `SELECT fp.price, fp.on_sale FROM fascia_prices fp
       JOIN products p ON p.id = fp.product_id WHERE p.internal_sku = $1`,
      [skus[0]],
    );
    assert.equal(Number(rows[0]!.price), 100, 'the regular price applies until the sale starts');
    assert.equal(rows[0]!.on_sale, false);
  });

  it('records no price for a product whose price is hidden', async () => {
    const result = await importFeed(
      feed([
        row(skus[0]!, '100.0 GBP', { visible: 'FALSE' }),
        row(skus[1]!, '200.0 GBP'),
        row(skus[2]!, '300.0 GBP'),
      ]),
      'hidden.tsv',
      fasciaCode,
    );
    assert.equal(result.priceHidden, 1);
    assert.equal(result.pricesWritten, 2);
  });

  /**
   * Reported directly against a real Mappin & Webb export: 93 of 99 rows were
   * "out of stock" but all had price_visible=TRUE, and the importer only ever
   * checked that flag — every one of those 93 got priced and compared anyway.
   */
  it('records no price for a product that is out of stock, even with price_visible=TRUE', async () => {
    const result = await importFeed(
      feed([
        row(skus[0]!, '100.0 GBP', { availability: 'out of stock' }),
        row(skus[1]!, '200.0 GBP', { availability: 'preorder' }),
        row(skus[2]!, '300.0 GBP'),
      ]),
      'stock.tsv',
      fasciaCode,
    );
    assert.equal(result.outOfStock, 2);
    assert.equal(result.pricesWritten, 1);
    assert.deepEqual(await listedSkus(), [skus[2]]);
  });

  it('remembers an out-of-stock product as out of stock, with its price, until it is back', async () => {
    await importFeed(
      feed([row(skus[0]!, '100.0 GBP', { availability: 'out of stock' }), row(skus[1]!, '200.0 GBP')]),
      'oos.tsv',
      fasciaCode,
    );
    const held = async () =>
      (
        await query<{ internal_sku: string; price: string | null }>(
          `SELECT p.internal_sku, o.price FROM fascia_out_of_stock o
           JOIN products p ON p.id = o.product_id
           WHERE p.internal_sku = ANY($1::text[]) ORDER BY p.internal_sku`,
          [skus],
        )
      ).rows.map((r) => [r.internal_sku, r.price == null ? null : Number(r.price)]);
    assert.deepEqual(await held(), [[skus[0], 100]]);

    const { getLookups } = await import('../src/services/lookup.ts');
    const { rows: ids } = await query<{ id: number }>('SELECT id FROM products WHERE internal_sku = $1', [skus[0]]);
    const [shown] = await getLookups([Number(ids[0]!.id)], null);
    assert.equal(shown!.product.inStock, false);
    assert.equal(shown!.product.price, 100);

    // Out of stock everywhere, so not checked at competitors: but it is still
    // in this site's feed, and All products says so rather than leaving it out.
    assert.deepEqual(await listedSkus(), [skus[1]]);
    const { getComparison } = await import('../src/services/comparison.ts');
    const { rows, counts } = await getComparison({ fasciaCode, search: 'tst-9000000' });
    assert.deepEqual(
      rows.map((r) => [r.product.internal_sku, r.standing, r.product.our_price ?? r.product.our_out_of_stock_price]),
      [
        [skus[0], 'ours_out_of_stock', 100],
        [skus[1], 'not_checked', 200],
      ],
    );
    assert.equal(counts.ours_out_of_stock, 1);

    // Back in stock on the next feed: no longer out of stock.
    await importFeed(feed([row(skus[0]!, '100.0 GBP'), row(skus[1]!, '200.0 GBP')]), 'back.tsv', fasciaCode);
    assert.deepEqual(await held(), []);
    const [again] = await getLookups([Number(ids[0]!.id)], null);
    assert.equal(again!.product.inStock, true);
  });

  it('links to Goldsmiths when a product is sold there, whichever feed came last', async (t) => {
    const { rows: sites } = await query<{ code: string }>("SELECT code FROM fascias WHERE code IN ('197', '470')");
    if (sites.length < 2) {
      t.skip('needs both Goldsmiths and Watches of Switzerland in this database');
      return;
    }
    await importFeed(feed([row(skus[0]!, '100.0 GBP')]), 'gs.tsv', '197');
    await importFeed(feed([row(skus[0]!, '100.0 GBP')]), 'wos.tsv', '470');
    const { getLookups, siteFromUrl } = await import('../src/services/lookup.ts');
    const { rows: ids } = await query<{ id: number }>('SELECT id FROM products WHERE internal_sku = $1', [skus[0]]);
    const [shown] = await getLookups([Number(ids[0]!.id)], null);
    assert.equal(shown!.product.siteName, 'Goldsmiths');
    assert.equal(siteFromUrl('https://www.watches-of-switzerland.co.uk/x'), 'Watches of Switzerland');
    assert.equal(siteFromUrl('https://www.mappinandwebb.com/x'), 'Mappin & Webb');
  });

  it('keeps a product whose link is not a web address, without the link', async () => {
    const result = await importFeed(
      feed([
        row(skus[0]!, '100.0 GBP', { link: 'javascript:alert(1)' }),
        row(skus[1]!, '200.0 GBP', { link: 'https://example.test/kept' }),
      ]),
      'links.tsv',
      fasciaCode,
    );
    assert.equal(result.pricesWritten, 2);
    const { rows } = await query<{ our_product_url: string | null; product_url: string | null }>(
      `SELECT p.our_product_url, fp.product_url FROM products p
         JOIN fascia_prices fp ON fp.product_id = p.id
         JOIN fascias f ON f.id = fp.fascia_id AND f.code = $2
        WHERE p.internal_sku = ANY($1) ORDER BY p.internal_sku`,
      [skus, fasciaCode],
    );
    assert.deepEqual(rows, [
      { our_product_url: null, product_url: null },
      { our_product_url: 'https://example.test/kept', product_url: 'https://example.test/kept' },
    ]);
  });

  it('is not thrown by an unfamiliar availability value — fails open rather than dropping the whole feed', async () => {
    const result = await importFeed(
      feed([row(skus[0]!, '100.0 GBP', { availability: 'special_order' })]),
      'unfamiliar.tsv',
      fasciaCode,
    );
    assert.equal(result.outOfStock, 0);
    assert.equal(result.pricesWritten, 1);
  });

  /**
   * The reported bug: the same SKU sold at more than one of our sites had one
   * shared products.our_product_url, so whichever fascia was imported last
   * silently overwrote the other's page — pasting the earlier site's own URL
   * into "Scan by URL" 404'd even though it came straight from that site's
   * feed. fascia_prices.product_url now keeps them apart.
   */
  it('keeps a separate product URL per fascia for the same SKU', async (t) => {
    if (secondFasciaCode === fasciaCode) {
      t.skip('only one fascia enabled in this database');
      return;
    }

    await importFeed(
      feed([row(skus[0]!, '100.0 GBP', { link: 'https://site-a.test/watch' })]),
      'site-a.tsv',
      fasciaCode,
    );
    await importFeed(
      feed([row(skus[0]!, '110.0 GBP', { link: 'https://site-b.test/watch' })]),
      'site-b.tsv',
      secondFasciaCode,
    );

    const { rows } = await query<{ code: string; product_url: string }>(
      `SELECT f.code, fp.product_url FROM fascia_prices fp
       JOIN products p ON p.id = fp.product_id
       JOIN fascias f  ON f.id = fp.fascia_id
       WHERE p.internal_sku = $1 ORDER BY f.code`,
      [skus[0]],
    );
    const byFascia = Object.fromEntries(rows.map((r) => [r.code, r.product_url]));
    assert.equal(byFascia[fasciaCode], 'https://site-a.test/watch');
    assert.equal(byFascia[secondFasciaCode], 'https://site-b.test/watch');
  });

  /**
   * A product added by hand is a test fixture, and no feed will ever mention
   * it. Without the exemption the feed's authority deletes its price and
   * delists it on the very next import — which is exactly when it is in use.
   */
  it('leaves a hand-added product alone, price and all', async () => {
    const manualSku = 'tst-manual-90000009';
    await query('DELETE FROM products WHERE internal_sku = $1', [manualSku]);

    const { rows: created } = await query<{ id: number }>(
      `INSERT INTO products (internal_sku, brand, product_name, source)
       VALUES ($1, 'TestBrand', 'Hand added', 'manual') RETURNING id`,
      [manualSku],
    );
    const productId = created[0]!.id;
    await query(
      `INSERT INTO fascia_prices (product_id, fascia_id, price)
       SELECT $1, id, 999 FROM fascias WHERE code = $2`,
      [productId, fasciaCode],
    );

    try {
      // A feed for the same fascia that does not mention it at all.
      await importFeed(feed([row(skus[1]!, '250.0 GBP')]), 'without-manual.tsv', fasciaCode);

      const { rows } = await query<{ live: boolean; prices: number }>(
        `SELECT (p.delisted_at IS NULL) AS live,
                (SELECT count(*)::int FROM fascia_prices fp WHERE fp.product_id = p.id) AS prices
         FROM products p WHERE p.id = $1`,
        [productId],
      );
      assert.equal(rows[0]!.live, true, 'a manual product must survive a feed that omits it');
      assert.equal(rows[0]!.prices, 1, 'and keep the price entered with it');
    } finally {
      await query('DELETE FROM products WHERE id = $1', [productId]);
    }
  });

  /**
   * Somebody looks a product up before the feeds are loaded, so it is stored
   * with the price on our own page. The feed then says it is out of stock. Kept
   * as "added by hand", its old price stood and it went on being compared.
   */
  it('takes over a product that was looked up before any feed mentioned it', async () => {
    const lookedUp = 'tst-90000008';
    await query('DELETE FROM products WHERE internal_sku = $1', [lookedUp]);
    const { rows: created } = await query<{ id: number }>(
      `INSERT INTO products (internal_sku, brand, product_name, source, looked_up_at)
       VALUES ($1, 'TestBrand', 'Looked up', 'manual', now()) RETURNING id`,
      [lookedUp],
    );
    const id = Number(created[0]!.id);
    await query(`INSERT INTO fascia_prices (product_id, fascia_id, price) SELECT $1, id, 999 FROM fascias WHERE code = $2`, [
      id,
      fasciaCode,
    ]);
    const { getLookups } = await import('../src/services/lookup.ts');
    const shown = async () => {
      const [result] = await getLookups([id], null);
      return [result!.product.price, result!.product.inStock];
    };
    try {
      assert.deepEqual(await shown(), [999, true]);
      await importFeed(feed([row(lookedUp, '950.0 GBP', { availability: 'out of stock' })]), 'now-out.tsv', fasciaCode);
      assert.deepEqual(await shown(), [950, false]);
      // And a later feed without it takes it off, like anything else.
      const result = await importFeed(feed([row(skus[1]!, '250.0 GBP')]), 'gone.tsv', fasciaCode);
      assert.equal(result.productsDelisted, 0, 'it was already off sale');
      const { rows } = await query<{ delisted: boolean }>('SELECT delisted_at IS NOT NULL AS delisted FROM products WHERE id = $1', [id]);
      assert.equal(rows[0]!.delisted, true);
    } finally {
      await query('DELETE FROM products WHERE id = $1', [id]);
    }
  });
});
