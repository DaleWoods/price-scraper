-- Deleting something also has to find everything that points at it. Without an
-- index on the pointing side that means reading a whole table for every row
-- deleted: with 964,800 prices held, deleting 200 matches took 43 seconds on a
-- development machine, and under one with these. "Start afresh" and "Delete
-- every product" would have taken hours on the free plan.
CREATE INDEX IF NOT EXISTS price_observations_match_idx ON price_observations (match_id) WHERE match_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS price_observations_run_idx ON price_observations (scrape_run_id) WHERE scrape_run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS scrape_run_items_match_idx ON scrape_run_items (match_id) WHERE match_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS alerts_product_idx ON alerts (product_id);
