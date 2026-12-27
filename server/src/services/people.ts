import crypto from 'node:crypto';
import type pg from 'pg';
import { env } from '../config/env.js';
import { query, withTransaction } from '../db/pool.js';
import { hashPassword, passwordIs, passwordProblem } from '../lib/passwords.js';

/**
 * Who may use the app.
 *
 * An Admin adds each person and passes them a one-time link; they choose their
 * own password with it. The app sends no email, and no Admin ever knows
 * anybody's password.
 */

export type Role = 'admin' | 'member';

export interface Person {
  id: number;
  name: string;
  email: string;
  isAdmin: boolean;
}

/** Somebody as the Admin page lists them. */
export interface ListedPerson extends Person {
  /** `waiting`: has a link they have not used yet. `link_ended`: it ran out before they did. */
  state: 'active' | 'waiting' | 'link_ended';
  linkExpiresAt: string | null;
  lastSeenAt: string | null;
}

/** Something a person can put right, with the words to tell them. */
export class PeopleError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'PeopleError';
    this.status = status;
  }
}

/** How long a link works for. Long enough for somebody who is on holiday when it is sent. */
export const LINK_DAYS = 7;

interface UserRow {
  id: number;
  email: string;
  display_name: string;
  role: Role;
  password_hash: string | null;
}

const COLUMNS = 'id, email, display_name, role, password_hash';

const asPerson = (row: UserRow): Person => ({
  id: Number(row.id),
  name: row.display_name,
  email: row.email,
  isAdmin: row.role === 'admin',
});

/** Only the hash of a link or a session is kept. They are random, so a quick hash is enough. */
export const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
export const newToken = () => crypto.randomBytes(32).toString('base64url');

/** The longest an email address can be. */
const MAX_EMAIL = 254;

/** As it is stored and compared. Empty when it is too long to be one. */
export function cleanEmail(value: unknown): string {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= MAX_EMAIL ? email : '';
}

function checkedEmail(value: unknown): string {
  const email = cleanEmail(value);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new PeopleError(400, 'That does not look like an email address.');
  }
  return email;
}

function checkedName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!name) throw new PeopleError(400, 'Type a name.');
  if (name.length > 80) throw new PeopleError(400, 'That name is too long.');
  return name;
}

/** A password somebody has chosen for themselves, once it is good enough to use. */
export function checkedPassword(value: unknown, person: { name: string; email: string }): string {
  const password = typeof value === 'string' ? value : '';
  const problem = passwordProblem(password, person);
  if (problem) throw new PeopleError(400, problem);
  if (env.appPassword && password === env.appPassword) {
    throw new PeopleError(400, 'That is the app password, which other people know. Choose one of your own.');
  }
  return password;
}

export async function personByEmail(email: string): Promise<{ person: Person; passwordHash: string | null } | null> {
  const { rows } = await query<UserRow>(`SELECT ${COLUMNS} FROM users WHERE email = $1`, [email]);
  return rows[0] ? { person: asPerson(rows[0]), passwordHash: rows[0].password_hash } : null;
}

export async function listPeople(): Promise<ListedPerson[]> {
  const { rows } = await query<UserRow & { link_expires_at: string | null; last_seen_at: string | null }>(
    `SELECT ${COLUMNS}, link_expires_at, last_seen_at
       FROM users ORDER BY role = 'admin' DESC, lower(display_name), id`,
  );
  return rows.map((row) => {
    const linkWorks = row.link_expires_at != null && new Date(row.link_expires_at).getTime() > Date.now();
    return {
      ...asPerson(row),
      state: row.password_hash ? 'active' : linkWorks ? 'waiting' : 'link_ended',
      linkExpiresAt: linkWorks ? row.link_expires_at : null,
      lastSeenAt: row.last_seen_at,
    };
  });
}

/* ---------- The first Admin ------------------------------------------------- */

/**
 * What the app password is good for now.
 *
 * `first`: nobody is an Admin yet, and it makes the first one. `again`: it has
 * been changed in the hosting settings since, which is the way back in for an
 * Admin who is locked out. `spent`: it is the one already used; people know it,
 * so it does nothing. `missing`: there is no Admin and no app password either,
 * so nobody can be let in until one is set.
 */
export type AppPassword = 'first' | 'again' | 'spent' | 'missing';

/** Comparing with the one used before is slow on purpose, and neither changes while the app runs. */
let compared: { hash: string; same: boolean } | null = null;

