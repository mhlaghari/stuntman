'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openStore } = require('../src/node/store.js');
const {
  resolveNodeBinary,
  mainScriptPath,
  ensureNode,
  localCookie,
  startBrowserBridge,
  registerFolder,
  proxyCallsheetFetch,
  boot,
} = require('../src/main/callsheet.js');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-shell-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakeBrowserPane() {
  let state = { open: false, url: '', title: '', errorCount: 0, errors: [] };
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  return {
    open(url) {
      state = { open: true, url, title: 'Demo', errorCount: 0, errors: [] };
      return Promise.resolve();
    },
    back() {},
    forward() {},
    reload() {},
    status() { return state; },
    logs({ errorsOnly = false } = {}) { return errorsOnly ? state.errors : []; },
    snapshot({ selector = '' } = {}) {
      return Promise.resolve({ url: state.url, title: state.title, selector, elements: [{ ref: 'e0', tag: 'button' }] });
    },
    act({ op }) { return Promise.resolve({ ok: true, op }); },
    pickElement() { return Promise.resolve({ tag: 'button', selector: '#save', text: 'Save' }); },
    screenshot() { return Promise.resolve(png); },
  };
}

test('1. ensureNode reuses an already healthy local node without spawning', async (t) => {
  const dir = tempDir(t);
  const store = openStore(dir);
  store.write('node.json', { port: 44123, pid: 999 });
  store.writeText('local.token', 'tok-abc');
  let spawned = false;
  let fetchedUrl = '';
  const res = await ensureNode({
    env: { CS_HOME: dir },
    spawnFn: () => { spawned = true; return { unref() {} }; },
    fetchFn: async (url) => { fetchedUrl = url; return { ok: true, status: 200 }; },
  });
  assert.equal(spawned, false);
  assert.equal(fetchedUrl, 'http://127.0.0.1:44123/v1/health');
  assert.deepEqual(res, { port: 44123, token: 'tok-abc', started: false });
});

test('2. ensureNode spawns system node, sets detached/windowsHide, and forwards CS_FAKE=1 when STUNTERM_FAKE=1', async (t) => {
  const dir = tempDir(t);
  const store = openStore(dir);
  let spawnCall = null;
  let unrefCalled = false;
  let checks = 0;

  const res = await ensureNode({
    env: { CS_HOME: dir, STUNTERM_FAKE: '1', CS_NODE: '/custom/bin/node' },
    platform: 'darwin',
    spawnFn: (cmd, args, opts) => {
      spawnCall = { cmd, args, opts };
      store.write('node.json', { port: 45123, pid: 2222 });
      store.writeText('local.token', 'tok-new');
      return { unref() { unrefCalled = true; } };
    },
    fetchFn: async () => {
      checks += 1;
      return { ok: true, status: 200 };
    },
    waitMs: 1000,
  });

  assert.ok(spawnCall);
  assert.equal(spawnCall.cmd, '/custom/bin/node');
  assert.equal(spawnCall.cmd.toLowerCase().includes('electron.exe'), false);
  assert.equal(spawnCall.args[1], 'serve');
  assert.equal(spawnCall.opts.detached, true);
  assert.equal(spawnCall.opts.windowsHide, true);
  assert.equal(spawnCall.opts.stdio, 'ignore');
  assert.equal(spawnCall.opts.env.CS_FAKE, '1');
  assert.equal(unrefCalled, true);
  assert.ok(checks >= 1);
  assert.deepEqual(res, { port: 45123, token: 'tok-new', started: true });
});

test('3. localCookie returns exact { url, name: cs, value, httpOnly: true, sameSite: strict }', () => {
  assert.deepEqual(localCookie({ port: 4321, token: 'secret-tok' }), {
    url: 'http://127.0.0.1:4321',
    name: 'cs',
    value: 'secret-tok',
    httpOnly: true,
    sameSite: 'strict',
  });
});

