import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { startStandIn, standInConfig, type StandIn } from './helpers/standInCompetitor.ts';

/**
 * A check of every product takes hours, and a restart — an update, or the
 * free hosting plan putting the app to sleep — cuts it off. The app must carry
 * on with it by itself, and must not ask the competitor again for what it had
 * already read.
 *
 * A check of every product covers every enabled competitor, so the real ones
 * are switched off for the length of this file: otherwise it would go out to
 * their live sites.
 */
const DATABASE_URL = process.env.DATABASE_URL;
process.env.SCRAPER_MIN_DELAY_MS = '0';

describe('carrying on with a check a restart cut off', { skip: !DATABASE_URL && 'DATABASE_URL not set' }, () => {
  let runner: typeof import('../src/scraping/runner.ts');
  let query: typeof import('../src/db/pool.ts').query;
  let closePool: typeof import('../src/db/pool.ts').closePool;

  let standIn: StandIn;
  let competitorId = 0;
  let switchedOff: number[] = [];
  const SLUG = 'tst-resume-co';
  const SKU = 'tst-resume-';

  /** Two pages read before the restart, two not yet reached. */
  const THEIRS = [
    { slug: 'priced', name: 'ResumeBrand Priced 40mm', brand: 'ResumeBrand', price: '100.00', gtin: '7030000000011' },
    { slug: 'read', name: 'ResumeBrand Read 41mm', brand: 'ResumeBrand', price: '200.00', gtin: '7030000000028' },
    { slug: 'unread', name: 'ResumeBrand Unread 42mm', brand: 'ResumeBrand', price: '300.00', gtin: '7030000000035' },
    { slug: 'other', name: 'OtherBrand Unread 43mm', brand: 'OtherBrand', price: '400.00', gtin: '7030000000097' },
  ];

  before(async () => {
    runner = await import('../src/scraping/runner.ts');
    ({ query, closePool } = await import('../src/db/pool.ts'));
    await cleanup();
    const { rows } = await query<{ id: number }>('UPDATE competitors SET enabled = FALSE WHERE enabled RETURNING id');
    switchedOff = rows.map((row) => row.id);

    standIn = await startStandIn(THEIRS);
    const base = standInConfig();
    const { rows: added } = await query<{ id: number }>(
      `INSERT INTO competitors (slug, display_name, base_url, search_url_pattern, brands, enabled, config)
       VALUES ($1, 'Resume Test Co', $2, $3, '{}', TRUE, $4::jsonb) RETURNING id`,
      [SLUG, standIn.origin, `${standIn.origin}/search?q={query}`, JSON.stringify({ ...base.config, productUrlPattern: '^/p/' })],
    );
    competitorId = added[0]!.id;
  });

  after(async () => {
    try {
      await cleanup();
    } finally {
      await query('UPDATE competitors SET enabled = TRUE WHERE id = ANY($1::bigint[])', [switchedOff]);
      await standIn.close();
      await closePool();
    }
  });

  beforeEach(async () => {
    await query(`DELETE FROM scrape_runs WHERE trigger = ANY($1)`, [['full', 'scheduled', 'resumed']]);
    standIn.requests.length = 0;
  });

  afterEach(async () => {
    await query('DELETE FROM competitor_products WHERE competitor_id = $1', [competitorId]);
    await query('DELETE FROM competitor_urls WHERE competitor_id = $1', [competitorId]);
    await query(`DELETE FROM products WHERE internal_sku LIKE $1`, [`${SKU}%`]);
  });

  async function cleanup(): Promise<void> {
    await query(`DELETE FROM products WHERE internal_sku LIKE $1`, [`${SKU}%`]);
    await query('DELETE FROM competitors WHERE slug = $1', [SLUG]);
    await query(`DELETE FROM scrape_runs WHERE trigger = ANY($1)`, [['full', 'scheduled', 'resumed']]);
  }

  /** Record a check as having begun this long ago; `running` is how a restart finds it. */
  async function check(trigger: string, status: 'running' | 'completed' | 'failed', hoursAgo = 1, error: string | null = null): Promise<number> {
    const { rows } = await query<{ id: number }>(
      `INSERT INTO scrape_runs (trigger, status, started_at, error)
       VALUES ($1, $2, now() - make_interval(mins => $3), $4) RETURNING id`,
      [trigger, status, Math.round(hoursAgo * 60), error],
    );
    return rows[0]!.id;
  }

  async function untilFinished(runId: number): Promise<{ status: string; trigger: string; error: string | null }> {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const { rows } = await query<{ status: string; trigger: string; error: string | null }>(
        'SELECT status, trigger, error FROM scrape_runs WHERE id = $1',
        [runId],
      );
      if (rows[0]!.status !== 'running' && runner.getActiveRunId() === null) return rows[0]!;
      if (Date.now() > deadline) throw new Error(`run ${runId} did not finish`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  async function addProduct(key: string, gtin: string): Promise<number> {
    const { rows } = await query<{ id: number }>(
      `INSERT INTO products (internal_sku, brand, product_name, ean_mpn, gtin, category, source)
       VALUES ($1, 'ResumeBrand', $2, $3, $3, 'Watches', 'manual') RETURNING id`,
      [`${SKU}${key}`, `Resume ${key}`, gtin],
    );
    return rows[0]!.id;
  }

  /** A page of theirs that was read this many hours ago and is held. */
  async function heldPage(handle: string, hoursAgo: number): Promise<void> {
    const page = THEIRS.find((entry) => entry.slug === handle)!;
    await query(
      `INSERT INTO competitor_products (competitor_id, url, status, title, brand, gtin, price, currency, promo, in_stock, fetched_at)
       VALUES ($1, $2, 'ok', $3, $4, $5, $6, 'GBP', FALSE, TRUE, now() - make_interval(hours => $7))`,
      [competitorId, standIn.urlFor(handle), page.name, page.brand, page.gtin, page.price, hoursAgo],
    );
  }

  it('reads only what had not been read, and prices what had from the page it holds', async () => {
    // Before the restart: one product matched and priced, another's page read
    // but not yet matched (matching comes after the reading), two pages to go.
    const priced = await addProduct('priced', '7030000000011');
    const read = await addProduct('read', '7030000000028');
    const unread = await addProduct('unread', '7030000000035');
    await heldPage('priced', 2);
    await heldPage('read', 2);
    const { rows: match } = await query<{ id: number }>(
      `INSERT INTO product_matches (product_id, competitor_id, competitor_url, confidence, status)
       VALUES ($1, $2, $3, 100, 'confirmed') RETURNING id`,
      [priced, competitorId, standIn.urlFor('priced')],
    );
    await query(
      `INSERT INTO price_observations (product_id, competitor_id, match_id, price, currency, promo, in_stock, source_url, observed_at)
       VALUES ($1, $2, $3, 100, 'GBP', FALSE, TRUE, $4, now() - interval '2 hours')`,
      [priced, competitorId, match[0]!.id, standIn.urlFor('priced')],
    );

    const cutOff = await check('full', 'running', 3);
    assert.equal(await runner.markInterruptedRuns(), 1);
    const run = await runner.resumeInterruptedCheck();
    assert.ok(run, 'the check was not picked up');
    assert.notEqual(run.id, cutOff);
    const finished = await untilFinished(run.id);
    assert.equal(finished.trigger, 'resumed');
    assert.equal(finished.status, 'completed', finished.error ?? '');

    assert.equal(standIn.hits('priced'), 0, 'a price read two hours ago was asked for again');
    assert.equal(standIn.hits('read'), 0, 'a page read two hours ago was asked for again');
    assert.equal(standIn.hits('unread'), 1);
    assert.equal(standIn.hits('other'), 1);

    const { rows: prices } = await query<{ product_id: number; price: number; hours: number }>(
      `SELECT DISTINCT ON (product_id) product_id, price, round(extract(epoch FROM now() - observed_at) / 3600)::int AS hours
       FROM price_observations WHERE competitor_id = $1 ORDER BY product_id, observed_at DESC`,
      [competitorId],
    );
    const seen = new Map(prices.map((row) => [Number(row.product_id), row]));
    assert.equal(seen.get(Number(read))?.price, 200);
    assert.equal(seen.get(Number(read))?.hours, 2, 'a price is as old as the page it was read from');
    assert.equal(seen.get(Number(unread))?.price, 300);
    assert.equal(seen.get(Number(unread))?.hours, 0);

    // Finished, so there is nothing left to carry on with.
    assert.equal(await runner.resumeInterruptedCheck(), null);
  });

  it('carries on with a nightly check, and with one that had already been carried on', async () => {
    for (const trigger of ['scheduled', 'resumed']) {
      await check(trigger, 'running');
      await runner.markInterruptedRuns();
      const run = await runner.resumeInterruptedCheck();
      assert.ok(run, `a ${trigger} check was not picked up`);
      await untilFinished(run.id);
      await query(`DELETE FROM scrape_runs WHERE trigger = ANY($1)`, [['full', 'scheduled', 'resumed']]);
    }
  });

  it('leaves alone anything that is not a check of every product cut off by a restart', async () => {
    const nothing = async (why: string) => assert.equal(await runner.resumeInterruptedCheck(), null, why);
    await nothing('there has never been a check');

    // A run somebody limited on Scrape runs, or a list.
    const manual = await check('manual', 'running');
    const list = await check('list', 'running');
    await runner.markInterruptedRuns();
    await nothing('only a limited run and a list were cut off');
    await query('DELETE FROM scrape_runs WHERE id = ANY($1::bigint[])', [[manual, list]]);

    await check('full', 'failed', 1, 'The database went away.');
    await nothing('the last check failed for its own reasons');

    await check('full', 'running', 30);
    await runner.markInterruptedRuns();
    await nothing('it was cut off more than a day ago');

    await check('full', 'running', 3);
    await runner.markInterruptedRuns();
    await check('scheduled', 'completed', 1);
    await nothing('another check has finished since');
  });

  it('stops carrying on when it keeps being cut off', async () => {
    for (let count = 0; count < 12; count += 1) await check('resumed', 'running', 0.5);
    await runner.markInterruptedRuns();
    assert.equal(await runner.resumeInterruptedCheck(), null);
    assert.equal(standIn.requests.length, 0);
  });
});
