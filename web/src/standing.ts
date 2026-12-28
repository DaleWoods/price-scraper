import type { LookupStanding } from './api';

/**
 * Where a product stands, in words.
 *
 * Every page says it this way, and so does the Excel download, which is written
 * by the server: priceReport.test.ts holds the two to the same words. They are
 * facts. What to do about any of them is not for the app to say.
 */
export const STANDING_WORDS: Record<LookupStanding, string> = {
  higher: "They're cheaper",
  equal: 'Same price',
  lower: "We're cheaper",
  unavailable: 'Out of stock at competitors',
  listed: 'Listed, no price read',
  ours_out_of_stock: 'Out of stock on our site',
  no_price: 'No price in our feed',
  not_sold: 'No competitor sells it',
  not_checked: 'Not checked yet',
  checking: 'Still being checked',
  could_not_check: "Couldn't check every competitor",
};

/** What each of them means, in a sentence: the tooltips and the user guide. */
export const STANDING_HELP: Record<LookupStanding, string> = {
  higher: 'The cheapest competitor with it in stock charges less than we do.',
  equal: 'The cheapest competitor with it in stock charges the same as we do.',
  lower: 'Every competitor with it in stock charges more than we do.',
  unavailable: 'Competitors list it, but all of them are out of stock.',
  listed: 'A competitor lists it, but we could not read a price from their page.',
  ours_out_of_stock: 'We are out of stock, so there is no live price of ours to compare.',
  no_price: 'Our product feed gives no price for it at this site.',
  not_sold: 'Looked for at every competitor. None of them lists the same barcode or reference.',
  not_checked: 'Not looked for at every competitor yet.',
  checking: 'At least one competitor has not answered yet.',
  could_not_check: "We couldn't check at least one competitor, so we can't say whether they sell it.",
};

/** The order things are listed in, wherever they are listed. */
export const STANDING_ORDER: LookupStanding[] = [
  'higher',
  'equal',
  'lower',
  'unavailable',
  'listed',
  'checking',
  'could_not_check',
  'ours_out_of_stock',
  'no_price',
  'not_sold',
  'not_checked',
];

/**
 * Why a table of our products is empty: there are some, but none under the tile
 * pressed; or none match; or this site has none at all.
 */
export function whyEmpty(products: number, filtered: boolean): { title: string; body: string } {
  if (products > 0) return { title: 'None of these', body: 'Choose another tile above to see the rest.' };
  return filtered
    ? {
        title: 'Nothing matches',
        body: 'This site sells nothing that fits your search and filters. Press Clear, or choose another of our sites.',
      }
    : { title: 'No products here', body: 'Collect the feeds on Check prices to load everything this site sells.' };
}
