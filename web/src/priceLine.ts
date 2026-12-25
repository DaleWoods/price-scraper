import type { ComparisonRow, LookupCompetitor, LookupResult, LookupStanding, WatchedCompetitor } from './api';
import { STANDING_ORDER } from './standing';

/**
 * One product and every competitor's answer for it, ready to show.
 *
 * All products and a checked list come from different requests and used to be
 * drawn by different code, which is how the same product came to read two ways.
 * Both are turned into this, and one table draws it.
 */
export interface PriceLine {
  id: number;
  sku: string;
  brand: string;
  name: string;
  imageUrl: string | null;
  /** Our own page for it, and which of our sites that is. */
  url: string | null;
  siteName: string | null;
  ours: OurOffer;
  standing: LookupStanding;
  /** The cheapest competitor with it in stock, and our price minus theirs. */
  cheapest: { name: string; deltaAbs: number | null; deltaPct: number | null } | null;
  /** By competitor slug. */
  theirs: Map<string, TheirOffer>;
}

export interface OurOffer {
  price: number | null;
  wasPrice: number | null;
  onSale: boolean;
  inStock: boolean | null;
  leadText: string | null;
  leadDays: number | null;
}

export interface TheirOffer extends OurOffer {
  /** 'priced', or why there is no price. */
  state: 'priced' | 'listed' | 'not_sold' | 'checking' | 'could_not_check' | 'not_checked';
  url: string | null;
  /** When their page was read. */
  seenAt: string | null;
  /** What went wrong, when something did. */
  note: string | null;
}

const NOTHING: Omit<TheirOffer, 'state'> = {
  price: null,
  wasPrice: null,
  onSale: false,
  inStock: null,
  leadText: null,
  leadDays: null,
  url: null,
  seenAt: null,
  note: null,
};

export function lineFromRow(row: ComparisonRow, competitors: WatchedCompetitor[], siteName: string | null): PriceLine {
  const { product } = row;
  const priced = new Map(row.competitors.map((entry) => [entry.competitorId, entry]));
  const listed = new Map(row.listedNoPrice.map((page) => [page.competitorId, page.url]));
  return {
    id: product.id,
    sku: product.internal_sku,
    brand: product.brand,
    name: product.product_name,
    imageUrl: product.image_url ?? null,
    url: product.our_product_url,
    siteName,
    ours: {
      price: product.our_price ?? product.our_out_of_stock_price ?? null,
      wasPrice: product.our_was_price ?? null,
      onSale: product.our_on_sale === true,
      inStock: product.our_in_stock ?? null,
      leadText: product.our_lead_text ?? null,
      leadDays: product.our_lead_days ?? null,
    },
    standing: row.standing,
    cheapest: row.bestCompetitorName
      ? { name: row.bestCompetitorName, deltaAbs: row.deltaAbs, deltaPct: row.deltaPct }
      : null,
    theirs: new Map(
      competitors.map(({ id, slug }): [string, TheirOffer] => {
        const entry = priced.get(id);
        if (entry && entry.price != null) {
          return [
            slug,
            {
              state: 'priced',
              price: entry.price,
              wasPrice: entry.wasPrice,
              onSale: entry.promo,
              inStock: entry.inStock,
              leadText: entry.leadText,
              leadDays: entry.leadDays,
              url: entry.sourceUrl,
              seenAt: entry.observedAt,
              note: null,
            },
          ];
        }
        const listing = listed.get(id);
        if (listing) return [slug, { ...NOTHING, state: 'listed', url: listing }];
        if (row.lookedFor.includes(id)) return [slug, { ...NOTHING, state: 'not_sold' }];
        const failure = row.couldNotCheck.find((entry) => entry.competitorId === id);
        return [
          slug,
          failure
            ? { ...NOTHING, state: 'could_not_check', note: failure.reason }
            : { ...NOTHING, state: 'not_checked' },
        ];
      }),
    ),
  };
}

/** What a competitor's answer to a check amounts to. */
export function offerFromLookup(entry: LookupCompetitor): TheirOffer {
  const state = ((): TheirOffer['state'] => {
    switch (entry.status) {
      case 'found':
        return entry.price != null ? 'priced' : 'listed';
      case 'checking':
      case 'not_checked':
        return entry.status;
      case 'blocked':
      case 'error':
        // There is a page for it, so they do list it; its price could not be read.
        return entry.url ? 'listed' : 'could_not_check';
      default:
        return 'not_sold';
    }
  })();
  return {
    state,
    price: state === 'priced' ? entry.price : null,
    wasPrice: entry.wasPrice,
    onSale: entry.onSale,
    inStock: entry.inStock,
    leadText: entry.leadText ?? null,
    leadDays: entry.leadDays ?? null,
    url: entry.url,
    seenAt: entry.seenAt,
    note: entry.note,
  };
}

export function lineFromLookup(result: LookupResult): PriceLine {
  const { product, cheapest } = result;
  return {
    id: product.id,
    sku: product.sku,
    brand: product.brand,
    name: product.name,
    imageUrl: product.imageUrl,
    url: product.url,
    siteName: product.siteName,
    ours: {
      price: product.price,
      wasPrice: product.wasPrice,
      onSale: product.onSale === true || product.wasPrice != null,
      inStock: product.inStock ?? null,
      leadText: product.leadText ?? null,
      leadDays: product.leadDays ?? null,
    },
    standing: result.standing,
    cheapest: cheapest && { name: cheapest.name, deltaAbs: cheapest.deltaAbs, deltaPct: cheapest.deltaPct },
    theirs: new Map(result.competitors.map((entry) => [entry.slug, offerFromLookup(entry)])),
  };
}

/** How many lines are in each state. */
export function countStandings(lines: PriceLine[]): Partial<Record<LookupStanding, number>> {
  const counts: Partial<Record<LookupStanding, number>> = {};
  for (const line of lines) counts[line.standing] = (counts[line.standing] ?? 0) + 1;
  return counts;
}

/** The order All products is in: whoever is cheaper than us first, the widest gap at the top. */
export function byGap(a: PriceLine, b: PriceLine): number {
  return (
    STANDING_ORDER.indexOf(a.standing) - STANDING_ORDER.indexOf(b.standing) ||
    Math.abs(b.cheapest?.deltaPct ?? 0) - Math.abs(a.cheapest?.deltaPct ?? 0)
  );
}

/**
 * Whether a competitor's price is below ours, above it or the same — for the
 * colours. Null when there is nothing to compare: a price nobody can pay today,
 * theirs or ours, is shown but is neither cheaper nor dearer.
 */
export function against(theirs: Pick<TheirOffer, 'price' | 'inStock'>, ours: Pick<OurOffer, 'price' | 'inStock'>) {
  if (theirs.price == null || ours.price == null || ours.price <= 0) return null;
  if (theirs.inStock === false || ours.inStock === false) return null;
  const diff = Math.round((theirs.price - ours.price) * 100) / 100;
  const pct = (diff / ours.price) * 100;
  if (Math.abs(diff) < 0.01) return { tone: 'equal' as const, diff: 0, pct: 0 };
  return { tone: diff < 0 ? ('higher' as const) : ('lower' as const), diff, pct };
}
