'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');

const { openStore } = require('../src/node/store');
const { createPeers, validatePeerUrl } = require('../src/node/peers');

function makeStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-peers-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return openStore(dir);
}

function jsonRes(status, body) {
  return { status, ok: status >= 200 && status < 300, async json() { return body; } };
}

test('1. add, replace, remove, and list store peer and hide token', (t) => {
  const store = makeStore(t);
  const peers = createPeers({ store, node: 'mac' });

  const added = peers.add({ name: 'pc-box', url: 'https://pc.tail.ts.net/', token: 'secret-tok-1' });
  assert.deepEqual(added, { name: 'pc-box', url: 'https://pc.tail.ts.net' });
  assert.deepEqual(peers.list(), [{ name: 'pc-box', url: 'https://pc.tail.ts.net' }]);
  assert.equal('token' in peers.list()[0], false);

  peers.add({ name: 'pc-box', url: 'http://127.0.0.1:4601/', token: 'secret-tok-2' });
  assert.deepEqual(peers.list(), [{ name: 'pc-box', url: 'http://127.0.0.1:4601' }]);
  assert.equal(store.read('peers.json', [])[0].token, 'secret-tok-2');

  assert.equal(peers.remove('pc-box'), true);
  assert.equal(peers.remove('pc-box'), false);
  assert.deepEqual(peers.list(), []);
});

test('2. bad_url (http://evil.com and malformed URLs) rejected with 400 bad_url', (t) => {
  const store = makeStore(t);
  const peers = createPeers({ store, node: 'mac' });

  assert.equal(validatePeerUrl('https://node.ts.net/'), 'https://node.ts.net');
  assert.equal(validatePeerUrl('http://localhost:4600/'), 'http://localhost:4600');
  assert.equal(validatePeerUrl('http://127.0.0.1:4600'), 'http://127.0.0.1:4600');

  for (const bad of ['http://evil.com', 'http://evil.com:4600', 'http://127.0.0.1', 'http://127.0.0.1:80@evil.com', 'ftp://host', '', null]) {
    assert.throws(() => validatePeerUrl(bad), (err) => err.code === 'bad_url' && err.status === 400);
  }
  assert.throws(() => peers.add({ name: 'pc', url: 'http://evil.com', token: 'tok' }), (e) => e.code === 'bad_url' && e.status === 400);
  assert.throws(() => peers.add({ name: 'BAD_NAME!', url: 'https://ok.ts.net', token: 'tok' }), (e) => e.code === 'bad_name' && e.status === 400);
});

test('3. live reload: external store.write to peers.json is immediately seen by list, aggregate, and forwardIfRemote', async (t) => {
  const store = makeStore(t);
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push({ url, auth: init.headers.Authorization, method: init.method });
    if (init.method === 'GET' && url.endsWith('/v1/sessions?scope=local')) {
      return jsonRes(200, { node: 'pc', sessions: [{ id: 'pc~fake~f1' }], nodes: [{ name: 'pc', ok: true, stale: false, away: false }] });
    }
    return jsonRes(200, { forwarded: true });
  };
  const peers = createPeers({ store, node: 'mac', fetchFn });
  assert.deepEqual(peers.list(), []);

  store.write('peers.json', [{ name: 'pc', url: 'http://127.0.0.1:4699', token: 'live-token' }]);
  assert.deepEqual(peers.list(), [{ name: 'pc', url: 'http://127.0.0.1:4699' }]);

  const agg = await peers.aggregate('sessions', {
    node: 'mac', sessions: [{ id: 'mac~fake~f1' }], nodes: [{ name: 'mac', ok: true, stale: false, away: false }],
  });
  assert.equal(agg.sessions.length, 2);

  const fwd = await peers.forwardIfRemote({
    method: 'POST', path: '/v1/sessions/pc~fake~f1/send', params: { id: 'pc~fake~f1' }, query: {}, body: { text: 'hello' },
  });
  assert.deepEqual(fwd, { status: 200, json: { forwarded: true } });
  assert.equal(seen[0].auth, 'Bearer live-token');
  assert.equal(seen[1].auth, 'Bearer live-token');
});

