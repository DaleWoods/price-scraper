import { query } from '../db/pool.js';
import type { ComparisonRow, Standing } from '../domain/types.js';
import { buildRows, classifyPosition, selectProducts, type Selection, type WatchedCompetitor } from './comparison.js';

/**
 * What changed: every price that is not what it was a day, a week or a month
 * ago, theirs and ours, and who has sold out, restocked or stopped listing
 * something.
 *
 * It sets now beside then, and gives each product one line per competitor,
 * rather than listing every change along the way. A list of changes answered
 * the wrong question over anything longer than a night: a price cut three
 * weeks ago and put back since was still counted under "Now cheaper than us".
 *
 * Which products a site sells, where each one stands and how its prices are
 * shown all come from All products, so the two pages cannot disagree.
 */

/** The periods on offer, in days. */
export const PERIODS = [1, 7, 30, 90];

/** What can be asked for. A line can be several of these at once. */
export const CHANGE_KINDS = [
  'cut',
  'raised',
  'now_cheaper',
  'no_longer_cheaper',
  'ours',
  'out_of_stock',
  'back_in_stock',
  'gone',
] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];
type Turn = Extract<ChangeKind, 'now_cheaper' | 'no_longer_cheaper'>;

export interface PriceChange {
  productId: number;
  /** Whose price it is. Null for ours. */
  competitorId: number | null;
  kinds: ChangeKind[];
  /** What it was at the start of the period: the last reading before it, or the first since. */
  before: { price: number; onSale: boolean; inStock: boolean | null; seenAt: string | null };
  /** What it is now. Null where they have stopped listing it. */
  price: number | null;
  /** Now minus before: a minus is a price cut. */
  deltaAbs: number | null;
  deltaPct: number | null;
  /** When it was first seen as it is now. */
  changedAt: string | null;
  /** For a change of ours: who it left cheaper than us, and who no longer is. */
  turned: { competitorId: number; kind: Turn }[];
}

/** How much of what one competitor charges was read again in the period. */
export interface ReadInPeriod {
  competitorId: number;
  /** Prices of theirs for the products selected. */
  prices: number;
  /** Of those, read in the period: the only ones a change can have been seen in. */
  read: number;
  /** Of those, read for the first time ever, so with nothing to compare them with. */
  firstRead: number;
  lastReadAt: string;
}

export interface ChangeFilters {
  fasciaCode?: string | null;
  days?: number;
  brand?: string | null;
  search?: string | null;
  /** Only this competitor's, by slug. */
  competitor?: string | null;
  kind?: ChangeKind | null;
}

export interface PriceChanges {
  days: number;
  site: { code: string; name: string } | null;
  competitors: WatchedCompetitor[];
  /** One page of the changes, and the products they are for. */
  changes: PriceChange[];
  products: ComparisonRow[];
  /** How many changes there are of the kind asked for, and of every kind. */
  total: number;
  all: number;
  counts: Record<ChangeKind, number>;
  /** How many of our products the filters select, changed or not. */
  selected: number;
  read: ReadInPeriod[];
}

/** One of our products and what one competitor charges for it, then and now. */
interface PairRow {
  product_id: number;
  standing: Standing;
  brand: string;
  product_name: string;
  our_price: number | null;
  our_price_then: number | null;
  competitor_id: number | null;
  price: number | null;
  in_stock: boolean | null;
  gone_at: string | null;
  then_price: number | null;
  then_promo: boolean | null;
  then_in_stock: boolean | null;
  then_observed_at: string | null;
}

/** A change, with what is needed to put it in order and to date it. */
type Found = PriceChange & { standing: Standing; brand: string; name: string; soldOut: boolean };

/**
 * Every pair where either side is not what it was, and how much was read.
 *
 * Only what has been read in the period is looked up in the history, a pair at
 * a time through the index: a period of a night does not cost the reading of a
 * year of prices.
 */
