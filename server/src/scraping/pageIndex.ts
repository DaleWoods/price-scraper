import { parse, type Selector } from 'css-what';

/**
 * One walk over a parsed page that answers most of what reading a listing
 * asks of it.
 *
 * Reading a product page asks a good many questions of its tree: is there an
 * `h1`, where is the structured data, are there spec tables, and does any of
 * the two dozen fallback selectors in the competitor's config match anything.
 * Asked the ordinary way, each question walks the whole page — and these pages
 * run to five thousand elements — so two dozen questions were two dozen walks.
 * On the free Render plan, where the app has a tenth of a processor, that was
 * about a tenth of a second per page for answers that are nearly all "no".
 *
 * So the page is walked once, noting every tag name, class, id and attribute
 * name that occurs on it, and collecting the handful of elements that are
 * always wanted. A selector that needs a class the page does not contain
 * cannot match, and is answered without looking. Only a selector that could
 * match is put to the real selector engine, which stays the judge of whether
 * it does.
 */

/** The little of a page's tree this needs, whichever parser built it. */
export interface PageNode {
  type: string;
  name?: string;
  data?: string;
  attribs?: Record<string, string>;
  children?: PageNode[];
}

export interface PageIndex {
  /** Every tag name, class, id and attribute name that occurs anywhere on the page. */
  tags: Set<string>;
  classes: Set<string>;
  ids: Set<string>;
  attributes: Set<string>;
  /** Every `h1`, in page order. */
  headings: PageNode[];
  /** Every `<script type="application/ld+json">`, in page order. */
  structuredData: PageNode[];
  /** Every `dt` inside a `dl`, and every `tr` inside a `table`, in page order. */
  terms: PageNode[];
  rows: PageNode[];
}

const isElement = (node: PageNode): boolean =>
  node.type === 'tag' || node.type === 'script' || node.type === 'style';

/**
 * Elements whose contents are not part of the page a shopper sees. A browser
 * running scripts treats what is inside them as plain text, never as markup:
 * a "Sale" badge or an "Out of stock" line inside a <noscript> is there for
 * browsers without JavaScript and is not on the page.
 *
 * The careful parser follows that rule and the quick one does not, so without
 * this the quick one would report a sale or a stock level the careful one
 * would not. (Scripts, styles, text areas and titles both treat alike.)
 */
const NOT_ON_THE_PAGE = new Set(['noscript', 'iframe', 'noembed', 'noframes']);

/** Marks the end of an element's contents while walking, so "inside a table" can be undone. */
type Leaving =
  | { leaving: 'dl' | 'table' }
  /** A <template> holds a separate document: nothing in it is inside the list or table around it. */
  | { leaving: 'document'; lists: number; tables: number };

/**
 * Walk the page once and note what is on it.
 *
 * The walk also empties the elements in NOT_ON_THE_PAGE, so that nothing read
 * from the page afterwards — by selector or by text — can come from one.
 */
