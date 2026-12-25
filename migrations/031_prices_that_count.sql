-- One answer to "what does each competitor charge now, and which prices
-- count?", for every page to share; and an honest record of where each
-- product has been looked for.
--
-- Check prices only ever used competitors that are switched on and matches
-- that still stand. All products, Market position, What moved, the coverage
-- figures and the alerts each asked the raw table instead, so a price from a
-- competitor switched off weeks ago, or from a page since found to be a
-- different product, went on counting there. The same product could be
-- "cheaper elsewhere" on one page and not on another.
--
-- No price is deleted: switch a competitor back on and its prices count again,
-- with their true age.

-- ---------------------------------------------------------------- 1. Current prices

-- Set on a price once a newer one is recorded for the same product at the same
-- competitor. Every page needs the newest price of each pair, and finding it
-- meant sorting every price ever recorded: 1.6 to 2.5 seconds a time after half
-- a year of nightly checks (6,000 matched pages, 1.08 million prices), and
-- longer every night.
--
-- It is a shortcut, not the authority: the view below still picks the newest of
-- what is left, so two checks recording the same pair at the same moment cannot
-- show a product twice.
ALTER TABLE price_observations ADD COLUMN IF NOT EXISTS superseded BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE price_observations po SET superseded = TRUE
 WHERE NOT po.superseded
   AND EXISTS (
     SELECT 1 FROM price_observations newer
      WHERE newer.product_id = po.product_id AND newer.competitor_id = po.competitor_id
        AND (newer.observed_at, newer.id) > (po.observed_at, po.id)
   );

CREATE INDEX IF NOT EXISTS price_observations_current_idx
  ON price_observations (product_id, competitor_id) WHERE NOT superseded;

-- A trigger rather than a step in the code that records prices, so a price
-- written by any route is counted the same way.
CREATE OR REPLACE FUNCTION supersede_older_prices() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- A price can arrive late, stamped with when its page was read. If a newer
  -- one is already held, it is the late arrival that is history.
  IF EXISTS (
    SELECT 1 FROM price_observations held
     WHERE held.product_id = NEW.product_id AND held.competitor_id = NEW.competitor_id
       AND NOT held.superseded AND held.observed_at > NEW.observed_at
  ) THEN
    NEW.superseded := TRUE;
  ELSE
    UPDATE price_observations held SET superseded = TRUE
     WHERE held.product_id = NEW.product_id AND held.competitor_id = NEW.competitor_id
       AND NOT held.superseded;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS price_observations_supersede ON price_observations;
CREATE TRIGGER price_observations_supersede
  BEFORE INSERT ON price_observations
  FOR EACH ROW EXECUTE FUNCTION supersede_older_prices();

-- Every price that counts, old and new: from a competitor that is switched on,
-- read from a page that is still held to be the product.
CREATE OR REPLACE VIEW competitor_prices AS
SELECT po.id, po.product_id, po.competitor_id, po.match_id, po.scrape_run_id,
       po.price, po.was_price, po.currency, po.promo, po.in_stock, po.availability_text,
       po.source_url, po.rendered_with, po.lead_text, po.lead_days, po.observed_at,
       po.superseded
  FROM price_observations po
  JOIN competitors c ON c.id = po.competitor_id AND c.enabled
  LEFT JOIN product_matches m ON m.id = po.match_id
 WHERE po.price IS NOT NULL
   AND (m.id IS NULL OR (m.status = 'confirmed' AND m.flagged_at IS NULL));

-- What each competitor charges now.
CREATE OR REPLACE VIEW current_competitor_prices AS
SELECT DISTINCT ON (product_id, competitor_id) *
  FROM competitor_prices
 WHERE NOT superseded
 ORDER BY product_id, competitor_id, observed_at DESC, id DESC;

-- And our side of it: what each of our sites charges for what it can sell
-- today. A product our own page shows as out of stock keeps its price, which is
-- shown, but is not compared.
CREATE OR REPLACE VIEW our_live_prices AS
SELECT id, product_id, fascia_id, price, regular_price, on_sale, currency, imported_at,
       feed_import_id, product_url, in_stock
  FROM fascia_prices
 WHERE price IS NOT NULL AND in_stock IS NOT FALSE;

-- ------------------------------------------------- 2. Where each product was looked for

-- The competitors each product has been properly looked for at: every page they
-- list had been read, or the product was searched for by itself, and nothing
-- went wrong. Only then does no match mean "not sold here".
--
-- compared_at (026) said it of a product as a whole, and was set at the end of
-- every check of everything, including one that ran out of time or was turned
-- away before reaching all of a competitor's pages. It is no longer read; the
-- column stays so that the version before this one still runs.
ALTER TABLE products ADD COLUMN IF NOT EXISTS looked_for BIGINT[] NOT NULL DEFAULT '{}';

-- When the list of a competitor's pages was last read from their sitemap. A
-- check of a few products goes by the list already held; one that has grown old
-- leaves pages out, and what is not on it would be said not to be sold.
ALTER TABLE competitors ADD COLUMN IF NOT EXISTS pages_listed_at TIMESTAMPTZ;

-- What can still be told from the record: products looked up by themselves or
-- on a list, by a check that finished, at each competitor where that product's
-- own check did not fail. What a check of everything claimed cannot be told
-- apart from what it reached, so the rest say "Not checked yet" until the next
-- one -- which is what is known.
UPDATE products p SET looked_for = known.competitors
  FROM (
    SELECT named.product_id, array_agg(DISTINCT c.id) AS competitors
      FROM (
        SELECT r.id AS run_id, r.product_id
          FROM scrape_runs r
         WHERE r.product_id IS NOT NULL AND r.competitor_id IS NULL AND r.status = 'completed'
        UNION
        SELECT r.id, listed.product_id
          FROM lookup_batches b
          JOIN scrape_runs r ON r.id = b.run_id AND r.status = 'completed'
          CROSS JOIN LATERAL unnest(b.product_ids) AS listed(product_id)
      ) named
      CROSS JOIN competitors c
     WHERE c.enabled
       AND NOT EXISTS (
         SELECT 1 FROM scrape_run_items i
          WHERE i.run_id = named.run_id AND i.product_id = named.product_id
            AND i.competitor_id = c.id AND i.match_id IS NULL
            -- A search whose every page failed to open was recorded as "ok".
            AND (i.status = 'error' OR i.error LIKE '%none of them opened successfully%')
       )
     GROUP BY named.product_id
  ) known
 WHERE p.id = known.product_id AND p.compared_at IS NOT NULL;

-- A page that named a product and showed no price was put down as not being a
-- product, so one of ours on such a page was said not to be sold there. What it
-- named was not kept, so those pages are read again at the next check.
UPDATE competitor_products SET status = 'error'
 WHERE status = 'not_product' AND error_kind IN ('no_price_found', 'implausible_price');

-- The latest line of the log for one product at one competitor, which the
-- product panel asks for: without this it read the whole log each time.
CREATE INDEX IF NOT EXISTS scrape_run_items_product_idx
  ON scrape_run_items (product_id, competitor_id, created_at DESC) WHERE product_id IS NOT NULL;
