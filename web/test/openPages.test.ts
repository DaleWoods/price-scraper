import { cutOff, fails, noDatabase, openApp, Reply, signedIn, signedOut, silence, type Answers, type OpenApp } from './helpers/app.ts';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

/**
 * Pages that have been open for a while. Every fault here was a real one, found
 * by leaving a page open while a check ran, the app restarted, or an answer got
 * lost on its way.
 */

let app: OpenApp;
const open = async (path: string, answers?: Answers) => (app = await openApp(path, answers));
afterEach(() => app.close());

const queriesOf = (path: string) =>
  app.asked.filter((one) => one.startsWith(`GET ${path}?`)).map((one) => new URLSearchParams(one.split('?')[1]));
const timesAsked = (what: string) => app.asked.filter((one) => one.split('?')[0] === what).length;

const BB = { id: 1, slug: 'bb', name: 'Beaverbrooks', hasLogo: false };
const EJ = { id: 2, slug: 'ej', name: 'Ernest Jones', hasLogo: false };

/** A page of All products. */
const products = (...names: string[]) => ({
  total: names.length,
  products: names.length,
  counts: { not_checked: names.length },
  competitors: [BB, EJ],
  rows: names.map((name, index) => ({
    product: { id: index + 1, internal_sku: `1733000${index}`, brand: 'Omega', product_name: name, our_price: 100, our_product_url: null },
    standing: 'not_checked',
    competitors: [],
    listedNoPrice: [],
    couldNotCheck: [],
    lookedFor: [],
  })),
});

const CHECK_RUNNING = {
  running: true,
  progress: { kind: 'full', startedAt: '2026-12-28T08:00:00Z', finishedAt: null, competitors: [] },
};

/** One product being checked, or checked. */
const result = (running: boolean, theirs: object) => ({
  product: { id: 7, sku: '17330441', name: 'Seamaster', brand: 'Omega', price: 100 },
  running,
  checkedAt: '2026-12-28T08:59:00Z',
  standing: running ? 'checking' : 'not_sold',
  cheapest: null,
  competitors: [{ slug: 'bb', name: 'Beaverbrooks', price: null, ...theirs }],
});
const CHECKING = result(true, { status: 'checking' });
const CHECKED = result(false, { status: 'not_found' });

const run = (id: number, status: string, more = {}) => ({
  id, status, trigger: 'full', started_by: 'Sam', ok_count: 1, error_count: 0, skipped_count: 0,
  started_at: '2026-12-28T08:00:00Z', finished_at: null, error: null, ...more,
});

describe('while a check is running', () => {
  for (const [page, path] of [
    ['/comparison', '/api/comparison'],
    ['/report', '/api/report/changes'],
  ] as const) {
    it(`the table on ${page} keeps to what has been chosen`, async () => {
      await open(page, { 'GET /api/runs/progress': CHECK_RUNNING });
      await app.fill('Our site', '439');
      await app.fill('Brand', 'Tudor');
      await app.fill('Search', 'pelagos');
      await app.later(500);
      const before = queriesOf(path).length;
      await app.later(100_000);
      const since = queriesOf(path).slice(before);
      assert.ok(since.length >= 3, `it is loaded again while the check runs, but was only ${since.length} times`);
      for (const query of since) {
        assert.deepEqual([query.get('fascia'), query.get('brand'), query.get('search')], ['439', 'Tudor', 'pelagos']);
      }
    });
  }

  it('a product somebody is reading about stays open when the check takes it off the list', async () => {
    await open('/comparison', {
      'GET /api/runs/progress': CHECK_RUNNING,
      'GET /api/comparison': products('Seamaster', 'Speedmaster'),
      'GET /api/products/2/coverage': { competitors: [] },
      'GET /api/products/2/history': { observations: [] },
    });
    await app.later(500);
    await app.press('Speedmaster');
    app.serve({ 'GET /api/comparison': products('Seamaster') });
    await app.later(60_000);
    app.says('1 product ·');
    assert.match(app.find('.drawer')!.textContent!, /Speedmaster/);
    await app.press('Close');
    assert.equal(app.find('.drawer'), null);
    app.doesNotSay('Speedmaster');
  });

  it('Check history notices one it was not told about', async () => {
    await open('/runs', { 'GET /api/runs': { runs: [run(1, 'failed')], activeRunId: null } });
    app.says('#1');
    app.serve({ 'GET /api/runs': { runs: [run(2, 'running', { trigger: 'resumed' }), run(1, 'failed')], activeRunId: 2 } });
    await app.later(16_000);
    app.says('Check #2 is running');
    app.says('carried on after a restart');
  });

  it('the detail of a check is that of the one pressed last', async () => {
    let first: (answer: unknown) => void;
    const detail = (id: number, name: string) => ({
      run: run(id, 'completed'),
      items: [{ id, status: 'ok', product_name: name, internal_sku: null, error: null, url: null, duration_ms: 1 }],
    });
    await open('/runs', {
      'GET /api/runs': { runs: [run(2, 'completed'), run(1, 'completed')], activeRunId: null },
      'GET /api/runs/1': new Promise((answer) => (first = answer)),
      'GET /api/runs/2': detail(2, 'Speedmaster'),
    });
    await app.click('#1');
    app.says('Check #1, product by product');
    await app.click('#2');
    app.says('Speedmaster');
    first!(detail(1, 'Seamaster'));
    await app.later(500);
    app.says('Speedmaster');
    app.doesNotSay('Seamaster');
  });
});

