import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  api,
  ApiError,
  formatMoney,
  relativeTime,
  type FeedIngestReport,
  type FeedJob,
  type FeedProgressItem,
  type LookupResult,
  type LookupStanding,
  type RecentLookup,
} from '../api';
import { CompetitorLabel, CompetitorLogo } from '../components/CompetitorLogo';
import { LeadTime, PriceTable, signedPct, StandingTiles } from '../components/prices';
import { NoCompetitorsOn } from '../components/ProductDrawer';
import { ProductImage } from '../components/ProductImage';
import { CheckEverything, RunProgressPanel } from '../components/RunProgress';
import { Alert, Card, EmptyState, PriceAge } from '../components/ui';
import { useLeaving, useLoaded } from '../loading';
import { against, byGap, countStandings, lineFromLookup, offerFromLookup, type OurOffer, type TheirOffer } from '../priceLine';
import { useIsAdmin } from '../session';
import { parseSkuList } from '../skuList';
import { verdictOn } from '../verdict';

/**
 * Check prices: the whole app on one page.
 *
 * Three ways in, one per box: one product (a URL from our site, a SKU, a
 * reference or a barcode); a list of them uploaded as a file; or everything we
 * sell, by collecting today's Google feeds and checking the lot. Products are
 * read from our own website, so nothing has to be typed in, and only exact
 * matches are shown — the same barcode, or the same manufacturer reference on
 * a page that names the brand.
 */
