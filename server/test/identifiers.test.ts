import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import type { Competitor, Product } from '../src/domain/types.ts';
import { compareIdentifiers, gtinKey, identKey, looksLikeGtin, referenceContradicts, refKey } from '../src/matching/identifiers.ts';
import { scoreCandidate } from '../src/matching/score.ts';
import { isProductUrl } from '../src/scraping/catalogue.ts';
import { extractListing, labelledReference } from '../src/scraping/extract.ts';
import * as cheerio from 'cheerio';
import type { FetchedPage } from '../src/scraping/fetcher.ts';
import { siteFetch } from '../src/scraping/httpClient.ts';
import { identityMismatch } from '../src/scraping/runner.ts';
import { inspectRobots } from '../src/scraping/robots.ts';
import { parseSitemapXml } from '../src/scraping/sitemap.ts';

/**
 * Coverage for the things that only showed up once real retailers were read:
 * which identifier is which, sites that publish their own stock code where the
 * manufacturer's reference belongs, a previous price that exists only in
 * embedded data, a sitemap index that is not marked up as one, a robots.txt
 * answered with a challenge, and response headers larger than Node allows.
 *
 * The values in these tests are the shapes seen on the live sites.
 */

describe('identifier keys', () => {
  it('agrees a UPC with the EAN that is the same number zero-padded', () => {
    assert.equal(gtinKey('703200164298'), gtinKey('0703200164298'));
  });

  it('ignores punctuation and case in a manufacturer reference', () => {
    assert.equal(identKey('220.13.41.21.10.001'), identKey('220-13-41-21-10-001'));
    assert.equal(identKey('GAC-2500-9AER'), 'gac25009aer');
  });

  it('does not mistake a seven or eight digit stock code for a barcode', () => {
    assert.equal(looksLikeGtin('1292447'), false);
    assert.equal(looksLikeGtin('12924470'), false);
    assert.equal(looksLikeGtin('7612586304941'), true);
  });
});

describe('compareIdentifiers', () => {
  it('matches barcode to barcode', () => {
    const verdict = compareIdentifiers({ gtin: '7612586304941' }, { gtin: '7612586304941', mpn: 'X' });
    assert.deepEqual(verdict, { verdict: 'match', via: 'gtin', ours: '7612586304941', theirs: '7612586304941' });
  });

  it('matches our reference to their mpn', () => {
    const verdict = compareIdentifiers({ mpn: '220.13.41.21.10.001' }, { mpn: '22013412110001' });
    assert.equal(verdict.verdict, 'match');
  });

  it('matches our reference to their sku, where some retailers put it', () => {
    // Berry's publishes the maker's reference as `sku`, not `mpn`.
    const verdict = compareIdentifiers({ mpn: 'WSSA0086' }, { sku: 'WSSA0086', gtin: '7624709167067' });
    assert.equal(verdict.verdict, 'match');
  });

  it('says nothing when we hold a barcode and they publish only a reference', () => {
    const verdict = compareIdentifiers({ gtin: '7612586304941' }, { mpn: '1292447', sku: '1292447' });
    assert.equal(verdict.verdict, 'unknown');
  });

  it('says nothing when the references differ, since theirs may be a stock code', () => {
    const verdict = compareIdentifiers({ mpn: 'L37204726' }, { mpn: '1642230' });
    assert.equal(verdict.verdict, 'unknown');
  });

  it('reports a conflict only when two barcodes differ', () => {
    const verdict = compareIdentifiers({ gtin: '7612586304941' }, { gtin: '7612356228132' });
    assert.equal(verdict.verdict, 'conflict');
  });

  it('lets a matching reference outweigh differing barcodes', () => {
    // One watch, two barcodes — a regional or packaging variant.
    const verdict = compareIdentifiers(
      { gtin: '7612356228132', mpn: 'L37204726' },
      { gtin: '0703200164298', mpn: 'L3.720.4.72.6' },
    );
    assert.deepEqual(verdict.verdict, 'match');
  });

  it('refuses to match on a reference too short to mean anything', () => {
    assert.equal(compareIdentifiers({ mpn: '1234' }, { mpn: '1234' }).verdict, 'unknown');
    assert.equal(compareIdentifiers({ mpn: 'GOLDEN' }, { mpn: 'GOLDEN' }).verdict, 'unknown');
  });

  it('reads the older combined fields as whichever kind they hold', () => {
    assert.equal(compareIdentifiers({ eanMpn: '7612586304941' }, { ean: '7612586304941' }).verdict, 'match');
    assert.equal(compareIdentifiers({ eanMpn: 'WSSA0086' }, { ean: 'wssa-0086' }).verdict, 'match');
    assert.equal(compareIdentifiers({ eanMpn: 'WSSA0086' }, { ean: '7624709167067' }).verdict, 'unknown');
  });
});

