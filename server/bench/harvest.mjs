// Times the app's real catalogue reading against the stand-in retailers.
//
//   DATABASE_URL=postgresql://…local…  node [node flags] server/bench/harvest.mjs
//
// Start standIn.mjs first, and build the server (npm run build): this runs the
// compiled code in server/dist, which is what the server runs. It uses a LOCAL
// database only — it adds three competitors called bench-… and removes them
// again. See README.md in this folder for how to hold it to a small server.
//
//   BENCH_SECONDS   how long to read for (default 180)
//   BENCH_URLS      product addresses per site (default 1500; more than can be read in the time)
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../dist');
const configs = path.resolve(here, '../../competitors');
const seconds = Number(process.env.BENCH_SECONDS ?? 180);
const urlsPerSite = Number(process.env.BENCH_URLS ?? 1500);

const { query, closePool } = await import(`${dist}/db/pool.js`);
const { harvestCatalogue, pagesAtOnce } = await import(`${dist}/scraping/catalogue.js`);
const { capacity } = await import(`${dist}/lib/capacity.js`);

// Each stand-in is read with a real competitor's settings, at addresses shaped like theirs.
const SITES = [
  { key: 'bb', config: 'beaverbrooks', port: 4101, address: (n) => `/${String(100000 + n).padStart(7, '0')}/Bench-Product-${n}/p` },
  { key: 'ej', config: 'ernest-jones', port: 4102, address: (n) => `/bench-product-${n}/p/V-${1000000 + n}` },
  { key: 'fh', config: 'fraser-hart', port: 4103, address: (n) => `/bench-product-${n}/01-01-0-${String(n).padStart(4, '0')}.html` },
];

async function tidy() {
  await query(`DELETE FROM competitors WHERE slug LIKE 'bench-%'`);
  await query(`DELETE FROM scrape_runs WHERE trigger = 'bench'`);
}

await tidy();
const competitors = [];
for (const site of SITES) {
  const definition = JSON.parse(readFileSync(path.join(configs, `${site.config}.json`), 'utf8'));
  const base = `http://127.0.0.1:${site.port}`;
  const { rows } = await query(
    `INSERT INTO competitors (slug, display_name, base_url, search_url_pattern, brands, enabled, config)
     VALUES ($1, $2, $3, $4, '{}', false, $5::jsonb) RETURNING *`,
    [`bench-${site.key}`, `Bench ${definition.displayName}`, base, `${base}/search?q={query}`, JSON.stringify(definition.config)],
  );
  await query(
    `INSERT INTO competitor_urls (competitor_id, url, slug) SELECT $1, u, 'bench product' FROM unnest($2::text[]) AS u`,
    [rows[0].id, Array.from({ length: urlsPerSite }, (_, index) => base + site.address(index + 1))],
  );
  competitors.push(rows[0]);
  await fetch(`${base}/__reset`);
}
const { rows: runRows } = await query(`INSERT INTO scrape_runs (trigger, status) VALUES ('bench', 'running') RETURNING id`);
const runId = runRows[0].id;

// How long the app could answer nothing, and what a health check would have waited.
const frozen = monitorEventLoopDelay({ resolution: 20 });
frozen.enable();
let peakMemory = 0;
const memoryTimer = setInterval(() => {
  peakMemory = Math.max(peakMemory, process.memoryUsage().rss);
}, 250);
const healthWaits = [];
const healthTimer = setInterval(async () => {
  const asked = Date.now();
  await query('SELECT 1');
  healthWaits.push(Date.now() - asked);
}, 2000);
const byHalfMinute = [];
let pages = 0;
const paceTimer = setInterval(() => byHalfMinute.push(pages), 30_000);

const processorBefore = process.cpuUsage();
const started = Date.now();
const results = await Promise.all(
  competitors.map((competitor) =>
    harvestCatalogue(competitor, {
      runId,
      deadline: started + seconds * 1000,
      // What a real check does after every page.
      onPage: async () => {
        pages += 1;
        await query(`UPDATE scrape_runs SET ok_count = ok_count + 1 WHERE id = $1`, [runId]);
      },
    }),
  ),
);
const elapsed = (Date.now() - started) / 1000;
const processor = process.cpuUsage(processorBefore);
for (const timer of [memoryTimer, healthTimer, paceTimer]) clearInterval(timer);
frozen.disable();

// Processor time by thread: the main one, and the engine's helpers (memory tidying, compiling).
const threads = {};
for (const thread of readdirSync('/proc/self/task')) {
  try {
    const stat = readFileSync(`/proc/self/task/${thread}/stat`, 'utf8');
    const name = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'));
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const label = Number(thread) === process.pid ? 'main' : name === 'node' ? 'engine helpers' : name;
    threads[label] = Math.round(((threads[label] ?? 0) + (Number(fields[11]) + Number(fields[12])) / 100) * 100) / 100;
  } catch {
    /* the thread ended, or this is not Linux */
  }
}

const perSite = {};
let read = 0;
for (let index = 0; index < SITES.length; index += 1) {
  const result = results[index];
  perSite[SITES[index].key] = {
    read: result.attempted,
    products: result.products,
    failed: result.errors + result.notProducts + result.gone,
    perMinute: Math.round((result.attempted / elapsed) * 600) / 10,
    whatTheSiteSaw: await (await fetch(`http://127.0.0.1:${SITES[index].port}/__seen`)).json(),
  };
  read += result.attempted;
}
const { rows: failures } = await query(
  `SELECT status, error_kind, left(error, 160) AS error, count(*)::int AS pages FROM competitor_products
   WHERE competitor_id = ANY($1::bigint[]) AND status <> 'ok' GROUP BY 1, 2, 3`,
  [competitors.map((competitor) => competitor.id)],
);
const waits = [...healthWaits].sort((a, b) => a - b);
const processorSeconds = (processor.user + processor.system) / 1e6;

console.log(
  JSON.stringify(
    {
      node: process.version,
      flags: process.execArgv.join(' '),
      serverSeenAs: { memoryMb: capacity.memoryMb, pagesAtOncePerSite: competitors.map((competitor) => pagesAtOnce(competitor)) },
      seconds: Math.round(elapsed),
      pagesRead: read,
      pagesPerMinute: Math.round((read / elapsed) * 600) / 10,
      pagesEachHalfMinute: byHalfMinute.map((count, index) => count - (byHalfMinute[index - 1] ?? 0)),
      perSite,
      processorSeconds: Math.round(processorSeconds * 10) / 10,
      processorShareUsed: Math.round((processorSeconds / elapsed) * 100) / 100,
      processorMsPerPage: read ? Math.round((processorSeconds * 1000) / read) : null,
      processorSecondsByThread: threads,
      peakMemoryMb: Math.round(peakMemory / 1048576),
      appFrozenMs: {
        typical: Math.round(frozen.percentile(50) / 1e6),
        oneInAHundred: Math.round(frozen.percentile(99) / 1e6),
        worst: Math.round(frozen.max / 1e6),
      },
      healthCheckWaitMs: { typical: waits[Math.floor(waits.length / 2)] ?? null, worst: waits[waits.length - 1] ?? null },
      failures,
    },
    null,
    1,
  ),
);

await tidy();
await closePool();
process.exit(0);
