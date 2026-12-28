import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import { databaseAvailability, databaseIsEmpty, needsDatabase, sayUnreachable } from './db/availability.js';
import { isSetUp } from './db/migrate.js';
import { HiddenCharacterError, NothingSavedError } from './db/pool.js';
import { DatabaseUnreachableError } from './db/unreachable.js';
import { logger } from './lib/logger.js';
import { TooBusyError } from './lib/passwords.js';
import { requireSignIn } from './middleware/auth.js';
import { permissions } from './middleware/permissions.js';
import { adminRouter } from './routes/admin.js';
import { alertsRouter } from './routes/alerts.js';
import { authRouter } from './routes/auth.js';
import { comparisonRouter } from './routes/comparison.js';
import { competitorsRouter } from './routes/competitors.js';
import { lookupRouter } from './routes/lookup.js';
import { matchesRouter } from './routes/matches.js';
import { peopleRouter } from './routes/people.js';
import { productsRouter } from './routes/products.js';
import { reportRouter } from './routes/report.js';
import { runsRouter } from './routes/runs.js';
import { PeopleError } from './services/people.js';

/**
 * The parts of the API for somebody who is signed in. Every one is behind the
 * same two checks below: who is asking, and whether they may.
 */
export const ROUTERS: Record<string, express.Router> = {
  '/admin': adminRouter,
  '/alerts': alertsRouter,
  '/comparison': comparisonRouter,
  '/competitors': competitorsRouter,
  '/lookup': lookupRouter,
  '/matches': matchesRouter,
  '/people': peopleRouter,
  '/products': productsRouter,
  '/report': reportRouter,
  '/runs': runsRouter,
};

/**
 * How long the health check waits for the database. Render counts a health check
 * that takes more than five seconds as failed, and a database that has gone can
 * leave a question unanswered for much longer than that.
 */
const HEALTH_MS = 3_000;

async function answersWithin(ms: number, work: Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const tooLate = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const answered = work.then(
    () => true,
    () => false,
  );
  try {
    return await Promise.race([answered, tooLate]);
  } finally {
    clearTimeout(timer);
  }
}

export function createApp(): express.Express {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    // No other website may show the app inside its own page, where somebody
    // could be tricked into pressing its buttons. And only our own script runs:
    // not one hidden in a link or a product's name.
    res.setHeader(
      'Content-Security-Policy',
      "script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.use('/api', (_req, res, next) => {
    // For the person who asked and nobody else. Without this, a copy of an Excel
    // download could be kept by the hosting company's servers, which hold on to
    // files by their name, and be given to somebody who is not signed in.
    res.setHeader('Cache-Control', 'private, no-cache');
    next();
  });
  app.use(cookieParser());

  /**
   * Whether the app is up. It says yes even when the database is not: Render
   * restarts an app whose health check fails, and shows its own error page
   * instead of ours, which is the one that says what to do.
   */
  app.get('/api/health', async (_req, res) => {
    const { state } = databaseAvailability();
    if (state === 'starting') {
      res.status(503).json({ status: 'starting' });
      return;
    }
    const connected =
      state === 'ready' &&
      (await answersWithin(
        HEALTH_MS,
        isSetUp(HEALTH_MS).then((ours) => {
          if (!ours) databaseIsEmpty();
        }),
      ));
    res.json({ status: connected ? 'ok' : 'degraded', database: connected ? 'connected' : 'unreachable' });
  });

  app.use('/api', needsDatabase);
  // Anybody at all can send something here, so it is kept short.
  app.use('/api/auth', express.json({ limit: '10kb' }), authRouter);

  // What is sent is not even read until it is known who is asking.
  app.use('/api', requireSignIn, permissions, express.json({ limit: '2mb' }));
  for (const [at, router] of Object.entries(ROUTERS)) app.use(`/api${at}`, router);
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'There is nothing at that address.' });
  });

  // Serve the built React app. In development Vite serves it on its own port and
  // proxies /api here, so this only matters for the single-service Render deploy.
  const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  app.use(express.static(webDist));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(webDist, 'index.html'), (err) => {
      if (err) res.status(404).json({ error: 'Frontend build not found. Run `npm run build` first.' });
    });
  });

  app.use((err: Error & { status?: number; type?: string }, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof PeopleError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof TooBusyError) {
      res.status(503).json({ error: err.message });
      return;
    }
    // A request that could not be read at all. Not logged: the error carries
    // what was sent, and that can be a password.
    if (err.type?.startsWith('entity.') || err.type === 'encoding.unsupported' || err.type === 'charset.unsupported') {
      res.status(err.status ?? 400).json({ error: 'That request could not be read.' });
      return;
    }
    if (err instanceof HiddenCharacterError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof NothingSavedError) {
      res.status(503).json({ error: err.message });
      return;
    }
    if (databaseAvailability().state === 'starting' && !res.headersSent) {
      // Cut off by the app being restarted. Not said as "starting", which means
      // that nothing had been done about it yet.
      res.status(503).json({ error: 'The app is restarting. Try again in a moment.', kind: 'app' });
      return;
    }
    logger.error('http', err.message, err);
    if (res.headersSent) return;
    if (err instanceof DatabaseUnreachableError) {
      // Until it is known who is asking, nothing is done for them, except under /api/auth.
      sayUnreachable(res, err.reason, req.who === undefined && !req.originalUrl.startsWith('/api/auth/'));
      return;
    }
    res.status(500).json({
      error: env.isProduction ? 'Something went wrong in the app. Try again in a moment.' : err.message,
    });
  });

  return app;
}