export function CheckPage() {
  const [params, setParams] = useSearchParams();
  const productId = Number(params.get('product')) || null;
  const batchId = Number(params.get('list')) || null;

  const [input, setInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState<{ title: string; text: string } | null>(null);
  const { data: lookups, reload: reloadRecent } = useLoaded(api.recentLookups);
  const recent = lookups?.recent ?? [];

  // The product in the address, looked at again while it is being checked, so that prices appear as each competitor
  // answers. A check of the same product again has a different time in the address, so it is a new question.
  const startedAt = params.get('t');
  const askResult = useMemo(() => (productId ? () => api.lookupResult(productId) : null), [productId, startedAt]);
  const { data: result, error: notLoaded, missing } = useLoaded(askResult, {
    every: ({ running }) => (running ? 2_500 : null),
  });
  const finished = result !== null && !result.running;
  useEffect(() => {
    if (finished) void reloadRecent();
  }, [finished, reloadRecent]);

  const check = async (value: string) => {
    const text = value.trim();
    if (!text) return;
    setSubmitting(true);
    setProblem(null);
    try {
      const { productId: id } = await api.lookup(text);
      setParams({ product: String(id), t: String(Date.now()) });
    } catch (err) {
      setProblem({
        title: "Couldn't check that",
        text: err instanceof ApiError ? err.message : 'Something went wrong.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void check(input);
  };

  // Out of the address too, or it would be looked for again whenever the page is opened from there.
  const listDeleted = useCallback(() => {
    setProblem({ title: 'That list has been deleted', text: 'An Admin has cleared the lists checked so far. Upload it again to check it.' });
    setParams({}, { replace: true });
  }, [setParams]);

  return (
    <div className="page">
      <section className="hero">
        <div className="hero__text">
          <h2 className="hero__title">Is anyone selling it for less?</h2>
          <p className="hero__lead">
            Paste a product link from Goldsmiths, Mappin &amp; Webb or Watches of Switzerland — or a SKU, manufacturer
            reference or barcode. We'll find the exact same product at every competitor.
          </p>
        </div>
        <form className="check-form hero__form" onSubmit={submit}>
            <input
              className="input check-form__input"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="e.g. 17331581, O21030422004001, or https://www.goldsmiths.co.uk/…"
              aria-label="Product to check"
              autoFocus
            />
            <button type="submit" className="btn btn--primary btn--lg" disabled={submitting || !input.trim()}>
              {submitting ? 'Starting…' : 'Check prices'}
            </button>
        </form>
        <p className="hero__note xs">
          Exact matches only — the same barcode or the same manufacturer reference. Anything less certain is left out.
        </p>
      </section>

      {problem && (
        <Alert tone="warn" title={problem.title}>
          {problem.text}
        </Alert>
      )}

      {missing ? (
        <Alert tone="warn" title="That product is no longer in the app">
          It has been deleted. Look it up again to check it.
        </Alert>
      ) : (
        notLoaded && (
          <Alert tone="danger" title={result ? 'The prices below may not be up to date' : "That product couldn't be loaded"}>
            {notLoaded} Trying again…
          </Alert>
        )
      )}

      {result && <ResultCard result={result} onRecheck={() => void check(result.product.sku)} />}

      {batchId && <BatchCard key={batchId} batchId={batchId} onDeleted={listDeleted} />}

      {!productId && !batchId && <RecentCard recent={recent} onOpen={setParams} />}

      <div className="check-grid">
        <ListCard onStarted={(id) => setParams({ list: String(id) })} />
        <FeedsCard />
      </div>
    </div>
  );
}

/* ---------- A list of products ------------------------------------------------- */

function ListCard({ onStarted }: { onStarted: (batchId: number) => void }) {
  const [values, setValues] = useState<string[]>([]);
  const [fileName, setFileName] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = (file: File) => {
    // An Excel file is binary: the server reads it. Text files are read here.
    if (/\.(xlsx|xlsm|xls|xltx)$/i.test(file.name)) {
      setError(null);
      setFileName(file.name);
      setValues([]);
      api
        .readListFile(file)
        .then(({ values: read }) => setValues(read))
        .catch((err) => {
          setFileName(null);
          setError(err instanceof ApiError ? err.message : 'Could not read that file');
        });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setValues(parseSkuList(String(reader.result ?? '')));
      setFileName(file.name);
      setError(null);
    };
    reader.readAsText(file);
  };

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      const { batchId } = await api.lookupBatch(values, fileName);
      setValues([]);
      setFileName(null);
      onStarted(batchId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start the check');
    } finally {
      setStarting(false);
    }
  };

  return (
    <Card title="A list of products" subtitle="An Excel or CSV file of SKUs, references or barcodes — any mix">
      {fileName ? (
        <div className="check-form">
          <span className="badge badge--info" style={{ alignSelf: 'center' }}>
            {values.length.toLocaleString('en-GB')} value{values.length === 1 ? '' : 's'} · {fileName}
          </span>
          <span className="grow" />
          <button type="button" className="btn" onClick={() => (setValues([]), setFileName(null))}>
            Clear
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={starting || values.length === 0}
            onClick={() => void start()}
          >
            {starting ? 'Starting…' : `Check ${values.length.toLocaleString('en-GB')} products`}
          </button>
        </div>
      ) : (
        <label className="check-drop">
          <input
            type="file"
            accept=".xlsx,.xls,.csv,.txt,.tsv"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) load(file);
              event.target.value = '';
            }}
          />
          <span>Choose a file</span>
          <span className="xs muted">
            Excel (.xlsx) or CSV, one per row — columns headed SKU, ID, GTIN, EAN, barcode, MPN or reference are
            read, or the first column if none is. Up to 5,000 at once; 500 or fewer is much quicker.
          </span>
        </label>
      )}
      {error && (
        <div style={{ marginTop: 'var(--sp-3)' }}>
          <Alert tone="warn">{error}</Alert>
        </div>
      )}
    </Card>
  );
}

