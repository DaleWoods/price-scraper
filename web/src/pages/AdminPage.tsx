import { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  formatDateTime,
  type BlockDiagnosis,
  type Competitor,
  type CompetitorVerification,
  type FeedIngestReport,
  type FeedSourceListing,
  type SchedulerStatus,
  type AlertSettings,
  type CataloguesResponse,
  type ScrapeHealthResponse,
  type SystemStatus,
  type TestUrlResult,
} from '../api';
import { CompetitorLogoUpload } from '../components/CompetitorLogoUpload';
import { CompetitorLabel } from '../components/CompetitorLogo';
import { errorKindLabel } from '../errorKinds';
import { Alert, Card, EmptyState, PriceAge, Stat, TableSkeleton, useToast } from '../components/ui';

/**
 * Administration: the things you set up or check on, rather than the things you
 * look at daily. Kept separate from the monitoring pages so those stay a
 * listing, and so this has room to grow.
 *
 * Competitor setup lives here too. It was its own page, but everything on it —
 * which retailers we watch, their logos, whether a page can be read at all —
 * was setup rather than monitoring, and it read as a second admin page sitting
 * next to the first.
 */
export function AdminPage() {
  const toast = useToast();
  const [competitors, setCompetitors] = useState<Competitor[]>([]);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [competitorList, systemStatus] = await Promise.all([
        api.competitors(),
        api.systemStatus(),
      ]);
      setCompetitors(competitorList.competitors);
      setStatus(systemStatus);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load admin data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="page">
      <p className="page__intro">
        Setup and housekeeping: what is in the database, which competitors we watch, and whether
        their sites can be read at all. Nothing here runs a scrape or changes a price — the one
        page that fetches anything is the URL tester, and it stores nothing.
      </p>

      {error && (
        <Alert tone="danger" title="Could not load admin data">
          {error}
        </Alert>
      )}

      <StartAfreshSection onDone={() => void load()} />

      <SystemStatusSection status={status} loading={loading} />
      <ScrapeHealthSection />
      <CataloguesSection />
      <AlertSettingsSection toast={toast} />
      <CompetitorsSection
        competitors={competitors}
        loading={loading}
        onChange={load}
        toast={toast}
      />
      <ScheduleSection toast={toast} />
      <FeedSourceSection toast={toast} />
      <VerificationSection competitors={competitors} toast={toast} />
      <UrlTesterSection competitors={competitors} />

      <Alert tone="warn" title="Before enabling a new competitor">
        Review that retailer's terms of use and confirm sign-off, tune the selectors with the tester
        above, and start with a small product limit. If a site actively blocks automated access, treat
        that as a signal to drop the source — not something to work around.
      </Alert>
    </div>
  );
}

/**
 * Which retailers we watch, and how each one is presented.
 *
 * Adding one is a JSON file plus a re-sync, never a code change, so the table
 * is a view of the config rather than an editor for it. What is settable is
 * whether a competitor takes part in runs — off keeps its history — and its
 * logo. Logos used to be a second card listing the same eleven retailers a
 * second time, which is one list too many now that everything is on one page.
 */
