'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { createServer, httpError } = require('../src/node/server.js');

const TOKENS = {
  'tok-device': { role: 'device', deviceId: 'dev_1' },
  'tok-peer': { role: 'peer', deviceId: 'dev_2' },
  'tok-local': { role: 'local', deviceId: 'local' },
  'tok-hook': { role: 'hook', deviceId: 'hook' },
};

function mockAuth() {
  return { verify: (t) => (Object.prototype.hasOwnProperty.call(TOKENS, t) ? TOKENS[t] : null) };
}

function reqHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* non-json */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function startTestServer(t, opts = {}) {
  const srv = createServer({
    ctx: Object.assign({ auth: mockAuth() }, opts.ctx),
    routes: opts.routes || [],
    webDir: opts.webDir || null,
    allowedHosts: opts.allowedHosts || [],
    tailscaleUser: opts.tailscaleUser || '',
  });
  const { port } = await srv.listen(0);
  t.after(async () => { await srv.close(); });
  return { srv, port };
}

test('1. public route returns 200 without token', async (t) => {
  const { port } = await startTestServer(t, {
    routes: [{ method: 'GET', path: '/v1/ping', role: 'public', handler: ({ device, query }) => ({ json: { pong: true, device, q: query.q || null } }) }],
  });
  const res = await reqHttp(port, { path: '/v1/ping?q=hi' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { pong: true, device: null, q: 'hi' });
});

test('2. protected route returns 401 without token and 401 with bad token', async (t) => {
  const { port } = await startTestServer(t, {
    routes: [{ method: 'GET', path: '/v1/sec', role: 'device', handler: () => ({ json: { ok: true } }) }],
  });
  const noTok = await reqHttp(port, { path: '/v1/sec' });
  assert.equal(noTok.status, 401);
  assert.deepEqual(noTok.json, { error: 'unauthorized' });

  const badTok = await reqHttp(port, { path: '/v1/sec', headers: { Authorization: 'Bearer nope' } });
  assert.equal(badTok.status, 401);
  assert.deepEqual(badTok.json, { error: 'unauthorized' });
});

test('3. role ladder returns 403 when device calls local route', async (t) => {
  const { port } = await startTestServer(t, {
    routes: [
      { method: 'POST', path: '/v1/admin', role: 'local', handler: () => ({ json: { ok: true } }) },
      { method: 'POST', path: '/v1/hook', role: 'hook', handler: () => ({ json: { ok: true } }) },
      { method: 'GET', path: '/v1/data', role: 'device', handler: ({ device }) => ({ json: { role: device.role } }) },
    ],
  });
  const devOnLocal = await reqHttp(port, { method: 'POST', path: '/v1/admin', headers: { Authorization: 'Bearer tok-device' } });
  assert.equal(devOnLocal.status, 403);
  assert.deepEqual(devOnLocal.json, { error: 'forbidden' });

  const devOnHook = await reqHttp(port, { method: 'POST', path: '/v1/hook', headers: { Authorization: 'Bearer tok-device' } });
  assert.equal(devOnHook.status, 403);
  assert.deepEqual(devOnHook.json, { error: 'forbidden' });

  const localOnHook = await reqHttp(port, { method: 'POST', path: '/v1/hook', headers: { Authorization: 'Bearer tok-local' } });
  assert.equal(localOnHook.status, 200);

  const peerOnDevice = await reqHttp(port, { path: '/v1/data', headers: { Authorization: 'Bearer tok-peer' } });
  assert.equal(peerOnDevice.status, 200);
  assert.deepEqual(peerOnDevice.json, { role: 'peer' });
});

test('4. Bearer token and cs cookie both authenticate', async (t) => {
  const { port } = await startTestServer(t, {
    routes: [{ method: 'GET', path: '/v1/whoami', role: 'device', handler: ({ device }) => ({ json: device }) }],
  });
  const viaBearer = await reqHttp(port, { path: '/v1/whoami', headers: { Authorization: 'Bearer tok-device' } });
  assert.equal(viaBearer.status, 200);
  assert.deepEqual(viaBearer.json, { role: 'device', deviceId: 'dev_1' });

  const viaCookie = await reqHttp(port, { path: '/v1/whoami', headers: { Cookie: 'other=1; cs=tok-device; theme=dark' } });
  assert.equal(viaCookie.status, 200);
  assert.deepEqual(viaCookie.json, { role: 'device', deviceId: 'dev_1' });
});

test('5. route :param decoded properly; malformed %ZZ returns 400 bad_param', async (t) => {
  const { port } = await startTestServer(t, {
    routes: [{ method: 'GET', path: '/v1/items/:id', role: 'public', handler: ({ params }) => ({ json: { id: params.id } }) }],
  });
  const good = await reqHttp(port, { path: '/v1/items/hello%20world%2F42' });
  assert.equal(good.status, 200);
  assert.deepEqual(good.json, { id: 'hello world/42' });

  const bad = await reqHttp(port, { path: '/v1/items/%ZZ' });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.json, { error: 'bad_param' });

  const miss = await reqHttp(port, { path: '/v1/unknown' });
  assert.equal(miss.status, 404);
  assert.deepEqual(miss.json, { error: 'not_found' });
});

