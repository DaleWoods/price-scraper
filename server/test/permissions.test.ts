import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import express, { type Router } from 'express';
import { ROUTERS } from '../src/app.ts';
import { permissions } from '../src/middleware/permissions.ts';
import type { Person } from '../src/services/people.ts';

/**
 * Who may do what, checked for every route the app has.
 *
 * The routes are read from the app itself, so one added later is in here too.
 * Nothing is really asked of them: the question stops at whether they would be.
 */

/** Everything that changes something and is open to everybody. Add to it on purpose. */
const EVERYBODY_MAY = [
  'POST /admin/fetch-feeds',
  'POST /alerts/1/acknowledge',
  'POST /alerts/acknowledge-all',
  'POST /lookup',
  'POST /lookup/batch',
  'POST /lookup/read-list',
  'POST /products',
  'POST /products/import-feed',
  'POST /runs',
];

/** Everything under Admin that an everyday page reads as well. */
const EVERYBODY_READS_IN_ADMIN = ['GET /admin/fascias', 'GET /admin/fetch-feeds'];

interface Route {
  method: string;
  path: string;
}

function routesOf(at: string, router: Router): Route[] {
  const layers = router.stack as unknown as { route?: { path: string; methods: Record<string, boolean> } }[];
  return layers.flatMap((layer) =>
    layer.route
      ? Object.keys(layer.route.methods).map((method) => ({
          method: method.toUpperCase(),
          path: (at + layer.route!.path.replace(/:[A-Za-z]+/g, '1')).replace(/\/$/, ''),
        }))
      : [],
  );
}

const ROUTES = Object.entries(ROUTERS).flatMap(([at, router]) => routesOf(at, router));
const member: Person = { id: 2, name: 'Sam', email: 'sam@example.com', isAdmin: false };
const admin: Person = { id: 1, name: 'Alex', email: 'alex@example.com', isAdmin: true };

describe('who may do what', () => {
  let server: Server;
  let origin = '';
  let who: Person | 'anyone' | undefined;

  before(async () => {
    const app = express();
    app.use(
      '/api',
      (req, _res, next) => {
        req.who = who;
        next();
      },
      permissions,
      (_req, res) => {
        res.status(200).end();
      },
    );
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  after(() => server.close());

  const allowed = async (asking: typeof who, { method, path }: Route) => {
    who = asking;
    const response = await fetch(origin + path, { method });
    await response.arrayBuffer();
    assert.ok([200, 403].includes(response.status), `${method} ${path} answered ${response.status}`);
    return response.status === 200;
  };

  it('finds the routes it is meant to be checking', () => {
    assert.ok(ROUTES.length > 60, `only ${ROUTES.length} routes were found`);
    for (const at of Object.keys(ROUTERS)) assert.ok(ROUTES.some((route) => route.path.startsWith(at)), at);
  });

  it('lets an Admin do everything', async () => {
    for (const route of ROUTES) assert.ok(await allowed(admin, route), `${route.method} ${route.path}`);
  });

  it('lets everybody else change only what is on the list', async () => {
    const changes = ROUTES.filter((route) => route.method !== 'GET');
    const open: string[] = [];
    for (const route of changes) if (await allowed(member, route)) open.push(`${route.method} ${route.path}`);
    assert.deepEqual(open.sort(), [...EVERYBODY_MAY].sort());
  });

  it('never lets anybody else delete', async () => {
    const deletes = ROUTES.filter((route) => route.method === 'DELETE');
    assert.ok(deletes.length >= 8);
    for (const route of deletes) assert.equal(await allowed(member, route), false, route.path);
  });

  it('lets everybody look at everything outside Admin', async () => {
    for (const route of ROUTES.filter((entry) => entry.method === 'GET')) {
      const name = `${route.method} ${route.path}`;
      const isAdminPage = /^\/(admin|people)(\/|$)/.test(route.path) && !EVERYBODY_READS_IN_ADMIN.includes(name);
      assert.equal(await allowed(member, route), !isAdminPage, name);
    }
  });

  it('is not fooled by how an address is written', async () => {
    for (const path of ['/ADMIN/status', '/Admin/status/', '/admin/status/', '/People', '/people/', '/admin/fetch-feeds/../status']) {
      assert.equal(await allowed(member, { method: 'GET', path }), false, path);
    }
    for (const path of ['/Products/1', '/PRODUCTS/1/', '/products']) {
      assert.equal(await allowed(member, { method: 'DELETE', path }), false, path);
    }
    assert.equal(await allowed(member, { method: 'POST', path: '/admin/start-afresh/' }), false);
  });

  it('allows nothing that only an Admin may when nobody has checked who is asking', async () => {
    for (const route of ROUTES) {
      const name = `${route.method} ${route.path}`;
      if (route.method === 'GET' || EVERYBODY_MAY.includes(name)) continue;
      assert.equal(await allowed(undefined, route), false, name);
    }
    assert.equal(await allowed(undefined, { method: 'GET', path: '/admin/status' }), false);
  });

  it('lets anybody do everything where the app is run without sign-in', async () => {
    for (const route of ROUTES) assert.ok(await allowed('anyone', route), `${route.method} ${route.path}`);
  });
});
