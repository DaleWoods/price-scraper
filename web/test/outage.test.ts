import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { api, ApiError, appIsBack, onUnusable } from '../src/api.ts';

/** What the app answers with, in order. The last one is given for as long as it is asked. */
type Answer = { status: number; json?: unknown; page?: string } | 'nothing';
const NO_DATABASE: Answer = {
  status: 503,
  json: { error: 'The app cannot reach its database.', kind: 'database', reason: 'Nothing answers at its address.' },
};
const STARTING: Answer = { status: 503, json: { error: 'The app is starting up.', kind: 'starting' } };
/** The hosting company's own page, shown while the app is being restarted. */
const NOT_OURS: Answer = { status: 502, page: '<!DOCTYPE html><h1>Bad Gateway</h1>' };
const RUNS: Answer = { status: 200, json: { runs: [], activeRunId: 7 } };

describe('a page that is open when the app goes away', () => {
  let answers: Answer[] = [];
  let asked: string[] = [];
  let told: string[] = [];
  let stopTelling = () => {};
  const realFetch = globalThis.fetch;
  /** Let everything that is ready to happen, happen. */
  const settle = async () => {
    for (let n = 0; n < 5; n += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  const aMomentLater = async () => {
    await settle();
    mock.timers.tick(1_500);
    await settle();
  };

  beforeEach(() => {
    asked = [];
    told = [];
    mock.timers.enable({ apis: ['setTimeout'] });
    mock.method(console, 'warn', () => {});
    globalThis.fetch = (async (path: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${path}`);
      const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
      if (answer === 'nothing') throw new TypeError('Failed to fetch');
      return new Response(answer.page ?? JSON.stringify(answer.json), { status: answer.status });
    }) as typeof fetch;
    stopTelling = onUnusable((why) => told.push(why.kind!));
  });
  afterEach(async () => {
    // Nothing may be left waiting for the next test.
    answers = [RUNS];
    appIsBack();
    await aMomentLater();
    stopTelling();
    mock.restoreAll();
    mock.timers.reset();
    globalThis.fetch = realFetch;
  });

  it('says why, waits, and is answered once the app is back', async () => {
    answers = [NO_DATABASE, RUNS];
    let runs: unknown;
    void api.runs().then((response) => (runs = response));
    await aMomentLater();
    assert.deepEqual(told, ['database']);
    assert.deepEqual([asked.length, runs], [1, undefined], 'not asked over and over: whoever draws the page does that');

    appIsBack();
    await settle();
    assert.deepEqual(runs, RUNS.json);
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
    appIsBack();
    assert.deepEqual(await Promise.all(every), Array(21).fill(RUNS.json));
    assert.equal(asked.length, 2);
    await api.runs();
    assert.equal(asked.length, 3, 'and then as usual');
  });

  it('alarms nobody about one that was only cut off', async () => {
    for (const cut of ['nothing', NOT_OURS] satisfies Answer[]) {
      answers = [cut, RUNS];
      const runs = api.runs();
      await aMomentLater();
      assert.deepEqual(await runs, RUNS.json);
    }
    assert.deepEqual(told, []);
  });

  it('says so when it is cut off again', async () => {
    answers = ['nothing', NOT_OURS, RUNS];
    const runs = api.runs();
    await aMomentLater();
    assert.deepEqual(told, ['app']);
    appIsBack();
    assert.deepEqual(await runs, RUNS.json);
  });

  it('gives up on something that fails every time although the app is there', async () => {
    answers = [NO_DATABASE];
    const runs = assert.rejects(api.runs(), (err: ApiError) => err.kind === 'database');
    for (let n = 0; n < 3; n += 1) {
      await settle();
      appIsBack();
    }
    await runs;
    assert.equal(asked.length, 4);
  });

  it('never sends something to be done twice, because it may have been done', async () => {
    for (const lost of ['nothing', NOT_OURS, NO_DATABASE] satisfies Answer[]) {
      asked = [];
      told = [];
      answers = [lost, { status: 200, json: { deleted: 1 } }];
      await assert.rejects(api.deleteRun(1), ApiError);
      assert.equal(told.length, 1);
      appIsBack();
      await aMomentLater();
      assert.deepEqual(asked, ['DELETE /api/runs/1']);
    }
  });

  it('sends it once the app has started, if it was turned away before anything was done', async () => {
    answers = [STARTING, { status: 200, json: { deleted: 1 } }];
    const done = api.deleteRun(1);
    await settle();
    assert.deepEqual(told, ['starting']);
    appIsBack();
    assert.deepEqual(await done, { deleted: 1 });
    assert.equal(asked.length, 2);
  });

  it('passes on every other failure as it always did', async () => {
    for (const status of [400, 404, 409, 429, 500]) {
      answers = [{ status, json: { error: 'No.' } }];
      await assert.rejects(api.runs(), { message: 'No.', status });
    }
    answers = [{ status: 413, page: '<h1>Too large</h1>' }];
    await assert.rejects(api.runs(), { message: 'The server sent back something unexpected (HTTP 413).', kind: undefined });
    assert.deepEqual(told, []);
  });

  it('does not take a page for an answer', async () => {
    // A company network that wants somebody to sign in answers like this, with a 200.
    answers = [{ status: 200, page: '<html>Sign in to the network</html>' }, RUNS];
    const runs = api.runs();
    await aMomentLater();
    assert.deepEqual(await runs, RUNS.json);
  });

  it('answers whoever asks whether it is back straight away, or nobody would ever find out', async () => {
    answers = [NO_DATABASE];
    await assert.rejects(api.session(), { kind: 'database', reason: 'Nothing answers at its address.' });
    answers = ['nothing'];
    await assert.rejects(api.session(), { kind: 'app', reason: 'It did not answer.' });
    assert.deepEqual(told, []);
  });
});
