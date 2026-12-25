import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import * as cheerio from 'cheerio';
import { couldMatch, indexPage, plainTag, type PageNode } from '../src/scraping/pageIndex.ts';

/**
 * The page index answers "could this selector match anything here?" without
 * walking the page for it. The one thing it must never do is say "no" about a
 * selector that does match — that would silently drop a price, a previous
 * price or a stock message. So the tests hold it against the real selector
 * engine, on both parsers, for every selector in every competitor's config.
 */

/** Product-page shapes: structured data, spec tables, nesting, mixed case, odd markup. */
const PAGES: Record<string, string> = {
  tidy: `<!doctype html><html><head><title>Watch</title>
    <script type="application/ld+json">{"@type":"Product","name":"Watch"}</script>
    <script type="Application/LD+JSON">{"@type":"Offer","price":"10"}</script>
    <script>window.data = {"price": 1};</script></head>
    <body class="pdp product-page">
      <h1 class="product-title main">Diver 42mm</h1>
      <div class="price"><span class="sales"><span class="value" content="950.00">£950.00</span></span></div>
      <div class="price-content"><span class="strike-through list"><span class="value">£1,100.00</span></span></div>
      <link itemprop="availability" href="https://schema.org/InStock">
      <span data-testid="product-price">£950.00</span>
      <dl><dt>Case size</dt><dd>42mm</dd><dt>Dial</dt><dd>Blue</dd></dl>
      <dt>Loose term, not in a list</dt>
      <table><tr><th>Movement</th><td>Automatic</td></tr><tr><td>Only one cell</td></tr>
        <tr><td>Nested</td><td><table><tr><td>Inner key</td><td>Inner value</td></tr></table></td></tr></table>
      <del>£1,200</del>
      <h1>Second heading</h1>
    </body></html>`,
  bare: `<html><body><p id="only">Nothing much here.</p><TR><TD>Row outside a table</TD></TR></body></html>`,
  hidden: `<html><body><h1>Shown</h1><noscript><h1>Not shown</h1><span class="sale-badge">Sale</span></noscript>
    <iframe src="/x"><p class="stock-status">Out of stock</p></iframe>
    <dl><template><dt>In a template</dt><dd>x</dd></template><dt>Case</dt><dd>42mm</dd></dl>
    <table><tr><td><noscript><table><tr><td>k</td><td>v</td></tr></table></noscript></td><td>b</td></tr></table>
    <p class="">No class</p></body></html>`,
  untidy: `<div class="a  b\tc"><H1 CLASS="Title">Shouting</H1><span itemprop=price content=12>12</span>
    <table><tr><td class="price">£120</td><td>x</td></table><p>Unclosed <b>bold <i>both</b> italic</i>
    <dl><dt>Key<dd>Value<dt>Other<dd>Thing</dl><SCRIPT TYPE="application/ld+json">{}</SCRIPT>`,
  empty: '',
};

const PARSERS: Record<string, (html: string) => cheerio.CheerioAPI> = {
  quick: (html) => cheerio.load(html, { xml: { xmlMode: false } }),
  careful: (html) => cheerio.load(html),
};

const rootsOf = ($: cheerio.CheerioAPI) => $.root().toArray() as unknown as PageNode[];

/** Every selector any competitor config asks for, plus shapes chosen to trip the index up. */
function selectorsInUse(): string[] {
  const directory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../competitors');
  const found = new Set<string>();
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.json'))) {
    const config = JSON.parse(readFileSync(path.join(directory, file), 'utf8')).config ?? {};
    for (const selector of config.product?.sanityContains ?? []) found.add(selector);
    for (const list of Object.values(config.product?.selectors ?? {})) {
      for (const selector of list as string[]) found.add(selector);
    }
    for (const key of ['resultItem', 'resultLink', 'resultTitle', 'resultPrice']) {
      for (const selector of config.search?.[key] ?? []) found.add(selector);
    }
  }
  return [
    ...found,
    'h1',
    'H1',
    'h1.product-title',
    'h1.main.product-title',
    '.title',
    '.Title',
    '#only',
    '#missing',
    '.a',
    '.b.c',
    '.price .sales .value',
    '.price > .value',
    'table tr',
    'table > tr',
    'tbody tr',
    'dl dt',
    'dt + dd',
    'del',
    'ins',
    '[itemprop]',
    "[itemprop='price']",
    '[itemprop="availability"]',
    "[content^='9']",
    '[data-testid]',
    '[data-missing]',
    '[data-missing!=x]',
    'span:not(.missing)',
    'span:not(.value)',
    ':not(div)',
    '*',
    'p:first-child',
    "script[type='application/ld+json']",
    "script[type='application/ld+json'], .product-detail, .pdp",
    '.missing, .also-missing',
    '.missing, h1',
    'div.pdp, body.pdp',
    '[class~=pdp]',
    '[class~=""]',
    'noscript',
    'noscript *',
    'template dt',
    '.stock-status',
    '[class*=prod]',
    '[CLASS=price]',
    'td.price',
    'b i',
    'i b',
  ];
}

