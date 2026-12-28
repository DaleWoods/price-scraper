/**
 * The real app, opened at any page, with a server that says what the test tells
 * it to and a clock that only moves when the test moves it.
 *
 * It is for what only shows on a page that has been open for a while: a check
 * being followed, an answer that comes late or not at all, a button pressed
 * while the app is away. What a page looks like is for a real browser.
 */
import './dom.ts';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from '../../src/App.tsx';
import { ToastProvider } from '../../src/components/ui.tsx';

/** Something the server does other than answer with JSON and a 200. */
export class Reply {
  constructor(
    readonly how: { status: number; json: unknown } | 'cut off' | 'silence',
  ) {}
}
export const fails = (status: number, error = 'Something went wrong in the app. Try again in a moment.', more: object = {}) =>
  new Reply({ status, json: { error, ...more } });
export const cutOff = new Reply('cut off');
/** No answer, for as long as the page waits for one. */
export const silence = new Reply('silence');
export const noDatabase = fails(503, 'The app cannot reach its database.', { kind: 'database', reason: 'Nothing answers.' });

type Answer = unknown | Promise<unknown>;
/** By "GET /api/path", without what comes after a question mark: what to answer, or how to work it out. */
export type Answers = Record<string, Answer | ((query: URLSearchParams, body: unknown) => Answer)>;

export const SITES = [
  { code: '197', name: 'Goldsmiths', priced: 10 },
  { code: '439', name: 'Mappin & Webb', priced: 10 },
];
export const ADMIN = { id: 1, name: 'Alex Admin', email: 'alex@example.com', isAdmin: true };
export const signedIn = { state: 'signed_in', person: ADMIN, appPasswordWorks: false };
export const signedOut = { state: 'signed_out', person: null, appPasswordWorks: false };

/** A server with nothing on it but its Admin: every page opens. */
const NOTHING_YET: Answers = {
  'GET /api/auth/session': signedIn,
  'GET /api/admin/fascias': { fascias: SITES },
  'GET /api/admin/status': {
    catalogue: { products: 0, brands: 0, delisted: 0, lastImportedAt: null },
    matching: { productsMatched: 0 },
    runs: { total: 0, lastRunAt: null, lastRunStatus: null },
    competitors: { enabled: 0, total: 0 },
    observations: { total: 0, lastObservedAt: null },
    fasciaCoverage: [],
    schema: { migrations: [] },
  },
  'GET /api/admin/schedule': { enabled: false, at: '03:00', timeZone: 'Europe/London', lastRunAt: null },
  'GET /api/admin/feed-source': { configured: false, patterns: [], files: [] },
  'GET /api/admin/fetch-feeds': { running: false, startedAt: null, report: null, error: null },
  'GET /api/admin/catalogues': { competitors: [], refreshDays: 7 },
  'GET /api/admin/scrape-health': { competitors: [] },
  'GET /api/alerts': { alerts: [], total: 0 },
  'GET /api/alerts/settings': {
    undercutMinPct: 0, undercutMinAbs: 0, priceDropEnabled: true, priceDropMinPct: 5, listingGoneEnabled: true,
  },
  'GET /api/competitors': { competitors: [] },
  'GET /api/people': { people: [{ ...ADMIN, state: 'active', linkExpiresAt: null, lastSeenAt: null }] },
  'GET /api/people/activity': { activity: [] },
  'GET /api/products/facets': { brands: ['Omega', 'Tudor'], categories: ['Watches'] },
  'GET /api/runs': { runs: [], activeRunId: null },
  'GET /api/runs/progress': { running: false, progress: null },
  'GET /api/lookup/recent': { recent: [] },
  'GET /api/lookup/batches': { batches: [] },
  'GET /api/comparison': { rows: [], total: 0, products: 0, counts: {}, competitors: [] },
  'GET /api/report/changes': {
    days: 1, site: null, all: 0, total: 0, counts: {}, changes: [], products: [], competitors: [], read: [],
  },
  'GET /api/report/evidence': fails(500),
};

export interface OpenApp {
  /** Everything asked of the server since, as "GET /api/path?query". */
  asked: string[];
  /** Change what the server says from now on. */
  serve: (answers: Answers) => void;
  /** Let this much time go by. */
  later: (ms: number) => Promise<void>;
  /** What is on the page, as text. */
  text: () => string;
  /** Hold the page to saying something, or to not saying it. */
  says: (words: string | RegExp) => void;
  doesNotSay: (words: string | RegExp) => void;
  /** A box or a menu, by its label. */
  field: (label: string) => HTMLInputElement;
  fill: (label: string, value: string) => Promise<void>;
  /** A button or a link, by its words. */
  press: (words: string) => Promise<void>;
  /** Anything else, such as a row of a table, by what it starts with. */
  click: (words: string) => Promise<void>;
  find: (selector: string) => HTMLElement | null;
  upload: (selector: string, file: File) => Promise<void>;
  close: () => Promise<void>;
}

