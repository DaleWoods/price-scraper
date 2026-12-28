import { useEffect, useMemo, useState } from 'react';
import {
  api,
  formatDateTime,
  formatMoney,
  relativeTime,
  type ChangeKind,
  type PriceChange,
  type WatchedCompetitor,
} from '../api';
import { aboutTheReading, CHANGE_HELP, CHANGE_WORDS, changeWords, PERIODS, periodWords } from '../changes';
import { CompetitorLabel } from '../components/CompetitorLogo';
import { EvidenceStrip } from '../components/EvidenceStrip';
import { OurSiteField } from '../components/OurSite';
import { OurPrice, ProductCell, TheirPrice, Tiles, WhereWeStand } from '../components/prices';
import { ProductDrawer, useCheckNow, useOpenProduct } from '../components/ProductDrawer';
import { RunProgressPanel } from '../components/RunProgress';
import { Alert, Card, EmptyState, TableSkeleton } from '../components/ui';
import { useLoaded, useOurSites } from '../loading';
import { lineFromRow, type PriceLine } from '../priceLine';
import { whyEmpty } from '../standing';

const MAIN_TILES: ChangeKind[] = ['now_cheaper', 'no_longer_cheaper', 'cut', 'raised', 'ours'];
const OTHER_TILES: ChangeKind[] = ['out_of_stock', 'back_in_stock', 'gone'];
const TILE_TONE = { now_cheaper: 'higher', no_longer_cheaper: 'lower' } as const;
const PAGE = 100;

const count = (value: number) => value.toLocaleString('en-GB');

/**
 * What changed: every price that isn't what it was, theirs and ours, and where
 * each one leaves us. The page to open in the morning.
 */