export async function appPasswordState(): Promise<AppPassword> {
  const { rows } = await query<{ admins: boolean; used: string | null }>(
    `SELECT EXISTS (SELECT 1 FROM users WHERE role = 'admin' AND password_hash IS NOT NULL) AS admins,
            (SELECT password_hash FROM app_password_used) AS used`,
  );
  const { admins, used } = rows[0]!;
  if (!env.appPassword) return admins ? 'spent' : 'missing';
  if (!admins) return 'first';
  // Written down whenever it makes an Admin, so this is never missing in practice.
  if (!used) return 'spent';
  if (compared?.hash !== used) compared = { hash: used, same: await passwordIs(env.appPassword, used) };
  return compared.same ? 'spent' : 'again';
}

/** Whether this is the app password. Takes as long whatever is wrong with it. */
export function isAppPassword(candidate: unknown): boolean {
  if (!env.appPassword || typeof candidate !== 'string') return false;
  const digest = (text: string) => crypto.createHash('sha256').update(text).digest();
  return crypto.timingSafeEqual(digest(candidate.trim()), digest(env.appPassword));
}

/**
 * Make an Admin with the app password: the first, or one who was locked out.
 * The caller has checked the app password itself.
 */
export async function makeAdminWithAppPassword(input: {
  name: unknown;
  email: unknown;
  password: unknown;
}): Promise<{ person: Person; wasFirst: boolean }> {
  const name = checkedName(input.name);
  const email = checkedEmail(input.email);
  const passwordHash = await hashPassword(checkedPassword(input.password, { name, email }));
  const usedHash = await hashPassword(env.appPassword!);

  return withTransaction(async (client) => {
    // Two people pressing the button together must not both get in with it.
    await client.query('LOCK TABLE app_password_used IN EXCLUSIVE MODE');
    const { rows: before } = await client.query<{ admins: number; used: string | null }>(
      `SELECT (SELECT count(*)::int FROM users WHERE role = 'admin' AND password_hash IS NOT NULL) AS admins,
              (SELECT password_hash FROM app_password_used) AS used`,
    );
    const { admins, used } = before[0]!;
    if (admins > 0 && (!used || (await passwordIs(env.appPassword!, used)))) {
      throw new PeopleError(403, 'The app password has already been used. Sign in with your email address.');
    }

    const { rows } = await client.query<UserRow>(
      `INSERT INTO users (email, display_name, role, password_hash)
       VALUES ($1, $2, 'admin', $3)
       ON CONFLICT (email) DO UPDATE
         SET display_name = EXCLUDED.display_name, role = 'admin',
             password_hash = EXCLUDED.password_hash, link_hash = NULL, link_expires_at = NULL
       RETURNING ${COLUMNS}`,
      [email, name, passwordHash],
    );
    const person = asPerson(rows[0]!);
    await client.query('DELETE FROM user_sessions WHERE user_id = $1', [person.id]);
    await client.query(
      `INSERT INTO app_password_used (password_hash) VALUES ($1)
       ON CONFLICT (only_row) DO UPDATE SET password_hash = EXCLUDED.password_hash, used_at = now()`,
      [usedHash],
    );
    return { person, wasFirst: admins === 0 };
  });
}

/* ---------- Adding people, and their links ---------------------------------- */

export interface Link {
  /** The secret part of the link. Shown once and never stored. */
  token: string;
  expiresAt: string;
}

async function makeLink(client: Pick<pg.PoolClient, 'query'>, userId: number): Promise<Link> {
  const token = newToken();
  const { rows } = await client.query<{ link_expires_at: string }>(
    `UPDATE users SET link_hash = $2, link_expires_at = now() + make_interval(days => $3)
      WHERE id = $1 RETURNING link_expires_at`,
    [userId, hashToken(token), LINK_DAYS],
  );
  return { token, expiresAt: rows[0]!.link_expires_at };
}

export async function addPerson(input: { name: unknown; email: unknown; isAdmin: unknown }): Promise<{ person: Person; link: Link }> {
  const name = checkedName(input.name);
  const email = checkedEmail(input.email);
  return withTransaction(async (client) => {
    const { rows } = await client.query<UserRow>(
      `INSERT INTO users (email, display_name, role) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO NOTHING RETURNING ${COLUMNS}`,
      [email, name, input.isAdmin === true ? 'admin' : 'member'],
    );
    if (!rows[0]) {
      throw new PeopleError(409, `${email} has already been added. For another link, press New link beside their name.`);
    }
    const person = asPerson(rows[0]);
    return { person, link: await makeLink(client, person.id) };
  });
}

/** A new link for somebody whose first one ran out, or who has forgotten their password. */
export async function newLinkFor(userId: number): Promise<{ person: Person; link: Link }> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<UserRow>(`SELECT ${COLUMNS} FROM users WHERE id = $1 FOR UPDATE`, [userId]);
    if (!rows[0]) throw new PeopleError(404, 'That person has already been removed.');
    return { person: asPerson(rows[0]), link: await makeLink(client, userId) };
  });
}

const LINK_ENDED = 'This link has been used or has run out. Ask whoever sent it for a new one.';

