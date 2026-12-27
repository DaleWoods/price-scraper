import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt) as (
  password: string,
  salt: Buffer,
  length: number,
  options: crypto.ScryptOptions,
) => Promise<Buffer>;

/**
 * How hard a password is to guess from its hash: 16 MB of memory and about 130
 * ms of a processor for every attempt. The memory is what fits a 512 MB server;
 * on the free plan's tenth of a processor, signing in takes a second or two.
 * Written into every hash, so it can be raised later without breaking old ones.
 */
const COST = { N: 2 ** 14, r: 8, p: 5 };
const LENGTH = 32;

/** The longest password accepted. Beyond it, only the time it takes grows. */
export const MAX_PASSWORD = 200;
export const MIN_PASSWORD = 12;

/** Thrown when too many people are signing in at once for a small server. */
export class TooBusyError extends Error {
  constructor() {
    super('Too many people are signing in at the moment. Try again in a minute.');
    this.name = 'TooBusyError';
  }
}

/**
 * One at a time. Each takes 16 MB and most of a small server's processor, so
 * somebody sending hundreds at once would otherwise take the app down.
 */
const MAX_WAITING = 10;
let waiting = 0;
let queue: Promise<unknown> = Promise.resolve();

function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  if (waiting >= MAX_WAITING) return Promise.reject(new TooBusyError());
  waiting += 1;
  const result = queue.then(work);
  queue = result.catch(() => undefined).finally(() => {
    waiting -= 1;
  });
  return result;
}

/** The same letter can reach us two ways (é, or e and an accent), depending on the keyboard. */
const canonical = (password: string) => password.normalize('NFKC');

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const { N, r, p } = COST;
  const hash = await oneAtATime(() => scrypt(canonical(password), salt, LENGTH, { N, r, p }));
  return ['scrypt', N, r, p, salt.toString('base64'), hash.toString('base64')].join('$');
}

/** A hash nothing matches, so that an unknown email takes as long to refuse as a wrong password. */
const NOBODY = ['scrypt', COST.N, COST.r, COST.p, Buffer.alloc(16).toString('base64'), Buffer.alloc(LENGTH).toString('base64')].join('$');

/** Whether the password is the one this is the hash of. With no hash, it takes as long and says no. */
export async function passwordIs(password: string, stored: string | null): Promise<boolean> {
  const [kind, N, r, p, salt, hash] = (stored ?? NOBODY).split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await oneAtATime(() =>
    scrypt(canonical(password), Buffer.from(salt, 'base64'), expected.length, {
      N: Number(N),
      r: Number(r),
      p: Number(p),
    }),
  );
  return crypto.timingSafeEqual(actual, expected) && stored !== null;
}

/** What people reach for when asked for twelve characters. */
const OBVIOUS =
  /password|passw0rd|p@ssw0rd|letmein|welcome|qwerty|asdfgh|zxcvbn|1q2w3e|abcdef|iloveyou|123456|234567|654321|goldsmiths|mappin|webb|watches|switzerland|pricemonitor|wosg/g;

/**
 * What is wrong with a password somebody has chosen, in words to show them, or
 * null. An obvious word, or their own name, is fine inside a longer password:
 * what is left once they are taken out has to be worth something by itself.
 */
export function passwordProblem(password: string, person: { name: string; email: string }): string | null {
  if (password.length < MIN_PASSWORD) {
    return `Use at least ${MIN_PASSWORD} characters. Three random words work well.`;
  }
  if (password.length > MAX_PASSWORD) return `Use no more than ${MAX_PASSWORD} characters.`;

  const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}@]/gu, '');
  const own = [person.email.split('@')[0] ?? '', ...person.name.split(/\s+/)].map(letters).filter((part) => part.length >= 4);
  let left = letters(password).replace(OBVIOUS, '');
  for (const part of own) left = left.split(part).join('');
  if (left.length < 8 || new Set(left).size < 5) {
    return 'That one is too easy to guess. Three random words work well.';
  }
  return null;
}
