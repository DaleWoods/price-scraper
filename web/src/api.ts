export interface Product {
  id: number;
  internal_sku: string;
  brand: string;
  product_name: string;
  ean_mpn: string | null;
  gtin?: string | null;
  mpn?: string | null;
  /** Null when the site has no live price for it: out of stock, or none in the feed. */
  our_price: number | null;
  /** Our pre-promotion price, and whether the live price is a reduction. */
  our_was_price?: number | null;
  our_on_sale?: boolean | null;
  /** false: this site lists it as out of stock. null: not known. */
  our_in_stock?: boolean | null;
  /** Out of stock: what the site still shows as its price. */
  our_out_of_stock_price?: number | null;
  /** How soon it arrives, as our product page says it, and that in days. */
  our_lead_text?: string | null;
  our_lead_days?: number | null;
  /** 'manual': typed in or looked up, and in none of our feeds. */
  source?: 'feed' | 'manual';
  currency: string;
  category: string | null;
  our_product_url: string | null;
  /** The product's main photo on our site, when one has been saved. */
  image_url?: string | null;
  specs: Record<string, string>;
}

export type PricePosition = 'lower' | 'equal' | 'higher';

/** One competitor's latest price for a product, and how we compare to it. */
/** Whether a comparison is like for like, or distorted by a promotion. */
export type ComparisonBasis =
  | 'like_for_like'
  | 'ours_promotional'
  | 'theirs_promotional'
  | 'both_promotional';

export interface RowCompetitorPrice {
  competitorId: number;
  competitorName: string;
  price: number | null;
  wasPrice: number | null;
  promo: boolean;
  inStock: boolean | null;
  position: PricePosition | null;
  basis: ComparisonBasis;
  /** Our price minus theirs, and that as a share of ours. */
  deltaAbs: number | null;
  deltaPct: number | null;
  /** How soon it arrives, as their page says it, and that in days. */
  leadText: string | null;
  leadDays: number | null;
  observedAt: string;
  /** The competitor page the price was read from. */
  sourceUrl: string | null;
}

/**
 * Where one product stands, as one of nine facts. Every product is exactly one
 * of them. What each means, in words, is in standing.ts.
 */
export type Standing =
  | 'higher'
  | 'equal'
  | 'lower'
  | 'unavailable'
  | 'listed'
  | 'ours_out_of_stock'
  | 'no_price'
  | 'not_sold'
  | 'not_checked';

/** A check in progress can also be waiting for an answer, or not have got one. */
export type LookupStanding = Standing | 'checking' | 'could_not_check';

export interface ComparisonRow {
  product: Product;
  standing: Standing;
  /** The cheapest competitor that has it in stock. */
  bestCompetitorPrice: number | null;
  bestCompetitorId: number | null;
  bestCompetitorName: string | null;
  observedAt: string | null;
  /** Our live price minus theirs. Null unless both can be bought today. */
  deltaAbs: number | null;
  deltaPct: number | null;
  /** Every competitor carrying a price for this product, not just the cheapest. */
  competitors: RowCompetitorPrice[];
  /** Competitors that list it but whose page has not given a price. */
  listedNoPrice: { competitorId: number; url: string }[];
  /** Competitors whose last check of it failed, and what went wrong. */
  couldNotCheck: { competitorId: number; reason: string | null }[];
  /** Competitors it has been looked for at, by id. */
  lookedFor: number[];
}

/** A competitor that is switched on: one column of the table. */
export interface WatchedCompetitor {
  id: number;
  name: string;
  slug: string;
  hasLogo: boolean;
}

export interface ComparisonResponse {
  rows: ComparisonRow[];
  /** How many products are being shown, of which `rows` is the first page. */
  total: number;
  /** How many the site, brand, category and search select, in whichever state. */
  products: number;
  /** How many of those are in each state. They add up to `products`. */
  counts: Record<Standing, number>;
  competitors: WatchedCompetitor[];
}

export interface MatchEvidence {
  tier?: string;
  gatesPassed?: string[];
  gatesFailed?: string[];
  attributeHits?: { attribute: string; weight: string; ours: string; theirs: string }[];
  attributeMisses?: { attribute: string; weight: string; ours: string; theirs: string }[];
  nameSimilarity?: number;
  notes?: string[];
}

export interface MatchRow {
  id: number;
  /** Set when the page stopped being the product we matched. */
  flagged_at?: string | null;
  flag_reason?: string | null;
  product_id: number;
  competitor_id: number;
  competitor_url: string;
  competitor_title: string | null;
  competitor_ean: string | null;
  confidence: number;
  match_tier: string;
  status: 'pending' | 'confirmed' | 'rejected';
  evidence: MatchEvidence;
  internal_sku: string;
  brand: string;
  product_name: string;
  our_price: number | null;
  currency: string;
  category: string | null;
  ean_mpn: string | null;
  specs: Record<string, string>;
  competitor_name: string;
  competitor_slug: string;
}

/**
 * One row from GET /api/products/:id/history — snake_case, matching the SQL
 * column aliases in getProductHistory directly rather than the camelCase shape
 * `getComparison` maps its rows into. The two are genuinely different shapes;
 * do not merge them.
 */
export interface ProductHistoryEntry {
  id: number;
  competitor_id: number;
  competitor_name: string;
  competitor_slug: string;
  competitor_has_logo: boolean;
  price: number | null;
  was_price: number | null;
  promo: boolean;
  in_stock: boolean | null;
  source_url: string;
  observed_at: string;
}

/** What one competitor has for one product. */
export type CoverageStatus = 'priced' | 'listed' | 'not_sold' | 'could_not_check' | 'not_checked';

export interface CoverageEntry {
  competitorId: number;
  competitorName: string;
  competitorSlug: string;
  competitorHasLogo: boolean;
  status: CoverageStatus;
  /** Why there is no price, or why the one there is was not read again, in a sentence. */
  reason: string | null;
  url: string | null;
  lastCheckedAt: string | null;
}

