import { query } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { hashToken, newToken, type Person } from './people.js';

/** Signed in until two weeks have gone by without opening the app. */
export const SESSION_DAYS = 14;

/** Start a session. The token goes in the browser's cookie; only its hash is kept here. */
export async function startSession(userId: number): Promise<string> {
  const token = newToken();
  await query('DELETE FROM user_sessions WHERE expires_at < now()');
  await query(
    `INSERT INTO user_sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(days => $3))`,
    [hashToken(token), userId, SESSION_DAYS],
  );
  await query('UPDATE users SET last_seen_at = now() WHERE id = $1', [userId]);
  return token;
}

/**
 * Whose session this is, or null when it has run out or they have been removed.
 *
 * Asked on every request, so that removing somebody, or taking Admin away from
 * them, works from the next thing they press. `renewed` is set about once an
 * hour, when the two weeks start again and the cookie has to be given out again.
 */
export async function whoseSession(token: unknown): Promise<{ person: Person; renewed: boolean } | null> {
  if (typeof token !== 'string' || token === '') return null;
  const hash = hashToken(token);
  const { rows } = await query<{ id: number; display_name: string; email: string; role: string; due: boolean }>(
    `SELECT u.id, u.display_name, u.email, u.role,
            s.expires_at < now() + make_interval(days => $2) - interval '1 hour' AS due
       FROM user_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hash, SESSION_DAYS],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    person: { id: Number(row.id), name: row.display_name, email: row.email, isAdmin: row.role === 'admin' },
    renewed: row.due && (await renew(hash, row.id)),
  };
}

/** Start the two weeks again. If that cannot be written down, they are still who they are. */
async function renew(hash: string, userId: number): Promise<boolean> {
  try {
    await query('UPDATE user_sessions SET expires_at = now() + make_interval(days => $2) WHERE token_hash = $1', [
      hash,
      SESSION_DAYS,
    ]);
    await query('UPDATE users SET last_seen_at = now() WHERE id = $1', [userId]);
    return true;
  } catch (err) {
    logger.warn('sessions', `could not renew a session: ${(err as Error).message}`);
    return false;
  }
}

export async function endSession(token: unknown): Promise<void> {
  if (typeof token !== 'string' || token === '') return;
  await query('DELETE FROM user_sessions WHERE token_hash = $1', [hashToken(token)]);
}