async function loadPairs(
  selection: Selection,
  days: number,
): Promise<{ selected: number; pairs: PairRow[]; read: ReadInPeriod[] }> {
  const since = `now() - make_interval(days => $${selection.params.length + 1}::int)`;
  // The last reading before the period, or failing that the first one in it.
  const before = (pair: string, only = 'TRUE') => `
    LEFT JOIN LATERAL (
      SELECT o.id, o.price, o.promo, o.in_stock, o.observed_at FROM competitor_prices o
       WHERE ${only} AND o.product_id = ${pair}.product_id AND o.competitor_id = ${pair}.competitor_id
         AND o.observed_at <= ${since}
       ORDER BY o.observed_at DESC, o.id DESC LIMIT 1
    ) earlier ON TRUE
    LEFT JOIN LATERAL (
      SELECT o.id, o.price, o.promo, o.in_stock, o.observed_at FROM competitor_prices o
       WHERE earlier.id IS NULL AND ${only}
         AND o.product_id = ${pair}.product_id AND o.competitor_id = ${pair}.competitor_id
         AND o.observed_at > ${since}
       ORDER BY o.observed_at, o.id LIMIT 1
    ) first ON TRUE`;
  const then = (column: string) => `CASE WHEN earlier.id IS NULL THEN first.${column} ELSE earlier.${column} END AS then_${column}`;

  const { rows } = await query<{
    selected: number;
    pairs: PairRow[] | null;
    read: { competitor_id: number; prices: number; read: number; first_read: number; last_read_at: string }[] | null;
  }>(
    `WITH selected AS MATERIALIZED (${selection.sql}),
     -- Our price is only looked up where it has changed since.
     first_change AS (
       SELECT DISTINCT ON (h.product_id) h.product_id, h.previous_price, h.price
         FROM fascia_price_history h
        WHERE h.fascia_id = $1 AND h.recorded_at > ${since}
        ORDER BY h.product_id, h.recorded_at, h.id
     ),
     ours AS (
       SELECT s.id, s.standing, s.brand, s.product_name, live.price,
              CASE WHEN f.product_id IS NULL THEN live.price
                   WHEN f.previous_price IS NOT NULL THEN f.previous_price
                   -- The first record of it, or it is back after being out of
                   -- stock: the last price held before the period, if any.
                   ELSE COALESCE((SELECT h.price FROM fascia_price_history h
                                   WHERE h.product_id = s.id AND h.fascia_id = $1
                                     AND h.recorded_at <= ${since} AND h.price IS NOT NULL
                                   ORDER BY h.recorded_at DESC, h.id DESC LIMIT 1), f.price)
              END AS price_then
         FROM selected s
         LEFT JOIN our_live_prices live ON live.product_id = s.id AND live.fascia_id = $1
         LEFT JOIN first_change f ON f.product_id = s.id
     ),
     current AS MATERIALIZED (
       SELECT s.standing, c.product_id, c.competitor_id, c.id, c.price, c.in_stock, c.observed_at,
              ${['id', 'price', 'promo', 'in_stock', 'observed_at'].map(then).join(', ')}
         FROM selected s
         JOIN current_competitor_prices c ON c.product_id = s.id
         -- Not read in the period: as far as anybody knows, nothing changed.
         ${before('c', `c.observed_at > ${since}`)}
     ),
     theirs AS (
       SELECT product_id, competitor_id, price, in_stock, NULL::timestamptz AS gone_at,
              COALESCE(then_price, price) AS then_price, then_promo,
              CASE WHEN then_id IS NULL THEN in_stock ELSE then_in_stock END AS then_in_stock,
              COALESCE(then_observed_at, observed_at) AS then_observed_at
         FROM current
       UNION ALL
       -- Taken down in the period, and not found at another address.
       SELECT m.product_id, m.competitor_id, NULL, NULL, m.gone_at,
              ${['price', 'promo', 'in_stock', 'observed_at'].map(then).join(', ')}
         FROM (SELECT DISTINCT ON (g.product_id, g.competitor_id) g.product_id, g.competitor_id, g.gone_at
                 FROM product_matches g JOIN competitors c ON c.id = g.competitor_id AND c.enabled
                WHERE g.status = 'gone' AND g.gone_at > ${since}
                ORDER BY g.product_id, g.competitor_id, g.gone_at DESC) m
         JOIN selected s ON s.id = m.product_id
         ${before('m')}
        WHERE NOT EXISTS (SELECT 1 FROM product_matches again
                           WHERE again.product_id = m.product_id AND again.competitor_id = m.competitor_id
                             AND again.status = 'confirmed' AND again.flagged_at IS NULL)
     )
     SELECT
       (SELECT count(*)::int FROM selected) AS selected,
       (SELECT json_agg(changed) FROM (
          SELECT o.id AS product_id, o.standing, o.brand, o.product_name,
                 o.price AS our_price, o.price_then AS our_price_then,
                 t.competitor_id, t.price, t.in_stock, t.gone_at,
                 t.then_price, t.then_promo, t.then_in_stock, t.then_observed_at
            FROM ours o
            LEFT JOIN theirs t ON t.product_id = o.id
           WHERE o.price <> o.price_then
              OR t.gone_at IS NOT NULL
              OR t.price <> t.then_price
              OR (t.in_stock IS FALSE) <> (t.then_in_stock IS FALSE)
        ) changed) AS pairs,
       (SELECT json_agg(counted) FROM (
          SELECT competitor_id, count(*) AS prices,
                 count(*) FILTER (WHERE then_id IS NOT NULL) AS read,
                 count(*) FILTER (WHERE then_id = id) AS first_read,
                 max(observed_at) AS last_read_at
            FROM current
           -- A check leaves out what we have none of, so its prices grow old.
           WHERE standing <> 'ours_out_of_stock'
           GROUP BY competitor_id
        ) counted) AS read`,
    [...selection.params, days],
  );

  return {
    selected: rows[0]?.selected ?? 0,
    pairs: rows[0]?.pairs ?? [],
    read: (rows[0]?.read ?? []).map((row) => ({
      competitorId: Number(row.competitor_id),
      prices: row.prices,
      read: row.read,
      firstRead: row.first_read,
      lastReadAt: new Date(row.last_read_at).toISOString(),
    })),
  };
}