test('4. boot skips completely and returns null when STUNTERM_SMOKE is set or CALLSHEET === 0', async () => {
  const fakeWin = { webContents: { session: { cookies: { set() { throw new Error('should not run'); } } } } };
  const fakeIpc = { handle() { throw new Error('should not register'); } };
  assert.equal(await boot({ win: fakeWin, ipcMain: fakeIpc, env: { STUNTERM_SMOKE: '/tmp/smoke.png' } }), null);
  assert.equal(await boot({ win: fakeWin, ipcMain: fakeIpc, env: { CALLSHEET: '0' } }), null);
});

test('5. startBrowserBridge enforces Bearer local.token, writes browser.json, and serves status/preview/command', async (t) => {
  const dir = tempDir(t);
  const store = openStore(dir);
  const browserPane = makeFakeBrowserPane();
  const recEvents = [];
  const clipRecorder = {
    start(label) { recEvents.push(['start', label]); return { dir: path.join(dir, 'c1'), label }; },
    async stop() { recEvents.push(['stop']); return { dir: path.join(dir, 'c1'), frameCount: 3, mp4Path: null }; },
    status() { return { recording: recEvents.length === 1 }; },
  };
  const bridge = await startBrowserBridge({
    store,
    token: 'bridge-tok',
    browserPane,
    captureDir: path.join(dir, 'captures'),
    takeShotFn: async ({ label }) => ({ path: path.join(dir, `${label}.png`), bytes: 4 }),
    clipRecorder,
  });
  t.after(() => bridge.close());

  const written = store.read('browser.json', null);
  assert.equal(written.port, bridge.port);
  assert.equal(written.pid, process.pid);

  const unauth = await fetch(`http://127.0.0.1:${bridge.port}/status`);
  assert.equal(unauth.status, 401);

  const authHeaders = { Authorization: 'Bearer bridge-tok', 'Content-Type': 'application/json' };
  const openRes = await fetch(`http://127.0.0.1:${bridge.port}/command`, {
    method: 'POST', headers: authHeaders, body: JSON.stringify({ op: 'open', url: 'http://127.0.0.1:3000/' }),
  });
  assert.equal(openRes.status, 200);

  const stRes = await fetch(`http://127.0.0.1:${bridge.port}/status`, { headers: authHeaders });
  assert.equal((await stRes.json()).url, 'http://127.0.0.1:3000/');

  const prevRes = await fetch(`http://127.0.0.1:${bridge.port}/preview`, { headers: authHeaders });
  const prevJson = await prevRes.json();
  assert.equal(prevJson.pngBase64, Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'));

  for (const [payload, check] of [
    [{ op: 'snapshot', selector: '#root' }, (j) => assert.equal(j.selector, '#root')],
    [{ op: 'grab' }, (j) => assert.equal(j.selector, '#save')],
    [{ op: 'shot', label: 'hero' }, (j) => assert.ok(j.path.endsWith('hero.png'))],
    [{ op: 'record-start', label: 'flow' }, (j) => assert.equal(j.label, 'flow')],
    [{ op: 'record-stop' }, (j) => assert.equal(j.frameCount, 3)],
  ]) {
    const r = await fetch(`http://127.0.0.1:${bridge.port}/command`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify(payload),
    });
    assert.equal(r.status, 200);
    check(await r.json());
  }
});

test('6. registerFolder posts to /v1/projects and swallows offline errors', async () => {
  const calls = [];
  const ok = await registerFolder({
    port: 4455,
    token: 't-proj',
    folderPath: '/work/demo',
    fetchFn: async (url, init) => { calls.push({ url, init }); return { ok: true }; },
  });
  assert.equal(ok, true);
  assert.equal(calls[0].url, 'http://127.0.0.1:4455/v1/projects');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer t-proj');
  assert.deepEqual(JSON.parse(calls[0].init.body), { path: '/work/demo' });

  const offline = await registerFolder({
    port: 4455,
    token: 't-proj',
    folderPath: '/work/demo',
    fetchFn: async () => { throw new Error('ECONNREFUSED'); },
  });
  assert.equal(offline, false);
});

