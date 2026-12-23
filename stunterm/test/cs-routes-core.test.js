'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { openStore } = require('../src/node/store');
const { createAuth } = require('../src/node/auth');
const { createRegistry } = require('../src/node/registry');
const fakeAdapter = require('../src/node/adapters/fake');
const { routes: sessionRoutes } = require('../src/node/routes/sessions');
const { routes: pairingRoutes } = require('../src/node/routes/pairing');

function findRoute(list, method, routePath) {
  const route = list.find((r) => r.method === method && r.path === routePath);
  assert.ok(route, `missing route ${method} ${routePath}`);
  return route;
}

function readAudit(store) {
  const file = store.path('audit.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function setupHarness({ away = false, peers = null, projects = null, ports = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-routes-core-'));
  const store = openStore(dir);
  const auth = createAuth({ store });
  const registry = createRegistry({ node: 'mac', adapters: [fakeAdapter.create({ cwd: '/work/stuntman' })] });
  const ctx = { node: 'mac', store, auth, registry, peers, projects, ports, adapters: { hooks: { away: () => away } } };
  return { dir, store, auth, registry, ctx, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function makeReq(ctx, overrides = {}) {
  return {
    method: 'GET', path: '/', params: {}, query: {}, body: {}, headers: {},
    device: { role: 'device', deviceId: 'dev_test' }, ctx, ...overrides,
  };
}

test('1. GET /v1/sessions returns sessions and nodes[0].away', async (t) => {
  const h = setupHarness({ away: true });
  t.after(h.cleanup);
  const route = findRoute(sessionRoutes, 'GET', '/v1/sessions');
  const res = await route.handler(makeReq(h.ctx));
  assert.equal(res.status, 200);
  assert.equal(res.json.node, 'mac');
  assert.ok(Array.isArray(res.json.sessions) && res.json.sessions.length >= 5);
  assert.deepEqual(res.json.nodes, [{ name: 'mac', ok: true, stale: false, away: true }]);
});

test('2. GET /v1/sessions?scope=all calls peers.aggregate', async (t) => {
  let calledWith = null;
  const peers = {
    async aggregate(kind, localPayload) {
      calledWith = { kind, localPayload };
      return { ...localPayload, aggregated: true };
    },
    async forwardIfRemote() { return null; },
  };
  const h = setupHarness({ peers });
  t.after(h.cleanup);
  const route = findRoute(sessionRoutes, 'GET', '/v1/sessions');
  const res = await route.handler(makeReq(h.ctx, { query: { scope: 'all' } }));
  assert.equal(res.status, 200);
  assert.equal(calledWith.kind, 'sessions');
  assert.equal(calledWith.localPayload.node, 'mac');
  assert.equal(res.json.aggregated, true);
});

test('3. GET /v1/sessions/:id/messages clamps limit', async (t) => {
  const calls = [];
  const h = setupHarness();
  t.after(h.cleanup);
  const origRead = h.registry.read.bind(h.registry);
  h.registry.read = async (id, opts) => {
    calls.push(opts.limit);
    return origRead(id, opts);
  };
  const route = findRoute(sessionRoutes, 'GET', '/v1/sessions/:id/messages');
  const r1 = await route.handler(makeReq(h.ctx, { params: { id: 'mac~fake~f1' }, query: { limit: '0' } }));
  const r2 = await route.handler(makeReq(h.ctx, { params: { id: 'mac~fake~f1' }, query: { limit: '999' } }));
  const r3 = await route.handler(makeReq(h.ctx, { params: { id: 'mac~fake~f1' }, query: {} }));
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(r3.status, 200);
  assert.deepEqual(calls, [1, 200, 50]);
});

test('4. POST /v1/sessions/:id/send succeeds and writes audit.jsonl', async (t) => {
  const h = setupHarness();
  t.after(h.cleanup);
  const route = findRoute(sessionRoutes, 'POST', '/v1/sessions/:id/send');
  const res = await route.handler(
    makeReq(h.ctx, {
      method: 'POST',
      params: { id: 'mac~fake~f1' },
      body: { text: '  hello\x00\nworld\t!  ' },
      device: { role: 'device', deviceId: 'dev_abc' },
    })
  );
  assert.deepEqual(res, { status: 200, json: { ok: true } });
  const audit = readAudit(h.store);
  const entry = audit.find((e) => e.event === 'session.send');
  assert.ok(entry);
  assert.equal(entry.id, 'mac~fake~f1');
  assert.equal(entry.deviceId, 'dev_abc');
  assert.equal(entry.chars, 'hello\nworld\t!'.length);
});

test('5. POST /v1/sessions/:id/send rejects empty/bad text with 400 bad_text', async (t) => {
  const h = setupHarness();
  t.after(h.cleanup);
  const route = findRoute(sessionRoutes, 'POST', '/v1/sessions/:id/send');
  for (const body of [{ text: '' }, { text: '   \x00\x07  ' }, { text: 'x'.repeat(8001) }, {}]) {
    await assert.rejects(
      () => route.handler(makeReq(h.ctx, { method: 'POST', params: { id: 'mac~fake~f1' }, body })),
      (err) => err.code === 'bad_text' && err.status === 400
    );
  }
});

test('6. POST /v1/sessions/:id/approve allows f2 + writes audit.jsonl; bad decision returns 400', async (t) => {
  const h = setupHarness();
  t.after(h.cleanup);
  const route = findRoute(sessionRoutes, 'POST', '/v1/sessions/:id/approve');
  await assert.rejects(
    () => route.handler(makeReq(h.ctx, { method: 'POST', params: { id: 'mac~fake~f2' }, body: { requestId: 'r1', decision: 'maybe' } })),
    (err) => err.code === 'bad_decision' && err.status === 400
  );
  const res = await route.handler(
    makeReq(h.ctx, { method: 'POST', params: { id: 'mac~fake~f2' }, body: { requestId: 'r1', decision: 'allow' }, device: { role: 'device', deviceId: 'dev_ap' } })
  );
  assert.deepEqual(res, { status: 200, json: { ok: true } });
  const entry = readAudit(h.store).find((e) => e.event === 'session.approve');
  assert.equal(entry.id, 'mac~fake~f2');
  assert.equal(entry.requestId, 'r1');
  assert.equal(entry.decision, 'allow');
  assert.equal(entry.deviceId, 'dev_ap');
});

test('7. POST /v1/sessions registers the project, and a paired device may use only known folders', async (t) => {
  const added = [];
  const h = setupHarness({ projects: { add: (p) => added.push(p), list: () => [{ root: '/work/known' }] } });
  t.after(h.cleanup);
  const route = findRoute(sessionRoutes, 'POST', '/v1/sessions');
  assert.equal(route.role, 'device');
  const fromPhone = (cwd) => route.handler(makeReq(h.ctx, { method: 'POST', body: { cwd, vendor: 'claude' } }));
  await assert.rejects(fromPhone('/etc'), { code: 'unknown_folder', status: 403 });
  assert.equal((await fromPhone('/work/known')).status, 201);
  added.length = 0;
  const res = await route.handler(
    makeReq(h.ctx, {
      method: 'POST',
      body: { cwd: '/work/newproj', vendor: 'claude' },
      device: { role: 'local', deviceId: 'local' },
    })
  );
  assert.equal(res.status, 201);
  assert.ok(res.json.id.startsWith('mac~fake~'));
  assert.deepEqual(added, ['/work/newproj']);
});

test('8. Remote :id forwards via peers.forwardIfRemote without calling local registry', async (t) => {
  let localCalled = false;
  const peers = {
    async forwardIfRemote(req) {
      if (req.params.id.startsWith('linux~')) {
        return { status: 200, json: { forwarded: req.params.id } };
      }
      return null;
    },
  };
  const h = setupHarness({ peers });
  t.after(h.cleanup);
  h.registry.read = async () => { localCalled = true; return {}; };
  const route = findRoute(sessionRoutes, 'GET', '/v1/sessions/:id/messages');
  const res = await route.handler(makeReq(h.ctx, { params: { id: 'linux~fake~f1' } }));
  assert.equal(localCalled, false);
  assert.deepEqual(res, { status: 200, json: { forwarded: 'linux~fake~f1' } });
});

test('9. GET /v1/health returns { ok: true, node, version: 1 }', async (t) => {
  const h = setupHarness();
  t.after(h.cleanup);
  const route = findRoute(pairingRoutes, 'GET', '/v1/health');
  assert.equal(route.role, 'public');
  const res = await route.handler(makeReq(h.ctx));
  assert.deepEqual(res, { status: 200, json: { ok: true, node: 'mac', version: 1 } });
});

test('10. POST /v1/pair/start binds peer role; POST /v1/pair/claim issues peer and ignores caller role', async (t) => {
  const h = setupHarness();
  t.after(h.cleanup);
  const startRoute = findRoute(pairingRoutes, 'POST', '/v1/pair/start');
  const claimRoute = findRoute(pairingRoutes, 'POST', '/v1/pair/claim');
  assert.equal(startRoute.role, 'local');
  assert.equal(startRoute.loopbackOnly, true);
  const started = startRoute.handler(makeReq(h.ctx, { method: 'POST', body: { role: 'peer' } }));
  assert.equal(started.json.role, 'peer');
  const claimed = claimRoute.handler(
    makeReq(h.ctx, {
      method: 'POST',
      body: { code: started.json.code, name: 'peer-box', role: 'local' },
    })
  );
  assert.equal(claimed.status, 200);
  assert.equal(claimed.json.role, 'peer');
});

test('11. POST /v1/pair/claim sets ; Secure on https proxy and omits on plain loopback HTTP', async (t) => {
  const h = setupHarness();
  t.after(h.cleanup);
  const startRoute = findRoute(pairingRoutes, 'POST', '/v1/pair/start');
  const claimRoute = findRoute(pairingRoutes, 'POST', '/v1/pair/claim');

  const s1 = startRoute.handler(makeReq(h.ctx, { method: 'POST', body: {} }));
  const c1 = claimRoute.handler(makeReq(h.ctx, { method: 'POST', headers: { 'x-forwarded-proto': 'https', host: 'example.com' }, body: { code: s1.json.code, name: 'iphone' } }));
  assert.match(c1.headers['Set-Cookie'], /; Secure$/);

  const s2 = startRoute.handler(makeReq(h.ctx, { method: 'POST', body: {} }));
  const c2 = claimRoute.handler(makeReq(h.ctx, { method: 'POST', headers: { host: '127.0.0.1:4321' }, body: { code: s2.json.code, name: 'local-browser' } }));
  assert.doesNotMatch(c2.headers['Set-Cookie'], /; Secure/);
});

test('12. POST /v1/pair/claim includes token ONLY when returnToken === true', async (t) => {
  const h = setupHarness();
  t.after(h.cleanup);
  const startRoute = findRoute(pairingRoutes, 'POST', '/v1/pair/start');
  const claimRoute = findRoute(pairingRoutes, 'POST', '/v1/pair/claim');

  const s1 = startRoute.handler(makeReq(h.ctx, { method: 'POST', body: {} }));
  const c1 = claimRoute.handler(makeReq(h.ctx, { method: 'POST', body: { code: s1.json.code } }));
  assert.equal('token' in c1.json, false);

  const s2 = startRoute.handler(makeReq(h.ctx, { method: 'POST', body: {} }));
  const c2 = claimRoute.handler(
    makeReq(h.ctx, { method: 'POST', body: { code: s2.json.code, returnToken: true } })
  );
  assert.equal(typeof c2.json.token, 'string');
  assert.ok(c2.json.token.length > 0);
});

test('13. POST /v1/logout revokes device and returns cleared Set-Cookie', async (t) => {
  const h = setupHarness();
  t.after(h.cleanup);
  const { code } = h.auth.startPairing({ role: 'device' });
  const claimed = h.auth.claim(code, 'phone');
  const logoutRoute = findRoute(pairingRoutes, 'POST', '/v1/logout');
  const res = logoutRoute.handler(
    makeReq(h.ctx, { method: 'POST', device: { role: 'device', deviceId: claimed.deviceId } })
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers['Set-Cookie'], 'cs=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  assert.deepEqual(res.json, { ok: true });
  assert.equal(h.auth.verify(claimed.token), null);
});

test('14. DELETE /v1/devices/:id returns 200 on existing device and 404 on unknown device', async (t) => {
  const h = setupHarness();
  t.after(h.cleanup);
  const { code } = h.auth.startPairing({ role: 'device' });
  const claimed = h.auth.claim(code, 'tablet');
  const delRoute = findRoute(pairingRoutes, 'DELETE', '/v1/devices/:id');
  assert.equal(delRoute.role, 'local');
  assert.equal(delRoute.loopbackOnly, true);

  const ok = delRoute.handler(makeReq(h.ctx, { method: 'DELETE', params: { id: claimed.deviceId } }));
  assert.deepEqual(ok, { status: 200, json: { ok: true } });

  assert.throws(
    () => delRoute.handler(makeReq(h.ctx, { method: 'DELETE', params: { id: 'dev_missing' } })),
    (err) => err.code === 'not_found' && err.status === 404
  );
});
