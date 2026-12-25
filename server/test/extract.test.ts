import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Competitor } from '../src/domain/types.ts';
import { ScrapeError } from '../src/scraping/errors.ts';
import {
  extractListing,
  extractSearchResults,
  parsePrice,
  quickReaderTrusted,
  readListingWith,
} from '../src/scraping/extract.ts';
import type { FetchedPage } from '../src/scraping/fetcher.ts';
import { classifyPosition } from '../src/services/comparison.ts';

const competitor: Competitor = {
  id: 1,
  slug: 'test-retailer',
  display_name: 'Test Retailer',
  base_url: 'https://retailer.example',
  search_url_pattern: 'https://retailer.example/search?q={query}',
  brands: [],
  enabled: true,
  scrape_frequency: 'daily',
  config: {
    rendering: 'http',
    product: {
      useJsonLd: true,
      sanityContains: ['h1'],
      selectors: {
        price: ['.price-now'],
        wasPrice: ['.price-was'],
        availability: ['.stock'],
        promoBadge: ['.promo'],
      },
    },
    search: {
      resultItem: ['.product-tile'],
      resultLink: ['a'],
      resultTitle: ['.tile-title'],
      resultPrice: ['.tile-price'],
    },
  },
  created_at: '',
  updated_at: '',
};

const page = (html: string): FetchedPage => ({
  url: 'https://retailer.example/p/1',
  finalUrl: 'https://retailer.example/p/1',
  html,
  status: 200,
  renderedWith: 'http',
});

describe('reading a page quickly, then carefully', () => {
  // Pages are read with a quick parser that takes the HTML as written. A
  // browser repairs HTML as it reads it — here, by putting the rows of a table
  // inside a <tbody> the page never wrote — and a selector written against
  // what a browser shows only matches once that repair has been made. A page
  // must not be called unreadable until it has been read that way too.
  const viaBrowserRepair: Competitor = {
    ...competitor,
    config: {
      ...competitor.config,
      product: {
        useJsonLd: true,
        sanityContains: ['h1'],
        selectors: { price: ['table > tbody > tr > td.price-now'] },
      },
    },
  };

  it('finds a price that only exists once the HTML has been repaired as a browser would', () => {
    const html = '<h1>Dress Watch</h1><table><tr><td class="price-now">£120.00</td></tr></table>';
    const listing = extractListing(viaBrowserRepair, page(html));
    assert.equal(listing.price, 120);
    assert.equal(listing.source, 'selector');
  });

  it('still reports a page with no price on it as having none', () => {
    assert.throws(
      () => extractListing(viaBrowserRepair, page('<h1>Dress Watch</h1><table><tr><td>Sold out</td></tr></table>')),
      (err: unknown) => err instanceof ScrapeError && err.kind === 'no_price_found',
    );
  });

  it('reads structured data, fallback selectors and spec tables together from one page', () => {
    const html = `<html><head><script type="application/ld+json">
        {"@type":"Product","name":"Diver 42mm","brand":{"name":"TestBrand"},"gtin13":"7020000000011","mpn":"REF-1001",
         "sku":"SKU-9","offers":{"@type":"Offer","price":"950.00","priceCurrency":"GBP","availability":"https://schema.org/InStock"}}
      </script></head><body><h1>Diver 42mm</h1>
      <span class="price-was">£1,100.00</span><span class="promo">Sale</span><span class="stock">In stock</span>
      <dl><dt>Case size</dt><dd>42mm</dd></dl>
      <table><tr><th>Movement</th><td>Automatic</td></tr><tr><td>One cell only</td></tr></table>
      </body></html>`;
    const listing = extractListing(competitor, page(html));
    assert.equal(listing.price, 950);
    assert.equal(listing.source, 'json-ld');
    assert.equal(listing.wasPrice, 1100);
    assert.equal(listing.promo, true);
    // The page's own wording is preferred to the structured value.
    assert.equal(listing.availabilityText, 'In stock');
    assert.equal(listing.inStock, true);
    assert.equal(listing.gtin, '7020000000011');
    assert.equal(listing.mpn, 'REF-1001');
    assert.equal(listing.sku, 'SKU-9');
    assert.equal(listing.brand, 'TestBrand');
    assert.equal(listing.title, 'Diver 42mm');
    assert.equal(listing.attributes.case_size, '42mm');
    assert.equal(listing.attributes.movement, 'Automatic');
  });

  it('reads nothing from a block that is only for browsers without JavaScript', () => {
    const html =
      '<h1>Dress Watch</h1><div class="price-now">£120.00</div><p class="stock">In stock</p>' +
      '<noscript><span class="promo">Sale</span><span class="price-was">£200.00</span><p>MPN: WRONG-123</p></noscript>';
    for (const parser of ['quick', 'careful'] as const) {
      const listing = readListingWith(parser, competitor, page(html));
      assert.equal(listing.promo, false, parser);
      assert.equal(listing.wasPrice, null, parser);
      assert.equal(listing.mpn, null, parser);
      assert.equal(listing.inStock, true, parser);
    }
  });

  it('reads a title broken across lines as one line', () => {
    const plain: Competitor = { ...competitor, config: { ...competitor.config, product: { selectors: { price: ['.price-now'] } } } };
    const listing = extractListing(plain, page('<h1>Diver\r\n   42mm</h1><div class="price-now">£120.00</div>'));
    assert.equal(listing.title, 'Diver 42mm');
  });

  it('falls back to the first heading for a title, and to a selector for a barcode', () => {
    const withBarcode: Competitor = {
      ...competitor,
      config: {
        ...competitor.config,
        product: { useJsonLd: true, sanityContains: ['h1'], selectors: { price: ['.price-now'], ean: ['[itemprop=gtin13]'] } },
      },
    };
    const html =
      '<h1> Field Watch 36mm </h1><h1>Second heading</h1><div class="price-now">£400</div>' +
      '<span itemprop="gtin13">7020000000099</span>';
    const listing = extractListing(withBarcode, page(html));
    assert.equal(listing.title, 'Field Watch 36mm');
    assert.equal(listing.price, 400);
    assert.equal(listing.gtin, '7020000000099');
  });
});

