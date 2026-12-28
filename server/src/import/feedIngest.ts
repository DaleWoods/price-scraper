import { askingAgain, query, waitingForDatabase } from '../db/pool.js';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { importFeed, type FeedImportResult } from './feedImport.js';
import { discardFeed, fetchNewestFeeds, isFeedSourceConfigured } from './feedSource.js';

/**
 * Collect today's feeds and import them, one per fascia.
 *
 * This is the unattended path: the same import that runs behind the upload
 * form, fed from the FTP location the feeds already land in. It is safe to run
 * repeatedly — a file already imported is recognised and skipped — so it can
 * be triggered on a schedule, by hand, or both, without anyone having to
 * reason about whether it has run today.
 */

export interface FascialIngestOutcome {
  fasciaCode: string;
  pattern: string;
  filename: string | null;
  status: 'imported' | 'unchanged' | 'missing' | 'failed';
  message: string;
  result: FeedImportResult | null;
}

export interface IngestReport {
  configured: boolean;
  startedAt: string;
  finishedAt: string;
  outcomes: FascialIngestOutcome[];
}

/** Every file already imported, to be told apart from a new one: which site it was for, and which file. */
async function alreadyImported(): Promise<(fasciaCode: string, signature: string) => boolean> {
  const { rows } = await query<{ code: string; source_signature: string }>(
    `SELECT f.code, fi.source_signature
     FROM feed_imports fi
     JOIN fascias f ON f.id = fi.fascia_id
     WHERE fi.source_signature IS NOT NULL`,
  );
  const held = new Set(rows.map((row) => `${row.code} ${row.source_signature}`));
  return (fasciaCode, signature) => held.has(`${fasciaCode} ${signature}`);
}

/**
 * Claim this signature for the import just recorded.
 *
 * Any earlier import holding it releases it first. Without that release a
 * forced re-import is impossible: the unique index rejects the second claim,
 * the import fails after the data has already been written, and the run
 * reports a failure for work that actually succeeded.
 *
 * The earlier row is kept — it is the audit trail of what was imported and
 * when — it simply stops being the holder of the signature. The index still
 * does its real job, which is making sure only one import claims a given file
 * at a time, so two schedulers racing cannot both import it.
 */
async function recordSignature(
  feedImportId: number,
  fasciaCode: string,
  signature: string,
): Promise<void> {
  await query(
    `UPDATE feed_imports SET source_signature = NULL
     WHERE source_signature = $2
       AND id <> $1
       AND fascia_id = (SELECT id FROM fascias WHERE code = $3)`,
    [feedImportId, signature, fasciaCode],
  );
  await query('UPDATE feed_imports SET source_signature = $2 WHERE id = $1', [
    feedImportId,
    signature,
  ]);
}

/** How far one site's feed has got, for the progress bars on Check prices. */
export interface FeedProgressItem {
  fasciaCode: string;
  filename: string | null;
  stage: 'waiting' | 'downloading' | 'downloaded' | 'importing' | 'done' | 'skipped' | 'failed';
  totalBytes: number;
  downloadedBytes: number;
  /** 0 to 1: how far through the downloaded file the import has read. */
  importFraction: number;
  rowsRead: number;
}

