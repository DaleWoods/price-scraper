import { ApiError, type ScrapeRun, type SessionInfo } from './api';

/**
 * Whether to show what only an Admin can do.
 *
 * This only decides what is on the screen. The server checks every request for
 * itself, so nothing is protected by being left off it.
 */
export function isAdmin(session: SessionInfo | null): boolean {
  return session != null && (session.state === 'open' || session.person?.isAdmin === true);
}

/** Where a one-time link leads. */
export const WELCOME = '/welcome';

/**
 * The address to send somebody so that they can choose a password.
 *
 * The secret part comes after a "#", which a browser never sends anywhere: it
 * is not in the hosting company's logs, nor used up by a mail system that opens
 * every link to check it.
 */
export function linkFor(origin: string, token: string): string {
  return `${origin}${WELCOME}#${token}`;
}

/** The secret part of a link, without a full stop or bracket picked up from the sentence it was in. */
export function tokenFrom(hash: string): string {
  return /^#([\w-]+)/.exec(hash)?.[1] ?? '';
}

/** An email ready to send, opened in the Admin's own mail program. The app sends nothing. */
export function emailWith(link: string, person: { name: string; email: string }, until: string): string {
  const subject = 'Your sign-in for the price monitor';
  const body =
    `Hi ${person.name.split(' ')[0]},\n\n` +
    `Here's your link for the Competitor Price Monitor. Choose a password with it and you're in:\n\n${link}\n\n` +
    `It works once, until ${until}.\n`;
  return `mailto:${encodeURIComponent(person.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** Who started a check, for Check history. */
export function whoStarted(run: Pick<ScrapeRun, 'trigger' | 'started_by'>): { who: string; note: string | null } {
  if (run.trigger === 'resumed') {
    return { who: run.started_by ?? 'Nightly job', note: 'carried on after a restart' };
  }
  if (run.started_by) return { who: run.started_by, note: null };
  return { who: run.trigger === 'scheduled' ? 'Nightly job' : '—', note: null };
}

/** Why the app cannot be shown at all. */
export type Trouble =
  | { kind: 'starting' }
  /** The server is up and its database is not. */
  | { kind: 'database'; reason: string }
  /** The server itself did not answer, or answered with something else. */
  | { kind: 'app'; reason: string };

export function troubleFrom(err: unknown): Trouble {
  if (err instanceof ApiError) {
    if (err.kind === 'starting') return { kind: 'starting' };
    if (err.kind === 'database') return { kind: 'database', reason: err.reason ?? '' };
    return { kind: 'app', reason: err.reason ?? err.message };
  }
  return { kind: 'app', reason: 'It did not answer.' };
}
