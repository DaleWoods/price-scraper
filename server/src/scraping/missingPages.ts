import { query } from '../db/pool.js';
import { recordCatalogueFailure } from './catalogue.js';
import { forgetLookedFor } from './lookedFor.js';
import { resolveAlertsForPair } from '../services/alerts.js';

/**
 * Pages a competitor has taken down.
 *
 * A price from a page that is no longer there is nobody's price. But one
 * missing page is not proof: a shop can have a bad night, or move its whole
 * site, and every page of theirs is missing at once. So a page has gone once
 * two checks at least half a day apart have both found it missing, with no
 * reading of it between them, while other pages of theirs did open.
 *
 * Its match is then 'gone'. Everything that asks for a competitor's price, or
 * for a confirmed match, leaves it out (migration 032), so the product is looked
 * for there again, and found if they have put it at another address.
 */
const GONE_AFTER_HOURS = 12;

/** A matched page was not there. True once it is given up on. */
export async function recordMissingPage(
  match: { id: number; productId: number; competitorId: number; url: string },
  err: unknown,
): Promise<boolean> {
  // So that nothing asks for the page again in this check, or matches the
  // product straight back to it.
  await recordCatalogueFailure(match.competitorId, match.url, err);
  const { rows } = await query<{ gone: boolean }>(
    `WITH page AS (
       SELECT m.id,
              m.missing_since <= now() - make_interval(hours => $2)
                AND EXISTS (SELECT 1 FROM competitor_products other
                             WHERE other.competitor_id = m.competitor_id AND other.status = 'ok'
                               AND other.fetched_at > m.missing_since) AS gone
         FROM product_matches m WHERE m.id = $1
     )
     UPDATE product_matches m SET
       missing_since = COALESCE(m.missing_since, now()),
       status  = CASE WHEN page.gone THEN 'gone' ELSE m.status END,
       gone_at = CASE WHEN page.gone THEN now() ELSE m.gone_at END,
       updated_at = now()
      FROM page
     WHERE m.id = page.id
     RETURNING m.status = 'gone' AS gone`,
    [match.id, GONE_AFTER_HOURS],
  );
  if (!rows[0]?.gone) return false;
  await forgetLookedFor(match.productId, match.competitorId);
  // Its price no longer counts, so an alert built on it does not either.
  await resolveAlertsForPair(match.productId, match.competitorId);
  return true;
}

/** It was there after all: missing on another day is a new count. */
export async function recordPageBack(matchId: number): Promise<void> {
  await query('UPDATE product_matches SET missing_since = NULL WHERE id = $1 AND missing_since IS NOT NULL', [matchId]);
}