export interface ProductCoverage {
  competitors: CoverageEntry[];
}

/** Configurable thresholds that decide which alerts are worth raising (Spec §5.5). */
export interface AlertSettings {
  /** Minimum percentage cheaper before an undercut alerts. Applied WITH the amount below. */
  undercutMinPct: number;
  /** Minimum amount cheaper before an undercut alerts. */
  undercutMinAbs: number;
  priceDropEnabled: boolean;
  /** How far a competitor's own price must fall against their previous price. */
  priceDropMinPct: number;
  listingGoneEnabled: boolean;
}

/** One competitor's scrape health over a window (Spec §3). */
export interface CompetitorHealth {
  competitorId: number;
  competitorName: string;
  competitorSlug: string;
  enabled: boolean;
  /** ok + error. Excludes skipped: those are products we never asked about. */
  attempts: number;
  ok: number;
  errored: number;
  skipped: number;
  robotsDisallowed: number;
  /** Null when nothing was attempted — which is not the same as 0%. */
  successPct: number | null;
  topErrors: { kind: string; count: number }[];
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastErrorKind: string | null;
  lastErrorMessage: string | null;
  medianDurationMs: number | null;
  /** Which walls this competitor put up, if any. Separate from topErrors
   *  because a block is a question about access, not about selectors. */
  blockCauses: { cause: string; count: number }[];
}

/** One competitor's catalogue: how much we have read and what it contained. */
export interface CatalogueRow {
  competitorId: number;
  competitorSlug: string;
  competitorName: string;
  enabled: boolean;
  /** Whether the config says which of their URLs are product pages. */
  hasPattern: boolean;
  /** Product pages their sitemap lists. */
  productUrls: number;
  /** Of those, read at least once. */
  read: number;
  /** Pages read that turned out to be a product. */
  products: number;
  withGtin: number;
  withMpn: number;
  /** Our live products with a confirmed match here. */
  matched: number;
  lastReadAt: string | null;
}

export interface CataloguesResponse {
  refreshDays: number;
  competitors: CatalogueRow[];
}

export interface ScrapeHealthResponse {
  windowDays: number;
  competitors: CompetitorHealth[];
}

/** Result of Admin's dry-run "Test a product URL" panel. */
export interface TestUrlResult {
  ok: boolean;
  finalUrl: string;
  /** Which transport actually read the page: a plain request, or a full browser. */
  renderedWith: string;
  /** True when the plain request was tried first and turned out unusable. */
  escalated?: boolean;
  robots: { allowed: boolean; reason: string };
  /** Whether a paid unblocking backend is configured, and which. */
  unblocker?: { configured: boolean; provider: string | null; maxCallsPerRun: number };
  extracted: Record<string, unknown>;
}

/** Our standing in one slice of the market — a brand, a category, a rival. */
export interface PositionBreakdown {
  key: string;
  compared: number;
  lower: number;
  equal: number;
  higher: number;
  higherPct: number;
  medianGapAbs: number | null;
  medianGapPct: number | null;
  worstGapAbs: number | null;
  worstGapSku: string | null;
}

export interface PositionTrendPoint {
  weekStart: string;
  compared: number;
  lower: number;
  equal: number;
  higher: number;
  higherPct: number;
}

/** What every figure in the app is drawn from. */
export interface EvidenceBasis {
  fascia: { id: number; code: string; name: string } | null;
  productsPriced: number;
  productsCompared: number;
  coveragePct: number;
  competitorsContributing: number;
  competitorsEnabled: number;
  medianPriceAgeDays: number | null;
  oldestPriceAgeDays: number | null;
  newestObservationAt: string | null;
  lastRunFinishedAt: string | null;
  lastRunStatus: string | null;
  windowDays: number;
}

/** A product whose only cheaper rival is out of stock. */
export interface StockOpportunity {
  productId: number;
  internalSku: string;
  productName: string;
  brand: string;
  ourPrice: number;
  theirPrice: number;
  competitorName: string;
  gapAbs: number;
  gapPct: number;
  observedAt: string;
  currency: string;
}

export interface BasisSplit {
  basis: ComparisonBasis;
  compared: number;
  lower: number;
  equal: number;
  higher: number;
  higherPct: number;
}

/** A product we price and no competitor does. */
export interface CoverageGap {
  productId: number;
  internalSku: string;
  productName: string;
  brand: string;
  category: string | null;
  eanMpn: string | null;
  ourPrice: number | null;
  currency: string;
  firstSeenAt: string;
  ageDays: number;
  standing: Standing;
}

export interface CoverageGapReport {
  fascia: { id: number; code: string; name: string } | null;
  generatedAt: string;
  total: number;
  newlyAdded: number;
  windowDays: number;
  gaps: CoverageGap[];
}

export interface PositionAnalysis {
  fascia: { id: number; code: string; name: string } | null;
  generatedAt: string;
  overall: PositionBreakdown;
  byBrand: PositionBreakdown[];
  byCategory: PositionBreakdown[];
  byCompetitor: PositionBreakdown[];
  trend: PositionTrendPoint[];
  byBasis: BasisSplit[];
  uncovered: number;
}

export type ChangeKind =
  | 'cut'
  | 'raised'
  | 'now_cheaper'
  | 'no_longer_cheaper'
  | 'ours'
  | 'out_of_stock'
  | 'back_in_stock'
  | 'gone';

/** One price that is not what it was at the start of the period. */
export interface PriceChange {
  productId: number;
  /** Whose price it is. Null for ours. */
  competitorId: number | null;
  kinds: ChangeKind[];
  before: { price: number; onSale: boolean; inStock: boolean | null; seenAt: string | null };
  /** Null where they have stopped listing it. */
  price: number | null;
  /** Now minus before. */
  deltaAbs: number | null;
  deltaPct: number | null;
  /** When it was first seen as it is now. */
  changedAt: string | null;
  /** For a change of ours: who it left cheaper than us, and who no longer is. */
  turned: { competitorId: number; kind: ChangeKind }[];
}

