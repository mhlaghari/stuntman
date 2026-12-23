'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { openStore } = require('../src/node/store');
const { createAuth } = require('../src/node/auth');
const { createServer } = require('../src/node/server');
const { routes: browserRoutes } = require('../src/node/routes/browser');
const { parseArgs, runCli } = require('../tools/cs-browser');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-browser-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeIo(env) {
  let out = '';
  let err = '';
  return {
    env,
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { err += s; } },
    getOut: () => out,
    getErr: () => err,
  };
}

async function startMockBridge(t, expectedToken, handler) {
  const requests = [];
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : undefined;
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      if (req.headers.authorization !== `Bearer ${expectedToken}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      const out = handler(req.method, req.url, body);
      res.writeHead(out.status || 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out.json));
    });
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));
  return { port: srv.address().port, requests };
}

async function startNodeServer(t, dir, extraCtx = {}) {
  const store = openStore(dir);
  const auth = createAuth({ store });
  const localToken = auth.localToken();
  const ctx = Object.assign({ node: 'mac', store, auth }, extraCtx);
  const server = createServer({ ctx, routes: browserRoutes });
  const { port } = await server.listen(0);
  store.write('node.json', { port, pid: process.pid, node: 'mac' });
  t.after(() => server.close());
  return { store, auth, localToken, port, server };
}

test('1. GET /v1/browser/status returns bridge status with local.token auth verified', async (t) => {
  const dir = makeTempDir(t);
  const { localToken, port, store } = await startNodeServer(t, dir);
  const bridge = await startMockBridge(t, localToken, (method, url) => {
    assert.equal(method, 'GET');
    assert.equal(url, '/status');
    return { json: { open: true, url: 'http://127.0.0.1:3000/', title: 'App' } };
  });
  store.write('browser.json', { port: bridge.port, pid: process.pid });

  const res = await fetch(`http://127.0.0.1:${port}/v1/browser/status`, {
    headers: { Authorization: `Bearer ${localToken}` },
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.deepEqual(json, { open: true, url: 'http://127.0.0.1:3000/', title: 'App' });
  assert.equal(bridge.requests.length, 1);
  assert.equal(bridge.requests[0].auth, `Bearer ${localToken}`);
});

test('2. GET /v1/browser/preview returns pngBase64 and errors', async (t) => {
  const dir = makeTempDir(t);
  const { localToken, port, store } = await startNodeServer(t, dir);
  const pngB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
  const bridge = await startMockBridge(t, localToken, (method, url) => {
    assert.equal(method, 'GET');
    assert.equal(url, '/preview');
    return { json: { open: true, url: 'http://127.0.0.1:3000/', title: 'App', pngBase64: pngB64, errors: ['boom'] } };
  });
  store.write('browser.json', { port: bridge.port, pid: process.pid });

  const res = await fetch(`http://127.0.0.1:${port}/v1/browser/preview`, {
    headers: { Authorization: `Bearer ${localToken}` },
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.pngBase64, pngB64);
  assert.deepEqual(json.errors, ['boom']);
});

test('3. Missing browser.json returns 503 browser_not_open', async (t) => {
  const dir = makeTempDir(t);
  const { localToken, port } = await startNodeServer(t, dir);

  const res = await fetch(`http://127.0.0.1:${port}/v1/browser/status`, {
    headers: { Authorization: `Bearer ${localToken}` },
  });
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'browser_not_open' });
});

test('4. POST /v1/browser/command has role=local, loopbackOnly=true, and rejects missing op with 400 bad_op', async (t) => {
  const cmdRoute = browserRoutes.find((r) => r.method === 'POST' && r.path === '/v1/browser/command');
  assert.ok(cmdRoute);
  assert.equal(cmdRoute.role, 'local');
  assert.equal(cmdRoute.loopbackOnly, true);

  const dir = makeTempDir(t);
  const { localToken, port } = await startNodeServer(t, dir);
  const res = await fetch(`http://127.0.0.1:${port}/v1/browser/command`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${localToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'bad_op' });
});