test('6. default body > 64 KiB returns 413; route with maxBytes 1048576 accepts 100 KiB body', async (t) => {
  const { port } = await startTestServer(t, {
    routes: [
      { method: 'POST', path: '/v1/small', role: 'public', handler: ({ body }) => ({ json: { len: body.data.length } }) },
      { method: 'POST', path: '/v1/big', role: 'public', maxBytes: 1048576, handler: ({ body }) => ({ json: { len: body.data.length } }) },
    ],
  });
  const payload100k = JSON.stringify({ data: 'x'.repeat(100 * 1024) });
  const tooBig = await reqHttp(port, { method: 'POST', path: '/v1/small', body: payload100k });
  assert.equal(tooBig.status, 413);
  assert.deepEqual(tooBig.json, { error: 'too_large' });

  const accepted = await reqHttp(port, { method: 'POST', path: '/v1/big', body: payload100k });
  assert.equal(accepted.status, 200);
  assert.deepEqual(accepted.json, { len: 100 * 1024 });
});

test('7. invalid JSON body returns 400 bad_json and empty POST body defaults to {}', async (t) => {
  const { port } = await startTestServer(t, {
    routes: [{ method: 'POST', path: '/v1/echo', role: 'public', handler: ({ body }) => ({ json: body }) }],
  });
  const bad = await reqHttp(port, { method: 'POST', path: '/v1/echo', body: '{not-json' });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.json, { error: 'bad_json' });

  const empty = await reqHttp(port, { method: 'POST', path: '/v1/echo' });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json, {});
});

test('8. unhandled handler throw returns 500 internal without leaking error message', async (t) => {
  const { port } = await startTestServer(t, {
    routes: [
      { method: 'GET', path: '/v1/boom', role: 'public', handler: () => { throw new Error('secret-db-path'); } },
      { method: 'GET', path: '/v1/custom', role: 'public', handler: () => { throw httpError(409, 'conflict_item', 'sensitive detail'); } },
    ],
  });
  const res500 = await reqHttp(port, { path: '/v1/boom' });
  assert.equal(res500.status, 500);
  assert.deepEqual(res500.json, { error: 'internal' });
  assert.equal(res500.text.includes('secret-db-path'), false);

  const res409 = await reqHttp(port, { path: '/v1/custom' });
  assert.equal(res409.status, 409);
  assert.deepEqual(res409.json, { error: 'conflict_item' });
  assert.equal(res409.text.includes('sensitive detail'), false);
});

