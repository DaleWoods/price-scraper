import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { DatabaseUnreachableError, whyUnreachable } from '../src/db/unreachable.ts';
import { DatabaseDoor, quietly } from './helpers/databaseDoor.ts';

describe('why the database cannot be reached', () => {
  const error = (message: string, code?: string) => Object.assign(new Error(message), code ? { code } : {});

  it('is said in words, without its address or user name', () => {
    const cases: [Error, RegExp][] = [
      [error('getaddrinfo ENOTFOUND dpg-abc-a.frankfurt-postgres.render.com', 'ENOTFOUND'), /nothing at its address/i],
      [error('connect ECONNREFUSED 10.1.2.3:5432', 'ECONNREFUSED'), /nothing answers/i],
      [error('password authentication failed for user "scraper"', '28P01'), /refused the user name or password/i],
      [error('database "prices" does not exist', '3D000'), /does not exist/i],
      [error('timeout exceeded when trying to connect'), /in time/i],
      [error('Query read timeout'), /in time/i],
      [error('Connection terminated unexpectedly'), /closed the connection/i],
    ];
    for (const [err, says] of cases) {
      const reason = whyUnreachable(err);
      assert.match(reason ?? '', says, err.message);
      assert.doesNotMatch(reason ?? '', /dpg-|10\.1|scraper|prices/);
    }
  });

  it('is not said of a mistake in what was asked', () => {
    assert.equal(whyUnreachable(error('duplicate key value violates unique constraint', '23505')), null);
    assert.equal(whyUnreachable(error('syntax error at or near "SELEC"', '42601')), null);
    assert.equal(whyUnreachable(new Error('canceling statement due to statement timeout')), null);
    assert.equal(whyUnreachable(null), null);
  });
});

/**
 * The whole app with nothing at its database's address, then with a database
 * there, then with it gone again.
 *
 * Needs a database. Skipped when DATABASE_URL is unset.
 */
const DATABASE_URL = process.env.DATABASE_URL;

