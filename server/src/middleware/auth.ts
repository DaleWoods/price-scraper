import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { env } from '../config/env.js';
import { query } from '../db/pool.js';
import { appPasswordState, type Person } from '../services/people.js';
import { SESSION_DAYS, whoseSession } from '../services/sessions.js';

declare global {
  namespace Express {
    interface Request {
      /**
       * Who is asking. `'anyone'` only where the app is run without sign-in, on
       * a developer's own machine. Unset means nobody has checked, and is
       * treated as not allowed.
       */
      who?: Person | 'anyone';
    }
  }
}

export const COOKIE = 'pm_session';

/** An async handler whose failures reach the error handler instead of hanging the request. */
export function handle(
  work: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    work(req, res, next).catch(next);
  };
}

/**
 * Whether people have to sign in.
 *
 * Always, on a server. On a developer's machine only once there is an app
 * password or somebody to sign in as.
 */
export async function signInNeeded(): Promise<boolean> {
  if (env.isProduction || env.appPassword) return true;
  const { rows } = await query<{ any: boolean }>('SELECT EXISTS (SELECT 1 FROM users) AS any');
  return rows[0]!.any;
}

/** `lax`: another website can link to the app, and cannot make it do anything. */
export function giveCookie(res: Response, token: string): void {
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.isProduction,
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
  });
}

export function takeCookieBack(res: Response): void {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure: env.isProduction });
}

async function signedIn(req: Request, res: Response): Promise<Person | null> {
  const token = req.cookies?.[COOKIE];
  const found = await whoseSession(token);
  if (!found) return null;
  if (found.renewed) giveCookie(res, token);
  return found.person;
}

export const requireSignIn = handle(async (req, res, next) => {
  if (!(await signInNeeded())) {
    req.who = 'anyone';
    next();
    return;
  }
  const person = await signedIn(req, res);
  if (!person) {
    res.status(401).json({ error: 'You have been signed out. Sign in again to carry on.' });
    return;
  }
  req.who = person;
  next();
});

/** What the web app needs to know before it shows anything. */
export interface SessionInfo {
  /**
   * `open`: nobody has to sign in here. `set_up`: there is no Admin yet, and the
   * app password makes the first. `no_app_password`: nor is there one to use.
   */
  state: 'open' | 'signed_in' | 'signed_out' | 'set_up' | 'no_app_password';
  person: Person | null;
  /** The app password has been changed since it was used, so it lets an Admin back in. */
  appPasswordWorks: boolean;
}

export async function sessionInfo(req: Request, res: Response): Promise<SessionInfo> {
  if (!(await signInNeeded())) return { state: 'open', person: null, appPasswordWorks: false };
  const person = await signedIn(req, res);
  if (person) return { state: 'signed_in', person, appPasswordWorks: false };
  const appPassword = await appPasswordState();
  if (appPassword === 'first') return { state: 'set_up', person: null, appPasswordWorks: true };
  if (appPassword === 'missing') return { state: 'no_app_password', person: null, appPasswordWorks: false };
  return { state: 'signed_out', person: null, appPasswordWorks: appPassword === 'again' };
}
