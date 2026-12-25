import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ReadInPeriod, WatchedCompetitor } from '../src/api.ts';
import { aboutTheReading, CHANGE_HELP, CHANGE_WORDS } from '../src/changes.ts';
import { whyEmpty } from '../src/standing.ts';

/**
 * An empty list of changes is read as "nothing changed". It may only say that
 * where the prices were read again; otherwise it has to say what is missing.
 */
const competitors = ['Shop A', 'Shop B'].map((name, index): WatchedCompetitor => ({ id: index + 1, name, slug: `shop-${index}`, hasLogo: false }));
const lastReadAt = new Date(Date.now() - 3 * 86_400_000).toISOString();
const read = (competitorId: number, prices: number, again: number, firstRead = 0): ReadInPeriod => ({
  competitorId,
  prices,
  read: again,
  firstRead,
  lastReadAt,
});
const about = (rows: ReadInPeriod[], days = 1) => aboutTheReading({ days, read: rows, competitors });

describe('how far the changes can be relied on', () => {
  it('everything read again: only then has nothing changed', () => {
    const { line, empty } = about([read(1, 1200, 1200), read(2, 34, 34)]);
    assert.equal(line, 'Compares the 1,234 competitor prices read in the last 24 hours with what they were before.');
    assert.equal(empty.title, 'Nothing has changed');
    assert.equal(about([read(1, 1, 1)], 7).line, 'Compares the one competitor price read in the last 7 days with what it was before.');
  });

  it('some not read: says how many and where', () => {
    const { line } = about([read(1, 1200, 400), read(2, 34, 30)]);
    assert.equal(
      line,
      'Compares the 430 competitor prices read in the last 24 hours with what they were before. ' +
        'Not read in that time, so not known: 800 at Shop A and 4 at Shop B.',
    );
  });

  it('some read for the first time: nothing to compare those with', () => {
    assert.match(about([read(1, 10, 10, 4)]).line, /^Compares the 6 .* Another 4 were read for the first time, so there is nothing to compare them with\.$/);
    assert.match(about([read(1, 10, 10, 1)]).line, /One more was read for the first time, so there is nothing to compare it with\.$/);
  });

  it('all read for the first time: says so, not that nothing changed', () => {
    const { line, empty } = about([read(1, 10, 10, 10)]);
    assert.match(line, /^All 10 competitor prices read in the last 24 hours were read for the first time/);
    assert.equal(empty.title, 'Nothing to compare with yet');
  });

  it('none read in the period: says when the last one was', () => {
    const { line, empty } = about([read(1, 10, 0)]);
    assert.equal(line, 'No competitor prices have been read in the last 24 hours. The last was read 3d ago.');
    assert.match(empty.body, /3d ago/);
  });

  it('no prices at all', () => assert.equal(about([]).empty.title, 'No competitor prices yet'));

  it('nothing under this tile, nothing that matches, and nothing at all are told apart', () => {
    assert.deepEqual(
      [whyEmpty(12, true), whyEmpty(12, false), whyEmpty(0, true), whyEmpty(0, false)].map(({ title }) => title),
      ['None of these', 'None of these', 'Nothing matches', 'No products here'],
    );
  });

  it('has words and a meaning for every kind', () => assert.deepEqual(Object.keys(CHANGE_WORDS).sort(), Object.keys(CHANGE_HELP).sort()));
});