export function indexPage(roots: PageNode[]): PageIndex {
  const index: PageIndex = {
    tags: new Set(),
    classes: new Set(),
    ids: new Set(),
    attributes: new Set(),
    headings: [],
    structuredData: [],
    terms: [],
    rows: [],
  };
  let insideLists = 0;
  let insideTables = 0;

  const pending: (PageNode | Leaving)[] = [...roots].reverse();
  while (pending.length > 0) {
    const item = pending.pop()!;
    if ('leaving' in item) {
      if (item.leaving === 'document') {
        insideLists = item.lists;
        insideTables = item.tables;
      } else if (item.leaving === 'dl') insideLists -= 1;
      else insideTables -= 1;
      continue;
    }
    const node = item;
    if (node.type === 'root') {
      pending.push({ leaving: 'document', lists: insideLists, tables: insideTables });
      insideLists = 0;
      insideTables = 0;
    } else if (isElement(node)) {
      const name = node.name ?? '';
      index.tags.add(name);
      if (NOT_ON_THE_PAGE.has(name)) node.children = [];
      const attribs = node.attribs;
      if (attribs) {
        for (const attribute in attribs) {
          index.attributes.add(attribute);
          if (attribute === 'class') {
            const value = attribs[attribute]!;
            // Most elements carry a single class: nothing to split.
            if (!/\s/.test(value)) index.classes.add(value);
            else for (const token of value.split(/\s+/)) if (token) index.classes.add(token);
          } else if (attribute === 'id') {
            index.ids.add(attribs[attribute]!);
          }
        }
      }
      if (name === 'h1') index.headings.push(node);
      else if (name === 'dt' && insideLists > 0) index.terms.push(node);
      else if (name === 'tr' && insideTables > 0) index.rows.push(node);
      // The selector engine compares a `type` attribute without regard to
      // case in an HTML page, so this does too.
      else if (name === 'script' && attribs?.type?.toLowerCase() === 'application/ld+json') {
        index.structuredData.push(node);
      }
      if (name === 'dl') {
        insideLists += 1;
        pending.push({ leaving: 'dl' });
      } else if (name === 'table') {
        insideTables += 1;
        pending.push({ leaving: 'table' });
      }
    }
    const children = node.children;
    if (children) for (let at = children.length - 1; at >= 0; at -= 1) pending.push(children[at]!);
  }
  return index;
}

/** What each selector needs the page to contain, worked out once per selector. */
const parsed = new Map<string, Selector[][] | null>();

function alternativesOf(selector: string): Selector[][] | null {
  let alternatives = parsed.get(selector);
  if (alternatives === undefined) {
    try {
      alternatives = parse(selector);
    } catch {
      // Not a selector this can read. Null means "cannot tell": the selector
      // engine is asked, and reports the fault exactly as it always did.
      alternatives = null;
    }
    parsed.set(selector, alternatives);
  }
  return alternatives;
}

/**
 * Could this one alternative (the part of a selector between commas) match
 * anything on the page? False only when it names a tag, class, id or
 * attribute the page does not contain at all.
 */
function alternativeCouldMatch(index: PageIndex, alternative: Selector[]): boolean {
  for (const part of alternative) {
    if (part.type === 'tag') {
      if (part.namespace != null) return true;
      if (!index.tags.has(part.name.toLowerCase())) return false;
    } else if (part.type === 'attribute') {
      if (part.namespace != null) return true;
      // "[stock!=none]" also matches an element with no such attribute.
      if (part.action === 'not') continue;
      const name = part.name.toLowerCase();
      // An empty value is not the name of any class, but the selector engine
      // finds something to match it with. Leave that to the engine.
      if (part.action === 'element' && part.value === '') continue;
      // Asked outright to disregard case: the plain lookups below cannot
      // answer that. ("quirks" means "only in a quirks-mode document", which
      // this app never declares a page to be, so it is an exact comparison.)
      const exact = part.ignoreCase !== true;
      if (name === 'class' && part.action === 'element' && exact) {
        if (!index.classes.has(part.value)) return false;
      } else if (name === 'id' && part.action === 'equals' && exact) {
        if (!index.ids.has(part.value)) return false;
      } else if (!index.attributes.has(name)) {
        return false;
      }
    }
    // Anything else — ":not(...)", ":first-child", ">" and the like — rules
    // nothing out.
  }
  return true;
}

/**
 * False when `selector` cannot match anything on the indexed page. True means
 * only that it might: ask the selector engine.
 */
export function couldMatch(index: PageIndex, selector: string): boolean {
  const alternatives = alternativesOf(selector);
  if (alternatives === null) return true;
  return alternatives.some((alternative) => alternativeCouldMatch(index, alternative));
}

/** A selector that is just a tag name ("h1"), which the index answers outright. */
export function plainTag(selector: string): string | null {
  const text = selector.trim();
  return /^[a-z][a-z0-9]*$/i.test(text) ? text.toLowerCase() : null;
}