describe('page index', () => {
  for (const [parser, load] of Object.entries(PARSERS)) {
    for (const [name, html] of Object.entries(PAGES)) {
      it(`never rules out a selector that matches (${name} page, ${parser} parser)`, () => {
        const $ = load(html);
        const index = indexPage(rootsOf($));
        for (const selector of selectorsInUse()) {
          const matches = $(selector).length;
          if (matches > 0) {
            assert.equal(couldMatch(index, selector), true, `"${selector}" matches ${matches} element(s) but was ruled out`);
          }
        }
      });

      it(`collects the same headings, structured data, terms and rows as the selectors would (${name} page, ${parser} parser)`, () => {
        const $ = load(html);
        const index = indexPage(rootsOf($));
        const same = (ours: PageNode[], selector: string) =>
          assert.deepEqual(
            ours.map((node) => $(node as never).toArray()[0]),
            $(selector).toArray(),
            `the index and "${selector}" disagree`,
          );
        same(index.headings, 'h1');
        same(index.structuredData, 'script[type="application/ld+json"]');
        same(index.terms, 'dl dt');
        same(index.rows, 'table tr');
      });

      it(`answers a bare tag name exactly (${name} page, ${parser} parser)`, () => {
        const $ = load(html);
        const index = indexPage(rootsOf($));
        for (const tag of ['h1', 'del', 'table', 'script', 'ins', 'section']) {
          assert.equal(index.tags.has(tag), $(tag).length > 0, tag);
        }
      });
    }
  }

  for (const [parser, load] of Object.entries(PARSERS)) {
    it(`leaves nothing on the page that a shopper's browser would not show (${parser} parser)`, () => {
      const $ = load(PAGES.hidden!);
      const index = indexPage(rootsOf($));
      assert.deepEqual(index.headings.map((node) => $(node as never).text()), ['Shown']);
      assert.equal(couldMatch(index, '.sale-badge'), false);
      assert.equal($('.sale-badge').length, 0, 'a selector can still find what is inside a <noscript>');
      assert.equal($('.stock-status').length, 0, 'a selector can still find what is inside an <iframe>');
      assert.doesNotMatch($('body').text(), /Not shown|Sale|Out of stock/);
      // The element itself is still there; only its contents are not.
      assert.equal($('noscript').length, 2);
    });
  }

  it('rules out what the page plainly does not contain', () => {
    const index = indexPage(rootsOf(PARSERS.quick!(PAGES.tidy!)));
    for (const selector of ['.was-price', '#missing', 'ins', '[data-missing]', 'h1.nope', '.price .absent .value', '.missing, .also-missing']) {
      assert.equal(couldMatch(index, selector), false, selector);
    }
  });

  it('does not rule out what it cannot judge', () => {
    const index = indexPage(rootsOf(PARSERS.quick!('<p>text</p>')));
    // An attribute that may be absent, a negation, and a selector that is not valid at all.
    assert.equal(couldMatch(index, '[data-missing!=x]'), true);
    assert.equal(couldMatch(index, 'p:not(.missing)'), true);
    assert.equal(couldMatch(index, 'p[unclosed'), true);
    assert.equal(couldMatch(index, '*'), true);
  });

  it('knows a bare tag name when it sees one', () => {
    assert.equal(plainTag('h1'), 'h1');
    assert.equal(plainTag(' DEL '), 'del');
    assert.equal(plainTag('h1.title'), null);
    assert.equal(plainTag('table tr'), null);
    assert.equal(plainTag('*'), null);
  });
});