function BatchCard({ batchId, onDeleted }: { batchId: number; onDeleted: () => void }) {
  const [standing, setStanding] = useState<LookupStanding | null>(null);
  const [sortByGap, setSortByGap] = useState(false);

  const ask = useMemo(() => () => api.batch(batchId), [batchId]);
  const {
    data: batch,
    error,
    missing,
    answeredAt,
  } = useLoaded(ask, { every: ({ status }) => (status === 'finding' || status === 'checking' ? 3_000 : null) });
  useEffect(() => {
    if (missing) onDeleted();
  }, [missing, onDeleted]);

  // The "updated … ago" line counts up between looks.
  const [, setTick] = useState(0);
  useEffect(() => {
    const ticker = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(ticker);
  }, []);

  const lines = useMemo(() => (batch?.products ?? []).map(lineFromLookup), [batch]);

  if (missing) return null;
  if (!batch) {
    return (
      error && (
        <Alert tone="danger" title="That list couldn't be loaded">
          {error} Trying again…
        </Alert>
      )
    );
  }

  const competitors =
    batch.products[0]?.competitors.map((c) => ({ slug: c.slug, name: c.name, hasLogo: c.hasLogo })) ?? [];
  const done = batch.status === 'done';
  let shown = standing ? lines.filter((line) => line.standing === standing) : lines;
  if (sortByGap) shown = [...shown].sort(byGap);

  return (
    <Card bodyless>
      <div className="check-summary">
        <strong>{batch.fileName ?? `List #${batch.id}`}</strong>
        {batch.status === 'finding' ? (
          <span>
            <span className="spinner" /> Finding our products — progress below
          </span>
        ) : batch.status === 'checking' ? (
          <span>
            <span className="spinner" /> Checking {batch.products.length} products at every competitor — progress below.
          </span>
        ) : batch.status === 'failed' ? (
          <span className="text-higher">The check failed: {batch.message}</span>
        ) : (
          <span className="muted">Checked {relativeTime(batch.createdAt)}</span>
        )}
        <span className="grow" />
        {(batch.status === 'finding' || batch.status === 'checking') && answeredAt != null && (
          <span className={`xs ${error ? 'text-higher' : 'muted'}`}>
            {error
              ? 'The app is slow to answer. Still trying, and the check carries on regardless.'
              : `Updated ${Math.max(0, Math.round((Date.now() - answeredAt) / 1000))}s ago`}
          </span>
        )}
        {batch.products.length > 0 && (
          <a className="btn btn--sm" href={`/api/lookup/batch/${batch.id}/export.xlsx`} download>
            Download Excel
          </a>
        )}
      </div>

      {batch.status === 'finding' && (
        <div className="card-strip">
          <div className="run-progress">
            <div className="feed-progress__head">
              <strong>
                Finding our products — {batch.processed.toLocaleString('en-GB')} of {batch.total.toLocaleString('en-GB')}
              </strong>
              <span className="small muted">
                {batch.processed === 0
                  ? 'Starting…'
                  : 'Anything not already loaded from the feeds is read from our own website, one at a time'}
              </span>
            </div>
            <div className="feed-progress__bar feed-progress__bar--main">
              <span style={{ width: `${batch.total > 0 ? (batch.processed / batch.total) * 100 : 0}%` }} />
            </div>
            <p className="xs muted" style={{ margin: 0 }}>
              Next, every competitor is checked for these products — that has its own progress bar.
            </p>
          </div>
        </div>
      )}

      {batch.runId != null && (batch.status === 'checking' || batch.status === 'done') && (
        <div className="card-strip">
          <RunProgressPanel runId={batch.runId} />
        </div>
      )}

      {lines.length > 0 && (
        <StandingTiles
          total={lines.length}
          allLabel="Products on this list"
          counts={countStandings(lines)}
          main={['higher', 'equal', 'lower', 'not_sold', done ? 'could_not_check' : 'checking']}
          selected={standing}
          onSelect={setStanding}
        />
      )}

      {batch.unresolved.length > 0 && (
        <div style={{ padding: 'var(--sp-4) var(--sp-6) 0' }}>
          <Alert tone="warn" title={`${batch.unresolved.length} couldn't be found on our sites`}>
            <span className="mono xs">{batch.unresolved.slice(0, 40).join(', ')}</span>
            {batch.unresolved.length > 40 && <> and {batch.unresolved.length - 40} more</>}
          </Alert>
        </div>
      )}

      {batch.products.length > 0 && (
        <div className="list-tools">
          <span className="small muted">
            Showing {shown.length.toLocaleString('en-GB')} of {lines.length.toLocaleString('en-GB')}
            {!done && ' — prices appear as they arrive'}
          </span>
          <span className="grow" />
          <label className="small list-tools__toggle">
            <input type="checkbox" checked={sortByGap} onChange={(event) => setSortByGap(event.target.checked)} /> Biggest
            gap first
          </label>
        </div>
      )}

      {shown.length > 0 ? (
        <PriceTable lines={shown} competitors={competitors} hrefFor={(line) => `/check?product=${line.id}`} />
      ) : (
        lines.length > 0 && <EmptyState title="No products here" body="Choose another tile above to see the rest." />
      )}
    </Card>
  );
}

