import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type ComparisonResponse, type Fascia, type LookupStanding } from '../api';
import { PriceTable, StandingTiles } from '../components/prices';
import { ProductDrawer, useCheckNow } from '../components/ProductDrawer';
import { RunProgressPanel } from '../components/RunProgress';
import { Alert, Card, EmptyState, TableSkeleton, useToast } from '../components/ui';
import { lineFromRow } from '../priceLine';
import { STANDING_WORDS, whyEmpty } from '../standing';

const MAIN_TILES: LookupStanding[] = ['higher', 'equal', 'lower', 'not_sold', 'not_checked'];
const PAGE = 100;

const count = (value: number) => value.toLocaleString('en-GB');

/**
 * All products: everything one of our sites sells, beside what each competitor
 * charges for it. It reports; what to do about any of it is for the reader.
 */
export function ComparisonPage() {
  const toast = useToast();
  const { checking, checkNow } = useCheckNow();
  const [data, setData] = useState<ComparisonResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [facets, setFacets] = useState<{ brands: string[]; categories: string[] }>({ brands: [], categories: [] });
  const [openId, setOpenId] = useState<number | null>(null);

  // Prices are per site, so this chooses whose price the whole page compares.
  const [fascias, setFascias] = useState<Fascia[] | null>(null);
  const [fascia, setFascia] = useState('');
  const [search, setSearch] = useState('');
  const [brand, setBrand] = useState('');
  const [category, setCategory] = useState('');
  const [standing, setStanding] = useState<LookupStanding | null>(null);
  const [pageSize, setPageSize] = useState(PAGE);

  const [runWatch, setRunWatch] = useState(0);
  const [fullRunning, setFullRunning] = useState(false);

  const filters = useMemo(() => ({ fascia, search, brand, category, standing }), [fascia, search, brand, category, standing]);

  useEffect(() => {
    api
      .fascias()
      .then((response) => {
        setFascias(response.fascias);
        setFascia((current) => current || (response.fascias[0]?.code ?? ''));
      })
      // The page still works: the server falls back to the first site.
      .catch(() => setFascias([]));
    api
      .facets()
      .then(setFacets)
      .catch(() => undefined);
  }, []);

  // Answers can arrive out of order: a wide search is slower than the narrower
  // one typed after it. Only the answer to the latest question is shown.
  const asked = useRef(0);
  const load = useCallback(async () => {
    const question = ++asked.current;
    try {
      const response = await api.comparison({ ...filters, limit: pageSize });
      if (question !== asked.current) return;
      setData(response);
      setError(null);
    } catch (err) {
      if (question !== asked.current) return;
      setError(err instanceof ApiError ? err.message : 'Could not load the prices');
    }
  }, [filters, pageSize]);

  useEffect(() => {
    if (!fascias) return;
    // Waits a moment, so typing in the search box is one request, not one a letter.
    const timer = window.setTimeout(() => void load(), 250);
    return () => window.clearTimeout(timer);
  }, [load, fascias]);

  // A new search or filter starts again from the top.
  useEffect(() => setPageSize(PAGE), [filters]);

  // Is a check of every product running? The callout offering one is hidden while it is.
  useEffect(() => {
    let cancelled = false;
    const look = () =>
      api
        .runProgress()
        .then(({ running }) => {
          if (!cancelled) setFullRunning(running);
        })
        .catch(() => undefined);
    void look();
    const timer = window.setInterval(look, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [runWatch]);

  const checkEverything = async () => {
    try {
      await api.startRun({ mode: 'both' });
      setFullRunning(true);
      setRunWatch((n) => n + 1);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not start the check', 'error');
    }
  };

  const siteName = fascias?.find((option) => option.code === fascia)?.name ?? null;
  const lines = useMemo(
    () => (data?.rows ?? []).map((row) => lineFromRow(row, data!.competitors, siteName)),
    [data, siteName],
  );
  const open = data?.rows.find((row) => row.product.id === openId) ?? null;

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

      <RunProgressPanel watch={runWatch} onChange={() => void load()} />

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
          <button type="button" className="btn btn--primary" onClick={() => void checkEverything()}>
            Check every product now
          </button>
        </div>
      )}

      {error && (
        <Alert tone="danger" title="Could not load the prices">
          {error}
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
            <div className="field">
              <label className="label" htmlFor="fascia">
                Our site
              </label>
              <select id="fascia" className="select" value={fascia} onChange={(event) => setFascia(event.target.value)}>
                {(fascias ?? []).map((option) => (
                  <option key={option.code} value={option.code}>
                    {option.name}
                    {option.priced === 0 ? ' — no prices loaded' : ''}
                  </option>
                ))}
              </select>
            </div>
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
                {facets.brands.map((value) => (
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
                {facets.categories.map((value) => (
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
              onOpen={(line) => setOpenId(line.id)}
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

      {open && data && (
        <ProductDrawer
          row={open}
          line={lineFromRow(open, data.competitors, siteName)}
          checking={checking === open.product.id}
          onCheck={checkNow}
          onClose={() => setOpenId(null)}
          onChanged={load}
        />
      )}
    </div>
  );
}
