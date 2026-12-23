'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');

const { openStore } = require('../src/node/store.js');
const { createServer } = require('../src/node/server.js');
const { createProjects, folderBaseName } = require('../src/node/projects.js');
const { routes } = require('../src/node/routes/projects.js');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-projects-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function reqHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* ignore */ }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

test('1. add creates project and persists across new createProjects instance', (t) => {
  const tmp = makeTempDir(t);
  const storeDir = path.join(tmp, 'store');
  const repoDir = path.join(tmp, 'alpha');
  fs.mkdirSync(repoDir);

  let tick = 1000;
  const bus = new EventEmitter();
  const events = [];
  bus.on('event', (e) => events.push(e));

  const p1 = createProjects({ store: openStore(storeDir), node: 'mac', bus, now: () => ++tick });
  const created = p1.add(repoDir);
  assert.equal(created.key, 'alpha');
  assert.equal(created.name, 'alpha');
  assert.equal(created.root, repoDir);
  assert.equal(created.node, 'mac');
  assert.equal(created.addedAt, 1001);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'project.upsert');

  const p2 = createProjects({ store: openStore(storeDir), node: 'mac' });
  const listed = p2.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].key, 'alpha');
});

test('2. adding same folder twice returns one project with updated lastOpenedAt', (t) => {
  const tmp = makeTempDir(t);
  const repoDir = path.join(tmp, 'beta');
  fs.mkdirSync(repoDir);

  let tick = 2000;
  const projects = createProjects({
    store: openStore(path.join(tmp, 'store')),
    node: 'mac',
    now: () => (tick += 10),
  });

  const first = projects.add(repoDir);
  const second = projects.add(repoDir + path.sep);
  assert.equal(first.key, second.key);
  assert.equal(second.addedAt, 2010);
  assert.equal(second.lastOpenedAt, 2020);
  assert.equal(projects.list().length, 1);
});

test('3. duplicate folder name gets -2 suffix', (t) => {
  const tmp = makeTempDir(t);
  const d1 = path.join(tmp, 'one', 'app');
  const d2 = path.join(tmp, 'two', 'app');
  fs.mkdirSync(d1, { recursive: true });
  fs.mkdirSync(d2, { recursive: true });

  const projects = createProjects({ store: openStore(path.join(tmp, 'store')), node: 'mac' });
  const a = projects.add(d1);
  const b = projects.add(d2);
  assert.equal(a.key, 'app');
  assert.equal(b.key, 'app-2');
});

test('4. rootOf returning null throws 400 root_not_allowed', (t) => {
  const tmp = makeTempDir(t);
  const projects = createProjects({
    store: openStore(path.join(tmp, 'store')),
    node: 'mac',
    isFolder: () => true,
    rootOf: () => null,
  });

  assert.throws(
    () => projects.add('/Users/hamza'),
    (err) => err && err.status === 400 && err.code === 'root_not_allowed'
  );
  assert.equal(projects.list().length, 0);
});

test('5. non-folder throws 400 not_a_folder', (t) => {
  const tmp = makeTempDir(t);
  const filePath = path.join(tmp, 'not-a-dir.txt');
  fs.writeFileSync(filePath, 'hi');

  const projects = createProjects({ store: openStore(path.join(tmp, 'store')), node: 'mac' });
  for (const bad of ['', null, undefined, filePath, path.join(tmp, 'missing')]) {
    assert.throws(
      () => projects.add(bad),
      (err) => err && err.status === 400 && err.code === 'not_a_folder'
    );
  }
});

test('6. remove deletes project and emits project.remove', (t) => {
  const tmp = makeTempDir(t);
  const repoDir = path.join(tmp, 'gamma');
  fs.mkdirSync(repoDir);
  const bus = new EventEmitter();
  const events = [];
  bus.on('event', (e) => events.push(e));

  const projects = createProjects({ store: openStore(path.join(tmp, 'store')), node: 'mac', bus });
  projects.add(repoDir);
  assert.equal(projects.remove('gamma'), true);
  assert.equal(projects.remove('gamma'), false);
  assert.equal(projects.list().length, 0);
  assert.deepEqual(events[1], { type: 'project.remove', key: 'gamma' });
});

test('7. ensureFromSessions registers valid session cwds and ignores invalid ones', (t) => {
  const tmp = makeTempDir(t);
  const validDir = path.join(tmp, 'valid-repo');
  fs.mkdirSync(validDir);

  const projects = createProjects({
    store: openStore(path.join(tmp, 'store')),
    node: 'mac',
    rootOf: (p) => (p === tmp ? null : p),
  });

  projects.ensureFromSessions([
    { cwd: validDir },
    { cwd: path.join(tmp, 'does-not-exist') },
    { cwd: tmp },
    { cwd: null },
  ]);

  const list = projects.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].root, validDir);
});

