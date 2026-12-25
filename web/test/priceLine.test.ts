import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ComparisonRow, LookupCompetitor, LookupResult, RowCompetitorPrice } from '../src/api.ts';
import { against, byGap, countStandings, lineFromLookup, lineFromRow, type PriceLine } from '../src/priceLine.ts';

/**
 * All products and a checked list are two requests drawn by one table. What
 * matters is that the same product reads the same way in both.
 */

const shops = [
  { id: 1, slug: 'bb', name: 'Beaverbrooks', hasLogo: true },
  { id: 2, slug: 'ej', name: 'Ernest Jones', hasLogo: true },
  { id: 3, slug: 'fh', name: 'Fraser Hart', hasLogo: true },
];

const price = (over: Partial<RowCompetitorPrice>): RowCompetitorPrice => ({
  competitorId: 1,
  competitorName: 'Beaverbrooks',
  price: 5040,
  wasPrice: null,
  promo: false,
  inStock: true,
  leadText: null,
  leadDays: null,
  position: 'higher',
  basis: 'like_for_like',
  deltaAbs: 560,
  deltaPct: 10,
  observedAt: '2026-12-24T03:00:00Z',
  sourceUrl: 'https://bb.test/p/1',
  ...over,
});

const row = (over: Partial<ComparisonRow> = {}, product: Partial<ComparisonRow['product']> = {}): ComparisonRow => ({
  product: {
    id: 7,
    internal_sku: '17330441',
    brand: 'OMEGA',
    product_name: 'Seamaster Diver 300M 42mm',
    ean_mpn: null,
    our_price: 5600,
    our_was_price: null,
    our_on_sale: false,
    our_in_stock: true,
    our_out_of_stock_price: null,
    our_lead_text: 'Next day',
    our_lead_days: 1,
    currency: 'GBP',
    category: 'Watches',
    our_product_url: 'https://www.goldsmiths.co.uk/p/17330441',
    image_url: null,
    specs: {},
    ...product,
  },
  standing: 'higher',
  bestCompetitorPrice: 5040,
  bestCompetitorId: 1,
  bestCompetitorName: 'Beaverbrooks',
  observedAt: '2026-12-24T03:00:00Z',
  deltaAbs: 560,
  deltaPct: 10,
  competitors: [price({})],
  listedNoPrice: [],
  couldNotCheck: [],
  lookedFor: [],
  ...over,
});

const answer = (slug: string, over: Partial<LookupCompetitor>): LookupCompetitor => ({
  slug,
  name: shops.find((shop) => shop.slug === slug)!.name,
  hasLogo: true,
  status: 'not_found',
  price: null,
  wasPrice: null,
  onSale: false,
  inStock: null,
  leadText: null,
  leadDays: null,
  url: null,
  title: null,
  seenAt: null,
  matchedOn: null,
  note: null,
  ...over,
});

const looked = (competitors: LookupCompetitor[], over: Partial<LookupResult> = {}): LookupResult => ({
  product: {
    id: 7,
    sku: '17330441',
    name: 'Seamaster Diver 300M 42mm',
    brand: 'OMEGA',
    category: 'Watches',
    mpn: null,
    gtin: null,
    url: 'https://www.goldsmiths.co.uk/p/17330441',
    imageUrl: null,
    siteName: 'Goldsmiths',
    inStock: true,
    leadText: 'Next day',
    leadDays: 1,
    price: 5600,
    wasPrice: null,
    onSale: false,
  },
  running: false,
  checkedAt: null,
  competitors,
  standing: 'higher',
  cheapest: { slug: 'bb', name: 'Beaverbrooks', price: 5040, deltaAbs: 560, deltaPct: 10 },
  ...over,
});

