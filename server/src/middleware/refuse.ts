import type { NextFunction, Response } from 'express';
import { databaseAvailability } from '../db/availability.js';
import { HiddenCharacterError, NothingSavedError } from '../db/pool.js';
import { DatabaseUnreachableError } from '../db/unreachable.js';

/**
 * Answer whoever pressed a button that it did not work, in the words of the
 * reason, which was written for them.
 *
 * What is wrong with the database or the app itself is said in one place for
 * every page, the error handler in app.ts. A page has to be able to tell those
 * apart: what was asked may have been done before the answer was lost.
 */
export function refuse(err: unknown, res: Response, next: NextFunction, status = 400): void {
  const notTheirs =
    databaseAvailability().state !== 'ready' ||
    err instanceof DatabaseUnreachableError ||
    err instanceof NothingSavedError ||
    err instanceof HiddenCharacterError;
  if (notTheirs) next(err);
  else res.status(status).json({ error: (err as Error).message });
}
