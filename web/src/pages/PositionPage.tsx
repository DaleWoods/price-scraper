import { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  formatMoney,
  relativeTime,
  type BasisSplit,
  type CoverageGapReport,
  type Fascia,
  type PositionAnalysis,
  type PositionBreakdown,
  type PositionTrendPoint,
  type StockOpportunity,
} from '../api';
import { Alert, Card, EmptyState, Stat, TableSkeleton } from '../components/ui';
import { EvidenceStrip } from '../components/EvidenceStrip';
import { STANDING_HELP, STANDING_WORDS } from '../standing';

/**
 * Our prices against competitors' across a whole range, added up.
 *
 * All products and What changed go product by product. This is the same figures
 * by brand, category and competitor. It says where things stand and stops
 * there: what to do about any of it is not for the app to say.
 */

const share = (part: number, whole: number) => (whole === 0 ? 0 : (part / whole) * 100);

/**
 * Who is cheaper, and by what share of our price, in words rather than a plus
 * or a minus. Only the percentage: the middle gap in pounds and the middle gap
 * as a percentage are usually two different products, and side by side they
 * could name opposite sides as the cheaper one.
 */
function Gap({ pct }: { pct: number | null }) {
  if (pct == null) return <span className="muted">—</span>;
  if (Math.abs(pct) < 0.05) return <span className="muted">{STANDING_WORDS.equal}</span>;
  return (
    <>
      <span className="price">{Math.abs(pct).toFixed(1)}%</span>
      <div className="cell-secondary xs">{pct > 0 ? STANDING_WORDS.higher : STANDING_WORDS.lower}</div>
    </>
  );
}

/** How the products divide, in the order they are always listed in. */
function PositionBar({ row }: { row: Pick<PositionBreakdown, 'compared' | 'lower' | 'equal' | 'higher'> }) {
  return (
    <div
      className="position-bar"
      role="img"
      aria-label={`${STANDING_WORDS.higher}: ${row.higher}. ${STANDING_WORDS.equal}: ${row.equal}. ${STANDING_WORDS.lower}: ${row.lower}.`}
      title={`${STANDING_WORDS.higher}: ${row.higher} · ${STANDING_WORDS.equal}: ${row.equal} · ${STANDING_WORDS.lower}: ${row.lower}`}
    >
      {(['higher', 'equal', 'lower'] as const).map((side) => (
        <span key={side} className={`position-bar__seg position-bar__seg--${side}`} style={{ width: `${share(row[side], row.compared)}%` }} />
      ))}
    </div>
  );
}