test('4. aggregate("sessions") merges local + peer sessions and preserves peer away flag in nodes', async (t) => {
  const store = makeStore(t);
  const fetchFn = async () => jsonRes(200, {
    node: 'pc',
    sessions: [{ id: 'pc~fake~f2', state: 'needs_you' }],
    nodes: [{ name: 'pc', ok: true, stale: false, away: true }],
  });
  const peers = createPeers({ store, node: 'mac', fetchFn });
  peers.add({ name: 'pc', url: 'https://pc.ts.net', token: 't-pc' });

  const out = await peers.aggregate('sessions', {
    node: 'mac', sessions: [{ id: 'mac~fake~f1', state: 'working' }], nodes: [{ name: 'mac', ok: true, stale: false, away: false }],
  });
  assert.deepEqual(out.sessions.map((s) => s.id), ['mac~fake~f1', 'pc~fake~f2']);
  assert.deepEqual(out.nodes, [
    { name: 'mac', ok: true, stale: false, away: false },
    { name: 'pc', ok: true, stale: false, away: true },
  ]);
});

test('5. aggregate always sends scope=local to peers (no loops) even if extraQuery has scope=all', async (t) => {
  const store = makeStore(t);
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    return jsonRes(200, { ports: [{ port: 3000, node: 'pc' }], nodes: [{ name: 'pc', ok: true, stale: false }] });
  };
  const peers = createPeers({ store, node: 'mac', fetchFn });
  peers.add({ name: 'pc', url: 'http://localhost:4602', token: 'tok' });

  const out = await peers.aggregate('ports', { node: 'mac', ports: [], nodes: [{ name: 'mac', ok: true, stale: false }] }, { scope: 'all' });
  assert.equal(urls.length, 1);
  const parsed = new URL(urls[0]);
  assert.equal(parsed.pathname, '/v1/ports');
  assert.equal(parsed.searchParams.get('scope'), 'local');
  assert.equal(out.ports.length, 1);
});

test('6. unreachable peer falls back to cached projects with ok: false, stale: true, and cache survives new createPeers instance', async (t) => {
  const store = makeStore(t);
  let online = true;
  const fetchFn = async () => {
    if (!online) throw new Error('ECONNREFUSED');
    return jsonRes(200, {
      node: 'pc',
      projects: [{ key: 'repo-pc', name: 'repo-pc', root: 'C:\\work\\repo-pc', node: 'pc' }],
      nodes: [{ name: 'pc', ok: true, stale: false }],
    });
  };
  const peers1 = createPeers({ store, node: 'mac', fetchFn });
  peers1.add({ name: 'pc', url: 'https://pc.ts.net', token: 'tok' });

  const first = await peers1.aggregate('projects', { node: 'mac', projects: [], nodes: [{ name: 'mac', ok: true, stale: false }] });
  assert.equal(first.projects.length, 1);
  assert.deepEqual(first.nodes[1], { name: 'pc', ok: true, stale: false, away: false });

  online = false;
  const peers2 = createPeers({ store, node: 'mac', fetchFn });
  const second = await peers2.aggregate('projects', { node: 'mac', projects: [], nodes: [{ name: 'mac', ok: true, stale: false }] });
  assert.equal(second.projects.length, 1);
  assert.equal(second.projects[0].key, 'repo-pc');
  assert.deepEqual(second.nodes[1], { name: 'pc', ok: false, stale: true, away: false });
});