/** How much of what one competitor charges was read again in the period. */
export interface ReadInPeriod {
  competitorId: number;
  prices: number;
  read: number;
  firstRead: number;
  lastReadAt: string;
}

export interface PriceChanges {
  days: number;
  site: { code: string; name: string } | null;
  competitors: WatchedCompetitor[];
  changes: PriceChange[];
  /** The products the changes are for, each once. */
  products: ComparisonRow[];
  /** How many changes of the kind chosen, and of every kind. */
  total: number;
  all: number;
  counts: Record<ChangeKind, number>;
  /** How many of our products the filters select, changed or not. */
  selected: number;
  read: ReadInPeriod[];
}

/** The nightly job: whether it is on, and how the last run went. */
export interface SchedulerStatus {
  enabled: boolean;
  at: string;
  timeZone: string;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastDetail: string | null;
  lastDurationMs: number | null;
}

/** What came back from collecting the daily feeds off the FTP location. */
/** How far one site's feed has got while the feeds are being collected. */
export interface FeedProgressItem {
  fasciaCode: string;
  filename: string | null;
  stage: 'waiting' | 'downloading' | 'downloaded' | 'importing' | 'done' | 'skipped' | 'failed';
  totalBytes: number;
  downloadedBytes: number;
  importFraction: number;
  rowsRead: number;
}

export interface FeedJob {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  report: FeedIngestReport | null;
  error: string | null;
  progress?: FeedProgressItem[];
}

export interface FeedIngestReport {
  configured: boolean;
  startedAt: string;
  finishedAt: string;
  outcomes: {
    fasciaCode: string;
    pattern: string;
    filename: string | null;
    status: 'imported' | 'unchanged' | 'missing' | 'failed';
    message: string;
  }[];
}

export interface FeedSourceListing {
  configured: boolean;
  protocol?: string;
  directory?: string;
  patterns: { fasciaCode: string; pattern: string }[];
  files: { name: string; size: number; modifiedAt: number }[];
}

/** One competitor's end-to-end verification result. */
export interface CompetitorVerification {
  slug: string;
  displayName: string;
  enabled: boolean;
  verdict: 'ready' | 'needs_config' | 'blocked' | 'no_sitemap' | 'unreachable';
  headline: string;
  whatToDo: string;
  robots: {
    reachable: boolean;
    allowsProductPages: boolean;
    declaredSitemaps: number;
    crawlDelaySeconds: number | null;
    detail: string | null;
    /** Almost always false, and expected — it is why discovery reads sitemaps. */
    searchAllowed: boolean | null;
    disallowRules: string[];
  };
  sitemap: { urlsFound: number; samples: string[] };
  samples: {
    url: string;
    price: number | null;
    currency: string | null;
    title: string | null;
    error: string | null;
  }[];
  blockCause: string | null;
  blockVendor: string | null;
  checkedAt: string;
}

/** What kind of wall a refusal was, and what would actually get past it. */
export interface BlockDiagnosis {
  cause: string;
  vendor: string | null;
  label: string;
  remedy: string;
  retryAfterSeconds: number | null;
  vendorWouldHelp: boolean;
}

export interface AlertRow {
  id: number;
  type: string;
  product_id: number;
  competitor_id: number;
  fascia_id: number | null;
  delta_abs: number | null;
  delta_pct: number | null;
  message: string;
  state: 'open' | 'acknowledged' | 'resolved';
  created_at: string;
  acknowledged_at: string | null;
  resolved_at: string | null;
  internal_sku: string;
  product_name: string;
  delisted_at: string | null;
  competitor_name: string;
  competitor_slug: string;
  competitor_has_logo: boolean;
  fascia_name: string | null;
  fascia_code: string | null;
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
  has_logo: boolean;
  logo_url: string | null;
  logo_fetched_at: string | null;
  logo_error: string | null;
}

export interface RobotsCheckRow {
  slug: string;
  name: string;
  enabled?: boolean;
  error?: string;
  origin?: string;
  status?: 'ok' | 'absent' | 'unreachable';
  failureDetail?: string | null;
  probe?: { url: string; allowed: boolean }[];
  crawlDelaySeconds?: number | null;
  sitemaps?: string[];
  disallowRules?: string[];
}

export interface RobotsCheckResult {
  userAgent: string;
  results: RobotsCheckRow[];
  summary: {
    searchAllowed: number;
    searchBlocked: number;
    unreachable: number;
    withSitemaps: number;
  };
}

export interface SitemapCheckRow {
  slug: string;
  name: string;
  error?: string | null;
  origin?: string;
  declared?: string[];
  fetched?: { url: string; ok: boolean; error: string | null; isIndex: boolean; urlCount: number }[];
  sampleUrls?: string[];
  totalUrls?: number;
}

export interface SitemapCheckResult {
  userAgent: string;
  results: SitemapCheckRow[];
  summary: { withUsableSitemap: number; declaringSitemaps: number; failed: number };
}

export interface Fascia {
  code: string;
  name: string;
  currency: string;
  priced: number;
}

export interface FeedImportResult {
  totalRows: number;
  skippedBlank: number;
  skippedHeaderRepeat: number;
  productsCreated: number;
  productsUpdated: number;
  pricesWritten: number;
  onSale: number;
  saleNotYetActive: number;
  failed: number;
  errors: { row: number; id: string | null; error: string }[];
  damagedGtin: number;
  damagedMpn: number;
  withUsableIdentifier: number;
  priceHidden: number;
  outOfStock: number;
  availability: Record<string, number>;
  fascia: { code: string; name: string };
  stalePricesRemoved: number;
  productsDelisted: number;
  productsRelisted: number;
  feedImportId: number;
}

