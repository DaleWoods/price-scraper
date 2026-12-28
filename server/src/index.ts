import { createApp } from './app.js';
import { fetchMissingLogos } from './competitors/logos.js';
import { env } from './config/env.js';
import { appIsStopping, databaseIsReady, ifEmptied, reachDatabase } from './db/availability.js';
import { runMigrations } from './db/migrate.js';
import { askingAgain, closePool, NothingSavedError, waitingForDatabase } from './db/pool.js';
import { capacity, heapLimitMb } from './lib/capacity.js';
import { logger } from './lib/logger.js';
import { signInNeeded } from './middleware/auth.js';
import { startScheduler, stopScheduler } from './scheduler.js';
import { closeBrowser, warnIfBrowsersPathMisconfigured } from './scraping/browser.js';
import { syncCompetitorsToDatabase } from './scraping/competitorRegistry.js';
import { closeLeftOverRuns, markInterruptedRuns, resumeInterruptedCheck } from './scraping/runner.js';
import { closeLeftOverLists, resumeBatches } from './services/lookupBatch.js';
import { appPasswordState } from './services/people.js';

/** Wait for some work, and no longer than this. */
const atMost = (ms: number, work: Promise<unknown>) =>
  Promise.race([work, new Promise((resolve) => setTimeout(resolve, ms))]);

/** Get the database ready for the app, and deal with what the last restart cut off. */
async function setUp(): Promise<void> {
  // Migrating on boot keeps the Render deploy to a single service with no
  // separate release step; it is a no-op once the schema is current. If one
  // fails the app stops here, so that Render keeps the version before it. The
  // database going away in the middle of one is not that: it is begun again.
  await askingAgain(runMigrations);
  try {
    await syncCompetitorsToDatabase();
    // Runs and lists cut off by the last restart: the runs are marked stopped, and
    // lists are picked up again rather than left waiting for ever. Before anybody
    // is let in, or one started a moment earlier would be taken for one of them.
    const interrupted = await markInterruptedRuns();
    if (interrupted > 0) logger.warn('server', `${interrupted} run(s) were cut off by the last restart`);
    await resumeBatches().catch((err) => logger.warn('lookup', `could not resume lists: ${(err as Error).message}`));
  } catch (err) {
    // What it holds can still be looked at, which beats an app that will not start.
    if (!(err instanceof NothingSavedError)) throw err;
    logger.error('db', err.message);
  }
}

/** Say so in the log when nobody has to sign in, or when nobody can. */
async function sayWhoCanGetIn(): Promise<void> {
  if (!(await signInNeeded())) {
    logger.warn('server', 'APP_PASSWORD is not set: nobody has to sign in, and everybody can do everything.');
  } else if ((await appPasswordState()) === 'missing') {
    logger.warn('server', 'nobody can sign in: there is no Admin yet, and no APP_PASSWORD to make the first one with');
  }
}

async function start(): Promise<void> {
  const app = createApp();
  // Listening comes first, so that there is a page to say so if the database
  // cannot be reached. Until it has been, the health check says "starting" and
  // Render sends nobody here.
  const server = app.listen(env.port, () => {
    logger.info('server', `listening on port ${env.port} (${env.nodeEnv})`);
  });

  const shutdown = async (signal: string): Promise<void> => {
    logger.info('server', `${signal} received, shutting down`);
    stopScheduler();
    // What is being answered gets a few seconds to finish, and nothing new is
    // begun. Neither wait may be for ever: a question can hang.
    appIsStopping();
    await atMost(5_000, new Promise((resolve) => server.close(resolve)));
    await atMost(5_000, Promise.allSettled([closeBrowser(), closePool()]));
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  const getReady = async (): Promise<void> => {
    await reachDatabase();
    await waitingForDatabase(setUp);
    databaseIsReady();
  };
  ifEmptied(() => void getReady().catch(cannotStart));
  await getReady();

  // The heap limit is logged because it is the difference between Node tidying
  // up in time and the server being killed for running out: started through
  // server/start.sh it is well under the server's memory, and a figure at or
  // above it means Node has not been told how small the server is.
  logger.info(
    'server',
    `memory ${capacity.memoryMb} MB (Node heap limit ${heapLimitMb()} MB): reading ` +
      `${capacity.competitorsAtOnce} competitor(s) at once, ` +
      `${capacity.pagesPerSite} page(s) each, ${capacity.browserPages} browser page(s)`,
  );
  // Only for the log, so losing the database at this moment must not stop the app.
  void waitingForDatabase(sayWhoCanGetIn).catch((err) =>
    logger.warn('server', `could not look up who can sign in: ${(err as Error).message}`),
  );
  // Logos for any competitor we watch that has none, in the background: a slow
  // or refusing site must not hold up the app starting. A retailer that is
  // switched off is not asked for anything, not even its logo.
  void fetchMissingLogos().catch((err) => logger.warn('logos', `logo fetch failed: ${(err as Error).message}`));

  warnIfBrowsersPathMisconfigured();
  // Started only once the health check can answer: a scan that begins before
  // it makes the platform think the deploy failed.
  startScheduler();
  setInterval(() => {
    // The database being away is said elsewhere, and this is tried again.
    void closeLeftOverRuns()
      .then(closeLeftOverLists)
      .catch(() => undefined);
  }, 2 * 60_000).unref();
  // A check of every product that the restart cut off carries on by itself.
  // Not straight away: on the free plan the app has usually just been woken
  // by somebody opening a page, and they should get it first.
  setTimeout(() => {
    void waitingForDatabase(resumeInterruptedCheck).catch((err) =>
      logger.warn('runner', `could not carry on with the interrupted check: ${(err as Error).message}`),
    );
  }, 45_000).unref();
}

function cannotStart(err: unknown): void {
  logger.error('server', `failed to start: ${(err as Error).message}`, err);
  process.exit(1);
}

start().catch(cannotStart);
