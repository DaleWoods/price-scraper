import * as cheerio from 'cheerio';
import type { Competitor, SpecAttributes } from '../domain/types.js';
import { canonicalAttributeName } from '../matching/attributes.js';
import { identKey, looksLikeGtin } from '../matching/identifiers.js';
import { logger } from '../lib/logger.js';
import { ScrapeError, type NamedProduct } from './errors.js';
import type { FetchedPage } from './fetcher.js';

import { readLeadTime } from './leadTime.js';
import { couldMatch, indexPage, plainTag, type PageIndex, type PageNode } from './pageIndex.js';

export interface ExtractedListing extends NamedProduct {
  price: number | null;
  wasPrice: number | null;
  currency: string;
  promo: boolean;
  inStock: boolean | null;
  availabilityText: string | null;
  /** How soon it arrives, as the page states it ("Next day", "1-2 weeks"), and that in days. */
  leadText: string | null;
  leadDays: number | null;
  attributes: SpecAttributes;
  /** Which path produced the price — useful when diagnosing a layout change. */
  source: 'json-ld' | 'selector' | 'none';
}

const MAX_PLAUSIBLE_PRICE = 5_000_000;

/** "£1,234.00", "1.234,00 GBP", "From £950" -> 1234 / 950 */
export function parsePrice(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const text = String(raw).replace(/ /g, ' ').trim();
  if (!text) return null;

  const match = text.match(/(\d[\d.,\s]*\d|\d)/);
  if (!match?.[1]) return null;

  let digits = match[1].replace(/\s/g, '');

  // Decide which separator is the decimal point by looking at the last one.
  const lastComma = digits.lastIndexOf(',');
  const lastDot = digits.lastIndexOf('.');
  if (lastComma > lastDot) {
    digits = digits.replace(/\./g, '').replace(',', '.');
  } else {
    digits = digits.replace(/,/g, '');
  }

  const value = Number.parseFloat(digits);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100) / 100;
}

/**
 * The manufacturer's reference as a page labels it.
 *
 * Every retailer shows it to shoppers, under one name or another: "Model
 * Number" (Ernest Jones, H.Samuel), "MPN" (Fraser Hart), "Code" or "Product
 * code" (Berry's). Ernest Jones and H.Samuel also carry it in their page data
 * as `watchModelNumber`. Labels that name the retailer's own number — "Item #",
 * "Supplier Code", "Item code" — are deliberately not on the list.
 */
