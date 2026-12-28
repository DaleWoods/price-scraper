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
    // PostgreSQL compiles a query it expects to be long before running it. Ours
    // take half a second at most, and the compiling took three or four.
    onConnect: async (client) => {
      await client.query('SET jit = off');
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

/** Put into words what is not a mistake of ours: the database is away, or cannot hold what it was given. */
function inWords(err: unknown): unknown {
  const reason = whyUnreachable(err);
  if (reason) return new DatabaseUnreachableError(reason, err);
  if (HIDDEN_CHARACTER.has((err as { code?: string } | null)?.code ?? '')) return new HiddenCharacterError(err);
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
): Promise<pg.QueryResult<T>> {
  return askingAgain(() => reaching(getPool().query<T>(text, params)));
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
        .query('SELECT 1')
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
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    // The database undoes it by itself when the connection has gone.
    if (!lost) await client.query('ROLLBACK').catch(onLost);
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
