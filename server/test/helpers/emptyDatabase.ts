/**
 * An empty database for a test to itself.
 *
 * Who may sign in is one list for the whole app, so a test that needs there to
 * be nobody would otherwise have to delete whoever a developer has added. This
 * puts every table in a schema of its own inside the database already there,
 * and takes it away afterwards. Nothing outside it can be reached: names are
 * looked up in it alone.
 *
 * Call `useEmptyDatabase` before importing anything that asks the database.
 */
import pg from 'pg';

export interface EmptyDatabase {
  /** Remove it. Close the app's own connections first. */
  remove: () => Promise<void>;
}

export async function useEmptyDatabase(name: string): Promise<EmptyDatabase> {
  const real = process.env.DATABASE_URL!;
  const schema = `tst_${name}_${process.pid}`;
  const direct = async (sql: string) => {
    const client = new pg.Client({ connectionString: real, ssl: /sslmode=disable/.test(real) ? false : { rejectUnauthorized: false } });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  };
  await direct(`CREATE SCHEMA ${schema}`);

  const url = new URL(real);
  url.searchParams.set('options', `-csearch_path=${schema}`);
  process.env.DATABASE_URL = url.toString();
  return { remove: () => direct(`DROP SCHEMA IF EXISTS ${schema} CASCADE`) };
}
