import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, formatMoney, relativeTime, type AlertRow } from '../api';
import { Alert, Card, EmptyState, TableSkeleton, useToast } from '../components/ui';
import { CompetitorLabel } from '../components/CompetitorLogo';

/** The three kinds of alert, and how each is presented. */
const TYPE_COPY: Record<string, { label: string; badge: string; hint: string }> = {
  undercut: {
    label: "They're cheaper",
    badge: 'badge--higher',
    hint: 'A competitor with it in stock charges less than one of our sites does.',
  },
  price_drop: {
    label: 'Price drop',
    badge: 'badge--warn',
    hint: 'A competitor lowered their price by more than the figure an Admin has set. It may still be above ours.',
  },
  listing_gone: {
    label: 'Out of stock or gone',
    badge: 'badge--neutral',
    hint: 'A competitor no longer has it in stock, or has taken its page down.',
  },
};

const STATE_COPY: Record<string, { label: string; empty: string }> = {
  open: { label: 'open', empty: 'New ones appear when a check finds them.' },
  acknowledged: { label: 'marked as seen', empty: 'None has been marked as seen yet.' },
  resolved: { label: 'no longer true', empty: 'An alert moves here by itself once what it says stops being true.' },
  all: { label: 'in all', empty: 'No check has raised one yet.' },
};

/**
 * Alerts. Three kinds, all raised by checks rather than entered by hand. Two of
 * them close themselves when they stop being true; a price drop is something
 * that happened, so it stays until somebody marks it as seen.
 */
export function AlertsPage({ onQueueChange }: { onQueueChange: () => void }) {
  const toast = useToast();
  const [state, setState] = useState('open');
  const [type, setType] = useState('all');
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await api.alerts(state, type);
      setAlerts(response.alerts);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load alerts');
    } finally {
      setLoading(false);
    }
  }, [state, type]);

  useEffect(() => {
    void load();
  }, [load]);

  const acknowledge = async (alertRow: AlertRow) => {
    setBusyId(alertRow.id);
    try {
      await api.acknowledgeAlert(alertRow.id);
      setAlerts((current) => current.filter((row) => row.id !== alertRow.id));
      onQueueChange();
      toast(`Marked as seen: ${alertRow.internal_sku}.`, 'ok');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not mark that as seen', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const acknowledgeAll = async () => {
    setBulkBusy(true);
    try {
      const result = await api.acknowledgeAllAlerts();
      await load();
      onQueueChange();
      toast(`Marked ${result.acknowledged.toLocaleString('en-GB')} as seen.`, 'ok');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not mark them as seen', 'error');
    } finally {
      setBulkBusy(false);
    }
  };

  const copy = STATE_COPY[state] ?? STATE_COPY.open!;

  return (
    <div className="page">
      <p className="page__intro">
        Each check raises an alert when a competitor is <strong>cheaper than us</strong>, when one{' '}
        <strong>lowers their price</strong> sharply, and when one <strong>runs out of stock or takes the page down</strong>.
        The first and last close by themselves once they stop being true. An Admin sets how big a gap or a drop has to be.
        Marking one as seen takes it off this list for everybody.
      </p>

      {error && <Alert tone="danger" title="Could not load alerts">{error}</Alert>}

      <Card
        title="Alerts"
        subtitle={`${alerts.length} ${copy.label}`}
        actions={
          <>
            <select
              className="select"
              value={type}
              onChange={(event) => setType(event.target.value)}
              aria-label="Alert type"
            >
              <option value="all">Every kind</option>
              {Object.entries(TYPE_COPY).map(([value, { label }]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <select className="select" value={state} onChange={(event) => setState(event.target.value)} aria-label="Which alerts">
              <option value="open">Open</option>
              <option value="acknowledged">Marked as seen</option>
              <option value="resolved">No longer true</option>
              <option value="all">All of them</option>
            </select>
            {state === 'open' && alerts.length > 0 && (
              <button type="button" className="btn btn--sm" onClick={() => void acknowledgeAll()} disabled={bulkBusy}>
                {bulkBusy ? 'Marking…' : 'Mark all as seen'}
              </button>
            )}
          </>
        }
        bodyless
      >
        {loading ? (
          <TableSkeleton columns={4} />
        ) : alerts.length === 0 ? (
          <EmptyState mark="✓" title={state === 'open' ? 'No open alerts' : 'No alerts here'} body={copy.empty} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Alert</th>
                  <th>Competitor</th>
                  <th className="num">By how much</th>
                  <th className="num">Raised</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {alerts.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <div className="cell-primary truncate" style={{ maxWidth: 260 }}>
                        {row.product_name}
                      </div>
                      <div className="cell-secondary mono">
                        {row.internal_sku}
                        {row.fascia_name ? ` · ${row.fascia_name}` : ''}
                        {row.delisted_at ? ' · no longer in our feed' : ''}
                      </div>
                      {row.type !== 'undercut' && (
                        <div className="cell-secondary xs">{row.message}</div>
                      )}
                    </td>
                    <td>
                      <span
                        className={`badge ${TYPE_COPY[row.type]?.badge ?? 'badge--neutral'}`}
                        title={TYPE_COPY[row.type]?.hint ?? row.type}
                      >
                        {TYPE_COPY[row.type]?.label ?? row.type}
                      </span>
                    </td>
                    <td>
                      <CompetitorLabel
                        slug={row.competitor_slug}
                        displayName={row.competitor_name}
                        hasLogo={row.competitor_has_logo}
                        className="cell-primary"
                      />
                    </td>
                    <td className="num price">
                      {row.delta_abs == null
                        ? '—'
                        : `${formatMoney(row.delta_abs)} (${row.delta_pct?.toFixed(1) ?? '—'}%)`}
                    </td>
                    <td className="num muted xs nowrap">{relativeTime(row.created_at)}</td>
                    <td className="num nowrap">
                      {row.state === 'open' ? (
                        <button
                          type="button"
                          className="btn btn--sm btn--ghost"
                          disabled={busyId === row.id}
                          onClick={() => void acknowledge(row)}
                        >
                          {busyId === row.id ? 'Saving…' : 'Mark as seen'}
                        </button>
                      ) : (
                        <span className={`badge badge--${row.state === 'resolved' ? 'lower' : 'neutral'}`}>
                          {row.state === 'resolved' ? 'No longer true' : 'Seen'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
