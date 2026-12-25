-- Pages a competitor has taken down.
--
-- Once one of their pages had been matched to a product, the last price read
-- from it counted for good, even after the page was gone: All products went on
-- saying they were cheaper, beside a link to a page that is not there. And as a
-- product that has a match is not looked for again, their new page for it, at
-- another address, was never found.
--
-- A page missing at two checks at least half a day apart has been taken down
-- (scraping/missingPages.ts). One is not enough: a shop can have a bad night,
-- and for as long as it lasts every page of theirs is missing. Its price then
-- stops counting and the product is looked for there again.

-- When it was first found missing. Cleared as soon as it is read again.
ALTER TABLE product_matches ADD COLUMN IF NOT EXISTS missing_since TIMESTAMPTZ;
-- When it was given up on.
ALTER TABLE product_matches ADD COLUMN IF NOT EXISTS gone_at TIMESTAMPTZ;

-- 'gone' rather than 'rejected': it was the right product, so what it charged is
-- still what they charged, and if the page comes back it is the match again.
ALTER TABLE product_matches DROP CONSTRAINT IF EXISTS product_matches_status_check;
ALTER TABLE product_matches ADD CONSTRAINT product_matches_status_check
  CHECK (status IN ('pending', 'confirmed', 'rejected', 'gone'));

-- Every price that counts, old and new: from a competitor that is switched on,
-- read from a page that is still held to be the product, or was until it went.
CREATE OR REPLACE VIEW competitor_prices AS
SELECT po.id, po.product_id, po.competitor_id, po.match_id, po.scrape_run_id,
       po.price, po.was_price, po.currency, po.promo, po.in_stock, po.availability_text,
       po.source_url, po.rendered_with, po.lead_text, po.lead_days, po.observed_at,
       po.superseded
  FROM price_observations po
  JOIN competitors c ON c.id = po.competitor_id AND c.enabled
  LEFT JOIN product_matches m ON m.id = po.match_id
 WHERE po.price IS NOT NULL
   AND (m.id IS NULL OR (m.status IN ('confirmed', 'gone') AND m.flagged_at IS NULL));

-- What each competitor charges now: nothing, where the page has gone.
CREATE OR REPLACE VIEW current_competitor_prices AS
SELECT DISTINCT ON (cp.product_id, cp.competitor_id) cp.*
  FROM competitor_prices cp
  LEFT JOIN product_matches m ON m.id = cp.match_id
 WHERE NOT cp.superseded AND m.status IS DISTINCT FROM 'gone'
 ORDER BY cp.product_id, cp.competitor_id, cp.observed_at DESC, cp.id DESC;