test('7. resolveNodeBinary prefers CS_NODE, falls back safely, and never returns electron.exe', () => {
  assert.equal(resolveNodeBinary({ env: { CS_NODE: '/opt/node/bin/node' }, platform: 'win32' }), '/opt/node/bin/node');
  const macFallback = resolveNodeBinary({ env: {}, platform: 'darwin', existsFn: () => false });
  assert.equal(macFallback, 'node');
  assert.equal(macFallback.toLowerCase().includes('electron'), false);
  const brew = resolveNodeBinary({ env: {}, platform: 'darwin', existsFn: (p) => p === '/opt/homebrew/bin/node' });
  assert.equal(brew, '/opt/homebrew/bin/node');
});

test('8. win32: resolveNodeBinary returns node.exe and ensureNode sets windowsHide and detached', async (t) => {
  const dir = tempDir(t);
  const store = openStore(dir);
  const bin = resolveNodeBinary({ env: {}, platform: 'win32' });
  assert.equal(bin, 'node.exe');
  assert.equal(bin.toLowerCase().includes('electron'), false);

  let seen = null;
  await ensureNode({
    env: { CS_HOME: dir },
    platform: 'win32',
    spawnFn: (cmd, args, opts) => {
      seen = { cmd, args, opts };
      store.write('node.json', { port: 46111, pid: 100 });
      store.writeText('local.token', 'win-tok');
      return { unref() {} };
    },
    fetchFn: async () => ({ ok: true, status: 200 }),
    waitMs: 500,
  });
  assert.equal(seen.cmd, 'node.exe');
  assert.equal(seen.opts.detached, true);
  assert.equal(seen.opts.windowsHide, true);
});

test('9. win32: mainScriptPath builds backslash path to src\\node\\main.js', () => {
  const p = mainScriptPath({ baseDir: 'C:\\repo\\stunterm\\src\\main', platform: 'win32' });
  assert.equal(p, 'C:\\repo\\stunterm\\src\\node\\main.js');
});

test('10. BrowserPane tracks loadError on did-fail-load and clears on did-finish-load / close', async () => {
  const { EventEmitter } = require('node:events');
  const { BrowserPane } = require('../src/main/browser-pane.js');
  const wc = new EventEmitter();
  wc.loadURL = async (url) => { wc.emit('did-navigate', {}, url); };
  wc.close = () => {};
  const view = { webContents: wc, setBounds() {} };
  const pane = new BrowserPane({ createViewFn: () => view });
  const states = [];
  pane.on('state', (s) => states.push(s));

  await pane.open('http://127.0.0.1:3999');
  assert.equal(pane.status().loadError, null);

  // Sub-frame and ERR_ABORTED (-3) do not trigger loadError
  wc.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://127.0.0.1:3999/sub', false);
  assert.equal(pane.status().loadError, null);
  wc.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'http://127.0.0.1:3999/');
  assert.equal(pane.status().loadError, null);

  // Main frame connection refusal sets loadError and emits state
  wc.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://127.0.0.1:3999/', true);
  assert.deepEqual(pane.status().loadError, {
    code: -102,
    description: 'ERR_CONNECTION_REFUSED',
    url: 'http://127.0.0.1:3999/',
  });
  assert.ok(states[states.length - 1].loadError);

  // Chromium chrome-error finish does not clear loadError for the failed load
  wc.emit('did-finish-load');
  assert.ok(pane.status().loadError);

  // A new successful navigation clears loadError
  await pane.navigate('http://127.0.0.1:4600');
  wc.emit('did-finish-load');
  assert.equal(pane.status().loadError, null);

  // Failing then closing clears loadError
  wc.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://127.0.0.1:4600/', true);
  assert.ok(pane.status().loadError);
  pane.close();
  assert.equal(pane.status().loadError, null);
});

