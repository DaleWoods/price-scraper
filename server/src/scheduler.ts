import { ensureOwnIndex } from './ownSite/ownIndex.js';
import { env } from './config/env.js';
import { query, waitingForDatabase } from './db/pool.js';
import { logger } from './lib/logger.js';
import { ingestFeedsFromSource } from './import/feedIngest.js';
import { getActiveRunId, startRun } from './scraping/runner.js';

/**
 * The nightly job: collect today's feeds, then scan competitors.
 *
 * Deliberately one job rather than two schedules. The feed defines what we
 * currently sell, so scanning before collecting it means spending the night
 * checking prices for products that may no longer be on the site and missing
 * the ones that just appeared. Chaining them makes that ordering true by
 * construction instead of by someone setting two times in the right order.
 */

export const NIGHTLY_JOB = 'nightly';

/** A local wall-clock stamp that sorts correctly: "YYYY-MM-DD HH:MM". */
export function localStamp(date: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      // h23 rather than hour12:false — the latter renders midnight as "24" in
      // some runtimes, which sorts after everything and never looks due.
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/** Wall-clock hours between two local stamps. */
function hoursBetween(from: string, to: string): number {
  const parse = (stamp: string) => Date.parse(`${stamp.replace(' ', 'T')}:00Z`);
  return (parse(to) - parse(from)) / 3_600_000;
}

export interface DueCheck {
  due: boolean;
  /** The scheduled moment being considered, as a local stamp. */
  occurrence: string;
  reason: string;
}

/**
 * Should the job run right now?
 *
 * Works in local wall-clock time rather than UTC instants, because "run at
 * 03:00" means 03:00 as the business reads it, in summer and in winter alike.
 *
 * The catch-up window is what makes a restart safe. If the app was down at
 * 03:00 it should still run when it comes back at 03:40 — a day without prices
 * is the failure this job exists to prevent. But coming back at 6pm should
 * wait for tonight rather than starting a full scan in the middle of the
 * afternoon, so catching up is bounded.
 */
export function isDue(options: {
  now: Date;
  at: string;
  timeZone: string;
  lastRunAt: Date | null;
  catchUpHours: number;
}): DueCheck {
  const { now, at, timeZone, lastRunAt, catchUpHours } = options;
  const nowLocal = localStamp(now, timeZone);
  const today = nowLocal.slice(0, 10);

  // The most recent scheduled moment: today's if it has passed, else
  // yesterday's — which is what makes a job configured for 03:00 still
  // considered at 00:30.
  let occurrence = `${today} ${at}`;
  if (nowLocal < occurrence) {
    const yesterday = localStamp(new Date(now.getTime() - 24 * 3_600_000), timeZone).slice(0, 10);
    occurrence = `${yesterday} ${at}`;
  }

  const sinceOccurrence = hoursBetween(occurrence, nowLocal);
  if (sinceOccurrence > catchUpHours) {
    return {
      due: false,
      occurrence,
      reason: `${sinceOccurrence.toFixed(1)}h past ${occurrence} — outside the ${catchUpHours}h catch-up window, waiting for the next one`,
    };
  }

  if (lastRunAt) {
    const lastLocal = localStamp(lastRunAt, timeZone);
    if (lastLocal >= occurrence) {
      return { due: false, occurrence, reason: `already ran at ${lastLocal}` };
    }
  }

  return { due: true, occurrence, reason: `due for ${occurrence}` };
}

/**
 * A job that says it is running, and that nobody has said they are working on
 * for this long, was cut off. While it is being worked on, that is written down
 * every minute (see `tick`).
 */
const CUT_OFF_MINUTES = 5;

/** How many times one night's job may be begun. */
const MOST_GOES = 3;

async function lastRun(name: string): Promise<{ at: Date | null; cutOff: boolean; goes: number } | null> {
  const { rows } = await query<{ at: Date | null; cut_off: boolean; goes: number }>(
    `SELECT last_run_at AS at, goes,
            coalesce(last_status = 'running' AND updated_at < now() - make_interval(mins => $2), FALSE) AS cut_off
       FROM scheduled_jobs WHERE name = $1`,
    [name, CUT_OFF_MINUTES],
  );
  const row = rows[0];
  return row ? { at: row.at, cutOff: row.cut_off, goes: row.goes } : null;
}

async function recordRun(
  name: string,
  status: 'ok' | 'failed',
  detail: string,
  durationMs: number,
): Promise<void> {
  await query(
    `INSERT INTO scheduled_jobs (name, last_run_at, last_status, last_detail, last_duration_ms, updated_at)
     VALUES ($1, now(), $2, $3, $4, now())
     ON CONFLICT (name) DO UPDATE
       SET last_run_at = EXCLUDED.last_run_at,
           last_status = EXCLUDED.last_status,
           last_detail = EXCLUDED.last_detail,
           last_duration_ms = EXCLUDED.last_duration_ms,
           updated_at = now()`,
    [name, status, detail.slice(0, 2000), durationMs],
  );
}

/**
 * Claim tonight's run before doing any of it.
 *
 * The timestamp is written up front rather than on completion, and only if no
 * one else holds the claim. Collecting the feeds takes a while; recording it
 * afterwards would leave every tick in between seeing a job that has not run and
 * starting another one.
 *
 * A claim that was cut off can be taken over. Without that it is a one-way door:
 * a restart leaves the row saying 'running' with nothing running, and the night
 * is lost without anybody being told.
 */
export async function claim(name: string, occurrence: string): Promise<boolean> {
  const { rows } = await query<{ name: string }>(
    `INSERT INTO scheduled_jobs (name, last_run_at, last_status, last_detail, goes, updated_at)
     VALUES ($1, now(), 'running', $2, 1, now())
     ON CONFLICT (name) DO UPDATE
       SET last_run_at = now(), last_status = 'running', last_detail = $2, updated_at = now(),
           goes = CASE WHEN scheduled_jobs.last_status = 'running' AND scheduled_jobs.last_detail = $2
                       THEN scheduled_jobs.goes + 1 ELSE 1 END
       WHERE scheduled_jobs.last_status IS DISTINCT FROM 'running'
          OR scheduled_jobs.updated_at < now() - make_interval(mins => $3)
     RETURNING name`,
    [name, `claimed ${occurrence}`, CUT_OFF_MINUTES],
  );
  return rows.length > 0;
}

/** What came of the feeds, leaving out what did not happen: "Feeds: 1 new, 2 already up to date". */
export function feedsInWords(outcomes: { status: 'imported' | 'unchanged' | 'missing' | 'failed' }[]): string {
  const said = (
    [
      ['imported', 'new'],
      ['unchanged', 'already up to date'],
      ['missing', 'not there yet'],
      ['failed', 'failed'],
    ] as const
  )
    .map(([status, words]) => [outcomes.filter((entry) => entry.status === status).length, words] as const)
    .filter(([count]) => count > 0)
    .map(([count, words]) => `${count} ${words}`);
  return `Feeds: ${said.join(', ')}`;
}

/** Collect feeds, then scan. Exported so Admin can trigger it by hand. */
export async function runNightlyJob(startedBy: string | null = null): Promise<{ feeds: string; scan: string }> {
  // Shown on Admin as they are, so written to be read there.
  const summary = { feeds: 'Feeds not collected', scan: 'No check started' };

  // Keep the index of our own product addresses fresh, so a check by
  // manufacturer reference tomorrow does not wait for it to be rebuilt.
  await ensureOwnIndex().catch((err) => {
    logger.warn('scheduler', `own-site index not refreshed: ${(err as Error).message}`);
  });

  // The check goes ahead whatever comes of the feeds. A stale catalogue is a much
  // smaller problem than a night with no competitor prices at all, and
  // yesterday's products are still broadly the right ones.
  try {
    const ingest = await ingestFeedsFromSource();
    summary.feeds = ingest.configured
      ? feedsInWords(ingest.outcomes)
      : 'Feeds not collected: the app has not been told where they are';
  } catch (err) {
    summary.feeds = `Feeds not collected: ${(err as Error).message}`;
  }

  const underWay = getActiveRunId();
  if (underWay !== null) {
    // Most likely one that a restart cut off and the app has picked up again.
    // It is doing what this job came to do, so it is not a failure.
    summary.scan = `Check #${underWay} was already running`;
    return summary;
  }
  const run = await startRun({ mode: 'both', trigger: 'scheduled', startedBy });
  summary.scan = `Check #${run.id} started`;

  return summary;
}

let timer: NodeJS.Timeout | null = null;

/** Whether tonight's job is being worked on here. */
let working = false;

export async function tick(): Promise<void> {
  try {
    if (working) {
      await query('UPDATE scheduled_jobs SET updated_at = now() WHERE name = $1', [NIGHTLY_JOB]);
      return;
    }
    const last = await lastRun(NIGHTLY_JOB);
    const check = isDue({
      now: new Date(),
      at: env.scheduleAt,
      timeZone: env.scheduleTimeZone,
      lastRunAt: last?.cutOff ? null : (last?.at ?? null),
      catchUpHours: env.scheduleCatchUpHours,
    });

    if (last?.cutOff && (!check.due || last.goes >= MOST_GOES)) {
      await recordRun(NIGHTLY_JOB, 'failed', 'The app restarted before this was finished. It runs again the next night.', 0);
      return;
    }
    if (!check.due) return;
    if (!(await claim(NIGHTLY_JOB, check.occurrence))) {
      logger.info('scheduler', 'another run is already in progress; standing down');
      return;
    }

    logger.info('scheduler', `starting the nightly job (${check.reason})`);
    const startedAt = Date.now();
    working = true;

    // Tonight has been claimed, so nothing else will do it: if the database goes
    // away meanwhile, wait for it.
    await waitingForDatabase(async () => {
      try {
        const summary = await runNightlyJob();
        await recordRun(
          NIGHTLY_JOB,
          'ok',
          `${summary.feeds}. ${summary.scan}.`,
          Date.now() - startedAt,
        );
        logger.info('scheduler', `nightly job started: ${summary.feeds}; ${summary.scan}`);
      } catch (err) {
        await recordRun(NIGHTLY_JOB, 'failed', (err as Error).message, Date.now() - startedAt);
        logger.error('scheduler', `nightly job failed: ${(err as Error).message}`, err);
      }
    }).finally(() => {
      working = false;
    });
  } catch (err) {
    // A tick must never throw: an unhandled rejection here would take the
    // whole process down and stop every future night as well as this one.
    logger.error('scheduler', `scheduler tick failed: ${(err as Error).message}`, err);
  }
}

export function startScheduler(): void {
  if (!env.scheduleEnabled) {
    logger.info('scheduler', 'disabled (set SCHEDULE_ENABLED=true to run nightly)');
    return;
  }
  if (timer) return;

  logger.info(
    'scheduler',
    `nightly job at ${env.scheduleAt} ${env.scheduleTimeZone}, catching up within ${env.scheduleCatchUpHours}h`,
  );

  // A minute is fine: the job runs once a day and the due check is cheap. The
  // timer is unref'd so it never holds the process open on shutdown.
  timer = setInterval(() => void tick(), 60_000);
  timer.unref();
  void tick();
}

export function stopScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

export interface SchedulerStatus {
  enabled: boolean;
  at: string;
  timeZone: string;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastDetail: string | null;
  lastDurationMs: number | null;
}

export async function schedulerStatus(): Promise<SchedulerStatus> {
  const { rows } = await query<{
    last_run_at: Date | null;
    last_status: string | null;
    last_detail: string | null;
    last_duration_ms: number | null;
  }>(
    'SELECT last_run_at, last_status, last_detail, last_duration_ms FROM scheduled_jobs WHERE name = $1',
    [NIGHTLY_JOB],
  );
  const row = rows[0];
  return {
    enabled: env.scheduleEnabled,
    at: env.scheduleAt,
    timeZone: env.scheduleTimeZone,
    lastRunAt: row?.last_run_at ? new Date(row.last_run_at).toISOString() : null,
    lastStatus: row?.last_status ?? null,
    lastDetail: row?.last_detail ?? null,
    lastDurationMs: row?.last_duration_ms ?? null,
  };
}
