import { relativeTime, type ChangeKind, type PriceChange, type PriceChanges } from './api';

/**
 * The kinds of change, in words. The Excel download, which the server writes,
 * says the same: priceChanges.test.ts holds the two together.
 */
export const CHANGE_WORDS: Record<ChangeKind, string> = {
  cut: 'They cut their price',
  raised: 'They raised their price',
  now_cheaper: 'Now cheaper than us',
  no_longer_cheaper: 'No longer cheaper than us',
  ours: 'We changed our price',
  out_of_stock: 'Now out of stock',
  back_in_stock: 'Back in stock',
  gone: 'No longer listed',
};

/** What each of them means, in a sentence: the tooltips and the user guide. */
export const CHANGE_HELP: Record<ChangeKind, string> = {
  cut: 'A competitor charges less than it did.',
  raised: 'A competitor charges more than it did.',
  now_cheaper: "A competitor is cheaper than us now and wasn't before, whether its price changed or ours did.",
  no_longer_cheaper: "A competitor was cheaper than us before and isn't now: a price changed, or it sold out.",
  ours: "Our own price at this site isn't what it was.",
  out_of_stock: 'A competitor has sold out of it.',
  back_in_stock: 'A competitor had sold out and has it again.',
  gone: 'A competitor has taken its page for it down.',
};

/**
 * What there is to say of a change. One of ours may have left a competitor
 * cheaper than us, or no longer so, and then it says which.
 */
export function changeWords(change: Pick<PriceChange, 'kinds' | 'turned'>, nameOf: (id: number) => string | undefined): string[] {
  return change.kinds.map((kind) => {
    const who = change.turned.filter((turn) => turn.kind === kind).map((turn) => nameOf(turn.competitorId));
    const words = CHANGE_WORDS[kind];
    return who.length > 0 ? `${who.join(' and ')} ${words[0]!.toLowerCase()}${words.slice(1)}` : words;
  });
}

/** The periods on offer, in days. */
export const PERIODS = [1, 7, 30, 90];

export const periodWords = (days: number) => (days === 1 ? '24 hours' : `${days} days`);

const count = (value: number) => value.toLocaleString('en-GB');

const listed = (parts: string[]) =>
  parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;

/**
 * How far the page can be relied on, in words: a price nobody has read again
 * may have changed, and one read for the first time has nothing to differ from.
 * And, where there are no changes to list, why not.
 */
export function aboutTheReading({ days, read, competitors }: Pick<PriceChanges, 'days' | 'read' | 'competitors'>): {
  line: string;
  empty: { title: string; body: string };
} {
  const sum = (of: (row: PriceChanges['read'][number]) => number) => read.reduce((total, row) => total + of(row), 0);
  const first = sum((row) => row.firstRead);
  const compared = sum((row) => row.read) - first;
  const period = `the last ${periodWords(days)}`;

  if (read.length === 0) {
    return {
      line: 'There are no competitor prices to compare yet.',
      empty: {
        title: 'No competitor prices yet',
        body: 'There are none for these products. Once a page has been read twice, whatever changed in between is listed here.',
      },
    };
  }

  if (compared + first === 0) {
    const last = read.map((row) => row.lastReadAt).sort().at(-1)!;
    return {
      line: `No competitor prices have been read in ${period}. The last was read ${relativeTime(last)}.`,
      empty: {
        title: `Nothing has been read in ${period}`,
        body: `The last competitor price was read ${relativeTime(last)}. Choose a longer period, or run a check from All products.`,
      },
    };
  }

  const notRead = read
    .filter((row) => row.read < row.prices)
    .map((row) => `${count(row.prices - row.read)} at ${competitors.find((entry) => entry.id === row.competitorId)?.name}`);
  const sentences = [
    compared === 0
      ? `All ${count(first)} competitor prices read in ${period} were read for the first time, so there is nothing to compare them with yet.`
      : compared === 1
        ? `Compares the one competitor price read in ${period} with what it was before.`
        : `Compares the ${count(compared)} competitor prices read in ${period} with what they were before.`,
    compared > 0 && first > 0
      ? first === 1
        ? 'One more was read for the first time, so there is nothing to compare it with.'
        : `Another ${count(first)} were read for the first time, so there is nothing to compare them with.`
      : '',
    notRead.length > 0 ? `Not read in that time, so not known: ${listed(notRead)}.` : '',
  ];
  return {
    line: sentences.filter(Boolean).join(' '),
    empty:
      compared === 0
        ? {
            title: 'Nothing to compare with yet',
            body: 'Every price was read for the first time. Whatever changes by the next check is listed here.',
          }
        : { title: 'Nothing has changed', body: `Every price read in ${period} is what it was before.` },
  };
}