describe('something that could not be loaded', () => {
  it('is asked for again without anybody pressing anything', async () => {
    await open('/comparison', { 'GET /api/comparison': fails(500) });
    await app.later(500);
    app.says('Could not load the prices');
    app.says('Something went wrong in the app. Trying again…');
    app.serve({ 'GET /api/comparison': products('Seamaster') });
    await app.later(8_500);
    app.says('Seamaster');
    app.doesNotSay('Could not load');
  });

  it('does not stop a product being followed', async () => {
    await open('/check?product=7', { 'GET /api/lookup/7': CHECKING });
    app.says('Checking every competitor');
    app.serve({ 'GET /api/lookup/7': fails(500) });
    await app.later(3_000);
    app.says('The prices below may not be up to date');
    app.serve({ 'GET /api/lookup/7': CHECKED });
    await app.later(8_500);
    app.says('No competitor sells this exact product');
    app.doesNotSay('may not be up to date');
    const looks = timesAsked('GET /api/lookup/7');
    await app.later(60_000);
    assert.equal(timesAsked('GET /api/lookup/7'), looks, 'and it is left alone once it is done');
  });

  it("is not taken for there being none of it, in a product's panel", async () => {
    await open('/comparison', {
      'GET /api/comparison': products('Seamaster'),
      'GET /api/products/1/coverage': fails(500),
      'GET /api/products/1/history': fails(500),
    });
    await app.later(500);
    await app.press('Seamaster');
    app.says("This couldn't be loaded");
    app.doesNotSay('No competitors switched on');
    app.serve({
      'GET /api/products/1/coverage': {
        competitors: [{ competitorId: 1, competitorSlug: 'bb', competitorName: 'Beaverbrooks', status: 'not_sold', reason: 'Nothing they list has the same barcode.' }],
      },
      'GET /api/products/1/history': { observations: [] },
    });
    await app.later(8_500);
    app.says('Nothing they list has the same barcode.');
    app.doesNotSay("couldn't be loaded");
  });

  it('is not taken for there being none of it, on Admin', async () => {
    const pieces = ['competitors', 'status', 'scrape-health', 'catalogues', 'schedule'];
    await open('/admin', {
      ...Object.fromEntries(pieces.map((piece) => [`GET /api/admin/${piece}`, fails(500)])),
      'GET /api/competitors': fails(500),
      'GET /api/alerts/settings': fails(500),
      'GET /api/people': fails(500),
      'GET /api/people/activity': fails(500),
    });
    app.doesNotSay('No competitors are switched on');
    app.doesNotSay('Nothing yet');
    assert.equal(app.text().split("This couldn't be loaded").length - 1, 8);
  });

  it("is said in the menu of our sites, which fills itself once it can", async () => {
    await open('/comparison', { 'GET /api/admin/fascias': fails(500) });
    app.says("Couldn't be loaded. Trying again…");
    await app.later(500);
    assert.equal(timesAsked('GET /api/comparison'), 1, 'the prices are shown even so');
    app.serve({ 'GET /api/admin/fascias': { fascias: [{ code: '439', name: 'Mappin & Webb', priced: 5 }] } });
    await app.later(8_500);
    app.says('Mappin & Webb');
    assert.equal(queriesOf('/api/comparison').at(-1)!.get('fascia'), '439');
  });

  it('is not asked for again when there is no such thing', async () => {
    await open('/check?product=7', { 'GET /api/lookup/7': fails(404, 'No such product.') });
    app.says('That product is no longer in the app');
    await app.later(60_000);
    assert.equal(timesAsked('GET /api/lookup/7'), 1);
  });

  it('and a list that has been deleted is taken out of the address', async () => {
    await open('/check?list=3', {
      'GET /api/lookup/batch/3': {
        id: 3, fileName: 'rings.xlsx', status: 'checking', total: 1, processed: 1, unresolved: [], message: null,
        createdAt: '2026-12-28T08:59:00Z', runId: null, products: [CHECKING],
      },
    });
    app.says('rings.xlsx');
    app.serve({ 'GET /api/lookup/batch/3': fails(404, 'No such list.') });
    await app.later(3_500);
    app.says('That list has been deleted');
    app.doesNotSay('rings.xlsx');
    assert.equal(window.location.search, '');
    const looks = timesAsked('GET /api/lookup/batch/3');
    await app.later(30_000);
    assert.equal(timesAsked('GET /api/lookup/batch/3'), looks);
  });

  it('is only looked at again when somebody asks, where looking means signing in somewhere', async () => {
    await open('/admin', { 'GET /api/admin/feed-source': fails(502, 'The feed server said no.') });
    app.says('The feed server said no.');
    await app.later(60_000);
    assert.equal(timesAsked('GET /api/admin/feed-source'), 1);
    app.serve({ 'GET /api/admin/feed-source': { configured: true, protocol: 'sftp', directory: '/feeds', patterns: [], files: [] } });
    await app.press('Look again');
    app.says('sftp://…/feeds');
    app.doesNotSay('The feed server said no.');
  });
});

