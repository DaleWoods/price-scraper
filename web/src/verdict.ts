import { formatMoney, type LookupResult } from './api';
import { offerFromLookup, type TheirOffer } from './priceLine';

/** The sentence at the top of a result: where we stand, and against whom. */
export interface Verdict {
  tone: 'higher' | 'equal' | 'lower' | 'neutral';
  lead: string;
  text: string;
}

/** "Beaverbrooks", "Beaverbrooks and Fraser Hart", "Beaverbrooks, Ernest Jones and Fraser Hart". */
function together(names: string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

const sentences = (parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' ');

/**
 * What a check came to, in words. Null while it is too early to say.
 *
 * A competitor that has not answered is named as one that has not: "nobody else
 * sells it" may only be said of those that were looked at.
 */
export function verdictOn(result: LookupResult): Verdict | null {
  const { standing, cheapest, competitors } = result;
  if (standing === 'checking') return null;

  const inState = (state: TheirOffer['state']) =>
    competitors.filter((row) => offerFromLookup(row).state === state).map((row) => row.name);
  const checking = inState('checking');
  const failed = inState('could_not_check');
  const notLookedAt = inState('not_checked');
  const withoutPrice = inState('listed');
  const without = inState('not_sold');

  const open = sentences([
    withoutPrice.length > 0 &&
      standing !== 'listed' &&
      `${together(withoutPrice)} ${withoutPrice.length === 1 ? 'lists' : 'list'} it, but we couldn't read the price.`,
    checking.length > 0 && `Still checking ${together(checking)}.`,
    failed.length > 0 && `${together(failed)} couldn't be checked, so we can't say whether they sell it.`,
    notLookedAt.length > 0 &&
      `${together(notLookedAt)} ${notLookedAt.length === 1 ? "hasn't" : "haven't"} been checked yet: press Check again.`,
  ]);
  const everybodyAnswered = open === '';

  const found = competitors.filter((row) => row.status === 'found' && row.price != null);
  const ours = result.product.price;
  const cheaper = found.filter((row) => ours != null && row.price! < ours - 0.005);
  const below = cheaper.filter((row) => row.inStock !== false);
  // Cheaper and out of stock: worth knowing, but nobody can buy it there today.
  const out = cheaper.filter((row) => row.inStock === false).map((row) => row.name);
  const alsoOut =
    out.length > 0 && `${together(out)} ${out.length === 1 ? 'is' : 'are'} cheaper than us but out of stock.`;

  if (cheapest && (standing === 'higher' || standing === 'equal' || standing === 'lower')) {
    const gap = `${formatMoney(Math.abs(cheapest.deltaAbs ?? 0))} cheaper than`;
    const share = `(${Math.abs(cheapest.deltaPct ?? 0).toFixed(1)}%)`;
    if (standing === 'higher') {
      const onSale = found.some((row) => row.slug === cheapest.slug && row.onSale);
      return {
        tone: 'higher',
        lead: `${cheapest.name} is ${gap} us ${share}`,
        text: sentences([
          found.length > 1
            ? `${below.length} of ${found.length} competitors selling it ${below.length === 1 ? 'charges' : 'charge'} less than us.`
            : everybodyAnswered && 'No other competitor has a price for it.',
          onSale && `${cheapest.name} has it on sale.`,
          alsoOut,
          open,
        ]),
      };
    }
    if (standing === 'equal') {
      return {
        tone: 'equal',
        lead: `Same price as ${cheapest.name}`,
        text: sentences([
          everybodyAnswered
            ? 'Nobody with it in stock charges less.'
            : 'Of the prices we could read, none that is in stock is lower.',
          alsoOut,
          open,
        ]),
      };
    }
    return {
      tone: 'lower',
      lead: `We're ${gap} ${everybodyAnswered ? 'anyone else' : 'every price we could read'} ${share}`,
      text: sentences([
        `The next cheapest with it in stock is ${cheapest.name}, at ${formatMoney(cheapest.price)}.`,
        alsoOut,
        open,
      ]),
    };
  }

  const neutral = (lead: string, ...parts: (string | false | undefined)[]): Verdict => ({
    tone: 'neutral',
    lead,
    text: sentences(parts),
  });
  const elsewhere =
    cheapest && `The cheapest competitor with it in stock is ${cheapest.name}, at ${formatMoney(cheapest.price)}.`;
  const notThere = without.length > 0 && `${together(without)} ${without.length === 1 ? "doesn't" : "don't"} sell it.`;

  switch (standing) {
    case 'unavailable':
      return neutral('Every competitor we found it at is out of stock', 'Their prices are shown below.', open);
    case 'listed':
      return neutral(
        "A competitor lists it, but we couldn't read their price",
        'The page is linked below, so the price can be seen there.',
        open,
      );
    case 'ours_out_of_stock':
      return neutral("We're out of stock", 'There is no live price of ours to compare.', elsewhere ?? undefined, open);
    case 'no_price':
      return neutral('We have no price for it', 'There is nothing to compare with.', elsewhere ?? undefined, open);
    case 'not_sold':
      return neutral(
        'No competitor sells this exact product',
        "Nothing they list has the same barcode or manufacturer's reference.",
      );
    case 'could_not_check':
      return neutral("We couldn't check every competitor", open, notThere);
    default:
      return without.length > 0
        ? neutral('Not checked at every competitor yet', open, notThere)
        : neutral('Not checked yet', 'Press Check again to look at every competitor.');
  }
}