/* ---------- Everything we sell: the Google feeds --------------------------------- */

const SITE_NAMES: Record<string, string> = {
  '197': 'Goldsmiths',
  '439': 'Mappin & Webb',
  '470': 'Watches of Switzerland',
};

/** Downloading counts for a quarter of each file's share of the bar, importing the rest. */
function itemFraction(item: FeedProgressItem): number {
  switch (item.stage) {
    case 'done':
    case 'skipped':
    case 'failed':
      return 1;
    case 'waiting':
      return 0;
    default: {
      const downloaded = item.totalBytes > 0 ? Math.min(1, item.downloadedBytes / item.totalBytes) : 0;
      return 0.25 * downloaded + 0.75 * Math.min(1, item.importFraction);
    }
  }
}

function overallFraction(items: FeedProgressItem[]): number {
  if (items.length === 0) return 0;
  // Weighted by file size: the 388 MB Goldsmiths feed is most of the work.
  const weight = (item: FeedProgressItem) => Math.max(item.totalBytes, 1);
  const total = items.reduce((sum, item) => sum + weight(item), 0);
  return items.reduce((sum, item) => sum + weight(item) * itemFraction(item), 0) / total;
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

function describeStage(item: FeedProgressItem): string {
  switch (item.stage) {
    case 'waiting':
      return 'Waiting';
    case 'downloading':
      return `Downloading — ${megabytes(item.downloadedBytes)} of ${megabytes(item.totalBytes)}`;
    case 'downloaded':
      return 'Downloaded, waiting to import';
    case 'importing':
      return `Importing — ${Math.round(item.importFraction * 100)}%, ${item.rowsRead.toLocaleString()} products read`;
    case 'done':
      return `Done — ${item.rowsRead.toLocaleString()} products`;
    case 'skipped':
      return 'Already up to date';
    case 'failed':
      return 'Failed';
  }
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} sec`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}

function FeedProgress({ job }: { job: FeedJob }) {
  const items = job.progress ?? [];
  const fraction = overallFraction(items);
  const elapsed = job.startedAt ? (Date.now() - new Date(job.startedAt).getTime()) / 1000 : 0;
  // A time left is only worth showing once there is enough done to judge by.
  const remaining = fraction > 0.03 && elapsed > 20 ? (elapsed / fraction) * (1 - fraction) : null;

  return (
    <div className="feed-progress" role="status" aria-live="polite">
      <div className="feed-progress__head">
        <strong>{items.length === 0 ? 'Connecting to the FTP server…' : `${Math.round(fraction * 100)}% done`}</strong>
        <span className="small muted">
          {formatDuration(elapsed)} so far
          {remaining !== null && ` · about ${formatDuration(remaining)} left`}
        </span>
      </div>
      <div className="feed-progress__bar feed-progress__bar--main">
        <span style={{ width: `${fraction * 100}%` }} />
      </div>
      {items.length > 0 && (
        <ul className="feed-progress__sites">
          {items.map((item) => (
            <li key={item.fasciaCode}>
              <span className="feed-progress__site">{SITE_NAMES[item.fasciaCode] ?? item.fasciaCode}</span>
              <div className="feed-progress__bar">
                <span style={{ width: `${itemFraction(item) * 100}%` }} />
              </div>
              <span className="small muted">{describeStage(item)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function FeedsCard() {
  const isAdmin = useIsAdmin();
  const [collecting, setCollecting] = useState(false);
  const [report, setReport] = useState<FeedIngestReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<FeedJob | null>(null);
  const [runWatch, setRunWatch] = useState(0);
  const left = useLeaving();

  const collect = async (resume = false) => {
    setCollecting(true);
    setError(null);
    setReport(null);
    try {
      setReport(await api.fetchFeeds(left(), { onProgress: setJob, resume }));
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Could not collect the feeds';
      // Not set up yet is a setting to add, not a failure; say which.
      setError(/no feed location is configured/i.test(message) ? 'not-configured' : message);
    } finally {
      setCollecting(false);
      setJob(null);
    }
  };

  // A collection already running (started before the page was opened or
  // reloaded) is picked up and followed, rather than looking idle.
  const { data: found } = useLoaded(api.feedJob);
  useEffect(() => {
    if (found?.running && !collecting) void collect(true);
  }, [found]);

  return (
    <Card
      title="Everything we sell"
      subtitle="Today's Google feeds from the FTP location — the products live on our sites, with their prices"
      actions={
        <>
          <button type="button" className="btn btn--primary" disabled={collecting} onClick={() => void collect()}>
            {collecting ? 'Collecting…' : "Collect today's feeds"}
          </button>
          <CheckEverything onStarted={() => setRunWatch((n) => n + 1)} />
        </>
      }
    >
      {collecting && job && <FeedProgress job={job} />}
      <RunProgressPanel watch={runWatch} />
      {error && error !== 'not-configured' && <Alert tone="danger">{error}</Alert>}
      {(error === 'not-configured' || (report && !report.configured)) && (
        <Alert tone="warn" title="The FTP location isn't set up yet">
          The app needs the FTP address, login and the name of each site's feed file before it can collect
          them. These are added once in Render, under the service's <strong>Environment</strong> settings:{' '}
          <span className="mono xs">
            FEED_FTP_HOST, FEED_FTP_USER, FEED_FTP_PASSWORD, FEED_FTP_PROTOCOL (sftp, ftps or ftp),
            FEED_FTP_DIRECTORY
          </span>{' '}
          and one file name per site —{' '}
          <span className="mono xs">FEED_FTP_PATTERN_197</span> (Goldsmiths),{' '}
          <span className="mono xs">FEED_FTP_PATTERN_439</span> (Mappin &amp; Webb),{' '}
          <span className="mono xs">FEED_FTP_PATTERN_470</span> (Watches of Switzerland) — where{' '}
          <span className="mono xs">*</span> stands for the part that changes daily, e.g.{' '}
          <span className="mono xs">goldsmiths_*.csv</span>.
        </Alert>
      )}
      {report?.configured && report.outcomes.some((o) => o.status === 'imported' || o.status === 'unchanged') && (
        <div className="feeds-next">
          <span className="small">Everything we sell is loaded.</span>
          <a className="btn btn--sm btn--primary" href="/comparison">
            See all products and prices →
          </a>
        </div>
      )}
      {report?.configured && (
        <ul className="check-feeds">
          {report.outcomes.map((outcome) => (
            <li key={outcome.fasciaCode}>
              <strong>{SITE_NAMES[outcome.fasciaCode] ?? outcome.fasciaCode}</strong>{' '}
              <span
                className={`badge ${
                  outcome.status === 'imported'
                    ? 'badge--lower'
                    : outcome.status === 'unchanged'
                      ? 'badge--neutral'
                      : 'badge--warn'
                }`}
              >
                {outcome.status === 'imported'
                  ? 'imported'
                  : outcome.status === 'unchanged'
                    ? 'already up to date'
                    : outcome.status === 'missing'
                      ? 'no file found'
                      : 'failed'}
              </span>{' '}
              <span className="small muted">{outcome.message}</span>
            </li>
          ))}
        </ul>
      )}
      {!report && !error && (
        <p className="small muted" style={{ margin: 'var(--sp-3) 0 0' }}>
          Once the nightly job is switched on{isAdmin && ' (Admin → Nightly job says how)'}, this happens every night on
          its own, followed by a check of every product. Until then, use the buttons.
        </p>
      )}
    </Card>
  );
}

/* ---------- Recently checked ---------------------------------------------------- */

function RecentCard({
  recent,
  onOpen,
}: {
  recent: RecentLookup[];
  onOpen: (params: Record<string, string>) => void;
}) {
  const { data: lists } = useLoaded(api.recentBatches);
  const batches = lists?.batches ?? [];

  if (recent.length === 0 && batches.length === 0) return null;

  return (
    <Card title="Recently checked" bodyless>
      <div className="table-wrap">
        <table className="table">
          <tbody>
            {batches.map((row) => (
              <tr key={`list-${row.id}`} className="table__row--clickable" onClick={() => onOpen({ list: String(row.id) })}>
                <td>
                  <div className="list-product">
                    <span className="thumb thumb--sm thumb--empty" aria-hidden>
                      ☰
                    </span>
                    <div>
                      <div className="cell-primary">{row.fileName ?? `List #${row.id}`}</div>
                      <div className="cell-secondary xs">
                        List of {row.total.toLocaleString('en-GB')} · {relativeTime(row.createdAt)}
                        {row.startedBy && ` · ${row.startedBy}`}
                      </div>
                    </div>
                  </div>
                </td>
                <td className="num">
                  <span className="badge badge--neutral">
                    {row.products.toLocaleString('en-GB')} {row.products === 1 ? 'product' : 'products'}
                  </span>
                </td>
              </tr>
            ))}
            {recent.map((row) => (
              <tr key={row.productId} className="table__row--clickable" onClick={() => onOpen({ product: String(row.productId) })}>
                <td>
                  <div className="list-product">
                    <ProductImage className="thumb thumb--sm" imageUrl={row.imageUrl} sku={row.sku} width={40} />
                    <div>
                      <div className="cell-primary">
                        {row.brand} {row.name}
                      </div>
                      <div className="cell-secondary xs">
                        <span className="mono">{row.sku}</span> · {relativeTime(row.lookedUpAt)}
                      </div>
                    </div>
                  </div>
                </td>
                <td className="num">
                  {row.found > 0 ? (
                    <span className="badge badge--info">
                      {row.found} competitor{row.found === 1 ? '' : 's'}
                    </span>
                  ) : (
                    <span className="badge badge--neutral">none found</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/* ---------- One product's result ------------------------------------------------- */

const VERDICT_ICON = { higher: '↓', equal: '=', lower: '✓', neutral: null };

/** The one sentence at the top of a result. */
function VerdictLine({ result }: { result: LookupResult }) {
  const verdict = verdictOn(result);
  if (!verdict) {
    return (
      <div className="verdict verdict--neutral">
        <span className="spinner" /> Checking every competitor for this exact product…
      </div>
    );
  }
  const icon = VERDICT_ICON[verdict.tone];
  return (
    <div className={`verdict verdict--${verdict.tone}`}>
      {icon && (
        <span className="verdict__icon" aria-hidden>
          {icon}
        </span>
      )}
      <div>
        <strong>{verdict.lead}</strong>
        <div className="small">{verdict.text}</div>
      </div>
    </div>
  );
}

/**
 * Every price found on one line, with ours marked: where we sit is seen at a
 * glance, before reading a single number.
 */
function PriceLadder({ ours, offers }: { ours: OurOffer; offers: Competitor[] }) {
  if (ours.price == null || offers.length === 0) return null;
  const prices = [ours.price, ...offers.map((row) => row.offer.price!)];
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  const span = high - low;
  const at = (price: number) => (span === 0 ? 50 : 4 + ((price - low) / span) * 92);

  return (
    <div className="ladder" aria-label="Prices from lowest to highest">
      <div className="ladder__track">
        {offers.map(({ slug, name, hasLogo, offer }) => (
          <span
            key={slug}
            className={`ladder__dot${offer.inStock === false ? ' ladder__dot--out' : ''}`}
            style={{ left: `${at(offer.price!)}%` }}
            title={`${name}: ${formatMoney(offer.price)}${offer.inStock === false ? ', out of stock' : ''}`}
          >
            <CompetitorLogo slug={slug} displayName={name} hasLogo={hasLogo} size="sm" />
          </span>
        ))}
        <span className="ladder__us" style={{ left: `${at(ours.price)}%` }} title={`Us: ${formatMoney(ours.price)}`}>
          Us
        </span>
      </div>
      <div className="ladder__ends xs muted">
        <span>Lowest {formatMoney(low)}</span>
        <span>Highest {formatMoney(high)}</span>
      </div>
    </div>
  );
}

/** A competitor and what they have for this product. */
interface Competitor {
  slug: string;
  name: string;
  hasLogo?: boolean;
  matchedOn: string | null;
  offer: TheirOffer;
}

function CompetitorTile({ row, ours }: { row: Competitor; ours: OurOffer }) {
  const { offer } = row;
  const gap = against(offer, ours);
  return (
    <article className={`ctile ctile--${gap?.tone ?? 'equal'}`}>
      <header className="ctile__head">
        <CompetitorLabel slug={row.slug} displayName={row.name} hasLogo={row.hasLogo} className="ctile__name" />
        {offer.inStock === false ? (
          <span className="tag tag--oos">Out of stock</span>
        ) : offer.inStock ? (
          <span className="ctile__stock">In stock</span>
        ) : null}
        <LeadTime text={offer.leadText} days={offer.leadDays} ourDays={ours.leadDays} />
      </header>
      <div className="ctile__price">
        {formatMoney(offer.price)}
        {offer.onSale && <span className="tag tag--sale">On sale</span>}
      </div>
      {offer.onSale && offer.wasPrice != null && offer.price != null && (
        <div className="small muted">
          was <s>{formatMoney(offer.wasPrice)}</s> · saving {formatMoney(offer.wasPrice - offer.price)}
        </div>
      )}
      {gap && (
        <span className={`gap gap--${gap.tone}`}>
          {gap.tone === 'equal'
            ? 'Same price as us'
            : `${formatMoney(Math.abs(gap.diff))} ${gap.tone === 'higher' ? 'cheaper' : 'dearer'} than us · ${signedPct(gap.pct)}`}
        </span>
      )}
      <div className="ctile__meta xs muted">
        Same {row.matchedOn === 'reference' ? 'manufacturer reference' : 'barcode'}
        {offer.seenAt && (
          <>
            {' · seen '}
            <PriceAge observedAt={offer.seenAt} />
          </>
        )}
      </div>
      {offer.note && <div className="small">{offer.note}</div>}
      {offer.url && (
        <a className="btn btn--sm ctile__link" href={offer.url} target="_blank" rel="noreferrer">
          View at {row.name} ↗
        </a>
      )}
    </article>
  );
}

function ResultCard({ result, onRecheck }: { result: LookupResult; onRecheck: () => void }) {
  const { product } = result;
  const { ours } = lineFromLookup(result);
  const all = result.competitors.map((entry): Competitor => ({ ...entry, offer: offerFromLookup(entry) }));
  const at = (state: TheirOffer['state']) => all.filter((row) => row.offer.state === state);

  const priced = at('priced').sort((a, b) => a.offer.price! - b.offer.price!);
  const listed = at('listed');
  const checking = at('checking');
  const elsewhere = [
    { label: 'Not sold at', rows: at('not_sold') },
    { label: "Couldn't check", rows: at('could_not_check') },
    { label: 'Not checked yet:', rows: at('not_checked') },
  ].filter(({ rows }) => rows.length > 0);

  return (
    <Card bodyless>
      <div className="result">
        <div className="result__media">
          <a href={product.url ?? undefined} target="_blank" rel="noreferrer" className="result__image-link">
            <ProductImage
              className="result__image"
              imageUrl={product.imageUrl}
              sku={product.sku}
              width={220}
              alt={product.name}
            />
          </a>
        </div>
        <div className="result__info">
          <div className="result__brand">{product.brand}</div>
          <h2 className="result__name">{product.name}</h2>
          <div className="result__ids">
            <span className="chip">SKU {product.sku}</span>
            {product.mpn && <span className="chip">Ref {product.mpn}</span>}
            {product.gtin && <span className="chip">Barcode {product.gtin}</span>}
          </div>
          <div className="result__ours">
            <div>
              <div className="xs muted">Our price{product.siteName ? ` at ${product.siteName}` : ''}</div>
              <div className="result__amount">
                {formatMoney(ours.price)}
                {ours.onSale && <span className="tag tag--sale">On sale</span>}
                {ours.inStock === false && <span className="tag tag--oos">Out of stock</span>}
                <LeadTime text={ours.leadText} />
              </div>
              {ours.wasPrice != null && ours.price != null && (
                <div className="small muted">
                  was <s>{formatMoney(ours.wasPrice)}</s> · saving {formatMoney(ours.wasPrice - ours.price)}
                </div>
              )}
            </div>
            {product.url && (
              <a className="btn btn--sm" href={product.url} target="_blank" rel="noreferrer">
                View on {product.siteName ?? 'our site'} ↗
              </a>
            )}
          </div>
        </div>
      </div>

      <div className="result__body">
        <VerdictLine result={result} />
        <PriceLadder ours={ours} offers={priced} />

        {priced.length + listed.length + checking.length > 0 && (
          <div className="ctiles">
            {priced.map((row) => (
              <CompetitorTile key={row.slug} row={row} ours={ours} />
            ))}
            {listed.map(({ slug, name, hasLogo, offer }) => (
              <article key={slug} className="ctile">
                <header className="ctile__head">
                  <CompetitorLabel slug={slug} displayName={name} hasLogo={hasLogo} className="ctile__name" />
                  {offer.inStock === false && <span className="tag tag--oos">Out of stock</span>}
                </header>
                <div className="small muted">Listed, but we couldn't read a price from their page.</div>
                {offer.url && (
                  <a className="btn btn--sm ctile__link" href={offer.url} target="_blank" rel="noreferrer">
                    View at {name} ↗
                  </a>
                )}
              </article>
            ))}
            {checking.map((row) => (
              <article key={row.slug} className="ctile ctile--pending">
                <header className="ctile__head">
                  <CompetitorLabel slug={row.slug} displayName={row.name} hasLogo={row.hasLogo} className="ctile__name" />
                </header>
                <div className="small muted">
                  <span className="spinner" /> Checking…
                </div>
              </article>
            ))}
          </div>
        )}

        <div className="result__foot">
          <div className="result__elsewhere small">
            {elsewhere.map(({ label, rows }) => (
              <span key={label}>
                <span className="muted">{label} </span>
                {rows.map((row) => row.name).join(', ')}
              </span>
            ))}
          </div>
          {!result.running && (
            <div className="result__again">
              {result.checkedAt && <span className="xs muted">Checked {relativeTime(result.checkedAt)}</span>}
              <button type="button" className="btn btn--sm" onClick={onRecheck}>
                Check again
              </button>
            </div>
          )}
        </div>
        {result.competitors.length === 0 && (
          <NoCompetitorsOn />
        )}
      </div>
    </Card>
  );
}