describe('keeping the quick reader honest', () => {
  // The stock message is found by a selector that only matches once the HTML
  // has been repaired as a browser would. The quick reader misses it and
  // believes the structured data instead: a wrong answer that looks fine.
  const soldOut =
    '<h1>Dress Watch</h1><script type="application/ld+json">{"@type":"Product","name":"Dress Watch",' +
    '"offers":{"@type":"Offer","price":"120","availability":"https://schema.org/InStock"}}</script>' +
    '<table><tr><td class="stock">Out of stock</td></tr></table>';
  const inStock = '<h1>Dress Watch</h1><div class="price-now">£120.00</div><p class="stock">In stock</p>';

  const retailer = (slug: string, availability: string): Competitor => ({
    ...competitor,
    slug,
    config: {
      ...competitor.config,
      product: { useJsonLd: true, sanityContains: ['h1'], selectors: { price: ['.price-now'], availability: [availability] } },
    },
  });

  it('checks the first page of a competitor both ways, and believes the careful one', () => {
    const shop = retailer('tst-second-opinion', 'table > tbody > tr > td.stock');
    assert.equal(readListingWith('quick', shop, page(soldOut)).inStock, true, 'the page no longer fools the quick reader');
    assert.equal(quickReaderTrusted(shop.slug), true);

    assert.equal(extractListing(shop, page(soldOut)).inStock, false);
    assert.equal(quickReaderTrusted(shop.slug), false, 'a reader caught out must not be used again');
    // And it stays that way.
    for (let read = 0; read < 10; read += 1) assert.equal(extractListing(shop, page(soldOut)).inStock, false);
  });

  it('goes on trusting it for a competitor whose pages read the same both ways', () => {
    const shop = retailer('tst-second-opinion-fine', '.stock');
    for (let read = 0; read < 10; read += 1) assert.equal(extractListing(shop, page(inStock)).inStock, true);
    assert.equal(quickReaderTrusted(shop.slug), true);
  });

  it('looks again every so often, so a site that changes later is caught too', () => {
    const shop = retailer('tst-second-opinion-later', 'table > tbody > tr > td.stock');
    const before = '<h1>Dress Watch</h1><div class="price-now">£120.00</div>';
    for (let read = 0; read < 150; read += 1) extractListing(shop, page(before));
    assert.equal(quickReaderTrusted(shop.slug), true);
    // The site is redesigned. The next page read both ways is the 200th.
    for (let read = 0; read < 50; read += 1) extractListing(shop, page(soldOut));
    assert.equal(quickReaderTrusted(shop.slug), false);
    assert.equal(extractListing(shop, page(soldOut)).inStock, false);
  });

  it('judges each competitor separately', () => {
    assert.equal(quickReaderTrusted('tst-second-opinion'), false);
    assert.equal(quickReaderTrusted('tst-second-opinion-never-read'), true);
  });
});

describe('parsePrice', () => {
  it('reads UK-formatted currency strings', () => {
    assert.equal(parsePrice('£1,234.00'), 1234);
    assert.equal(parsePrice('£950'), 950);
    assert.equal(parsePrice('From £2,499.99'), 2499.99);
  });

  it('reads continental formatting where the comma is the decimal separator', () => {
    assert.equal(parsePrice('1.234,56'), 1234.56);
  });

  it('returns null when there is no number at all', () => {
    assert.equal(parsePrice('Price on application'), null);
    assert.equal(parsePrice(''), null);
    assert.equal(parsePrice(null), null);
  });
});