describe('scoring with separate identifiers', () => {
  const product = (overrides: Partial<Product> = {}): Product =>
    ({
      id: 1,
      internal_sku: 'GS-1',
      brand: 'Longines',
      product_name: 'Conquest 38mm Silver Dial Steel Bracelet Watch',
      ean_mpn: '7612356228132',
      gtin: '7612356228132',
      mpn: 'L37204726',
      our_price: 1500,
      currency: 'GBP',
      category: 'watches',
      our_product_url: null,
      specs: {},
      created_at: '',
      updated_at: '',
      ...overrides,
    }) as Product;

  it('confirms on the reference when the listing names the brand', () => {
    const scored = scoreCandidate(product({ gtin: null, ean_mpn: 'L37204726' }), {
      url: 'https://shop.example/longines-conquest/1.html',
      title: 'Longines Conquest 38mm Silver Dial Steel Bracelet Watch',
      brand: 'Longines',
      mpn: 'L37204726',
    });
    assert.equal(scored.confidence, 100);
    assert.equal(scored.tier, 'ean_mpn_exact');
  });

  it('does not confirm on a reference alone when nothing on the listing names the brand', () => {
    const scored = scoreCandidate(product({ gtin: null, ean_mpn: 'L37204726' }), {
      url: 'https://shop.example/p/99',
      title: 'Steel bracelet watch',
      brand: 'shopexample',
      mpn: 'L37204726',
    });
    assert.notEqual(scored.tier, 'ean_mpn_exact');
  });

  it('finds the brand in the title when the declared brand is the shop itself', () => {
    // Ernest Jones and H.Samuel declare their own name as the JSON-LD brand.
    const scored = scoreCandidate(product({ gtin: null, ean_mpn: 'L37204726' }), {
      url: 'https://shop.example/p/V-1',
      title: 'Longines Conquest 38mm Watch',
      brand: 'ernestjones',
      mpn: 'L37204726',
    });
    assert.equal(scored.confidence, 100);
  });
});

describe('identityMismatch', () => {
  it('flags a page whose barcode is not ours', () => {
    assert.equal(identityMismatch('7612586304941', '7612356228132').mismatched, true);
  });

  it('does not flag a page that publishes a stock code where we hold a barcode', () => {
    assert.equal(
      identityMismatch({ gtin: '7612586304941' }, { mpn: '1292447', sku: '1292447', ean: '1292447' }).mismatched,
      false,
    );
  });

  it('does not flag silence on either side', () => {
    assert.equal(identityMismatch(null, '7612356228132').mismatched, false);
    assert.equal(identityMismatch('7612586304941', null).mismatched, false);
  });
});