export interface SystemStatus {
  catalogue: {
    products: number;
    brands: number;
    lastImportedAt: string | null;
    delisted: number;
  };
  competitors: { total: number; enabled: number; withLogo: number };
  fasciaCoverage: { code: string; name: string; priced: number }[];
  matching: { productsMatched: number };
  observations: { total: number; lastObservedAt: string | null };
  runs: { total: number; lastRunAt: string | null; lastRunStatus: string | null };
  schema: { migrations: string[]; appliedAt: string | null };
  /** The server's memory, and how much of it the app itself may use. */
  server?: { memoryMb: number; heapLimitMb: number };
}

export interface LogoRefreshResult {
  slug: string;
  displayName: string;
  status: 'fetched' | 'unchanged' | 'failed';
  source?: string;
  bytes?: number;
  error?: string;
}

export interface RunProgressCompetitor {
  slug: string;
  name: string;
  stage: 'waiting' | 'repricing' | 'reading' | 'searching' | 'matching' | 'pricing' | 'done' | 'failed';
  pagesRead: number;
  pagesTotal: number;
  /** Products found there for the first time by this check. */
  matched: number;
  /** Products whose price there this check has read. */
  priced: number;
  pricesChecked?: number;
  pricesTotal?: number;
  note: string | null;
  readingSince?: string | null;
}

export interface RunProgress {
  runId: number;
  kind?: 'full' | 'list';
  startedAt: string;
  finishedAt: string | null;
  competitors: RunProgressCompetitor[];
}

export interface StartAfreshResult {
  pricesRemoved: number;
  matchesRemoved: number;
  alertsRemoved: number;
  runsRemoved: number;
  listsRemoved: number;
  productsReset: number;
}

export interface ScrapeRun {
  id: number;
  trigger: string;
  status: 'running' | 'completed' | 'failed';
  competitor_name?: string | null;
  /** Set when the run was aimed at a single product for testing. */
  product_sku?: string | null;
  product_name?: string | null;
  /** Set instead of product_sku when the run was scoped to an uploaded list of several products. */
  product_count?: number | null;
  /** The name of whoever started it. Null for one the app started itself. */
  started_by?: string | null;
  ok_count: number;
  error_count: number;
  skipped_count: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface RunItem {
  id: number;
  url: string | null;
  status: 'ok' | 'error' | 'skipped';
  error_kind: string | null;
  error: string | null;
  duration_ms: number | null;
  internal_sku: string | null;
  product_name: string | null;
  competitor_name: string | null;
}

/** What is known about a request that went wrong, besides the words for it. */
interface WhatWentWrong {
  /**
   * Which sort of trouble it is. `app`: the app itself was not reached, or its
   * answer was not. `starting` and `database`: it was, and cannot be used yet.
   */
  kind?: string;
  /**
   * Set when the failure was a block the server could classify. The message
   * alone says a request failed; this says which wall it was and what would
   * get past it, which is the part worth putting on screen.
   */
  diagnosis?: BlockDiagnosis;
  /** Why the app can't reach its database, when that is what went wrong. */
  reason?: string;
  /** Something was sent to be done, and nobody can tell whether it was. */
  lost?: boolean;
  /** It was turned away before anything was done about it. */
  nothingDone?: boolean;
}

export class ApiError extends Error implements WhatWentWrong {
  readonly status: number;
  readonly kind: string | undefined;
  readonly diagnosis: BlockDiagnosis | undefined;
  readonly reason: string | undefined;
  readonly lost: boolean;
  readonly nothingDone: boolean;