test('9. bad Host returns 403 bad_host; Sec-Fetch-Site: cross-site returns 403 cross_site', async (t) => {
  const { port } = await startTestServer(t, {
    routes: [{ method: 'GET', path: '/v1/ping', role: 'public', handler: () => ({ json: { ok: true } }) }],
  });
  const badHost = await reqHttp(port, { path: '/v1/ping', headers: { Host: 'evil.example.com' } });
  assert.equal(badHost.status, 403);
  assert.deepEqual(badHost.json, { error: 'bad_host' });

  const crossSite = await reqHttp(port, { path: '/v1/ping', headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(crossSite.status, 403);
  assert.deepEqual(crossSite.json, { error: 'cross_site' });
});

test('10. Origin: null and downgraded protocol return 403 bad_origin', async (t) => {
  const { port } = await startTestServer(t, {
    allowedHosts: ['box.tail.ts.net'],
    routes: [{ method: 'POST', path: '/v1/act', role: 'public', handler: () => ({ json: { ok: true } }) }],
  });
  const nullOrigin = await reqHttp(port, { method: 'POST', path: '/v1/act', headers: { Origin: 'null' } });
  assert.equal(nullOrigin.status, 403);
  assert.deepEqual(nullOrigin.json, { error: 'bad_origin' });

  const httpOnTs = await reqHttp(port, {
    method: 'POST', path: '/v1/act', headers: { Host: 'box.tail.ts.net', Origin: 'http://box.tail.ts.net' },
  });
  assert.equal(httpOnTs.status, 403);
  assert.deepEqual(httpOnTs.json, { error: 'bad_origin' });

  const httpsOnTs = await reqHttp(port, {
    method: 'POST', path: '/v1/act', headers: { Host: 'box.tail.ts.net', Origin: 'https://box.tail.ts.net', 'X-Forwarded-Proto': 'https' },
  });
  assert.equal(httpsOnTs.status, 200);
});

test('11. local route with X-Forwarded-Proto: https returns 403 loopback_only', async (t) => {
  const { port } = await startTestServer(t, {
    routes: [{ method: 'POST', path: '/v1/local-op', role: 'local', handler: () => ({ json: { ok: true } }) }],
  });
  const res = await reqHttp(port, {
    method: 'POST', path: '/v1/local-op', headers: { Authorization: 'Bearer tok-local', 'X-Forwarded-Proto': 'https' },
  });
  assert.equal(res.status, 403);
  assert.deepEqual(res.json, { error: 'loopback_only' });
});

test('12. hook route via allowed .ts.net Host returns 403 loopback_only', async (t) => {
  const { port } = await startTestServer(t, {
    allowedHosts: ['mybox.tail.ts.net'],
    routes: [{ method: 'POST', path: '/v1/hooks/ev', role: 'hook', handler: () => ({ json: { ok: true } }) }],
  });
  const res = await reqHttp(port, {
    method: 'POST', path: '/v1/hooks/ev', headers: { Host: 'mybox.tail.ts.net', Authorization: 'Bearer tok-hook' },
  });
  assert.equal(res.status, 403);
  assert.deepEqual(res.json, { error: 'loopback_only' });
});

test('13. tailscaleUser enforced on remote Host', async (t) => {
  const { port } = await startTestServer(t, {
    allowedHosts: ['mybox.tail.ts.net'],
    tailscaleUser: 'hamza@example.com',
    routes: [{ method: 'GET', path: '/v1/ping', role: 'public', handler: () => ({ json: { ok: true } }) }],
  });
  const missing = await reqHttp(port, { path: '/v1/ping', headers: { Host: 'mybox.tail.ts.net' } });
  assert.equal(missing.status, 403);
  assert.deepEqual(missing.json, { error: 'tailscale_user_mismatch' });

  const wrong = await reqHttp(port, {
    path: '/v1/ping', headers: { Host: 'mybox.tail.ts.net', 'Tailscale-User-Login': 'other@example.com' },
  });
  assert.equal(wrong.status, 403);
  assert.deepEqual(wrong.json, { error: 'tailscale_user_mismatch' });

  const match = await reqHttp(port, {
    path: '/v1/ping', headers: { Host: 'mybox.tail.ts.net', 'Tailscale-User-Login': 'Hamza@Example.com' },
  });
  assert.equal(match.status, 200);
});

test('14. static / serves index.html with security headers', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-web-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><h1>Callsheet</h1>');
  fs.writeFileSync(path.join(dir, 'app.js'), 'console.log(1);');

  const { port } = await startTestServer(t, { webDir: dir });
  const res = await reqHttp(port, { path: '/' });
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/html/);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-frame-options'], 'DENY');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.text, '<!doctype html><h1>Callsheet</h1>');

  const jsRes = await reqHttp(port, { path: '/app.js' });
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers['content-type'], /javascript/);
});

test('15. static /../secret returns 404 (blocked)', async (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-parent-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const webDir = path.join(parent, 'web');
  fs.mkdirSync(webDir);
  fs.writeFileSync(path.join(parent, 'secret'), 'top-secret');
  fs.writeFileSync(path.join(webDir, 'index.html'), 'ok');

  const { port } = await startTestServer(t, { webDir });
  for (const badPath of ['/../secret', '/../index.html', '/a..b', '/sub/file.js']) {
    const res = await reqHttp(port, { path: badPath });
    assert.equal(res.status, 404);
  }
});

test('16. GET /v1/events streams resync, receives bus event, and close() finishes cleanly', async (t) => {
  const srv = createServer({ ctx: { auth: mockAuth() } });
  const { port } = await srv.listen(0);
  let cleaned = false;
  t.after(async () => { if (!cleaned) await srv.close(); });

  const received = [];
  await new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/v1/events', headers: { Authorization: 'Bearer tok-device' }, agent: false },
      (res) => {
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers['content-type'], 'text/event-stream');
        let buf = '';
        res.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          const frames = buf.split('\n\n');
          buf = frames.pop();
          for (const f of frames) {
            received.push(f);
            if (received.length === 1) srv.bus.emit('event', { type: 'card.updated', cardId: 'c1' });
            else if (received.length >= 2) resolve();
          }
        });
      }
    );
    req.on('error', reject);
  });

  assert.equal(received[0], 'data: {"type":"resync"}');
  assert.match(received[1], /^id: 1\ndata: /);
  const parsed = JSON.parse(received[1].split('\ndata: ')[1]);
  assert.equal(parsed.type, 'card.updated');
  assert.equal(parsed.cardId, 'c1');
  assert.equal(parsed.seq, 1);
  assert.equal(typeof parsed.ts, 'number');

  await srv.close();
  cleaned = true;
});
