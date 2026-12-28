import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { DatabaseUnreachableError, whyUnreachable } from './unreachable.js';

const { Pool, types } = pg;

// NUMERIC comes back as a string by default (arbitrary precision). Prices in this
// app are money with 2dp and always well inside IEEE-754 exact range, so parsing
// to number here keeps the API JSON clean.
types.setTypeParser(types.builtins.NUMERIC, (value: string) => Number.parseFloat(value));
types.setTypeParser(types.builtins.INT8, (value: string) => Number.parseInt(value, 10));

let pool: pg.Pool | null = null;

/**
 * How long a question may take before it is taken that no answer is coming.
 *
 * A database can stop answering without hanging up, and a question with no time
 * limit waits for it for ever, holding on to one of the app's ten connections.
 * One such spell left the app cut off from a database that was working again.
 * The slowest question a page asks took half a second with 20,000 products and
 * 960,000 prices held, on a machine perhaps twenty times quicker than the free
 * plan.
 */
const PAGE_MS = 60_000;
/** For work in the background, and for anything that clears out whole tables. */
export const LONG_MS = 10 * 60_000;
/** For what takes no time at all, so that silence means it is not there. */
const LOOK_MS = 10_000;

/** A question with its own time limit. The library allows for one, and its types do not say so. */
const within = (query_timeout: number, text: string, values?: unknown[]) => ({ text, values, query_timeout });

export function getPool(): pg.Pool {
  if (pool) return pool;

  const connectionString = env.databaseUrl;
  // Hosted Postgres providers (Neon, Supabase, Render) terminate TLS with certs
  // that aren't in Node's default trust store, so verification is relaxed unless
  // the connection string explicitly asks for full verification.
  const wantsStrictSsl = /sslmode=verify-(ca|full)/.test(connectionString);
  const disableSsl = /sslmode=disable/.test(connectionString);

  pool = new Pool({
    connectionString,
    ssl: disableSsl ? false : { rejectUnauthorized: wantsStrictSsl },
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    query_timeout: LONG_MS,
    // A connection whose other end has vanished is noticed in under half a minute,
    // where the system's own settings take two hours.
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    onConnect: async (client) => {
      // PostgreSQL compiles a query it expects to be long before running it. Ours
      // take half a second at most, and the compiling took three or four. And a
      // save that this app was cut off in the middle of is undone, rather than
      // left holding up the next one.
      await client.query(within(LOOK_MS, "SET jit = off; SET idle_in_transaction_session_timeout = '5min'"));
      // Stop working on a question nobody is waiting for any more. Not every database can.
      await client.query(within(LOOK_MS, "SET client_connection_check_interval = '10s'")).catch((err) => {
        if (whyUnreachable(err)) throw err;
      });
    },
  });

  pool.on('error', (err) => {
    console.error('[db] idle client error', err);
  });

  return pool;
}

/** Something typed, pasted or uploaded has a character in it that the database cannot hold. */
export class HiddenCharacterError extends Error {
  constructor(cause: unknown) {
    super("There's a hidden character in that, which can't be kept. If you pasted it, type it instead.", { cause });
    this.name = 'HiddenCharacterError';
  }
}

/** The database's own codes for one. */
const HIDDEN_CHARACTER = new Set(['22021', '22P05']);

/** The database can be read and will not be changed, which some hosts do to one that has run out of room. */
export class NothingSavedError extends Error {
  constructor(cause: unknown) {
    super("The database isn't taking any changes, so nothing can be saved. It may have run out of room.", { cause });
    this.name = 'NothingSavedError';
  }
}

/** The database's own codes for that: it may only be read, and its disk is full. */
const NOTHING_SAVED = new Set(['25006', '53100']);

/** Put into words what is not a mistake of ours: the database is away, or cannot hold what it was given. */
function inWords(err: unknown): unknown {
  const reason = whyUnreachable(err);
  if (reason) return new DatabaseUnreachableError(reason, err);
  const code = (err as { code?: string } | null)?.code ?? '';
  if (HIDDEN_CHARACTER.has(code)) return new HiddenCharacterError(err);
  if (NOTHING_SAVED.has(code)) return new NothingSavedError(err);
  return err;
}

async function reaching<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    throw inWords(err);
  }
}

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
  withinMs = patient.getStore() ? LONG_MS : PAGE_MS,
): Promise<pg.QueryResult<T>> {
  return askingAgain(() => reaching(getPool().query<T>(within(withinMs, text, params))));
}

/** Set inside work that would rather wait for the database than fail: how often to look for it. */
const patient = new AsyncLocalStorage<{ lookEveryMs: number }>();

/**
 * Do something in the background that waits for the database if it goes away.
 *
 * A check takes hours, and a hosted database is restarted now and then. Anything
 * asked of it inside `work` is asked again once it answers, so the work carries
 * on from where it was. Not for a page somebody is waiting on: that says what is
 * wrong straight away.
 */
export function waitingForDatabase<T>(work: () => Promise<T>, lookEveryMs = 5_000): Promise<T> {
  return patient.run({ lookEveryMs }, work);
}

/**
 * The database answers in between, so after this many it is not the database
 * but something about what it is being asked.
 */
const MOST_GOES = 5;

/**
 * Ask the database for something, and inside `waitingForDatabase` ask again if it
 * went away meanwhile. What was asked may have been done just before the
 * connection was lost, so it has to be something that can be done twice.
 */
export async function askingAgain<T>(ask: () => Promise<T>): Promise<T> {
  for (let go = 1; ; go += 1) {
    try {
      return await ask();
    } catch (err) {
      const waiting = patient.getStore();
      if (!(err instanceof DatabaseUnreachableError) || !waiting || go >= MOST_GOES) throw err;
      await untilItAnswers(err, waiting.lookEveryMs);
    }
  }
}

/** One look for everything that is waiting, however much of it there is. */
let looking: Promise<void> | null = null;

function untilItAnswers(because: DatabaseUnreachableError, lookEveryMs: number): Promise<void> {
  looking ??= (async () => {
    logger.warn('db', `${because.message} What is running in the background waits until it can.`);
    for (let back = false; !back; ) {
      await new Promise((resolve) => setTimeout(resolve, lookEveryMs).unref());
      back = await getPool()
        .query(within(LOOK_MS, 'SELECT 1'))
        .then(
          () => true,
          () => false,
        );
    }
    logger.info('db', 'the database can be reached again; carrying on');
  })().finally(() => {
    looking = null;
  });
  return looking;
}

export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await reaching(getPool().connect());
  // The pool stops listening for a lost connection once it has handed one out.
  // With nobody listening, losing it here would stop the whole app.
  let lost: Error | null = null;
  const onLost = (err: Error) => {
    lost ??= err;
  };
  client.on('error', onLost);
  try {
    await client.query(within(LOOK_MS, 'BEGIN'));
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    // A connection that has gone quiet is given up as well: it may still be busy
    // with what it was asked. The database undoes it by itself once it is closed.
    if (whyUnreachable(err)) onLost(err as Error);
    if (!lost) await client.query(within(LOOK_MS, 'ROLLBACK')).catch(onLost);
    if (lost) throw new DatabaseUnreachableError(whyUnreachable(lost) ?? 'It closed the connection.', lost);
    throw inWords(err);
  } finally {
    client.removeListener('error', onLost);
    client.release(lost ?? undefined);
  }
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