  constructor(message: string, status: number, more: WhatWentWrong = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.kind = more.kind;
    this.diagnosis = more.diagnosis;
    this.reason = more.reason;
    this.lost = more.lost ?? false;
    this.nothingDone = more.nothingDone ?? false;
  }
}

let accessChanged: (() => void) | null = null;

/**
 * Be told when the server turns this browser away: signed out after two weeks,
 * removed, or no longer an Admin. Returns how to stop being told.
 */
export function onAccessChanged(tell: () => void): () => void {
  accessChanged = tell;
  return () => {
    if (accessChanged === tell) accessChanged = null;
  };
}

let doubted: (() => void) | null = null;
let findingOut: { over: Promise<boolean>; end: (wasAway: boolean) => void } | null = null;

/**
 * Be told when something went unanswered. Whoever is told finds out whether the
 * app can be used, because one thing failing does not mean that all of it is
 * away, and calls `appIsBack` once it can: what the pages asked for meanwhile
 * has been waiting for that.
 */
export function onDoubt(tell: () => void): () => void {
  doubted = tell;
  return () => {
    if (doubted === tell) doubted = null;
  };
}

/** The app can be used. `wasAway` when it could not be until now, and not when it was there all along. */
export function appIsBack(wasAway: boolean): void {
  // What was sent before it went away is not going to be answered now.
  if (wasAway) for (const request of unanswered) request.abort();
  findingOut?.end(wasAway);
  findingOut = null;
}

/** Have it found out whether the app can be used, and wait until it can. Says whether it had been away. */
function untilUsable(): Promise<boolean> {
  if (!findingOut) {
    let end = (_wasAway: boolean) => {};
    const over = new Promise<boolean>((resolve) => {
      end = resolve;
    });
    findingOut = { over, end };
    doubted?.();
  }
  return findingOut.over;
}

/** Whether the app could not be used at all, whatever had been asked of it. */
function isOutage(err: unknown): err is ApiError {
  return err instanceof ApiError && (err.kind === 'app' || err.kind === 'starting' || err.kind === 'database');
}

/** How long one that was only cut off waits before it is asked again. */
const BLIP_MS = 1_500;
/** Without an answer for this long, somebody should see whether the app is still there. */
const DOUBT_MS = 10_000;
/** How long whoever draws the page waits to hear whether it is. */
const SESSION_MS = 20_000;
/** How long a page waits for what it asked to see. The server itself gives up after a minute. */
const LOOK_MS = 75_000;
/** How long whoever pressed a button waits. An app that was asleep takes a minute to wake, and the press is kept for it. */
const PRESS_MS = 2 * 60_000;
/** The same for work that can take minutes: a whole feed, or trying every page of a site. */
const LONG_MS = 15 * 60_000;

/** What pages are waiting to be told: one that asks every few seconds must not pile up. */
const waiting = new Map<string, Promise<unknown>>();
/** What has been sent, is not answered yet, and may be sent again. */
const unanswered = new Set<AbortController>();

interface How {
  /** How long to wait for the answer, when it is known to take its time. */
  within?: number;
  /** Something sent to be done that does no harm if it is done twice, so it need not be the person who tries again. */
  harmless?: boolean;
}

/**
 * Ask the server for something, or have it do something.
 *
 * What a page asks to see waits while the app is away, so that a page left open
 * carries on by itself. Something to be *done* is not sent twice: it may have
 * been done before the answer was lost. Whoever pressed the button is told.
 */
async function request<T>(path: string, init?: RequestInit, how: How = {}): Promise<T> {
  const looking = (init?.method ?? 'GET') === 'GET';
  const again = looking || how.harmless === true;
  const send = () => ask<T>(path, init, how.within ?? (looking ? LOOK_MS : PRESS_MS), again);
  if (!again) return await sendOnce(send);

  const already = looking ? waiting.get(path) : undefined;
  if (already) return already as Promise<T>;
  try {
    return await send();
  } catch (err) {
    if (!isOutage(err) || !doubted) throw err;
    if (!looking) return await keepAsking(send, err);
    const answer = waiting.get(path) ?? keepAsking(send, err).finally(() => waiting.delete(path));
    waiting.set(path, answer);
    return answer as Promise<T>;
  }
}

/** Ask again until there is an answer, for as long as the app is away. */
async function keepAsking<T>(send: () => Promise<T>, first: ApiError): Promise<T> {
  let why = first;
  // Cut off once is no reason to alarm anybody: a computer waking up, a restart behind the scenes.
  if (why.kind === 'app') {
    await pause(BLIP_MS);
    try {
      return await send();
    } catch (err) {
      if (!isOutage(err)) throw err;
      why = err;
    }
  }
  let failedAlone = 0;
  for (;;) {
    if (!(await untilUsable())) {
      // Everything else works. Something that fails every time all the same is shown as having failed.
      failedAlone += 1;
      if (failedAlone > 1) throw why;
      await pause(2 * BLIP_MS);
    }
    try {
      return await send();
    } catch (err) {
      if (!isOutage(err)) throw err;
      why = err;
    }
  }
}

/** Send something to be done, once. If nobody can tell whether it was, that is what is said. */
async function sendOnce<T>(send: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await send();
    } catch (err) {
      if (!isOutage(err)) throw err;
      const usable = doubted ? untilUsable() : null;
      // Turned away while the app was starting up, which takes seconds: sent once it has.
      if (err.kind !== 'starting' || !usable) throw notDone(err);
      await usable;
    }
  }
}

/** What to tell whoever pressed the button. It still has to be true once the app is back. */
function notDone(err: ApiError): ApiError {
  const { status, kind, reason } = err;
  if (err.nothingDone) {
    return new ApiError("The app can't reach its database, so that wasn't done. Press it again once it's back.", status, {
      kind,
      reason,
      nothingDone: true,
    });
  }
  const why = kind === 'database' ? 'The app lost touch with its database' : "The app didn't answer";
  return new ApiError(`${why}, so we can't tell whether that was done. Look before you press it again.`, status, {
    kind,
    reason,
    lost: true,
  });
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One request, and its answer. `again`: it may be sent again if the app turns out to have been away. */
async function ask<T>(path: string, init: RequestInit | undefined, within: number, again: boolean): Promise<T> {
  const given = new AbortController();
  const timers = [
    setTimeout(() => given.abort(), within),
    // Slow, or lost on its way: only asking something else can tell.
    setTimeout(() => void (doubted && untilUsable()), DOUBT_MS),
  ];
  if (again) unanswered.add(given);
  let response: Response;
  let text: string;
  try {
    response = await fetch(path, {
      ...init,
      signal: given.signal,
      headers: {
        ...(init?.body instanceof FormData ? {} : { 'content-type': 'application/json' }),
        ...init?.headers,
      },
    });
    text = await response.text();
  } catch {
    throw new ApiError("The app didn't answer.", 0, {
      kind: 'app',
      reason: 'It did not answer.',
    });
  } finally {
    timers.forEach(clearTimeout);
    unanswered.delete(given);
  }

  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      // Not our API's JSON — a proxy or platform error page (Render's own
      // "Bad Gateway" during a restart, a Cloudflare block, etc). Logging the
      // real body helps debugging; showing all of it to the user doesn't —
      // it was previously rendered verbatim, HTML tags and inline CSS and
      // all, inside an alert box on the page.
      console.warn(`Non-JSON response from ${path} (${response.status}):`, text.slice(0, 2000));
      const error = `The server sent back something unexpected (HTTP ${response.status}).`;
      // A page where our answer should be, or a failure that is not ours: the app itself was not reached.
      throw new ApiError(error, response.status, { kind: response.ok || response.status >= 500 ? 'app' : undefined });
    }
  }

  if (!response.ok) {
    const body = payload as (Omit<WhatWentWrong, 'diagnosis'> & { error?: string; diagnosis?: BlockDiagnosis | null }) | null;
    // Signed out, or no longer allowed: the page around this one is out of date.
    if ((response.status === 401 || response.status === 403) && !path.startsWith('/api/auth/')) accessChanged?.();
    throw new ApiError(body?.error ?? `Request failed (${response.status})`, response.status, {
      ...body,
      diagnosis: body?.diagnosis ?? undefined,
    });
  }

  return payload as T;
}

const qs = (params: Record<string, string | number | null | undefined>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== '') search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : '';
};

