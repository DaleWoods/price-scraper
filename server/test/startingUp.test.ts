import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net, { type AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DatabaseDoor } from './helpers/databaseDoor.ts';
import { useEmptyDatabase, type EmptyDatabase } from './helpers/emptyDatabase.ts';

/**
 * The real app, started as a program of its own on an empty database that goes
 * away for a moment while it is starting. It has to wait and carry on. A
 * question asked only so that the answer could go in the log was once enough to
 * stop it.
 *
 * Needs a database. Skipped when DATABASE_URL is unset.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const SERVER = fileURLToPath(new URL('..', import.meta.url));

/** When the database goes away, and something the app asks for the first time just then. */
const MOMENTS = {
  'setting up its tables': 'CREATE TABLE IF NOT EXISTS fascia_price_history',
  'writing down the competitors': 'INSERT INTO competitors',
  'tidying up what the last restart cut off': 'UPDATE scrape_runs SET',
  'seeing whether anybody can sign in': "role = 'admin'",
};

const soon = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort(): Promise<number> {
  const server = net.createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

describe(
  'starting up when the database goes away',
  { skip: !DATABASE_URL && 'DATABASE_URL not set', concurrency: true },
  () => {
    const places: { url: string; door: DatabaseDoor; database: EmptyDatabase }[] = [];

    // One after another, because each of these is told where the database is by the same setting.
    before(async () => {
      for (const _ of Object.keys(MOMENTS)) {
        const database = await useEmptyDatabase(`starting${places.length}`);
        const door = await DatabaseDoor.standBefore({ open: true });
        places.push({ url: process.env.DATABASE_URL!, door, database });
        process.env.DATABASE_URL = DATABASE_URL;
      }
    });

    after(async () => {
      for (const { door, database } of places) {
        await door.close();
        await database.remove();
      }
    });

    Object.entries(MOMENTS).forEach(([moment, question], index) => {
      it(`waits for it and carries on: ${moment}`, async () => {
        const { url, door } = places[index]!;
        const port = await freePort();
        door.closeWhenAsked(question);
        const app = spawn(
          process.execPath,
          ['--import', 'tsx', '--import', './test/helpers/thisMachineOnly.mjs', 'src/index.ts'],
          {
            cwd: SERVER,
            env: {
              ...process.env,
              DATABASE_URL: url,
              PORT: String(port),
              NODE_ENV: 'production',
              APP_PASSWORD: 'only for this test',
              SCHEDULE_ENABLED: 'false',
            },
          },
        );
        let said = '';
        app.stdout.on('data', (text) => (said += text));
        app.stderr.on('data', (text) => (said += text));
        const stopped = new Promise((resolve) => app.once('exit', resolve));

        const until = async (what: string, isSo: () => boolean | Promise<boolean>) => {
          for (const from = Date.now(); !(await isSo()); await soon(100)) {
            assert.equal(app.exitCode, null, `it stopped before ${what}:\n${said}`);
            assert.ok(Date.now() - from < 45_000, `it never got to ${what}:\n${said}`);
          }
        };
        const isReady = async () => {
          const health = await fetch(`http://127.0.0.1:${port}/api/health`).then(
            (response) => response.json() as Promise<{ status: string }>,
            () => null,
          );
          return health?.status === 'ok';
        };

        try {
          await until('losing its database', () => !door.isOpen);
          await soon(300);
          await door.open();
          await until('being ready', isReady);
          await soon(300);
          assert.equal(app.exitCode, null, `it did not stay up:\n${said}`);
          assert.ok(await isReady());
        } finally {
          app.kill();
          await stopped;
        }
      });
    });
  },
);