test('7. aggregate("search", ..., { q: "auth" }) forwards q=auth and merges items, plus telemetry merges node map', async (t) => {
  const store = makeStore(t);
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    if (url.includes('/v1/telemetry')) {
      return jsonRes(200, { node: 'pc', telemetry: { pc: { costUsd: 1.5 } }, nodes: [{ name: 'pc', ok: true, stale: false }] });
    }
    return jsonRes(200, { items: [{ id: 'hit-pc', title: 'auth middleware' }] });
  };
  const peers = createPeers({ store, node: 'mac', fetchFn });
  peers.add({ name: 'pc', url: 'https://pc.ts.net', token: 'tok' });

  const searchRes = await peers.aggregate('search', { items: [{ id: 'hit-mac' }], nodes: [{ name: 'mac', ok: true, stale: false }] }, { q: 'auth' });
  const u = new URL(calls[0]);
  assert.equal(u.pathname, '/v1/search');
  assert.equal(u.searchParams.get('scope'), 'local');
  assert.equal(u.searchParams.get('q'), 'auth');
  assert.deepEqual(searchRes.items.map((i) => i.id), ['hit-mac', 'hit-pc']);

  const telRes = await peers.aggregate('telemetry', { node: 'mac', telemetry: { mac: { costUsd: 0.5 } }, nodes: [{ name: 'mac', ok: true, stale: false }] });
  assert.deepEqual(telRes.telemetry, { mac: { costUsd: 0.5 }, pc: { costUsd: 1.5 } });
});

test('8. forwardIfRemote forwards by :id prefix (pc~fake~f1) and query.session prefix', async (t) => {
  const store = makeStore(t);
  const captured = [];
  const fetchFn = async (url, init) => {
    captured.push({ url, method: init.method, headers: init.headers });
    return jsonRes(200, { messages: [{ text: 'ok' }] });
  };
  const peers = createPeers({ store, node: 'mac', fetchFn });
  peers.add({ name: 'pc', url: 'http://127.0.0.1:4610', token: 'peer-tok' });

  const r1 = await peers.forwardIfRemote({
    method: 'GET', path: '/v1/sessions/pc~fake~f1/messages', params: { id: 'pc~fake~f1' }, query: { limit: '25', scope: 'all' },
  });
  assert.equal(r1.status, 200);
  assert.equal(captured[0].url, 'http://127.0.0.1:4610/v1/sessions/pc~fake~f1/messages?limit=25');
  assert.equal(captured[0].headers.Authorization, 'Bearer peer-tok');

  const r2 = await peers.forwardIfRemote({
    method: 'GET', path: '/v1/diff', params: {}, query: { session: 'pc~fake~f1', mode: 'unstaged' },
  });
  assert.equal(r2.status, 200);
  assert.equal(captured[1].url, 'http://127.0.0.1:4610/v1/diff?session=pc%7Efake%7Ef1&mode=unstaged');
});

test('9. forwardIfRemote forwards by query.node and strips node and scope params', async (t) => {
  const store = makeStore(t);
  let targetUrl = '';
  const peers = createPeers({ store, node: 'mac', fetchFn: async (url) => { targetUrl = url; return jsonRes(200, { ok: true }); } });
  peers.add({ name: 'pc', url: 'https://pc.ts.net', token: 'tok' });

  const res = await peers.forwardIfRemote({
    method: 'DELETE', path: '/v1/projects/alpha', params: { key: 'alpha' }, query: { node: 'pc', scope: 'all', keep: '1' }, body: {},
  });
  assert.deepEqual(res, { status: 200, json: { ok: true } });
  assert.equal(targetUrl, 'https://pc.ts.net/v1/projects/alpha?keep=1');
});

test('10. forwardIfRemote forwards by body.node; self target or local target returns null', async (t) => {
  const store = makeStore(t);
  let capturedInit = null;
  const peers = createPeers({
    store, node: 'mac',
    fetchFn: async (_url, init) => { capturedInit = init; return jsonRes(201, { id: 'pc~fake~f9' }); },
  });
  peers.add({ name: 'pc', url: 'https://pc.ts.net', token: 'tok' });

  assert.equal(await peers.forwardIfRemote({ method: 'GET', path: '/v1/sessions/mac~fake~f1/messages', params: { id: 'mac~fake~f1' } }), null);
  assert.equal(await peers.forwardIfRemote({ method: 'POST', path: '/v1/sessions', body: { node: 'mac', cwd: '/a', vendor: 'claude' } }), null);
  assert.equal(await peers.forwardIfRemote({ method: 'POST', path: '/v1/sessions', body: { cwd: '/a', vendor: 'claude' } }), null);

  const remote = await peers.forwardIfRemote({
    method: 'POST', path: '/v1/sessions', query: {}, body: { node: 'pc', cwd: 'C:\\work', vendor: 'claude' },
  });
  assert.deepEqual(remote, { status: 201, json: { id: 'pc~fake~f9' } });
  assert.equal(JSON.parse(capturedInit.body).vendor, 'claude');
});

