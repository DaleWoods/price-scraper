/**
 * Plain-English names for the typed scrape failures the server records in
 * `scrape_run_items.error_kind`.
 *
 * One definition, shared by every surface that shows a failure — a run's detail
 * table and the scrape-health report. Two copies of these strings drift, and
 * then the same failure reads as two different things depending which page you
 * happen to be on.
 */
export const ERROR_KIND_COPY: Record<string, string> = {
  robots_disallowed: 'They ask for that page not to be read',
  blocked: 'Their site refused us',
  not_found: 'The page has gone',
  layout_changed: "The page couldn't be read",
  no_price_found: 'No price on the page',
  identity_mismatch: 'The page is a different product now',
  implausible_price: "The price didn't look right",
  timeout: 'Took too long to answer',
  http_error: 'Their site gave an error',
  navigation_failed: "The page wouldn't open",
  brand_not_stocked: "They don't stock the brand",
  not_listed: 'Not in their listings',
  pages_unavailable: "Couldn't read their list of pages",
};

/** The human label for an error kind, falling back to the raw kind itself. */
export function errorKindLabel(kind: string | null | undefined): string {
  if (!kind) return '—';
  return ERROR_KIND_COPY[kind] ?? kind;
}