/** Check a product: one of ours, and what each competitor has for it. */
export type LookupStatus = 'found' | 'checking' | 'not_found' | 'blocked' | 'error' | 'not_checked';

export interface LookupCompetitor {
  slug: string;
  name: string;
  hasLogo?: boolean;
  status: LookupStatus;
  price: number | null;
  wasPrice: number | null;
  onSale: boolean;
  inStock: boolean | null;
  /** How soon it arrives, as their page states it, and that in days. */
  leadText?: string | null;
  leadDays?: number | null;
  url: string | null;
  title: string | null;
  seenAt: string | null;
  matchedOn: string | null;
  note: string | null;
}

export interface LookupResult {
  product: {
    id: number;
    sku: string;
    name: string;
    brand: string;
    category: string | null;
    mpn: string | null;
    gtin: string | null;
    url: string | null;
    imageUrl: string | null;
    siteName: string | null;
    price: number | null;
    wasPrice: number | null;
    onSale?: boolean;
    /** false: out of stock on our site. null: not known. */
    inStock?: boolean | null;
    /** How soon it arrives, as our page states it, and that in days. */
    leadText?: string | null;
    leadDays?: number | null;
  };
  running: boolean;
  checkedAt: string | null;
  competitors: LookupCompetitor[];
  standing: LookupStanding;
  /** The cheapest competitor that has it in stock, and our price minus theirs. */
  cheapest: { slug: string; name: string; price: number; deltaAbs: number | null; deltaPct: number | null } | null;
}

export interface RecentLookup {
  productId: number;
  sku: string;
  name: string;
  brand: string;
  lookedUpAt: string;
  found: number;
  imageUrl?: string | null;
}

export interface BatchResult {
  id: number;
  fileName: string | null;
  status: 'finding' | 'checking' | 'done' | 'failed';
  total: number;
  processed: number;
  unresolved: string[];
  message: string | null;
  createdAt: string;
  runId?: number | null;
  products: LookupResult[];
}

export interface RecentBatch {
  id: number;
  fileName: string | null;
  total: number;
  products: number;
  startedBy?: string | null;
  createdAt: string;
}

/** Somebody who can use the app. An Admin can do everything; everybody else, all but settings and deleting. */
export interface Person {
  id: number;
  name: string;
  email: string;
  isAdmin: boolean;
}

/** What to show whoever has opened the app. See sessionInfo on the server for each state. */
export interface SessionInfo {
  state: 'open' | 'signed_in' | 'signed_out' | 'set_up' | 'no_app_password';
  person: Person | null;
  /** The app password has been changed since it was used, so it lets an Admin back in. */
  appPasswordWorks: boolean;
}

export interface ListedPerson extends Person {
  /** `waiting`: has a link they have not used yet. `link_ended`: it ran out before they did. */
  state: 'active' | 'waiting' | 'link_ended';
  linkExpiresAt: string | null;
  lastSeenAt: string | null;
}

/** A link that lets one person choose a password. Shown once: only the person who made it ever has it. */
export interface OneTimeLink {
  token: string;
  expiresAt: string;
}

export interface ActivityLine {
  id: number;
  happenedAt: string;
  name: string;
  what: string;
}

