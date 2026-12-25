import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import { closePool, query } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { startScheduler, stopScheduler } from './scheduler.js';
import { logger } from './lib/logger.js';
import { authEnabled, requireAuth } from './middleware/auth.js';
import { adminRouter } from './routes/admin.js';
import { alertsRouter } from './routes/alerts.js';
import { reportRouter } from './routes/report.js';
import { authRouter } from './routes/auth.js';
import { comparisonRouter } from './routes/comparison.js';
import { competitorsRouter } from './routes/competitors.js';
import { matchesRouter } from './routes/matches.js';
import { productsRouter } from './routes/products.js';
import { runsRouter } from './routes/runs.js';
import { lookupRouter } from './routes/lookup.js';
import { closeBrowser, warnIfBrowsersPathMisconfigured } from './scraping/browser.js';
import { syncCompetitorsToDatabase } from './scraping/competitorRegistry.js';
import { fetchMissingLogos } from './competitors/logos.js';
import { markInterruptedRuns, resumeInterruptedCheck } from './scraping/runner.js';
import { capacity, heapLimitMb } from './lib/capacity.js';
import { resumeBatches } from './services/lookupBatch.js';

const app = express();

app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());

app.get('/api/health', async (_req: Request, res: Response) => {
  try {
    await query('SELECT 1');
    res.json({ status: 'ok', database: 'connected', authEnabled: authEnabled() });
  } catch (err) {
    res.status(503).json({ status: 'degraded', database: 'unreachable', error: (err as Error).message });
  }
});

app.use('/api/auth', authRouter);

app.use('/api/products', requireAuth, productsRouter);
app.use('/api/competitors', requireAuth, competitorsRouter);
app.use('/api/matches', requireAuth, matchesRouter);
app.use('/api/comparison', requireAuth, comparisonRouter);
app.use('/api/runs', requireAuth, runsRouter);
app.use('/api/lookup', requireAuth, lookupRouter);
app.use('/api/admin', requireAuth, adminRouter);
app.use('/api/alerts', requireAuth, alertsRouter);
app.use('/api/report', requireAuth, reportRouter);

// Serve the built React app. In development Vite serves it on its own port and
// proxies /api here, so this only matters for the single-service Render deploy.
const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
app.use(express.static(webDist));
app.get(/^(?!\/api\/).*/, (_req: Request, res: Response) => {
  res.sendFile(path.join(webDist, 'index.html'), (err) => {
    if (err) res.status(404).json({ error: 'Frontend build not found. Run `npm run build` first.' });
  });
});

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  logger.error('http', err.message, err);
  if (res.headersSent) return;
  res.status(500).json({
    error: env.isProduction ? 'Internal server error' : err.message,
  });
});

async function start(): Promise<void> {
  // Migrating on boot keeps the Render deploy to a single service with no
  // separate release step; it is a no-op once the schema is current.
  await runMigrations();
  await syncCompetitorsToDatabase();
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
  // Runs and lists cut off by the last restart: the runs are marked stopped,
  // and lists are picked up again rather than left waiting for ever.
  const interrupted = await markInterruptedRuns();
  if (interrupted > 0) logger.warn('server', `${interrupted} run(s) were cut off by the last restart`);
  void resumeBatches().catch((err) => logger.warn('lookup', `could not resume lists: ${(err as Error).message}`));
  // Logos for any competitor without one, in the background: a slow or
  // refusing site must not hold up the app starting.
  void fetchMissingLogos().catch((err) => logger.warn('logos', `logo fetch failed: ${(err as Error).message}`));

  const server = app.listen(env.port, () => {
    logger.info('server', `listening on port ${env.port} (${env.nodeEnv})`);
    if (!authEnabled()) {
      logger.warn('server', 'APP_PASSWORD is not set — the app is running without a login gate.');
    }
    warnIfBrowsersPathMisconfigured();
    // Started only once the port is bound: a scan that begins before the
    // health check can answer makes the platform think the deploy failed.
    startScheduler();
    // A check of every product that the restart cut off carries on by itself.
    // Not straight away: on the free plan the app has usually just been woken
    // by somebody opening a page, and they should get it first.
    setTimeout(() => {
      void resumeInterruptedCheck().catch((err) =>
        logger.warn('runner', `could not carry on with the interrupted check: ${(err as Error).message}`),
      );
    }, 45_000).unref();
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
}

start().catch((err) => {
  logger.error('server', `failed to start: ${(err as Error).message}`, err);
  process.exit(1);
});

export { app };
