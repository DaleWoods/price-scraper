import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

/**
 * Some hosts let a database that has run out of room be read and not changed.
 * The app used to stop at its next restart, over and over, with everything it
 * held still there to be looked at.
 *
 * Needs a database. Skipped when DATABASE_URL is unset.
 */
const DATABASE_URL = process.env.DATABASE_URL;

describe('a database that takes no changes', { skip: !DATABASE_URL && 'DATABASE_URL not set' }, () => {
  let pool: typeof import('../src/db/pool.ts');
  let server: Server;
  let origin = '';

  before(async () => {
    const readOnly = new URL(DATABASE_URL!);
    readOnly.searchParams.set('options', '-cdefault_transaction_read_only=on');
    process.env.DATABASE_URL = readOnly.toString();
    pool = await import('../src/db/pool.ts');
    const { databaseIsReady } = await import('../src/db/availability.ts');
    const { createApp } = await import('../src/app.ts');
    databaseIsReady();
    server = createApp().listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    await pool?.closePool();
  });

  it('can be started on, when there is nothing to change', async () => {
    const { runMigrations } = await import('../src/db/migrate.ts');
    assert.deepEqual(await runMigrations(), []);
  });

  it('can be looked at, and says why nothing is saved', async () => {
    const { rows } = await pool.query<{ people: number }>('SELECT count(*)::int AS people FROM users');
    if (rows[0]!.people > 0) return; // Somebody has to sign in here, and that cannot be written down.
    assert.equal((await fetch(`${origin}/api/runs`)).status, 200);
    const refused = await fetch(`${origin}/api/runs`, { method: 'DELETE' });
    assert.equal(refused.status, 503);
    const answer = (await refused.json()) as { error: string; kind?: string };
    assert.match(answer.error, /isn't taking any changes/);
    assert.equal(answer.kind, undefined, 'the app is there, so nothing waits for it to come back');
  });

  it('is told apart from every other failure', async () => {
    await assert.rejects(pool.query('DELETE FROM alerts'), pool.NothingSavedError);
    await assert.rejects(pool.query('SELECT no_such_column'), (err) => !(err instanceof pool.NothingSavedError));
  });
});