test('11. unknown peer returns 404 unknown_node; network timeout returns 504 peer_unreachable', async (t) => {
  const store = makeStore(t);
  const srv = http.createServer(() => {});
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => { if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections(); srv.close(); });

  const peers = createPeers({ store, node: 'mac', timeoutMs: 50 });
  peers.add({ name: 'slow', url: `http://127.0.0.1:${srv.address().port}`, token: 'tok' });

  const miss = await peers.forwardIfRemote({ method: 'GET', path: '/v1/sessions/ghost~fake~f1/messages', params: { id: 'ghost~fake~f1' } });
  assert.deepEqual(miss, { status: 404, json: { error: 'unknown_node' } });

  const timedOut = await peers.forwardIfRemote({ method: 'GET', path: '/v1/sessions/slow~fake~f1/messages', params: { id: 'slow~fake~f1' } });
  assert.deepEqual(timedOut, { status: 504, json: { error: 'peer_unreachable' } });
});

test('12. start()/stop() polling emits node.changed only when peer state or summary changes', async (t) => {
  const store = makeStore(t);
  const bus = new EventEmitter();
  const events = [];
  bus.on('event', (e) => events.push(e));

  let mode = 'up-v1';
  const fetchFn = async () => {
    if (mode === 'down') throw new Error('offline');
    const state = mode === 'up-v1' ? 'working' : 'needs_you';
    return jsonRes(200, { node: 'pc', sessions: [{ id: 'pc~fake~f1', state }], nodes: [{ name: 'pc', ok: true, stale: false, away: false }] });
  };
  const peers = createPeers({ store, node: 'mac', bus, fetchFn, pollMs: 25 });
  peers.add({ name: 'pc', url: 'https://pc.ts.net', token: 'tok' });
  t.after(() => peers.stop());

  peers.start();
  await new Promise((r) => setTimeout(r, 70));
  assert.deepEqual(events, [{ type: 'node.changed', name: 'pc', ok: true }]);

  mode = 'up-v2';
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(events.length, 2);
  assert.deepEqual(events[1], { type: 'node.changed', name: 'pc', ok: true });

  mode = 'down';
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(events.length, 3);
  assert.deepEqual(events[2], { type: 'node.changed', name: 'pc', ok: false });

  peers.stop();
  mode = 'up-v1';
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(events.length, 3);
});

test('subscribed session queue shows local work immediately while a PC is unreachable', async t => {
  const bus = new EventEmitter();
  let finish;
  let calls = 0;
  const peers = createPeers({ store: makeStore(t), node: 'mac', bus,
    fetchFn: () => new Promise(resolve => { calls++; finish = resolve; }),
  });
  t.after(() => peers.stop());
  peers.add({ name: 'pc', url: 'https://pc.ts.net', token: 'test' });
  peers.start();
  const local = { sessions: [{ id: 'mac~hooks~urgent' }] };
  const first = await peers.aggregate('sessions', local);
  assert.deepEqual(first.sessions, local.sessions);
  assert.equal(first.nodes[1].ok, false);
  const changed = new Promise(resolve => bus.once('event', resolve));
  finish(jsonRes(200, { sessions: [{ id: 'pc~hooks~recovered' }] }));
  await changed;
  const second = await peers.aggregate('sessions', local);
  assert.equal(second.nodes[1].ok, true);
  assert.equal(second.sessions.length, 2);
  assert.equal(calls, 1);
});
