'use strict';

function makeError(status, code, message) {
  const err = new Error(message || code);
  err.status = status;
  err.code = code;
  return err;
}

async function maybeForward(req) {
  if (req.ctx && req.ctx.peers && typeof req.ctx.peers.forwardIfRemote === 'function') {
    const fwd = await req.ctx.peers.forwardIfRemote(req);
    if (fwd) return fwd;
  }
  return null;
}

async function callBridge({
  store,
  auth,
  fetchFn = global.fetch,
  method = 'GET',
  path,
  body,
  timeoutMs = 8000,
} = {}) {
  const info = store && typeof store.read === 'function' ? store.read('browser.json', null) : null;
  const port = info && typeof info.port === 'number' ? info.port : NaN;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw makeError(503, 'browser_not_open', 'Browser bridge is not open');
  }

  const token = auth && typeof auth.localToken === 'function' ? auth.localToken() : '';
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const init = {
    method,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetchFn(`http://127.0.0.1:${port}${path}`, init);
  } catch {
    throw makeError(503, 'browser_not_open', 'Browser bridge is unreachable');
  }

  const json = res && typeof res.json === 'function' ? await res.json().catch(() => null) : null;
  if (!res || !res.ok) {
    const code = (json && json.error) || `bridge_${res ? res.status : 502}`;
    throw makeError(res && res.status ? res.status : 502, code, code);
  }
  return json;
}

const routes = [
  {
    method: 'GET',
    path: '/v1/browser/status',
    role: 'device',
    async handler(req) {
      const fwd = await maybeForward(req);
      if (fwd) return fwd;
      const json = await callBridge({
        store: req.ctx.store,
        auth: req.ctx.auth,
        method: 'GET',
        path: '/status',
      });
      return { status: 200, json };
    },
  },
  {
    method: 'GET',
    path: '/v1/browser/preview',
    role: 'device',
    async handler(req) {
      const fwd = await maybeForward(req);
      if (fwd) return fwd;
      const json = await callBridge({
        store: req.ctx.store,
        auth: req.ctx.auth,
        method: 'GET',
        path: '/preview',
      });
      return { status: 200, json };
    },
  },
  {
    method: 'POST',
    path: '/v1/browser/command',
    role: 'local',
    loopbackOnly: true,
    async handler(req) {
      if (!req.body || typeof req.body.op !== 'string' || req.body.op.length === 0) {
        throw makeError(400, 'bad_op', 'Missing or invalid op');
      }
      const json = await callBridge({
        store: req.ctx.store,
        auth: req.ctx.auth,
        method: 'POST',
        path: '/command',
        body: req.body,
      });
      return { status: 200, json };
    },
  },
];

module.exports = { routes, callBridge };
