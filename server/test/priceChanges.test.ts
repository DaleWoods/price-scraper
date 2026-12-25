import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import ExcelJS from 'exceljs';
import type { ChangeFilters, PriceChange } from '../src/services/priceChanges.ts';
import { changeWords as pageWords, CHANGE_WORDS as PAGE_WORDS } from '../../web/src/changes.ts';

/**
 * What changed: now beside then.
 *
 * Every assertion here is about a silent wrong answer rather than a crash. A
 * change that did not happen sends somebody to look at a price for nothing;
 * one that is missed, or is said to stand when it has been undone, is worse.
 *
 * Needs a database. Skipped when DATABASE_URL is unset.
 */
const DATABASE_URL = process.env.DATABASE_URL;

describe('what changed', { skip: !DATABASE_URL && 'DATABASE_URL not set' }, () => {
  let service: typeof import('../src/services/priceChanges.ts');
  let getComparison: typeof import('../src/services/comparison.ts').getComparison;
  let query: typeof import('../src/db/pool.ts').query;
  let closePool: typeof import('../src/db/pool.ts').closePool;

  const BRAND = 'ChangeBrand';
  const SKU = 'tst-chg-';
  const SLUG = 'tst-chg-co-';
  let fascia = { id: 0, code: '' };
  const competitors = new Map<string, number>();
  let made = 0;

  before(async () => {
    service = await import('../src/services/priceChanges.ts');
    ({ getComparison } = await import('../src/services/comparison.ts'));
    ({ query, closePool } = await import('../src/db/pool.ts'));
    await cleanup();
    const { rows } = await query<{ id: number; code: string }>('SELECT id, code FROM fascias WHERE enabled ORDER BY code LIMIT 1');
    fascia = rows[0]!;
  });
  beforeEach(async () => {
    for (const letter of ['a', 'b']) {
      const { rows } = await query<{ id: number }>(
        `INSERT INTO competitors (slug, display_name, base_url, search_url_pattern, brands, enabled, config)
         VALUES ($1, $2, 'https://x.test', 'https://x.test/s?q={query}', '{}', TRUE, '{}'::jsonb) RETURNING id`,
        [`${SLUG}${letter}`, `Shop ${letter.toUpperCase()}`],
      );
      competitors.set(letter, Number(rows[0]!.id));
    }
  });
  afterEach(cleanup);
  after(async () => {
    await cleanup();
    await closePool();
  });

  async function cleanup(): Promise<void> {
    await query('DELETE FROM products WHERE internal_sku LIKE $1', [`${SKU}%`]);
    await query('DELETE FROM competitors WHERE slug LIKE $1', [`${SLUG}%`]);
    competitors.clear();
  }

  /** One of ours, with the prices we have charged: [price, hours ago], oldest first. */
  async function product(prices: [number, number][] = [[1000, 5000]], inStock = true): Promise<number> {
    made += 1;
    const { rows } = await query<{ id: number }>(
      `INSERT INTO products (internal_sku, brand, product_name, source) VALUES ($1, $2, $3, 'manual') RETURNING id`,
      [`${SKU}${made}`, BRAND, `Watch ${String(made).padStart(5, '0')}`],
    );
    const id = Number(rows[0]!.id);
    for (const [price, hoursAgo] of prices) await charge(id, price, hoursAgo);
    if (!inStock) await query('UPDATE fascia_prices SET in_stock = FALSE WHERE product_id = $1', [id]);
    return id;
  }

  /** We set a price, that long ago. The history is written by the database itself. */
  async function charge(id: number, price: number, hoursAgo: number): Promise<void> {
    await query(
      `INSERT INTO fascia_prices (product_id, fascia_id, price, currency) VALUES ($1, $2, $3, 'GBP')
       ON CONFLICT (product_id, fascia_id) DO UPDATE SET price = EXCLUDED.price`,
      [id, fascia.id, price],
    );
    await query(
      `UPDATE fascia_price_history SET recorded_at = now() - $2 * interval '1 hour'
        WHERE product_id = $1 AND recorded_at > now() - interval '1 minute'`,
      [id, hoursAgo],
    );
  }

  /** Their page was read, that long ago. */
  async function read(
    id: number,
    shop: string,
    price: number,
    hoursAgo: number,
    about: { inStock?: boolean | null; promo?: boolean; matchId?: number } = {},
  ): Promise<void> {
    await query(
      `INSERT INTO price_observations (product_id, competitor_id, price, currency, promo, in_stock, match_id, source_url, observed_at)
       VALUES ($1, $2, $3, 'GBP', $4, $5, $6, 'https://x.test/p', now() - $7 * interval '1 hour')`,
      [id, competitors.get(shop), price, about.promo ?? false, about.inStock === undefined ? true : about.inStock, about.matchId ?? null, hoursAgo],
    );
  }

  /** A page of theirs for it, taken down that long ago if it has been. */
  async function match(id: number, shop: string, goneHoursAgo: number | null = null, url = 'https://x.test/p'): Promise<number> {
    const { rows } = await query<{ id: number }>(
      `INSERT INTO product_matches (product_id, competitor_id, competitor_url, confidence, status, gone_at)
       VALUES ($1, $2, $3, 100, $4, now() - $5::numeric * interval '1 hour') RETURNING id`,
      [id, competitors.get(shop), url, goneHoursAgo == null ? 'confirmed' : 'gone', goneHoursAgo],
    );
    return Number(rows[0]!.id);
  }

  const report = (filters: ChangeFilters & { limit?: number; offset?: number } = {}) =>
    service.getPriceChanges({ fasciaCode: fascia.code, brand: BRAND, limit: 10_000, ...filters });
  const shop = (change: PriceChange) => [...competitors].find(([, id]) => id === change.competitorId)?.[0] ?? 'us';
  /** "a: 1200 > 900, cut now_cheaper", for reading a report at a glance. */
  const brief = (changes: PriceChange[]) =>
    changes.map((change) => `${shop(change)}: ${change.before.price} > ${change.price ?? 'gone'}, ${change.kinds.join(' ')}`);

  it('a price cut: from what, to what, by how much, and when', async () => {
    const id = await product();
    await read(id, 'a', 1200, 30);
    await read(id, 'a', 900, 2, { promo: true });
    const { changes, products, all, total, counts } = await report();
    assert.deepEqual(brief(changes), ['a: 1200 > 900, cut now_cheaper']);
    const [change] = changes;
    assert.deepEqual([change!.deltaAbs, change!.deltaPct], [-300, -25]);
    assert.ok(Math.abs(Date.now() - new Date(change!.changedAt!).getTime() - 2 * 3_600_000) < 60_000);
    assert.deepEqual([all, total, counts.cut, counts.now_cheaper, counts.raised, counts.ours], [1, 1, 1, 1, 0, 0]);
    // The product comes with it, as All products shows it.
    assert.deepEqual([products[0]!.standing, products[0]!.competitors[0]!.price, products[0]!.competitors[0]!.promo], ['higher', 900, true]);
  });

  it('read again and no different: nothing to say', async () => {
    const id = await product();
    await read(id, 'a', 1200, 30);
    await read(id, 'a', 1200, 2);
    const { changes, selected, read: seen } = await report();
    assert.deepEqual([changes, selected], [[], 1]);
    assert.deepEqual(
      seen.map(({ prices, read: again, firstRead }) => [prices, again, firstRead]),
      [[1, 1, 0]],
    );
  });

  it('compares with the last reading before the period, however long before', async () => {
    const id = await product();
    await read(id, 'a', 1200, 240);
    await read(id, 'a', 950, 3);
    const { changes } = await report();
    assert.deepEqual(brief(changes), ['a: 1200 > 950, cut now_cheaper']);
    assert.ok(new Date(changes[0]!.before.seenAt!).getTime() < Date.now() - 239 * 3_600_000);
  });

  it('a change before the period began is not in it', async () => {
    const id = await product();
    await read(id, 'a', 1200, 400);
    await read(id, 'a', 900, 300);
    await read(id, 'a', 900, 2);
    assert.deepEqual(brief((await report()).changes), []);
    assert.deepEqual(brief((await report({ days: 30 })).changes), ['a: 1200 > 900, cut now_cheaper']);
  });

  it('a cut that has been undone is not a change, and nobody is "now cheaper than us"', async () => {
    const id = await product();
    await read(id, 'a', 1200, 500);
    await read(id, 'a', 900, 300);
    await read(id, 'a', 1200, 2);
    const { changes, counts } = await report({ days: 30 });
    assert.deepEqual([changes.length, counts.now_cheaper, counts.no_longer_cheaper], [0, 0, 0]);
  });

  it('several changes are one line, from where it began to where it is, dated by the last', async () => {
    const id = await product();
    await read(id, 'a', 1200, 160);
    await read(id, 'a', 1100, 100);
    await read(id, 'a', 1300, 50);
    await read(id, 'a', 1300, 2);
    const { changes } = await report({ days: 7 });
    assert.deepEqual(brief(changes), ['a: 1200 > 1300, raised']);
    assert.ok(Math.abs(Date.now() - new Date(changes[0]!.changedAt!).getTime() - 50 * 3_600_000) < 60_000);
  });

  it('with less history than the period, compares with the first reading there is', async () => {
    // The app is ten days old and somebody asks for thirty.
    const id = await product();
    await read(id, 'a', 1200, 240);
    await read(id, 'a', 1100, 2);
    assert.deepEqual(brief((await report({ days: 30 })).changes), ['a: 1200 > 1100, cut']);
  });

  it('read for the first time, or not read at all: counted, not called unchanged', async () => {
    const [first, old] = [await product(), await product()];
    await read(first, 'a', 900, 2);
    await read(old, 'a', 900, 50);
    await read(old, 'b', 900, 3);
    await read(old, 'b', 900, 2);
    const { changes, read: seen } = await report();
    assert.deepEqual(changes, []);
    assert.deepEqual(
      new Map(seen.map((row) => [row.competitorId, [row.prices, row.read, row.firstRead]])),
      new Map([
        [competitors.get('a'), [2, 1, 1]],
        [competitors.get('b'), [1, 1, 0]],
      ]),
    );
  });

  it('our own price: a change of ours, and what it did', async () => {
    const id = await product([[1000, 500], [1300, 5]]);
    await read(id, 'a', 1200, 30);
    await read(id, 'a', 1200, 2);
    const raised = await report();
    // They did nothing: it is our change that made them cheaper.
    assert.deepEqual(brief(raised.changes), ['us: 1000 > 1300, ours now_cheaper']);
    assert.deepEqual(raised.changes[0]!.turned, [{ competitorId: competitors.get('a'), kind: 'now_cheaper' }]);
    assert.deepEqual([raised.changes[0]!.deltaAbs, raised.changes[0]!.deltaPct], [300, 30]);
    assert.ok(Math.abs(Date.now() - new Date(raised.changes[0]!.changedAt!).getTime() - 5 * 3_600_000) < 60_000);

    await query('DELETE FROM products WHERE id = $1', [id]);
    const cut = await product([[1300, 500], [1000, 5]]);
    await read(cut, 'a', 1200, 30);
    await read(cut, 'a', 1200, 2);
    assert.deepEqual(brief((await report()).changes), ['us: 1300 > 1000, ours no_longer_cheaper']);
  });

  it('both sides moved: each says its own, and who is cheaper is said of theirs', async () => {
    const id = await product([[1000, 500], [1100, 5]]);
    await read(id, 'a', 1200, 30);
    await read(id, 'a', 1050, 2);
    assert.deepEqual(brief((await report()).changes).sort(), ['a: 1200 > 1050, cut now_cheaper', 'us: 1000 > 1100, ours']);
  });

  it('the first price we ever held is not a change; one that came back different is', async () => {
    const id = await product([[1000, 2]]);
    assert.deepEqual((await report()).changes, []);
    // Out of stock in our feed, then back at another price.
    await query(`UPDATE fascia_price_history SET recorded_at = now() - interval '9 days' WHERE product_id = $1`, [id]);
    await query('DELETE FROM fascia_prices WHERE product_id = $1', [id]);
    await charge(id, 1150, 3);
    assert.deepEqual(brief((await report()).changes), ['us: 1000 > 1150, ours']);
  });

  it('a price nobody can pay is not cheaper than us: selling out and restocking count', async () => {
    const [out, back, unsaid] = [await product(), await product(), await product()];
    await read(out, 'a', 900, 30);
    await read(out, 'a', 900, 2, { inStock: false });
    await read(back, 'b', 900, 30, { inStock: false });
    await read(back, 'b', 900, 2);
    // Their page has never said either way, which is not a change.
    await read(unsaid, 'a', 900, 30, { inStock: null });
    await read(unsaid, 'a', 900, 2, { inStock: true });
    assert.deepEqual(brief((await report()).changes), [
      'b: 900 > 900, back_in_stock now_cheaper',
      'a: 900 > 900, out_of_stock no_longer_cheaper',
    ]);
  });

  it('cheaper but sold out, both then and now: a price change and nothing more', async () => {
    const id = await product();
    await read(id, 'a', 900, 30, { inStock: false });
    await read(id, 'a', 800, 2, { inStock: false });
    const { changes } = await report();
    assert.deepEqual(brief(changes), ['a: 900 > 800, cut']);
    assert.ok(Math.abs(Date.now() - new Date(changes[0]!.changedAt!).getTime() - 2 * 3_600_000) < 60_000);
  });

  it('a page they took down: no longer listed, and no longer cheaper', async () => {
    const id = await product();
    await read(id, 'a', 900, 60, { matchId: await match(id, 'a', 5) });
    const { changes, read: seen } = await report();
    assert.deepEqual(brief(changes), ['a: 900 > gone, gone no_longer_cheaper']);
    assert.ok(Math.abs(Date.now() - new Date(changes[0]!.changedAt!).getTime() - 5 * 3_600_000) < 60_000);
    assert.deepEqual(seen, []);
    // Found at another address since: it is the price that has changed.
    await read(id, 'a', 950, 1, { matchId: await match(id, 'a', null, 'https://x.test/new') });
    assert.deepEqual(brief((await report()).changes), ['a: 900 > 950, raised']);
  });

  it('products we do not sell at this site are not in it', async () => {
    const id = await product();
    await read(id, 'a', 1200, 30);
    await read(id, 'a', 900, 2);
    await query('UPDATE products SET delisted_at = now() WHERE id = $1', [id]);
    assert.deepEqual((await report()).changes, []);
  });

  it('newly cheaper than us first, then the biggest change', async () => {
    const [small, big, newly] = [await product(), await product(), await product()];
    for (const [id, before, now] of [[small, 1500, 1450], [big, 2000, 1100], [newly, 1010, 990]] as const) {
      await read(id, 'a', before, 30);
      await read(id, 'a', now, 2);
    }
    assert.deepEqual(brief((await report()).changes), [
      'a: 1010 > 990, cut now_cheaper',
      'a: 2000 > 1100, cut',
      'a: 1500 > 1450, cut',
    ]);
  });

  it('the filters choose what is shown; the tiles count everything the other filters select', async () => {
    const ids = [await product(), await product([[1000, 500], [1010, 3]])];
    for (const id of ids) {
      await read(id, 'a', 1200, 30);
      await read(id, 'a', 1100, 2);
      await read(id, 'b', 1200, 30);
      await read(id, 'b', 1300, 2);
    }
    const everything = await report();
    assert.deepEqual([everything.all, everything.total, everything.counts.cut, everything.counts.raised, everything.counts.ours], [5, 5, 2, 2, 1]);
    const raised = await report({ kind: 'raised' });
    assert.deepEqual([raised.all, raised.total, raised.counts.cut, brief(raised.changes)], [5, 2, 2, ['b: 1200 > 1300, raised', 'b: 1200 > 1300, raised']]);
    const one = await report({ competitor: `${SLUG}a` });
    assert.deepEqual([one.all, one.counts.cut, one.counts.raised, one.counts.ours, one.read.length], [2, 2, 0, 0, 1]);
    assert.equal((await report({ search: `${SKU}${made}` })).all, 3);
    // Nothing found is told apart from nothing changed.
    const other = await report({ brand: 'Another brand' });
    assert.deepEqual([other.all, other.selected], [0, 0]);
    assert.equal((await report({ competitor: 'nobody' })).all, 0);
    // A page at a time, and all of them between the pages.
    const pages = await Promise.all([0, 2, 4].map((offset) => report({ limit: 2, offset })));
    assert.deepEqual(pages.map((page) => page.changes.length), [2, 2, 1]);
    assert.deepEqual(pages.flatMap((page) => page.changes), everything.changes);
  });

  it('a thousand made-up histories agree with working each one out by hand', async () => {
    // A small generator of the same "random" numbers every time.
    let seed = 20261225;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const pick = <T,>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
    // Never within an hour of where a period begins, and never at the same time twice.
    const times = (count: number, days = 100) =>
      [...new Set(Array.from({ length: count }, () => Math.floor(random() * days) * 24 + 1 + Math.floor(random() * 22)))].sort((a, b) => b - a);

    type Reading = { price: number; at: number; inStock: boolean | null };
    type History = { id: number; ours: { price: number; at: number }[]; live: boolean; theirs: Map<string, { readings: Reading[]; goneAt: number | null }> };
    const PRICES = [900, 950, 1000, 1050, 1100];
    const histories: History[] = [];
    const observations: unknown[][] = [];
    for (let index = 0; index < 500; index += 1) {
      const ours = times(1 + Math.floor(random() * 4)).map((at) => ({ price: pick(PRICES), at }));
      const live = random() > 0.1;
      const id = await product(ours.map(({ price, at }) => [price, at]), live);
      const theirs: History['theirs'] = new Map();
      for (const letter of ['a', 'b']) {
        const readings = times(Math.floor(random() * 7)).map((at) => ({ price: pick(PRICES), at, inStock: pick([true, true, null, false]) }));
        if (readings.length === 0) continue;
        const last = readings.at(-1)!.at;
        const goneAt = random() < 0.2 && last > 1 ? Math.floor(random() * (last / 24)) * 24 + 0.5 : null;
        const matchId = await match(id, letter, goneAt);
        for (const reading of readings) observations.push([id, competitors.get(letter), matchId, reading.price, reading.inStock, reading.at]);
        theirs.set(letter, { readings, goneAt });
      }
      histories.push({ id, ours, live, theirs });
    }
    await query(
      `INSERT INTO price_observations (product_id, competitor_id, match_id, price, currency, in_stock, source_url, observed_at)
       SELECT p, c, m, price, 'GBP', stock, 'https://x.test/p', now() - at * interval '1 hour'
         FROM unnest($1::bigint[], $2::bigint[], $3::bigint[], $4::numeric[], $5::boolean[], $6::numeric[]) AS t(p, c, m, price, stock, at)`,
      [0, 1, 2, 3, 4, 5].map((column) => observations.map((row) => row[column])),
    );

    /** The same answer the long way round, from the lists themselves. */
    const byHand = (history: History, days: number): string[] => {
      const since = days * 24;
      const at = <T extends { at: number }>(list: T[]) => list.filter((entry) => entry.at >= since).at(-1) ?? list[0]!;
      const live = history.live ? history.ours.at(-1)!.price : null;
      const then = history.live ? at(history.ours).price : null;
      const lines: string[] = [];
      const ourDoing: string[] = [];
      for (const [letter, { readings, goneAt }] of history.theirs) {
        if (goneAt != null && goneAt >= since) continue;
        const now = goneAt == null ? readings.at(-1)! : null;
        const was = at(readings);
        const beats = (theirs: Reading | null, us: number | null) => theirs != null && us != null && theirs.inStock !== false && theirs.price < us;
        const kinds: string[] = [];
        if (now && now.price < was.price) kinds.push('cut');
        if (now && now.price > was.price) kinds.push('raised');
        if (!now) kinds.push('gone');
        else if (now.inStock === false && was.inStock !== false) kinds.push('out_of_stock');
        else if (now.inStock !== false && was.inStock === false) kinds.push('back_in_stock');
        const turned = beats(now, live) === beats(was, then) ? [] : [beats(now, live) ? 'now_cheaper' : 'no_longer_cheaper'];
        if (kinds.length === 0) {
          ourDoing.push(...turned);
          continue;
        }
        let first = readings.length - 1;
        while (now && first > 0 && readings[first - 1]!.price === now.price && (readings[first - 1]!.inStock === false) === (now.inStock === false)) first -= 1;
        const dated = now ? readings[first]!.at : goneAt!;
        lines.push(`${history.id} ${letter}: ${was.price} > ${now?.price ?? 'gone'}, ${[...kinds, ...turned].join(' ')} @${dated}`);
      }
      if (live != null && live !== then) {
        let first = history.ours.length - 1;
        while (first > 0 && history.ours[first - 1]!.price === live) first -= 1;
        lines.push(`${history.id} us: ${then} > ${live}, ${[...new Set(['ours', ...ourDoing])].join(' ')} @${history.ours[first]!.at}`);
      }
      return lines;
    };

    const standings = new Map((await getComparison({ fasciaCode: fascia.code, brand: BRAND, limit: 10_000 })).rows.map((row) => [row.product.id, row.standing]));
    let compared = 0;
    for (const days of service.PERIODS) {
      const { changes, products, all, counts, read: seen } = await report({ days });
      const hours = (iso: string | null) => Math.round(((Date.now() - new Date(iso!).getTime()) / 3_600_000) * 2) / 2;
      const said = changes.map((change) => `${change.productId} ${brief([change])[0]} @${hours(change.changedAt)}`);
      const expected = histories.flatMap((history) => byHand(history, days));
      assert.deepEqual([...said].sort(), [...expected].sort(), `${days} days`);
      compared += expected.length;
      assert.equal(all, expected.length);
      for (const kind of service.CHANGE_KINDS) {
        assert.equal(counts[kind], expected.filter((line) => line.split(', ')[1]!.split(' ').includes(kind)).length, `${days} days, ${kind}`);
      }
      // Each product stands where All products says it does, and somebody who
      // is said to be cheaper now is.
      for (const row of products) assert.equal(row.standing, standings.get(row.product.id));
      const standing = new Map(products.map((row) => [row.product.id, row.standing]));
      for (const change of changes) if (change.kinds.includes('now_cheaper')) assert.equal(standing.get(change.productId), 'higher');
      // How much was read, for what we have in stock.
      for (const letter of ['a', 'b']) {
        const pairs = histories.filter((history) => history.live).flatMap((history) => history.theirs.get(letter) ?? []).filter((pair) => pair.goneAt == null);
        const again = pairs.filter((pair) => pair.readings.at(-1)!.at < days * 24);
        const row = seen.find((entry) => entry.competitorId === competitors.get(letter))!;
        assert.deepEqual([row.prices, row.read, row.firstRead], [pairs.length, again.length, again.filter((pair) => pair.readings.length === 1).length]);
      }
    }
    assert.ok(compared > 1000, `only ${compared} changes came of it`);
  });

  it('the download says the same, in the same words as the page', async () => {
    const { CHANGE_WORDS, changeWords } = await import('../src/services/changesReport.ts');
    assert.deepEqual(CHANGE_WORDS, PAGE_WORDS);

    const [cut, ours, gone] = [await product(), await product([[1000, 500], [1100, 3]]), await product()];
    await read(ours, 'a', 1050, 50);
    await query(`UPDATE products SET gtin = '0761234567890' WHERE id = $1`, [cut]);
    await read(cut, 'a', 1200, 30);
    await read(cut, 'a', 900, 2, { promo: true });
    await read(ours, 'b', 900, 50);
    await read(gone, 'a', 900, 60, { matchId: await match(gone, 'a', 5) });

    const { default: express } = await import('express');
    const { reportRouter } = await import('../src/routes/report.ts');
    const server = createServer(express().use('/report', reportRouter));
    await new Promise<void>((resolve) => server.listen(0, resolve));
    try {
      const address = `http://127.0.0.1:${(server.address() as { port: number }).port}/report`;
      const response = await fetch(`${address}/changes.xlsx?fascia=${fascia.code}&brand=${BRAND}&days=7`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-disposition') ?? '', /what-changed-.*\.xlsx/);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await response.arrayBuffer());
      const sheet = workbook.worksheets[0]!;
      const rows = (sheet.getSheetValues() as unknown[][]).slice(1).map((row) => row.slice(1));
      const column = (name: string) => rows[0]!.indexOf(name);
      const cells = (name: string) => rows.slice(1).map((row) => row[column(name)] ?? null);
      assert.deepEqual(cells('Whose price'), ['Shop A', 'Ours', 'Shop A']);
      const words = ['They cut their price, Now cheaper than us', 'We changed our price, Shop A now cheaper than us', 'No longer listed, No longer cheaper than us'];
      assert.deepEqual(cells('What changed'), words);
      const nameOf = (id: number) => (id === competitors.get('a') ? 'Shop A' : 'Shop B');
      const { changes } = await report({ days: 7 });
      for (const say of [changeWords, pageWords]) assert.deepEqual(changes.map((change) => say(change, nameOf).join(', ')), words);
      assert.deepEqual(cells('Price 7 days ago'), [1200, 1000, 900]);
      assert.deepEqual(cells('Price now'), [900, 1100, 'No longer listed']);
      assert.deepEqual(cells('Change (£)'), [-300, 100, null]);
      assert.deepEqual(cells('Change (%)'), [-0.25, 0.1, null]);
      assert.deepEqual(cells('Price before sale'), ['On sale', null, null]);
      assert.deepEqual(cells('Where it stands now'), ["They're cheaper", "They're cheaper", 'Not checked yet']);
      assert.equal(cells('Barcode')[0], '0761234567890');
      const about = new Map((workbook.worksheets[1]!.getSheetValues() as unknown[][]).slice(1).map((row) => [row[1], row[2]]));
      assert.equal(about.get('Report'), 'What changed in the last 7 days');
      assert.equal(about.get('Changes'), '3');

      // And what the page is given, for a filter and a period that do not exist.
      const page = (await (await fetch(`${address}/changes?fascia=${fascia.code}&brand=${BRAND}&days=12&kind=nonsense`)).json()) as {
        days: number;
        total: number;
      };
      assert.deepEqual([page.days, page.total], [1, 3]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