describe('the app without its database', { skip: !DATABASE_URL && 'DATABASE_URL not set' }, () => {
  let door: DatabaseDoor;
  let app: Server;
  let origin = '';
  let closePool: () => Promise<void>;
  let availability: typeof import('../src/db/availability.ts');
  const get = async (path: string) => {
    const response = await fetch(origin + path);
    return { status: response.status, body: await response.text() };
  };
  before(async () => {
    door = await DatabaseDoor.standBefore({ open: false });
    ({ closePool } = await import('../src/db/pool.ts'));
    availability = await import('../src/db/availability.ts');
    const { createApp } = await import('../src/app.ts');
    app = createApp().listen(0);
    await new Promise((resolve) => app.once('listening', resolve));
    origin = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  });
  after(async () => {
    app?.close();
    await closePool?.();
    await door?.close();
  });

  it('says it is starting, then what is wrong, then carries on by itself', async () => {
    const starting = await get('/api/auth/session');
    assert.equal(starting.status, 503);
    assert.equal(JSON.parse(starting.body).kind, 'starting');
    assert.equal((await get('/api/health')).status, 503, 'nobody is sent here until it has been tried');

    let reached = false;
    let waiting: Promise<void> = Promise.resolve();
    const lines = await quietly(async () => {
      waiting = availability.reachDatabase(50).then(() => {
        reached = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    assert.equal(reached, false);
    assert.equal(lines.length, 1, `said once, not at every try: ${lines.join('\n')}`);

    const down = await get('/api/auth/session');
    assert.equal(down.status, 503);
    assert.equal(JSON.parse(down.body).kind, 'database');
    assert.match(JSON.parse(down.body).reason, /nothing answers/i);
    assert.doesNotMatch(down.body, door.secrets);
    const health = await get('/api/health');
    assert.equal(health.status, 200, 'so that Render shows our page and not its own');
    assert.equal(JSON.parse(health.body).database, 'unreachable');

    await door.open();
    await waiting;
    availability.databaseIsReady();
    assert.equal((await get('/api/auth/session')).status, 200);
    assert.equal(JSON.parse((await get('/api/health')).body).database, 'connected');
  });

  it('says so when the database goes away later, and recovers when it is back', async () => {
    assert.equal((await get('/api/auth/session')).status, 200);
    await quietly(async () => {
      await door.close();
      const gone = await get('/api/auth/session');
      assert.equal(gone.status, 503);
      assert.equal(JSON.parse(gone.body).kind, 'database');
      assert.equal(JSON.parse((await get('/api/health')).body).status, 'degraded');
    });
    await door.open();
    assert.equal((await get('/api/auth/session')).status, 200);
  });

  it('answers its health check in time when the database goes silent instead', async () => {
    assert.equal((await get('/api/health')).status, 200);
    door.goQuiet();
    try {
      for (const _ of [1, 2]) {
        const asked = Date.now();
        const health = await get('/api/health');
        assert.equal(health.status, 200);
        assert.equal(JSON.parse(health.body).status, 'degraded');
        assert.ok(Date.now() - asked < 4_000, 'Render waits five seconds, then restarts the app');
      }
    } finally {
      await quietly(async () => {
        await door.close();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      await door.open();
    }
    assert.equal(JSON.parse((await get('/api/health')).body).status, 'ok');
  });

  it('survives losing the database in the middle of a save, and says that is what happened', async () => {
    const { query, withTransaction } = await import('../src/db/pool.ts');
    const stopped: Error[] = [];
    const wouldStop = (err: Error) => void stopped.push(err);
    process.on('uncaughtException', wouldStop);
    const soon = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    try {
      await quietly(async () => {
        const whileAsking = withTransaction(async (client) => {
          await Promise.all([client.query('SELECT pg_sleep(5)'), soon(100).then(door.close)]);
        });
        await assert.rejects(whileAsking, DatabaseUnreachableError);
        await door.open();

        const betweenQuestions = withTransaction(async (client) => {
          await client.query('SELECT 1');
          await door.close();
          await soon(100);
          await client.query('SELECT 1');
        });
        await assert.rejects(betweenQuestions, DatabaseUnreachableError);
        await soon(100);
      });
      await door.open();
      assert.deepEqual(stopped.map((err) => err.message), [], 'nothing was left to stop the app');
      assert.equal((await query<{ one: number }>('SELECT 1 AS one')).rows[0]!.one, 1);

      // A mistake of our own is still reported as what it is, and undone.
      await assert.rejects(
        withTransaction(async (client) => {
          await client.query('CREATE TEMP TABLE never_kept (id INT)');
          await client.query('SELECT no_such_column');
        }),
        (err: Error) => !(err instanceof DatabaseUnreachableError) && /no_such_column/.test(err.message),
      );
    } finally {
      process.off('uncaughtException', wouldStop);
      await door.open();
    }
  });

  it('says whether anything can have been done about what was pressed', async () => {
    const press = async () => {
      const response = await fetch(`${origin}/api/alerts/0/acknowledge`, { method: 'POST' });
      const { kind, nothingDone } = (await response.json()) as { kind?: string; nothingDone?: boolean };
      return { status: response.status, kind, nothingDone };
    };
    assert.equal((await press()).status, 404, 'there is no such alert, so nothing is changed by any of this');
    await quietly(async () => {
      door.closeWhenAsked('UPDATE alerts');
      assert.deepEqual(await press(), { status: 503, kind: 'database', nothingDone: false });
      // Still away, so it does not even get as far as finding out who is asking.
      assert.deepEqual(await press(), { status: 503, kind: 'database', nothingDone: true });
    });
    await door.open();
    assert.equal((await press()).status, 404);
  });

  it('gives up on one that has gone silent, and can use it again afterwards', async () => {
    const { getPool, query, withTransaction } = await import('../src/db/pool.ts');
    const everyConnection = Array.from({ length: 10 });
    // One question left hanging on each connection cut the app off from a
    // database that was working again, until it was restarted.
    await Promise.all(everyConnection.map(() => query('SELECT pg_sleep(0.1)')));
    door.goQuiet();
    const asked = Date.now();
    for (const answer of await Promise.allSettled(everyConnection.map(() => query('SELECT 1', [], 300)))) {
      assert.ok(answer.status === 'rejected' && answer.reason instanceof DatabaseUnreachableError);
      assert.match(answer.reason.reason, /in time/i);
    }
    assert.ok(Date.now() - asked < 2_000);
    assert.equal(getPool().totalCount, 0, 'a connection that went silent is not kept');
    await door.close();
    await door.open();
    assert.equal((await query<{ one: number }>('SELECT 1 AS one')).rows[0]!.one, 1);

    const halfway = withTransaction(async (client) => {
      await client.query('SELECT 1');
      door.goQuiet();
      const last = { text: 'SELECT 1', query_timeout: 300 };
      await client.query(last);
    });
    await assert.rejects(halfway, DatabaseUnreachableError);
    assert.ok(Date.now() - asked < 5_000, 'and is not asked to undo anything');
    await door.close();
    await door.open();
    assert.equal((await get('/api/auth/session')).status, 200);
  });

  it('tells whoever it is answering when it is restarted, and begins nothing new', async () => {
    assert.equal((await get('/api/auth/session')).status, 200);
    door.goQuiet();
    const underWay = get('/api/auth/session');
    await new Promise((resolve) => setTimeout(resolve, 100));
    availability.appIsStopping();
    try {
      const next = await get('/api/auth/session');
      assert.deepEqual([next.status, JSON.parse(next.body).kind], [503, 'starting']);
      await quietly(door.close);
      const cutOff = await underWay;
      // Not "starting", which says that nothing had been done about it yet.
      assert.deepEqual([cutOff.status, JSON.parse(cutOff.body).kind], [503, 'app']);
    } finally {
      availability.databaseIsReady();
      await door.open();
    }
  });

  it('does not blame the database for somebody else refusing a connection', async () => {
    const feedServerDown = Object.assign(new Error('connect ECONNREFUSED 10.0.0.9:22'), { code: 'ECONNREFUSED' });
    assert.ok(!(feedServerDown instanceof DatabaseUnreachableError));
    const { query } = await import('../src/db/pool.ts');
    await quietly(async () => {
      await door.close();
      await assert.rejects(query('SELECT 1'), DatabaseUnreachableError);
    });
    await door.open();
    await assert.rejects(query('SELECT no_such_column'), (err: Error) => !(err instanceof DatabaseUnreachableError));
  });
});
