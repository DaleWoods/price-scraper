/**
 * A limit on guessing passwords.
 *
 * Counted for each email address from each place, and more loosely for the
 * address from anywhere. Not by place alone: behind the hosting company's own
 * servers everybody can look like one visitor, and one person's typing mistakes
 * would lock out the whole team.
 *
 * Kept in memory. A restart forgets it, which costs a guesser nothing useful:
 * each guess still takes the server a tenth of a second or more.
 */
const WINDOW_MS = 15 * 60_000;
const FROM_ONE_PLACE = 10;
const FROM_ANYWHERE = 50;
const MOST_KEPT = 10_000;

const tries = new Map<string, { count: number; until: number }>();

function taken(key: string, most: number, now: number): number {
  const entry = tries.get(key);
  if (!entry || entry.until <= now) return 0;
  return entry.count >= most ? Math.max(1, Math.ceil((entry.until - now) / 60_000)) : 0;
}

function add(key: string, now: number): void {
  const entry = tries.get(key);
  if (entry && entry.until > now) {
    entry.count += 1;
    return;
  }
  if (tries.size >= MOST_KEPT) {
    for (const [old, { until }] of tries) if (until <= now) tries.delete(old);
    // Still full: somebody is making up addresses. The oldest go first.
    for (const old of tries.keys()) {
      if (tries.size < MOST_KEPT) break;
      tries.delete(old);
    }
  }
  tries.set(key, { count: 1, until: now + WINDOW_MS });
}

const keys = (what: string, place: string | undefined) => [`${what}|${place ?? ''}`, what] as const;

/**
 * Take one try. Answers 0 when it may go ahead, or how many minutes to wait.
 * Counted before the password is looked at, so that many sent at once cannot
 * all slip in under the limit.
 */
export function takeTry(what: string, place: string | undefined, now = Date.now()): number {
  const [here, anywhere] = keys(what, place);
  const wait = Math.max(taken(here, FROM_ONE_PLACE, now), taken(anywhere, FROM_ANYWHERE, now));
  if (wait > 0) return wait;
  add(here, now);
  add(anywhere, now);
  return 0;
}

/** They got it right: what came before does not count against them. */
export function forgetTries(what: string, place: string | undefined): void {
  for (const key of keys(what, place)) tries.delete(key);
}

/** For tests. */
export function forgetAllTries(): void {
  tries.clear();
}
