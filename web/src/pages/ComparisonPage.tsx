import { useEffect, useMemo, useState } from 'react';
import { api, type LookupStanding } from '../api';
import { OurSiteField } from '../components/OurSite';
import { PriceTable, StandingTiles } from '../components/prices';
import { ProductDrawer, useCheckNow, useOpenProduct } from '../components/ProductDrawer';
import { CheckEverything, RunProgressPanel } from '../components/RunProgress';
import { Alert, Card, EmptyState, TableSkeleton } from '../components/ui';
import { useLoaded, useOurSites } from '../loading';
import { lineFromRow } from '../priceLine';
import { STANDING_WORDS, whyEmpty } from '../standing';

const MAIN_TILES: LookupStanding[] = ['higher', 'equal', 'lower', 'not_sold', 'not_checked'];
const PAGE = 100;

const count = (value: number) => value.toLocaleString('en-GB');
const lookAtCheck = () => api.runProgress();

/**
 * All products: everything one of our sites sells, beside what each competitor
 * charges for it. It reports; what to do about any of it is for the reader.
 */
export function ComparisonPage() {
  const { checking, checkNow } = useCheckNow();

  const ours = useOurSites();
  const { sites, site: fascia } = ours;
  const [search, setSearch] = useState('');
  const [brand, setBrand] = useState('');
  const [category, setCategory] = useState('');
  const [standing, setStanding] = useState<LookupStanding | null>(null);
  const [pageSize, setPageSize] = useState(PAGE);
  const { data: facets } = useLoaded(api.facets);

  const filters = useMemo(() => ({ fascia, search, brand, category, standing }), [fascia, search, brand, category, standing]);

  // Without the list of our sites the server falls back to the first of them, so the page still works.
  const ready = sites !== null || ours.error !== null;
  const ask = useMemo(
    () => (ready ? () => api.comparison({ ...filters, limit: pageSize }) : null),
    [ready, filters, pageSize],
  );
  const { data, error, reload } = useLoaded(ask, { keep: true, wait: 250 });

  // A new search or filter starts again from the top.
  useEffect(() => setPageSize(PAGE), [filters]);

  // Is a check of every product running? The callout offering one is hidden while it is.
  const check = useLoaded(lookAtCheck, { every: () => 15_000 });
  const fullRunning = check.data?.running ?? false;
  const [runWatch, setRunWatch] = useState(0);

  const siteName = sites?.find((option) => option.code === fascia)?.name ?? null;
  const lines = useMemo(
    () => (data?.rows ?? []).map((row) => lineFromRow(row, data!.competitors, siteName)),
    [data, siteName],
  );
  const { opened, open, close } = useOpenProduct(data?.rows);

  const downloadUrl = useMemo(() => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
    return `/api/comparison/export.xlsx?${params}`;
  }, [filters]);

  const notChecked = data?.counts.not_checked ?? 0;

  return (
    <div className="page">
      <StandingTiles
        wide
        total={data?.products}
        allLabel="All products"
        counts={data?.counts}
        main={MAIN_TILES}
        selected={standing}
        onSelect={setStanding}
      />

      <RunProgressPanel watch={runWatch} onChange={() => void reload()} />

      {data && !fullRunning && notChecked > 0 && (
        <div className="callout">
          <div className="grow">
            <strong>
              {count(notChecked)} of {count(data.products)} products haven't been compared with competitors yet.
            </strong>
            <div className="small muted">
              Check them all at once, which takes a few hours in the background, or press <em>Check now</em> on any one
              product.
            </div>
          </div>
          <CheckEverything
            className="btn btn--primary"
            onStarted={() => {
              void check.reload();
              setRunWatch((n) => n + 1);
            }}
          />
        </div>
      )}

      {error && (
        <Alert tone="danger" title="Could not load the prices">
          {error} Trying again…
        </Alert>
      )}

      <Card
        title="Our price beside every competitor's"
        subtitle={
          data
            ? `${count(data.total)} product${data.total === 1 ? '' : 's'}${standing ? ` · ${STANDING_WORDS[standing]}` : ''} · click a product for its detail, or a price to open that competitor's page`
            : undefined
        }
        actions={
          <a className="btn btn--sm" href={downloadUrl} download>
            Download Excel
          </a>
        }
        bodyless
      >
        <div className="card__body" style={{ paddingBottom: 'var(--sp-4)' }}>
          <div className="filter-bar">
            <OurSiteField {...ours} />
            <div className="field field--grow">
              <label className="label" htmlFor="search">
                Search
              </label>
              <input
                id="search"
                className="input"
                placeholder="SKU, brand, product name, manufacturer reference or barcode"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="brand">
                Brand
              </label>
              <select id="brand" className="select" value={brand} onChange={(event) => setBrand(event.target.value)}>
                <option value="">All brands</option>
                {(facets?.brands ?? []).map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="category">
                Category
              </label>
              <select
                id="category"
                className="select"
                value={category}
                onChange={(event) => setCategory(event.target.value)}
              >
                <option value="">All categories</option>
                {(facets?.categories ?? []).map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </div>
            {(search || brand || category || standing) && (
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => {
                  setSearch('');
                  setBrand('');
                  setCategory('');
                  setStanding(null);
                }}
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {!data ? (
          !error && <TableSkeleton />
        ) : lines.length === 0 ? (
          <EmptyState {...whyEmpty(data.products, Boolean(search || brand || category))} />
        ) : (
          <>
            <PriceTable
              lines={lines}
              competitors={data.competitors}
              onOpen={(line) => open(line.id)}
              onCheck={(line) => void checkNow(line)}
              checking={checking}
            />
            {lines.length < data.total && (
              <div className="show-more">
                <span className="small muted">
                  Showing {count(lines.length)} of {count(data.total)}
                </span>
                <button type="button" className="btn btn--sm" onClick={() => setPageSize((size) => size + PAGE)}>
                  Show {PAGE} more
                </button>
              </div>
            )}
          </>
        )}
      </Card>

      {opened && data && (
        <ProductDrawer
          key={opened.product.id}
          row={opened}
          line={lineFromRow(opened, data.competitors, siteName)}
          checking={checking === opened.product.id}
          onCheck={checkNow}
          onClose={close}
          onChanged={reload}
        />
      )}
    </div>
  );
}
