import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emailWith, isAdmin, linkFor, tokenFrom, troubleFrom, whoStarted } from '../src/access.ts';
import { ApiError } from '../src/api.ts';

const person = (isAdminToo: boolean) => ({ id: 1, name: 'Sam Taylor', email: 'sam@example.com', isAdmin: isAdminToo });

describe('what an Admin is shown', () => {
  it('goes by who is signed in', () => {
    assert.equal(isAdmin({ state: 'signed_in', person: person(true), appPasswordWorks: false }), true);
    assert.equal(isAdmin({ state: 'signed_in', person: person(false), appPasswordWorks: false }), false);
    assert.equal(isAdmin({ state: 'signed_out', person: null, appPasswordWorks: true }), false);
    assert.equal(isAdmin(null), false);
  });

  it('is shown to anybody where nobody has to sign in', () => {
    assert.equal(isAdmin({ state: 'open', person: null, appPasswordWorks: false }), true);
  });
});

describe('a one-time link', () => {
  const token = 'AbC-123_xyzAbC-123_xyzAbC-123_xyzAbC-123_xy';

  it('keeps its secret part after the #, which no server is ever sent', () => {
    const url = new URL(linkFor('https://prices.example.com', token));
    assert.equal(url.pathname, '/welcome');
    assert.equal(url.search, '');
    assert.equal(tokenFrom(url.hash), token);
  });

  it('works when the sentence it was sent in came with it', () => {
    for (const extra of ['.', ')', '>', ',', '%20', ' ']) assert.equal(tokenFrom(`#${token}${extra}`), token, extra);
    assert.equal(tokenFrom(''), '');
    assert.equal(tokenFrom('#'), '');
  });

  it('can be put into an email whole', () => {
    const link = linkFor('https://prices.example.com', token);
    const mail = new URL(emailWith(link, { name: 'Sam O\'Neil & Co', email: 'sam+prices@example.com' }, '3 Jan, 10:22'));
    assert.equal(mail.protocol, 'mailto:');
    assert.equal(decodeURIComponent(mail.pathname), 'sam+prices@example.com');
    const body = decodeURIComponent(/[?&]body=([^&]*)/.exec(mail.search)![1]!);
    assert.ok(body.includes(`\n${link}\n`));
    assert.ok(body.startsWith('Hi Sam,'));
    assert.ok(body.includes('until 3 Jan, 10:22'));
    assert.ok(!mail.search.includes('+'), 'a space sent as a plus would be shown as one');
  });
});

describe('who started a check', () => {
  it('is a person, the nightly job, or not known', () => {
    assert.deepEqual(whoStarted({ trigger: 'full', started_by: 'Sam' }), { who: 'Sam', note: null });
    assert.deepEqual(whoStarted({ trigger: 'scheduled', started_by: null }), { who: 'Nightly job', note: null });
    assert.deepEqual(whoStarted({ trigger: 'scheduled', started_by: 'Alex' }), { who: 'Alex', note: null });
    assert.deepEqual(whoStarted({ trigger: 'manual', started_by: null }), { who: '—', note: null });
  });

  it('keeps the name when a restart cut it off', () => {
    assert.deepEqual(whoStarted({ trigger: 'resumed', started_by: 'Sam' }), { who: 'Sam', note: 'carried on after a restart' });
  });
});

describe('why there is no app to show', () => {
  it('tells a missing database from an app that is starting or not answering', () => {
    assert.deepEqual(troubleFrom(new ApiError('…', 503, { kind: 'starting' })), { kind: 'starting' });
    assert.deepEqual(troubleFrom(new ApiError('…', 503, { kind: 'database', reason: 'Nothing answers at its address.' })), {
      kind: 'database',
      reason: 'Nothing answers at its address.',
    });
    assert.equal(troubleFrom(new ApiError('Something went wrong.', 500)).kind, 'app');
    assert.equal(troubleFrom(new TypeError('Failed to fetch')).kind, 'app');
  });
});
