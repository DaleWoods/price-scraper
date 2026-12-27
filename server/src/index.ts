import { createApp } from './app.js';
import { fetchMissingLogos } from './competitors/logos.js';
import { env } from './config/env.js';
import { databaseIsReady, reachDatabase } from './db/availability.js';
import { runMigrations } from './db/migrate.js';
import { closePool, waitingForDatabase } from './db/pool.js';
import { capacity, heapLimitMb } from './lib/capacity.js';
import { logger } from './lib/logger.js';
import { signInNeeded } from './middleware/auth.js';
import { startScheduler, stopScheduler } from './scheduler.js';
import { closeBrowser, warnIfBrowsersPathMisconfigured } from './scraping/browser.js';
import { syncCompetitorsToDatabase } from './scraping/competitorRegistry.js';
import { markInterruptedRuns, resumeInterruptedCheck } from './scraping/runner.js';
import { resumeBatches } from './services/lookupBatch.js';
import { appPasswordState } from './services/people.js';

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
    server.close();
    await closeBrowser();
    await closePool();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await reachDatabase();
  // Migrating on boot keeps the Render deploy to a single service with no
  // separate release step; it is a no-op once the schema is current. If one
  // fails the app stops here, so that Render keeps the version before it.
  await runMigrations();
  await syncCompetitorsToDatabase();
  // Runs and lists cut off by the last restart: the runs are marked stopped, and
  // lists are picked up again rather than left waiting for ever. Before anybody
  // is let in, or one started a moment earlier would be taken for one of them.
  const interrupted = await markInterruptedRuns();
  if (interrupted > 0) logger.warn('server', `${interrupted} run(s) were cut off by the last restart`);
  await resumeBatches().catch((err) => logger.warn('lookup', `could not resume lists: ${(err as Error).message}`));
  databaseIsReady();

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
  if (!(await signInNeeded())) {
    logger.warn('server', 'APP_PASSWORD is not set: nobody has to sign in, and everybody can do everything.');
  } else if ((await appPasswordState()) === 'missing') {
    logger.warn('server', 'nobody can sign in: there is no Admin yet, and no APP_PASSWORD to make the first one with');
  }
  // Logos for any competitor we watch that has none, in the background: a slow
  // or refusing site must not hold up the app starting. A retailer that is
  // switched off is not asked for anything, not even its logo.
  void fetchMissingLogos().catch((err) => logger.warn('logos', `logo fetch failed: ${(err as Error).message}`));

  warnIfBrowsersPathMisconfigured();
  // Started only once the health check can answer: a scan that begins before
  // it makes the platform think the deploy failed.
  startScheduler();
  // A check of every product that the restart cut off carries on by itself.
  // Not straight away: on the free plan the app has usually just been woken
  // by somebody opening a page, and they should get it first.
  setTimeout(() => {
    void waitingForDatabase(resumeInterruptedCheck).catch((err) =>
      logger.warn('runner', `could not carry on with the interrupted check: ${(err as Error).message}`),
    );
  }, 45_000).unref();
}

start().catch((err) => {
  logger.error('server', `failed to start: ${(err as Error).message}`, err);
  process.exit(1);
});
