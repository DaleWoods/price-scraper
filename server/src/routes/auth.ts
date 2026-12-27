import { Router, type Request, type Response } from 'express';
import { COOKIE, giveCookie, handle, sessionInfo, takeCookieBack } from '../middleware/auth.js';
import { passwordIs } from '../lib/passwords.js';
import { recordFor } from '../services/activity.js';
import {
  acceptLink,
  appPasswordState,
  changePassword,
  checkedPassword,
  cleanEmail,
  isAppPassword,
  makeAdminWithAppPassword,
  PeopleError,
  personByEmail,
  whoseLink,
} from '../services/people.js';
import { endSession, startSession, whoseSession } from '../services/sessions.js';
import { forgetTries, takeTry } from '../services/signInLimit.js';

/**
 * Signing in and out. The only part of the API that answers somebody who is
 * not signed in, besides the health check.
 */
export const authRouter: Router = Router();

const minutes = (count: number) => `${count} minute${count === 1 ? '' : 's'}`;

async function signIn(res: Response, userId: number): Promise<void> {
  giveCookie(res, await startSession(userId));
}

authRouter.get(
  '/session',
  handle(async (req, res) => {
    res.json(await sessionInfo(req, res));
  }),
);

authRouter.post(
  '/login',
  handle(async (req, res) => {
    const email = cleanEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password) throw new PeopleError(400, 'Type your email address and your password.');

    const wait = takeTry(email, req.ip);
    if (wait > 0) {
      throw new PeopleError(
        429,
        `Too many wrong passwords. Wait ${minutes(wait)} and try again, or ask an Admin for a new link.`,
      );
    }
    const found = await personByEmail(email);
    if (!(await passwordIs(password, found?.passwordHash ?? null)) || !found) {
      // The same words whether or not there is anybody with that address.
      throw new PeopleError(401, 'That email address and password do not match.');
    }
    forgetTries(email, req.ip);
    await signIn(res, found.person.id);
    res.json({ person: found.person });
  }),
);

authRouter.post(
  '/logout',
  handle(async (req, res) => {
    await endSession(req.cookies?.[COOKIE]);
    takeCookieBack(res);
    res.json({ signedOut: true });
  }),
);

/** Make the first Admin, or let one who is locked out back in, with the app password. */
authRouter.post(
  '/set-up',
  handle(async (req, res) => {
    const state = await appPasswordState();
    if (state === 'missing') throw new PeopleError(403, 'No app password has been set in the hosting settings yet.');
    if (state === 'spent') {
      throw new PeopleError(403, 'The app password has already been used. Sign in with your email address.');
    }
    const wait = takeTry('the app password', req.ip);
    if (wait > 0) throw new PeopleError(429, `Too many wrong tries. Wait ${minutes(wait)} and try again.`);
    if (!isAppPassword(req.body?.appPassword)) {
      throw new PeopleError(401, 'That is not the app password. It is APP_PASSWORD in the hosting settings.');
    }
    // They know it. Whatever is wrong with the rest is not a guess at it.
    forgetTries('the app password', req.ip);
    const { person, wasFirst } = await makeAdminWithAppPassword({
      name: req.body?.name,
      email: req.body?.email,
      password: req.body?.password,
    });
    await signIn(res, person.id);
    await recordFor(person, wasFirst ? 'Set the app up as its first Admin' : 'Became an Admin with a new app password');
    res.status(201).json({ person });
  }),
);

/** Whose link this is. Sent in the body, so that it is never written in a log of addresses. */
authRouter.post(
  '/link',
  handle(async (req, res) => {
    res.json(await whoseLink(req.body?.token));
  }),
);

authRouter.post(
  '/link/accept',
  handle(async (req, res) => {
    const { person, isNew } = await acceptLink(req.body?.token, req.body?.password);
    // Whoever was signed in on this browser before is signed out.
    await endSession(req.cookies?.[COOKIE]);
    forgetTries(person.email, req.ip);
    await signIn(res, person.id);
    await recordFor(person, isNew ? 'Signed in for the first time' : 'Chose a new password with a link');
    res.json({ person });
  }),
);

authRouter.post(
  '/password',
  handle(async (req: Request, res: Response) => {
    const token = req.cookies?.[COOKIE];
    const session = await whoseSession(token);
    if (!session) throw new PeopleError(401, 'You have been signed out. Sign in again to carry on.');
    const { person } = session;
    // The new one first. What is wrong with it says nothing about the current
    // one, so it is not a guess at it and is not counted as one.
    const next = checkedPassword(req.body?.next, person);
    // Somebody at an unlocked computer must not be able to guess it either.
    const wait = takeTry(person.email, req.ip);
    if (wait > 0) throw new PeopleError(429, `Too many wrong passwords. Wait ${minutes(wait)} and try again.`);
    await changePassword(person, req.body?.current, next, token);
    forgetTries(person.email, req.ip);
    await recordFor(person, 'Changed their password');
    res.json({ changed: true });
  }),
);
