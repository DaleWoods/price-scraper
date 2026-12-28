/**
 * Telling "the database cannot be reached" apart from every other error.
 *
 * It is decided where the database is asked (pool.ts), not where an error ends
 * up. The app also talks to competitors and to the feed server, and a refused
 * connection looks the same whoever refused it.
 */
export class DatabaseUnreachableError extends Error {
  /** Why, in words that are safe on a page anybody can open. */
  readonly reason: string;
  constructor(reason: string, cause: unknown) {
    super(`The app cannot reach its database. ${reason}`, { cause });
    this.name = 'DatabaseUnreachableError';
    this.reason = reason;
  }
}

const NETWORK: Record<string, string> = {
  ENOTFOUND: 'There is nothing at its address any more.',
  EAI_AGAIN: 'Its address could not be looked up.',
  ECONNREFUSED: 'Nothing answers at its address.',
  ECONNRESET: 'It closed the connection.',
  EPIPE: 'It closed the connection.',
  EHOSTUNREACH: 'Nothing answers at its address.',
  ENETUNREACH: 'Nothing answers at its address.',
  ETIMEDOUT: 'It did not answer in time.',
};

/** The database's own codes for not letting us in, rather than for a mistake in what was asked. */
const REFUSED: Record<string, string> = {
  '28000': 'It refused the user name or password.',
  '28P01': 'It refused the user name or password.',
  '3D000': 'The database in its address does not exist.',
  '53300': 'It has too many connections open already.',
  '57P01': 'It is shutting down.',
  '57P02': 'It is shutting down.',
  '57P03': 'It is still starting up.',
};

/**
 * Why the database could not be reached, or null when the error is about
 * something else. Never its address or user name: those are in the server's log.
 */
export function whyUnreachable(err: unknown): string | null {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string') {
    const known = NETWORK[code] ?? REFUSED[code];
    if (known) return known;
  }
  const message = err instanceof Error ? err.message : '';
  if (/timeout/i.test(message) && /connect|read/i.test(message)) return 'It did not answer in time.';
  if (/connection terminated|connection ended/i.test(message)) return 'It closed the connection.';
  return null;
}
