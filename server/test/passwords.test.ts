import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hashPassword, passwordIs, passwordProblem, TooBusyError } from '../src/lib/passwords.ts';
import { forgetAllTries, forgetTries, takeTry } from '../src/services/signInLimit.ts';

const sam = { name: 'Sam Taylor', email: 'sam.taylor@example.com' };

describe('keeping passwords', () => {
  it('knows the right one and no other', async () => {
    const stored = await hashPassword('copper lantern sixpence');
    assert.equal(await passwordIs('copper lantern sixpence', stored), true);
    assert.equal(await passwordIs('copper lantern sixpencf', stored), false);
    assert.equal(await passwordIs('', stored), false);
    assert.ok(!stored.includes('copper'), 'the password itself is never kept');
  });

  it('keeps two people with the same password apart', async () => {
    const [one, two] = await Promise.all([hashPassword('copper lantern sixpence'), hashPassword('copper lantern sixpence')]);
    assert.notEqual(one, two);
  });

  it('takes the same letter however the keyboard sends it', async () => {
    const stored = await hashPassword('caf\u00e9 lantern sixpence');
    assert.equal(await passwordIs('cafe\u0301 lantern sixpence', stored), true);
  });

  it('says no when there is nobody to compare with, and takes as long about it', async () => {
    const stored = await hashPassword('copper lantern sixpence');
    const timed = async (against: string | null) => {
      const from = process.hrtime.bigint();
      assert.equal(await passwordIs('something else entirely', against), false);
      return Number(process.hrtime.bigint() - from) / 1e6;
    };
    await timed(stored);
    const known = Math.min(await timed(stored), await timed(stored), await timed(stored));
    const unknown = Math.min(await timed(null), await timed(null), await timed(null));
    assert.ok(unknown > known / 2, `an unknown address answered in ${unknown.toFixed(0)} ms, a known one in ${known.toFixed(0)}`);
  });

  it('turns people away rather than run out of memory when far too many sign in at once', async () => {
    const stored = await hashPassword('copper lantern sixpence');
    const answers = await Promise.allSettled(Array.from({ length: 40 }, () => passwordIs('copper lantern sixpence', stored)));
    const answered = answers.filter((answer) => answer.status === 'fulfilled');
    const refused = answers.filter((answer) => answer.status === 'rejected');
    assert.equal(answered.length, 10);
    assert.ok(refused.every((answer) => answer.status === 'rejected' && answer.reason instanceof TooBusyError));
    assert.equal(await passwordIs('copper lantern sixpence', stored), true, 'and takes them again straight after');
  });
});

describe('which passwords are accepted', () => {
  for (const password of [
    'copper lantern sixpence',
    'Marmalade-Tugboat-7',
    'my password is about a heron',
    'xK9#vQ2$mL5pRt',
    'taylor swift concert ticket',
  ]) {
    it(`takes “${password}”`, () => assert.equal(passwordProblem(password, sam), null));
  }

  for (const password of [
    'short',
    'elevenchars',
    'passwordpassword',
    'Password12345!',
    '123456789012',
    'qwertyuiop12',
    '1q2w3e4r5t6y',
    'aaaaaaaaaaaaaaaa',
    'abcabcabcabcabc',
    'Goldsmiths2026!',
    'WatchesOfSwitzerland1',
    'samtaylor12345',
    'sam.taylor2026',
    '            ',
    'x'.repeat(201),
  ]) {
    it(`refuses “${password.slice(0, 30)}”`, () => assert.ok(passwordProblem(password, sam)));
  }
});

describe('the limit on guessing', () => {
  it('lets ten tries through, then says how long to wait', () => {
    forgetAllTries();
    const now = 1_000_000;
    for (let i = 0; i < 10; i += 1) assert.equal(takeTry('sam@example.com', '10.0.0.1', now), 0);
    assert.equal(takeTry('sam@example.com', '10.0.0.1', now), 15);
    assert.equal(takeTry('sam@example.com', '10.0.0.1', now + 14.5 * 60_000), 1);
    assert.equal(takeTry('sam@example.com', '10.0.0.1', now + 16 * 60_000), 0, 'and lets them try again after it');
  });

  it('does not count one person against another at the same place', () => {
    forgetAllTries();
    for (let i = 0; i < 11; i += 1) takeTry('sam@example.com', '10.0.0.1');
    assert.equal(takeTry('alex@example.com', '10.0.0.1'), 0);
  });

  it('stops one address being guessed from many places', () => {
    forgetAllTries();
    let through = 0;
    for (let i = 0; i < 200; i += 1) if (takeTry('sam@example.com', `10.0.${i}.1`) === 0) through += 1;
    assert.equal(through, 50);
  });

  it('forgets the mistakes once somebody gets it right', () => {
    forgetAllTries();
    for (let i = 0; i < 9; i += 1) takeTry('sam@example.com', '10.0.0.1');
    forgetTries('sam@example.com', '10.0.0.1');
    for (let i = 0; i < 10; i += 1) assert.equal(takeTry('sam@example.com', '10.0.0.1'), 0);
  });
});
