import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { api, ApiError, appIsBack, onDoubt } from '../src/api.ts';

/**
 * What the app answers with, in order. The last one is given for as long as it
 * is asked. 'nothing': cut off. 'silence': no answer, for as long as anybody waits.
 */
type Answer = { status: number; json?: unknown; page?: string } | 'nothing' | 'silence';
const NO_DATABASE: Answer = {
  status: 503,
  json: { error: 'The app cannot reach its database.', kind: 'database', reason: 'Nothing answers at its address.' },
};
/** Turned away at the door, before anything had been done. */
const TURNED_AWAY: Answer = {
  status: 503,
  json: { ...(NO_DATABASE as { json: object }).json, nothingDone: true },
};
const STARTING: Answer = { status: 503, json: { error: 'The app is starting up.', kind: 'starting' } };
/** The hosting company's own page, shown while the app is being restarted. */
const NOT_OURS: Answer = { status: 502, page: '<!DOCTYPE html><h1>Bad Gateway</h1>' };
const RUNS: Answer = { status: 200, json: { runs: [], activeRunId: 7 } };
const DELETED: Answer = { status: 200, json: { deleted: 1 } };

const AWAY = true;
const THERE_ALL_ALONG = false;

describe('a page that is open when the app goes away', () => {
  let answers: Answer[] = [];
  let asked: string[] = [];
  /** How many times somebody was told to find out whether the app can be used. */
  let doubts = 0;
  let stopTelling = () => {};
  const realFetch = globalThis.fetch;
  /** Let everything that is ready to happen, happen. */
  const settle = async () => {
    for (let n = 0; n < 5; n += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  const later = async (ms: number) => {
    await settle();
    mock.timers.tick(ms);
    await settle();
  };
  const aMomentLater = () => later(1_500);
  /** What became of it, without waiting for it. */
  const follow = <T>(request: Promise<T>) => {
    const outcome: { answer?: T; error?: ApiError } = {};
    request.then(
      (answer) => (outcome.answer = answer),
      (error: ApiError) => (outcome.error = error),
    );
    return outcome;
  };

  beforeEach(() => {
    asked = [];
    doubts = 0;
    mock.timers.enable({ apis: ['setTimeout'] });
    mock.method(console, 'warn', () => {});
    globalThis.fetch = (async (path: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${path}`);
      const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
      if (answer === 'nothing') throw new TypeError('Failed to fetch');
      if (answer === 'silence') {
        return await new Promise((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
        });
      }
      return new Response(answer.page ?? JSON.stringify(answer.json), { status: answer.status });
    }) as typeof fetch;
    stopTelling = onDoubt(() => (doubts += 1));
  });
  afterEach(async () => {
    // Nothing may be left waiting for the next test.
    answers = [RUNS];
    appIsBack(AWAY);
    await aMomentLater();
    stopTelling();
    mock.restoreAll();
    mock.timers.reset();
    globalThis.fetch = realFetch;
  });

  it('waits, and is answered once the app is back', async () => {
    answers = [NO_DATABASE, RUNS];
    const runs = follow(api.runs());
    await aMomentLater();
    assert.equal(doubts, 1);
    assert.deepEqual([asked.length, runs], [1, {}], 'not asked over and over: whoever draws the page does that');

    appIsBack(AWAY);
    await settle();
    assert.deepEqual(runs.answer, RUNS.json);
    assert.equal(asked.length, 2);
  });

  it('asks once for what it asks for every few seconds, however long that goes on', async () => {
    answers = [NO_DATABASE];
    const every = [api.runs()];
    await settle();
    for (let n = 0; n < 20; n += 1) every.push(api.runs());
    await settle();
    assert.equal(asked.length, 1);

    answers = [RUNS];
    appIsBack(AWAY);
    assert.deepEqual(await Promise.all(every), Array(21).fill(RUNS.json));
    assert.equal(asked.length, 2);
    await api.runs();
    assert.equal(asked.length, 3, 'and then as usual');
  });

  it('alarms nobody about one that was only cut off', async () => {
    for (const cut of ['nothing', NOT_OURS] satisfies Answer[]) {
      answers = [cut, RUNS];
      const runs = follow(api.runs());
      await aMomentLater();
      assert.deepEqual(runs.answer, RUNS.json);
    }
    assert.equal(doubts, 0);
  });

  it('has it looked into when it is cut off again', async () => {
    answers = ['nothing', NOT_OURS, RUNS];
    const runs = follow(api.runs());
    await aMomentLater();
    assert.equal(doubts, 1);
    appIsBack(AWAY);
    await settle();
    assert.deepEqual(runs.answer, RUNS.json);
  });

  it('gives up on something that fails every time although the app is there', async () => {
    answers = [NO_DATABASE];
    const runs = follow(api.runs());
    await settle();
    appIsBack(THERE_ALL_ALONG);
    await later(3_000);
    assert.equal(asked.length, 2, 'tried once more first');
    assert.deepEqual(runs, {});
    appIsBack(THERE_ALL_ALONG);
    await settle();
    assert.equal(runs.error?.kind, 'database');
    assert.equal(asked.length, 2);
  });

  describe('and says nothing at all', () => {
    it('has it looked into after ten seconds, and asks again if the app had gone', async () => {
      answers = ['silence', RUNS];
      const runs = follow(api.runs());
      await later(9_000);
      assert.equal(doubts, 0);
      await later(1_000);
      assert.equal(doubts, 1);
      assert.deepEqual([asked.length, runs], [1, {}]);

      appIsBack(AWAY);
      await aMomentLater();
      assert.deepEqual(runs.answer, RUNS.json);
      assert.equal(asked.length, 2);
    });

    it('goes on waiting for one that is only slow', async () => {
      answers = ['silence'];
      const runs = follow(api.runs());
      await later(10_000);
      appIsBack(THERE_ALL_ALONG);
      await later(60_000);
      assert.deepEqual([asked.length, runs], [1, {}]);

      answers = [RUNS];
      await later(5_000);
      await aMomentLater();
      assert.deepEqual(runs.answer, RUNS.json, 'and asks again in the end, or it would wait for ever');
      assert.equal(asked.length, 2);
    });

    it('tells whoever pressed a button, rather than leaving them to look at it', async () => {
      answers = ['silence'];
      const press = follow(api.deleteRun(1));
      await later(10_000);
      assert.equal(doubts, 1);
      appIsBack(AWAY);
      await later(109_000);
      assert.deepEqual(press, {});
      await later(1_000);
      assert.equal(press.error?.lost, true);
      assert.deepEqual(asked, ['DELETE /api/runs/1']);
    });

    it('waits longer for work that takes minutes', async () => {
      answers = ['silence'];
      const press = follow(api.importFeed(new File(['id'], 'feed.csv'), '197'));
      await later(14 * 60_000);
      assert.deepEqual(press, {});
      await later(60_000);
      assert.equal(press.error?.lost, true);
    });
  });

  it('never sends something to be done twice, because it may have been done', async () => {
    for (const [lost, why] of [
      ['nothing', "The app didn't answer"],
      [NOT_OURS, "The app didn't answer"],
      [NO_DATABASE, 'The app lost touch with its database'],
    ] satisfies [Answer, string][]) {
      asked = [];
      doubts = 0;
      answers = [lost, DELETED];
      await assert.rejects(api.deleteRun(1), {
        message: `${why}, so we can't tell whether that was done. Look before you press it again.`,
        lost: true,
      });
      assert.equal(doubts, 1);
      appIsBack(AWAY);
      await aMomentLater();
      assert.deepEqual(asked, ['DELETE /api/runs/1']);
    }
  });

  it('says so when nothing was done', async () => {
    answers = [TURNED_AWAY];
    await assert.rejects(api.deleteRun(1), {
      message: "The app can't reach its database, so that wasn't done. Press it again once it's back.",
      lost: false,
      nothingDone: true,
    });
  });

  it('sends it again by itself when doing it twice does no harm', async () => {
    answers = ['nothing', 'nothing', { status: 202, json: { productId: 12 } }];
    const lookup = follow(api.lookup('17331581'));
    await aMomentLater();
    assert.equal(doubts, 1);
    appIsBack(AWAY);
    await settle();
    assert.deepEqual(lookup.answer, { productId: 12 });
  });

  it('takes two people looking up two products for two, while it is away', async () => {
    answers = [NO_DATABASE, NO_DATABASE, { status: 202, json: { productId: 1 } }, { status: 202, json: { productId: 2 } }];
    const lookups = [follow(api.lookup('one')), follow(api.lookup('two'))];
    await settle();
    appIsBack(AWAY);
    await settle();
    assert.deepEqual(
      lookups.map((lookup) => lookup.answer),
      [{ productId: 1 }, { productId: 2 }],
    );
  });

  it('sends it once the app has started, if it was turned away before anything was done', async () => {
    answers = [STARTING, DELETED];
    const press = follow(api.deleteRun(1));
    await settle();
    assert.equal(doubts, 1);
    appIsBack(AWAY);
    await settle();
    assert.deepEqual(press.answer, { deleted: 1 });
    assert.equal(asked.length, 2);
  });

  it('passes on every other failure as it always did', async () => {
    for (const status of [400, 404, 409, 429, 500]) {
      answers = [{ status, json: { error: 'No.' } }];
      await assert.rejects(api.runs(), { message: 'No.', status });
    }
    answers = [{ status: 413, page: '<h1>Too large</h1>' }];
    await assert.rejects(api.runs(), { message: 'The server sent back something unexpected (HTTP 413).', kind: undefined });
    assert.equal(doubts, 0);
  });

  it('does not take a page for an answer', async () => {
    // A company network that wants somebody to sign in answers like this, with a 200.
    answers = [{ status: 200, page: '<html>Sign in to the network</html>' }, RUNS];
    const runs = follow(api.runs());
    await aMomentLater();
    assert.deepEqual(runs.answer, RUNS.json);
  });

  it('answers whoever asks whether it is back straight away, or nobody would ever find out', async () => {
    answers = [NO_DATABASE];
    await assert.rejects(api.session(), { kind: 'database', reason: 'Nothing answers at its address.' });
    answers = ['nothing'];
    await assert.rejects(api.session(), { kind: 'app', reason: 'It did not answer.' });
    answers = ['silence'];
    const session = follow(api.session());
    await later(20_000);
    assert.equal(session.error?.kind, 'app');
  });
});