export const api = {
  /** Read the values out of a spreadsheet the browser cannot read itself (Excel). */
  readListFile: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ values: string[] }>(
      '/api/lookup/read-list',
      { method: 'POST', body: form },
      { harmless: true, within: LONG_MS },
    );
  },
  /** The server takes the same list sent twice for one list. */
  lookupBatch: (values: string[], fileName: string | null) =>
    request<{ batchId: number }>(
      '/api/lookup/batch',
      { method: 'POST', body: JSON.stringify({ values, fileName }) },
      { harmless: true },
    ),
  batch: (id: number) => request<BatchResult>(`/api/lookup/batch/${id}`),
  recentBatches: () => request<{ batches: RecentBatch[] }>('/api/lookup/batches'),
  lookup: (query: string) =>
    request<{ productId: number }>(
      '/api/lookup',
      { method: 'POST', body: JSON.stringify({ query }) },
      { harmless: true },
    ),
  lookupResult: (productId: number) => request<LookupResult>(`/api/lookup/${productId}`),
  recentLookups: () => request<{ recent: RecentLookup[] }>('/api/lookup/recent'),
  /** How whoever draws the page finds out whether the app can be used, so it never waits for the app to be back. */
  session: () => ask<SessionInfo>('/api/auth/session', undefined, SESSION_MS, false),
  login: (email: string, password: string) =>
    request<{ person: Person }>(
      '/api/auth/login',
      { method: 'POST', body: JSON.stringify({ email, password }) },
      { harmless: true },
    ),
  logout: () => request<unknown>('/api/auth/logout', { method: 'POST' }, { harmless: true }),
  /** Make the first Admin, or let one who is locked out back in, with the app password. */
  setUp: (body: { appPassword: string; name: string; email: string; password: string }) =>
    request<{ person: Person }>('/api/auth/set-up', { method: 'POST', body: JSON.stringify(body) }),
  /** Only a question. It is sent as a POST to keep the secret part of the link out of the address. */
  whoseLink: (token: string) =>
    request<{ name: string; email: string; hasPassword: boolean }>(
      '/api/auth/link',
      { method: 'POST', body: JSON.stringify({ token }) },
      { harmless: true },
    ),
  acceptLink: (token: string, password: string) =>
    request<{ person: Person }>('/api/auth/link/accept', { method: 'POST', body: JSON.stringify({ token, password }) }),
  changePassword: (current: string, next: string) =>
    request<{ changed: boolean }>('/api/auth/password', { method: 'POST', body: JSON.stringify({ current, next }) }),

  people: () => request<{ people: ListedPerson[] }>('/api/people'),
  addPerson: (body: { name: string; email: string; isAdmin: boolean }) =>
    request<{ person: Person; link: OneTimeLink }>('/api/people', { method: 'POST', body: JSON.stringify(body) }),
  /** Each one replaces the one before it, so one whose answer was lost is no loss. */
  newLink: (id: number) =>
    request<{ person: Person; link: OneTimeLink }>(`/api/people/${id}/link`, { method: 'POST' }, { harmless: true }),
  setAdmin: (id: number, isAdmin: boolean) =>
    request<{ person: Person }>(
      `/api/people/${id}`,
      { method: 'PATCH', body: JSON.stringify({ isAdmin }) },
      { harmless: true },
    ),
  removePerson: (id: number) => request<{ removed: Person }>(`/api/people/${id}`, { method: 'DELETE' }),
  activity: () => request<{ activity: ActivityLine[] }>('/api/people/activity'),

  comparison: (filters: Record<string, string | number | null | undefined>) =>
    request<ComparisonResponse>(`/api/comparison${qs(filters)}`),

  facets: () => request<{ brands: string[]; categories: string[] }>('/api/products/facets'),

  productHistory: (productId: number) =>
    request<{ observations: ProductHistoryEntry[] }>(`/api/products/${productId}/history`),

  productCoverage: (productId: number) => request<ProductCoverage>(`/api/products/${productId}/coverage`),

  deleteRun: (id: number) =>
    request<{ deleted: number; observationsKept: number }>(`/api/runs/${id}`, { method: 'DELETE' }),

  deleteFinishedRuns: () =>
    request<{ deleted: number; skippedRunning: boolean }>('/api/runs', { method: 'DELETE' }, { within: LONG_MS }),

  fascias: () => request<{ fascias: Fascia[] }>('/api/admin/fascias'),

  removeCompetitorPrice: (productId: number, competitorId: number) =>
    request<{ observationsRemoved: number; matchesRemoved: number }>(
      `/api/comparison/product/${productId}/competitor/${competitorId}`,
      { method: 'DELETE' },
    ),

  addProduct: (body: {
    internalSku: string;
    brand: string;
    productName: string;
    eanMpn?: string;
    referenceNumber?: string;
    category?: string;
    ourProductUrl?: string;
    price?: string;
    fascia?: string;
  }) =>
    request<{ productId: number; internalSku: string }>('/api/products', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deleteProduct: (productId: number) =>
    request<{ deleted: string; observationsRemoved: number }>(`/api/products/${productId}`, {
      method: 'DELETE',
    }),

  deleteAllProducts: () =>
    request<{ deleted: number }>('/api/products', { method: 'DELETE' }, { within: LONG_MS }),

  removeProductComparisons: (productId: number) =>
    request<{ observationsRemoved: number; matchesRemoved: number }>(
      `/api/comparison/product/${productId}`,
      { method: 'DELETE' },
    ),

  clearAllComparisons: () =>
    request<{ observationsRemoved: number; matchesRemoved: number }>(
      '/api/comparison/observations',
      { method: 'DELETE' },
      { within: LONG_MS },
    ),

  importFeed: (file: File, fasciaCode: string) => {
    const form = new FormData();
    form.append('file', file);
    return request<FeedImportResult>(
      `/api/products/import-feed?fascia=${encodeURIComponent(fasciaCode)}`,
      { method: 'POST', body: form },
      { within: LONG_MS },
    );
  },

  systemStatus: () => request<SystemStatus>('/api/admin/status'),

  robotsCheck: () =>
    request<RobotsCheckResult>('/api/admin/robots-check', { method: 'POST' }, { within: LONG_MS }),

  catalogues: () => request<CataloguesResponse>('/api/admin/catalogues'),

  scrapeHealth: (days = 7) =>
    request<ScrapeHealthResponse>(`/api/admin/scrape-health?days=${days}`),

  sitemapCheck: () =>
    request<SitemapCheckResult>('/api/admin/sitemap-check', { method: 'POST' }, { within: LONG_MS }),

  changes: (params: Record<string, string | number | null | undefined>) =>
    request<PriceChanges>(`/api/report/changes${qs(params)}`),

  changesWorkbookUrl: (params: Record<string, string | number | null | undefined>) => `/api/report/changes.xlsx${qs(params)}`,

  evidence: (fascia?: string) =>
    request<EvidenceBasis>(`/api/report/evidence${fascia ? `?fascia=${fascia}` : ''}`),

  stockOpportunities: (fascia?: string) =>
    request<{ total: number; opportunities: StockOpportunity[] }>(
      `/api/report/stock-opportunities${fascia ? `?fascia=${fascia}` : ''}`,
    ),

  coverageGaps: (fascia?: string) =>
    request<CoverageGapReport>(`/api/report/gaps${fascia ? `?fascia=${fascia}` : ''}`),

  position: (fascia?: string) =>
    request<PositionAnalysis>(`/api/report/position${fascia ? `?fascia=${fascia}` : ''}`),

  schedule: () => request<SchedulerStatus>('/api/admin/schedule'),

  runNightly: () =>
    request<{ feeds: string; scan: string }>('/api/admin/run-nightly', { method: 'POST' }, { within: LONG_MS }),

  /** The current or last feed collection, without starting one. */
  feedJob: () => request<FeedJob>('/api/admin/fetch-feeds'),

  feedSource: () => request<FeedSourceListing>('/api/admin/feed-source'),

  /**
   * Collect the feeds and wait for the result. The server runs it as a
   * background job — a 388 MB feed takes minutes, longer than a request is
   * held open — so this starts it, then asks every few seconds until it ends,
   * or until nobody is looking (`left`), when it answers null. Started twice, it
   * is one collection, and a feed already loaded is not loaded again unless that
   * is what `force` asks for.
   */
  fetchFeeds: async (
    left: AbortSignal,
    options: { force?: boolean; onProgress?: (job: FeedJob) => void; resume?: boolean } = {},
  ): Promise<FeedIngestReport | null> => {
    let job = options.resume
      ? await request<FeedJob>('/api/admin/fetch-feeds')
      : await request<FeedJob>(
          `/api/admin/fetch-feeds${options.force ? '?force=1' : ''}`,
          { method: 'POST' },
          { harmless: !options.force },
        );
    while (job.running) {
      options.onProgress?.(job);
      await pause(2000);
      if (left.aborted) return null;
      job = await request<FeedJob>('/api/admin/fetch-feeds');
    }
    if (left.aborted) return null;
    if (job.error) throw new ApiError(job.error, 500);
    if (!job.report) {
      // It was being done by the app itself, and a restarted one knows nothing of it.
      throw new ApiError(
        'The app restarted before every feed had been collected. Collect them again: one already loaded is not loaded twice.',
        500,
      );
    }
    return job.report;
  },

  verifyCompetitor: (slug: string) =>
    request<CompetitorVerification>(
      `/api/admin/verify-competitor/${slug}`,
      { method: 'POST' },
      { harmless: true, within: LONG_MS },
    ),

  uploadLogo: (slug: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ slug: string; contentType: string; bytes: number }>(
      `/api/competitors/${encodeURIComponent(slug)}/logo`,
      { method: 'POST', body: form },
    );
  },

  clearLogo: (slug: string) =>
    request<{ slug: string; cleared: boolean }>(
      `/api/competitors/${encodeURIComponent(slug)}/logo`,
      { method: 'DELETE' },
    ),

  refreshLogos: (force = false) =>
    request<{ results: LogoRefreshResult[]; fetched: number; failed: number; unchanged: number }>(
      `/api/competitors/refresh-logos${force ? '?force=1' : ''}`,
      { method: 'POST' },
      { within: LONG_MS },
    ),

  matches: (status: string, fascia?: string | null) =>
    request<{ matches: MatchRow[]; total: number; fascia: { code: string; name: string } | null }>(
      `/api/matches${qs({ status, fascia: fascia ?? null })}`,
    ),
  confirmMatch: (id: number) => request<{ match: MatchRow }>(`/api/matches/${id}/confirm`, { method: 'POST' }),
  unflagMatch: (id: number) =>
    request<{ match: MatchRow }>(`/api/matches/${id}/unflag`, { method: 'POST' }),

  rejectMatch: (id: number) => request<{ match: MatchRow }>(`/api/matches/${id}/reject`, { method: 'POST' }),
  bulkDecideMatches: (ids: number[], decision: 'confirm' | 'reject') =>
    request<{ decision: 'confirm' | 'reject'; confirmed: number; rejected: number; failed: number }>(
      '/api/matches/bulk',
      { method: 'POST', body: JSON.stringify({ ids, decision }) },
    ),

  alerts: (state: string = 'open', type: string = 'all') =>
    request<{ alerts: AlertRow[]; total: number }>(`/api/alerts${qs({ state, type })}`),

  alertSettings: () => request<AlertSettings>('/api/alerts/settings'),
  saveAlertSettings: (patch: Partial<AlertSettings>) =>
    request<AlertSettings>('/api/alerts/settings', { method: 'PUT', body: JSON.stringify(patch) }, { harmless: true }),
  acknowledgeAlert: (id: number) =>
    request<{ alert: AlertRow }>(`/api/alerts/${id}/acknowledge`, { method: 'POST' }),
  acknowledgeAllAlerts: () =>
    request<{ acknowledged: number }>('/api/alerts/acknowledge-all', { method: 'POST' }),
  linkMatch: (productId: number, competitorId: number, url: string) =>
    request<{ match: MatchRow }>('/api/matches', {
      method: 'POST',
      body: JSON.stringify({ productId, competitorId, url }),
    }),

  competitors: () => request<{ competitors: Competitor[] }>('/api/competitors'),
  syncCompetitors: () => request<{ synced: { slug: string; action: string }[] }>('/api/competitors/sync', { method: 'POST' }),
  toggleCompetitor: (slug: string, enabled: boolean) =>
    request<{ competitor: Competitor }>(
      `/api/competitors/${slug}`,
      { method: 'PATCH', body: JSON.stringify({ enabled }) },
      { harmless: true },
    ),
  testUrl: (slug: string, url: string) =>
    request<TestUrlResult>(
      `/api/competitors/${slug}/test-url`,
      { method: 'POST', body: JSON.stringify({ url }) },
      { harmless: true, within: LONG_MS },
    ),

  runs: () => request<{ runs: ScrapeRun[]; activeRunId: number | null }>('/api/runs'),
  /** How far the latest check of every product has got. */
  runProgress: (runId?: number | null) =>
    request<{ progress: RunProgress | null; running: boolean }>(
      runId != null ? `/api/runs/${runId}/progress` : '/api/runs/progress?kind=full',
    ),
  /** Clear every result of every check; our products and prices are kept. */
  startAfresh: () =>
    request<StartAfreshResult>('/api/admin/start-afresh?confirm=1', { method: 'POST' }, { within: LONG_MS }),
  run: (id: number) => request<{ run: ScrapeRun; items: RunItem[] }>(`/api/runs/${id}`),
  startRun: (body: {
    mode: string;
    competitorId?: number | null;
    limit?: number | null;
    productId?: number | null;
    sku?: string;
    productUrl?: string;
    skus?: string[];
    forceHarvest?: boolean;
  }) =>
    request<{ run: ScrapeRun; unresolvedSkus?: string[] }>('/api/runs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  recentErrors: () =>
    request<{ errors: (RunItem & { run_id: number; created_at: string })[] }>('/api/runs/errors/recent'),
};

export function formatMoney(value: number | null | undefined, currency = 'GBP'): string {
  if (value == null) return '—';
  return new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
  }).format(value);
}

export function formatPct(value: number | null | undefined): string {
  if (value == null) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(1)}%`;
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

export function relativeTime(value: string | null | undefined): string {
  if (!value) return 'never';
  const diffMs = Date.now() - new Date(value).getTime();
  const minutes = Math.round(diffMs / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