const REFERENCE_KEYS = /"(?:watchModelNumber|modelNumber|manufacturerPartNumber|manufacturerReference)"\s*:\s*"([^"]{4,40})"/;
const REFERENCE_LABELS =
  /^(?:Model Number|Model No\.?|Manufacturer(?:'s)? (?:Part Number|Reference)|Reference Number|Ref\. No\.?|MPN|Product code|Code)\s*[:#]?\s*([A-Za-z0-9][A-Za-z0-9.\-/]{3,30})(?=\s|<|$)/;

/** Text as it sits inside page data, with its escapes undone: "GS05750\u002F01" is GS05750/01. */
export function unescapeData(value: string): string {
  return value
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\\//g, '/');
}

/** A barcode a spreadsheet has turned into scientific notation ("5.01848E+12") is not one. */
function usableCode(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text && !/^\d(\.\d+)?E\+\d+$/i.test(text) ? text : null;
}

/**
 * The product's brand as the page data gives it, for sites whose structured
 * brand is their own name: Ernest Jones publishes brand "ernestjones" on every
 * product, and the maker under `"key":"brand","value":"Gucci"`.
 */
function brandFromData(html: string): string | null {
  const value = html.match(/"key"\s*:\s*"brand"\s*,\s*"value"\s*:\s*"([^"]{2,40})"/i)?.[1];
  return value ? unescapeData(value).trim() : null;
}

/** The elements a retailer writes a labelled detail in ("Model Number: AT2511-55E"). */
const LABEL_TAGS = new Set(['li', 'dd', 'dt', 'p', 'span', 'div', 'td', 'tr']);
/** A labelled detail is a short line; anything longer is a paragraph or a whole section. */
const LABEL_MAX_LENGTH = 80;

/** Exactly the characters a regular expression's `\s` matches. */
function isWhiteSpace(code: number): boolean {
  return (
    code === 32 ||
    (code >= 9 && code <= 13) ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

/** A label and the shortest value that can follow one ("MPN" + four characters). */
const LABEL_MIN_SOLID = 7;

/**
 * How many characters of `data` are not white space, counted no further than
 * one past the longest line a label can be: past that the answer is "too
 * long" whatever the rest says. `firstSolid` is left holding the first such
 * character's code, or 0 when there is none.
 */
let firstSolid = 0;
function solidCharacters(data: string): number {
  firstSolid = 0;
  // Most text on a page is the indentation between tags.
  if (!/\S/.test(data)) return 0;
  let solid = 0;
  for (let index = 0; index < data.length; index += 1) {
    const code = data.charCodeAt(index);
    if (!isWhiteSpace(code)) {
      if (solid === 0) firstSolid = code;
      solid += 1;
      if (solid > LABEL_MAX_LENGTH) break;
    }
  }
  return solid;
}

/** The letters a label can begin with: Model…, Manufacturer…, MPN, Reference…, Ref., Product code, Code. */
const LABEL_FIRST_LETTERS = new Set(['M', 'R', 'P', 'C'].map((letter) => letter.charCodeAt(0)));

const TAG_BOUNDARY = Symbol('tag boundary');

/**
 * An element's text as one line. Every tag counts as a space, so table cells
 * and spans do not run together ("Product code" + "WSSA0062" must not read as
 * "Product codeWSSA0062"), and runs of white space, non-breaking spaces
 * included, count as one.
 */
function lineOf(element: PageNode): string {
  let raw = '';
  const pending: (PageNode | typeof TAG_BOUNDARY)[] = [element];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node === TAG_BOUNDARY) {
      raw += ' ';
    } else if (node.type === 'text') {
      raw += node.data ?? '';
    } else {
      // An element, or a comment: a space where its opening tag was, its
      // contents in order, and a space where it closed.
      raw += ' ';
      pending.push(TAG_BOUNDARY);
      const children = node.children;
      if (children) for (let index = children.length - 1; index >= 0; index -= 1) pending.push(children[index]!);
    }
  }
  return raw.replace(/\s+/g, ' ').trim();
}

/**
 * The elements that could be a labelled detail — short enough to be one line
 * of text — in the order the page gives them.
 *
 * Found in a single pass that adds up, for every element, how much text it
 * holds. That matters more than it looks: nearly every element on a page is a
 * container holding hundreds of others, and writing each one out in full to
 * measure it — which this used to do — meant writing the whole page out a
 * dozen times over, once per level of nesting. On a Fraser Hart product page
 * that was two thirds of all the time spent reading it.
 */
function shortElements(roots: PageNode[]): PageNode[] {
  const inPageOrder: PageNode[] = [];
  /** For each of those, in step: how much text it holds, and its text's first character. */
  const solidIn: number[] = [];
  const firstIn: number[] = [];
  interface Frame {
    node: PageNode;
    next: number;
    solid: number;
    first: number;
    /** Where this element sits in `inPageOrder`, or -1 when it is not one we want. */
    slot: number;
  }
  const open: Frame[] = [];
  const cap = LABEL_MAX_LENGTH + 1;
  for (const root of roots) {
    open.push({ node: root, next: 0, solid: 0, first: 0, slot: -1 });
    while (open.length > 0) {
      const frame = open[open.length - 1]!;
      const children = frame.node.children;
      if (children && frame.next < children.length) {
        const child = children[frame.next]!;
        frame.next += 1;
        if (child.type === 'text') {
          // Once an element is known to be too long, and to have a first
          // character, nothing more about its text matters.
          if (frame.solid < cap || frame.first === 0) {
            const solid = solidCharacters(child.data ?? '');
            if (frame.first === 0) frame.first = firstSolid;
            frame.solid = Math.min(cap, frame.solid + solid);
          }
        } else {
          let slot = -1;
          if (child.type === 'tag' && child.name !== undefined && LABEL_TAGS.has(child.name)) {
            slot = inPageOrder.length;
            inPageOrder.push(child);
            solidIn.push(cap);
            firstIn.push(0);
          }
          open.push({ node: child, next: 0, solid: 0, first: 0, slot });
        }
      } else {
        open.pop();
        if (frame.slot >= 0) {
          solidIn[frame.slot] = frame.solid;
          firstIn[frame.slot] = frame.first;
        }
        const parent = open[open.length - 1];
        if (parent) {
          if (parent.first === 0) parent.first = frame.first;
          parent.solid = Math.min(cap, parent.solid + frame.solid);
        }
      }
    }
  }
  return inPageOrder.filter(
    (_, slot) =>
      solidIn[slot]! >= LABEL_MIN_SOLID &&
      solidIn[slot]! <= LABEL_MAX_LENGTH &&
      LABEL_FIRST_LETTERS.has(firstIn[slot]!),
  );
}

export function labelledReference(html: string, $: cheerio.CheerioAPI): string | null {
  const raw = html.match(REFERENCE_KEYS)?.[1]?.trim();
  const fromData = raw ? unescapeData(raw) : null;
  if (fromData && /[0-9]/.test(fromData)) return fromData;

  // Visible text, element by element in the order the page gives them, so a
  // label and its value split across two elements ("<span>Model Number:
  // </span> AT2511-55E") still read as one line. The label must open the
  // element's text, so "Supplier Code M140194" is not read as a "Code".
  for (const element of shortElements($.root().toArray() as unknown as PageNode[])) {
    const line = lineOf(element);
    if (line.length > LABEL_MAX_LENGTH) continue;
    const value = line.match(REFERENCE_LABELS)?.[1];
    if (value && /[0-9]/.test(value)) return value;
  }
  return null;
}

/**
 * A price as a regular-expression fragment: 499 matches "499", "499.0" and
 * "499.00"; 196.5 matches "196.5" and "196.50".
 */
function pricePattern(price: number): string {
  const [whole, fraction = ''] = String(price).split('.');
  return fraction ? `${whole}\\.${fraction}0?` : `${whole}(?:\\.0+)?`;
}

/**
 * Read a price out of the page's raw HTML with the competitor's configured
 * patterns — for sites that publish a previous price only inside embedded
 * data. A pattern that does not compile is skipped rather than failing the
 * whole page: a typo in a config file should cost one optional field, not
 * every price from that competitor.
 */
function firstPatternPrice(
  html: string,
  patterns: string[] | undefined,
  price: number,
): number | null {
  for (const pattern of patterns ?? []) {
    let expression: RegExp;
    try {
      expression = new RegExp(pattern.replaceAll('{price}', pricePattern(price)));
    } catch {
      continue;
    }
    const value = parsePrice(html.match(expression)?.[1]);
    if (value != null) return value;
  }
  return null;
}

/**
 * The text of the first of these selectors to find any. A selector naming
 * something the page does not contain (see pageIndex.ts) is passed over
 * without searching for it: it would have found nothing.
 */
function firstText(
  $: cheerio.CheerioAPI,
  index: PageIndex,
  selectors: string[] | undefined,
): string | null {
  for (const selector of selectors ?? []) {
    if (!couldMatch(index, selector)) continue;
    const element = $(selector).first();
    if (element.length === 0) continue;

    const content = element.attr('content') ?? element.attr('data-price') ?? element.text();
    const text = content?.replace(/\s+/g, ' ').trim();
    if (text) return text;
  }
  return null;
}

/** An element found by the page index, as something cheerio can be asked about. */
function wrap($: cheerio.CheerioAPI, node: PageNode) {
  return $(node as unknown as Parameters<cheerio.CheerioAPI>[0]);
}

/** Is there anything on the page this selector matches? */
function present($: cheerio.CheerioAPI, index: PageIndex, selector: string): boolean {
  const tag = plainTag(selector);
  if (tag) return index.tags.has(tag);
  return couldMatch(index, selector) && $(selector).length > 0;
}

/** Flatten schema.org graphs so @graph / arrays / nested nodes are all reachable. */
function collectJsonLdNodes($: cheerio.CheerioAPI, index: PageIndex): Record<string, unknown>[] {
  const nodes: Record<string, unknown>[] = [];

  const visit = (value: unknown, depth = 0): void => {
    if (depth > 6 || value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const node = value as Record<string, unknown>;
    nodes.push(node);
    for (const key of ['@graph', 'offers', 'mainEntity', 'itemListElement', 'hasVariant']) {
      if (key in node) visit(node[key], depth + 1);
    }
  };

  for (const script of index.structuredData) {
    const raw = wrap($, script).contents().text().trim();
    if (!raw) continue;
    try {
      visit(JSON.parse(raw));
    } catch {
      // Malformed JSON-LD is common; selectors remain as the fallback path.
    }
  }

  return nodes;
}

function typeOf(node: Record<string, unknown>): string[] {
  const raw = node['@type'];
  if (typeof raw === 'string') return [raw.toLowerCase()];
  if (Array.isArray(raw)) return raw.filter((t): t is string => typeof t === 'string').map((t) => t.toLowerCase());
  return [];
}

function asString(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number') return String(value);
  if (value && typeof value === 'object') {
    const named = value as Record<string, unknown>;
    if (typeof named.name === 'string') return named.name.trim() || null;
    if (typeof named['@value'] === 'string') return (named['@value'] as string).trim() || null;
  }
  return null;
}

interface JsonLdProduct {
  title: string | null;
  price: number | null;
  currency: string | null;
  availability: string | null;
  ean: string | null;
  gtin: string | null;
  mpn: string | null;
  sku: string | null;
  brand: string | null;
  attributes: SpecAttributes;
}

function extractFromJsonLd($: cheerio.CheerioAPI, index: PageIndex): JsonLdProduct | null {
  const nodes = collectJsonLdNodes($, index);
  const product = nodes.find((node) => typeOf(node).some((t) => t === 'product' || t === 'individualproduct'));
  if (!product) return null;

  const offerNode =
    nodes.find((node) => typeOf(node).some((t) => t === 'offer' || t === 'aggregateoffer')) ?? null;

  const price =
    parsePrice(asString(offerNode?.price)) ??
    parsePrice(asString(offerNode?.lowPrice)) ??
    parsePrice(asString((offerNode?.priceSpecification as Record<string, unknown>)?.price));

  const attributes: SpecAttributes = {};
  const properties = product.additionalProperty;
  if (Array.isArray(properties)) {
    for (const entry of properties) {
      if (!entry || typeof entry !== 'object') continue;
      const property = entry as Record<string, unknown>;
      const name = asString(property.name);
      const value = asString(property.value);
      if (name && value) attributes[canonicalAttributeName(name)] = value;
    }
  }
  for (const [key, target] of [
    ['color', 'dial_colour'],
    ['material', 'case_material'],
    ['size', 'case_size'],
    ['model', 'model'],
  ] as const) {
    const value = asString(product[key]);
    if (value && !attributes[target]) attributes[target] = value;
  }

  const gtin =
    asString(product.gtin13) ??
    asString(product.gtin) ??
    asString(product.gtin14) ??
    asString(product.gtin12) ??
    asString(product.gtin8);
  const mpn = asString(product.mpn);
  const sku = asString(product.sku) ?? asString(product.productID);

  return {
    title: asString(product.name),
    price: price ?? null,
    currency: asString(offerNode?.priceCurrency) ?? asString(product.priceCurrency),
    availability: asString(offerNode?.availability),
    ean: gtin ?? mpn ?? sku,
    gtin,
    mpn,
    sku,
    brand: asString(product.brand),
    attributes,
  };
}

function interpretAvailability(text: string | null): boolean | null {
  if (!text) return null;
  const value = text.toLowerCase();
  if (/outofstock|out of stock|sold\s*out|unavailable|discontinued/.test(value)) return false;
  if (/instock|in stock|available|limitedavailability|preorder|pre-order|backorder/.test(value)) return true;
  return null;
}

function isRetailerName(brand: string, competitor: Competitor): boolean {
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
  const value = plain(brand);
  return value === plain(competitor.slug) || value === plain(competitor.display_name);
}

/**
 * The two ways of turning a page's HTML into a tree to read from.
 *
 * The careful way repairs the HTML exactly as a browser would. It is also
 * slow: 60 to 180 milliseconds for one product page of these retailers
 * (0.6 to 1.6 MB each, most of it script), measured 24 December 2026. On the
 * free Render plan the app has a tenth of a processor, so that alone was one
 * to two seconds per page with the whole app unable to answer anything else
 * meanwhile, and it — not the pause between requests — set the pace of a full
 * check.
 *
 * The quick way takes the HTML as written and is about ten times faster. The
 * two build the same tree for well-formed HTML and gave identical readings on
 * every real product page tried (see CLAUDE.md). They can differ where the
 * HTML is broken and a browser quietly repairs it, which is why the quick one
 * is never the last word: see extractListing.
 */
export function readListingWith(
  parser: 'quick' | 'careful',
  competitor: Competitor,
  page: FetchedPage,
): ExtractedListing {
  const tree = parser === 'quick' ? cheerio.load(page.html, { xml: { xmlMode: false } }) : cheerio.load(page.html);
  return readListing(competitor, page, tree);
}

/**
 * How the quick reader is kept honest.
 *
 * Where it does go wrong the danger is a sale, a stock level or a previous
 * price that looks fine and is not. So for every competitor the first page
 * read after the app starts, and one in every hundred after that, is read the
 * careful way as well. If the two ever disagree, the careful reading is the
 * one used and that competitor is read the careful way from then on: slower,
 * and right.
 *
 * Only the first page, not the first few: on the free plan a careful read
 * takes a couple of seconds while the app is still warming up, and three per
 * competitor cost the first half minute of a check nearly all its pages.
 */
const THEN_ONE_IN = 100;

interface QuickRecord {
  pages: number;
  trusted: boolean;
}

const quickRecords = new Map<string, QuickRecord>();

/** Is this competitor still read the quick way? */
export function quickReaderTrusted(slug: string): boolean {
  return quickRecords.get(slug)?.trusted ?? true;
}

/**
 * The fields two readings of one page disagree on. The delivery time is left
 * out: it is worked out from the raw HTML and the clock, not from the tree, so
 * a difference there is only ever midnight passing between the two readings.
 */
function disagreements(quick: ExtractedListing, careful: ExtractedListing): string[] {
  return (Object.keys(careful) as (keyof ExtractedListing)[]).filter(
    (field) =>
      field !== 'leadText' &&
      field !== 'leadDays' &&
      JSON.stringify(quick[field]) !== JSON.stringify(careful[field]),
  );
}

/**
 * Turn a fetched product page into a listing. Throws a typed ScrapeError when the
 * page can't be understood, so a competitor layout change surfaces as a scrape
 * error rather than a silently wrong price (Spec §5.4).
 *
 * The page is read the quick way first. If that fails for any reason it is
 * read again the careful way, so "there is no price here" is always the
 * careful parser's verdict and never an accident of how the HTML was written.
 */
export function extractListing(competitor: Competitor, page: FetchedPage): ExtractedListing {
  let record = quickRecords.get(competitor.slug);
  if (!record) {
    record = { pages: 0, trusted: true };
    quickRecords.set(competitor.slug, record);
  }
  if (!record.trusted) return readListingWith('careful', competitor, page);

  let quick: ExtractedListing;
  try {
    quick = readListingWith('quick', competitor, page);
  } catch {
    return readListingWith('careful', competitor, page);
  }

  record.pages += 1;
  if (record.pages !== 1 && record.pages % THEN_ONE_IN !== 0) return quick;

  const stopTrusting = (what: string): void => {
    record.trusted = false;
    logger.warn(
      'extract',
      `[${competitor.slug}] the quick page reader disagreed with the careful one on ${page.finalUrl} (${what}). ` +
        'The careful reading was used, and this competitor is read that way until the app restarts.',
    );
  };
  let careful: ExtractedListing;
  try {
    careful = readListingWith('careful', competitor, page);
  } catch (err) {
    stopTrusting(`the careful one found no product: ${(err as Error).message}`);
    throw err;
  }
  const differs = disagreements(quick, careful);
  if (differs.length === 0) return quick;
  stopTrusting(differs.map((field) => `${field}: ${JSON.stringify(quick[field as keyof ExtractedListing])} against ${JSON.stringify(careful[field as keyof ExtractedListing])}`).join('; '));
  return careful;
}

function readListing(competitor: Competitor, page: FetchedPage, $: cheerio.CheerioAPI): ExtractedListing {
  const config = competitor.config.product ?? {};
  const selectors = config.selectors ?? {};
  // One walk over the page; nearly everything below is answered from it.
  const index = indexPage($.root().toArray() as unknown as PageNode[]);

  // A page that redirected away from the product URL (to search, or a category)
  // is a dead listing, not a price of zero.
  const sanity = config.sanityContains ?? [];
  if (sanity.length > 0 && !sanity.some((selector) => present($, index, selector))) {
    throw new ScrapeError(
      'layout_changed',
      `None of the expected product-page markers (${sanity.join(', ')}) were present on ${page.finalUrl}. ` +
        'The page layout has probably changed — selectors need review before these prices can be trusted.',
      { url: page.finalUrl, retryable: false },
    );
  }

  const jsonLd = config.useJsonLd === false ? null : extractFromJsonLd($, index);

  const fromSelectors = (name: 'price' | 'wasPrice' | 'availability' | 'promoBadge' | 'ean' | 'title') =>
    firstText($, index, selectors[name]);

  // The selectors are the fallback for a price: asked only when the page's
  // own data did not give one.
  const structuredPrice = jsonLd?.price ?? null;
  const selectorPrice = structuredPrice != null ? null : parsePrice(fromSelectors('price'));
  const price = structuredPrice ?? selectorPrice;
  const source: ExtractedListing['source'] =
    structuredPrice != null ? 'json-ld' : selectorPrice != null ? 'selector' : 'none';

  /** What the page says the product is, whether or not it gives a price. */
  const named = (): NamedProduct => {
    // A configured selector is the fallback for a barcode only, so it is asked
    // only when the page's own data gave none.
    const selectorEan = jsonLd?.gtin != null ? null : fromSelectors('ean');
    // The maker's reference as the page labels it for shoppers. Preferred over
    // the structured `mpn` when that is missing or is just the retailer's own
    // stock number repeated (Ernest Jones and H.Samuel put their item number in
    // both `mpn` and `sku`, and the real reference only under "Model Number").
    // When the structured one is a real reference it wins regardless, so the
    // page is not searched for a label it would not use.
    const structuredMpn = jsonLd?.mpn ?? null;
    const structuredIsStockCode =
      structuredMpn != null && jsonLd?.sku != null && identKey(structuredMpn) === identKey(jsonLd.sku);
    const labelled = !structuredMpn || structuredIsStockCode ? labelledReference(page.html, $) : null;
    const mpn = labelled ?? structuredMpn;

    return {
      title:
        jsonLd?.title ??
        fromSelectors('title') ??
        ((index.headings[0] ? wrap($, index.headings[0]).text().replace(/\s+/g, ' ').trim() : '') || null),
      ean: usableCode(jsonLd?.ean ?? selectorEan),
      // It was written to find a barcode, and guessing which kind of code it
      // found would be worse than leaving the reference blank.
      gtin: usableCode(jsonLd?.gtin ?? (looksLikeGtin(selectorEan) ? selectorEan : null)),
      mpn: mpn ? unescapeData(mpn) : mpn,
      sku: jsonLd?.sku ?? null,
      // A structured brand that is just the retailer's own name says nothing
      // about the product.
      brand:
        jsonLd?.brand && !isRetailerName(jsonLd.brand, competitor)
          ? jsonLd.brand
          : (brandFromData(page.html) ?? null),
    };
  };
  /** The same, for a page without a price: nothing unless it can be told which product it is. */
  const unpriced = (): NamedProduct | undefined => {
    const product = named();
    return (product.gtin ?? product.mpn ?? product.sku) != null ? product : undefined;
  };

  if (price == null) {
    throw new ScrapeError(
      'no_price_found',
      `No price found on ${page.finalUrl}. Tried JSON-LD and selectors [${(selectors.price ?? []).join(', ')}]. ` +
        'Either the listing is gone or the page layout has changed.',
      { url: page.finalUrl, retryable: false, product: unpriced() },
    );
  }
  if (price <= 0 || price > MAX_PLAUSIBLE_PRICE) {
    throw new ScrapeError(
      'implausible_price',
      `Extracted price ${price} from ${page.finalUrl} is outside the plausible range — refusing to record it.`,
      { url: page.finalUrl, retryable: false, product: unpriced() },
    );
  }

  const wasPrice =
    parsePrice(fromSelectors('wasPrice')) ?? firstPatternPrice(page.html, config.patterns?.wasPrice, price);
  const availabilityText = fromSelectors('availability') ?? jsonLd?.availability ?? null;
  const promoBadge = fromSelectors('promoBadge');

  const attributes: SpecAttributes = { ...(jsonLd?.attributes ?? {}) };
  // Spec tables: <dt>/<dd> and two-cell <tr> are the two common shapes.
  for (const term of index.terms) {
    const element = wrap($, term);
    const key = element.text().replace(/\s+/g, ' ').trim();
    const value = element.next('dd').text().replace(/\s+/g, ' ').trim();
    if (key && value && key.length < 60) attributes[canonicalAttributeName(key)] ??= value;
  }
  for (const row of index.rows) {
    const cells = wrap($, row).find('th, td');
    if (cells.length !== 2) continue;
    const key = $(cells[0]).text().replace(/\s+/g, ' ').trim();
    const value = $(cells[1]).text().replace(/\s+/g, ' ').trim();
    if (key && value && key.length < 60) attributes[canonicalAttributeName(key)] ??= value;
  }

  const inStock = interpretAvailability(availabilityText);
  const lead = readLeadTime(page.html, { inStock, availabilityText });

  return {
    ...named(),
    leadText: lead?.text ?? null,
    leadDays: lead?.days ?? null,
    price,
    wasPrice: wasPrice && wasPrice > price ? wasPrice : null,
    currency: jsonLd?.currency ?? 'GBP',
    promo: Boolean(promoBadge) || (wasPrice != null && wasPrice > price),
    inStock,
    availabilityText,
    attributes,
    source,
  };
}

export interface SearchResult {
  url: string;
  title: string;
  price: number | null;
}

/** Parse a competitor search-results page into candidate listings (Spec §5.4). */
export function extractSearchResults(competitor: Competitor, page: FetchedPage): SearchResult[] {
  const $ = cheerio.load(page.html);
  const config = competitor.config.search ?? {};
  const maxCandidates = config.maxCandidates ?? 10;
  const results: SearchResult[] = [];
  const seen = new Set<string>();

  const containerSelector = (config.resultItem ?? []).join(', ');
  if (!containerSelector) return results;

  $(containerSelector).each((_, element) => {
    if (results.length >= maxCandidates) return false;

    const item = $(element);
    const linkSelector = (config.resultLink ?? ['a']).join(', ');
    const href = item.find(linkSelector).first().attr('href') ?? item.attr('href');
    if (!href) return;

    let absolute: string;
    try {
      absolute = new URL(href, competitor.base_url).toString();
    } catch {
      return;
    }
    if (seen.has(absolute)) return;
    seen.add(absolute);

    const titleSelector = (config.resultTitle ?? []).join(', ');
    const title =
      (titleSelector ? item.find(titleSelector).first().text() : '') ||
      item.find('a').first().attr('title') ||
      item.text();

    const priceSelector = (config.resultPrice ?? []).join(', ');
    const price = priceSelector ? parsePrice(item.find(priceSelector).first().text()) : null;

    results.push({
      url: absolute,
      title: title.replace(/\s+/g, ' ').trim().slice(0, 300),
      price,
    });
    return;
  });

  return results;
}