export function ChangesPage() {
  const { checking, checkNow } = useCheckNow();

  const ours = useOurSites();
  const { sites, site: fascia } = ours;
  const [days, setDays] = useState(PERIODS[0]!);
  const [search, setSearch] = useState('');
  const [brand, setBrand] = useState('');
  const [competitor, setCompetitor] = useState('');
  const [kind, setKind] = useState<ChangeKind | null>(null);
  const [pageSize, setPageSize] = useState(PAGE);
  const { data: facets } = useLoaded(api.facets);

  const filters = useMemo(
    () => ({ fascia, days, search, brand, competitor, kind }),
    [fascia, days, search, brand, competitor, kind],
  );

  // Without the list of our sites the server falls back to the first of them, so the page still works.
  const ready = sites !== null || ours.error !== null;
  const ask = useMemo(
    () => (ready ? () => api.changes({ ...filters, limit: pageSize }) : null),
    [ready, filters, pageSize],
  );
  const { data, error, reload } = useLoaded(ask, { keep: true, wait: 250 });

  // A new search or filter starts again from the top.
  useEffect(() => setPageSize(PAGE), [filters]);

  const lines = useMemo(
    () =>
      new Map((data?.products ?? []).map((row) => [row.product.id, lineFromRow(row, data!.competitors, data!.site?.name ?? null)])),
    [data],
  );
  const { opened, open, close } = useOpenProduct(data?.products);
  const about = data && aboutTheReading(data);

  return (
    <div className="page">
      <Tiles
        wide
        total={data?.all}
        allLabel="All changes"
        counts={data?.counts}
        main={MAIN_TILES}
        others={OTHER_TILES}
        words={CHANGE_WORDS}
        help={CHANGE_HELP}
        tone={TILE_TONE}
        selected={kind}
        onSelect={setKind}
      />

      <RunProgressPanel onChange={() => void reload()} />
      <EvidenceStrip fascia={fascia} />

      {error && (
        <Alert tone="danger" title="Could not work out what changed">
          {error} Trying again…
        </Alert>
      )}

      <Card
        title={`What changed in the last ${periodWords(data?.days ?? days)}`}
        subtitle={
          data
            ? `${count(data.total)} change${data.total === 1 ? '' : 's'}${kind ? ` · ${CHANGE_WORDS[kind]}` : ''}` +
              (data.total > 0 ? " · click a product for its detail, or a price to open that competitor's page" : '')
            : undefined
        }
        actions={
          <a className="btn btn--sm" href={api.changesWorkbookUrl(filters)} download>
            Download Excel
          </a>
        }
        bodyless
      >
        <div className="card__body" style={{ paddingBottom: 'var(--sp-4)' }}>
          <div className="filter-bar">
            <OurSiteField {...ours} />
            <div className="field">
              <label className="label" htmlFor="period">
                Period
              </label>
              <select id="period" className="select" value={days} onChange={(event) => setDays(Number(event.target.value))}>
                {PERIODS.map((value) => (
                  <option key={value} value={value}>
                    Last {periodWords(value)}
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
                {(facets?.brands ?? []).map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="competitor">
                Competitor
              </label>
              <select
                id="competitor"
                className="select"
                value={competitor}
                onChange={(event) => setCompetitor(event.target.value)}
              >
                <option value="">All competitors</option>
                {(data?.competitors ?? []).map((entry) => (
                  <option key={entry.slug} value={entry.slug}>
                    {entry.name}
                  </option>
                ))}
              </select>
            </div>
            {(search || brand || competitor || kind) && (
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => {
                  setSearch('');
                  setBrand('');
                  setCompetitor('');
                  setKind(null);
                }}
              >
                Clear
              </button>
            )}
          </div>
          {data && data.all > 0 && <p className="small muted changes__reading">{about!.line}</p>}
        </div>

        {!data ? (
          !error && <TableSkeleton />
        ) : data.changes.length === 0 ? (
          <EmptyState
            {...(data.all > 0 || data.selected === 0
              ? whyEmpty(data.selected, Boolean(search || brand || competitor))
              : about!.empty)}
          />
        ) : (
          <>
            <div className="table-wrap table-wrap--page">
              <table className="table price-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>What changed</th>
                    <th className="num">Before</th>
                    <th className="num">Now</th>
                    <th className="num">Our price</th>
                    <th>Where we stand</th>
                  </tr>
                </thead>
                <tbody>
                  {data.changes.map((change) => {
                    const line = lines.get(change.productId);
                    return (
                      line && (
                        <ChangeRow
                          key={`${change.productId}-${change.competitorId ?? 'ours'}`}
                          change={change}
                          line={line}
                          competitors={data.competitors}
                          onOpen={() => open(change.productId)}
                        />
                      )
                    );
                  })}
                </tbody>
              </table>
            </div>
            {data.changes.length < data.total && (
              <div className="show-more">
                <span className="small muted">
                  Showing {count(data.changes.length)} of {count(data.total)}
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
          line={lineFromRow(opened, data.competitors, data.site?.name ?? null)}
          checking={checking === opened.product.id}
          onCheck={checkNow}
          onClose={close}
          onChanged={reload}
        />
      )}
    </div>
  );
}

/** What there is to say of a change besides its amount, and the colour of each. */
const NOTED: Partial<Record<ChangeKind, string>> = {
  now_cheaper: 'text-higher',
  no_longer_cheaper: 'text-lower',
  out_of_stock: '',
  back_in_stock: '',
  gone: '',
};

function ChangeRow({
  change,
  line,
  competitors,
  onOpen,
}: {
  change: PriceChange;
  line: PriceLine;
  competitors: WatchedCompetitor[];
  onOpen: () => void;
}) {
  /** Whose price it is. None of them: ours. */
  const competitor = competitors.find((entry) => entry.id === change.competitorId);
  const words = changeWords(change, (id) => competitors.find((entry) => entry.id === id)?.name);
  return (
    <tr>
      <td>
        <ProductCell line={line} onOpen={onOpen} />
      </td>
      <td>
        <span className="change">
          {competitor ? (
            <CompetitorLabel
              slug={competitor.slug}
              displayName={competitor.name}
              hasLogo={competitor.hasLogo}
              size="sm"
              className="cell-primary"
            />
          ) : (
            <span className="cell-primary">Our price</span>
          )}
          <Difference change={change} />
          {change.kinds.map(
            (kind, index) =>
              NOTED[kind] != null && (
                <strong key={kind} className={`small ${NOTED[kind]}`} title={CHANGE_HELP[kind]}>
                  {words[index]}
                </strong>
              ),
          )}
          {change.changedAt && (
            <span
              className="xs muted"
              title={`${formatDateTime(change.changedAt)}: the first time it was read as it is now. It may have changed earlier, between two checks.`}
            >
              First seen {relativeTime(change.changedAt)}
            </span>
          )}
        </span>
      </td>
      <td className="num">
        <span className="price-cell">
          <span className="price">{formatMoney(change.before.price)}</span>
          {change.before.onSale && <span className="tag tag--sale tag--sm">Sale</span>}
          {change.before.inStock === false && <span className="tag tag--oos tag--sm">Out of stock</span>}
          {change.before.seenAt && (
            <span className="xs muted" title={`Read ${formatDateTime(change.before.seenAt)}`}>
              Read {relativeTime(change.before.seenAt)}
            </span>
          )}
        </span>
      </td>
      <td className="num">
        {!competitor ? (
          <span className="price">{formatMoney(change.price)}</span>
        ) : change.price == null ? (
          <span className="xs muted" title={CHANGE_HELP.gone}>
            {CHANGE_WORDS.gone}
          </span>
        ) : (
          <TheirPrice offer={line.theirs.get(competitor.slug)} ours={line.ours} withGap={false} />
        )}
      </td>
      <td className="num">
        <OurPrice ours={line.ours} />
      </td>
      <td>
        <WhereWeStand line={line} />
      </td>
    </tr>
  );
}

/**
 * By how much. Everywhere in this app red is "they are cheaper" and green is
 * "we are", so a competitor's cut is red and a rise is green. A change of our
 * own is neither, and the arrow alone says which way it went.
 */
function Difference({ change }: { change: PriceChange }) {
  if (!change.deltaAbs) return null;
  const down = change.deltaAbs < 0;
  const tone = change.competitorId == null ? 'neutral' : down ? 'higher' : 'lower';
  return (
    <span className={`badge badge--${tone}`} title={CHANGE_HELP[change.competitorId == null ? 'ours' : down ? 'cut' : 'raised']}>
      <span aria-label={down ? 'Down' : 'Up'}>{down ? '▼' : '▲'}</span> {formatMoney(Math.abs(change.deltaAbs))}
      {change.deltaPct != null && ` (${Math.abs(change.deltaPct).toFixed(1)}%)`}
    </span>
  );
}