/** Whether they are cheaper than us: a price nobody can pay today is not. */
const cheaper = (theirs: number | null, inStock: boolean | null, ours: number | null) =>
  theirs != null && ours != null && inStock !== false && classifyPosition(ours, theirs) === 'higher';

const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;
const iso = (at: string | null) => at && new Date(at).toISOString();

function difference(now: number | null, before: number) {
  if (now == null) return { deltaAbs: null, deltaPct: null };
  const deltaAbs = round(now - before, 2);
  return { deltaAbs, deltaPct: before > 0 ? round((deltaAbs / before) * 100, 1) : null };
}

/** One product's pairs, as the lines there are to say about it. */
function changesTo(pairs: PairRow[]): Found[] {
  const { product_id: productId, standing, brand, product_name: name, our_price: ours, our_price_then: oursThen } = pairs[0]!;
  const product = { productId: Number(productId), standing, brand, name, changedAt: null };
  const found: Found[] = [];
  // Who came to be cheaper than us, or stopped being, without doing anything:
  // then it was us, and it is said of our own change.
  const ourDoing: PriceChange['turned'] = [];

  for (const pair of pairs) {
    if (pair.competitor_id == null || pair.then_price == null) continue;
    const gone = pair.gone_at != null;
    const kinds: ChangeKind[] = [];
    if (pair.price != null && pair.price < pair.then_price) kinds.push('cut');
    if (pair.price != null && pair.price > pair.then_price) kinds.push('raised');
    if (gone) kinds.push('gone');
    else if (pair.in_stock === false && pair.then_in_stock !== false) kinds.push('out_of_stock');
    else if (pair.in_stock !== false && pair.then_in_stock === false) kinds.push('back_in_stock');

    const now = cheaper(pair.price, pair.in_stock, ours);
    const then = cheaper(pair.then_price, pair.then_in_stock, oursThen);
    const turned: Turn[] = ours == null || oursThen == null || now === then ? [] : [now ? 'now_cheaper' : 'no_longer_cheaper'];
    if (kinds.length === 0) {
      ourDoing.push(...turned.map((kind) => ({ competitorId: Number(pair.competitor_id), kind })));
      continue;
    }
    found.push({
      ...product,
      competitorId: Number(pair.competitor_id),
      kinds: [...kinds, ...turned],
      before: {
        price: pair.then_price,
        onSale: pair.then_promo === true,
        inStock: pair.then_in_stock,
        seenAt: iso(pair.then_observed_at),
      },
      price: pair.price,
      ...difference(pair.price, pair.then_price),
      changedAt: iso(pair.gone_at),
      turned: [],
      soldOut: pair.in_stock === false,
    });
  }

  if (ours != null && oursThen != null && ours !== oursThen) {
    found.push({
      ...product,
      competitorId: null,
      kinds: ['ours', ...new Set(ourDoing.map((turn) => turn.kind))],
      before: { price: oursThen, onSale: false, inStock: null, seenAt: null },
      price: ours,
      ...difference(ours, oursThen),
      turned: ourDoing,
      soldOut: false,
    });
  }
  return found;
}

