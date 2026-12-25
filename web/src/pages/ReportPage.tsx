import { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  formatMoney,
  relativeTime,
  type Fascia,
  type MovementReport,
  type PriceMovement,
} from '../api';
import { Alert, Card, EmptyState, Stat, TableSkeleton, useToast } from '../components/ui';
import { EvidenceStrip } from '../components/EvidenceStrip';
import { CompetitorLabel } from '../components/CompetitorLogo';
import { STANDING_WORDS } from '../standing';

/**
 * Every price that changed, theirs and ours, and where each one leaves us.
 */
const WINDOWS = [
  { days: 1, label: 'Last 24 hours' },
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
  { days: 90, label: 'Last 90 days' },
];

/**
 * A price change. Everywhere in this app red is "they are cheaper" and green is
 * "we are", so a competitor's price going down is red and going up is green.
 * One of our own is neither, and the arrow alone says which way it went.
 */
function Direction({ movement }: { movement: PriceMovement }) {
  if (movement.deltaAbs == null) return <span className="muted">—</span>;

  const cut = movement.deltaAbs < 0;
  const tone =
    movement.side === 'ours' ? 'badge--neutral' : cut ? 'badge--higher' : 'badge--lower';

  return (
    <span
      className={`badge ${tone}`}
      title={
        movement.side === 'ours'
          ? 'We changed our price'
          : cut
            ? 'They charge less than they did'
            : 'They charge more than they did'
      }
    >
      {cut ? '▼' : '▲'} {formatMoney(Math.abs(movement.deltaAbs))}
      {movement.deltaPct != null && ` (${Math.abs(movement.deltaPct).toFixed(1)}%)`}
    </span>
  );
}

