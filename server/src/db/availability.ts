import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { query } from './pool.js';
import { DatabaseUnreachableError } from './unreachable.js';

/**
 * Whether the database can be reached.
 *
 * A free database from Render stops working 30 days after it was made and is
 * deleted two weeks later. The app used to stop with it: Render's own error
 * page was all anybody saw, and it says nothing about why. Now the app stays up,
 * says what is wrong and what to do about it, and carries on by itself as soon
 * as it can reach one.
 */
export type Availability =
  | { state: 'starting' }
  | { state: 'ready' }
  | { state: 'unreachable'; reason: string };

let current: Availability = { state: 'starting' };

export const databaseAvailability = (): Availability => current;

/** Called once the tables are there: until then every page would be an error. */
export function databaseIsReady(): void {
  current = { state: 'ready' };
}

/** Called when the app has been told to stop. Nothing more is begun: whoever asks is told to wait for the next copy of it. */
export function appIsStopping(): void {
  current = { state: 'starting' };
}

let setUpAgain: () => void = () => undefined;

/** What to do if the database turns out to be a new, empty one. */
export function ifEmptied(setUp: () => void): void {
  setUpAgain = setUp;
}

/** Called when the database answers and has none of our tables, so every page would be an error. */
export function databaseIsEmpty(): void {
  if (current.state !== 'ready') return;
  logger.warn('db', 'the database is an empty one; setting it up from nothing');
  current = { state: 'starting' };
  setUpAgain();
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms).unref());

/** Wait until the database answers, for as long as that takes. */
export async function reachDatabase(everyMs = 10_000): Promise<void> {
  for (;;) {
    try {
      await query('SELECT 1');
      if (current.state === 'unreachable') logger.info('db', 'the database can be reached again');
      return;
    } catch (err) {
      const reason = !env.hasDatabaseUrl
        ? 'The app has not been given the address of one.'
        : err instanceof DatabaseUnreachableError
          ? err.reason
          : 'It did not let the app in.';
      // Said once, not every ten seconds for as long as nobody has noticed.
      if (current.state !== 'unreachable' || current.reason !== reason) {
        const cause = err instanceof DatabaseUnreachableError ? (err.cause as Error) : (err as Error);
        logger.error('db', `cannot reach the database: ${cause.message}`);
      }
      current = { state: 'unreachable', reason };
      await wait(everyMs);
    }
  }
}

/** Answer for the database until it can: every page asks something of it. */
export function needsDatabase(_req: Request, res: Response, next: NextFunction): void {
  if (current.state === 'ready') next();
  else if (current.state === 'unreachable') sayUnreachable(res, current.reason, true);
  else res.status(503).json({ error: 'The app is starting up. This takes a few seconds.', kind: 'starting' });
}

/** `nothingDone`: whoever asked was turned away before anything was done about it. */
export function sayUnreachable(res: Response, reason: string, nothingDone: boolean): void {
  res.status(503).json({ error: `The app cannot reach its database. ${reason}`, kind: 'database', reason, nothingDone });
}
