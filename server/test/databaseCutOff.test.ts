import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import { DatabaseUnreachableError } from '../src/db/unreachable.ts';
import { DatabaseDoor, quietly } from './helpers/databaseDoor.ts';
import { startStandIn, standInConfig, type StandIn } from './helpers/standInCompetitor.ts';

/**
 * A check takes hours and a hosted database is restarted now and then. A check,
 * or a list, that loses its database part-way has to wait for it and carry on,
 * without asking the competitor for anything twice. One that failed because of
 * it could not even be recorded as having failed, and said "running" for ever.
 *
 * A check of every product covers every enabled competitor, so the real ones
 * are switched off for the length of this file.
 *
 * Needs a database. Skipped when DATABASE_URL is unset.
 */
const DATABASE_URL = process.env.DATABASE_URL;
process.env.SCRAPER_MIN_DELAY_MS = '0';

const soon = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('work in the background when the database goes away', { skip: !DATABASE_URL && 'DATABASE_URL not set' }, () => {
  let door: DatabaseDoor;
  let pool: typeof import('../src/db/pool.ts');
  let runner: typeof import('../src/scraping/runner.ts');
  let lists: typeof import('../src/services/lookupBatch.ts');

  let standIn: StandIn;
  let competitorId = 0;
  let switchedOff: number[] = [];
  const SLUG = 'tst-cutoff-co';
  const SKU = 'tst-cutoff-';

  const PAGES = 30;
  /** Every fifth page of theirs is one of ours. */
  const OURS = Array.from({ length: PAGES / 5 }, (_, index) => index * 5);
  const gtin = (index: number) => {
    const digits = `70310000${String(index).padStart(4, '0')}`;
    const sum = [...digits].reduce((total, digit, at) => total + Number(digit) * (at % 2 === 0 ? 1 : 3), 0);
    return digits + ((10 - (sum % 10)) % 10);
  };
  const THEIRS = Array.from({ length: PAGES }, (_, index) => ({
    slug: `page${index}`,
    name: `CutoffBrand Model${index} 40mm`,
    brand: 'CutoffBrand',
    price: `${100 + index}.00`,
    gtin: gtin(index),
  }));

  before(async () => {
    door = await DatabaseDoor.standBefore({ open: true });
    pool = await import('../src/db/pool.ts');
    runner = await import('../src/scraping/runner.ts');
    lists = await import('../src/services/lookupBatch.ts');
    await cleanup();
    const { rows } = await pool.query<{ id: number }>('UPDATE competitors SET enabled = FALSE WHERE enabled RETURNING id');
    switchedOff = rows.map((row) => row.id);

    standIn = await startStandIn(THEIRS);
    const { rows: added } = await pool.query<{ id: number }>(
      `INSERT INTO competitors (slug, display_name, base_url, search_url_pattern, brands, enabled, config)
       VALUES ($1, 'Cut Off Test Co', $2, $3, '{}', TRUE, $4::jsonb) RETURNING id`,
      [
        SLUG,
        standIn.origin,
        `${standIn.origin}/search?q={query}`,
        JSON.stringify({ ...standInConfig().config, productUrlPattern: '^/p/' }),
      ],
    );
    competitorId = added[0]!.id;
  });

  after(async () => {
    try {
      await door.open();
      await pool.query('UPDATE competitors SET enabled = TRUE WHERE id = ANY($1::bigint[])', [switchedOff]);
      await cleanup();
    } finally {
      // Whatever went wrong, or the test would never end.
      await standIn?.close();
      await pool.closePool();
      await door.close();
    }
  });

  afterEach(async () => {
    await door.open();
    await pool.query('DELETE FROM competitor_products WHERE competitor_id = $1', [competitorId]);
    await pool.query('DELETE FROM competitor_urls WHERE competitor_id = $1', [competitorId]);
    await pool.query('DELETE FROM products WHERE internal_sku LIKE $1', [`${SKU}%`]);
    standIn.requests.length = 0;
  });

  async function cleanup(): Promise<void> {
    await pool.query('DELETE FROM products WHERE internal_sku LIKE $1', [`${SKU}%`]);
    await pool.query('DELETE FROM lookup_batches WHERE file_name LIKE $1', [`${SKU}%`]);
    await pool.query('DELETE FROM competitors WHERE slug = $1', [SLUG]);
    await pool.query(`DELETE FROM scrape_runs WHERE trigger = ANY($1)`, [['full', 'scheduled', 'resumed', 'list']]);
  }

  async function addOurs(): Promise<number[]> {
    const ids: number[] = [];
    for (const index of OURS) {
      const { rows } = await pool.query<{ id: number }>(
        `INSERT INTO products (internal_sku, brand, product_name, ean_mpn, gtin, category, source)
         VALUES ($1, 'CutoffBrand', $2, $3, $3, 'Watches', 'manual') RETURNING id`,
        [`${SKU}${index}`, `Model${index}`, gtin(index)],
      );
      ids.push(Number(rows[0]!.id));
    }
    return ids;
  }

  /** Take the database away once a few of their pages have been read, for a second, then bring it back. */
  async function cutPartWay(): Promise<void> {
    const deadline = Date.now() + 20_000;
    while (standIn.requests.length < 8) {
      if (Date.now() > deadline) throw new Error(`only ${standIn.requests.length} pages were asked for`);
      await soon(1);
    }
    const said = await quietly(async () => {
      await door.close();
      await soon(200);
      const asked = standIn.requests.length;
      assert.ok(asked < PAGES, 'it was cut off part-way');
      await soon(1_000);
      assert.equal(standIn.requests.length, asked, 'nothing more is asked of them while it cannot be kept');
    });
    assert.equal(said.filter((line) => line.includes('in the background waits')).length, 1, said.join('\n'));
    await door.open();
  }

  async function finished(runId: number) {
    const deadline = Date.now() + 40_000;
    for (;;) {
      const { rows } = await pool.query<{ status: string; error: string | null; ok_count: number; error_count: number }>(
        'SELECT status, error, ok_count, error_count FROM scrape_runs WHERE id = $1',
        [runId],
      );
      if (rows[0]!.status !== 'running') return rows[0]!;
      if (Date.now() > deadline) throw new Error(`run ${runId} never finished`);
      await soon(50);
    }
  }

  async function pricesOf(ids: number[]): Promise<number[]> {
    const { rows } = await pool.query<{ price: number }>(
      'SELECT price FROM current_competitor_prices WHERE product_id = ANY($1::bigint[]) ORDER BY price',
      [ids],
    );
    return rows.map((row) => row.price);
  }

  it('carries on with a check of every product from where it was', async () => {
    const ids = await addOurs();
    const run = await runner.startRun({ mode: 'both', trigger: 'full', startedBy: 'Sam' });
    await cutPartWay();

    assert.deepEqual(await finished(run.id), { status: 'completed', error: null, ok_count: PAGES + 2, error_count: 0 });
    assert.equal(standIn.requests.length, PAGES);
    assert.equal(new Set(standIn.requests).size, PAGES, 'no page of theirs was asked for twice');
    assert.deepEqual(await pricesOf(ids), OURS.map((index) => 100 + index));
  });

  it('carries on with a list, which is answered in full', async () => {
    await addOurs();
    const { batchId } = await lists.startBatch(OURS.map((index) => `${SKU}${index}`), `${SKU}list.xlsx`, 'Sam');
    await cutPartWay();

    const deadline = Date.now() + 40_000;
    let list = await lists.getBatch(batchId);
    while (list!.status !== 'done' && list!.status !== 'failed') {
      if (Date.now() > deadline) throw new Error(`the list is still ${list!.status}`);
      await soon(50);
      list = await lists.getBatch(batchId);
    }
    assert.equal(list!.status, 'done');
    assert.deepEqual(
      list!.products.map((entry) => entry.competitors.find((offer) => offer.slug === SLUG)?.price),
      OURS.map((index) => 100 + index),
    );
    assert.equal(new Set(standIn.requests).size, standIn.requests.length, 'no page of theirs was asked for twice');
  });

  it('waits only where nobody is: a page is told at once', async () => {
    await quietly(async () => {
      await door.close();
      const asked = Date.now();
      await assert.rejects(pool.query('SELECT 1'), DatabaseUnreachableError);
      assert.ok(Date.now() - asked < 1_000);

      const waited = pool.waitingForDatabase(() => pool.query<{ one: number }>('SELECT 1 AS one'), 50);
      await soon(300);
      await door.open();
      assert.equal((await waited).rows[0]!.one, 1);
    });
  });

  it('gives up on something the database goes away over every time', async () => {
    let asked = 0;
    const never = pool.waitingForDatabase(
      () =>
        pool.askingAgain(async () => {
          asked += 1;
          throw new DatabaseUnreachableError('It closed the connection.', new Error('too much for it'));
        }),
      10,
    );
    await quietly(() => assert.rejects(never, DatabaseUnreachableError));
    assert.equal(asked, 5);
  });

  it('does not ask again about a mistake of our own', async () => {
    const asked = Date.now();
    await assert.rejects(
      pool.waitingForDatabase(() => pool.query('SELECT no_such_column')),
      (err: Error) => !(err instanceof DatabaseUnreachableError),
    );
    assert.ok(Date.now() - asked < 1_000);
  });
});
