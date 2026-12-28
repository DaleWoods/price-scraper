import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { quietly } from './helpers/databaseDoor.ts';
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

/** The nightly job was due half an hour ago, whatever the time is now. */
const DUE = new Date(Date.now() - 30 * 60_000);
const NIGHT = `${DUE.toISOString().slice(0, 10)} ${DUE.toISOString().slice(11, 16)}`;
Object.assign(process.env, {
  SCHEDULE_AT: NIGHT.slice(11),
  SCHEDULE_TIMEZONE: 'UTC',
  // A feed server that is not there: the check has to go ahead without it.
  FEED_FTP_PROTOCOL: 'ftp',
  FEED_FTP_HOST: '127.0.0.1',
  FEED_FTP_PORT: '1',
  FEED_FTP_USER: 'tester',
  FEED_FTP_PASSWORD: 'tester',
  FEED_FTP_PATTERN_197: 'goldsmiths_*.csv',
});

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

  it('closes a check that says it is running and that nothing is working on', async () => {
    const id = await addProduct('priced', '7030000000011');
    const leftOver = await check('lookup', 'running', 1);
    const justBegun = await check('lookup', 'running', 0);
    try {
      const run = await runner.startRun({ mode: 'both', trigger: 'full' });
      // It has been going for an hour, for all anybody can tell from the database.
      await query(`UPDATE scrape_runs SET started_at = now() - interval '1 hour' WHERE id = $1`, [run.id]);
      await runner.closeLeftOverRuns();
      assert.equal((await untilFinished(run.id)).status, 'completed', 'one that is being worked on is left alone');

      const { rows } = await query<{ status: string; error: string | null }>(
        'SELECT status, error FROM scrape_runs WHERE id = ANY($1::bigint[]) ORDER BY id',
        [[leftOver, justBegun]],
      );
      assert.deepEqual(rows, [
        { status: 'failed', error: 'Stopped when the app lost touch with its database.' },
        { status: 'running', error: null },
      ]);
    } finally {
      await query('DELETE FROM scrape_runs WHERE id = ANY($1::bigint[])', [[leftOver, justBegun]]);
      await query('DELETE FROM products WHERE id = $1', [id]);
    }
  });

  it('closes a list the same way, and does not check a finished one again after a restart', async () => {
    const lists = await import('../src/services/lookupBatch.ts');
    const [over, going] = [await check('list', 'completed', 1), await check('list', 'running', 0)];
    const list = async (status: string, runId: number | null, minutesAgo = 30) => {
      const { rows } = await query<{ id: number }>(
        `INSERT INTO lookup_batches (file_name, input_values, product_ids, status, run_id, created_at)
         VALUES ('tst-resume.csv', '{x}', '{1}', $1, $2, now() - make_interval(mins => $3)) RETURNING id`,
        [status, runId, minutesAgo],
      );
      return rows[0]!.id;
    };
    const statusOf = async (id: number) =>
      (await query<{ status: string }>('SELECT status FROM lookup_batches WHERE id = $1', [id])).rows[0]!.status;
    try {
      const finished = await list('checking', over);
      // Nobody had the page open when it finished, so it still said "checking".
      await lists.resumeBatches();
      assert.equal(await statusOf(finished), 'checking');
      assert.equal(standIn.requests.length, 0);

      const nobodys = await list('finding', null);
      const deleted = await list('checking', null);
      const checking = await list('checking', going);
      const new_ = await list('finding', null, 1);
      await lists.closeLeftOverLists();
      assert.deepEqual(
        [await statusOf(finished), await statusOf(nobodys), await statusOf(deleted), await statusOf(checking), await statusOf(new_)],
        ['done', 'failed', 'done', 'checking', 'finding'],
      );
    } finally {
      await query(`DELETE FROM lookup_batches WHERE file_name = 'tst-resume.csv'`);
      await query('DELETE FROM scrape_runs WHERE id = ANY($1::bigint[])', [[over, going]]);
    }
  });

  describe('a night that was cut off', () => {
    let scheduler: typeof import('../src/scheduler.ts');
    const ADDRESS = 'https://example.test/tst-resume-address';

    before(async () => {
      scheduler = await import('../src/scheduler.ts');
      // An address of ours seen today, or the index of them would be read from our own sites.
      await query(`INSERT INTO own_site_urls (url, fascia_code, sku, path_key, seen_at) VALUES ($1, '197', '1', 'x', now())`, [ADDRESS]);
    });
    after(async () => {
      await query('DELETE FROM own_site_urls WHERE url = $1', [ADDRESS]);
      await query('DELETE FROM scheduled_jobs WHERE name = $1', [scheduler.NIGHTLY_JOB]);
    });

    /** Tonight's job was begun, and nobody has said they are working on it for this many minutes. */
    async function begun(minutesSilent: number, goes: number): Promise<void> {
      await query('DELETE FROM scheduled_jobs WHERE name = $1', [scheduler.NIGHTLY_JOB]);
      await query(
        `INSERT INTO scheduled_jobs (name, last_run_at, last_status, last_detail, goes, updated_at)
         VALUES ($1, now() - make_interval(mins => $2), 'running', $3, $4, now() - make_interval(mins => $2))`,
        [scheduler.NIGHTLY_JOB, minutesSilent, `claimed ${NIGHT}`, goes],
      );
    }
    const job = async () =>
      (
        await query<{ last_status: string; last_detail: string; goes: number }>(
          'SELECT last_status, last_detail, goes FROM scheduled_jobs WHERE name = $1',
          [scheduler.NIGHTLY_JOB],
        )
      ).rows[0]!;
    const checks = async () =>
      (await query<{ id: number }>(`SELECT id FROM scrape_runs WHERE trigger = 'scheduled'`)).rows.map((row) => row.id);

    it('is begun again, and checks prices although the feeds cannot be reached', async () => {
      await begun(6, 1);
      await quietly(scheduler.tick);
      const [id] = await checks();
      assert.ok(id, 'the night was lost');
      const { last_status: status, last_detail: detail, goes } = await job();
      assert.deepEqual([status, goes], ['ok', 2]);
      assert.match(detail, new RegExp(`^Feeds not collected: .*\\. Check #${id} started\\.$`));
      await untilFinished(id);

      await scheduler.tick();
      assert.equal((await checks()).length, 1, 'once it is done, it is done for tonight');
    });

    it('is left alone while somebody is working on it', async () => {
      await begun(2, 1);
      await scheduler.tick();
      assert.deepEqual(await checks(), []);
      assert.equal((await job()).last_status, 'running');
    });

    it('is given up after three goes, and says so', async () => {
      await begun(6, 3);
      await scheduler.tick();
      assert.deepEqual(await checks(), []);
      assert.deepEqual([(await job()).last_status, (await job()).last_detail], [
        'failed',
        'The app restarted before this was finished. It runs again the next night.',
      ]);
    });
  });
});
