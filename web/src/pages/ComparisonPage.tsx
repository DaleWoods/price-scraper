import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  api,
  ApiError,
  formatDateTime,
  formatMoney,
  relativeTime,
  type ComparisonResponse,
  type ComparisonRow,
  type CoverageEntry,
  type Fascia,
  type LookupStanding,
  type ProductHistoryEntry,
} from '../api';
import { CompetitorLabel } from '../components/CompetitorLogo';
import { PriceHistoryChart } from '../components/PriceHistoryChart';
import { OurPrice, PriceTable, StandingTiles, TheirPrice, WhereWeStand } from '../components/prices';
import { ProductImage } from '../components/ProductImage';
import { RunProgressPanel } from '../components/RunProgress';
import { Alert, Card, EmptyState, TableSkeleton, useToast } from '../components/ui';
import { lineFromRow, type PriceLine } from '../priceLine';
import { STANDING_WORDS } from '../standing';

const MAIN_TILES: LookupStanding[] = ['higher', 'equal', 'lower', 'not_sold', 'not_checked'];
const PAGE = 100;

const count = (value: number) => value.toLocaleString('en-GB');

/**
 * All products: everything one of our sites sells, beside what each competitor
 * charges for it. It reports; what to do about any of it is for the reader.
 */
export function ComparisonPage() {
  const toast = useToast();
  const navigate = useNavigate();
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

  const [checking, setChecking] = useState<number | null>(null);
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

  /** Check one product live at every competitor, then show its result. */
  const checkNow = async (line: Pick<PriceLine, 'id' | 'sku'>) => {
    setChecking(line.id);
    try {
      const { productId } = await api.lookup(line.sku);
      navigate(`/check?product=${productId}&t=${Date.now()}`);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not start the check', 'error');
      setChecking(null);
    }
  };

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
          <EmptyState
            title={search ? `Nothing matches "${search}"` : 'No products here'}
            body={
              search
                ? 'Try the SKU, the manufacturer reference or part of the name — or choose another of our sites above.'
                : data.products > 0
                  ? 'Choose another tile above to see the rest.'
                  : 'Collect the feeds on Check prices to load everything we sell.'
            }
          />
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

function ProductDrawer({
  row,
  line,
  checking,
  onCheck,
  onClose,
  onChanged,
}: {
  row: ComparisonRow;
  line: PriceLine;
  checking: boolean;
  onCheck: (line: PriceLine) => Promise<void>;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const toast = useToast();
  const [removing, setRemoving] = useState<number | null>(null);
  const [history, setHistory] = useState<ProductHistoryEntry[]>([]);
  const [coverage, setCoverage] = useState<CoverageEntry[] | null>(null);
  const { product } = row;

  const load = useCallback(async () => {
    const [seen, answers] = await Promise.all([
      api.productHistory(product.id).catch(() => ({ observations: [] })),
      api.productCoverage(product.id).catch(() => ({ competitors: [] })),
    ]);
    setHistory(seen.observations);
    setCoverage(answers.competitors);
  }, [product.id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  /**
   * Drop a competitor's price for this product. The match goes with it:
   * leaving it would have the next check record the same price straight back.
   */
  const removePrice = async (entry: CoverageEntry) => {
    if (
      !window.confirm(
        `Remove ${entry.competitorName}'s price for ${product.internal_sku}?\n\n` +
          'Every price seen there for this product goes with it. The next check looks for it again.',
      )
    ) {
      return;
    }
    setRemoving(entry.competitorId);
    try {
      await api.removeCompetitorPrice(product.id, entry.competitorId);
      toast(`Removed ${entry.competitorName}'s price.`, 'ok');
      await Promise.all([load(), onChanged()]);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not remove that price', 'error');
    } finally {
      setRemoving(null);
    }
  };

  const deleteProduct = async () => {
    if (!window.confirm(`Delete ${product.internal_sku}?\n\nEvery price ever recorded for it goes too. This can't be undone.`)) return;
    try {
      await api.deleteProduct(product.id);
      toast(`Deleted ${product.internal_sku}.`, 'ok');
      onClose();
      await onChanged();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not delete that product', 'error');
    }
  };

  /** The price is on the row already; the panel knows better why there is none. */
  const offerAt = (entry: CoverageEntry) => {
    const offer = line.theirs.get(entry.competitorSlug);
    return !offer || entry.status === 'priced' ? offer : { ...offer, state: entry.status, url: entry.url };
  };

  const specs = Object.entries(product.specs ?? {});
  const barcode = product.gtin ?? null;
  const reference = product.mpn ?? (product.ean_mpn !== barcode ? product.ean_mpn : null);

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label={product.product_name}>
        <header className="drawer__header">
          <ProductImage
            className="drawer__image"
            imageUrl={product.image_url}
            sku={product.internal_sku}
            width={112}
            alt={product.product_name}
          />
          <div className="grow">
            <div className="topbar__eyebrow">{product.brand}</div>
            <h2 style={{ fontSize: 'var(--text-lg)' }}>{product.product_name}</h2>
            <div className="mono" style={{ marginTop: 4 }}>
              {[product.internal_sku, reference && `Ref ${reference}`, barcode && `Barcode ${barcode}`]
                .filter(Boolean)
                .join(' · ')}
            </div>
            <div className="drawer__actions">
              <button type="button" className="btn btn--sm" disabled={checking} onClick={() => void onCheck(line)}>
                {checking ? 'Starting…' : 'Check now'}
              </button>
              {line.url && (
                <a className="btn btn--sm" href={line.url} target="_blank" rel="noreferrer">
                  View on {line.siteName ?? 'our site'} ↗
                </a>
              )}
            </div>
          </div>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>

        <div className="drawer__body">
          <div className="drawer__summary">
            <div>
              <div className="xs muted">Our price{line.siteName ? ` at ${line.siteName}` : ''}</div>
              <OurPrice ours={line.ours} />
            </div>
            <div>
              <div className="xs muted">Where we stand</div>
              <WhereWeStand line={line} />
            </div>
          </div>

          <Card title="Each competitor" subtitle="What they charge, or why there is no price" bodyless>
            {!coverage ? (
              <div className="row muted" style={{ padding: 'var(--sp-4)' }}>
                <span className="spinner" /> Loading…
              </div>
            ) : coverage.length === 0 ? (
              <EmptyState title="No competitors switched on" body="Turn some on in Admin → Competitors." />
            ) : (
              <ul className="answers">
                {coverage.map((entry) => (
                  <li key={entry.competitorId} className="answers__row">
                    <div className="answers__who">
                      <CompetitorLabel
                        slug={entry.competitorSlug}
                        displayName={entry.competitorName}
                        hasLogo={entry.competitorHasLogo}
                        className="cell-primary"
                      />
                      {entry.reason && <div className="cell-secondary">{entry.reason}</div>}
                      {entry.status !== 'priced' && entry.lastCheckedAt && (
                        <div className="xs muted">Last looked {relativeTime(entry.lastCheckedAt)}</div>
                      )}
                    </div>
                    <TheirPrice offer={offerAt(entry)} ours={line.ours} />
                    <div className="answers__actions">
                      {entry.status === 'priced' && (
                        <button
                          type="button"
                          className="btn btn--sm btn--ghost"
                          disabled={removing === entry.competitorId}
                          onClick={() => void removePrice(entry)}
                          title="For a price that is wrong: removes it, and the next check looks again"
                        >
                          {removing === entry.competitorId ? 'Removing…' : 'Remove'}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {history.length > 0 && (
            <Card
              title="Prices over time"
              subtitle="Each competitor's price every time it was read — point at the line for the date and figure"
            >
              <PriceHistoryChart
                history={history}
                competitors={[...line.theirs.keys()]}
                ourPrice={line.ours.price}
                currency={product.currency}
              />
            </Card>
          )}

          {history.length > 0 && (
            <Card title="Every price read" subtitle="Newest first" bodyless>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Competitor</th>
                      <th className="num">Price</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.slice(0, 40).map((observation) => (
                      <tr key={observation.id}>
                        <td className="xs muted nowrap">{formatDateTime(observation.observed_at)}</td>
                        <td className="small">
                          <CompetitorLabel
                            slug={observation.competitor_slug}
                            displayName={observation.competitor_name}
                            hasLogo={observation.competitor_has_logo}
                            size="sm"
                          />
                        </td>
                        <td className="num">
                          <span className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                            {observation.promo && <span className="tag tag--sale tag--sm">Sale</span>}
                            {observation.in_stock === false && <span className="tag tag--oos tag--sm">Out of stock</span>}
                            <span className="price">{formatMoney(observation.price, product.currency)}</span>
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {specs.length > 0 && (
            <Card title="Details of our product">
              <div className="spec-grid">
                {specs.map(([key, value]) => (
                  <div className="spec" key={key}>
                    <div className="spec__key">{key.replace(/_/g, ' ')}</div>
                    <div className="spec__value">{value}</div>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {product.source === 'manual' && (
            <div className="row small muted">
              <span className="grow">
                Not in any of our feeds: it was added by hand or looked up, so no feed will ever take it off.
              </span>
              <button type="button" className="btn btn--sm" onClick={() => void deleteProduct()}>
                Delete this product
              </button>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
