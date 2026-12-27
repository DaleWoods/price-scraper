/** Open/extensible spec attributes from the master catalogue export (Spec §5.1). */
export type SpecAttributes = Record<string, string>;

export interface Product {
  id: number;
  internal_sku: string;
  brand: string;
  product_name: string;
  ean_mpn: string | null;
  /**
   * The barcode and the manufacturer reference, held separately. `ean_mpn`
   * above is whichever of the two the feed preferred and predates these; both
   * are optional because some queries written before migration 021 do not
   * select them.
   */
  gtin?: string | null;
  mpn?: string | null;
  /** The product's main photo on our site, from the feed or the product page. */
  image_url?: string | null;
  /** Null until a price file supplies it — the catalogue export carries no prices. */
  our_price: number | null;
  /**
   * Our pre-promotion price at the fascia in context, and whether the live
   * price is a reduction. Both come from the feed and decide whether a
   * comparison is like for like: being cheaper only because we are running a
   * sale is a position that reverses when the promotion ends.
   */
  our_was_price?: number | null;
  our_on_sale?: boolean | null;
  /**
   * Our stock at that site: true with a live price; false when the feed says
   * it is out of stock (its price is then in `our_out_of_stock_price`, shown
   * but not compared); null when that site's feed gives no price at all.
   */
  our_in_stock?: boolean | null;
  our_out_of_stock_price?: number | null;
  /** How soon it arrives, as our own product page states it, and that in days. */
  our_lead_text?: string | null;
  our_lead_days?: number | null;
  /** 'feed', or 'manual' for one typed in or looked up that no feed has mentioned. */
  source?: 'feed' | 'manual';
  currency: string;
  category: string | null;
  our_product_url: string | null;
  specs: SpecAttributes;
  created_at: string;
  updated_at: string;
}

/**
 * A competitor is a row plus a JSONB config blob — adding a retailer is
 * configuration, not code (Spec §5.2). See competitors/*.json for the shape.
 */
export interface CompetitorConfig {
  /** Regular expression, tested against a URL's path, that picks out product pages. */
  productUrlPattern?: string;
  /**
   * Where candidate listings come from. 'sitemap' walks the URLs the site
   * publishes for crawlers; 'search' uses their on-site search, which every
   * competitor we have looked at disallows in robots.txt.
   */
  discovery?: 'sitemap' | 'search';
  /**
   * 'http' uses fetch + cheerio; 'browser' uses Playwright for JS-rendered
   * pages; 'auto' tries HTTP first and escalates to the browser only when the
   * HTTP response turns out not to be extractable (Spec §5.4 — the browser is
   * "slower and heavier", so it is the fallback, not the default).
   */
  rendering: 'http' | 'browser' | 'auto';
  /**
   * Which user agent to present. 'bot' (the default) sends our own named,
   * contactable crawler string on every transport. 'browser' sends a normal
   * Chrome string, but only on the browser transport — where the fetch really
   * is Chromium — for sites whose edge rules reject non-browser agents
   * outright. robots.txt is evaluated against the bot identity either way.
   */
  identity?: 'bot' | 'browser';
  /**
   * Whether a block against this competitor may be retried through the paid
   * unblocking backend. 'auto' (the default) allows it when one is configured
   * and the block is the kind a backend can get past; 'never' opts the
   * competitor out entirely, which is how you stop paying for a source that
   * is not worth it.
   */
  unblocker?: 'auto' | 'never';
  userAgent?: string;
  rateLimit?: {
    minDelayMs?: number;
    jitterMs?: number;
    maxConcurrent?: number;
  };
  retry?: {
    attempts?: number;
    backoffMs?: number;
  };
  product?: {
    /** Regular expressions run against raw HTML; see competitorRegistry.ts. */
    patterns?: { wasPrice?: string[] };
    /** Prefer schema.org JSON-LD when the site publishes it — far more stable than CSS. */
    useJsonLd?: boolean;
    selectors?: {
      title?: string[];
      price?: string[];
      wasPrice?: string[];
      availability?: string[];
      promoBadge?: string[];
      ean?: string[];
    };
    /** Page must contain one of these for the scrape to be trusted; else it's an error. */
    sanityContains?: string[];
  };
  search?: {
    resultItem?: string[];
    resultLink?: string[];
    resultTitle?: string[];
    resultPrice?: string[];
    maxCandidates?: number;
  };
}

export interface Competitor {
  id: number;
  slug: string;
  display_name: string;
  base_url: string;
  search_url_pattern: string;
  brands: string[];
  enabled: boolean;
  scrape_frequency: string;
  config: CompetitorConfig;
  /** Where the cached logo came from; null until one has been fetched. */
  logo_url: string | null;
  logo_fetched_at: string | null;
  logo_error: string | null;
  /** Whether bytes are cached. The bytes themselves are served by their own
   *  endpoint rather than inlined into every competitor payload. */
  has_logo: boolean;
  created_at: string;
  updated_at: string;
}

