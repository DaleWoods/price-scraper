import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { closePool, query, withTransaction } from './pool.js';
import { DatabaseUnreachableError } from './unreachable.js';

// Resolves identically from src/db (tsx) and dist/db (compiled).
const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../migrations');

/** Whether this database has ever been set up. An empty one put in the place of ours has not. */
export async function isSetUp(withinMs?: number): Promise<boolean> {
  const { rows } = await query<{ there: boolean }>(
    `SELECT to_regclass('schema_migrations') IS NOT NULL AS there`,
    [],
    withinMs,
  );
  return rows[0]!.there;
}

/** Bring the database up to date. Each one is done whole or not at all, so it can be started again after being cut off. */
export async function runMigrations(): Promise<string[]> {
  // Only made if it is not there: a database that has run out of room takes no
  // changes, and what it holds can still be read.
  if (!(await isSetUp())) {
    await query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename   TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
  }

  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  const { rows } = await query<{ filename: string }>('SELECT filename FROM schema_migrations');
  const applied = new Set(rows.map((r) => r.filename));

  const newlyApplied: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;

    const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
    try {
      await withTransaction(async (client) => {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
      });
    } catch (err) {
      // Losing the database says nothing about the migration, and nothing of it was kept.
      if (err instanceof DatabaseUnreachableError) throw err;
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`, { cause: err });
    }
    newlyApplied.push(file);
    console.log(`[migrate] applied ${file}`);
  }

  if (newlyApplied.length === 0) console.log('[migrate] database already up to date');
  return newlyApplied;
}

const isEntrypoint = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isEntrypoint) {
  runMigrations()
    .then(() => closePool())
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[migrate] failed:', err);
      process.exit(1);
    });
}