function BreakdownTable({ rows, label }: { rows: PositionBreakdown[]; label: string }) {
  if (rows.length === 0) {
    return (
      <EmptyState
        mark="—"
        title="Nothing to compare yet"
        body={`Each ${label.toLowerCase()} appears here once one of its products has a competitor price.`}
      />
    );
  }
  return (
    <div className="table-wrap">
      <table className="table table--figures">
        <thead>
          <tr>
            <th>{label}</th>
            <th className="num">Products compared</th>
            <th style={{ width: 180 }} />
            <th className="num">{STANDING_WORDS.higher}</th>
            <th className="num">{STANDING_WORDS.equal}</th>
            <th className="num">{STANDING_WORDS.lower}</th>
            <th className="num" title={TYPICAL_GAP}>
              Typical gap
            </th>
            <th className="num" style={{ width: 150 }}>
              Most they're cheaper by
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td className="cell-primary">{row.key}</td>
              <td className="num">{row.compared.toLocaleString('en-GB')}</td>
              <td>
                <PositionBar row={row} />
              </td>
              {[row.higher, row.equal, row.lower].map((count, index) => (
                <td key={index} className="num">
                  {share(count, row.compared).toFixed(0)}%
                </td>
              ))}
              <td className="num">
                <Gap pct={row.medianGapPct} />
              </td>
              <td className="num">
                {row.worstGapAbs == null || row.worstGapAbs <= 0.005 ? (
                  <span className="muted">—</span>
                ) : (
                  <>
                    <span className="price">{formatMoney(row.worstGapAbs)}</span>
                    <div className="cell-secondary mono xs">{row.worstGapSku}</div>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const TYPICAL_GAP = 'The middle one, as a share of our price: half the products are above it and half below.';

/** The share of products a competitor is cheaper on, week by week. */
function TrendChart({ trend }: { trend: PositionTrendPoint[] }) {
  const points = trend.filter((point) => point.compared > 0);
  if (points.length < 2) {
    return <p className="small muted">This needs prices from at least two different weeks.</p>;
  }

  // A fixed 0–100 axis, not one scaled to the data. Scaling to the maximum
  // makes a series sitting between 63% and 69% fill the chart and look
  // dramatic, when the honest picture is a high, fairly steady figure. On a
  // percentage chart the bar height should mean the percentage.
  return (
    <div className="trend">
      {points.map((point) => {
        const week = new Date(`${point.weekStart}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
        return (
          <div
            key={point.weekStart}
            className="trend__col"
            title={`Week of ${week}: they were cheaper on ${point.higher.toLocaleString('en-GB')} of ${point.compared.toLocaleString('en-GB')} products compared`}
          >
            <div className="trend__bar-wrap">
              <div className="trend__bar" style={{ height: `${point.higherPct}%` }} />
            </div>
            <div className="trend__value">{point.higherPct.toFixed(0)}%</div>
            <div className="trend__label">{week}</div>
          </div>
        );
      })}
    </div>
  );
}

const SALE_ROWS: { basis: BasisSplit['basis']; label: string }[] = [
  { basis: 'like_for_like', label: 'Neither of us has it on sale' },
  { basis: 'ours_promotional', label: 'Only we have it on sale' },
  { basis: 'theirs_promotional', label: 'Only they have it on sale' },
  { basis: 'both_promotional', label: 'Both of us have it on sale' },
];

/** The same products, by whose price is a sale price. The rows add up to every product compared. */
function SaleTable({ rows }: { rows: BasisSplit[] }) {
  const total = rows.reduce((sum, row) => sum + row.compared, 0);
  if (total === 0) return <EmptyState mark="—" title="Nothing to compare yet" />;
  return (
    <div className="table-wrap">
      <table className="table table--figures">
        <thead>
          <tr>
            <th style={{ minWidth: 150 }}>Whose price is a sale price</th>
            <th className="num">Products compared</th>
            <th style={{ width: 180 }} />
            <th className="num">{STANDING_WORDS.higher}</th>
            <th className="num">{STANDING_WORDS.equal}</th>
            <th className="num">{STANDING_WORDS.lower}</th>
          </tr>
        </thead>
        <tbody>
          {SALE_ROWS.map(({ basis, label }) => {
            const row = rows.find((entry) => entry.basis === basis);
            if (!row || row.compared === 0) return null;
            return (
              <tr key={basis}>
                <td className="cell-primary">{label}</td>
                <td className="num">{row.compared.toLocaleString('en-GB')}</td>
                <td>
                  <PositionBar row={row} />
                </td>
                {[row.higher, row.equal, row.lower].map((count, index) => (
                  <td key={index} className="num">
                    {share(count, row.compared).toFixed(0)}%
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ProductCell({ name, sku, brand }: { name: string; sku: string; brand?: string }) {
  return (
    <td>
      <div className="cell-primary truncate" style={{ maxWidth: 320 }} title={name}>
        {name}
      </div>
      <div className="cell-secondary xs">
        {brand && `${brand} · `}
        <span className="mono">{sku}</span>
      </div>
    </td>
  );
}

export function PositionPage() {
  const [fascias, setFascias] = useState<Fascia[]>([]);
  const [fascia, setFascia] = useState('');
  const [analysis, setAnalysis] = useState<PositionAnalysis | null>(null);
  const [gaps, setGaps] = useState<CoverageGapReport | null>(null);
  const [soldOut, setSoldOut] = useState<{ total: number; opportunities: StockOpportunity[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const { fascias: loaded } = await api.fascias();
        setFascias(loaded);
        setFascia((current) => current || loaded[0]?.code || '');
      } catch {
        setError('Could not load our sites. Try reloading the page.');
      }
    })();
  }, []);

  const load = useCallback(async (site: string, isCurrent: () => boolean) => {
    setAnalysis(null);
    setGaps(null);
    setSoldOut(null);
    setError(null);
    try {
      const [position, coverage, stock] = await Promise.all([
        api.position(site),
        api.coverageGaps(site),
        api.stockOpportunities(site),
      ]);
      if (!isCurrent()) return;
      setAnalysis(position);
      setGaps(coverage);
      setSoldOut(stock);
    } catch (err) {
      if (isCurrent()) setError(err instanceof ApiError ? err.message : 'Could not work out the figures');
    }
  }, []);

  useEffect(() => {
    if (!fascia) return;
    let current = true;
    void load(fascia, () => current);
    return () => {
      current = false;
    };
  }, [fascia, load]);

  const overall = analysis?.overall;
  const loading = !analysis && !error;
  const percent = (count: number | undefined) =>
    overall && count != null ? `${share(count, overall.compared).toFixed(0)}%` : '—';
  const products = (count: number | undefined) =>
    count == null ? undefined : `${count.toLocaleString('en-GB')} product${count === 1 ? '' : 's'}`;

  return (
    <div className="page">
      <p className="page__intro">
        Our prices against theirs across the whole range of one of our sites, by brand, category and competitor. Each
        product is compared with the cheapest competitor that has it in stock.
      </p>

      <div className="row">
        <label className="label" htmlFor="position-site">
          Our site
        </label>
        <select id="position-site" className="select" value={fascia} onChange={(event) => setFascia(event.target.value)}>
          {fascias.map((entry) => (
            <option key={entry.code} value={entry.code}>
              {entry.name}
            </option>
          ))}
        </select>
      </div>

      <EvidenceStrip fascia={fascia} />

      {error && (
        <Alert tone="danger" title="Could not work out the figures">
          {error}
        </Alert>
      )}

      {!error && (
        <div className="stat-grid">
          <Stat label="Products compared" value={overall ? overall.compared.toLocaleString('en-GB') : '—'} tone="info" icon="◼" />
          <Stat label={STANDING_WORDS.higher} value={percent(overall?.higher)} meta={products(overall?.higher)} tone="higher" icon="▼" />
          <Stat label={STANDING_WORDS.equal} value={percent(overall?.equal)} meta={products(overall?.equal)} tone="equal" icon="=" />
          <Stat label={STANDING_WORDS.lower} value={percent(overall?.lower)} meta={products(overall?.lower)} tone="lower" icon="▲" />
        </div>
      )}

      <Card title="By brand" bodyless>
        {loading ? <TableSkeleton columns={6} /> : <BreakdownTable rows={analysis?.byBrand ?? []} label="Brand" />}
      </Card>

      <Card title="By category" bodyless>
        {loading ? <TableSkeleton columns={6} /> : <BreakdownTable rows={analysis?.byCategory ?? []} label="Category" />}
      </Card>

      <Card
        title="By competitor"
        subtitle="Every product we both have in stock, not only the ones where they are the cheapest"
        bodyless
      >
        {loading ? (
          <TableSkeleton columns={6} />
        ) : (
          <BreakdownTable rows={analysis?.byCompetitor ?? []} label="Competitor" />
        )}
      </Card>

      <Card title="Sale prices" subtitle="The same products, by whose price is a sale price" bodyless>
        {loading ? <TableSkeleton columns={5} /> : <SaleTable rows={analysis?.byBasis ?? []} />}
      </Card>

      <Card title="Week by week" subtitle="The share of products compared where a competitor was cheaper than us at the end of each week">
        {loading ? <TableSkeleton columns={3} /> : <TrendChart trend={analysis?.trend ?? []} />}
        <p className="small muted" style={{ marginTop: 'var(--sp-3)' }}>
          For weeks before the app began keeping our own past prices, today's price is used.
        </p>
      </Card>

      {soldOut && soldOut.total > 0 && (
        <Card
          title="Cheaper at a competitor, but out of stock there"
          subtitle={`${soldOut.total.toLocaleString('en-GB')} product${soldOut.total === 1 ? '' : 's'}. No competitor with it in stock charges less than we do`}
          bodyless
        >
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Product</th>
                  <th className="num">Our price</th>
                  <th>Out of stock at</th>
                  <th className="num">Their price</th>
                  <th className="num">Gap</th>
                  <th className="num">Seen</th>
                </tr>
              </thead>
              <tbody>
                {soldOut.opportunities.map((entry) => (
                  <tr key={entry.productId}>
                    <ProductCell name={entry.productName} sku={entry.internalSku} brand={entry.brand} />
                    <td className="num price">{formatMoney(entry.ourPrice)}</td>
                    <td className="nowrap">{entry.competitorName}</td>
                    <td className="num price">{formatMoney(entry.theirPrice)}</td>
                    <td className="num">
                      {formatMoney(entry.gapAbs)} <span className="muted">({entry.gapPct.toFixed(1)}%)</span>
                    </td>
                    <td className="num muted xs nowrap">{relativeTime(entry.observedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {soldOut.total > soldOut.opportunities.length && (
            <p className="card-note small muted">The {soldOut.opportunities.length} widest gaps are listed.</p>
          )}
        </Card>
      )}

      {gaps && gaps.total > 0 && (
        <Card
          title="Products with no competitor price"
          subtitle={`${gaps.total.toLocaleString('en-GB')} of the products we price, ${gaps.newlyAdded.toLocaleString('en-GB')} of them new in the last ${gaps.windowDays} days`}
          bodyless
        >
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Product</th>
                  <th className="num">Our price</th>
                  <th>Why there is none</th>
                  <th className="num">First in our feed</th>
                </tr>
              </thead>
              <tbody>
                {gaps.gaps.map((gap) => (
                  <tr key={gap.productId}>
                    <ProductCell name={gap.productName} sku={gap.internalSku} brand={gap.brand} />
                    <td className="num price">{formatMoney(gap.ourPrice)}</td>
                    <td title={STANDING_HELP[gap.standing]}>{STANDING_WORDS[gap.standing]}</td>
                    <td className="num muted xs nowrap">{relativeTime(gap.firstSeenAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {gaps.total > gaps.gaps.length && (
            <p className="card-note small muted">
              The {gaps.gaps.length} newest are listed. All products has the rest, under {STANDING_WORDS.not_checked},{' '}
              {STANDING_WORDS.not_sold} and {STANDING_WORDS.listed}.
            </p>
          )}
        </Card>
      )}
    </div>
  );
}
