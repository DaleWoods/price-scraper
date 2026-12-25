import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

// Read at import by config/env.ts: the floor would otherwise be a full second.
process.env.SCRAPER_MIN_DELAY_MS = '0';
process.env.SCRAPER_MAX_CONCURRENCY = '2';

const { withRateLimit } = await import('../src/scraping/rateLimiter.ts');

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Send `count` requests at once to one site and report when each began, and how many overlapped. */
async function burst(
  site: string,
  count: number,
  options: { minDelayMs: number; jitterMs: number; maxConcurrent: number },
  takes: number,
): Promise<{ starts: number[]; mostAtOnce: number }> {
  const starts: number[] = [];
  let inFlight = 0;
  let mostAtOnce = 0;
  await Promise.all(
    Array.from({ length: count }, (_, index) =>
      withRateLimit(`https://${site}/page-${index}`, options, async () => {
        starts.push(Date.now());
        inFlight += 1;
        mostAtOnce = Math.max(mostAtOnce, inFlight);
        await pause(takes);
        inFlight -= 1;
      }),
    ),
  );
  return { starts: starts.sort((a, b) => a - b), mostAtOnce };
}

const gaps = (starts: number[]) => starts.slice(1).map((start, index) => start - starts[index]!);

describe('pacing requests to one site', () => {
  it('spaces the requests of two readers working side by side', async () => {
    // How a catalogue is read where two pages may be in flight: two workers,
    // each asking for its next page as soon as its last one is done. One
    // finishes while the other is already waiting its turn — and the pair
    // used to be let go a fraction of a second apart, because the second read
    // the waiting time before the first had moved it on.
    const options = { minDelayMs: 80, jitterMs: 0, maxConcurrent: 2 };
    const starts: number[] = [];
    let inFlight = 0;
    let mostAtOnce = 0;
    const reader = async (takes: number) => {
      for (let page = 0; page < 6; page += 1) {
        await withRateLimit(`https://paced-two.example/${takes}/${page}`, options, async () => {
          starts.push(Date.now());
          inFlight += 1;
          mostAtOnce = Math.max(mostAtOnce, inFlight);
          await pause(takes);
          inFlight -= 1;
        });
      }
    };
    await Promise.all([reader(25), reader(45)]);

    assert.equal(starts.length, 12);
    assert.ok(mostAtOnce <= 2, `${mostAtOnce} requests were in flight at once`);
    starts.sort((a, b) => a - b);
    for (const gap of gaps(starts)) {
      // Timers fire a few milliseconds either side of when they are due.
      assert.ok(gap >= 70, `two requests began ${gap} ms apart; the site was promised 80`);
    }
  });

  it('reads one page at a time when that is the limit, and waits after each', async () => {
    const { starts, mostAtOnce } = await burst('paced-one.example', 5, { minDelayMs: 60, jitterMs: 0, maxConcurrent: 1 }, 40);
    assert.equal(mostAtOnce, 1);
    // Each request takes 40 ms and the next may not begin until 60 ms after it ends.
    for (const gap of gaps(starts)) assert.ok(gap >= 90, `requests began ${gap} ms apart`);
  });

  it('keeps different sites out of each other\'s way', async () => {
    // One site is being read slowly. Another, read quickly, must not wait for
    // it: all its requests are done before the slow site's second even begins.
    const order: string[] = [];
    const read = async (site: string, pages: number, minDelayMs: number) => {
      for (let page = 0; page < pages; page += 1) {
        await withRateLimit(`https://${site}/${page}`, { minDelayMs, jitterMs: 0, maxConcurrent: 1 }, async () => {
          order.push(site);
        });
      }
    };
    await Promise.all([read('paced-slow.example', 2, 600), read('paced-quick.example', 4, 5)]);
    assert.equal(order.length, 6);
    assert.equal(order.at(-1), 'paced-slow.example', order.join(', '));
  });

  it('goes on giving turns after a request fails', async () => {
    const options = { minDelayMs: 5, jitterMs: 0, maxConcurrent: 1 };
    await assert.rejects(withRateLimit('https://paced-fails.example/1', options, async () => { throw new Error('refused'); }), /refused/);
    assert.equal(await withRateLimit('https://paced-fails.example/2', options, async () => 'read'), 'read');
  });
});
