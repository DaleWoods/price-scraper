import type { RunProgressCompetitor } from './api';

/**
 * How far one competitor has got in a check, as a fraction and in words, for
 * the bars on Check prices and All products.
 *
 * Each goes through the same stages: today's price of what is already matched
 * there, then their pages for whatever is not (the long one), then matching.
 * Kept apart from the panel that draws it so the words can be tested: they are
 * read as statements about that competitor's site.
 */

const count = (value: number) => value.toLocaleString('en-GB');

/** The work for one competitor, in pages: known prices to read again, then pages to read. */
export function workOf(entry: RunProgressCompetitor): number {
  return (entry.pricesTotal ?? 0) + entry.pagesTotal;
}

/**
 * How much of a check known prices are taken to be. For a list it is usually
 * most of it, the pages having been read before; for a check of everything the
 * reading is. How many pages there are to read is not known until it begins.
 */
const KNOWN_PRICES = { list: 0.5, full: 0.15 };

/** From 0 to 1, and never less at a later stage than at an earlier one. */
export function fractionDone(entry: RunProgressCompetitor, list = false): number {
  const known = entry.pricesTotal ?? 0;
  const start = 0.02;
  const beforeReading = known > 0 ? KNOWN_PRICES[list ? 'list' : 'full'] : start;
  switch (entry.stage) {
    case 'waiting':
      return 0;
    case 'repricing':
      return known > 0 ? start + (beforeReading - start) * Math.min(1, (entry.pricesChecked ?? 0) / known) : start;
    case 'reading':
    case 'searching':
      return entry.pagesTotal > 0
        ? beforeReading + (0.9 - beforeReading) * Math.min(1, entry.pagesRead / entry.pagesTotal)
        : beforeReading;
    case 'matching':
      return 0.92;
    case 'pricing':
      return 0.96;
    default:
      return 1;
  }
}

/**
 * Seconds this competitor still needs to finish reading, from its own pace so
 * far. Null until it has read enough pages to judge by.
 */
export function secondsLeft(entry: RunProgressCompetitor): number | null {
  if ((entry.stage !== 'reading' && entry.stage !== 'searching') || !entry.readingSince || entry.pagesRead < 5 || entry.pagesTotal <= 0) return null;
  const spent = (Date.now() - new Date(entry.readingSince).getTime()) / 1000;
  return (spent / entry.pagesRead) * Math.max(0, entry.pagesTotal - entry.pagesRead);
}

export function duration(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} sec`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}

export function describeProgress(entry: RunProgressCompetitor, list = false): string {
  const left = secondsLeft(entry);
  const timeLeft = left != null ? ` · about ${duration(left)} left` : '';
  switch (entry.stage) {
    case 'waiting':
      return 'Starting…';
    case 'repricing':
      return (entry.pricesTotal ?? 0) > 0
        ? `Reading today's price of the ${count(entry.pricesTotal ?? 0)} products already matched — ${count(entry.pricesChecked ?? 0)} done`
        : "Reading today's prices…";
    case 'reading':
      if (entry.pagesTotal <= 0) return list ? 'Nothing new to read for these brands…' : 'Finding their product pages…';
      return (
        `${list ? "Reading every page of the list's brands" : 'Reading their range'} — ` +
        `${count(entry.pagesRead)} of ${count(entry.pagesTotal)} pages${timeLeft}`
      );
    case 'searching':
      return `Looking for the list's products — ${count(entry.pagesRead)} of ${count(entry.pagesTotal)}${timeLeft}`;
    case 'matching':
      return 'Matching against our products…';
    case 'pricing':
      return 'Reading the prices still missing…';
    case 'done':
      return (
        `Done — ${entry.priced > 0 ? count(entry.priced) : 'no'} ${entry.priced === 1 ? 'price' : 'prices'} read` +
        (entry.matched > 0 ? `, ${count(entry.matched)} ${entry.matched === 1 ? 'product' : 'products'} newly found` : '')
      );
    case 'failed':
      return 'Stopped before finishing';
  }
}
