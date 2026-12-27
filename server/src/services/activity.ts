import type { Request } from 'express';
import { query } from '../db/pool.js';
import { logger } from '../lib/logger.js';

/** Who did it, as it is written beside a check, or null when nobody signs in here. */
export function nameOf(req: Request): string | null {
  return req.who && req.who !== 'anyone' ? req.who.name : null;
}

/**
 * Write down who changed, deleted or started something, for the Admin page.
 *
 * Kept for a year. It never gets in the way of the thing itself: by the time
 * this is called it has been done, and saying it failed would be wrong.
 */
export async function record(req: Request, what: string): Promise<void> {
  if (!req.who || req.who === 'anyone') return;
  await recordFor(req.who, what);
}

export async function recordFor(person: { id: number; name: string }, what: string): Promise<void> {
  try {
    await query(`DELETE FROM activity WHERE happened_at < now() - interval '1 year'`);
    // Looked up rather than given: they may have been removed a moment ago.
    await query(
      `INSERT INTO activity (user_id, user_name, what)
       VALUES ((SELECT id FROM users WHERE id = $1), $2, $3)`,
      [person.id, person.name, what.slice(0, 500)],
    );
  } catch (err) {
    logger.warn('activity', `could not write down "${what}": ${(err as Error).message}`);
  }
}

export interface ActivityLine {
  id: number;
  happenedAt: string;
  name: string;
  what: string;
}

export async function recentActivity(limit = 50): Promise<ActivityLine[]> {
  const { rows } = await query<{ id: number; happened_at: string; user_name: string; what: string }>(
    'SELECT id, happened_at, user_name, what FROM activity ORDER BY happened_at DESC, id DESC LIMIT $1',
    [limit],
  );
  return rows.map((row) => ({ id: Number(row.id), happenedAt: row.happened_at, name: row.user_name, what: row.what }));
}