test('11. boot registers callsheet:info returning port, url without trailing slash, token, and smoke=false', async (t) => {
  const http = require('node:http');
  const dir = tempDir(t);
  const store = openStore(dir);
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const port = server.address().port;
  store.write('node.json', { port, pid: process.pid });
  store.writeText('local.token', 'tok-info-test');

  const handlers = new Map();
  const fakeIpc = {
    handle(ch, fn) { handlers.set(ch, fn); },
    removeHandler(ch) { handlers.delete(ch); },
  };
  const fakeWin = {
    isDestroyed: () => false,
    webContents: {
      send() {},
      session: { cookies: { set: async () => {} } },
    },
  };

  const handle = await boot({ win: fakeWin, ipcMain: fakeIpc, env: { CS_HOME: dir } });
  t.after(() => handle.close());
  assert.ok(handlers.has('callsheet:info'));
  const info = await handlers.get('callsheet:info')();
  assert.deepEqual(info, {
    port,
    url: `http://127.0.0.1:${port}`,
    token: 'tok-info-test',
    smoke: false,
  });
});

test('12. renderer index.html and renderer.js mount Callsheet natively without iframe or ASCII brackets', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'renderer.js'), 'utf8');
  const skin = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'skin.css'), 'utf8');

  assert.equal(html.includes('<iframe'), false);
  assert.ok(html.indexOf('../web/style.css') !== -1);
  assert.ok(html.indexOf('../web/style.css') < html.indexOf('skin.css'));

  const scriptOrder = [
    '../web/markdown-view.js',
    '../web/view.js',
    '../web/api.js',
    'renderer.js',
    '../web/app.js',
    'board.js',
  ];
  let lastIdx = -1;
  for (const src of scriptOrder) {
    const idx = html.indexOf(`src="${src}"`);
    assert.ok(idx > lastIdx, `expected ${src} after previous script`);
    lastIdx = idx;
  }

  assert.ok(js.includes('window.CS_BOOT_MANUAL = true;'));
  assert.ok(js.includes('window.CSApp.start('));
  assert.ok(js.includes('callsheetFetch'));
  assert.ok(js.includes('pollOnly: true'));
  assert.equal(js.includes("['pair', 'Pair']"), false);
  for (const forbidden of ['callsheet-frame', '[ Pick Element ]', '[ Shot ]', '[ Rec ]', '[ DevTools ]', "'[!]'", "'[@]'"]) {
    assert.equal(js.includes(forbidden), false, `unexpected legacy literal: ${forbidden}`);
  }
  assert.equal(js.includes("openBrowserUrl(browserUrlInput.value || 'http://127.0.0.1:3000')"), false);
  assert.ok(skin.includes('#callsheet-pane #app'));
  assert.ok(skin.includes('var(--bg)'), 'the window takes its colours from the shared tokens');
});

test('13. proxyCallsheetFetch proxies valid GET/POST with Bearer auth and no Origin/Sec-Fetch-Site headers', async () => {
  const seen = [];
  const fakeFetch = async (url, opts) => {
    seen.push({ url, opts });
    return { ok: true, status: 200, async text() { return '{"ok":true}'; } };
  };

  const getRes = await proxyCallsheetFetch({
    fetchFn: fakeFetch,
    port: 4600,
    token: 'tok-proxy',
    reqPath: '/v1/sessions?scope=all',
  });
  assert.deepEqual(getRes, { ok: true, status: 200, text: '{"ok":true}' });
  assert.equal(seen[0].url, 'http://127.0.0.1:4600/v1/sessions?scope=all');
  assert.equal(seen[0].opts.method, 'GET');
  assert.deepEqual(seen[0].opts.headers, { Authorization: 'Bearer tok-proxy' });
  assert.equal(seen[0].opts.headers.Origin, undefined);
  assert.equal(seen[0].opts.headers['Sec-Fetch-Site'], undefined);

  const postRes = await proxyCallsheetFetch({
    fetchFn: fakeFetch,
    port: 4600,
    token: 'tok-proxy',
    reqPath: '/v1/projects',
    init: { method: 'post', body: { path: '/work/demo' } },
  });
  assert.deepEqual(postRes, { ok: true, status: 200, text: '{"ok":true}' });
  assert.equal(seen[1].url, 'http://127.0.0.1:4600/v1/projects');
  assert.equal(seen[1].opts.method, 'POST');
  assert.deepEqual(seen[1].opts.headers, {
    Authorization: 'Bearer tok-proxy',
    'Content-Type': 'application/json',
  });
  assert.equal(seen[1].opts.body, JSON.stringify({ path: '/work/demo' }));
});