export function ReportPage() {
  const toast = useToast();
  const [fascias, setFascias] = useState<Fascia[]>([]);
  const [fascia, setFascia] = useState('');
  const [days, setDays] = useState(1);
  const [side, setSide] = useState('all');
  const [undercutsOnly, setUndercutsOnly] = useState(false);
  const [report, setReport] = useState<MovementReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const { fascias: loaded } = await api.fascias();
        setFascias(loaded);
        setFascia((current) => current || loaded[0]?.code || '');
      } catch {
        // The report still renders; it just cannot offer a site to choose.
      }
    })();
  }, []);

  const load = useCallback(async () => {
    if (!fascia) return;
    setLoading(true);
    setError(null);
    try {
      setReport(await api.report({ fascia, days, side, undercutsOnly }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not build the report');
    } finally {
      setLoading(false);
    }
  }, [fascia, days, side, undercutsOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  const summary = report?.summary;

  return (
    <div className="page">
      <p className="page__intro">
        Every price that changed in the period you pick, <strong>theirs and ours</strong>, and where it leaves us at the
        site you pick.
      </p>

      <EvidenceStrip fascia={fascia} />

      {error && (
        <Alert tone="danger" title="Could not build the report">
          {error}
        </Alert>
      )}

      {summary && (
        <div className="stat-grid">
          <Stat
            label="They cut a price"
            value={summary.competitorCuts}
            tone={summary.competitorCuts > 0 ? 'higher' : 'info'}
            icon="▼"
          />
          <Stat label="They raised one" value={summary.competitorRises} tone="lower" icon="▲" />
          <Stat
            label="Now cheaper than us"
            value={summary.newlyUndercut}
            tone={summary.newlyUndercut > 0 ? 'higher' : 'lower'}
            icon="⚠"
          />
          <Stat
            label="No longer cheaper than us"
            value={summary.undercutResolved}
            tone="lower"
            icon="✓"
          />
          <Stat label="We changed a price" value={summary.ourChanges} tone="accent" icon="✎" />
          <Stat label="Products affected" value={summary.productsAffected} tone="info" icon="◼" />
        </div>
      )}

      <Card
        title="What moved"
        subtitle={
          report
            ? `${report.movements.length} change(s)${report.truncated ? ' (showing the most recent)' : ''}`
            : 'Loading…'
        }
        actions={
          <>
            <select
              className="select"
              value={fascia}
              onChange={(event) => setFascia(event.target.value)}
              aria-label="Our site"
            >
              {fascias.map((entry) => (
                <option key={entry.code} value={entry.code}>
                  {entry.name}
                </option>
              ))}
            </select>
            <select
              className="select"
              value={days}
              onChange={(event) => setDays(Number(event.target.value))}
              aria-label="Period"
            >
              {WINDOWS.map((window) => (
                <option key={window.days} value={window.days}>
                  {window.label}
                </option>
              ))}
            </select>
            <select
              className="select"
              value={side}
              onChange={(event) => setSide(event.target.value)}
              aria-label="Whose prices"
            >
              <option value="all">Theirs and ours</option>
              <option value="competitor">Competitors only</option>
              <option value="ours">Ours only</option>
            </select>
            <label className="small" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                checked={undercutsOnly}
                onChange={(event) => setUndercutsOnly(event.target.checked)}
              />
              Only where they're cheaper
            </label>
            <a
              className="btn btn--sm"
              href={api.reportCsvUrl({ fascia, days, side, undercutsOnly })}
              onClick={() => toast('Downloading the report…', 'info')}
            >
              Export CSV
            </a>
          </>
        }
        bodyless
      >
        {loading ? (
          <TableSkeleton columns={6} />
        ) : !report || report.movements.length === 0 ? (
          <EmptyState
            mark="—"
            title="Nothing moved"
            body={
              side === 'ours'
                ? 'None of our prices changed in this period.'
                : 'No price changed between one check and the next in this period.'
            }
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Who</th>
                  <th className="num">Was</th>
                  <th className="num">Now</th>
                  <th className="num">Change</th>
                  <th className="num">Our price</th>
                  <th className="num">Where we stand</th>
                  <th className="num">When</th>
                </tr>
              </thead>
              <tbody>
                {report.movements.map((movement, index) => (
                  <tr key={`${movement.side}-${movement.productId}-${movement.competitorId}-${index}`}>
                    <td>
                      <div className="cell-primary truncate" style={{ maxWidth: 240 }}>
                        {movement.productName}
                      </div>
                      <div className="cell-secondary mono">{movement.internalSku}</div>
                    </td>
                    <td>
                      {movement.side === 'ours' ? (
                        <span className="badge badge--accent">Us</span>
                      ) : (
                        <CompetitorLabel
                          slug={movement.competitorSlug ?? ''}
                          displayName={movement.competitorName ?? ''}
                          hasLogo={movement.competitorHasLogo}
                          className="cell-primary"
                        />
                      )}
                    </td>
                    <td className="num price muted">
                      {movement.previousPrice == null ? '—' : formatMoney(movement.previousPrice)}
                    </td>
                    <td className="num price">
                      {movement.price == null ? '—' : formatMoney(movement.price)}
                    </td>
                    <td className="num">
                      <Direction movement={movement} />
                    </td>
                    <td className="num price muted">
                      {movement.ourPrice == null ? '—' : formatMoney(movement.ourPrice)}
                    </td>
                    <td className="num">
                      {movement.position == null ? (
                        <span className="muted xs">—</span>
                      ) : (
                        <span className={`badge badge--${movement.position}`}>
                          {movement.position === 'higher'
                            ? STANDING_WORDS.higher
                            : movement.position === 'lower'
                              ? STANDING_WORDS.lower
                              : STANDING_WORDS.equal}
                        </span>
                      )}
                    </td>
                    <td className="num muted xs nowrap">{relativeTime(movement.changedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {report && (
        <p className="small muted">
          Built {relativeTime(report.generatedAt)} against{' '}
          <strong>{report.fascia?.name ?? 'no site'}</strong>. For one product's prices over time, open it on{' '}
          <strong>All products</strong>.
        </p>
      )}
    </div>
  );
}