describe('extractListing', () => {
  it('prefers schema.org JSON-LD over CSS selectors', () => {
    const listing = extractListing(
      competitor,
      page(`
        <h1>TAG Heuer Carrera</h1>
        <div class="price-now">£9,999.00</div>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "Product",
            "name": "TAG Heuer Carrera Chronograph 41mm",
            "gtin13": "7612345678901",
            "brand": { "@type": "Brand", "name": "TAG Heuer" },
            "offers": {
              "@type": "Offer",
              "price": "4250.00",
              "priceCurrency": "GBP",
              "availability": "https://schema.org/InStock"
            }
          }
        </script>
      `),
    );

    assert.equal(listing.price, 4250);
    assert.equal(listing.source, 'json-ld');
    assert.equal(listing.ean, '7612345678901');
    assert.equal(listing.brand, 'TAG Heuer');
    assert.equal(listing.inStock, true);
    assert.equal(listing.currency, 'GBP');
  });

  it('falls back to CSS selectors when there is no JSON-LD', () => {
    const listing = extractListing(
      competitor,
      page(`
        <h1>Longines Master Collection</h1>
        <div class="price-now">£1,780.00</div>
        <div class="price-was">£2,100.00</div>
        <div class="stock">Out of stock</div>
      `),
    );

    assert.equal(listing.price, 1780);
    assert.equal(listing.source, 'selector');
    assert.equal(listing.wasPrice, 2100);
    assert.equal(listing.promo, true, 'a was-price above the sale price implies a promotion');
    assert.equal(listing.inStock, false);
  });

  it('reads spec tables into attributes', () => {
    const listing = extractListing(
      competitor,
      page(`
        <h1>Rado Captain Cook</h1>
        <div class="price-now">£1,950.00</div>
        <table>
          <tr><th>Case Size</th><td>42mm</td></tr>
          <tr><th>Dial Colour</th><td>Green</td></tr>
        </table>
      `),
    );

    assert.equal(listing.attributes.case_size, '42mm');
    assert.equal(listing.attributes.dial_colour, 'Green');
  });

  it('throws a loud layout_changed error when the page markers are gone', () => {
    assert.throws(
      () => extractListing(competitor, page('<div>Search results for…</div>')),
      (err: unknown) => err instanceof ScrapeError && err.kind === 'layout_changed',
    );
  });

  it('throws no_price_found rather than recording a wrong price', () => {
    assert.throws(
      () => extractListing(competitor, page('<h1>Some product</h1><div>No price here</div>')),
      (err: unknown) => err instanceof ScrapeError && err.kind === 'no_price_found',
    );
  });

  it('rejects an implausible price instead of storing it', () => {
    assert.throws(
      () => extractListing(competitor, page('<h1>Product</h1><div class="price-now">£0.00</div>')),
      (err: unknown) => err instanceof ScrapeError && err.kind === 'implausible_price',
    );
  });

  it('says which product it is when only the price is missing', () => {
    const failure = (html: string): ScrapeError => {
      try {
        extractListing(competitor, page(html));
      } catch (err) {
        if (err instanceof ScrapeError) return err;
      }
      throw new Error('expected the page to fail');
    };
    const data = (offers: string) =>
      `<h1>Tudor Black Bay 58</h1><script type="application/ld+json">{"@type":"Product","name":"Tudor Black Bay 58",` +
      `"brand":{"name":"Tudor"},"gtin13":"7612586304941","mpn":"M79030N-0001"${offers}}</script>`;

    // "Price on request" comes as no offer at all, or as an offer of nothing.
    for (const [offers, kind] of [
      ['', 'no_price_found'],
      [',"offers":{"@type":"Offer","price":"0.00","priceCurrency":"GBP"}', 'implausible_price'],
    ] as const) {
      const err = failure(data(offers));
      assert.equal(err.kind, kind);
      assert.deepEqual(
        [err.product?.gtin, err.product?.mpn, err.product?.brand, err.product?.title],
        ['7612586304941', 'M79030N-0001', 'Tudor', 'Tudor Black Bay 58'],
      );
    }

    // A category page or an article has a heading and no price as well. It
    // names no product, and must not be taken for one.
    assert.equal(failure('<h1>Tudor watches</h1><p>Our range.</p>').product, undefined);
  });
});

describe('extractSearchResults', () => {
  it('resolves relative hrefs against the competitor base URL and de-duplicates', () => {
    const results = extractSearchResults(
      competitor,
      page(`
        <div class="product-tile"><a href="/p/abc"><span class="tile-title">Watch A</span></a><span class="tile-price">£500</span></div>
        <div class="product-tile"><a href="/p/abc"><span class="tile-title">Watch A again</span></a></div>
        <div class="product-tile"><a href="https://retailer.example/p/def"><span class="tile-title">Watch B</span></a></div>
      `),
    );

    assert.equal(results.length, 2);
    assert.equal(results[0]?.url, 'https://retailer.example/p/abc');
    assert.equal(results[0]?.title, 'Watch A');
    assert.equal(results[0]?.price, 500);
    assert.equal(results[1]?.url, 'https://retailer.example/p/def');
  });
});

describe('classifyPosition', () => {
  it('classifies our price against a competitor', () => {
    assert.equal(classifyPosition(100, 120), 'lower');
    assert.equal(classifyPosition(120, 100), 'higher');
    assert.equal(classifyPosition(100, 100), 'equal');
  });

  it('treats a sub-penny difference as level', () => {
    assert.equal(classifyPosition(100.001, 100), 'equal');
  });
});
