import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

/**
 * Every page has to give the same answer about the same product.
 *
 * They did not. Check prices used only competitors that are switched on and
 * matches that still stand; the other pages used every price ever recorded.
 * So a price from a competitor switched off weeks ago, or from a page since
 * found to be a different product, made a product "cheaper elsewhere" on All
 * products and Market position and not on Check prices.
 *
 * One product here has a real competitor price of 90 against our 100, and two
 * cheaper ones that must not count: 50 from a competitor that is switched off,
 * 60 from a page that turned out not to be this product. Each page is asked,
 * and each has to say 90.
 */
const DATABASE_URL = process.env.DATABASE_URL;

describe('which competitor prices count', { skip: !DATABASE_URL && 'DATABASE_URL not set' }, () => {
  let query: typeof import('../src/db/pool.ts').query;
  let closePool: typeof import('../src/db/pool.ts').closePool;
  let fasciaId = 0;
  let fasciaCode = '';
  let brand = '';
  let real = 0;
  let onlyOld = 0;
  const ids = new Map<string, number>();
  const PREFIX = 'tst-count-';

  async function cleanup(): Promise<void> {
    await query('DELETE FROM products WHERE internal_sku LIKE $1', [`${PREFIX}%`]);
    await query('DELETE FROM competitors WHERE slug LIKE $1', [`${PREFIX}%`]);
  }

  async function competitor(key: string, enabled: boolean): Promise<void> {
    const { rows } = await query<{ id: number }>(
      `INSERT INTO competitors (slug, display_name, base_url, search_url_pattern, brands, enabled, config)
       VALUES ($1, $2, 'https://x.test', 'https://x.test/s?q={query}', '{}', $3, '{}'::jsonb) RETURNING id`,
      [`${PREFIX}${key}`, `Count ${key}`, enabled],
    );
    ids.set(key, rows[0]!.id);
  }

  async function product(sku: string): Promise<number> {
    const { rows } = await query<{ id: number }>(
      `INSERT INTO products (internal_sku, brand, product_name, category, source)
       VALUES ($1, $2, $3, 'Watches', 'manual') RETURNING id`,
      [`${PREFIX}${sku}`, brand, `Count ${sku}`],
    );
    await query(`INSERT INTO fascia_prices (product_id, fascia_id, price, currency) VALUES ($1, $2, 100, 'GBP')`, [
      rows[0]!.id,
      fasciaId,
    ]);
    return rows[0]!.id;
  }

  /** Two observations, so that What moved has a change to report: twice the price, then the price. */
  async function priced(productId: number, at: string, price: number, match: 'confirmed' | 'rejected'): Promise<void> {
    const { rows } = await query<{ id: number }>(
      `INSERT INTO product_matches (product_id, competitor_id, competitor_url, confidence, status)
       VALUES ($1, $2, $3, 100, $4) RETURNING id`,
      [productId, ids.get(at), `https://x.test/${at}/${productId}`, match],
    );
    for (const [value, hours] of [[price * 2, 5], [price, 1]] as const) {
      await query(
        `INSERT INTO price_observations (product_id, competitor_id, match_id, price, currency, in_stock, source_url, observed_at)
         VALUES ($1, $2, $3, $4, 'GBP', TRUE, 'https://x.test/p', now() - make_interval(hours => $5))`,
        [productId, ids.get(at), rows[0]!.id, value, hours],
      );
    }
  }

  before(async () => {
    ({ query, closePool } = await import('../src/db/pool.ts'));
    await cleanup();
    const { rows } = await query<{ id: number; code: string }>('SELECT id, code FROM fascias WHERE enabled ORDER BY code LIMIT 1');
    fasciaId = rows[0]!.id;
    fasciaCode = rows[0]!.code;
    brand = 'CountTestBrand';
    await competitor('on', true);
    await competitor('off', false);
    await competitor('aside', true);

    real = await product('real');
    await priced(real, 'on', 90, 'confirmed');
    await priced(real, 'off', 50, 'confirmed');
    await priced(real, 'aside', 60, 'rejected');

    onlyOld = await product('only-old');
    await priced(onlyOld, 'off', 50, 'confirmed');
    await priced(onlyOld, 'aside', 60, 'rejected');
  });

  after(async () => {
    await cleanup();
    await closePool();
  });

  it('All products: the cheapest is the one that counts', async () => {
    const { getComparison } = await import('../src/services/comparison.ts');
    const page = await getComparison({ fasciaCode, brand, limit: 50 });
    const row = page.rows.find((entry) => entry.product.id === real)!;
    assert.equal(row.bestCompetitorPrice, 90);
    assert.deepEqual(row.competitors.map((entry) => entry.price), [90]);
    assert.equal(page.counts.higher, 1);
    assert.equal(page.rows.find((entry) => entry.product.id === onlyOld)!.standing, 'not_checked');
    assert.ok(page.competitors.every((entry) => entry.name !== 'Count off'), 'a switched-off competitor has a column');
  });

  it('Check prices: the same', async () => {
    const { getLookups } = await import('../src/services/lookup.ts');
    const [result] = await getLookups([real], null);
    const found = result!.competitors.filter((entry) => entry.status === 'found');
    assert.deepEqual(found.map((entry) => entry.price), [90]);
  });

  it('Market position: the same', async () => {
    const { getPositionAnalysis } = await import('../src/services/positionAnalysis.ts');
    const analysis = await getPositionAnalysis(fasciaId);
    const ours = analysis.byBrand.find((row) => row.key === brand)!;
    assert.equal(ours.compared, 1);
    assert.equal(ours.worstGapAbs, 10);
    assert.deepEqual(analysis.byCompetitor.filter((row) => row.key.startsWith('Count ')).map((row) => row.key), ['Count on']);
  });

  it('What moved: only changes at competitors that count', async () => {
    const { getPriceMovements } = await import('../src/services/priceMovements.ts');
    const report = await getPriceMovements({ fasciaId, days: 1, side: 'competitor' });
    const ours = report.movements.filter((movement) => movement.internalSku.startsWith(PREFIX));
    assert.deepEqual(ours.map((movement) => [movement.competitorName, movement.price]), [['Count on', 90]]);
  });

  it('coverage: a product priced only by prices that do not count is not covered', async () => {
    const { getCoverageGaps } = await import('../src/services/coverageGaps.ts');
    const gaps = await getCoverageGaps({ fasciaId });
    const skus = gaps.gaps.map((gap) => gap.internalSku).filter((sku) => sku.startsWith(PREFIX));
    assert.deepEqual(skus, [`${PREFIX}only-old`]);
  });

  it('the history of a product shows only prices that count', async () => {
    const { getProductHistory, getProductCoverage } = await import('../src/services/comparison.ts');
    const history = (await getProductHistory(real)) as { competitor_name: string }[];
    assert.deepEqual([...new Set(history.map((row) => row.competitor_name))], ['Count on']);
    const coverage = await getProductCoverage(real);
    const status = new Map(coverage.competitors.map((entry) => [entry.competitorName, entry.status]));
    assert.equal(status.get('Count on'), 'priced');
    assert.equal(status.get('Count aside'), 'not_checked');
    assert.equal(status.has('Count off'), false);
  });

  it('the current price is the newest read, in whatever order the readings arrive', async () => {
    const id = await product('late');
    const { rows: match } = await query<{ id: number }>(
      `INSERT INTO product_matches (product_id, competitor_id, competitor_url, confidence, status)
       VALUES ($1, $2, 'https://x.test/late', 100, 'confirmed') RETURNING id`,
      [id, ids.get('on')],
    );
    const read = (price: number, hoursAgo: number) =>
      query(
        `INSERT INTO price_observations (product_id, competitor_id, match_id, price, source_url, observed_at)
         VALUES ($1, $2, $3, $4, 'https://x.test/late', now() - make_interval(hours => $5))`,
        [id, ids.get('on'), match[0]!.id, price, hoursAgo],
      );
    const current = async () =>
      (await query<{ price: number }>('SELECT price FROM current_competitor_prices WHERE product_id = $1', [id])).rows.map((row) => row.price);

    await read(100, 10);
    assert.deepEqual(await current(), [100]);
    await read(90, 2);
    assert.deepEqual(await current(), [90]);
    // A page read earlier but only now recorded is history, not news.
    await read(80, 6);
    assert.deepEqual(await current(), [90]);
    await read(70, 1);
    assert.deepEqual(await current(), [70]);

    // Two checks recording the same pair at the same moment: still one price.
    await Promise.all([read(60, 0), read(61, 0), read(62, 0), read(63, 0)]);
    assert.equal((await current()).length, 1);
    await read(50, 0);
    assert.deepEqual(await current(), [50]);

    const { rows: kept } = await query<{ all: number; current: number }>(
      `SELECT count(*)::int AS all, count(*) FILTER (WHERE NOT superseded)::int AS current
         FROM price_observations WHERE product_id = $1`,
      [id],
    );
    assert.deepEqual(kept[0], { all: 9, current: 1 });
  });

  it('nothing is lost: switched back on, a competitor counts again', async () => {
    const { getComparison } = await import('../src/services/comparison.ts');
    await query('UPDATE competitors SET enabled = TRUE WHERE id = $1', [ids.get('off')]);
    try {
      const page = await getComparison({ fasciaCode, brand, limit: 50 });
      assert.equal(page.rows.find((entry) => entry.product.id === real)!.bestCompetitorPrice, 50);
    } finally {
      await query('UPDATE competitors SET enabled = FALSE WHERE id = $1', [ids.get('off')]);
    }
  });
});