/** 'gone': it was the right product, until they took the page down. */
export type MatchStatus = 'pending' | 'confirmed' | 'rejected' | 'gone';
export type MatchTier = 'ean_mpn_exact' | 'brand_spec_attributes' | 'fuzzy_name_specs' | 'manual';

export interface ProductMatch {
  id: number;
  product_id: number;
  competitor_id: number;
  competitor_url: string;
  competitor_title: string | null;
  competitor_ean: string | null;
  confidence: number;
  match_tier: MatchTier;
  status: MatchStatus;
  evidence: MatchEvidence;
  confirmed_at: string | null;
  confirmed_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface MatchEvidence {
  tier?: MatchTier;
  gatesPassed?: string[];
  gatesFailed?: string[];
  attributeHits?: { attribute: string; weight: string; ours: string; theirs: string }[];
  attributeMisses?: { attribute: string; weight: string; ours: string; theirs: string }[];
  nameSimilarity?: number;
  notes?: string[];
}

export interface PriceObservation {
  id: number;
  product_id: number;
  competitor_id: number;
  match_id: number | null;
  scrape_run_id: number | null;
  price: number | null;
  was_price: number | null;
  currency: string;
  promo: boolean;
  in_stock: boolean | null;
  availability_text: string | null;
  source_url: string;
  observed_at: string;
}

export type PricePosition = 'lower' | 'equal' | 'higher';

/** One row of the comparison view (Spec §5.5). */
/**
 * Whether a price comparison is like for like.
 *
 * "We are cheaper" means something entirely different depending on who is on
 * promotion. Cheaper at full price against their full price is a real
 * position; cheaper only because we are running a sale against their regular
 * price is a temporary one that reverses the moment the promotion ends. The
 * two were indistinguishable until now, which made any reading of the overall
 * position unreliable in exactly the weeks — Black Friday, mid-season sale —
 * when people most want to look at it.
 */
export type ComparisonBasis =
  | 'like_for_like'
  | 'ours_promotional'
  | 'theirs_promotional'
  | 'both_promotional';

/** One competitor's latest price for a product, and how we compare to it. */
export interface RowCompetitorPrice {
  competitorId: number;
  competitorName: string;
  price: number | null;
  /** Their pre-promotion price, when they publish one. */
  wasPrice: number | null;
  /** True when they are presenting this as a reduction. */
  promo: boolean;
  /** Null: their page did not say. */
  inStock: boolean | null;
  /** How soon it arrives, as their page states it, and that in days. */
  leadText: string | null;
  leadDays: number | null;
  position: PricePosition | null;
  /** Whether this particular comparison is like for like. */
  basis: ComparisonBasis;
  deltaAbs: number | null;
  deltaPct: number | null;
  observedAt: string;
  /** The page the price was read from. */
  sourceUrl: string | null;
}

/**
 * Where one product stands, as one of nine facts. Every product is exactly
 * one of them, so the counts of each always add up to the whole.
 */
export type Standing =
  /** The cheapest competitor with it in stock charges less than us, the same, or more. */
  | 'higher'
  | 'equal'
  | 'lower'
  /** Every competitor whose price we have is out of stock. */
  | 'unavailable'
  /** A competitor lists it, but its page has not given a price we could read. */
  | 'listed'
  /** Our own site is out of stock, so there is no live price of ours to compare. */
  | 'ours_out_of_stock'
  /** Our feed gives no price for it at this site. */
  | 'no_price'
  /** Looked for at every competitor; none sells it. */
  | 'not_sold'
  /** Not looked for at every competitor yet. */
  | 'not_checked';

export interface ComparisonRow {
  product: Product;
  standing: Standing;
  /** The cheapest competitor that has it in stock. */
  bestCompetitorPrice: number | null;
  bestCompetitorId: number | null;
  bestCompetitorName: string | null;
  /** When that price was read. */
  observedAt: string | null;
  /** Our live price minus theirs, and that as a share of ours. Null unless both can be bought today. */
  deltaAbs: number | null;
  deltaPct: number | null;
  /**
   * Every competitor holding a price for this product, not only the cheapest.
   * The fields above answer "is anybody cheaper"; this answers "who, and where
   * does everyone else sit".
   */
  competitors: RowCompetitorPrice[];
  /** Competitors that list it but whose page has not given a price, and that page. */
  listedNoPrice: { competitorId: number; url: string }[];
  /** Competitors whose last check of it failed, and what went wrong. */
  couldNotCheck: { competitorId: number; reason: string | null }[];
  /**
   * Competitors it has been properly looked for at. One of these with neither
   * a price nor a listing does not sell it; one that is missing from here has
   * simply not been checked yet.
   */
  lookedFor: number[];
}

export interface ScrapeRun {
  id: number;
  trigger: string;
  status: 'running' | 'completed' | 'failed';
  competitor_id: number | null;
  /** Set when the run was scoped to a single product for testing. */
  product_id: number | null;
  /** Set instead of product_id when the run was scoped to an uploaded list of several products. */
  product_count: number | null;
  /** The name of whoever started it. Null for one the app started itself. */
  started_by: string | null;
  ok_count: number;
  error_count: number;
  skipped_count: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}