describe('one line of the price table', () => {
  it('says why there is no price, competitor by competitor', () => {
    const states = (over: Partial<ComparisonRow>) =>
      [...lineFromRow(row({ competitors: [], ...over }), shops, 'Goldsmiths').theirs.values()].map((offer) => offer.state);
    assert.deepEqual(states({}), ['not_checked', 'not_checked', 'not_checked']);
    assert.deepEqual(
      states({
        listedNoPrice: [{ competitorId: 1, url: 'https://bb.test/p/1' }],
        lookedFor: [1, 2],
        couldNotCheck: [{ competitorId: 3, reason: 'It did not answer.' }],
      }),
      ['listed', 'not_sold', 'could_not_check'],
    );
  });

  it('is the same line whether it comes from All products or from a check', () => {
    const fromRow = lineFromRow(
      row({ listedNoPrice: [{ competitorId: 2, url: 'https://ej.test/p/1' }], lookedFor: [3] }),
      shops,
      'Goldsmiths',
    );
    const fromCheck = lineFromLookup(
      looked([
        answer('bb', { status: 'found', price: 5040, inStock: true, url: 'https://bb.test/p/1', seenAt: '2026-12-24T03:00:00Z' }),
        answer('ej', { status: 'found', url: 'https://ej.test/p/1' }),
        answer('fh', { status: 'not_found' }),
      ]),
    );
    assert.deepEqual(fromCheck, fromRow);
  });

  it('a page that would not open is still a page they have; no page is "couldn\'t check"', () => {
    const { theirs } = lineFromLookup(
      looked([
        answer('bb', { status: 'error', url: 'https://bb.test/p/1' }),
        answer('ej', { status: 'blocked' }),
        answer('fh', { status: 'checking' }),
      ]),
    );
    assert.deepEqual([...theirs.values()].map((offer) => offer.state), ['listed', 'could_not_check', 'checking']);
  });

  it('shows our price when we are out of stock, and says we are', () => {
    const { ours } = lineFromRow(row({}, { our_price: null, our_out_of_stock_price: 5600, our_in_stock: false }), shops, null);
    assert.deepEqual([ours.price, ours.inStock], [5600, false]);
  });
});

describe('the colour of a competitor price', () => {
  const ours = { price: 100, inStock: true };
  it('red where they charge less, green where they charge more, plain where it is the same', () => {
    assert.deepEqual(against({ price: 90, inStock: true }, ours), { tone: 'higher', diff: -10, pct: -10 });
    assert.deepEqual(against({ price: 125, inStock: null }, ours), { tone: 'lower', diff: 25, pct: 25 });
    assert.equal(against({ price: 100, inStock: true }, ours)!.tone, 'equal');
  });

  it('none at all where nobody can buy it, there or here', () => {
    assert.equal(against({ price: 90, inStock: false }, ours), null);
    assert.equal(against({ price: 90, inStock: true }, { price: 100, inStock: false }), null);
    assert.equal(against({ price: null, inStock: true }, ours), null);
    assert.equal(against({ price: 90, inStock: true }, { price: null, inStock: null }), null);
  });
});

describe('a list, widest gap first', () => {
  const line = (standing: PriceLine['standing'], deltaPct: number | null) =>
    lineFromLookup(looked([], { standing, cheapest: deltaPct == null ? null : { slug: 'bb', name: 'Beaverbrooks', price: 1, deltaAbs: deltaPct, deltaPct } }));
  const lines = [line('not_checked', null), line('lower', -30), line('higher', 2), line('equal', 0), line('higher', 15), line('lower', -4)];

  it('starts with whoever is cheaper than us, and ends with what cannot be compared', () => {
    assert.deepEqual(
      [...lines].sort(byGap).map((entry) => [entry.standing, entry.cheapest?.deltaPct ?? null]),
      [['higher', 15], ['higher', 2], ['equal', 0], ['lower', -30], ['lower', -4], ['not_checked', null]],
    );
  });

  it('and the tiles above it add up to the list', () => {
    assert.deepEqual(countStandings(lines), { not_checked: 1, lower: 2, higher: 2, equal: 1 });
  });
});