describe('extraction of identifiers and previous prices', () => {
  const competitor = (product: Competitor['config']['product']): Competitor =>
    ({
      id: 1,
      slug: 'test-retailer',
      display_name: 'Test Retailer',
      base_url: 'https://retailer.example',
      search_url_pattern: 'https://retailer.example/search?q={query}',
      brands: [],
      enabled: true,
      scrape_frequency: 'daily',
      config: { rendering: 'http', product: { useJsonLd: true, sanityContains: ['h1'], ...product } },
    }) as Competitor;

  const page = (html: string): FetchedPage => ({
    url: 'https://retailer.example/p/1',
    finalUrl: 'https://retailer.example/p/1',
    html,
    status: 200,
    renderedWith: 'http',
  });

  const jsonLd = (fields: Record<string, unknown>, price: number | string = 67) =>
    `<script type="application/ld+json">${JSON.stringify({
      '@type': 'Product',
      name: 'Necklace',
      ...fields,
      offers: { '@type': 'Offer', price, priceCurrency: 'GBP' },
    })}</script>`;

  it('keeps the barcode, the reference and the stock code apart', () => {
    const listing = extractListing(
      competitor({}),
      page(`${jsonLd({ gtin13: '4064092280173', mpn: 'MKC1726CZ791', sku: 'S141626' })}<h1>Necklace</h1>`),
    );
    assert.equal(listing.gtin, '4064092280173');
    assert.equal(listing.mpn, 'MKC1726CZ791');
    assert.equal(listing.sku, 'S141626');
    // The older combined field still prefers the barcode.
    assert.equal(listing.ean, '4064092280173');
  });

  it('leaves the barcode empty when only a stock code is published', () => {
    const listing = extractListing(
      competitor({}),
      page(`${jsonLd({ mpn: '1292447', sku: '1292447' })}<h1>Ring</h1>`),
    );
    assert.equal(listing.gtin, null);
    assert.equal(listing.mpn, '1292447');
  });

  it('reads a previous price from embedded data, tied to this product by its own price', () => {
    // Beaverbrooks' shape. The first block belongs to a recommended product
    // further up the page and must not be the one that is read.
    const html =
      `${jsonLd({})}<h1>Necklace</h1>` +
      '<script>{"price":{"value":310,"wasPrice":399},"x":1}{"price":{"value":67,"wasPrice":75,"wasWasPrice":109}}</script>';
    const listing = extractListing(
      competitor({ patterns: { wasPrice: ['"price":\\{"value":{price},"wasPrice":([0-9]+(?:\\.[0-9]+)?)'] } }),
      page(html),
    );
    assert.equal(listing.price, 67);
    assert.equal(listing.wasPrice, 75);
    assert.equal(listing.promo, true);
  });

  it('reports no previous price when the embedded value is not above the current one', () => {
    // Signet's shape: msrp equals the selling price on a full-price line.
    const html =
      `${jsonLd({}, 499)}<h1>Earrings</h1>` +
      '<script>{"priceData":{"currencyIso":"GBP","displayValue":499,"msrp":499,"useMsrp":true,"value":499}}</script>';
    const listing = extractListing(
      competitor({
        patterns: { wasPrice: ['"priceData":\\{[^{}]*"msrp":([0-9]+(?:\\.[0-9]+)?)[^{}]*"value":{price}\\}'] },
      }),
      page(html),
    );
    assert.equal(listing.wasPrice, null);
    assert.equal(listing.promo, false);
  });

  it('survives a pattern that is not a valid expression', () => {
    const listing = extractListing(
      competitor({ patterns: { wasPrice: ['(unclosed'] } }),
      page(`${jsonLd({})}<h1>Necklace</h1>`),
    );
    assert.equal(listing.price, 67);
    assert.equal(listing.wasPrice, null);
  });
});

describe('product URL patterns', () => {
  const withPattern = (pattern?: string) =>
    ({ slug: 'x', config: { rendering: 'http', productUrlPattern: pattern } }) as Competitor;

  it('picks out product pages by the shape of their path', () => {
    const signet = withPattern('/p/V-\\d+$');
    assert.equal(isProductUrl(signet, 'https://www.example.co.uk/tudor-black-bay/p/V-5097371'), true);
    assert.equal(isProductUrl(signet, 'https://www.example.co.uk/l/watches'), false);
  });

  it('treats every URL as a candidate when no pattern is configured', () => {
    assert.equal(isProductUrl(withPattern(undefined), 'https://www.example.co.uk/anything'), true);
  });

  it('ignores a pattern that is not a valid expression rather than emptying the catalogue', () => {
    assert.equal(isProductUrl(withPattern('(unclosed'), 'https://www.example.co.uk/p/1'), true);
  });
});

describe('sitemap index published as an ordinary page list', () => {
  it('follows entries that are themselves sitemap files', () => {
    // 77 Diamonds' sitemap-index.xml: a <urlset> whose pages are sitemaps.
    const xml = `<?xml version="1.0"?><urlset>
      <url><loc>https://shop.example/sitemap.xml</loc></url>
      <url><loc>https://shop.example/de/sitemap.xml</loc></url>
      <url><loc>https://shop.example/rings/solitaire</loc></url>
    </urlset>`;
    const parsed = parseSitemapXml(xml);
    assert.deepEqual(parsed.children, ['https://shop.example/sitemap.xml', 'https://shop.example/de/sitemap.xml']);
    assert.deepEqual(parsed.urls.map((entry) => entry.loc), ['https://shop.example/rings/solitaire']);
  });
});

