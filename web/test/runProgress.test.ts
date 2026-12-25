import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RunProgressCompetitor } from '../src/api.ts';
import { describeProgress, fractionDone } from '../src/runProgress.ts';

/**
 * What each competitor's line says while a check runs, and after. It is read
 * as a statement about their site, so it must not claim what has not happened:
 * a list whose pages had all been read before used to finish with "no product
 * pages could be listed for this site".
 */
const entry = (over: Partial<RunProgressCompetitor>): RunProgressCompetitor => ({
  slug: 'bb',
  name: 'Beaverbrooks',
  stage: 'done',
  pagesRead: 0,
  pagesTotal: 0,
  matched: 0,
  priced: 0,
  pricesChecked: 0,
  pricesTotal: 0,
  note: null,
  readingSince: null,
  ...over,
});

describe('what a competitor\'s progress line says', () => {
  it('when done: how many prices it read, and how many of our products it found for the first time', () => {
    for (const list of [false, true]) {
      assert.equal(describeProgress(entry({ priced: 1240, matched: 12 }), list), 'Done — 1,240 prices read, 12 products newly found');
      assert.equal(describeProgress(entry({ priced: 1 }), list), 'Done — 1 price read');
      assert.equal(describeProgress(entry({}), list), 'Done — no prices read');
      // Found on a page that shows no price: more found than read, and no contradiction.
      assert.equal(describeProgress(entry({ priced: 1, matched: 2 }), list), 'Done — 1 price read, 2 products newly found');
    }
  });

  it('while reading known prices, says how far it has got, and the bar moves', () => {
    const at = (pricesChecked: number) => entry({ stage: 'repricing', pricesChecked, pricesTotal: 200 });
    assert.equal(
      describeProgress(at(50)),
      "Reading today's price of the 200 products already matched — 50 done",
    );
    for (const list of [false, true]) {
      assert.ok(fractionDone(at(50), list) > fractionDone(at(0), list));
      assert.ok(fractionDone(at(200), list) <= fractionDone(entry({ stage: 'reading', pricesChecked: 200, pricesTotal: 200 }), list));
    }
  });

  it('never goes backwards from one stage to the next', () => {
    for (const list of [false, true]) {
      const stages: Partial<RunProgressCompetitor>[] = [
        { stage: 'waiting' },
        { stage: 'repricing', pricesChecked: 0, pricesTotal: 40 },
        { stage: 'repricing', pricesChecked: 40, pricesTotal: 40 },
        { stage: 'reading', pricesChecked: 40, pricesTotal: 40 },
        { stage: 'reading', pricesChecked: 40, pricesTotal: 40, pagesTotal: 10, pagesRead: 0 },
        { stage: 'reading', pricesChecked: 40, pricesTotal: 40, pagesTotal: 10, pagesRead: 10 },
        { stage: 'matching', pricesChecked: 40, pricesTotal: 40, pagesTotal: 10, pagesRead: 10 },
        { stage: 'pricing', pricesChecked: 40, pricesTotal: 40, pagesTotal: 10, pagesRead: 10 },
        { stage: 'done', pricesChecked: 40, pricesTotal: 40, pagesTotal: 10, pagesRead: 10 },
      ];
      const fractions = stages.map((stage) => fractionDone(entry(stage), list));
      for (let index = 1; index < fractions.length; index += 1) {
        assert.ok(fractions[index]! >= fractions[index - 1]!, `${list ? 'list' : 'full'}: ${JSON.stringify(stages[index])} after ${fractions.join(', ')}`);
      }
      assert.equal(fractions.at(-1), 1);
    }
  });
});