const plain = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim();

/** Let everything that is ready to happen, happen: answers arriving, and the page drawing them. */
const settle = async () => {
  for (let n = 0; n < 12; n += 1) await new Promise((resolve) => setImmediate(resolve));
};

export async function openApp(path: string, answers: Answers = {}): Promise<OpenApp> {
  const told: Answers = { ...NOTHING_YET, ...answers };
  const asked: string[] = [];
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: new Date('2026-12-28T09:00:00Z') });
  mock.method(console, 'warn', () => {});
  const fetchMock = mock.method(globalThis, 'fetch', async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, 'http://localhost');
    const what = `${init.method ?? 'GET'} ${url.pathname}`;
    asked.push(what + url.search);
    const answer = told[what];
    assert.notEqual(answer, undefined, `the test has no answer for ${what}`);
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    const given: unknown = await (typeof answer === 'function' ? answer(url.searchParams, body) : answer);
    if (!(given instanceof Reply)) return new Response(JSON.stringify(given));
    if (given.how === 'cut off') throw new TypeError('Failed to fetch');
    if (given.how === 'silence') {
      return await new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
      });
    }
    return new Response(JSON.stringify(given.how.json), { status: given.how.status });
  });

  window.history.replaceState(null, '', path);
  const at = document.createElement('div');
  document.body.append(at);
  let root: Root | null = createRoot(at);
  const doing = (work: () => void) =>
    act(async () => {
      work();
      await settle();
    });
  await doing(() => root!.render(createElement(BrowserRouter, null, createElement(ToastProvider, null, createElement(App)))));

  const text = () => plain(at.textContent);
  const has = (words: string | RegExp) => (typeof words === 'string' ? text().includes(words) : words.test(text()));
  const labelled = (label: string): HTMLInputElement => {
    const found = [...at.querySelectorAll('label')].find((one) => plain(one.textContent) === label);
    const box = found
      ? (document.getElementById(found.htmlFor) ?? found.querySelector('input, select'))
      : at.querySelector(`[aria-label="${label}"]`);
    assert.ok(box, `there is nothing labelled "${label}" on the page: ${text().slice(0, 600)}`);
    return box as HTMLInputElement;
  };

  return {
    asked,
    serve: (more) => void Object.assign(told, more),
    // In small steps, because an answer can set off the next wait.
    later: async (ms) => {
      for (let left = ms; left > 0; left -= 250) await doing(() => mock.timers.tick(Math.min(left, 250)));
    },
    text,
    says: (words) => assert.ok(has(words), `the page should say ${words}. It says: ${text().slice(0, 1500)}`),
    doesNotSay: (words) => assert.ok(!has(words), `the page should not say ${words}. It says: ${text().slice(0, 1500)}`),
    field: labelled,
    fill: async (label, value) => {
      const box = labelled(label);
      await doing(() => {
        // As a browser would: React only takes notice of a value it did not put there itself.
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value')!.set!.call(box, value);
        box.dispatchEvent(new Event(box.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      });
    },
    press: async (words) => {
      const button = [...at.querySelectorAll('button, a')].find(
        (one) => plain(one.textContent) === words || one.getAttribute('aria-label') === words,
      ) as HTMLButtonElement | undefined;
      assert.ok(button, `there is no "${words}" to press: ${text().slice(0, 1500)}`);
      assert.ok(!button.disabled, `"${words}" cannot be pressed`);
      await doing(() => button.click());
    },
    click: async (words) => {
      const row = [...at.querySelectorAll('tr')].find((one) => plain(one.textContent).startsWith(words));
      assert.ok(row, `there is no row starting "${words}": ${text().slice(0, 1500)}`);
      await doing(() => (row as HTMLElement).click());
    },
    find: (selector) => at.querySelector(selector),
    upload: async (selector, file) => {
      const box = at.querySelector(selector) as HTMLInputElement;
      assert.ok(box, `there is no ${selector} on the page`);
      Object.defineProperty(box, 'files', { value: [file], configurable: true });
      await doing(() => void box.dispatchEvent(new Event('change', { bubbles: true })));
    },
    close: async () => {
      await doing(() => root?.unmount());
      root = null;
      at.remove();
      fetchMock.mock.restore();
      mock.restoreAll();
      mock.timers.reset();
    },
  };
}