function CompetitorsSection({
  competitors,
  loading,
  onChange,
  toast,
}: {
  competitors: Competitor[];
  loading: boolean;
  onChange: () => Promise<void>;
  toast: (message: string, tone?: 'ok' | 'error' | 'info') => void;
}) {
  const [fetchingLogos, setFetchingLogos] = useState(false);
  const [busyLogoSlug, setBusyLogoSlug] = useState<string | null>(null);

  const fetchLogos = async () => {
    setFetchingLogos(true);
    try {
      const result = await api.refreshLogos();
      await onChange();
      if (result.fetched > 0) toast(`Fetched ${result.fetched} logo(s).`, 'ok');
      else if (result.failed > 0)
        toast(`No logos reachable (${result.failed} failed) — monogram badges kept.`, 'info');
      else toast('All logos already cached.', 'ok');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Logo fetch failed', 'error');
    } finally {
      setFetchingLogos(false);
    }
  };

  const removeLogo = async (competitor: Competitor) => {
    setBusyLogoSlug(competitor.slug);
    try {
      await api.clearLogo(competitor.slug);
      await onChange();
      toast(`${competitor.display_name} logo removed.`, 'ok');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not remove logo', 'error');
    } finally {
      setBusyLogoSlug(null);
    }
  };

  const toggle = async (competitor: Competitor) => {
    try {
      await api.toggleCompetitor(competitor.slug, !competitor.enabled);
      toast(`${competitor.display_name} ${competitor.enabled ? 'disabled' : 'enabled'}.`, 'ok');
      await onChange();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not update that competitor', 'error');
    }
  };

  const sync = async () => {
    try {
      const response = await api.syncCompetitors();
      toast(`Synced ${response.synced.length} competitor definition(s) from config.`, 'ok');
      await onChange();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Sync failed', 'error');
    }
  };

  const withLogo = competitors.filter((competitor) => competitor.has_logo).length;

  return (
    <Card
      title="Competitors"
      subtitle={
        loading
          ? 'Defined in the competitors directory — adding one is a config file plus a sync'
          : `Defined in the competitors directory — adding one is a config file plus a sync. ` +
            `${withLogo} of ${competitors.length} have a logo; the rest show a monogram.`
      }
      actions={
        <>
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => void fetchLogos()}
            disabled={fetchingLogos}
          >
            {fetchingLogos ? 'Fetching…' : 'Fetch logos'}
          </button>
          <button type="button" className="btn btn--sm" onClick={() => void sync()}>
            Re-sync from config
          </button>
        </>
      }
      bodyless
    >
      {loading ? (
        <TableSkeleton columns={6} />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Competitor</th>
                <th>Logo</th>
                <th>Base URL</th>
                <th>Brands</th>
                <th>Cadence</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {competitors.map((competitor) => (
                <tr key={competitor.id}>
                  <td>
                    <div className="clogo-label">
                      <CompetitorLogoUpload
                        slug={competitor.slug}
                        displayName={competitor.display_name}
                        hasLogo={competitor.has_logo}
                        onChange={onChange}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div className="cell-primary">{competitor.display_name}</div>
                        <div className="cell-secondary mono">{competitor.slug}</div>
                      </div>
                    </div>
                  </td>
                  <td className="xs muted" style={{ maxWidth: 190 }}>
                    {!competitor.has_logo ? (
                      'Monogram'
                    ) : (
                      <div className="row-actions">
                        <span>
                          {competitor.logo_url ? (
                            <>
                              Fetched from{' '}
                              <span className="mono">{hostOf(competitor.logo_url)}</span>
                            </>
                          ) : (
                            'Uploaded by hand'
                          )}
                        </span>
                        <button
                          type="button"
                          className="btn btn--sm btn--ghost"
                          disabled={busyLogoSlug === competitor.slug}
                          onClick={() => void removeLogo(competitor)}
                        >
                          {busyLogoSlug === competitor.slug ? 'Removing…' : 'Remove logo'}
                        </button>
                      </div>
                    )}
                  </td>
                  <td className="small">
                    <a href={competitor.base_url} target="_blank" rel="noreferrer noopener">
                      {competitor.base_url.replace(/^https?:\/\//, '')}
                    </a>
                  </td>
                  <td className="xs muted" style={{ maxWidth: 260 }}>
                    {competitor.brands.length === 0 ? 'All brands' : competitor.brands.join(', ')}
                  </td>
                  <td className="small muted">{competitor.scrape_frequency}</td>
                  <td>
                    <span className={`badge badge--${competitor.enabled ? 'lower' : 'neutral'}`}>
                      {competitor.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                  </td>
                  <td className="num">
                    <button type="button" className="btn btn--sm" onClick={() => void toggle(competitor)}>
                      {competitor.enabled ? 'Disable' : 'Enable'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small muted" style={{ padding: 'var(--sp-4)', margin: 0 }}>
            Click a badge to upload or replace a logo — PNG, SVG, JPEG, WebP, GIF or ICO, up to
            2MB. <strong>Fetch logos</strong> pulls them from each retailer's own site, which needs
            outbound access to those domains. A monogram is a working state, not a gap to fill.
          </p>
        </div>
      )}
    </Card>
  );
}

function SystemStatusSection({
  status,
  loading,
}: {
  status: SystemStatus | null;
  loading: boolean;
}) {
  if (loading || !status) {
    return (
      <Card title="System status" subtitle="What is actually in the database">
        <TableSkeleton rows={3} />
      </Card>
    );
  }

  return (
    <>
      <div className="stat-grid">
        <Stat
          label="Products"
          value={status.catalogue.products}
          tone="accent"
          icon="◆"
          meta={`${status.catalogue.brands} brand(s)`}
        />
        <Stat
          label="Priced at every site"
          value={
            status.fasciaCoverage.length === 0
              ? 0
              : Math.min(...status.fasciaCoverage.map((f) => f.priced))
          }
          tone={status.fasciaCoverage.some((f) => f.missing > 0) ? 'info' : 'lower'}
          icon="£"
          meta={
            status.fasciaCoverage.some((f) => f.missing > 0)
              ? 'Coverage differs by site — see below'
              : 'Every site has a price for all products'
          }
        />
        <Stat
          label="Competitors"
          value={`${status.competitors.enabled} / ${status.competitors.total}`}
          tone="accent"
          icon="🏬"
          meta="Enabled for scraping"
        />
        <Stat
          label="Confirmed matches"
          value={status.matching.confirmed}
          tone={status.matching.pending > 0 ? 'higher' : 'equal'}
          icon={status.matching.pending > 0 ? '▲' : '✓'}
          meta={
            status.matching.pending > 0
              ? `${status.matching.pending} awaiting review`
              : 'Nothing awaiting review'
          }
        />
      </div>

      <Card title="System status" subtitle="What is actually in the database">
        <div className="spec-grid">
          <Detail label="Catalogue last updated" value={formatWhen(status.catalogue.lastImportedAt)} />
          <Detail
            label="Products with a confirmed match"
            value={`${status.matching.productsMatched} of ${status.catalogue.products}`}
          />
          <Detail label="Rejected matches" value={String(status.matching.rejected)} />
          <Detail label="Price observations" value={String(status.observations.total)} />
          <Detail label="Last observation" value={formatWhen(status.observations.lastObservedAt)} />
          <Detail
            label="Scrape runs"
            value={
              status.runs.total === 0
                ? 'None yet'
                : `${status.runs.total} (last ${status.runs.lastRunStatus ?? 'unknown'})`
            }
          />
          <Detail label="Last run" value={formatWhen(status.runs.lastRunAt)} />
          <Detail label="Competitors with a logo" value={String(status.competitors.withLogo)} />
          {status.fasciaCoverage.map((f) => (
            <Detail
              key={f.code}
              label={`${f.name} priced`}
              value={f.missing > 0 ? `${f.priced} (${f.missing} without)` : `${f.priced} — complete`}
            />
          ))}
          <Detail
            label="Delisted products"
            value={
              status.catalogue.delisted === 0
                ? 'None'
                : `${status.catalogue.delisted} (not scanned)`
            }
          />
          {status.server && (
            <Detail
              label="Server memory"
              value={
                status.server.heapLimitMb < status.server.memoryMb
                  ? `${status.server.memoryMb} MB — the app's working memory is capped at ${status.server.heapLimitMb} MB`
                  : `${status.server.memoryMb} MB — the app has not been told this limit`
              }
            />
          )}
        </div>

        <details style={{ marginTop: 'var(--sp-4)' }}>
          <summary className="small muted" style={{ cursor: 'pointer' }}>
            {status.schema.migrations.length} database migration(s) applied
          </summary>
          <ul className="small mono muted" style={{ margin: 'var(--sp-2) 0 0', paddingLeft: 18 }}>
            {status.schema.migrations.map((migration) => (
              <li key={migration}>{migration}</li>
            ))}
          </ul>
        </details>
      </Card>
    </>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="spec">
      <div className="spec__key">{label}</div>
      <div className="spec__value">{value}</div>
    </div>
  );
}

function formatWhen(value: string | null): string {
  return value ? formatDateTime(value) : 'Never';
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * What each competitor's robots.txt actually permits.
 *
 * A run reporting "blocked" for every source does not distinguish a site that
 * refuses us outright from one that merely closes the route we chose. This reads
 * the rules and shows both the search decision and any sitemaps the site
 * publishes — a sitemap being the crawler-sanctioned way to the same product
 * pages when search is disallowed.
 */
/**
 * What is worth raising an alert about (Spec §5.5).
 *
 * The undercut thresholds are ANDed, and both default to zero — so out of the
 * box every undercut alerts, and setting just one of them applies just that
 * one. The form says so, because "or" is the more natural reading of two
 * fields side by side and getting it wrong means silently missing alerts.
 */
function AlertSettingsSection({
  toast,
}: {
  toast: (message: string, tone?: 'ok' | 'error' | 'info') => void;
}) {
  const [settings, setSettings] = useState<AlertSettings | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .alertSettings()
      .then(setSettings)
      .catch(() => undefined);
  }, []);

  const save = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      setSettings(await api.saveAlertSettings(settings));
      toast('Alert thresholds saved.', 'ok');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not save thresholds', 'error');
    } finally {
      setSaving(false);
    }
  };

  const patch = (change: Partial<AlertSettings>) =>
    setSettings((current) => (current ? { ...current, ...change } : current));

  return (
    <Card
      title="Alert thresholds"
      subtitle="How big a difference has to be before anyone is told about it"
      actions={
        <button
          type="button"
          className="btn btn--sm btn--accent"
          onClick={() => void save()}
          disabled={saving || !settings}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      }
    >
      {!settings ? (
        <p className="small muted" style={{ margin: 0 }}>
          Loading…
        </p>
      ) : (
        <>
          <div className="filter-bar">
            <div className="field">
              <label className="label" htmlFor="undercut-pct">
                Undercut at least (%)
              </label>
              <input
                id="undercut-pct"
                className="input"
                type="number"
                min={0}
                max={100}
                step="0.5"
                style={{ width: 140 }}
                value={settings.undercutMinPct}
                onChange={(event) => patch({ undercutMinPct: Number(event.target.value) })}
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="undercut-abs">
                …and at least (£)
              </label>
              <input
                id="undercut-abs"
                className="input"
                type="number"
                min={0}
                step="1"
                style={{ width: 140 }}
                value={settings.undercutMinAbs}
                onChange={(event) => patch({ undercutMinAbs: Number(event.target.value) })}
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="drop-pct">
                Price drop at least (%)
              </label>
              <input
                id="drop-pct"
                className="input"
                type="number"
                min={0}
                max={100}
                step="0.5"
                style={{ width: 140 }}
                value={settings.priceDropMinPct}
                disabled={!settings.priceDropEnabled}
                onChange={(event) => patch({ priceDropMinPct: Number(event.target.value) })}
              />
            </div>
            <div className="field">
              <span className="label">Also alert on</span>
              <label className="row small" style={{ gap: 8, cursor: 'pointer', marginTop: 8 }}>
                <input
                  type="checkbox"
                  checked={settings.priceDropEnabled}
                  onChange={(event) => patch({ priceDropEnabled: event.target.checked })}
                />
                Competitor price drops
              </label>
              <label className="row small" style={{ gap: 8, cursor: 'pointer', marginTop: 4 }}>
                <input
                  type="checkbox"
                  checked={settings.listingGoneEnabled}
                  onChange={(event) => patch({ listingGoneEnabled: event.target.checked })}
                />
                Listings gone or out of stock
              </label>
            </div>
          </div>

          <p className="small muted" style={{ marginTop: 'var(--sp-4)', marginBottom: 0 }}>
            An undercut alert needs <strong>both</strong> undercut figures to be met, not either —
            leave one at zero to ignore it. Raising a threshold quietly resolves alerts that no
            longer qualify rather than leaving them open. A price drop is measured against that
            competitor's own previous price, not against ours.
          </p>
        </>
      )}
    </Card>
  );
}

/**
 * Scrape health per competitor (Spec §3).
 *
 * The number that needs explaining is the success rate: it counts only what we
 * actually asked for. Most of our range is not carried by most competitors, so
 * the great majority of run items are "skipped" — not failures, questions we
 * never put. Including them would make a healthy competitor read as single
 * digits, so they are shown as their own figure instead.
 */
/**
 * How each kind of wall reads in the health table.
 *
 * `ours` marks the ones we caused and can fix ourselves — those are shown in
 * the milder tone, because treating a self-inflicted rate limit with the same
 * alarm as a hard bot gate would send someone off looking for a vendor when
 * the answer is one config value.
 */
const BLOCK_CAUSE_COPY: Record<string, { label: string; hint: string; ours: boolean }> = {
  rate_limited: {
    label: 'rate limited',
    hint: 'We asked too fast. Raise the delay for this competitor — they are willing to serve us.',
    ours: true,
  },
  ua_or_waf: {
    label: 'refused outright',
    hint: 'No challenge page, usually our user agent. Try a real contact address or the browser identity first.',
    ours: true,
  },
  bot_challenge: {
    label: 'bot challenge',
    hint: 'A gate on what we are, not how fast we ask. Politeness will not clear it.',
    ours: false,
  },
  soft_block: {
    label: 'soft block',
    hint: 'A normal 200 hiding an interstitial. The selectors are probably fine.',
    ours: false,
  },
  geo_or_legal: {
    label: 'legally blocked',
    hint: 'Unavailable to us for legal or regional reasons. No tool answers this.',
    ours: false,
  },
  login_required: {
    label: 'needs an account',
    hint: 'The price is only shown to signed-in customers, so it cannot be compared automatically.',
    ours: false,
  },
  unclassified: {
    label: 'refused, cause unclear',
    hint: 'Not a pattern we recognise. Look at the response before deciding anything.',
    ours: false,
  },
};

/**
 * The nightly job, and how the last one went.
 *
 * Worth a panel of its own because an unattended job that has quietly stopped
 * is invisible otherwise — the comparison carries on showing prices, they just
 * stop being today's. Saying plainly when it last ran is what makes that
 * noticeable.
 */
function ScheduleSection({
  toast,
}: {
  toast: (message: string, tone?: 'ok' | 'error' | 'info') => void;
}) {
  const [status, setStatus] = useState<SchedulerStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatus(await api.schedule());
    } catch {
      // A missing schedule is not worth a toast on page load.
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runNow = async () => {
    setBusy(true);
    try {
      const result = await api.runNightly();
      toast(`Feeds: ${result.feeds}. ${result.scan}.`, 'ok');
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not start the nightly job', 'error');
    } finally {
      setBusy(false);
    }
  };

  const stale =
    status?.lastRunAt != null &&
    Date.now() - new Date(status.lastRunAt).getTime() > 36 * 60 * 60 * 1000;

  return (
    <Card
      title="Nightly job"
      subtitle="Collects the day's feeds, then scans competitors"
      actions={
        <button type="button" className="btn btn--primary" onClick={() => void runNow()} disabled={busy}>
          {busy && <span className="spinner" />}
          {busy ? 'Starting…' : 'Run it now'}
        </button>
      }
    >
      {status && !status.enabled && (
        <Alert tone="warn" title="Not scheduled — nothing runs on its own">
          Prices only update when someone presses a button. Set{' '}
          <span className="mono">SCHEDULE_ENABLED=true</span> to run every night at{' '}
          <strong>{status.at}</strong> {status.timeZone}. It is off by default so a deployment
          nobody is watching cannot start a full scan by surprise.
        </Alert>
      )}

      {status?.enabled && (
        <p className="small">
          Runs every night at <strong>{status.at}</strong> ({status.timeZone}). Feeds are collected
          first, so the catalogue is current before anything is compared.
        </p>
      )}

      {status && (
        <div className="stat-grid" style={{ marginTop: 'var(--sp-4)' }}>
          <Stat
            label="Last run"
            value={status.lastRunAt ? formatDateTime(status.lastRunAt) : 'never'}
            tone={stale ? 'higher' : status.lastRunAt ? 'lower' : 'info'}
            icon={stale ? '▲' : '🕑'}
          />
          <Stat
            label="Outcome"
            value={status.lastStatus ?? '—'}
            tone={
              status.lastStatus === 'ok'
                ? 'lower'
                : status.lastStatus === 'failed'
                  ? 'higher'
                  : 'info'
            }
            icon={status.lastStatus === 'ok' ? '✓' : status.lastStatus === 'failed' ? '⛔' : '…'}
          />
          <Stat
            label="Took"
            value={
              status.lastDurationMs == null
                ? '—'
                : `${(status.lastDurationMs / 1000).toFixed(0)}s to start`
            }
            tone="info"
            icon="⏱"
          />
        </div>
      )}

      {stale && (
        <div style={{ marginTop: 'var(--sp-3)' }}>
          <Alert tone="danger" title="The nightly job has not run for over a day">
            Every price on the comparison is older than it looks. Check the server logs before
            trusting any of it.
          </Alert>
        </div>
      )}

      {status?.lastDetail && (
        <p className="small muted" style={{ marginTop: 'var(--sp-3)' }}>
          {status.lastDetail}
        </p>
      )}
    </Card>
  );
}

const INGEST_STATUS: Record<string, { label: string; tone: string }> = {
  imported: { label: 'Imported', tone: 'badge--lower' },
  unchanged: { label: 'No change', tone: 'badge--neutral' },
  missing: { label: 'Not found', tone: 'badge--warn' },
  failed: { label: 'Failed', tone: 'badge--higher' },
};

/**
 * Collect today's feeds from the FTP location they already land in.
 *
 * Worth more than the saved upload: a feed that travels via someone's desktop
 * tends to arrive having been opened in Excel, which turns a 13-digit GTIN
 * into "7.32E+11". That is the strongest matching key we have, so the panel
 * reports how many usable identifiers arrived — the number that says whether
 * the file reached us intact.
 */
function FeedSourceSection({
  toast,
}: {
  toast: (message: string, tone?: 'ok' | 'error' | 'info') => void;
}) {
  const [listing, setListing] = useState<FeedSourceListing | null>(null);
  const [report, setReport] = useState<FeedIngestReport | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setListing(await api.feedSource());
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not reach the feed location', 'error');
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const fetchNow = async (force: boolean) => {
    setBusy(true);
    try {
      const result = await api.fetchFeeds(force);
      setReport(result);
      const imported = result.outcomes.filter((row) => row.status === 'imported').length;
      toast(
        imported > 0 ? `Imported ${imported} feed(s).` : 'Nothing new to import.',
        imported > 0 ? 'ok' : 'info',
      );
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not collect the feeds', 'error');
    } finally {
      setBusy(false);
    }
  };

  if (listing && !listing.configured) {
    return (
      <Card title="Daily feeds" subtitle="Collect the Google feeds from where they are delivered">
        <Alert tone="info" title="No feed location configured">
          Feeds are uploaded by hand on the Import feed page. To collect them automatically instead,
          set <span className="mono">FEED_FTP_HOST</span>,{' '}
          <span className="mono">FEED_FTP_USER</span>, <span className="mono">FEED_FTP_PASSWORD</span>{' '}
          and one <span className="mono">FEED_FTP_PATTERN_&lt;site code&gt;</span> per site.
          <br />
          <br />
          Worth doing for more than the saved upload: a feed that travels via someone's desktop
          usually arrives having been opened in Excel, which destroys long barcodes into{' '}
          <span className="mono">7.32E+11</span>. That barcode is the strongest way to match our
          products to a competitor's, so losing it costs far more than it looks.
        </Alert>
      </Card>
    );
  }

  return (
    <Card
      title="Daily feeds"
      subtitle={
        listing
          ? `${listing.protocol}://…${listing.directory} — ${listing.files.length} file(s) visible`
          : 'Checking the feed location…'
      }
      actions={
        <>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void fetchNow(false)}
            disabled={busy}
          >
            {busy && <span className="spinner" />}
            {busy ? 'Collecting…' : 'Collect feeds now'}
          </button>
          <button
            type="button"
            className="btn btn--sm btn--ghost"
            onClick={() => void fetchNow(true)}
            disabled={busy}
            title="Import again even if this exact file has already been imported"
          >
            Force re-import
          </button>
        </>
      }
    >
      <p className="small muted">
        Collects the newest file matching each site's pattern and imports it. Safe to run as often
        as you like — a file already imported is recognised and skipped, so nothing is rewritten for
        no reason.
      </p>

      {listing && listing.patterns.length === 0 && (
        <Alert tone="warn" title="No patterns set">
          The location is reachable but no site patterns are configured, so nothing can be matched to
          a site. Set <span className="mono">FEED_FTP_PATTERN_197</span> and friends.
        </Alert>
      )}

      {report && (
        <div className="table-wrap" style={{ marginTop: 'var(--sp-4)' }}>
          <table className="table">
            <thead>
              <tr>
                <th>Site</th>
                <th>Result</th>
                <th>File</th>
                <th>What happened</th>
              </tr>
            </thead>
            <tbody>
              {report.outcomes.map((row) => (
                <tr key={row.fasciaCode + row.pattern}>
                  <td className="mono">{row.fasciaCode}</td>
                  <td>
                    <span className={`badge ${INGEST_STATUS[row.status]?.tone ?? 'badge--neutral'}`}>
                      {INGEST_STATUS[row.status]?.label ?? row.status}
                    </span>
                  </td>
                  <td className="xs mono truncate" style={{ maxWidth: 220 }}>
                    {row.filename ?? '—'}
                  </td>
                  <td className="xs">{row.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {listing && listing.files.length > 0 && (
        <details style={{ marginTop: 'var(--sp-4)' }}>
          <summary className="small muted">
            What is in that folder ({listing.files.length} newest files)
          </summary>
          <div className="table-wrap" style={{ marginTop: 'var(--sp-3)' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>File</th>
                  <th className="num">Size</th>
                  <th className="num">Modified</th>
                </tr>
              </thead>
              <tbody>
                {listing.files.map((file) => (
                  <tr key={file.name}>
                    <td className="mono xs">{file.name}</td>
                    <td className="num muted xs">{(file.size / 1024 / 1024).toFixed(1)} MB</td>
                    <td className="num muted xs nowrap">
                      {file.modifiedAt ? formatDateTime(new Date(file.modifiedAt).toISOString()) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </Card>
  );
}

/** How each verdict reads, and how loudly. */
const VERDICT_COPY: Record<string, { label: string; tone: string; mark: string }> = {
  ready: { label: 'Working', tone: 'badge--lower', mark: '\u2713' },
  needs_config: { label: 'Needs config', tone: 'badge--warn', mark: '!' },
  blocked: { label: 'Refused us', tone: 'badge--higher', mark: '\u26d4' },
  no_sitemap: { label: 'No product list', tone: 'badge--warn', mark: '?' },
  unreachable: { label: 'Unreachable', tone: 'badge--neutral', mark: '\u2014' },
};

/**
 * The robots and sitemap detail behind a verdict.
 *
 * This used to be two more panels on this page, each listing every competitor
 * separately. Folded in here it sits beside the verdict it explains and is
 * collapsed until wanted, which is the difference between a page you scan and
 * a page you scroll past.
 */
function AccessDetail({ row }: { row: CompetitorVerification }) {
  const { robots, sitemap } = row;

  return (
    <details style={{ marginTop: 6 }}>
      <summary className="muted xs">Access detail</summary>
      <div className="xs" style={{ marginTop: 6, display: 'grid', gap: 4 }}>
        <div>
          Product pages:{' '}
          <span className={`badge badge--${robots.allowsProductPages ? 'lower' : 'higher'}`}>
            {robots.allowsProductPages ? 'allowed' : 'disallowed'}
          </span>{' '}
          · Their search:{' '}
          {robots.searchAllowed == null ? (
            <span className="muted">not probed</span>
          ) : (
            <span className={`badge badge--${robots.searchAllowed ? 'lower' : 'neutral'}`}>
              {robots.searchAllowed ? 'allowed' : 'disallowed'}
            </span>
          )}
          {robots.searchAllowed === false && (
            <span className="muted"> — normal, and why we read sitemaps instead</span>
          )}
        </div>
        <div className="muted">
          {robots.declaredSitemaps} sitemap(s) declared
          {robots.crawlDelaySeconds != null && ` · crawl-delay ${robots.crawlDelaySeconds}s`}
          {robots.detail && ` · ${robots.detail}`}
        </div>
        {robots.disallowRules.length > 0 && (
          <div className="mono muted truncate" title={robots.disallowRules.join('  ')}>
            Disallowed: {robots.disallowRules.slice(0, 6).join('  ')}
            {robots.disallowRules.length > 6 && ` …and ${robots.disallowRules.length - 6} more`}
          </div>
        )}
        {sitemap.samples.length > 0 && (
          <div>
            <span className="muted">Sitemap URLs look like:</span>
            {sitemap.samples.slice(0, 3).map((url) => (
              <div key={url} className="mono truncate" style={{ maxWidth: 400 }}>
                {url}
              </div>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}

/**
 * Check every competitor against the live web and say, per competitor, whether
 * this app can actually read prices from them.
 *
 * Runs them one at a time from the browser rather than in one server call.
 * Eleven competitors each fetching robots, a sitemap and three product pages
 * is minutes of work: as a single request it would sit behind a proxy timeout
 * and lose every result including the ones already gathered. One at a time,
 * rows fill in as they finish and a failure costs one competitor.
 */
function VerificationSection({
  competitors,
  toast,
}: {
  competitors: Competitor[];
  toast: (message: string, tone?: 'ok' | 'error' | 'info') => void;
}) {
  const [results, setResults] = useState<Record<string, CompetitorVerification>>({});
  const [running, setRunning] = useState<string | null>(null);
  const [queue, setQueue] = useState<string[]>([]);

  const checkAll = async () => {
    setResults({});
    const slugs = competitors.map((competitor) => competitor.slug);
    setQueue(slugs);

    let ready = 0;
    for (const slug of slugs) {
      setRunning(slug);
      try {
        const result = await api.verifyCompetitor(slug);
        setResults((current) => ({ ...current, [slug]: result }));
        if (result.verdict === 'ready') ready += 1;
      } catch (err) {
        toast(
          err instanceof ApiError ? `${slug}: ${err.message}` : `Could not check ${slug}`,
          'error',
        );
      }
    }
    setRunning(null);
    setQueue([]);
    toast(`Checked ${slugs.length} competitor(s) — ${ready} can be read right now.`, 'ok');
  };

  const checkOne = async (slug: string) => {
    setRunning(slug);
    try {
      const result = await api.verifyCompetitor(slug);
      setResults((current) => ({ ...current, [slug]: result }));
    } catch (err) {
      toast(err instanceof ApiError ? err.message : `Could not check ${slug}`, 'error');
    } finally {
      setRunning(null);
    }
  };

  const checked = Object.values(results);
  const readyCount = checked.filter((row) => row.verdict === 'ready').length;
  const blockedCount = checked.filter((row) => row.verdict === 'blocked').length;
  const busy = running !== null;

  return (
    <Card
      title="Can we read each competitor?"
      subtitle="Checks the live sites: are we allowed in, can we find their products, can we read a price"
      actions={
        <button
          type="button"
          className="btn btn--primary"
          onClick={() => void checkAll()}
          disabled={busy || competitors.length === 0}
        >
          {busy && <span className="spinner" />}
          {busy ? `Checking ${running}…` : 'Check every competitor'}
        </button>
      }
    >
      <p className="small muted">
        Every competitor except one was configured <strong>without internet access</strong>, so
        nothing about them has ever been confirmed against a real site. This is the check that
        confirms it. It fetches a handful of real pages per competitor and takes about half a minute
        each, so give it a few minutes for all of them.
      </p>
      <p className="small muted">
        <strong>If every single one comes back "unreachable", that is this app's own internet
        access, not the retailers.</strong> Do not conclude anything about a competitor from that —
        check where the app is running first.
      </p>

      {checked.length > 0 && (
        <div className="stat-grid" style={{ marginTop: 'var(--sp-4)' }}>
          <Stat label="Can be read now" value={readyCount} tone="lower" icon="✓" />
          <Stat label="Refused us" value={blockedCount} tone={blockedCount > 0 ? 'higher' : 'info'} icon="⛔" />
          <Stat label="Checked" value={`${checked.length}/${competitors.length}`} tone="info" icon="…" />
        </div>
      )}

      <div className="table-wrap" style={{ marginTop: 'var(--sp-4)' }}>
        <table className="table">
          <thead>
            <tr>
              <th>Competitor</th>
              <th>Verdict</th>
              <th>What it means, and what to do</th>
              <th className="num">Pages found</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {competitors.map((competitor) => {
              const row = results[competitor.slug];
              const isRunning = running === competitor.slug;
              const isQueued = queue.includes(competitor.slug) && !row && !isRunning;

              return (
                <tr key={competitor.slug}>
                  <td>
                    <CompetitorLabel
                      slug={competitor.slug}
                      displayName={competitor.display_name}
                      hasLogo={competitor.has_logo}
                      className="cell-primary"
                    />
                    <div className="cell-secondary xs">
                      {competitor.enabled ? 'enabled' : 'not enabled'}
                    </div>
                  </td>
                  <td>
                    {isRunning ? (
                      <span className="badge badge--neutral">checking…</span>
                    ) : isQueued ? (
                      <span className="badge badge--neutral">queued</span>
                    ) : row ? (
                      <span className={`badge ${VERDICT_COPY[row.verdict]?.tone ?? 'badge--neutral'}`}>
                        {VERDICT_COPY[row.verdict]?.label ?? row.verdict}
                      </span>
                    ) : (
                      <span className="muted xs">not checked</span>
                    )}
                  </td>
                  <td className="xs" style={{ maxWidth: 420 }}>
                    {row ? (
                      <>
                        <div>{row.headline}</div>
                        <div className="muted" style={{ marginTop: 4 }}>
                          {row.whatToDo}
                        </div>
                        {row.samples.some((sample) => sample.price != null) && (
                          <div style={{ marginTop: 6 }}>
                            <strong>Check these against the site:</strong>
                            {row.samples
                              .filter((sample) => sample.price != null)
                              .map((sample) => (
                                <div key={sample.url} className="truncate">
                                  <a href={sample.url} target="_blank" rel="noreferrer">
                                    {sample.title ?? sample.url}
                                  </a>{' '}
                                  — we read{' '}
                                  <strong>
                                    {sample.currency === 'GBP' || sample.currency == null ? '£' : ''}
                                    {sample.price}
                                  </strong>
                                </div>
                              ))}
                          </div>
                        )}
                        <AccessDetail row={row} />
                      </>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="num muted xs">{row ? row.sitemap.urlsFound.toLocaleString() : '—'}</td>
                  <td className="num">
                    <button
                      type="button"
                      className="btn btn--sm btn--ghost"
                      onClick={() => void checkOne(competitor.slug)}
                      disabled={busy}
                    >
                      {row ? 'Re-check' : 'Check'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/**
 * How much of each competitor's catalogue has been read.
 *
 * Matching no longer goes looking for one product at a time: each competitor's
 * product pages are read once and remembered, and our products are matched to
 * them by barcode. So "why is there no price for this at that retailer" has
 * two possible answers, and this table tells them apart — their catalogue has
 * not been read that far yet, or it has and they do not list it.
 */
function CataloguesSection() {
  const [report, setReport] = useState<CataloguesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .catalogues()
      .then((response) => {
        if (!cancelled) setReport(response);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Could not load catalogues');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const rows = report?.competitors ?? [];
  const count = (value: number) => value.toLocaleString('en-GB');
  const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

  return (
    <Card
      title="Competitor catalogues"
      subtitle="How much of each competitor's range has been read, and how much of it is also ours"
      bodyless
    >
      {error && (
        <div style={{ padding: 'var(--sp-4) var(--sp-6)' }}>
          <Alert tone="danger" title="Could not load catalogues">
            {error}
          </Alert>
        </div>
      )}

      {!report && !error ? (
        <TableSkeleton columns={6} />
      ) : rows.length === 0 ? (
        <EmptyState title="No competitors configured" body="Add one to start reading its catalogue." />
      ) : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Competitor</th>
                  <th className="num">Product pages</th>
                  <th>Read so far</th>
                  <th className="num">With a barcode</th>
                  <th className="num">Matched to ours</th>
                  <th className="num">Last read</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const readPct = pct(row.read, row.productUrls);
                  return (
                    <tr key={row.competitorId} style={{ opacity: row.enabled ? 1 : 0.55 }}>
                      <td>
                        <CompetitorLabel
                          slug={row.competitorSlug}
                          displayName={row.competitorName}
                          hasLogo={false}
                          className="cell-primary"
                        />
                        {!row.enabled && <div className="cell-secondary xs">disabled</div>}
                      </td>
                      <td
                        className="num"
                        title={
                          row.hasPattern
                            ? 'Product pages listed in their sitemap'
                            : 'Every URL in their sitemap — this competitor has no rule saying which are product pages'
                        }
                      >
                        {row.productUrls === 0 ? <span className="muted">none found</span> : count(row.productUrls)}
                      </td>
                      <td>
                        {row.productUrls === 0 || row.read === 0 ? (
                          <span className="badge badge--neutral">not started</span>
                        ) : (
                          <>
                            <span className={`badge ${readPct >= 95 ? 'badge--lower' : 'badge--warn'}`}>
                              {readPct >= 95 ? 'complete' : `${readPct}%`}
                            </span>{' '}
                            <span className="muted xs">
                              {count(row.read)} of {count(row.productUrls)}
                            </span>
                          </>
                        )}
                      </td>
                      <td
                        className="num"
                        title="Pages that publish a barcode, out of the pages that turned out to be a product"
                      >
                        {row.products === 0 ? (
                          <span className="muted">—</span>
                        ) : (
                          <>
                            {count(row.withGtin)}{' '}
                            <span className="muted xs">({pct(row.withGtin, row.products)}%)</span>
                          </>
                        )}
                      </td>
                      <td className="num">{row.matched === 0 ? <span className="muted">—</span> : count(row.matched)}</td>
                      <td className="num muted">{row.lastReadAt ? formatWhen(row.lastReadAt) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div style={{ padding: 'var(--sp-4) var(--sp-6)' }}>
            <Alert tone="info" title="A competitor is only fully compared once its catalogue is complete">
              Each competitor's product pages are read once and remembered; our products are then
              matched to them by barcode, with no further requests. Until “Read so far” says
              complete, a missing price may only mean their catalogue has not been read that far —
              the nightly job carries on from where it stopped. Once complete, each page is re-read
              every {report?.refreshDays ?? 7} days, and matched products every night for their price.
            </Alert>
          </div>
        </>
      )}
    </Card>
  );
}

function ScrapeHealthSection() {
  const [days, setDays] = useState(7);
  const [report, setReport] = useState<ScrapeHealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .scrapeHealth(days)
      .then((response) => {
        if (!cancelled) {
          setReport(response);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Could not load health');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [days]);

  /** Colour by how much of what we asked actually worked. */
  const rateTone = (pct: number | null): string => {
    if (pct === null) return 'badge--neutral';
    if (pct >= 90) return 'badge--lower';
    if (pct >= 50) return 'badge--warn';
    return 'badge--danger';
  };

  const rows = report?.competitors ?? [];

  return (
    <Card
      title="Scrape health"
      subtitle="How much of what we asked each competitor actually worked, and what is failing"
      actions={
        <select
          className="select"
          style={{ width: 150 }}
          value={days}
          onChange={(event) => setDays(Number(event.target.value))}
          aria-label="Health window"
        >
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
        </select>
      }
      bodyless
    >
      {error && (
        <div style={{ padding: 'var(--sp-4) var(--sp-6)' }}>
          <Alert tone="danger" title="Could not load scrape health">
            {error}
          </Alert>
        </div>
      )}

      {loading && !report ? (
        <TableSkeleton columns={6} />
      ) : rows.length === 0 ? (
        <EmptyState title="No competitors configured" body="Add one to start measuring." />
      ) : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Competitor</th>
                  <th>Worked</th>
                  <th className="num">Asked</th>
                  <th className="num">Not stocked</th>
                  <th>Failing on</th>
                  <th className="num">Last worked</th>
                  <th className="num">Typical</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.competitorId} style={{ opacity: row.enabled ? 1 : 0.55 }}>
                    <td>
                      <CompetitorLabel
                        slug={row.competitorSlug}
                        displayName={row.competitorName}
                        hasLogo={false}
                        className="cell-primary"
                      />
                      {!row.enabled && <div className="cell-secondary xs">disabled</div>}
                    </td>
                    <td>
                      {row.successPct === null ? (
                        <span className="badge badge--neutral" title="Nothing has been attempted in this window">
                          not scanned
                        </span>
                      ) : (
                        <span className={`badge ${rateTone(row.successPct)}`}>
                          {row.successPct}%
                        </span>
                      )}
                    </td>
                    <td className="num">{row.attempts}</td>
                    <td className="num muted" title="Products this competitor was never asked about">
                      {row.skipped}
                    </td>
                    <td className="xs muted" style={{ maxWidth: 260 }}>
                      {row.topErrors.length === 0 ? (
                        '—'
                      ) : (
                        <>
                          {errorKindLabel(row.topErrors[0]!.kind)} ({row.topErrors[0]!.count})
                          {row.robotsDisallowed > 0 && (
                            <div title="Honouring their robots.txt is policy, not a breakage">
                              {row.robotsDisallowed} declined by robots.txt
                            </div>
                          )}
                          {row.blockCauses.map((block) => (
                            <div
                              key={block.cause}
                              className={
                                BLOCK_CAUSE_COPY[block.cause]?.ours ? 'price-age--ageing' : 'price-age--stale'
                              }
                              title={BLOCK_CAUSE_COPY[block.cause]?.hint ?? block.cause}
                            >
                              {BLOCK_CAUSE_COPY[block.cause]?.label ?? block.cause} ({block.count})
                            </div>
                          ))}
                        </>
                      )}
                    </td>
                    <td className="num muted xs nowrap">
                      {row.lastOkAt ? <PriceAge observedAt={row.lastOkAt} /> : 'never'}
                    </td>
                    <td className="num muted xs nowrap">
                      {row.medianDurationMs == null ? '—' : `${(row.medianDurationMs / 1000).toFixed(1)}s`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ padding: 'var(--sp-4) var(--sp-6)' }}>
            <Alert tone="info" title="“Worked” only counts what we actually asked">
              Most of our range is not carried by most competitors, so the great majority of targets
              are never asked about at all — those are the <strong>Not stocked</strong> column, and
              they are not failures. The percentage is of the pages we did try to read. A competitor
              reading <strong>not scanned</strong> has had nothing attempted in this window, which is
              a different thing from failing everything.
            </Alert>
          </div>
        </>
      )}
    </Card>
  );
}

/**
 * Fetch one competitor page and show exactly what came back.
 *
 * The quickest way to tell a layout change from a genuine absence: a run says
 * "no price found", this says which stage broke — robots.txt, navigation or
 * extraction. Nothing is stored.
 */
function UrlTesterSection({ competitors }: { competitors: Competitor[] }) {
  const [slug, setSlug] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TestUrlResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [diagnosis, setDiagnosis] = useState<BlockDiagnosis | null>(null);

  // Pick a default once competitors arrive, without overriding a later choice.
  useEffect(() => {
    setSlug((current) => current || competitors[0]?.slug || '');
  }, [competitors]);

  const run = async () => {
    setBusy(true);
    setResult(null);
    setError(null);
    setDiagnosis(null);
    try {
      setResult(await api.testUrl(slug, url));
    } catch (err) {
      setError(err instanceof ApiError ? `${err.kind ?? 'error'}: ${err.message}` : 'Test failed');
      if (err instanceof ApiError && err.diagnosis) setDiagnosis(err.diagnosis);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Test a product URL"
      subtitle="Dry run — fetches one page and shows exactly what was extracted. Nothing is stored."
    >
      <div className="filter-bar">
        <div className="field">
          <label className="label" htmlFor="test-competitor">
            Competitor
          </label>
          <select
            id="test-competitor"
            className="select"
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
          >
            {competitors.map((competitor) => (
              <option key={competitor.slug} value={competitor.slug}>
                {competitor.display_name}
              </option>
            ))}
          </select>
        </div>
        <div className="field field--grow">
          <label className="label" htmlFor="test-url">
            Product URL
          </label>
          <input
            id="test-url"
            className="input"
            placeholder="https://www.ernestjones.co.uk/…"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        </div>
        <button
          type="button"
          className="btn btn--primary"
          onClick={() => void run()}
          disabled={busy || !url || !slug}
        >
          {busy && <span className="spinner" />}
          {busy ? 'Fetching…' : 'Test extraction'}
        </button>
      </div>

      <p className="small muted" style={{ marginTop: 'var(--sp-4)' }}>
        Use this to tune selectors against the live site before enabling a competitor. A failure here
        tells you exactly which stage broke — robots.txt, navigation, or extraction.
        {result?.unblocker &&
          (result.unblocker.configured ? (
            <>
              {' '}
              An unblocking service (<strong>{result.unblocker.provider}</strong>) is configured, and
              is tried only when a site refuses us outright — never for a slow page or a bad
              selector. A run may spend at most {result.unblocker.maxCallsPerRun} paid calls.
            </>
          ) : (
            <> No unblocking service is configured, so every request goes out from this host.</>
          ))}
      </p>

      {error && (
        <div style={{ marginTop: 'var(--sp-4)' }}>
          <Alert tone="danger" title="Extraction failed">
            {error}
          </Alert>
        </div>
      )}

      {diagnosis && (
        <div style={{ marginTop: 'var(--sp-3)' }}>
          <Alert
            tone={diagnosis.cause === 'rate_limited' ? 'warn' : 'info'}
            title={`What blocked us: ${diagnosis.label}`}
          >
            {diagnosis.remedy}
            {diagnosis.retryAfterSeconds != null && (
              <>
                {' '}
                They asked us to wait <strong>{diagnosis.retryAfterSeconds}s</strong> before trying
                again.
              </>
            )}
            {diagnosis.vendor && (
              <>
                {' '}
                The protection in front of the site identifies itself as{' '}
                <strong>{diagnosis.vendor}</strong>.
              </>
            )}
          </Alert>
        </div>
      )}

      {result != null && (
        <div style={{ marginTop: 'var(--sp-4)' }}>
          <Alert tone="ok" title="Extraction succeeded">
            Review the parsed values below — check the price matches what the page displays.
            {result.renderedWith === 'http' && (
              <> This page was read with a plain web request, the cheap and fast route.</>
            )}
            {result.renderedWith === 'browser' && (
              <>
                {' '}
                {result.escalated
                  ? 'A plain web request could not read a price here, so a full browser was started instead. If that is true of every page on this site, pin its rendering to "browser" so it stops paying for the failed attempt each time.'
                  : 'This competitor is configured to always use a full browser.'}
              </>
            )}
            {result.renderedWith === 'unblocker' && (
              <>
                {' '}
                This site refused us directly, so the page was read through the{' '}
                <strong>unblocking service</strong> — the only route here that costs money per
                request. It working is the answer to "is the subscription set up correctly".
              </>
            )}
          </Alert>
          <pre
            className="mono"
            style={{
              marginTop: 'var(--sp-3)',
              background: 'var(--ink-900)',
              color: 'var(--text-on-dark)',
              padding: 'var(--sp-4)',
              borderRadius: 'var(--radius)',
              overflowX: 'auto',
              fontSize: 'var(--text-xs)',
              lineHeight: 1.6,
            }}
          >
            {JSON.stringify(result, null, 2)}
          </pre>
        </div>
      )}
    </Card>
  );
}

/**
 * Clear every result of every check, to start again from nothing. Our products
 * and prices stay: they come from the feeds.
 */
function StartAfreshSection({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    if (
      !window.confirm(
        'Start afresh?\n\nThis deletes every competitor price, every match, every alert, every check and ' +
          'every list checked so far. Our products and our own prices are kept.\n\nIt cannot be undone.',
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const result = await api.startAfresh();
      toast(
        `Cleared ${result.pricesRemoved.toLocaleString('en-GB')} prices, ${result.matchesRemoved.toLocaleString('en-GB')} matches and ` +
          `${result.runsRemoved.toLocaleString('en-GB')} checks. Ready for a fresh start.`,
        'ok',
      );
      onDone();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not clear the checks', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Start afresh"
      subtitle="Clear every competitor price, match, alert, check and list so far, and begin again"
      actions={
        <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void run()}>
          {busy ? 'Clearing…' : 'Start afresh'}
        </button>
      }
    >
      <p className="small muted" style={{ margin: 0 }}>
        Kept: our products and our own prices from the feeds, the competitors and their logos, your settings, and the
        list of each competitor's product pages (so the next full check doesn't spend hours finding them again — no
        price is ever taken from it without reading the page again). Not possible while a check is running.
      </p>
    </Card>
  );
}
