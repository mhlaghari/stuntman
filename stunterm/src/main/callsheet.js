'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const { stateDir, openStore } = require('../node/store.js');
const { createApi } = require('../web/api.js');
const { BrowserPane } = require('./browser-pane.js');
const { takeShot, createClipRecorder } = require('./capture.js');

function makeErr(code, status = 400, message = code) {
  const err = new Error(message); err.code = code; err.status = status; return err;
}

function resolveNodeBinary({ env = process.env, platform = process.platform, existsFn = fs.existsSync } = {}) {
  const override = env && typeof env.CS_NODE === 'string' ? env.CS_NODE.trim() : '';
  if (override) return override;
  if (platform === 'win32') return 'node.exe';
  for (const c of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) if (existsFn(c)) return c;
  return 'node';
}

function mainScriptPath({ baseDir = __dirname, platform = process.platform } = {}) {
  return (platform === 'win32' ? path.win32.join : path.posix.join)(baseDir, '..', 'node', 'main.js');
}

async function isHealthy(fetchFn, port) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return false;
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(1000) : undefined;
    const res = await fetchFn(`http://127.0.0.1:${port}/v1/health`, { signal });
    return Boolean(res && (res.ok || res.status === 200));
  } catch { return false; }
}

async function ensureNode({
  env = process.env, home = os.homedir(), platform = process.platform,
  packaged = false, spawnFn = childProcess.spawn, fetchFn = global.fetch, waitMs = 5000,
} = {}) {
  const store = openStore(stateDir({ env, home, platform }), { platform });
  const info = store.read('node.json', null);
  const existingToken = store.readText('local.token', '');
  if (info && (await isHealthy(fetchFn, info.port))) return { port: info.port, token: existingToken, started: false };

  const childEnv = Object.assign({}, env, env && env.STUNTERM_FAKE === '1' ? { CS_FAKE: '1' } : {});
  const embedded = packaged && !env.CS_NODE?.trim();
  if (embedded) childEnv.ELECTRON_RUN_AS_NODE = '1';
  const child = spawnFn(embedded ? process.execPath : resolveNodeBinary({ env, platform }), [mainScriptPath({ platform }), 'serve'], {
    detached: true, stdio: 'ignore', windowsHide: true, env: childEnv,
  });
  if (child && typeof child.unref === 'function') child.unref();

  const deadline = Date.now() + waitMs;
  while (Date.now() <= deadline) {
    const cur = store.read('node.json', null);
    if (cur && (await isHealthy(fetchFn, cur.port))) {
      return { port: cur.port, token: store.readText('local.token', ''), started: true };
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw makeErr('node_start_timeout', 503, 'callsheet node failed to start');
}

function localCookie({ port, token }) {
  return { url: 'http://127.0.0.1:' + port, name: 'cs', value: token, httpOnly: true, sameSite: 'strict' };
}

function isAuthorized(req, token) {
  if (!token) return false;
  const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || '').trim());
  if (!m) return false;
  const a = Buffer.from(m[1], 'utf8');
  const b = Buffer.from(String(token), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function readBody(req, maxBytes = 1048576) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) return reject(makeErr('too_large', 413));
      chunks.push(c);
    });
    req.on('end', () => {
      if (total === 0) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(makeErr('bad_json', 400)); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

async function dispatchBridgeCommand(body, { browserPane, captureDir, takeShotFn, clipRecorder }) {
  const op = body && typeof body.op === 'string' ? body.op : '';
  if (!op) throw makeErr('bad_op', 400);
  if (op === 'open' || op === 'goto') {
    await browserPane.open(body.url, body.bounds);
    return Object.assign({ ok: true }, browserPane.status());
  }
  if (op === 'back' || op === 'forward' || op === 'reload') {
    browserPane[op]();
    return Object.assign({ ok: true }, browserPane.status());
  }
  if (op === 'url') { const s = browserPane.status(); return { url: s.url, title: s.title }; }
  if (op === 'status') return Object.assign({}, browserPane.status(), { recording: Boolean(clipRecorder && clipRecorder.status().recording) });
  if (op === 'snapshot') return browserPane.snapshot({ selector: body.selector, maxNodes: body.maxNodes });
  if (op === 'click' || op === 'fill' || op === 'press') return browserPane.act({ op, selector: body.selector, value: body.value, key: body.key });
  if (op === 'console') return { logs: browserPane.logs({ errorsOnly: false }) };
  if (op === 'errors') return { errors: browserPane.logs({ errorsOnly: true }) };
  if (op === 'grab') return browserPane.pickElement();
  if (op === 'screenshot') return { pngBase64: (await browserPane.screenshot()).toString('base64') };
  if (op === 'shot') return takeShotFn({ captureFn: () => browserPane.screenshot(), dir: captureDir, label: body.label || 'shot' });
  if (op === 'record-start') { if (!clipRecorder) throw makeErr('recorder_unavailable', 503); return clipRecorder.start(body.label || 'clip'); }
  if (op === 'record-stop') { if (!clipRecorder) throw makeErr('recorder_unavailable', 503); return clipRecorder.stop(); }
  throw makeErr('bad_op', 400);
}

async function startBrowserBridge({ store, token, browserPane, captureDir, takeShotFn = takeShot, clipRecorder = null }) {
  const server = http.createServer(async (req, res) => {
    try {
      if (!isAuthorized(req, token)) return sendJson(res, 401, { error: 'unauthorized' });
      const urlPath = String(req.url || '/').split('?')[0];
      if (req.method === 'GET' && urlPath === '/status') {
        return sendJson(res, 200, Object.assign({}, browserPane.status(), { recording: Boolean(clipRecorder && clipRecorder.status().recording) }));
      }
      if (req.method === 'GET' && urlPath === '/preview') {
        const png = await browserPane.screenshot();
        return sendJson(res, 200, Object.assign({}, browserPane.status(), { pngBase64: png.toString('base64') }));
      }
      if (req.method === 'POST' && urlPath === '/command') {
        const body = await readBody(req);
        const result = await dispatchBridgeCommand(body, { browserPane, captureDir, takeShotFn, clipRecorder });
        return sendJson(res, 200, result);
      }
      return sendJson(res, 404, { error: 'not_found' });
    } catch (err) {
      const status = err && typeof err.status === 'number' ? err.status : 500;
      return sendJson(res, status, { error: (err && (err.code || err.message)) || 'internal' });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
  });
  const port = server.address().port;
  store.write('browser.json', { port, pid: process.pid });
  return {
    port,
    close() {
      if (!server.listening) return Promise.resolve();
      if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

async function registerFolder({ fetchFn = global.fetch, port, token, folderPath }) {
  if (!port || !token || !folderPath || typeof fetchFn !== 'function') return false;
  try {
    await fetchFn(`http://127.0.0.1:${port}/v1/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ path: folderPath }),
    });
    return true;
  } catch { return false; }
}

async function proxyCallsheetFetch({ fetchFn = global.fetch, port, token, reqPath, init = {} } = {}) {
  if (
    typeof reqPath !== 'string' ||
    !reqPath.startsWith('/v1/') ||
    reqPath.includes('://') ||
    reqPath.includes('\r') ||
    reqPath.includes('\n') ||
    reqPath.includes('..') ||
    reqPath.split('?')[0] === '/v1/events'
  ) {
    return { ok: false, status: 400, text: JSON.stringify({ error: 'bad_path' }) };
  }
  const method = String((init && init.method) || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST' && method !== 'PUT' && method !== 'DELETE') {
    return { ok: false, status: 405, text: JSON.stringify({ error: 'method_not_allowed' }) };
  }
  const headers = { Authorization: 'Bearer ' + token };
  const fetchOpts = { method, headers };
  if (init && init.body !== undefined && init.body !== null) {
    headers['Content-Type'] = 'application/json';
    fetchOpts.body = typeof init.body === 'string' ? init.body : JSON.stringify(init.body);
  }
  try {
    const res = await fetchFn('http://127.0.0.1:' + port + reqPath, fetchOpts);
    const text = await res.text();
    return { ok: Boolean(res.ok), status: Number(res.status) || 500, text };
  } catch {
    return { ok: false, status: 503, text: JSON.stringify({ error: 'unavailable' }) };
  }
}

async function boot({ win, ipcMain, packaged = false, env = process.env, home = os.homedir(), platform = process.platform }) {
  if ((env && env.STUNTERM_SMOKE) || (env && env.CALLSHEET === '0')) return null;
  const { port, token } = await ensureNode({ env, home, platform, packaged });
  if (win && win.webContents && win.webContents.session && win.webContents.session.cookies) {
    await win.webContents.session.cookies.set(localCookie({ port, token }));
  }
  const store = openStore(stateDir({ env, home, platform }), { platform });
  const captureDir = path.join(store.dir, 'captures');
  const browserPane = new BrowserPane({ win });
  const clipRecorder = createClipRecorder({ captureFn: () => browserPane.screenshot(), dir: captureDir });
  const bridge = await startBrowserBridge({ store, token, browserPane, captureDir, clipRecorder });

  const sendToWin = (ch, payload) => { if (win && !win.isDestroyed() && win.webContents) win.webContents.send(ch, payload); };
  browserPane.on('picked', (payload) => sendToWin('browser:picked', payload));
  browserPane.on('state', (payload) => sendToWin('browser:state', payload));

  const handle = (ch, fn) => { if (typeof ipcMain.removeHandler === 'function') ipcMain.removeHandler(ch); ipcMain.handle(ch, fn); };
  handle('callsheet:info', () => ({ port, url: 'http://127.0.0.1:' + port, token, smoke: Boolean(env && env.STUNTERM_SMOKE) }));
  // Stream on the main process. The renderer never needs a cross-origin
  // EventSource or a bearer token in its URL.
  let unsubscribe;
  handle('callsheet:watch', (_ev, enabled) => {
    if (unsubscribe) unsubscribe();
    unsubscribe = null;
    if (enabled) {
      const api = createApi({ base: 'http://127.0.0.1:' + port, token });
      unsubscribe = api.subscribe((evt) => sendToWin('callsheet:event', evt));
    }
  });
  handle('callsheet:fetch', (_ev, reqPath, init) => proxyCallsheetFetch({ port, token, reqPath, init }));
  handle('browser:open', async (_ev, url, bounds) => {
    try {
      await browserPane.open(url, bounds);
    } catch (err) {
      const st = browserPane.status();
      if (!st.loadError) throw err;
    }
    return browserPane.status();
  });
  handle('browser:bounds', (_ev, bounds) => { browserPane.setBounds(bounds); return { ok: true }; });
  handle('browser:action', async (_ev, op, arg) => {
    if (op === 'back' || op === 'forward' || op === 'reload') { browserPane[op](); return browserPane.status(); }
    if (op === 'devtools') { browserPane.toggleDevTools(); return { ok: true }; }
    if (op === 'close') { browserPane.close(); return browserPane.status(); }
    if (op === 'status') return Object.assign({}, browserPane.status(), { recording: clipRecorder.status().recording });
    if (op === 'errors') return { errors: browserPane.logs({ errorsOnly: true }) };
    if (op === 'navigate' || op === 'open') {
      const target = arg && typeof arg === 'object' ? arg.url : arg;
      await browserPane.open(target, arg && arg.bounds);
      return browserPane.status();
    }
    throw makeErr('bad_op', 400);
  });
  handle('browser:grab', () => browserPane.pickElement());
  handle('browser:shot', () => takeShot({ captureFn: () => browserPane.screenshot(), dir: captureDir, label: 'shot' }));
  handle('browser:record', async (_ev, action, label) => {
    if (action === 'start') return clipRecorder.start(label || 'clip');
    if (action === 'stop') return clipRecorder.stop();
    if (action === 'toggle') return clipRecorder.status().recording ? clipRecorder.stop() : clipRecorder.start(label || 'clip');
    return clipRecorder.status();
  });

  return {
    port, token,
    registerFolder: (folderPath) => registerFolder({ port, token, folderPath }),
    async close() { if (unsubscribe) unsubscribe(); try { browserPane.close(); } catch {} await bridge.close().catch(() => {}); },
  };
}

module.exports = { resolveNodeBinary, mainScriptPath, ensureNode, localCookie, startBrowserBridge, registerFolder, proxyCallsheetFetch, boot };
