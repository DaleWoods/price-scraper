import { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  formatDateTime,
  relativeTime,
  type Competitor,
  type RunItem,
  type ScrapeRun,
} from '../api';
import { whoStarted } from '../access';
import { Alert, Card, EmptyState, TableSkeleton, useToast } from '../components/ui';
import { ERROR_KIND_COPY } from '../errorKinds';
import { AddTestProductCard } from '../components/AddTestProduct';
import { useIsAdmin } from '../session';
import { parseSkuList } from '../skuList';

/** What a line of a check comes to. "Not tried": no page of theirs to try, or they were refusing us. */
const ITEM_STATUS: Record<string, string> = { ok: 'Worked', skipped: 'Not tried', error: 'Went wrong' };
const RUN_STATUS: Record<string, string> = { completed: 'Finished', running: 'Running', failed: 'Failed' };

const MODE_COPY: Record<string, string> = {
  prices: 'Reads the price again on every page already found to be one of our products',
  discover: 'Looks for our products at each competitor, without reading prices again',
  both: 'Looks for our products at each competitor and reads their prices',
};

export function RunsPage() {
  const toast = useToast();
  const isAdmin = useIsAdmin();
  const [runs, setRuns] = useState<ScrapeRun[]>([]);
  const [activeRunId, setActiveRunId] = useState<number | null>(null);
  const [competitors, setCompetitors] = useState<Competitor[]>([]);
  const [selectedRun, setSelectedRun] = useState<{ run: ScrapeRun; items: RunItem[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [mode, setMode] = useState('both');
  const [competitorId, setCompetitorId] = useState('');
  const [limit, setLimit] = useState('25');
  // Naming one SKU turns the run into a test of that single product. Pasting
  // its own page URL does the same thing without having to look the SKU up
  // first — either one is resolved to the same product server-side.
  const [sku, setSku] = useState('');
  const [productUrl, setProductUrl] = useState('');
  // A third way to scope a run: a specific, larger set of products — an
  // uploaded list of SKUs, rather than the whole catalogue or just one.
  const [bulkSkus, setBulkSkus] = useState<string[]>([]);
  const [bulkFileName, setBulkFileName] = useState<string | null>(null);
  const [unresolvedSkus, setUnresolvedSkus] = useState<string[] | null>(null);
  // A scoped run (one product, one URL, or an uploaded list) reuses each
  // competitor's cached URLs to stay fast; tick this to re-harvest first, for
  // a competitor page too new to be cached.
  const [forceHarvest, setForceHarvest] = useState(false);
  const scoped = sku.trim().length > 0 || productUrl.trim().length > 0 || bulkSkus.length > 0;

  const clearBulkSkus = () => {
    setBulkSkus([]);
    setBulkFileName(null);
  };

  const loadBulkSkuFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseSkuList(String(reader.result ?? ''));
      setBulkSkus(parsed);
      setBulkFileName(file.name);
      setSku('');
      setProductUrl('');
    };
    reader.readAsText(file);
  };

  const load = useCallback(async () => {
    try {
      const response = await api.runs();
      setRuns(response.runs);
      setActiveRunId(response.activeRunId);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Try reloading the page.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    void api
      .competitors()
      .then((response) => setCompetitors(response.competitors))
      .catch(() => undefined);
  }, [load]);

  // Poll while a run is in flight so counters move without a manual refresh.
  useEffect(() => {
    if (activeRunId === null) return;
    const timer = setInterval(() => void load(), 4000);
    return () => clearInterval(timer);
  }, [activeRunId, load]);

  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [clearing, setClearing] = useState(false);

  /**
   * Deleting a run removes it and its per-target detail. Price observations
   * reference the run with ON DELETE SET NULL, so the price history they hold
   * survives — which is why this needs no dire warning.
   */
  const remove = async (run: ScrapeRun) => {
    if (!window.confirm(`Delete check #${run.id}? The prices it recorded are kept.`)) return;
    setDeletingId(run.id);
    try {
      const result = await api.deleteRun(run.id);
      if (selectedRun?.run.id === run.id) setSelectedRun(null);
      await load();
      toast(
        result.observationsKept > 0
          ? `Check #${run.id} deleted. The prices it recorded are kept (${result.observationsKept.toLocaleString('en-GB')}).`
          : `Check #${run.id} deleted.`,
        'ok',
      );
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not delete that check', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const clearFinished = async () => {
    if (!window.confirm('Delete every check that has finished? The prices they recorded are kept.')) return;
    setClearing(true);
    try {
      const result = await api.deleteFinishedRuns();
      setSelectedRun(null);
      await load();
      toast(`Deleted ${result.deleted} check${result.deleted === 1 ? '' : 's'}.`, 'ok');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not delete them', 'error');
    } finally {
      setClearing(false);
    }
  };

  const start = async () => {
    setUnresolvedSkus(null);
    try {
      const oneSku = sku.trim();
      const oneUrl = productUrl.trim();
      const { run, unresolvedSkus: unresolved } = await api.startRun({
        mode,
        competitorId: competitorId ? Number(competitorId) : null,
        // A scoped run is a test of a named set of products, so a product
        // cap on top of it would only be confusing.
        limit: scoped ? null : limit ? Number(limit) : null,
        sku: oneSku || undefined,
        // The SKU wins if both are somehow filled in; the bulk list only
        // applies when neither single-product field is.
        productUrl: !oneSku && oneUrl ? oneUrl : undefined,
        skus: !oneSku && !oneUrl && bulkSkus.length > 0 ? bulkSkus : undefined,
        forceHarvest: scoped ? forceHarvest : undefined,
      });
      const scopeLabel = oneSku
        ? ` for ${oneSku}`
        : oneUrl
          ? ' for that product'
          : bulkSkus.length > 0
            ? // Several values can be the same product (its SKU, barcode and
              // reference all in one feed row), so the product count comes from
              // the run itself, not from the number of values matched.
              ` for ${run.product_count ?? 1} product(s) — ` +
              `${bulkSkus.length - (unresolved?.length ?? 0)} of ${bulkSkus.length} uploaded values matched`
            : '';
      toast(`Run #${run.id} started${scopeLabel}.`, 'ok');
      if (unresolved && unresolved.length > 0) setUnresolvedSkus(unresolved);
      void load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not start the check', 'error');
    }
  };

  const openRun = async (id: number) => {
    try {
      setSelectedRun(await api.run(id));
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not load that check', 'error');
    }
  };

  return (
    <div className="page">
      <p className="page__intro">
        What every check did, product by product, including what went wrong. A check can also be started here with more
        settings than on <strong>Check prices</strong>, which is the page for everyday use.
      </p>

      {error && <Alert tone="danger" title="Could not load the checks">{error}</Alert>}

      <AddTestProductCard onAdded={load} />

      <Card title="Start a check" subtitle={MODE_COPY[mode]}>
        <div className="filter-bar">
          <div className="field field--own-width">
            <label className="label" htmlFor="mode">
              What to do
            </label>
            <select
              id="mode"
              className="select"
              value={mode}
              onChange={(event) => setMode(event.target.value)}
              style={{ width: 250 }}
            >
              <option value="both">Find products and read prices</option>
              <option value="prices">Read prices only</option>
              <option value="discover">Find products only</option>
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="competitor">
              Competitor
            </label>
            <select
              id="competitor"
              className="select"
              value={competitorId}
              onChange={(event) => setCompetitorId(event.target.value)}
            >
              <option value="">All switched on</option>
              {competitors
                .filter((competitor) => competitor.enabled)
                .map((competitor) => (
                  <option key={competitor.id} value={competitor.id}>
                    {competitor.display_name}
                  </option>
                ))}
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="sku">
              One product
            </label>
            <input
              id="sku"
              className="input"
              placeholder="SKU, barcode or reference"
              value={sku}
              onChange={(event) => {
                setSku(event.target.value);
                if (event.target.value.trim()) {
                  setProductUrl('');
                  clearBulkSkus();
                }
              }}
              style={{ width: 200 }}
            />
          </div>
          <div className="field field--own-width">
            <label className="label" htmlFor="product-url">
              …or its address on our site
            </label>
            <input
              id="product-url"
              className="input"
              placeholder="https://www.goldsmiths.co.uk/…"
              value={productUrl}
              onChange={(event) => {
                setProductUrl(event.target.value);
                if (event.target.value.trim()) {
                  setSku('');
                  clearBulkSkus();
                }
              }}
              style={{ width: 260 }}
            />
          </div>
          <div className="field field--own-width">
            <label className="label" htmlFor="bulk-skus">
              …or upload a list
            </label>
            {bulkFileName ? (
              <div className="row small" style={{ gap: 8, marginTop: 8 }}>
                <span className="badge badge--info">
                  {bulkSkus.length} value{bulkSkus.length === 1 ? '' : 's'} · {bulkFileName}
                </span>
                <button type="button" className="btn btn--sm btn--ghost" onClick={clearBulkSkus}>
                  Clear
                </button>
              </div>
            ) : (
              <input
                id="bulk-skus"
                className="input"
                type="file"
                accept=".txt,.csv,.tsv"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) loadBulkSkuFile(file);
                  event.target.value = '';
                }}
                style={{ width: 220 }}
              />
            )}
          </div>
          {scoped && (
            <div className="field">
              <span className="label">Their page lists</span>
              <label className="row small" style={{ gap: 8, cursor: 'pointer', marginTop: 8 }}>
                <input
                  type="checkbox"
                  checked={forceHarvest}
                  onChange={(event) => setForceHarvest(event.target.checked)}
                />
                Read again first
              </label>
            </div>
          )}
          <div className="field">
            <label className="label" htmlFor="limit">
              Product limit
            </label>
            <input
              id="limit"
              className="input"
              type="number"
              min={1}
              value={limit}
              onChange={(event) => setLimit(event.target.value)}
              disabled={scoped}
              style={{ width: 110 }}
            />
          </div>
          <button
            type="button"
            className="btn btn--accent"
            onClick={start}
            disabled={activeRunId !== null}
          >
            {activeRunId !== null ? (
              <>
                <span className="spinner" /> Check #{activeRunId} is running
              </>
            ) : (
              'Start check'
            )}
          </button>
        </div>

        <p className="small muted" style={{ marginTop: 'var(--sp-4)' }}>
          Fill in one of the three boxes to check only those products, or leave them empty to work through everything we
          sell, up to the product limit. The products have to be in the app already, from a feed or added above, and only
          competitors that are switched on are checked.
        </p>
        <p className="small muted" style={{ marginBottom: 0 }}>
          Each competitor's list of product pages is read again once a week. For something they have added since, tick{' '}
          <strong>Read again first</strong>, which appears once a box is filled in. It can add several minutes.
        </p>
      </Card>

      {unresolvedSkus && unresolvedSkus.length > 0 && (
        <Alert tone="warn" title={`${unresolvedSkus.length} of the uploaded values weren't found`}>
          The check started for the rest. These aren't the SKU, barcode or reference of any product in the app:{' '}
          <span className="mono">
            {unresolvedSkus.slice(0, 15).join(', ')}
            {unresolvedSkus.length > 15 ? `, and ${unresolvedSkus.length - 15} more` : ''}
          </span>
        </Alert>
      )}

      <Card
        title="Recent checks"
        actions={
          isAdmin && runs.some((run) => run.status !== 'running') ? (
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => void clearFinished()}
              disabled={clearing}
            >
              {clearing ? 'Clearing…' : 'Clear finished checks'}
            </button>
          ) : undefined
        }
        bodyless
      >
        {loading ? (
          <TableSkeleton columns={7} />
        ) : runs.length === 0 ? (
          <EmptyState mark="↻" title="No checks yet" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Check</th>
                  <th>Status</th>
                  <th>Competitor</th>
                  <th className="num">{ITEM_STATUS.ok}</th>
                  <th className="num">{ITEM_STATUS.error}</th>
                  <th className="num">{ITEM_STATUS.skipped}</th>
                  <th>Started by</th>
                  <th className="num">Started</th>
                  {isAdmin && <th />}
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id} className="table__row--clickable" onClick={() => void openRun(run.id)}>
                    <td className="cell-primary mono">#{run.id}</td>
                    <td>
                      <span
                        className={`badge badge--${
                          run.status === 'completed' ? 'lower' : run.status === 'failed' ? 'higher' : 'warn'
                        }`}
                      >
                        {run.status === 'running' && <span className="badge__dot" />}
                        {RUN_STATUS[run.status] ?? run.status}
                      </span>
                    </td>
                    <td className="small muted">
                      {run.competitor_name ?? 'All switched on'}
                      {run.product_sku && (
                        <div className="cell-secondary xs">
                          1 product · <span className="mono">{run.product_sku}</span>
                        </div>
                      )}
                      {run.product_count != null && (
                        <div className="cell-secondary xs">List of {run.product_count.toLocaleString('en-GB')}</div>
                      )}
                    </td>
                    <td className="num">{run.ok_count.toLocaleString('en-GB')}</td>
                    <td className="num" style={{ color: run.error_count > 0 ? 'var(--pos-higher-fg)' : undefined }}>
                      {run.error_count.toLocaleString('en-GB')}
                    </td>
                    <td className="num muted">{run.skipped_count.toLocaleString('en-GB')}</td>
                    <StartedBy run={run} />
                    <td className="num xs muted nowrap">{relativeTime(run.started_at)}</td>
                    {isAdmin && (
                      <td className="num">
                        {run.status !== 'running' && (
                          <button
                            type="button"
                            className="btn btn--sm btn--ghost"
                            disabled={deletingId === run.id}
                            // The row itself opens the run, so stop the click here.
                            onClick={(event) => {
                              event.stopPropagation();
                              void remove(run);
                            }}
                          >
                            {deletingId === run.id ? 'Deleting…' : 'Delete'}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {selectedRun && (
        <Card
          title={`Check #${selectedRun.run.id}, product by product`}
          subtitle={`Started ${formatDateTime(selectedRun.run.started_at)}. What went wrong is listed first`}
          actions={
            <button type="button" className="btn btn--sm btn--ghost" onClick={() => setSelectedRun(null)}>
              Close
            </button>
          }
          bodyless
        >
          {selectedRun.run.error && (
            <div style={{ padding: 'var(--sp-4) var(--sp-6) 0' }}>
              <Alert tone="danger" title="The check failed">
                {selectedRun.run.error}
              </Alert>
            </div>
          )}
          {selectedRun.items.length === 0 ? (
            <EmptyState title="Nothing recorded" body="This check had nothing to do." />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Competitor</th>
                    <th>Status</th>
                    <th>Detail</th>
                    <th className="num">Took</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedRun.items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <div className="cell-primary truncate" style={{ maxWidth: 220 }}>
                          {item.product_name ?? '—'}
                        </div>
                        <div className="cell-secondary mono">{item.internal_sku ?? ''}</div>
                      </td>
                      <td className="small muted">{item.competitor_name ?? '—'}</td>
                      <td>
                        <span
                          className={`badge badge--${
                            item.status === 'ok' ? 'lower' : item.status === 'error' ? 'higher' : 'neutral'
                          }`}
                        >
                          {item.status === 'error' && item.error_kind
                            ? (ERROR_KIND_COPY[item.error_kind] ?? item.error_kind)
                            : (ITEM_STATUS[item.status] ?? item.status)}
                        </span>
                      </td>
                      <td className="xs muted" style={{ maxWidth: 420 }}>
                        {item.error ?? '—'}
                        {item.url && (
                          <div>
                            <a href={item.url} target="_blank" rel="noreferrer noopener">
                              {item.url.slice(0, 70)}…
                            </a>
                          </div>
                        )}
                      </td>
                      <td className="num xs muted">{item.duration_ms ? `${(item.duration_ms / 1000).toFixed(1)}s` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

function StartedBy({ run }: { run: ScrapeRun }) {
  const { who, note } = whoStarted(run);
  return (
    <td className="small muted">
      {who}
      {note && <div className="cell-secondary xs">{note}</div>}
    </td>
  );
}
