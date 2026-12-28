import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { startStandIn, standInConfig, type StandIn, type StandInProduct } from './helpers/standInCompetitor.ts';

/**
 * "Not sold here" is a statement about somebody else's shop. It may only be
 * made once they have been looked through, and there are a good many ways for a
 * check to end without having done so: pages that would not open, a site that
 * began refusing, a list of their pages that could not be read or had grown
 * old, a restart halfway. Every one of them used to be reported as "Not sold
 * here"; each has to say that it is not known instead.
 *
 * Needs a database. Skipped when DATABASE_URL is unset.
 */
const DATABASE_URL = process.env.DATABASE_URL;
process.env.SCRAPER_MIN_DELAY_MS = '0';

describe('knowing whether a competitor sells something', { skip: !DATABASE_URL && 'DATABASE_URL not set' }, () => {
  let runner: typeof import('../src/scraping/runner.ts');
  let getLookups: typeof import('../src/services/lookup.ts').getLookups;
  let query: typeof import('../src/db/pool.ts').query;
  let closePool: typeof import('../src/db/pool.ts').closePool;

  const SKU = 'tst-looked-';
  const SLUG = 'tst-looked-co';
  const TRIGGER = 'tst-looked';
  let standIn: StandIn | null = null;
  let competitorId = 0;
  let switchedOff: number[] = [];
  const ours = new Map<string, number>();

  before(async () => {
    runner = await import('../src/scraping/runner.ts');
    ({ getLookups } = await import('../src/services/lookup.ts'));
    ({ query, closePool } = await import('../src/db/pool.ts'));
    await cleanup();
    // A check of everything covers every competitor that is switched on, and
    // the real ones must not be reached from a test.
    const { rows } = await query<{ id: number }>('UPDATE competitors SET enabled = FALSE WHERE enabled RETURNING id');
    switchedOff = rows.map((row) => row.id);
  });

  after(async () => {
    try {
      await cleanup();
    } finally {
      await query('UPDATE competitors SET enabled = TRUE WHERE id = ANY($1::bigint[])', [switchedOff]);
      await closePool();
    }
  });

  beforeEach(async () => {
    // Five of ours, one brand: long enough a list to be answered by reading
    // the brand's pages. They sell the first.
    for (const n of [1, 2, 3, 4, 5]) {
      const { rows } = await query<{ id: number }>(
        `INSERT INTO products (internal_sku, brand, product_name, gtin, ean_mpn, source)
         VALUES ($1, 'LookedBrand', $2, $3, $3, 'manual') RETURNING id`,
        [`${SKU}${n}`, `Diver Watch ${n}0mm`, `704000000001${n}`],
      );
      ours.set(String(n), Number(rows[0]!.id));
    }
  });

  afterEach(async () => {
    await cleanup();
    await standIn?.close();
    standIn = null;
  });

  async function cleanup(): Promise<void> {
    await query('DELETE FROM scrape_runs WHERE trigger = $1', [TRIGGER]);
    await query('DELETE FROM products WHERE internal_sku LIKE $1', [`${SKU}%`]);
    await query('DELETE FROM competitors WHERE slug = $1', [SLUG]);
    ours.clear();
  }

  /** Pages of theirs for our brand: product 1, and look-alikes of the others. */
  const pages = (count: number, bend: (index: number) => Partial<StandInProduct> = () => ({})): StandInProduct[] =>
    Array.from({ length: count }, (_, index) => ({
      slug: `p${index + 1}`,
      name: `Diver Watch ${index + 1}0mm`,
      brand: 'LookedBrand',
      price: '100.00',
      gtin: index === 0 ? '7040000000011' : `704000000099${index}`,
      ...bend(index),
    }));

  async function open(theirs: StandInProduct[], otherPages: Record<string, string> = {}): Promise<void> {
    standIn = await startStandIn(theirs, { otherPages });
    const { config } = standInConfig();
    const { rows } = await query<{ id: number }>(
      `INSERT INTO competitors (slug, display_name, base_url, search_url_pattern, brands, enabled, config)
       VALUES ($1, 'Looked Co', $2, $3, '{}', TRUE, $4::jsonb) RETURNING id`,
      [SLUG, standIn.origin, `${standIn.origin}/s?q={query}`, JSON.stringify({ ...config, productUrlPattern: '^/p/' })],
    );
    competitorId = Number(rows[0]!.id);
  }

  async function check(productIds: number[] | null, mode: 'both' | 'prices' = 'both'): Promise<number> {
    const run = await runner.startRun({ trigger: TRIGGER, mode, competitorId, productIds });
    const deadline = Date.now() + 60_000;
    for (;;) {
      const { rows } = await query<{ status: string; error: string | null }>('SELECT status, error FROM scrape_runs WHERE id = $1', [run.id]);
      if (rows[0]!.status !== 'running') {
        assert.equal(rows[0]!.status, 'completed', rows[0]!.error ?? '');
        return run.id;
      }
      if (Date.now() > deadline) throw new Error('the check did not finish');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  const all = () => [...ours.values()];

  /** Product by product, what is said of it at this competitor and overall. */
  async function said(runId: number): Promise<string[]> {
    const results = await getLookups(all(), runId);
    return results.map((result) => `${result.competitors.find((entry) => entry.slug === SLUG)!.status} / ${result.standing}`);
  }

  /** Our numbers for the products recorded as looked for here. */
  async function lookedFor(): Promise<string[]> {
    const { rows } = await query<{ sku: string }>(
      'SELECT internal_sku AS sku FROM products WHERE internal_sku LIKE $1 AND $2::bigint = ANY(looked_for) ORDER BY internal_sku',
      [`${SKU}%`, competitorId],
    );
    return rows.map((row) => row.sku.replace(SKU, ''));
  }

  /** The first half of that alone. */
  const here = async (runId: number) => (await said(runId)).map((line) => line.split(' / ')[0]);

  it('a list: their pages for the brand were read, so what is not among them is not sold there', async () => {
    await open(pages(6));
    const run = await check(all());
    assert.deepEqual(await here(run), ['found', 'not_found', 'not_found', 'not_found', 'not_found']);
    assert.deepEqual(await lookedFor(), ['1', '2', '3', '4', '5']);
  });

  it('a check of everything says it of every product, and only once all their pages are read', async () => {
    await open(pages(6));
    await check(null);
    assert.deepEqual(await lookedFor(), ['1', '2', '3', '4', '5']);
  });

  it('a list: pages that would not open are tried again, and if they still will not, it is not known', async () => {
    await open(pages(6, (index) => (index >= 3 ? { status: 500 } : {})));
    const run = await check(all());
    assert.equal(standIn!.hits('p4'), 2, 'a page that failed is asked for once more, and no more than that');
    assert.deepEqual(await here(run), ['found', 'error', 'error', 'error', 'error']);
    assert.deepEqual(await lookedFor(), ['1']);
  });

  it('a check of everything: half their pages failing says nothing about what they sell', async () => {
    await open(pages(6, (index) => (index >= 3 ? { status: 500 } : {})));
    await check(null);
    assert.deepEqual(await lookedFor(), []);
  });

  it('one product: a page that may be it and would not open is not "not sold here"', async () => {
    await open(pages(3, (index) => (index === 1 ? { status: 500 } : {})));
    const run = await check([ours.get('2')!]);
    assert.equal((await here(run))[1], 'error');
    assert.deepEqual(await lookedFor(), []);
  });

  it('a page that has gone, or has no price on it, is not a page that would not open', async () => {
    await open(pages(3, (index) => (index === 1 ? { status: 404 } : index === 2 ? { price: undefined } : {})));
    const run = await check([ours.get('2')!]);
    assert.equal((await here(run))[1], 'not_found');
    assert.deepEqual(await lookedFor(), ['2']);
  });

  it('their page for it shows no price: they list it, which is not "not sold here"', async () => {
    const theirs = pages(6, (index) => (index === 0 ? { price: undefined } : {}));
    await open(theirs);
    const one = ours.get('1')!;
    const page = standIn!.urlFor('p1');
    const answer = async (runId: number | null) => {
      const entry = (await getLookups([one], runId))[0]!.competitors.find((competitor) => competitor.slug === SLUG)!;
      return [entry.status, entry.url, entry.price];
    };

    // However it is asked: by itself, on a list, or in a check of everything.
    // Their page is asked for once each time, though it is a match as soon as
    // it is read and matches are what the prices are then read from.
    for (const asked of [[one], all(), null]) {
      await query('DELETE FROM product_matches WHERE competitor_id = $1', [competitorId]);
      await query('DELETE FROM competitor_products WHERE competitor_id = $1', [competitorId]);
      await query(`UPDATE products SET looked_for = '{}' WHERE id = ANY($1)`, [all()]);
      standIn!.requests.length = 0;
      const run = await check(asked);
      const how = asked == null ? 'a check of everything' : `a check of ${asked.length}`;
      assert.deepEqual(await answer(run), ['error', page, null], how);
      assert.equal(standIn!.hits('p1'), 1, how);
    }

    // The next check asks again, and takes the price as soon as there is one.
    await check(null);
    assert.equal(standIn!.hits('p1'), 2);
    theirs[0]!.price = '95.00';
    assert.deepEqual(await answer(await check(null)), ['found', page, 95]);
  });

  it('a page that lost its price keeps the last one read, and says what it is', async () => {
    const theirs = pages(6);
    await open(theirs);
    await check(null);
    theirs[0]!.price = '0.00';
    const run = await check(null);
    const { rows: held } = await query<{ price: string | null; gtin: string; status: string }>(
      'SELECT price, gtin, status FROM competitor_products WHERE competitor_id = $1 AND url = $2',
      [competitorId, standIn!.urlFor('p1')],
    );
    assert.deepEqual(held[0], { price: null, gtin: '7040000000011', status: 'ok' });
    const entry = (await getLookups([ours.get('1')!], run))[0]!.competitors.find((competitor) => competitor.slug === SLUG)!;
    assert.deepEqual([entry.status, entry.price], ['found', 100]);
  });

  it('a site that refuses is asked five times and no more, and nothing is claimed about it', async () => {
    await open(pages(20, () => ({ status: 403 })));
    const run = await check(all());
    assert.equal(standIn!.requests.length, 5);
    assert.deepEqual(await here(run), Array(5).fill('blocked'));
    assert.deepEqual(await lookedFor(), []);

    // A short list, searched for product by product: the same rule.
    standIn!.requests.length = 0;
    await query('DELETE FROM competitor_products WHERE competitor_id = $1', [competitorId]);
    const short = await check([ours.get('2')!, ours.get('3')!]);
    assert.equal(standIn!.requests.length, 5);
    assert.deepEqual((await here(short)).slice(1, 3), ['blocked', 'blocked']);
  });

  it('known prices: a site that refuses is not asked for the rest of them', async () => {
    await open(pages(20, () => ({ status: 403 })));
    for (let index = 0; index < 5; index += 1) {
      await query(
        `INSERT INTO product_matches (product_id, competitor_id, competitor_url, confidence, status) VALUES ($1, $2, $3, 100, 'confirmed')`,
        [all()[index], competitorId, standIn!.urlFor(`p${index + 1}`)],
      );
    }
    await check(null);
    assert.equal(standIn!.requests.length, 5, 'the reading of their range must not start again where the prices were told to stop');
    assert.deepEqual(await lookedFor(), []);
  });

  it('known prices: a page that has gone, or refuses, is asked for once; one that only failed gets another try', async () => {
    await open(pages(4, (index) => (index < 3 ? { status: [404, 403, 500][index] } : {})));
    for (const n of [1, 2, 3, 4]) {
      await query(
        `INSERT INTO product_matches (product_id, competitor_id, competitor_url, confidence, status) VALUES ($1, $2, $3, 100, 'confirmed')`,
        [ours.get(String(n)), competitorId, standIn!.urlFor(`p${n}`)],
      );
    }
    await query(`UPDATE products SET gtin = NULL, ean_mpn = NULL WHERE id = ANY($1)`, [all()]);
    for (const products of [null, all()]) {
      standIn!.requests.length = 0;
      await check(products, 'prices');
      assert.deepEqual(['p1', 'p2', 'p3', 'p4'].map((page) => standIn!.hits(page)), [1, 1, 2, 1]);
    }
  });

  it('a list: known prices are read first, and the progress says what came of it', async () => {
    const { getRunProgress } = await import('../src/scraping/runProgress.ts');
    const after = (runId: number) => {
      const { stage, priced, matched, pricesTotal, note } = getRunProgress(runId)!.competitors[0]!;
      return { stage, priced, matched, pricesTotal, note };
    };
    const theirs = pages(6);
    await open(theirs);
    // Six pages to read, and one of our five on them.
    assert.deepEqual(after(await check(all())), { stage: 'done', priced: 1, matched: 1, pricesTotal: 0, note: null });
    // The same list again: nothing new to find, its price read again, and none
    // of the pages read a moment ago opened a second time.
    standIn!.requests.length = 0;
    assert.deepEqual(after(await check(all())), { stage: 'done', priced: 1, matched: 0, pricesTotal: 1, note: null });
    assert.deepEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map((page) => standIn!.hits(page)), [1, 0, 0, 0, 0, 0]);
    // Found, with no price to be had.
    theirs[1]!.gtin = '7040000000012';
    theirs[1]!.price = undefined;
    await query('DELETE FROM competitor_products WHERE competitor_id = $1', [competitorId]);
    assert.deepEqual(after(await check(all())), { stage: 'done', priced: 1, matched: 1, pricesTotal: 1, note: null });
    // Their site is down, and no list of its pages is held.
    await standIn!.close();
    await query('UPDATE competitors SET pages_listed_at = NULL WHERE id = $1', [competitorId]);
    await query('DELETE FROM competitor_urls WHERE competitor_id = $1', [competitorId]);
    const down = after(await check(all()));
    assert.deepEqual([down.stage, down.priced], ['done', 0]);
    assert.match(down.note ?? '', /list of their pages/);
  });

  /** A list, once it has been checked. */
  const answered = async (batchId: number) => {
    const { getBatch } = await import('../src/services/lookupBatch.ts');
    const deadline = Date.now() + 60_000;
    for (;;) {
      const batch = (await getBatch(batchId))!;
      if (batch.status !== 'finding' && batch.status !== 'checking') return batch;
      if (Date.now() > deadline) throw new Error('the list did not finish');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  it('a list is answered in the order it was given, whatever each line is', async () => {
    const { startBatch } = await import('../src/services/lookupBatch.ts');
    await open(pages(6));
    await query(`UPDATE products SET mpn = 'LK-REF-4400' WHERE id = $1`, [ours.get('4')]);
    // A SKU, a barcode, a reference, a barcode of nothing we sell, and a SKU in another case.
    const { batchId } = await startBatch([`${SKU}5`, '7040000000012', 'LK REF 4400', '7040000000999', `${SKU.toUpperCase()}1`], 'mixed.xlsx');
    try {
      const batch = await answered(batchId);
      assert.deepEqual(batch.products.map((result) => result.product.sku.replace(SKU, '')), ['5', '2', '4', '1']);
      assert.deepEqual(batch.unresolved, ['7040000000999']);
    } finally {
      await query('DELETE FROM scrape_runs WHERE id = (SELECT run_id FROM lookup_batches WHERE id = $1)', [batchId]);
      await query('DELETE FROM lookup_batches WHERE id = $1', [batchId]);
    }
  });

  it('a list sent twice is checked once', async () => {
    const { startBatch } = await import('../src/services/lookupBatch.ts');
    await open(pages(6));
    const file = [`${SKU}1`, `${SKU}2`];
    const send = async (values: string[], name = 'twice.xlsx', who = 'Sam') => (await startBatch(values, name, who)).batchId;
    // A browser that loses its connection sends the same thing again by itself, and people press buttons twice.
    const together = await Promise.all([send(file), send(file)]);
    const again = await send(file);
    assert.deepEqual([...together, again], Array(3).fill(again));
    // Another file, and the same one from somebody else, are lists of their own.
    const others = [await send([...file, `${SKU}3`]), await send(file, 'other.xlsx'), await send(file, 'twice.xlsx', 'Alex')];
    assert.equal(new Set([again, ...others]).size, 4);

    for (const list of [again, ...others]) await answered(list);
    // Sent on purpose once it is finished: they want it checked again.
    const afresh = await send(file);
    assert.ok(![again, ...others].includes(afresh));
    await answered(afresh);
    const all = [again, ...others, afresh];
    await query('DELETE FROM scrape_runs WHERE id IN (SELECT run_id FROM lookup_batches WHERE id = ANY($1::bigint[]))', [all]);
    await query('DELETE FROM lookup_batches WHERE id = ANY($1::bigint[])', [all]);
  });

  it('without a list of their pages there is nowhere to look, which is not the same as not finding it', async () => {
    await open(pages(6));
    await standIn!.close();
    for (const products of [all(), [ours.get('2')!]]) {
      const run = await check(products);
      assert.equal((await here(run))[1], 'error');
      assert.deepEqual(await lookedFor(), []);
    }
  });

  it('a list of their pages that has grown old is read again before it is relied on', async () => {
    await open(pages(6));
    await check([ours.get('2')!]);
    // Three weeks on. Pages not seen for a fortnight are left out as no longer
    // listed, so going by this one would mean reading nothing at all.
    await query('DELETE FROM competitor_products WHERE competitor_id = $1', [competitorId]);
    await query(`UPDATE competitor_urls SET last_seen_at = now() - interval '21 days' WHERE competitor_id = $1`, [competitorId]);
    await query(`UPDATE competitors SET pages_listed_at = now() - interval '21 days' WHERE id = $1`, [competitorId]);
    standIn!.requests.length = 0;
    await check(all());
    assert.equal(standIn!.requests.length, 6);
    assert.deepEqual(await lookedFor(), ['1', '2', '3', '4', '5']);
  });

  it('pages already read are compared without asking for them again', async () => {
    await open(pages(6));
    await check(all());
    standIn!.requests.length = 0;
    const run = await check([ours.get('3')!]);
    assert.equal(standIn!.requests.length, 0);
    assert.equal((await here(run))[2], 'not_found');
  });

  it('a check cut off by a restart has not settled anything it had not reached', async () => {
    await open(pages(6));
    const { rows } = await query<{ id: number }>(
      `INSERT INTO scrape_runs (trigger, status, started_at) VALUES ($1, 'running', now() - interval '1 hour') RETURNING id`,
      [TRIGGER],
    );
    await runner.markInterruptedRuns();
    assert.deepEqual(await here(rows[0]!.id), Array(5).fill('not_checked'));
  });

  it('a page that turns out to be another product opens the question again', async () => {
    await open(pages(6));
    await check(all());
    await query(`UPDATE products SET gtin = '7040000000059', ean_mpn = '7040000000059' WHERE id = $1`, [ours.get('1')]);
    await query(`UPDATE product_matches SET competitor_url = $2 WHERE product_id = $1`, [ours.get('1'), standIn!.urlFor('p2')]);
    const run = await runner.startRun({ trigger: TRIGGER, mode: 'prices', competitorId, productIds: [ours.get('1')!] });
    while ((await query<{ status: string }>('SELECT status FROM scrape_runs WHERE id = $1', [run.id])).rows[0]!.status === 'running') {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.deepEqual(await lookedFor(), ['2', '3', '4', '5']);
  });

  describe('a page they have taken down', () => {
    let first = 0;
    let theirs: StandInProduct[] = [];

    /** What is said of our first product there, on Check prices and on All products. */
    const answer = async () => {
      const entry = (await getLookups([first], null))[0]!.competitors.find((competitor) => competitor.slug === SLUG)!;
      const { getComparison } = await import('../src/services/comparison.ts');
      const row = (await getComparison({ search: `${SKU}1` })).rows[0]!;
      return { status: entry.status, price: entry.price, note: entry.note, url: entry.url, standing: row.standing, cheapest: row.bestCompetitorPrice };
    };
    const openAlerts = async () =>
      (await query<{ type: string }>(`SELECT type FROM alerts WHERE product_id = $1 AND state = 'open' ORDER BY type`, [first])).rows.map(
        (row) => row.type,
      );
    /** As if the last check had been that long ago. */
    const later = (hours: number) =>
      query(`UPDATE product_matches SET missing_since = missing_since - make_interval(hours => $2) WHERE product_id = $1`, [first, hours]);
    /** As if a page of theirs had been read that long ago. */
    const lastRead = (page: string, days: number) =>
      query(`UPDATE competitor_products SET fetched_at = now() - make_interval(days => $3) WHERE competitor_id = $1 AND url = $2`, [
        competitorId,
        standIn!.urlFor(page),
        days,
      ]);

    beforeEach(async () => {
      first = ours.get('1')!;
      theirs = pages(6);
      const selling = (product: object) =>
        `<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', ...product, offers: { '@type': 'Offer', price: '55.00', priceCurrency: 'GBP' } })}</script>`;
      await open(theirs, {
        '/c/watches': '<h1>Watches</h1><p>Twelve of them.</p>',
        '/c/offers': `<h1>Offers</h1>${selling({ name: 'Some Other Watch', brand: 'LookedBrand', sku: '12345' })}`,
        '/new-site/diver': `<h1>Diver Watch</h1>${selling({ name: 'Diver Watch', brand: 'LookedBrand', gtin13: '7040000000011' })}`,
      });
      await query(
        `INSERT INTO fascia_prices (product_id, fascia_id, price, currency) SELECT $1, id, 120, 'GBP' FROM fascias ORDER BY code LIMIT 1`,
        [first],
      );
      await check(null);
      const found = await answer();
      assert.deepEqual([found.status, found.price, found.note, found.standing], ['found', 100, null, 'higher']);
      assert.deepEqual(await openAlerts(), ['undercut']);
    });

    it('missing once: the price stands, and it says the page was not there', async () => {
      theirs[0]!.status = 404;
      // Twice in one evening is still one bad night of theirs.
      for (const _ of [1, 2]) {
        standIn!.requests.length = 0;
        await check(null);
        assert.equal(standIn!.hits('p1'), 1);
        const said = await answer();
        assert.deepEqual([said.status, said.price, said.standing], ['found', 100, 'higher']);
        assert.match(said.note ?? '', /was not there/);
        const { getProductCoverage } = await import('../src/services/comparison.ts');
        const here = (await getProductCoverage(first)).competitors.find((entry) => entry.competitorSlug === SLUG)!;
        assert.deepEqual([here.status, here.reason], ['priced', said.note]);
      }
      theirs[0]!.status = undefined;
      await check(null);
      assert.equal((await answer()).note, null);
      // Back again, so missing on some other day starts the count afresh.
      theirs[0]!.status = 404;
      await later(13);
      await check(null);
      assert.equal((await answer()).status, 'found');
    });

    it('missing half a day later too: it no longer counts anywhere, and is not said to be sold there', async () => {
      const { getProductHistory, getProductCoverage } = await import('../src/services/comparison.ts');
      theirs[0]!.status = 404;
      await check(null);
      await later(13);
      const run = await check(null);
      const said = await answer();
      assert.deepEqual([said.status, said.price, said.standing, said.cheapest], ['not_found', null, 'not_sold', null]);
      assert.deepEqual(await openAlerts(), ['listing_gone']);
      const { rows } = await query<{ error: string }>(
        `SELECT error FROM scrape_run_items WHERE run_id = $1 AND product_id = $2 AND error_kind = 'not_found'`,
        [run, first],
      );
      assert.match(rows[0]!.error, /no longer counts/);
      const here = (await getProductCoverage(first)).competitors.find((entry) => entry.competitorSlug === SLUG)!;
      assert.equal(here.status, 'not_sold');
      assert.match(here.reason ?? '', /taken down/);
      // What they used to charge is still what they used to charge.
      assert.deepEqual((await getProductHistory(first)).map((row) => Number(row.price)), [100]);
    });

    for (const [page, path] of [['a category', '/c/watches'], ['a page selling something else', '/c/offers']] as const) {
      it(`sends us on to ${page}: the same as not being there`, async () => {
        theirs[0]!.forwardedTo = path;
        await check(null);
        const once = await answer();
        assert.deepEqual([once.status, once.price, once.standing], ['found', 100, 'higher']);
        assert.match(once.note ?? '', /was not there/);
        await later(13);
        await check(null);
        const twice = await answer();
        assert.deepEqual([twice.status, twice.price, twice.standing], ['not_found', null, 'not_sold']);
        const { rows } = await query<{ price: string }>('SELECT price FROM price_observations WHERE product_id = $1', [first]);
        assert.deepEqual(rows.map((row) => Number(row.price)), [100]);
      });
    }

    it('sends us on to a page that says it is this product: that is its price', async () => {
      theirs[0]!.forwardedTo = '/new-site/diver';
      await check(null);
      const said = await answer();
      assert.deepEqual([said.status, said.price, said.note, said.standing], ['found', 55, null, 'higher']);
    });

    it('missing along with everything else of theirs: their site, not our product', async () => {
      for (const page of theirs) page.status = 404;
      await check(null);
      await later(13);
      await query(`UPDATE competitor_products SET fetched_at = now() - interval '2 days' WHERE competitor_id = $1`, [competitorId]);
      await check(null);
      const said = await answer();
      assert.deepEqual([said.status, said.price, said.standing], ['found', 100, 'higher']);
      assert.match(said.note ?? '', /was not there/);
      // The rest of it is back, and this one is not.
      for (const page of theirs.slice(1)) page.status = undefined;
      await query(`UPDATE competitor_products SET fetched_at = now() - interval '8 days' WHERE competitor_id = $1`, [competitorId]);
      await check(null);
      await check(null);
      assert.deepEqual([(await answer()).status, (await answer()).standing], ['not_found', 'not_sold']);
    });

    it('listed again at another address: found there', async () => {
      theirs[0]!.status = 404;
      await check(null);
      await later(13);
      theirs[5]!.gtin = '7040000000011';
      theirs[5]!.price = '95.00';
      await lastRead('p6', 9);
      await check(null);
      const said = await answer();
      assert.deepEqual([said.status, said.price, said.url, said.standing], ['found', 95, standIn!.urlFor('p6'), 'higher']);
    });

    it('put back at the same address: found again', async () => {
      theirs[0]!.status = 404;
      await check(null);
      await later(13);
      await check(null);
      theirs[0]!.status = undefined;
      theirs[0]!.price = '105.00';
      // Looked at again after a week, or when somebody asks after that.
      for (const products of [null, [first]]) {
        await query(`UPDATE product_matches SET status = 'gone', gone_at = now() - interval '8 days' WHERE product_id = $1`, [first]);
        await query(`UPDATE competitor_products SET status = 'gone' WHERE competitor_id = $1 AND url = $2`, [competitorId, standIn!.urlFor('p1')]);
        await query('UPDATE products SET looked_for = $2 WHERE id = $1', [first, []]);
        await lastRead('p1', 8);
        await check(products);
        const said = await answer();
        assert.deepEqual([said.status, said.price, said.note, said.standing], ['found', 105, null, 'higher'], String(products));
      }
      const { rows } = await query<{ missing: boolean; gone: boolean }>(
        'SELECT missing_since IS NOT NULL AS missing, gone_at IS NOT NULL AS gone FROM product_matches WHERE product_id = $1',
        [first],
      );
      assert.deepEqual(rows, [{ missing: false, gone: false }]);
    });
  });

  it('with a price of our own, the whole answer follows', async () => {
    await open(pages(6));
    for (const id of all()) {
      await query(
        `INSERT INTO fascia_prices (product_id, fascia_id, price, currency) SELECT $1, id, 120, 'GBP' FROM fascias ORDER BY code LIMIT 1`,
        [id],
      );
    }
    const run = await check(all());
    assert.deepEqual(await said(run), ['found / higher', ...Array(4).fill('not_found / not_sold')]);
  });
});