test('14. proxyCallsheetFetch rejects invalid/SSRF paths with 400 and unsupported methods with 405 without calling fetchFn', async () => {
  let called = 0;
  const fakeFetch = async () => { called += 1; return { ok: true, status: 200, async text() { return '{}'; } }; };

  for (const badPath of [
    'http://evil.com/v1/sessions',
    '/etc/passwd',
    '/v1/../secret',
    '/v1/events',
    '/v1/events?scope=all',
    '/v1/sessions\r\nX-Injected: 1',
    null,
  ]) {
    const r = await proxyCallsheetFetch({ fetchFn: fakeFetch, port: 4600, token: 't', reqPath: badPath });
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
    assert.deepEqual(JSON.parse(r.text), { error: 'bad_path' });
  }

  for (const badMethod of ['PATCH', 'CONNECT', 'TRACE']) {
    const r = await proxyCallsheetFetch({
      fetchFn: fakeFetch, port: 4600, token: 't', reqPath: '/v1/sessions', init: { method: badMethod },
    });
    assert.equal(r.ok, false);
    assert.equal(r.status, 405);
    assert.deepEqual(JSON.parse(r.text), { error: 'method_not_allowed' });
  }
  assert.equal(called, 0);

  const down = await proxyCallsheetFetch({
    fetchFn: async () => { throw new Error('ECONNREFUSED'); },
    port: 4600,
    token: 't',
    reqPath: '/v1/sessions',
  });
  assert.equal(down.ok, false);
  assert.equal(down.status, 503);
  assert.deepEqual(JSON.parse(down.text), { error: 'unavailable' });
});

test('15. boot registers callsheet:fetch IPC handler and proxies end-to-end against HTTP server', async (t) => {
  const http = require('node:http');
  const dir = tempDir(t);
  const store = openStore(dir);
  const seen = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }
    if (req.url === '/v1/sessions') {
      seen.push({
        auth: req.headers.authorization,
        origin: req.headers.origin,
        sfs: req.headers['sec-fetch-site'],
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"sessions":[]}');
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const port = server.address().port;
  store.write('node.json', { port, pid: process.pid });
  store.writeText('local.token', 'tok-ipc-e2e');

  const handlers = new Map();
  const fakeIpc = {
    handle(ch, fn) { handlers.set(ch, fn); },
    removeHandler(ch) { handlers.delete(ch); },
  };
  const fakeWin = {
    isDestroyed: () => false,
    webContents: {
      send() {},
      session: { cookies: { set: async () => {} } },
    },
  };

  const handle = await boot({ win: fakeWin, ipcMain: fakeIpc, env: { CS_HOME: dir } });
  t.after(() => handle.close());
  assert.ok(handlers.has('callsheet:fetch'));

  const res = await handlers.get('callsheet:fetch')({}, '/v1/sessions', { method: 'GET' });
  assert.deepEqual(res, { ok: true, status: 200, text: '{"sessions":[]}' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].auth, 'Bearer tok-ipc-e2e');
  assert.equal(seen[0].origin, undefined);
  assert.equal(seen[0].sfs, undefined);
});

test('packaged app runs the service in its own runtime, preserving an explicit Node override', async t => {
  for (const override of ['', '/custom/node']) {
    const dir = tempDir(t);
    const env = { CS_HOME: dir, CS_NODE: override };
    const store = openStore(dir);
    let child;
    await ensureNode({
      packaged: true, env, platform: 'darwin',
      spawnFn(cmd, args, opts) {
        child = { cmd, args, opts };
        store.write('node.json', { port: 45123 });
        return { unref() {} };
      },
      fetchFn: async () => ({ ok: true }),
    });
    assert.equal(child.cmd, override || process.execPath);
    assert.equal(child.opts.env.ELECTRON_RUN_AS_NODE, override ? undefined : '1');
    assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(child.args[1], 'serve');
  }
});