/** Whoever has become cheaper than us first; then the biggest change; then by name. */
function inOrder(a: Found, b: Found): number {
  const newly = (change: Found) => (change.kinds.includes('now_cheaper') ? 0 : 1);
  return (
    newly(a) - newly(b) ||
    Math.abs(b.deltaPct ?? 0) - Math.abs(a.deltaPct ?? 0) ||
    a.brand.localeCompare(b.brand) ||
    a.name.localeCompare(b.name) ||
    a.productId - b.productId ||
    (a.competitorId ?? 0) - (b.competitorId ?? 0)
  );
}

async function findChanges(filters: ChangeFilters) {
  const days = PERIODS.includes(filters.days ?? 0) ? filters.days! : PERIODS[0]!;
  const selection = await selectProducts({
    fasciaCode: filters.fasciaCode,
    brand: filters.brand,
    search: filters.search,
  });
  const { selected, pairs, read } = await loadPairs(selection, days);

  const only = filters.competitor
    ? (selection.competitors.find((competitor) => competitor.slug === filters.competitor)?.id ?? -1)
    : null;

  const byProduct = new Map<number, PairRow[]>();
  for (const pair of pairs) {
    const held = byProduct.get(pair.product_id);
    if (held) held.push(pair);
    else byProduct.set(pair.product_id, [pair]);
  }
  const everything = [...byProduct.values()]
    .flatMap(changesTo)
    .filter((change) => only == null || change.competitorId === only)
    .sort(inOrder);

  const counts = Object.fromEntries(CHANGE_KINDS.map((kind) => [kind, 0])) as Record<ChangeKind, number>;
  for (const change of everything) for (const kind of change.kinds) counts[kind] += 1;

  return {
    days,
    selection,
    all: everything.length,
    counts,
    selected,
    changes: filters.kind ? everything.filter((change) => change.kinds.includes(filters.kind!)) : everything,
    read: read.filter((row) => only == null || row.competitorId === only),
  };
}

/**
 * When each was first seen as it is now: the first reading after the last that
 * was any different. Asked only of the changes about to be shown.
 */
