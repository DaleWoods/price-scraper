// Stand-in retailers for timing a catalogue read without touching the internet.
//
//   node server/bench/standIn.mjs <folder of saved pages> [milliseconds each answer takes]
//
// Serves three sites on this machine, ports 4101 (Beaverbrooks' settings), 4102
// (Ernest Jones') and 4103 (Fraser Hart's). Each answers any address with one
// of the pages saved for it — bb-1.html, bb-2.html … ej-1.html … fh-1.html — in
// turn, after a delay like a real site's. See README.md in this folder.
import http from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const folder = process.argv[2];
const delayMs = Number(process.argv[3] ?? 700);
if (!folder) {
  console.error('Give the folder holding the saved pages: node standIn.mjs <folder> [delay-ms]');
  process.exit(1);
}

const SITES = [
  { key: 'bb', port: 4101, gzip: true },
  // Ernest Jones served its pages uncompressed when these were measured.
  { key: 'ej', port: 4102, gzip: false },
  { key: 'fh', port: 4103, gzip: true },
];

for (const site of SITES) {
  const files = readdirSync(folder).filter((name) => name.startsWith(`${site.key}-`) && name.endsWith('.html')).sort();
  if (files.length === 0) {
    console.error(`No saved pages named ${site.key}-*.html in ${folder}`);
    process.exit(1);
  }
  const pages = files.map((name) => {
    const raw = readFileSync(path.join(folder, name));
    return { raw, gz: site.gzip ? gzipSync(raw, { level: 6 }) : null };
  });
  // What the site saw, so a run can show it was asked no faster than the pacing allows.
  const seen = { requests: 0, inFlight: 0, mostAtOnce: 0, lastStart: 0, gaps: [] };
  let turn = 0;

  http
    .createServer((request, response) => {
      if (request.url === '/robots.txt') {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('User-agent: *\nAllow: /\n');
        return;
      }
      if (request.url === '/__seen') {
        const gaps = [...seen.gaps].sort((a, b) => a - b);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            requests: seen.requests,
            mostAtOnce: seen.mostAtOnce,
            shortestGapMs: gaps.length ? Math.round(gaps[0]) : null,
            typicalGapMs: gaps.length ? Math.round(gaps[Math.floor(gaps.length / 2)]) : null,
          }),
        );
        return;
      }
      if (request.url === '/__reset') {
        Object.assign(seen, { requests: 0, inFlight: 0, mostAtOnce: 0, lastStart: 0, gaps: [] });
        response.end('ok');
        return;
      }
      const now = Date.now();
      if (seen.lastStart) seen.gaps.push(now - seen.lastStart);
      seen.lastStart = now;
      seen.requests += 1;
      seen.inFlight += 1;
      seen.mostAtOnce = Math.max(seen.mostAtOnce, seen.inFlight);
      const page = pages[turn % pages.length];
      turn += 1;
      setTimeout(() => {
        const gzip = page.gz && /gzip/.test(String(request.headers['accept-encoding'] ?? ''));
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          ...(gzip ? { 'content-encoding': 'gzip' } : {}),
        });
        response.end(gzip ? page.gz : page.raw, () => {
          seen.inFlight -= 1;
        });
      }, delayMs);
    })
    .listen(site.port, '127.0.0.1');
  console.log(`${site.key}: ${pages.length} saved page(s) on http://127.0.0.1:${site.port}`);
}
console.log(`each answer takes ${delayMs} ms`);