test('5. Remote ?node=pc on /v1/browser/preview forwards via peers.forwardIfRemote', async (t) => {
  const dir = makeTempDir(t);
  const forwarded = [];
  const peers = {
    async forwardIfRemote(req) {
      forwarded.push({ path: req.path, node: req.query.node });
      return { status: 200, json: { open: true, url: 'http://pc.local/', title: 'PC', pngBase64: 'AA==', errors: [] } };
    },
  };
  const { localToken, port } = await startNodeServer(t, dir, { peers });

  const res = await fetch(`http://127.0.0.1:${port}/v1/browser/preview?node=pc`, {
    headers: { Authorization: `Bearer ${localToken}` },
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.title, 'PC');
  assert.deepEqual(forwarded, [{ path: '/v1/browser/preview', node: 'pc' }]);
});

test('6. cs-browser.js open http://127.0.0.1:3000 posts { op: open, url } to local Callsheet node', async (t) => {
  const dir = makeTempDir(t);
  const { localToken, store } = await startNodeServer(t, dir);
  const bridge = await startMockBridge(t, localToken, (method, url, body) => {
    assert.equal(method, 'POST');
    assert.equal(url, '/command');
    return { json: { ok: true, echoed: body } };
  });
  store.write('browser.json', { port: bridge.port, pid: process.pid });

  const io = makeIo({ CS_HOME: dir });
  const result = await runCli(['open', 'http://127.0.0.1:3000'], io);
  assert.deepEqual(result, { ok: true, echoed: { op: 'open', url: 'http://127.0.0.1:3000' } });
  assert.equal(io.getErr(), '');
  assert.deepEqual(JSON.parse(io.getOut()), result);
});

test('7. cs-browser.js snapshot, click, fill, errors send exact payloads', async (t) => {
  const dir = makeTempDir(t);
  const { localToken, store } = await startNodeServer(t, dir);
  const seen = [];
  const bridge = await startMockBridge(t, localToken, (_m, _u, body) => {
    seen.push(body);
    return { json: { ok: true } };
  });
  store.write('browser.json', { port: bridge.port, pid: process.pid });

  const cases = [
    ['snapshot', '#app'],
    ['click', 'button.save'],
    ['fill', 'input[name="email"]', 'a@b.com'],
    ['errors'],
  ];
  for (const argv of cases) {
    const io = makeIo({ CS_HOME: dir });
    await runCli(argv, io);
    assert.equal(io.getErr(), '');
  }
  assert.deepEqual(seen, [
    { op: 'snapshot', selector: '#app' },
    { op: 'click', selector: 'button.save' },
    { op: 'fill', selector: 'input[name="email"]', value: 'a@b.com' },
    { op: 'errors' },
  ]);
});

test('8. cs-browser.js screenshot <tmp.png> writes decoded PNG bytes to disk', async (t) => {
  const dir = makeTempDir(t);
  const { localToken, store } = await startNodeServer(t, dir);
  const rawBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const bridge = await startMockBridge(t, localToken, (_m, _u, body) => {
    assert.deepEqual(body, { op: 'screenshot' });
    return { json: { pngBase64: rawBytes.toString('base64') } };
  });
  store.write('browser.json', { port: bridge.port, pid: process.pid });

  const outPath = path.join(dir, 'shot.png');
  const io = makeIo({ CS_HOME: dir });
  await runCli(['screenshot', outPath], io);
  assert.equal(io.getErr(), '');
  assert.equal(io.getOut(), `saved ${outPath}\n`);
  assert.deepEqual(fs.readFileSync(outPath), rawBytes);
});

test('9. cs-browser.js record start and record stop send exact ops', () => {
  assert.deepEqual(parseArgs(['record', 'start', 'login']), {
    payload: { op: 'record-start', label: 'login' },
  });
  assert.deepEqual(parseArgs(['record', 'start']), {
    payload: { op: 'record-start' },
  });
  assert.deepEqual(parseArgs(['record', 'stop']), {
    payload: { op: 'record-stop' },
  });
});

test('10. bin/stunt browser routes cleanly to cs-browser.js and passes bash -n', () => {
  const stuntPath = path.resolve(__dirname, '..', '..', 'bin', 'stunt');
  const text = fs.readFileSync(stuntPath, 'utf8');
  assert.equal(text.includes('\r\n'), false, 'bin/stunt must keep LF line endings');
  assert.match(text, /if \[ "\$\{1:-\}" = "browser" \]; then shift; .*cs-browser\.js" "\$@"; fi/);
  execFileSync('bash', ['-n', stuntPath], { stdio: 'pipe' });
});