export async function ingestFeedsFromSource(
  options: { force?: boolean } = {},
  progress: FeedProgressItem[] = [],
): Promise<IngestReport> {
  const startedAt = new Date().toISOString();

  if (!isFeedSourceConfigured()) {
    return {
      configured: false,
      startedAt,
      finishedAt: new Date().toISOString(),
      outcomes: [],
    };
  }

  const patterns = env.feedPatterns;
  if (patterns.length === 0) {
    return {
      configured: true,
      startedAt,
      finishedAt: new Date().toISOString(),
      outcomes: [
        {
          fasciaCode: '—',
          pattern: '—',
          filename: null,
          status: 'failed',
          message:
            'A feed location is configured but no filename patterns are. Set ' +
            'FEED_FTP_PATTERN_<fascia code>, e.g. FEED_FTP_PATTERN_197=goldsmiths_*.csv',
          result: null,
        },
      ],
    };
  }

  progress.length = 0;
  for (const { fasciaCode } of patterns) {
    progress.push({
      fasciaCode,
      filename: null,
      stage: 'waiting',
      totalBytes: 0,
      downloadedBytes: 0,
      importFraction: 0,
      rowsRead: 0,
    });
  }
  const itemFor = (fasciaCode: string): FeedProgressItem =>
    progress.find((item) => item.fasciaCode === fasciaCode) ?? ({} as FeedProgressItem);

  // A file already imported is not even downloaded.
  const skip = options.force ? undefined : await alreadyImported();
  const fetched = await fetchNewestFeeds(patterns, {
    onFile: (fasciaCode, file) => {
      const item = itemFor(fasciaCode);
      item.filename = file.name;
      item.totalBytes = file.size;
      item.stage = 'downloading';
    },
    onDownload: (fasciaCode, bytes) => {
      const item = itemFor(fasciaCode);
      item.downloadedBytes = bytes;
    },
    skip,
  });
  const outcomes: FascialIngestOutcome[] = [];

  for (const entry of fetched) {
    const item = itemFor(entry.fasciaCode);
    item.stage = entry.skipped ? 'skipped' : entry.feed ? 'downloaded' : 'failed';
  }

  for (const entry of fetched) {
    const item = itemFor(entry.fasciaCode);
    if (entry.skipped) {
      outcomes.push({
        fasciaCode: entry.fasciaCode,
        pattern: entry.pattern,
        filename: entry.skipped.filename,
        status: 'unchanged',
        message: `${entry.skipped.filename} has already been imported — nothing has changed since.`,
        result: null,
      });
      continue;
    }
    if (entry.error || !entry.feed) {
      outcomes.push({
        fasciaCode: entry.fasciaCode,
        pattern: entry.pattern,
        filename: null,
        status: entry.notThere ? 'missing' : 'failed',
        message: entry.error ?? 'No file found',
        result: null,
      });
      continue;
    }

    const { feed } = entry;

    try {
      item.stage = 'importing';
      // From the start of the file each time: a feed is saved whole or not at all.
      const result = await askingAgain(() =>
        importFeed({ path: feed.path }, feed.filename, entry.fasciaCode, (step) => {
          item.rowsRead = step.rows;
          item.importFraction = step.fraction;
        }),
      );
      item.importFraction = 1;
      item.rowsRead = result.totalRows;
      item.stage = 'done';
      await recordSignature(result.feedImportId, entry.fasciaCode, feed.signature);

      outcomes.push({
        fasciaCode: entry.fasciaCode,
        pattern: entry.pattern,
        filename: feed.filename,
        status: 'imported',
        message:
          `${result.productsCreated} new, ${result.productsUpdated} updated, ` +
          `${result.pricesWritten} priced, ${result.productsDelisted} delisted. ` +
          `${result.withUsableIdentifier} carry a usable EAN/MPN` +
          (result.damagedGtin > 0
            ? `, but ${result.damagedGtin} GTIN(s) arrived damaged — this feed has been through Excel.`
            : '.'),
        result,
      });

      logger.info(
        'feed-ingest',
        `[${entry.fasciaCode}] imported ${feed.filename}: ${result.pricesWritten} price(s), ` +
          `${result.withUsableIdentifier} with a usable identifier`,
      );
    } catch (err) {
      item.stage = 'failed';
      // Deliberately caught per fascia. One malformed feed must not stop the
      // other two sites being updated — a partial refresh beats none.
      outcomes.push({
        fasciaCode: entry.fasciaCode,
        pattern: entry.pattern,
        filename: feed.filename,
        status: 'failed',
        message: (err as Error).message,
        result: null,
      });
      logger.error(
        'feed-ingest',
        `[${entry.fasciaCode}] ${feed.filename} failed: ${(err as Error).message}`,
      );
    } finally {
      await discardFeed(feed);
    }
  }

  return {
    configured: true,
    startedAt,
    finishedAt: new Date().toISOString(),
    outcomes,
  };
}

/**
 * Collecting the feeds as a background job, for the buttons on Check prices
 * and Admin.
 *
 * Downloading and importing three feeds, one of them 388 MB, takes minutes —
 * far longer than a browser or the hosting platform will hold a request open.
 * So the button starts the job and the page asks how it is going. Only one
 * collection runs at a time; asking again while one is running just reports
 * on that one.
 */
interface FeedJob {
  running: boolean;
  /** One entry per site, updated as the job goes; empty while connecting. */
  progress: FeedProgressItem[];
  startedAt: string;
  finishedAt: string | null;
  report: IngestReport | null;
  error: string | null;
}

let feedJob: FeedJob | null = null;

export function feedJobStatus(): FeedJob | null {
  return feedJob;
}

export function startFeedJob(options: { force?: boolean } = {}): FeedJob {
  if (feedJob?.running) return feedJob;
  const job: FeedJob = {
    running: true,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    report: null,
    error: null,
    progress: [],
  };
  feedJob = job;
  void waitingForDatabase(() => ingestFeedsFromSource(options, job.progress))
    .then((report) => {
      job.report = report;
    })
    .catch((err) => {
      job.error = (err as Error).message;
      logger.error('feed-ingest', `feed collection failed: ${job.error}`);
    })
    .finally(() => {
      job.running = false;
      job.finishedAt = new Date().toISOString();
    });
  return job;
}