describe('an answer that comes late', () => {
  it('does not take the place of a newer one', async () => {
    const alert = (sku: string) => ({
      alerts: [{ id: 1, type: 'undercut', state: 'open', internal_sku: sku, product_name: sku, competitor_name: 'BB', competitor_slug: 'bb', message: '' }],
      total: 1,
    });
    let late: (answer: unknown) => void;
    await open('/alerts', {
      'GET /api/alerts': (query) => {
        if (query.get('state') === 'resolved') return new Promise((answer) => (late = answer));
        return alert(query.get('state') === 'all' ? 'in all of them' : 'still open');
      },
    });
    await app.fill('Which alerts', 'resolved');
    await app.fill('Which alerts', 'all');
    app.says('in all of them');
    late!(alert('no longer true'));
    await app.later(500);
    app.says('in all of them');
    assert.doesNotMatch(app.find('tbody')!.textContent!, /no longer true/);
  });
});

describe('something pressed whose answer is lost', () => {
  const sam = { id: 2, name: 'Sam Taylor', email: 'sam@example.com', isAdmin: false, state: 'waiting', linkExpiresAt: '2027-01-04T09:00:00Z', lastSeenAt: null };

  it('sends whoever is adding somebody to look for them on the list, which has them', async () => {
    await open('/admin', { 'POST /api/people': cutOff });
    await app.fill('Name', 'Sam Taylor');
    await app.fill('Email address', 'sam@example.com');
    app.serve({ 'GET /api/people': { people: [sam] } });
    await app.press('Add person');
    app.says("If they're on the list below, they were added");
    app.says("Hasn't used their link yet");
    assert.equal(timesAsked('POST /api/people'), 1);
  });

  it('shows whether a check was deleted', async () => {
    await open('/runs', { 'GET /api/runs': { runs: [run(1, 'completed')], activeRunId: null }, 'DELETE /api/runs/1': cutOff });
    app.serve({ 'GET /api/runs': { runs: [], activeRunId: null } });
    await app.press('Delete');
    app.says("we can't tell whether that was done");
    app.doesNotSay('#1');
    await app.later(60_000);
    assert.equal(timesAsked('DELETE /api/runs/1'), 1);
  });

  it('does not call a feed a failure that may have been loaded', async () => {
    await open('/import', { 'POST /api/products/import-feed': cutOff });
    await app.upload('input[type=file]', new File(['id'], 'goldsmiths.csv'));
    app.says("We can't tell whether that feed was loaded");
    app.serve({ 'POST /api/products/import-feed': fails(400, 'That file is for another site.') });
    await app.upload('input[type=file]', new File(['id'], 'goldsmiths.csv'));
    app.says('That feed was not loaded');
    app.says('That file is for another site.');
  });

  it('cannot be pressed again while it is being started, which waits for the app', async () => {
    const starting = new Reply({ status: 503, json: { error: 'The app is starting up.', kind: 'starting' } });
    for (const [page, button] of [['/check', 'Check every product now'], ['/runs', 'Start check']] as const) {
      await open(page, { 'GET /api/runs/progress': { progress: null, running: false } });
      app.serve({ 'GET /api/auth/session': starting, 'POST /api/runs': starting });
      await app.press(button);
      await app.later(3_000);
      app.says('Starting…');
      app.doesNotSay(button);
      app.serve({ 'GET /api/auth/session': signedIn, 'POST /api/runs': { run: run(4, 'running') } });
      await app.later(10_000);
      app.doesNotSay('Starting…');
      app.doesNotSay('Could not start');
      assert.equal(app.asked.filter((one) => one === 'POST /api/runs').length, 2, 'turned away once, then started');
      await app.close();
    }
  });

  it('is sent again when that does no harm: a new link, and a switch', async () => {
    const bb = (enabled: boolean) => ({ competitors: [{ id: 1, slug: 'bb', display_name: 'Beaverbrooks', brands: [], enabled, base_url: 'https://bb.test' }] });
    await open('/admin', {
      'GET /api/people': { people: [sam] },
      'GET /api/competitors': bb(true),
      'POST /api/people/2/link': cutOff,
      'PATCH /api/competitors/bb': cutOff,
    });
    await app.press('New link');
    app.serve({
      'POST /api/people/2/link': { person: sam, link: { token: 'the-second-one', expiresAt: '2027-01-04T09:00:00Z' } },
    });
    await app.later(3_000);
    app.says('Now send Sam Taylor this link');
    assert.match(app.find<HTMLInputElement>('.one-time-link input')!.value, /#the-second-one$/);

    await app.press('Switch off');
    app.serve({ 'PATCH /api/competitors/bb': { competitor: {} }, 'GET /api/competitors': bb(false) });
    await app.later(3_000);
    app.says('0 of 1 are switched on');
    app.doesNotSay("we can't tell");
  });

  it('is sent again when that does no harm: a product to check', async () => {
    let sent = 0;
    await open('/check', {
      'POST /api/lookup': () => ((sent += 1) < 3 ? cutOff : { productId: 7 }),
      'GET /api/lookup/7': CHECKED,
    });
    await app.fill('Product to check', '17330441');
    await app.press('Check prices');
    app.says('Starting…');
    await app.later(5_000);
    app.says('Seamaster');
    assert.equal(sent, 3);
  });
});

describe('collecting the feeds', () => {
  const GOING = { running: true, startedAt: '2026-12-28T08:59:00Z', finishedAt: null, report: null, error: null, progress: [] };

  it('is followed by the page that is open, and by no other', async () => {
    await open('/check', { 'GET /api/admin/fetch-feeds': GOING });
    for (let visit = 0; visit < 5; visit += 1) {
      app.says('Collecting…');
      await app.press('📖User guide');
      await app.press('🔎Check prices');
    }
    await app.press('📖User guide');
    await app.later(5_000);
    const looks = timesAsked('GET /api/admin/fetch-feeds');
    await app.later(60_000);
    assert.equal(timesAsked('GET /api/admin/fetch-feeds'), looks);
  });

  it('says so when a restart cut it off', async () => {
    await open('/check', { 'GET /api/admin/fetch-feeds': GOING });
    app.serve({ 'GET /api/admin/fetch-feeds': { running: false, startedAt: null, finishedAt: null, report: null, error: null } });
    await app.later(3_000);
    app.says('The app restarted before every feed had been collected. Collect them again');
  });
});

describe('when the app goes away', () => {
  it('a page says so, and then has what it was waiting for', async () => {
    await open('/comparison', { 'GET /api/comparison': products('Seamaster') });
    await app.later(500);
    app.serve({ 'GET /api/auth/session': noDatabase, 'GET /api/comparison': noDatabase });
    await app.fill('Search', 'speed');
    await app.later(500);
    app.says("The app can't reach its database. Nothing answers.");
    app.says('Seamaster');

    app.serve({ 'GET /api/auth/session': signedIn, 'GET /api/comparison': products('Speedmaster') });
    await app.later(10_500);
    app.says('Speedmaster');
    app.doesNotSay("The app can't reach its database");
  });

  it('one thing that fails while everything else works is not the app being away', async () => {
    await open('/comparison', { 'GET /api/runs/progress': new Reply({ status: 502, json: { error: 'No.', kind: 'app' } }) });
    for (let n = 0; n < 40; n += 1) {
      await app.later(2_000);
      assert.equal(app.find('.trouble-bar'), null);
    }
  });

  it('silence is noticed, and is over when it is over', async () => {
    await open('/comparison', { 'GET /api/runs/progress': CHECK_RUNNING });
    await app.later(500);
    app.serve({
      'GET /api/auth/session': silence,
      'GET /api/comparison': silence,
      'GET /api/runs/progress': silence,
    });
    await app.fill('Search', 'seamaster');
    await app.later(35_000);
    app.says("Can't reach the app.");
    const asked = app.asked.length;
    await app.later(10 * 60_000);
    assert.ok(app.asked.length - asked < 60, `questions pile up: ${app.asked.length - asked} in ten minutes`);

    app.serve({
      'GET /api/auth/session': signedIn,
      'GET /api/comparison': products('Seamaster'),
      'GET /api/runs/progress': CHECK_RUNNING,
    });
    await app.later(30_000);
    app.says('Seamaster');
    app.doesNotSay("Can't reach the app.");
    app.says('Checking every product');
  });

  it('a question that was lost while the app was there all along is asked again', async () => {
    await open('/runs', { 'GET /api/runs': silence });
    await app.later(74_000);
    assert.equal(app.find('.trouble-bar'), null);
    app.serve({ 'GET /api/runs': { runs: [run(1, 'completed')], activeRunId: null } });
    await app.later(4_000);
    app.says('#1');
  });
});

describe('getting in', () => {
  it('whoever has been signed out is asked to sign in', async () => {
    await open('/runs', {});
    app.serve({ 'GET /api/auth/session': signedOut, 'GET /api/runs': fails(401, 'Sign in to carry on.') });
    await app.later(16_000);
    app.says("I'm an Admin and I'm locked out");
  });

  it('signing in goes through by itself once the database is back', async () => {
    await open('/check', { 'GET /api/auth/session': signedOut, 'POST /api/auth/login': noDatabase });
    await app.fill('Email address', 'alex@example.com');
    await app.fill('Password', 'a long password');
    app.serve({ 'GET /api/auth/session': noDatabase });
    await app.press('Sign in');
    app.says("The app can't reach its database.");
    let in_ = false;
    app.serve({
      'POST /api/auth/login': () => ((in_ = true), { person: signedIn.person }),
      'GET /api/auth/session': () => (in_ ? signedIn : signedOut),
    });
    await app.later(11_000);
    app.says('Sign out');
    assert.equal(timesAsked('POST /api/auth/login'), 2);
  });

  it('somebody let back in whose answer was lost is told that it worked', async () => {
    let used = false;
    await open('/check', {
      'GET /api/auth/session': () => ({ ...signedOut, appPasswordWorks: !used }),
      'POST /api/auth/set-up': () => ((used = true), cutOff),
    });
    await app.press("I'm an Admin and I'm locked out");
    app.says('Get back in');
    for (const [label, value] of [['App password', 'new one'], ['Your name', 'Alex'], ['Your email address', 'alex@example.com'], ['Choose a password of your own', 'a long password']] as const) {
      await app.fill(label, value);
    }
    await app.press('Let me in');
    app.says('The app password has just been used');
    app.doesNotSay("hasn't changed yet");
  });

  it('a one-time link is looked up again', async () => {
    let looks = 0;
    await open('/welcome#abc', {
      'GET /api/auth/session': signedOut,
      'POST /api/auth/link': () => ((looks += 1) === 1 ? cutOff : { name: 'Sam Taylor', email: 'sam@example.com', hasPassword: false }),
    });
    await app.later(2_000);
    app.says('Welcome, Sam');
  });

  it('a link used a moment ago says to sign in with the password just chosen', async () => {
    await open('/welcome#abc', {
      'GET /api/auth/session': signedOut,
      'POST /api/auth/link': { name: 'Sam Taylor', email: 'sam@example.com', hasPassword: false },
      'POST /api/auth/link/accept': cutOff,
    });
    await app.fill('Choose a password', 'a long password');
    await app.press('Save and sign in');
    app.says("The app didn't answer. Press the button again in a moment.");
    app.serve({ 'POST /api/auth/link/accept': fails(404, 'This link has been used.') });
    await app.press('Save and sign in');
    app.says("If you've already chosen a password with it, sign in with that.");
  });
});
