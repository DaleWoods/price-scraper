import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';

/** How long before something that would not load is asked for again. */
const AGAIN_MS = 8_000;

type Ask<T> = () => Promise<T>;

interface How<T> {
  /** Ask again this long after an answer, to follow something that changes. Null: no longer. */
  every?: (data: T) => number | null;
  /** Go on showing the last answer while a different question is asked, as when somebody is typing a search. */
  keep?: boolean;
  /** Wait this long before a different question is asked, so that typing a word is one and not one a letter. */
  wait?: number;
  /** Do not try again by itself when it fails. */
  once?: boolean;
}

export interface Loaded<T> {
  /** Null until there has been an answer. */
  data: T | null;
  /** Why the latest try failed. Whatever was loaded before is still in `data`. */
  error: string | null;
  /** The server says there is no such thing, so it is not asked for again. */
  missing: boolean;
  /** When `data` came. */
  answeredAt: number | null;
  /** Ask again now. It never fails: what went wrong is in `error`. */
  reload: () => Promise<void>;
}

/**
 * Something a page shows, asked for until there is an answer.
 *
 * Every page used to do this for itself, and each got something different wrong:
 * one stopped following a check at the first failed look, one took an old answer
 * for the latest, and several said "none are switched on" when the list had
 * simply not loaded. So "it could not be loaded" and "there is none" are kept
 * apart here, only the answer to the latest question counts, and a failure is
 * tried again without anybody having to refresh the page.
 *
 * `ask` has to stay the same function for as long as it asks the same thing.
 * Null when there is nothing to ask yet.
 */
export function useLoaded<T>(ask: Ask<T> | null, how: How<T> = {}): Loaded<T> {
  const [answer, setAnswer] = useState<{ to: Ask<T>; data: T; at: number } | null>(null);
  const [failure, setFailure] = useState<{ to: Ask<T>; message: string; missing: boolean } | null>(null);
  const latest = useRef<{ ask: Ask<T> | null; how: How<T> }>({ ask, how });
  const questions = useRef(0);
  const timer = useRef<number>();

  const reload = useCallback(async () => {
    window.clearTimeout(timer.current);
    const { ask: to } = latest.current;
    if (!to) return;
    const question = ++questions.current;
    let next: number | null;
    try {
      const data = await to();
      if (question !== questions.current) return;
      setAnswer({ to, data, at: Date.now() });
      setFailure(null);
      next = latest.current.how.every?.(data) ?? null;
    } catch (err) {
      if (question !== questions.current) return;
      const missing = err instanceof ApiError && err.status === 404;
      const message = err instanceof ApiError ? err.message : 'Something went wrong.';
      next = missing || latest.current.how.once ? null : AGAIN_MS;
      // Where it is tried again by itself the page says so, and nobody has to.
      setFailure({ to, message: next === null ? message : message.replace(/ Try again in a moment\.$/, ''), missing });
    }
    if (next !== null) timer.current = window.setTimeout(() => void reload(), next);
  }, []);

  useEffect(() => {
    latest.current = { ask, how };
  });

  const { wait = 0, keep = false } = how;
  useEffect(() => {
    if (wait > 0) timer.current = window.setTimeout(() => void reload(), wait);
    else void reload();
    return () => {
      // Nobody wants this answer any more: the page has gone, or wants to know something else.
      questions.current += 1;
      window.clearTimeout(timer.current);
      latest.current = { ...latest.current, ask: null };
    };
  }, [ask, wait, reload]);

  const shown = answer && (keep || answer.to === ask) ? answer : null;
  const failed = failure?.to === ask ? failure : null;
  return {
    data: shown?.data ?? null,
    error: failed?.message ?? null,
    missing: failed?.missing ?? false,
    answeredAt: shown?.at ?? null,
    reload,
  };
}

/** Our own sites, and the one whose prices a page shows: the first, until somebody chooses another. */
export function useOurSites() {
  const { data, error } = useLoaded(api.fascias);
  const [chosen, choose] = useState('');
  const sites = data?.fascias ?? null;
  return { sites, site: chosen || (sites?.[0]?.code ?? ''), choose, error };
}

/** For work that is followed for as long as a page is open: gives a signal that says when it has been left. */
export function useLeaving(): () => AbortSignal {
  const leaving = useRef(new AbortController());
  useEffect(() => {
    if (leaving.current.signal.aborted) leaving.current = new AbortController();
    const { current } = leaving;
    return () => current.abort();
  }, []);
  return useCallback(() => leaving.current.signal, []);
}