async function rowForLink(token: unknown): Promise<UserRow> {
  const { rows } = await query<UserRow>(
    `SELECT ${COLUMNS} FROM users WHERE link_hash = $1 AND link_expires_at > now()`,
    [hashToken(typeof token === 'string' ? token : '')],
  );
  if (!rows[0]) throw new PeopleError(404, LINK_ENDED);
  return rows[0];
}

/** Whose link this is, for the page to greet them. Looking does not use it up. */
export async function whoseLink(token: unknown): Promise<{ name: string; email: string; hasPassword: boolean }> {
  const row = await rowForLink(token);
  return { name: row.display_name, email: row.email, hasPassword: row.password_hash != null };
}

/** Choose a password with a link, which then stops working. Signs them out anywhere they were signed in. */
export async function acceptLink(token: unknown, password: unknown): Promise<{ person: Person; isNew: boolean }> {
  const row = await rowForLink(token);
  const chosen = checkedPassword(password, { name: row.display_name, email: row.email });
  const passwordHash = await hashPassword(chosen);
  return withTransaction(async (client) => {
    // Asked for again by its hash: it may have been used, or replaced, meanwhile.
    const { rows } = await client.query<UserRow>(
      `UPDATE users SET password_hash = $2, link_hash = NULL, link_expires_at = NULL
        WHERE link_hash = $1 AND link_expires_at > now() RETURNING ${COLUMNS}`,
      [hashToken(token as string), passwordHash],
    );
    if (!rows[0]) throw new PeopleError(404, LINK_ENDED);
    await client.query('DELETE FROM user_sessions WHERE user_id = $1', [rows[0].id]);
    return { person: asPerson(rows[0]), isNew: row.password_hash == null };
  });
}

/* ---------- Changing and removing people ------------------------------------ */

/**
 * Do something to somebody else, as an Admin.
 *
 * Nobody can do it to themselves, so there is always an Admin left: the one who
 * did it. The Admins are locked first, or two of them removing each other at
 * the same moment would leave none.
 */
async function asAdmin<T>(
  actingId: number,
  userId: number,
  toThemselves: string,
  work: (client: pg.PoolClient, target: UserRow) => Promise<T>,
): Promise<T> {
  if (actingId === userId) throw new PeopleError(400, toThemselves);
  return withTransaction(async (client) => {
    const { rows: admins } = await client.query<{ id: number }>(
      `SELECT id FROM users WHERE role = 'admin' ORDER BY id FOR UPDATE`,
    );
    if (!admins.some((row) => Number(row.id) === actingId)) {
      throw new PeopleError(403, 'You are no longer an Admin.');
    }
    const { rows } = await client.query<UserRow>(`SELECT ${COLUMNS} FROM users WHERE id = $1 FOR UPDATE`, [userId]);
    if (!rows[0]) throw new PeopleError(404, 'That person has already been removed.');
    return work(client, rows[0]);
  });
}

export async function setAdmin(actingId: number, userId: number, isAdmin: boolean): Promise<Person> {
  return asAdmin(actingId, userId, 'You cannot change what you can do yourself. Ask another Admin.', async (client) => {
    const { rows } = await client.query<UserRow>(
      `UPDATE users SET role = $2 WHERE id = $1 RETURNING ${COLUMNS}`,
      [userId, isAdmin ? 'admin' : 'member'],
    );
    return asPerson(rows[0]!);
  });
}

/** They are signed out everywhere at once: their sessions go with them. */
export async function removePerson(actingId: number, userId: number): Promise<Person> {
  return asAdmin(actingId, userId, 'You cannot remove yourself. Ask another Admin.', async (client, target) => {
    await client.query('DELETE FROM users WHERE id = $1', [userId]);
    return asPerson(target);
  });
}

/**
 * Change your own password, to one that `checkedPassword` has passed. Signs you
 * out everywhere except where you are.
 */
export async function changePassword(
  person: Person,
  current: unknown,
  next: string,
  keepSession: string,
): Promise<void> {
  const { rows } = await query<UserRow>(`SELECT ${COLUMNS} FROM users WHERE id = $1`, [person.id]);
  if (!(await passwordIs(typeof current === 'string' ? current : '', rows[0]?.password_hash ?? null))) {
    throw new PeopleError(400, 'Your current password is not right.');
  }
  const passwordHash = await hashPassword(next);
  await withTransaction(async (client) => {
    await client.query('UPDATE users SET password_hash = $2, link_hash = NULL, link_expires_at = NULL WHERE id = $1', [
      person.id,
      passwordHash,
    ]);
    await client.query('DELETE FROM user_sessions WHERE user_id = $1 AND token_hash <> $2', [
      person.id,
      hashToken(keepSession),
    ]);
  });
}
