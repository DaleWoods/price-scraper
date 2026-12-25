import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

/**
 * Products we price that no competitor does, and why there is no price: in the
 * same words, and by the same rule, as All products.
 */
const DATABASE_URL = process.env.DATABASE_URL;

describe('coverage gaps', { skip: !DATABASE_URL && 'DATABASE_URL not set' }, () => {
  let getCoverageGaps: typeof import('../src/services/coverageGaps.ts').getCoverageGaps;
  let getComparison: typeof import('../src/services/comparison.ts').getComparison;
  let watched: number[] = [];
  let query: typeof import('../src/db/pool.ts').query;
  let closePool: typeof import('../src/db/pool.ts').closePool;

  let fasciaId = 0;
  let competitorId = 0;
  const PREFIX = 'tst-gap-';

  before(async () => {
    ({ getCoverageGaps } = await import('../src/services/coverageGaps.ts'));
    ({ query, closePool } = await import('../src/db/pool.ts'));
    await cleanup();

    const { rows: fascia } = await query<{ id: number }>(
      'SELECT id FROM fascias WHERE enabled ORDER BY code LIMIT 1',
    );
    fasciaId = fascia[0]!.id;

    const { rows: competitor } = await query<{ id: number }>(
      `INSERT INTO competitors (slug, display_name, base_url, search_url_pattern, brands, enabled, config)
       VALUES ('tst-gap-co', 'Gap Co', 'https://x.test', 'https://x.test/s?q={query}', '{}', TRUE, '{}'::jsonb)
       RETURNING id`,
    );
    competitorId = competitor[0]!.id;
    const comparison = await import('../src/services/comparison.ts');
    getComparison = comparison.getComparison;
    watched = (await comparison.watchedCompetitors()).map((entry) => entry.id);
  });

  async function cleanup(): Promise<void> {
    for (const table of ['price_observations', 'product_matches', 'fascia_price_history', 'fascia_prices']) {
      await query(
        `DELETE FROM ${table} WHERE product_id IN (SELECT id FROM products WHERE internal_sku LIKE $1)`,
        [`${PREFIX}%`],
      );
    }
    await query('DELETE FROM products WHERE internal_sku LIKE $1', [`${PREFIX}%`]);
    await query('DELETE FROM competitors WHERE slug LIKE $1', ['tst-gap-%']);
  }

  beforeEach(async () => {
    for (const table of ['price_observations', 'product_matches', 'fascia_price_history', 'fascia_prices']) {
      await query(
        `DELETE FROM ${table} WHERE product_id IN (SELECT id FROM products WHERE internal_sku LIKE $1)`,
        [`${PREFIX}%`],
      );
    }
    await query('DELETE FROM products WHERE internal_sku LIKE $1', [`${PREFIX}%`]);
  });

  after(async () => {
    await cleanup();
    await closePool();
  });

  async function product(
    sku: string,
    options: {
      ageDays?: number;
      priced?: boolean;
      observed?: boolean;
      match?: 'confirmed';
      lookedFor?: number[];
    } = {},
  ): Promise<number> {
    const { rows } = await query<{ id: number }>(
      `INSERT INTO products (internal_sku, brand, product_name, category, source, created_at, looked_for)
       VALUES ($1, 'Alpha', $1, 'Watches', 'manual', now() - ($2 * interval '1 day'), $3)
       RETURNING id`,
      [`${PREFIX}${sku}`, options.ageDays ?? 0, options.lookedFor ?? []],
    );
    const productId = rows[0]!.id;

    if (options.priced !== false) {
      await query(
        `INSERT INTO fascia_prices (product_id, fascia_id, price, currency, imported_at)
         VALUES ($1, $2, 100, 'GBP', now())`,
        [productId, fasciaId],
      );
    }
    if (options.match) {
      await query(
        `INSERT INTO product_matches
           (product_id, competitor_id, competitor_url, confidence, match_tier, status)
         VALUES ($1, $2, 'https://x.test/p', 90, 'ean_mpn_exact', $3)`,
        [productId, competitorId, options.match],
      );
    }
    if (options.observed) {
      await query(
        `INSERT INTO price_observations
           (product_id, competitor_id, price, currency, in_stock, source_url, observed_at)
         VALUES ($1, $2, 95, 'GBP', TRUE, 'https://x.test/p', now())`,
        [productId, competitorId],
      );
    }
    return productId;
  }

  it('lists a live priced product nothing has compared', async () => {
    await product('new');

    const report = await getCoverageGaps({ fasciaId });
    const gap = report.gaps.find((entry) => entry.internalSku === `${PREFIX}new`);
    assert.ok(gap);
    assert.equal(gap.standing, 'not_checked');
    assert.equal(report.total, 1);
  });

  it('leaves out a product that already has a competitor price', async () => {
    await product('covered', { match: 'confirmed', observed: true });

    const report = await getCoverageGaps({ fasciaId });
    assert.equal(report.total, 0);
  });

  it('says why there is no price, and All products says the same', async () => {
    await product('nothing');
    await product('looked-in-one-place', { lookedFor: [competitorId] });
    await product('looked-everywhere', { lookedFor: watched });
    await product('page-without-a-price', { match: 'confirmed', lookedFor: watched });

    const { gaps } = await getCoverageGaps({ fasciaId });
    assert.deepEqual(Object.fromEntries(gaps.map((gap) => [gap.internalSku.slice(PREFIX.length), gap.standing])), {
      nothing: 'not_checked',
      'looked-in-one-place': watched.length === 1 ? 'not_sold' : 'not_checked',
      'looked-everywhere': 'not_sold',
      'page-without-a-price': 'listed',
    });
    const { rows } = await getComparison({ search: PREFIX });
    for (const row of rows) {
      assert.equal(gaps.find((gap) => gap.productId === row.product.id)?.standing, row.standing, row.product.internal_sku);
    }
  });

  it('counts all of them, though it lists only the newest', async () => {
    // It used to count what it had fetched, so a whole range read as 501.
    await query(
      `WITH made AS (
         INSERT INTO products (internal_sku, brand, product_name, source, created_at)
         SELECT $1 || 'many-' || n, 'Alpha', 'Many ' || n, 'manual', now() - interval '3 days' FROM generate_series(1, 600) AS n
         RETURNING id
       )
       INSERT INTO fascia_prices (product_id, fascia_id, price) SELECT id, $2, 100 FROM made`,
      [PREFIX, fasciaId],
    );
    await product('newest');
    const report = await getCoverageGaps({ fasciaId });
    assert.equal(report.total, 601);
    assert.equal(report.newlyAdded, 601);
    assert.equal(report.gaps.length, 25);
    assert.equal(report.gaps[0]!.internalSku, `${PREFIX}newest`);
  });

  it('counts how many of the gaps are new lines', async () => {
    await product('fresh', { ageDays: 2 });
    await product('stale', { ageDays: 200 });

    const report = await getCoverageGaps({ fasciaId, windowDays: 14 });
    assert.equal(report.total, 2);
    assert.equal(report.newlyAdded, 1, 'a line live for 200 days is not a new line');
  });

  it('puts the newest first', async () => {
    await product('old', { ageDays: 90 });
    await product('recent', { ageDays: 1 });

    const report = await getCoverageGaps({ fasciaId });
    assert.equal(report.gaps[0]!.internalSku, `${PREFIX}recent`);
  });

  it('leaves out a product we hold no price for', async () => {
    // There is nothing of ours to compare, whatever a competitor charges.
    await product('unpriced', { priced: false });

    const report = await getCoverageGaps({ fasciaId });
    assert.equal(report.total, 0);
  });

  it('leaves out a delisted product', async () => {
    await product('gone');
    await query('UPDATE products SET delisted_at = now() WHERE internal_sku = $1', [`${PREFIX}gone`]);

    const report = await getCoverageGaps({ fasciaId });
    assert.equal(report.total, 0);
  });
});