test('8. routes GET ?scope=all aggregates, POST/DELETE require local role, remote body.node forwards', async (t) => {
  const tmp = makeTempDir(t);
  const repoDir = path.join(tmp, 'delta');
  fs.mkdirSync(repoDir);

  const postRoute = routes.find((r) => r.method === 'POST' && r.path === '/v1/projects');
  const delRoute = routes.find((r) => r.method === 'DELETE' && r.path === '/v1/projects/:key');
  assert.equal(postRoute.role, 'local');
  assert.equal(delRoute.role, 'local');

  const projects = createProjects({ store: openStore(path.join(tmp, 'store')), node: 'mac' });
  const forwarded = [];
  const peers = {
    async aggregate(kind, localPayload) {
      assert.equal(kind, 'projects');
      return {
        node: localPayload.node,
        projects: localPayload.projects.concat([{ key: 'remote-1', name: 'remote-1', node: 'win' }]),
        nodes: localPayload.nodes.concat([{ name: 'win', ok: true, stale: false }]),
      };
    },
    async forwardIfRemote(req) {
      if (req.body && req.body.node && req.body.node !== 'mac') {
        forwarded.push({ method: req.method, node: req.body.node });
        return { status: 202, json: { forwarded: true, node: req.body.node } };
      }
      return null;
    },
  };

  const tokens = { 'tok-dev': { role: 'device' }, 'tok-loc': { role: 'local' } };
  const srv = createServer({
    ctx: { node: 'mac', projects, peers, auth: { verify: (tok) => tokens[tok] || null } },
    routes,
  });
  const { port } = await srv.listen(0);
  t.after(() => srv.close());

  const denied = await reqHttp(port, {
    method: 'POST',
    path: '/v1/projects',
    headers: { Authorization: 'Bearer tok-dev', 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: repoDir }),
  });
  assert.equal(denied.status, 403);

  const added = await reqHttp(port, {
    method: 'POST',
    path: '/v1/projects',
    headers: { Authorization: 'Bearer tok-loc', 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: repoDir }),
  });
  assert.equal(added.status, 201);
  assert.equal(added.json.key, 'delta');

  const all = await reqHttp(port, {
    path: '/v1/projects?scope=all',
    headers: { Authorization: 'Bearer tok-dev' },
  });
  assert.equal(all.status, 200);
  assert.equal(all.json.projects.length, 2);

  const fwd = await reqHttp(port, {
    method: 'POST',
    path: '/v1/projects',
    headers: { Authorization: 'Bearer tok-loc', 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: 'C:\\Work\\Remote', node: 'win' }),
  });
  assert.equal(fwd.status, 202);
  assert.deepEqual(forwarded, [{ method: 'POST', node: 'win' }]);

  const delMissing = await reqHttp(port, {
    method: 'DELETE',
    path: '/v1/projects/nope',
    headers: { Authorization: 'Bearer tok-loc' },
  });
  assert.equal(delMissing.status, 404);
});

test('9. win32: C:\\Work\\Alpha and c:\\work\\alpha deduplicate to one project', (t) => {
  const tmp = makeTempDir(t);
  let tick = 500;
  const projects = createProjects({
    store: openStore(path.join(tmp, 'store')),
    node: 'winbox',
    platform: 'win32',
    now: () => ++tick,
    isFolder: () => true,
  });

  const first = projects.add('C:\\Work\\Alpha');
  const second = projects.add('c:\\work\\alpha\\');
  assert.equal(first.key, 'alpha');
  assert.equal(second.key, 'alpha');
  assert.equal(second.lastOpenedAt, 502);
  assert.equal(projects.list().length, 1);
});

test('10. win32: folder name comes from backslash path', (t) => {
  const tmp = makeTempDir(t);
  assert.equal(folderBaseName('C:\\Users\\Hamza\\Repos\\StuntMan\\'), 'StuntMan');
  const projects = createProjects({
    store: openStore(path.join(tmp, 'store')),
    node: 'winbox',
    platform: 'win32',
    isFolder: () => true,
  });
  const p = projects.add('D:\\Code\\CallSheet\\');
  assert.equal(p.name, 'CallSheet');
  assert.equal(p.key, 'callsheet');
});

test('11. win32: ERDC%20-%20Phase%202 keeps %20 literally without URL decoding', (t) => {
  const tmp = makeTempDir(t);
  assert.equal(folderBaseName('C:\\Projects\\ERDC%20-%20Phase%202'), 'ERDC%20-%20Phase%202');
  const projects = createProjects({
    store: openStore(path.join(tmp, 'store')),
    node: 'winbox',
    platform: 'win32',
    isFolder: () => true,
  });
  const p = projects.add('C:\\Projects\\ERDC%20-%20Phase%202');
  assert.equal(p.name, 'ERDC%20-%20Phase%202');
});