async function withDates(changes: Found[], fasciaId: number | null): Promise<PriceChange[]> {
  if (changes.length === 0) return [];
  const { rows } = await query<{ place: number; changed_at: string | null }>(
    `SELECT t.place,
            CASE WHEN t.competitor_id IS NULL THEN
              (SELECT min(h.recorded_at) FROM fascia_price_history h
                WHERE h.product_id = t.product_id AND h.fascia_id = $5
                  AND h.recorded_at > COALESCE(
                    (SELECT d.recorded_at FROM fascia_price_history d
                      WHERE d.product_id = t.product_id AND d.fascia_id = $5 AND d.price IS DISTINCT FROM t.price
                      ORDER BY d.recorded_at DESC LIMIT 1), '-infinity'))
            ELSE
              (SELECT min(o.observed_at) FROM competitor_prices o
                WHERE o.product_id = t.product_id AND o.competitor_id = t.competitor_id
                  AND o.observed_at > COALESCE(
                    (SELECT d.observed_at FROM competitor_prices d
                      WHERE d.product_id = t.product_id AND d.competitor_id = t.competitor_id
                        AND (d.price <> t.price OR (d.in_stock IS FALSE) <> t.sold_out)
                      ORDER BY d.observed_at DESC LIMIT 1), '-infinity'))
            END AS changed_at
       FROM unnest($1::bigint[], $2::bigint[], $3::numeric[], $4::boolean[])
            WITH ORDINALITY AS t(product_id, competitor_id, price, sold_out, place)`,
    [
      changes.map((change) => change.productId),
      changes.map((change) => change.competitorId),
      changes.map((change) => change.price),
      changes.map((change) => change.soldOut),
      fasciaId,
    ],
  );
  const dates = new Map(rows.map((row) => [Number(row.place), row.changed_at]));
  return changes.map(({ standing: _standing, brand: _brand, name: _name, soldOut: _soldOut, ...change }, index) => ({
    ...change,
    changedAt: change.changedAt ?? iso(dates.get(index + 1) ?? null),
  }));
}

/** The products some changes are for, each once, as All products shows them. */
function productsOf(changes: Found[], fasciaId: number | null, withSpecs: boolean): Promise<ComparisonRow[]> {
  const wanted = new Map(changes.map(({ productId, standing }) => [productId, { id: productId, standing }]));
  return buildRows([...wanted.values()], fasciaId, withSpecs);
}

export async function getPriceChanges(filters: ChangeFilters & { limit?: number; offset?: number }): Promise<PriceChanges> {
  const { selection, changes, ...rest } = await findChanges(filters);
  const from = Math.max(filters.offset ?? 0, 0);
  const page = changes.slice(from, from + Math.max(filters.limit ?? 100, 1));
  const fasciaId = selection.fascia?.id ?? null;
  const [dated, products] = await Promise.all([withDates(page, fasciaId), productsOf(page, fasciaId, true)]);
  return {
    ...rest,
    site: selection.fascia && { code: selection.fascia.code, name: selection.fascia.name },
    competitors: selection.competitors,
    changes: dated,
    products,
    total: changes.length,
  };
}

/** How many are loaded at a time for a download. */
const DOWNLOAD_CHUNK = 500;

/** Every change the filters select, for a download, a few hundred at a time. */
export async function downloadPriceChanges(filters: ChangeFilters): Promise<{
  days: number;
  siteName: string | null;
  competitors: WatchedCompetitor[];
  total: number;
  read: ReadInPeriod[];
  rows: AsyncGenerator<{ change: PriceChange; row: ComparisonRow }>;
}> {
  const { selection, changes, days, read } = await findChanges(filters);
  const fasciaId = selection.fascia?.id ?? null;

  async function* rows() {
    for (let from = 0; from < changes.length; from += DOWNLOAD_CHUNK) {
      const chunk = changes.slice(from, from + DOWNLOAD_CHUNK);
      const [dated, products] = await Promise.all([withDates(chunk, fasciaId), productsOf(chunk, fasciaId, false)]);
      const byId = new Map(products.map((row) => [Number(row.product.id), row]));
      for (const change of dated) {
        const row = byId.get(change.productId);
        if (row) yield { change, row };
      }
    }
  }
  return {
    days,
    siteName: selection.fascia?.name ?? null,
    competitors: selection.competitors,
    total: changes.length,
    read,
    rows: rows(),
  };
}
