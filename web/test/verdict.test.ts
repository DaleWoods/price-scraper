import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LookupCompetitor, LookupResult, LookupStanding } from '../src/api';
import { verdictOn } from '../src/verdict';

const NAMES = { bb: 'Beaverbrooks', ej: 'Ernest Jones', fh: 'Fraser Hart' };

type Answer = Partial<LookupCompetitor> & { status: LookupCompetitor['status'] };
const sells = (price: number, more: Partial<LookupCompetitor> = {}): Answer => ({ status: 'found', price, inStock: true, ...more });
const NOT_SOLD: Answer = { status: 'not_found' };
const CHECKING: Answer = { status: 'checking' };
const SILENT: Answer = { status: 'blocked' };
const NOT_LOOKED_AT: Answer = { status: 'not_checked' };
const NO_PRICE_READ: Answer = { status: 'error', url: 'https://example.com/p/1' };

/** Our product at £100, and what each competitor came back with. The server settles where that leaves us. */
function said(standing: LookupStanding, answers: Record<keyof typeof NAMES, Answer>, ours: number | null = 100) {
  const competitors = Object.entries(answers).map(
    ([slug, answer]): LookupCompetitor => ({
      slug,
      name: NAMES[slug as keyof typeof NAMES],
      price: null,
      wasPrice: null,
      onSale: false,
      inStock: null,
      url: null,
      title: null,
      seenAt: null,
      matchedOn: null,
      note: null,
      ...answer,
    }),
  );
  const [best] = competitors.filter((row) => row.price != null && row.inStock !== false).sort((a, b) => a.price! - b.price!);
  const result = {
    product: { price: ours },
    competitors,
    standing,
    cheapest: best && {
      slug: best.slug,
      name: best.name,
      price: best.price,
      deltaAbs: ours && ours - best.price!,
      deltaPct: ours && ours - best.price!,
    },
  } as unknown as LookupResult;
  const verdict = verdictOn(result);
  return verdict && `${verdict.lead}. ${verdict.text}`;
}

describe('the sentence at the top of a result', () => {
  it('waits until there is something to say', () => {
    assert.equal(said('checking', { bb: CHECKING, ej: NOT_SOLD, fh: NOT_SOLD }), null);
  });

  it('says who is cheaper, and by how much', () => {
    assert.equal(
      said('higher', { bb: sells(80), ej: sells(90), fh: sells(120) }),
      'Beaverbrooks is £20.00 cheaper than us (20.0%). 2 of 3 competitors selling it charge less than us.',
    );
    assert.equal(
      said('higher', { bb: sells(80, { onSale: true }), ej: NOT_SOLD, fh: NOT_SOLD }),
      'Beaverbrooks is £20.00 cheaper than us (20.0%). No other competitor has a price for it. Beaverbrooks has it on sale.',
    );
  });

  it('does not speak for a competitor that is still being checked', () => {
    assert.equal(
      said('higher', { bb: sells(80), ej: CHECKING, fh: CHECKING }),
      'Beaverbrooks is £20.00 cheaper than us (20.0%). Still checking Ernest Jones and Fraser Hart.',
    );
  });

  it('does not call us cheapest while somebody has not answered', () => {
    assert.equal(
      said('lower', { bb: sells(120), ej: SILENT, fh: NOT_SOLD }),
      "We're £20.00 cheaper than every price we could read (20.0%). The next cheapest with it in stock is Beaverbrooks, at £120.00. " +
        "Ernest Jones couldn't be checked, so we can't say whether they sell it.",
    );
    assert.equal(
      said('equal', { bb: sells(100), ej: NO_PRICE_READ, fh: NOT_SOLD }),
      'Same price as Beaverbrooks. Of the prices we could read, none that is in stock is lower. ' +
        "Ernest Jones lists it, but we couldn't read the price.",
    );
    assert.equal(
      said('lower', { bb: sells(120), ej: NOT_SOLD, fh: NOT_SOLD }),
      "We're £20.00 cheaper than anyone else (20.0%). The next cheapest with it in stock is Beaverbrooks, at £120.00.",
    );
  });

  it('says a competitor does not sell it only when it was looked at', () => {
    assert.equal(
      said('could_not_check', { bb: SILENT, ej: NOT_SOLD, fh: NOT_LOOKED_AT }),
      "We couldn't check every competitor. Beaverbrooks couldn't be checked, so we can't say whether they sell it. " +
        "Fraser Hart hasn't been checked yet: press Check again. Ernest Jones doesn't sell it.",
    );
    assert.equal(
      said('not_checked', { bb: NOT_LOOKED_AT, ej: NOT_SOLD, fh: NOT_LOOKED_AT }),
      "Not checked at every competitor yet. Beaverbrooks and Fraser Hart haven't been checked yet: press Check again. " +
        "Ernest Jones doesn't sell it.",
    );
    assert.equal(
      said('not_checked', { bb: NOT_LOOKED_AT, ej: NOT_LOOKED_AT, fh: NOT_LOOKED_AT }),
      'Not checked yet. Press Check again to look at every competitor.',
    );
    assert.equal(
      said('not_sold', { bb: NOT_SOLD, ej: NOT_SOLD, fh: NOT_SOLD }),
      "No competitor sells this exact product. Nothing they list has the same barcode or manufacturer's reference.",
    );
  });

  it('mentions a lower price that nobody can buy at', () => {
    assert.equal(
      said('lower', { bb: sells(120), ej: sells(70, { inStock: false }), fh: sells(75, { inStock: false }) }),
      "We're £20.00 cheaper than anyone else (20.0%). The next cheapest with it in stock is Beaverbrooks, at £120.00. " +
        'Ernest Jones and Fraser Hart are cheaper than us but out of stock.',
    );
    assert.equal(
      said('unavailable', { bb: sells(80, { inStock: false }), ej: NOT_SOLD, fh: NOT_SOLD }),
      'Every competitor we found it at is out of stock. Their prices are shown below.',
    );
  });

  it('still says what they charge when we have nothing to compare it with', () => {
    assert.equal(
      said('no_price', { bb: sells(80), ej: NOT_SOLD, fh: NOT_SOLD }, null),
      'We have no price for it. There is nothing to compare with. The cheapest competitor with it in stock is Beaverbrooks, at £80.00.',
    );
  });
});