describe('against a site with awkward responses', () => {
  let server: Server;
  let origin = '';

  before(async () => {
    server = createServer((req, res) => {
      if (req.url === '/robots.txt') {
        // How an AWS WAF answers a visitor it wants to challenge.
        res.writeHead(202, { 'x-amzn-waf-action': 'challenge' });
        res.end();
        return;
      }
      if (req.url === '/big-headers') {
        // Larger than Node's default 16 KB header limit, as Beaverbrooks' are.
        res.writeHead(200, {
          'content-type': 'text/html',
          'content-security-policy': `default-src ${'https://cdn.example '.repeat(1500)}`,
        });
        res.end('<h1>fine</h1>');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('does not read a challenge with an empty body as permission to crawl everything', async () => {
    const inspection = await inspectRobots(origin, 'PriceMonitorBot/0.1', [`${origin}/`]);
    assert.equal(inspection.status, 'unreachable');
    assert.match(inspection.failureDetail ?? '', /202/);
  });

  it('reads a page whose response headers exceed the default limit', async () => {
    const response = await siteFetch(`${origin}/big-headers`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '<h1>fine</h1>');
  });
});

describe('referenceContradicts', () => {
  it('believes an mpn that differs from the retailer’s own code', () => {
    // Fraser Hart: maker's reference in mpn, their own code in sku.
    assert.equal(referenceContradicts('220.13.41.21.10.001', { mpn: '220.12.41.21.03.001', sku: '12-34-5-6789' }), true);
  });

  it('ignores an mpn that is just the retailer’s stock code repeated', () => {
    // Ernest Jones and H.Samuel publish the same stock number in both.
    assert.equal(referenceContradicts('220.13.41.21.10.001', { mpn: '1292447', sku: '1292447' }), false);
  });

  it('does not treat a prefix or suffix as a different reference', () => {
    assert.equal(referenceContradicts('126610LN', { mpn: 'M126610LN-0001', sku: 'ABC-123' }), false);
  });

  it('uses a field learned to hold references even when nothing else marks it', () => {
    // Berry's: the maker's reference is the sku, and there is no mpn.
    assert.equal(referenceContradicts('WSSA0086', { sku: 'WSSA0087' }, ['sku']), true);
    assert.equal(referenceContradicts('WSSA0086', { sku: 'WSSA0087' }), false);
  });

  it('says nothing when we hold no usable reference', () => {
    assert.equal(referenceContradicts(null, { mpn: 'L37204726', sku: 'X-1' }), false);
  });
});

describe('refKey', () => {
  it('drops a brand letter in front of a long number', () => {
    // Goldsmiths and Fraser Hart write Omega's reference with an "O"; Berry's
    // and Beaverbrooks do not.
    assert.equal(refKey('O21030422004001'), refKey('210.30.42.20.04.001'));
    assert.equal(refKey('L3.720.4.72.6'), refKey('37204726'));
  });

  it('leaves a reference alone when the letters are part of it', () => {
    assert.equal(refKey('WSSA0086'), 'wssa0086');
    assert.equal(refKey('GAC-2500-9AER'), 'gac25009aer');
    // Too short after the letter to be safely the same number.
    assert.equal(refKey('T1234567'), 't1234567');
  });

  it('lets compareIdentifiers match across the prefix', () => {
    const verdict = compareIdentifiers({ mpn: 'O21030422004001' }, { sku: '21030422004001' });
    assert.equal(verdict.verdict, 'match');
  });
});

/**
 * What labelledReference did before it was rewritten for speed (24 December
 * 2026), kept here as the yardstick: write every candidate element out in
 * full, strip the tags, and look for a label at the start. The rewrite must
 * find the same reference on any page; this is how that is held to.
 */
function labelledReferenceAsFirstWritten(html: string): string | null {
  const labels =
    /^(?:Model Number|Model No\.?|Manufacturer(?:'s)? (?:Part Number|Reference)|Reference Number|Ref\. No\.?|MPN|Product code|Code)\s*[:#]?\s*([A-Za-z0-9][A-Za-z0-9.\-/]{3,30})(?=\s|<|$)/;
  const $ = cheerio.load(html);
  let found: string | null = null;
  $('li, dd, dt, p, span, div, td, tr').each((_, element) => {
    if (found) return false;
    const text = ($.html(element) ?? '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;|&#160;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (text.length > 80) return undefined;
    const value = text.match(labels)?.[1];
    if (value && /[0-9]/.test(value)) found = value;
    return undefined;
  });
  return found;
}

describe('labelledReference', () => {
  const read = (html: string) => labelledReference(html, cheerio.load(html));
  /** The same, on the tree the quick parser builds, which is the one pages are normally read from. */
  const readQuick = (html: string) => labelledReference(html, cheerio.load(html, { xml: { xmlMode: false } }));

  it('treats a non-breaking space between label and value as a space', () => {
    const html = '<ul><li>Model Number:&nbsp;AT2511-55E</li></ul>';
    assert.equal(read(html), 'AT2511-55E');
    assert.equal(readQuick(html), 'AT2511-55E');
  });

  it('reads a short labelled line inside a long section, but not a long line', () => {
    const filler = 'Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore. ';
    const inside = `<div>${filler}<span>MPN: H70405740</span>${filler}</div>`;
    assert.equal(read(inside), 'H70405740');
    assert.equal(readQuick(inside), 'H70405740');
    const tooLong = `<p>Code AB1234 ${filler}</p>`;
    assert.equal(read(tooLong), null);
    assert.equal(readQuick(tooLong), null);
  });

  it('takes the first labelled line in page order', () => {
    const html = '<div><p>Product code: FIRST-001</p><p>MPN: SECOND-002</p></div>';
    assert.equal(read(html), 'FIRST-001');
    assert.equal(readQuick(html), 'FIRST-001');
  });

  it('finds what the first version found, on thousands of made-up pages', () => {
    const labels = ['Model Number', 'Model No.', 'MPN', 'Code', 'Product code', 'Supplier Code', 'Ref. No.', 'Item #', 'Reference Number'];
    const values = ['AT2511-55E', 'H70405740', 'WSSA0062', '210.30.42', 'abc', '12', 'L3.781.4/96', 'NOdigits'];
    const joins = [': ', ' ', ':&nbsp;', ' # ', '\n   ', '', ' <!-- note --> ', ' - '];
    const filler = ['Watch Brand', 'Citizen', 'In stock', 'x'.repeat(90), 'Free delivery on orders over £50 '];
    let seed = 20261224;
    const random = (below: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * below);
    };
    const pick = <T,>(from: T[]): T => from[random(from.length)]!;
    const text = (): string => {
      switch (random(4)) {
        case 0: return pick(filler);
        case 1: return pick(labels);
        case 2: return pick(values);
        default: return pick(labels) + pick(joins) + pick(values);
      }
    };
    // Properly nested HTML, in shapes both parsers read the same way.
    const element = (depth: number): string => {
      const inner = (): string => {
        let out = '';
        for (let count = random(4); count >= 0; count -= 1) out += depth > 0 && random(3) === 0 ? element(depth - 1) : ` ${text()} `;
        return out;
      };
      switch (random(5)) {
        case 0: return `<div class="x">${inner()}</div>`;
        case 1: return `<span>${inner()}</span>`;
        case 2: return `<ul><li>${inner()}</li><li>${inner()}</li></ul>`;
        case 3: return `<table><tbody><tr><td>${inner()}</td><td>${inner()}</td></tr></tbody></table>`;
        default: return `<dl><dt>${text()}</dt><dd>${inner()}</dd></dl>`;
      }
    };
    let withReference = 0;
    for (let round = 0; round < 4000; round += 1) {
      const html = `<html><body>${element(3)}${element(2)}</body></html>`;
      const expected = labelledReferenceAsFirstWritten(html);
      if (expected) withReference += 1;
      assert.equal(read(html), expected, `careful parser: ${html}`);
      assert.equal(readQuick(html), expected, `quick parser: ${html}`);
    }
    // The comparison only means something if both answers occur often.
    assert.ok(withReference > 400 && withReference < 3600, `${withReference} of 4000 pages had a reference`);
  });

  it('reads "Model Number" split across two elements, as Ernest Jones and H.Samuel show it', () => {
    const html = '<ul><li class="spec"><span>Model Number: </span> AT2511-55E </li><li><span>Watch Brand: </span> Citizen</li></ul>';
    assert.equal(read(html), 'AT2511-55E');
  });

  it('prefers the reference in the page data when there is one', () => {
    assert.equal(read('<script>{"watchModelNumber":"AR80082SET"}</script><p>Item # 1028505</p>'), 'AR80082SET');
  });

  it('reads "MPN" and "Product code" labels', () => {
    assert.equal(read('<div>MPN: H70405740</div>'), 'H70405740');
    assert.equal(read('<table><tr><td>Product code</td><td>WSSA0062</td></tr></table>'), 'WSSA0062');
  });

  it("ignores the retailer's own item number", () => {
    assert.equal(read('<p>Item # 1080845</p><p>Supplier Code M140194</p>'), null);
  });
});

describe('extracting the reference', () => {
  it('uses the labelled model number when the structured mpn is just the stock code', () => {
    const competitor = { id: 1, slug: 'x', config: { rendering: 'http', product: { useJsonLd: true, sanityContains: ['h1'] } } } as Competitor;
    const html =
      '<script type="application/ld+json">{"@type":"Product","name":"Citizen","sku":"1080845","mpn":"1080845",' +
      '"offers":{"@type":"Offer","price":"199","priceCurrency":"GBP"}}</script><h1>Citizen</h1>' +
      '<li><span>Model Number: </span> AT2511-55E </li>';
    const listing = extractListing(competitor, {
      url: 'https://x/p/1', finalUrl: 'https://x/p/1', html, status: 200, renderedWith: 'http',
    });
    assert.equal(listing.mpn, 'AT2511-55E');
    assert.equal(listing.sku, '1080845');
  });
});
