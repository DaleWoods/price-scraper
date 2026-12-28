import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { quietly } from './helpers/databaseDoor.ts';
import { useEmptyDatabase, type EmptyDatabase } from './helpers/emptyDatabase.ts';

/**
 * Signing in, from an empty database on: the first Admin, adding people, what
 * each of them can do, and every way of being signed out again.
 *
 * Asked over HTTP, the way a browser does, with the whole app behind it.
 * Needs a database. Skipped when DATABASE_URL is unset.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const APP_PASSWORD = 'the shared one everybody knew';

const ALEX = { name: 'Alex Morgan', email: 'alex.morgan@example.com', password: 'copper lantern sixpence' };
const SAM = { name: 'Sam Taylor', email: 'sam.taylor@example.com', password: 'marmalade tugboat ninety' };

describe('signing in', { skip: !DATABASE_URL && 'DATABASE_URL not set' }, () => {
  let database: EmptyDatabase;
  let query: typeof import('../src/db/pool.ts').query;
  let closePool: typeof import('../src/db/pool.ts').closePool;
  let forgetAllTries: () => void;
  let server: Server;
  let origin = '';

  /** One browser: it keeps the cookie it is given. */
  class Browser {
    cookie = '';
    /** The last cookie line the app sent, with its rules. */
    given = '';

    async ask(method: string, path: string, body?: unknown) {
      const response = await fetch(origin + path, {
        method,
        headers: {
          ...(this.cookie ? { cookie: this.cookie } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      });
      const given = response.headers.getSetCookie().find((line) => line.startsWith('pm_session='));
      if (given) {
        this.given = given;
        const value = given.split(';')[0]!;
        this.cookie = value === 'pm_session=' ? '' : value;
      }
      const text = await response.text();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* not every answer is JSON */
      }
      return { status: response.status, json, text, headers: response.headers };
    }
    get = (path: string) => this.ask('GET', path);
    post = (path: string, body: unknown = {}) => this.ask('POST', path, body);
    session = async () => (await this.get('/api/auth/session')).json;
  }

  const signIn = async (who: { email: string; password: string }) => {
    const browser = new Browser();
    const answer = await browser.post('/api/auth/login', { email: who.email, password: who.password });
    assert.equal(answer.status, 200, answer.text);
    return browser;
  };

  /** Alex is the first Admin; Sam has been added and has chosen a password. */
  const everybodyIsIn = async () => {
    const alex = new Browser();
    const made = await alex.post('/api/auth/set-up', { appPassword: APP_PASSWORD, ...ALEX });
    assert.equal(made.status, 201, made.text);
    const added = await alex.post('/api/people', { name: SAM.name, email: SAM.email });
    assert.equal(added.status, 201, added.text);
    const sam = new Browser();
    const accepted = await sam.post('/api/auth/link/accept', { token: added.json.link.token, password: SAM.password });
    assert.equal(accepted.status, 200, accepted.text);
    return { alex, sam, samId: added.json.person.id as number, alexId: made.json.person.id as number };
  };

  before(async () => {
    database = await useEmptyDatabase('signin');
    process.env.APP_PASSWORD = APP_PASSWORD;
    ({ query, closePool } = await import('../src/db/pool.ts'));
    const { runMigrations } = await import('../src/db/migrate.ts');
    const { syncCompetitorsToDatabase } = await import('../src/scraping/competitorRegistry.ts');
    const { databaseIsReady, ifEmptied } = await import('../src/db/availability.ts');
    ({ forgetAllTries } = await import('../src/services/signInLimit.ts'));
    const { createApp } = await import('../src/app.ts');
    server = createApp().listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    // The way it goes when an empty database is put in the place of ours while
    // the app is running: every page failed, and only a restart put it right.
    const setUp = new Promise<void>((resolve, reject) => {
      ifEmptied(() => {
        runMigrations().then(syncCompetitorsToDatabase).then(databaseIsReady).then(resolve, reject);
      });
    });
    databaseIsReady();
    await quietly(async () => {
      await fetch(`${origin}/api/health`);
      assert.equal((await fetch(`${origin}/api/auth/session`)).status, 503, 'nobody is let in until it is set up');
      await setUp;
    });
    assert.equal((await fetch(`${origin}/api/auth/session`)).status, 200);
  });

  beforeEach(async () => {
    process.env.APP_PASSWORD = APP_PASSWORD;
    forgetAllTries();
    await query('DELETE FROM users');
    await query('DELETE FROM app_password_used');
    await query('DELETE FROM activity');
  });

  after(async () => {
    server?.close();
    await closePool?.();
    await database?.remove();
  });

  it('starts from an empty database with our three sites and only the three competitors', async () => {
    const { rows: on } = await query<{ display_name: string }>(
      'SELECT display_name FROM competitors WHERE enabled ORDER BY display_name',
    );
    assert.deepEqual(on.map((row) => row.display_name), ['Beaverbrooks', 'Ernest Jones', 'Fraser Hart']);
    const { rows: sites } = await query<{ code: string }>('SELECT code FROM fascias WHERE enabled ORDER BY code');
    assert.deepEqual(sites.map((row) => row.code), ['197', '439', '470']);
  });

  describe('before anybody has an account', () => {
    it('asks for the first Admin to be made, and shows nothing else', async () => {
      const visitor = new Browser();
      assert.deepEqual(await visitor.session(), { state: 'set_up', person: null, appPasswordWorks: true });
      for (const path of ['/api/comparison', '/api/people', '/api/admin/status', '/api/runs', '/api/nothing-here']) {
        assert.equal((await visitor.get(path)).status, 401, path);
      }
      assert.equal((await visitor.ask('DELETE', '/api/products')).status, 401);
    });

    it('needs the app password for it', async () => {
      const visitor = new Browser();
      const wrong = await visitor.post('/api/auth/set-up', { appPassword: 'a guess', ...ALEX });
      assert.equal(wrong.status, 401);
      assert.equal(visitor.cookie, '');
      assert.equal((await query('SELECT 1 FROM users')).rowCount, 0);
    });

    it('says what is wrong with a name, address or password, and makes nothing', async () => {
      const visitor = new Browser();
      const tries: [Partial<typeof ALEX>, RegExp][] = [
        [{ name: ' ' }, /name/],
        [{ email: 'alex' }, /email address/],
        [{ password: 'too short' }, /at least 12/],
        [{ password: 'password12345' }, /too easy/],
        [{ password: APP_PASSWORD }, /app password/],
      ];
      for (const [change, says] of tries) {
        const answer = await visitor.post('/api/auth/set-up', { appPassword: APP_PASSWORD, ...ALEX, ...change });
        assert.equal(answer.status, 400, answer.text);
        assert.match(answer.json.error, says);
      }
      assert.equal((await query('SELECT 1 FROM users')).rowCount, 0);
    });

    it('makes the first Admin and signs them in', async () => {
      const alex = new Browser();
      const made = await alex.post('/api/auth/set-up', { appPassword: APP_PASSWORD, ...ALEX, email: ' Alex.Morgan@Example.com ' });
      assert.equal(made.status, 201, made.text);
      const session = await alex.session();
      assert.equal(session.state, 'signed_in');
      assert.deepEqual(
        { ...session.person, id: 0 },
        { id: 0, name: ALEX.name, email: ALEX.email, isAdmin: true },
      );
      assert.equal((await alex.get('/api/admin/status')).status, 200);
      // The rules on the cookie: not for scripts to read, and not sent from other websites.
      assert.match(alex.given, /HttpOnly/i);
      assert.match(alex.given, /SameSite=Lax/i);
    });

    it('makes one Admin when the button is pressed twice', async () => {
      const [one, two] = await Promise.all([
        new Browser().post('/api/auth/set-up', { appPassword: APP_PASSWORD, ...ALEX }),
        new Browser().post('/api/auth/set-up', { appPassword: APP_PASSWORD, ...SAM }),
      ]);
      assert.deepEqual([one.status, two.status].sort(), [201, 403]);
      assert.equal((await query('SELECT 1 FROM users')).rowCount, 1);
    });
  });

  describe('the app password, once it has been used', () => {
    it('signs nobody in and makes nobody else an Admin', async () => {
      await everybodyIsIn();
      const visitor = new Browser();
      assert.deepEqual(await visitor.session(), { state: 'signed_out', person: null, appPasswordWorks: false });
      const again = await visitor.post('/api/auth/set-up', { appPassword: APP_PASSWORD, ...ALEX, email: 'new@example.com' });
      assert.equal(again.status, 403);
      const asPassword = await visitor.post('/api/auth/login', { email: ALEX.email, password: APP_PASSWORD });
      assert.equal(asPassword.status, 401);
      assert.equal(visitor.cookie, '');
    });

    it('lets an Admin who is locked out back in when it is changed, and only then', async () => {
      const { alex } = await everybodyIsIn();
      process.env.APP_PASSWORD = 'a new one only they know';
      const visitor = new Browser();
      assert.equal((await visitor.session()).appPasswordWorks, true);
      const old = await visitor.post('/api/auth/set-up', { appPassword: APP_PASSWORD, ...ALEX });
      assert.equal(old.status, 401, 'the old one is no use');

      const back = await visitor.post('/api/auth/set-up', {
        appPassword: 'a new one only they know',
        ...ALEX,
        password: 'heron biscuit trombone',
      });
      assert.equal(back.status, 201, back.text);
      assert.equal((await visitor.session()).person.isAdmin, true);
      assert.equal((await alex.session()).state, 'signed_out', 'wherever they were signed in before has ended');
      assert.equal((await query('SELECT 1 FROM users')).rowCount, 2, 'it is the same account, not another');
      assert.equal((await new Browser().session()).appPasswordWorks, false, 'and it is used up again');
    });
  });

  describe('adding somebody', () => {
    it('gives the Admin a link, which lets that person choose a password once', async () => {
      const { alex } = await everybodyIsIn();
      const added = await alex.post('/api/people', { name: 'Jo Patel', email: 'Jo.Patel@example.com' });
      assert.equal(added.status, 201, added.text);
      const { token, expiresAt } = added.json.link;
      const days = (new Date(expiresAt).getTime() - Date.now()) / 86_400_000;
      assert.ok(days > 6.9 && days < 7.1);

      const { rows } = await query('SELECT * FROM users');
      assert.ok(!JSON.stringify(rows).includes(token), 'the link itself is not kept');

      const jo = new Browser();
      const whose = await jo.post('/api/auth/link', { token });
      assert.deepEqual(whose.json, { name: 'Jo Patel', email: 'jo.patel@example.com', hasPassword: false });

      const weak = await jo.post('/api/auth/link/accept', { token, password: 'jopatel12345' });
      assert.equal(weak.status, 400);
      const accepted = await jo.post('/api/auth/link/accept', { token, password: 'velvet anchor pickle' });
      assert.equal(accepted.status, 200, accepted.text);
      assert.equal((await jo.session()).person.isAdmin, false);

      for (const path of ['/api/auth/link', '/api/auth/link/accept']) {
        const again = await new Browser().post(path, { token, password: 'another one altogether' });
        assert.equal(again.status, 404, `${path} still works`);
      }
      await signIn({ email: 'JO.PATEL@example.com', password: 'velvet anchor pickle' });
    });

    it('uses a link once even when it is pressed twice', async () => {
      const { alex } = await everybodyIsIn();
      const { token } = (await alex.post('/api/people', { name: 'Jo', email: 'jo@example.com' })).json.link;
      const answers = await Promise.all(
        ['velvet anchor pickle', 'thimble orchard comet'].map((password) =>
          new Browser().post('/api/auth/link/accept', { token, password }),
        ),
      );
      assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 404]);
    });

    it('does not take a link that has run out, been replaced, or been made up', async () => {
      const { alex } = await everybodyIsIn();
      const added = await alex.post('/api/people', { name: 'Jo', email: 'jo@example.com' });
      const first = added.json.link.token;
      const second = (await alex.post(`/api/people/${added.json.person.id}/link`)).json.link.token;
      const visitor = new Browser();
      assert.equal((await visitor.post('/api/auth/link', { token: first })).status, 404);
      assert.equal((await visitor.post('/api/auth/link', { token: second })).status, 200);
      await query(`UPDATE users SET link_expires_at = now() - interval '1 minute' WHERE email = 'jo@example.com'`);
      assert.equal((await visitor.post('/api/auth/link', { token: second })).status, 404);
      for (const token of [undefined, '', null, 7, {}, 'made up']) {
        assert.equal((await visitor.post('/api/auth/link', { token })).status, 404);
      }
      const jo = (await alex.get('/api/people')).json.people.find((person: { name: string }) => person.name === 'Jo');
      assert.equal(jo.state, 'link_ended');
    });

    it('does not add the same address twice', async () => {
      const { alex } = await everybodyIsIn();
      const again = await alex.post('/api/people', { name: 'Another Sam', email: 'SAM.TAYLOR@example.com' });
      assert.equal(again.status, 409);
      assert.match(again.json.error, /already been added/);
    });
  });

  describe('what each of them can do', () => {
    it('lets everybody look, check and download, and only an Admin delete or change settings', async () => {
      const { alex, sam } = await everybodyIsIn();
      for (const path of ['/api/comparison', '/api/report/changes?days=1', '/api/runs', '/api/alerts', '/api/admin/fascias', '/api/admin/fetch-feeds', '/api/comparison/export.xlsx']) {
        assert.equal((await sam.get(path)).status, 200, path);
      }
      // Refused for what was asked, not for who asked it.
      assert.equal((await sam.post('/api/lookup', { query: '' })).status, 404);
      assert.equal((await sam.post('/api/lookup/batch', { values: [] })).status, 400);

      const refused: [string, string, unknown?][] = [
        ['GET', '/api/people'],
        ['GET', '/api/people/activity'],
        ['GET', '/api/admin/status'],
        ['POST', '/api/people', { name: 'X', email: 'x@example.com', isAdmin: true }],
        ['POST', '/api/admin/start-afresh?confirm=1'],
        ['POST', '/api/admin/run-nightly'],
        ['PUT', '/api/alerts/settings', { undercutMinPct: 5 }],
        ['PATCH', '/api/competitors/beaverbrooks', { enabled: false }],
        ['DELETE', '/api/products'],
        ['DELETE', '/api/products/1'],
        ['DELETE', '/api/runs'],
        ['DELETE', '/api/comparison/observations'],
      ];
      for (const [method, path, body] of refused) {
        const answer = await sam.ask(method, path, body);
        assert.equal(answer.status, 403, `${method} ${path}`);
        assert.match(answer.json.error, /Only an Admin/);
      }
      const { rows } = await query<{ enabled: boolean }>(`SELECT enabled FROM competitors WHERE slug = 'beaverbrooks'`);
      assert.equal(rows[0]!.enabled, true);
      assert.equal((await alex.ask('PUT', '/api/alerts/settings', { undercutMinPct: 0 })).status, 200);
    });

    it('takes effect from the next thing they press', async () => {
      const { alex, sam, samId } = await everybodyIsIn();
      assert.equal((await alex.ask('PATCH', `/api/people/${samId}`, { isAdmin: true })).status, 200);
      assert.equal((await sam.get('/api/admin/status')).status, 200);
      assert.equal((await alex.ask('PATCH', `/api/people/${samId}`, { isAdmin: false })).status, 200);
      assert.equal((await sam.get('/api/admin/status')).status, 403);
    });

    it('does not let an Admin remove themselves, so that there is always one', async () => {
      const { alex, alexId } = await everybodyIsIn();
      assert.equal((await alex.ask('DELETE', `/api/people/${alexId}`)).status, 400);
      assert.equal((await alex.ask('PATCH', `/api/people/${alexId}`, { isAdmin: false })).status, 400);
      assert.equal((await alex.session()).person.isAdmin, true);
    });

    it('leaves one Admin when two remove each other at the same moment', async () => {
      const { alex, sam, alexId, samId } = await everybodyIsIn();
      for (let round = 0; round < 5; round += 1) {
        await query(`UPDATE users SET role = 'admin'`);
        await Promise.all([
          alex.ask('PATCH', `/api/people/${samId}`, { isAdmin: false }),
          sam.ask('PATCH', `/api/people/${alexId}`, { isAdmin: false }),
        ]);
        const { rows } = await query<{ admins: number }>(`SELECT count(*)::int AS admins FROM users WHERE role = 'admin'`);
        assert.equal(rows[0]!.admins, 1);
      }
    });
  });

  describe('being signed out', () => {
    it('happens at once when somebody is removed', async () => {
      const { alex, sam, samId } = await everybodyIsIn();
      assert.equal((await sam.get('/api/comparison')).status, 200);
      assert.equal((await alex.ask('DELETE', `/api/people/${samId}`)).status, 200);
      assert.equal((await sam.get('/api/comparison')).status, 401);
      assert.equal((await new Browser().post('/api/auth/login', SAM)).status, 401);
      assert.equal((await alex.ask('DELETE', `/api/people/${samId}`)).status, 404);
    });

    it('happens when they press Sign out, there and not elsewhere', async () => {
      await everybodyIsIn();
      const desk = await signIn(SAM);
      const phone = await signIn(SAM);
      const cookie = desk.cookie;
      await desk.post('/api/auth/logout');
      assert.equal((await desk.session()).state, 'signed_out');
      desk.cookie = cookie;
      assert.equal((await desk.get('/api/comparison')).status, 401, 'the old cookie is worth nothing');
      assert.equal((await phone.get('/api/comparison')).status, 200);
    });

    it('happens after two weeks without opening the app, and using it starts them again', async () => {
      const { sam } = await everybodyIsIn();
      sam.given = '';
      await sam.get('/api/comparison');
      assert.equal(sam.given, '', 'nothing to renew within the hour');

      await query(`UPDATE user_sessions SET expires_at = now() + interval '3 days'`);
      assert.equal((await sam.get('/api/comparison')).status, 200);
      assert.match(sam.given, /pm_session=.+Max-Age=1209600/);
      const { rows } = await query<{ days: number }>(
        `SELECT extract(epoch FROM max(expires_at) - now())::float / 86400 AS days FROM user_sessions`,
      );
      assert.ok(rows[0]!.days > 13.9);

      await query(`UPDATE user_sessions SET expires_at = now() - interval '1 second'`);
      assert.equal((await sam.get('/api/comparison')).status, 401);
    });

    it('does not believe a cookie somebody made up', async () => {
      await everybodyIsIn();
      const visitor = new Browser();
      const later = Date.now() + 1e9;
      for (const cookie of ['pm_session=1', 'pm_session=', `pm_session=${later}.abc`, 'pm_session=j%3A%7B%22a%22%3A1%7D']) {
        visitor.cookie = cookie;
        assert.equal((await visitor.get('/api/comparison')).status, 401, cookie);
      }
    });
  });

  describe('passwords', () => {
    it('gives the same answer for a wrong password and for an address it has never heard of', async () => {
      await everybodyIsIn();
      const known = await new Browser().post('/api/auth/login', { email: SAM.email, password: 'not the one' });
      const unknown = await new Browser().post('/api/auth/login', { email: 'nobody@example.com', password: 'not the one' });
      assert.equal(known.status, 401);
      assert.deepEqual([known.status, known.text], [unknown.status, unknown.text]);
    });

    it('stops guessing after ten tries, even with the right one, and leaves everybody else alone', async () => {
      await everybodyIsIn();
      const guesser = new Browser();
      const answers = [];
      for (let i = 0; i < 10; i += 1) answers.push((await guesser.post('/api/auth/login', { email: SAM.email, password: `guess ${i}` })).status);
      assert.deepEqual(new Set(answers), new Set([401]));
      const right = await guesser.post('/api/auth/login', SAM);
      assert.equal(right.status, 429);
      assert.match(right.json.error, /Wait 15 minutes/);
      await signIn(ALEX);
    });

    it('can be forgotten: an Admin makes a new link, and the old one works until it is used', async () => {
      const { alex, sam, samId } = await everybodyIsIn();
      const { token } = (await alex.post(`/api/people/${samId}/link`)).json.link;
      await signIn(SAM);
      const elsewhere = new Browser();
      const whose = await elsewhere.post('/api/auth/link', { token });
      assert.equal(whose.json.hasPassword, true);
      assert.equal((await elsewhere.post('/api/auth/link/accept', { token, password: 'velvet anchor pickle' })).status, 200);
      assert.equal((await new Browser().post('/api/auth/login', SAM)).status, 401);
      assert.equal((await sam.session()).state, 'signed_out');
      assert.equal((await elsewhere.session()).state, 'signed_in');
    });

    it('can be changed by the person themselves, who has to know the old one', async () => {
      const { sam } = await everybodyIsIn();
      const phone = await signIn(SAM);
      const wrong = await sam.post('/api/auth/password', { current: 'not it', next: 'velvet anchor pickle' });
      assert.equal(wrong.status, 400);
      const weak = await sam.post('/api/auth/password', { current: SAM.password, next: 'short' });
      assert.match(weak.json.error, /at least 12/);
      assert.equal((await sam.post('/api/auth/password', { current: SAM.password, next: 'velvet anchor pickle' })).status, 200);
      assert.equal((await sam.session()).state, 'signed_in');
      assert.equal((await phone.session()).state, 'signed_out');
      await signIn({ email: SAM.email, password: 'velvet anchor pickle' });
      assert.equal((await new Browser().post('/api/auth/password', { current: 'x', next: 'y' })).status, 401);
    });

    it('does not take one that is too easy for a wrong one, however often it is tried', async () => {
      const setUp = new Browser();
      for (let i = 0; i < 12; i += 1) {
        const weak = await setUp.post('/api/auth/set-up', { appPassword: APP_PASSWORD, ...ALEX, password: 'goldsmiths' });
        assert.equal(weak.status, 400, weak.text);
      }
      const { sam } = await everybodyIsIn();
      for (let i = 0; i < 12; i += 1) {
        const weak = await sam.post('/api/auth/password', { current: SAM.password, next: `easy ${i}` });
        assert.equal(weak.status, 400, weak.text);
      }
      const changed = await sam.post('/api/auth/password', { current: SAM.password, next: 'velvet anchor pickle' });
      assert.equal(changed.status, 200, changed.text);
    });
  });

  describe('who did what', () => {
    it('is written down, and keeps the name of somebody who has left', async () => {
      const { alex, sam, samId } = await everybodyIsIn();
      await sam.post('/api/products', { internalSku: 'tst-signin-1', brand: 'B', productName: 'A watch' });
      const { rows } = await query<{ id: number }>(`SELECT id FROM products WHERE internal_sku = 'tst-signin-1'`);
      await alex.ask('DELETE', `/api/products/${rows[0]!.id}`);
      await alex.ask('PATCH', '/api/competitors/beaverbrooks', { enabled: false });
      await alex.ask('PATCH', '/api/competitors/beaverbrooks', { enabled: true });
      await alex.ask('DELETE', `/api/people/${samId}`);
      const { activity } = (await alex.get('/api/people/activity')).json;
      assert.deepEqual(
        activity.map((line: { name: string; what: string }) => `${line.name}: ${line.what}`),
        [
          'Alex Morgan: Removed Sam Taylor (sam.taylor@example.com)',
          'Alex Morgan: Switched Beaverbrooks on',
          'Alex Morgan: Switched Beaverbrooks off',
          'Alex Morgan: Deleted tst-signin-1: A watch',
          'Sam Taylor: Added tst-signin-1 by hand: A watch',
          'Sam Taylor: Signed in for the first time',
          'Alex Morgan: Added Sam Taylor (sam.taylor@example.com)',
          'Alex Morgan: Set the app up as its first Admin',
        ],
      );
    });
  });

  describe('what is sent and what is kept', () => {
    it('tells the hosting company not to keep copies, and other sites not to frame it', async () => {
      const { sam } = await everybodyIsIn();
      for (const path of ['/api/comparison/export.xlsx', '/api/comparison', '/api/auth/session', '/api/competitors/beaverbrooks/logo']) {
        const { headers } = await sam.get(path);
        assert.match(headers.get('cache-control') ?? '', /^private, no-cache$/, path);
      }
      const { headers } = await sam.get('/');
      assert.match(headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    });

    it('takes a few kilobytes from a stranger and reads nothing else of theirs', async () => {
      const stranger = new Browser();
      const long = await stranger.post('/api/auth/login', { email: `${'a'.repeat(20_000)}@example.com`, password: 'x' });
      assert.equal(long.status, 413);
      // Turned away before it is looked at: it is neither too big nor broken, as far as they are told.
      assert.equal((await stranger.post('/api/products', { internalSku: 'a'.repeat(3_000_000) })).status, 401);
      assert.equal((await stranger.post('/api/products', '{"broken')).status, 401);

      const { sam } = await everybodyIsIn();
      const broken = await sam.post('/api/products', '{"broken');
      assert.deepEqual([broken.status, broken.json.error], [400, 'That request could not be read.']);
      assert.equal((await sam.session()).state, 'signed_in');
    });

    it('says so about a character that cannot be kept', async () => {
      const { alex } = await everybodyIsIn();
      for (const answer of [
        await alex.get('/api/comparison?search=omega%00'),
        await alex.post('/api/products', { internalSku: 'tst-signin-2', brand: 'B', productName: 'A \u0000watch' }),
      ]) {
        assert.equal(answer.status, 400, answer.text);
        assert.match(answer.json.error, /hidden character/);
      }
    });

    it('keeps no link that would run something, and no page runs a script but its own', async () => {
      const { alex, sam } = await everybodyIsIn();
      const add = (ourProductUrl: string) =>
        sam.post('/api/products', { internalSku: 'tst-signin-3', brand: 'B', productName: 'A watch', ourProductUrl });
      for (const trick of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,<script>', 'www.example.com/p/1']) {
        const refused = await add(trick);
        assert.equal(refused.status, 400, trick);
        assert.match(refused.json.error, /has to start with https/);
      }
      const added = await add('https://www.example.com/p/1');
      assert.equal(added.status, 201, added.text);
      await alex.ask('DELETE', `/api/products/${added.json.productId}`);
      const { headers } = await sam.get('/');
      const scripts = /script-src ([^;]*)/.exec(headers.get('content-security-policy') ?? '')?.[1];
      assert.equal(scripts, "'self'");
    });

    it('never writes what was sent into the log, even when it could not be read', async () => {
      const lines: string[] = [];
      const real = { error: console.error, warn: console.warn, log: console.log };
      const { inspect } = await import('node:util');
      for (const kind of ['error', 'warn', 'log'] as const) {
        console[kind] = (...parts: unknown[]) => void lines.push(parts.map((part) => inspect(part)).join(' '));
      }
      try {
        const broken = await new Browser().post('/api/auth/login', '{"email":"sam@example.com","password":"a secret one"');
        assert.equal(broken.status, 400);
        await new Browser().post('/api/auth/login', { email: SAM.email, password: 'a secret one' });
      } finally {
        Object.assign(console, real);
      }
      assert.ok(!lines.join('\n').includes('a secret one'), lines.join('\n'));
    });

    it('answers an address that is not there as itself, once signed in', async () => {
      const { sam } = await everybodyIsIn();
      const answer = await sam.get('/api/nothing-here');
      assert.equal(answer.status, 404);
      assert.match(answer.json.error, /nothing at that address/i);
    });
  });
});
