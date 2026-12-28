import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  api,
  ApiError,
  formatDateTime,
  formatMoney,
  relativeTime,
  type ComparisonRow,
  type CoverageEntry,
} from '../api';
import { useLoaded } from '../loading';
import type { PriceLine } from '../priceLine';
import { useIsAdmin } from '../session';
import { CompetitorLabel } from './CompetitorLogo';
import { PriceHistoryChart } from './PriceHistoryChart';
import { OurPrice, TheirPrice, WhereWeStand } from './prices';
import { ProductImage } from './ProductImage';
import { Alert, Card, EmptyState, NotLoaded, useToast } from './ui';

/** Check one product live at every competitor, then show its result. */
export function useCheckNow() {
  const toast = useToast();
  const navigate = useNavigate();
  /** The product whose check is being started. */
  const [checking, setChecking] = useState<number | null>(null);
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
  return { checking, checkNow };
}

/**
 * The product whose panel is open, as the table last had it.
 *
 * The table is read again while a check runs, and may no longer have it: it has
 * just been found, and the table is of those that have not. Whoever is reading
 * the panel is not done with it, so it stays open until they close it.
 */
export function useOpenProduct(rows: ComparisonRow[] | undefined) {
  const [opened, setOpened] = useState<ComparisonRow | null>(null);
  const find = (id: number) => rows?.find((row) => row.product.id === id);
  const latest = opened && (find(opened.product.id) ?? opened);
  useEffect(() => setOpened(latest), [latest]);
  return { opened: latest, open: (id: number) => setOpened(find(id) ?? null), close: () => setOpened(null) };
}

/** Shown wherever there would be competitors, when none of them is switched on. */
export function NoCompetitorsOn() {
  const isAdmin = useIsAdmin();
  return (
    <EmptyState
      title="No competitors switched on"
      body={isAdmin ? 'Turn some on in Admin → Competitors.' : 'An Admin can switch some on.'}
    />
  );
}

/** Everything about one product, opened beside the table it was clicked in. */
export function ProductDrawer({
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
  const isAdmin = useIsAdmin();
  const [removing, setRemoving] = useState<number | null>(null);
  const { product } = row;

  // Asked again whenever the row has been read again, as it is during a check: the two must not disagree.
  const askPast = useMemo(() => () => api.productHistory(row.product.id), [row]);
  const askAnswers = useMemo(() => () => api.productCoverage(row.product.id), [row]);
  const past = useLoaded(askPast, { keep: true });
  const answers = useLoaded(askAnswers, { keep: true });
  const history = past.data?.observations ?? [];
  const coverage = answers.data?.competitors ?? null;
  const reload = () => Promise.all([past.reload(), answers.reload(), onChanged()]);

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
      await reload();
      toast(`Removed ${entry.competitorName}'s price.`, 'ok');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not remove that price', 'error');
      void reload();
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
      void onChanged();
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
              <NotLoaded error={answers.error} rows={3} columns={3} />
            ) : coverage.length === 0 ? (
              <NoCompetitorsOn />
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
                      {isAdmin && entry.status === 'priced' && (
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

          {past.error && (
            <Alert tone="danger" title="The prices read before couldn't be loaded">
              {past.error} Trying again…
            </Alert>
          )}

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
              {isAdmin && (
                <button type="button" className="btn btn--sm" onClick={() => void deleteProduct()}>
                  Delete this product
                </button>
              )}
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
