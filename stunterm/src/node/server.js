'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const SEC_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store' };
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2',
};
const ROLE_ALLOW = { device: ['device', 'peer', 'local'], peer: ['peer', 'local'], local: ['local'], hook: ['hook', 'local'] };
const STATIC_PATH_RE = /^\/[a-z0-9][a-z0-9.-]*$/i;
const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);

function httpError(status, code, message) {
  const err = new Error(message || code);
  err.status = status;
  err.code = code;
  return err;
}

function sendJson(req, res, status, payload, extraHeaders) {
  if (res.headersSent || res.writableEnded) return;
  const body = payload === undefined ? '' : JSON.stringify(payload);
  const headers = Object.assign({}, SEC_HEADERS, extraHeaders);
  if (payload !== undefined && !headers['Content-Type'] && !headers['content-type']) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
  }
  headers['Content-Length'] = Buffer.byteLength(body, 'utf8');
  if (status === 413 && !req.complete) {
    headers.Connection = 'close';
    res.once('finish', () => req.destroy());
  }
  res.writeHead(status, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

function extractToken(headers) {
  const bearer = /^Bearer\s+(\S+)$/i.exec(String(headers.authorization || '').trim());
  if (bearer) return bearer[1];
  for (const part of String(headers.cookie || '').split(';')) {
    const t = part.trim();
    const eq = t.indexOf('=');
    if (eq > 0 && t.slice(0, eq).trim() === 'cs') {
      const raw = t.slice(eq + 1).trim();
      try { return decodeURIComponent(raw); } catch { return raw; }
    }
  }
  return '';
}

function matchRoute(routes, method, pathname) {
  const pSegs = pathname.split('/');
  for (const route of routes) {
    if (route.method !== method) continue;
    const rSegs = String(route.path || '').split('/');
    if (rSegs.length !== pSegs.length) continue;
    if (!rSegs.every((r, i) => (r.startsWith(':') ? pSegs[i].length > 0 : r === pSegs[i]))) continue;
    const params = {};
    for (let i = 0; i < rSegs.length; i += 1) {
      if (rSegs[i].startsWith(':')) {
        try { params[rSegs[i].slice(1)] = decodeURIComponent(pSegs[i]); } catch { return { badParam: true }; }
      }
    }
    return { route, params };
  }
  return null;
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    let settled = false;
    const done = (fn, val) => { if (!settled) { settled = true; fn(val); } };
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        if (total > maxBytes + 1048576) done(reject, httpError(413, 'too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return done(reject, httpError(413, 'too_large'));
      if (total === 0) return done(resolve, {});
      try { done(resolve, JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { done(reject, httpError(400, 'bad_json')); }
    });
    req.on('error', (err) => done(reject, tooLarge ? httpError(413, 'too_large') : err));
  });
}

function createServer({ ctx = {}, routes = [], webDir = null, allowedHosts = [], tailscaleUser = '' } = {}) {
  const bus = (ctx && ctx.bus) || new EventEmitter();
  const allowedSet = new Set(allowedHosts.map((h) => String(h).toLowerCase()));
  let expectedTsUser = String(tailscaleUser || '').toLowerCase();
  const sseClients = new Set();
  const eventMeta = new WeakMap();
  let seqCounter = 0;
  let boundPort = 0;

  function checkGuard(req) {
    const host = String(req.headers.host || '').toLowerCase();
    const hasProxy = Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-proto'] || req.headers['tailscale-user-login']);
    const isLoopbackHost = host === '127.0.0.1:' + boundPort || host === 'localhost:' + boundPort || host === '127.0.0.1' || host === 'localhost';
    const isDirectLoopback = isLoopbackHost && !hasProxy;

    if (!isLoopbackHost && !allowedSet.has(host)) return { error: 'bad_host' };
    if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') return { error: 'cross_site' };
    if (req.headers.origin !== undefined) {
      let originUrl;
      try { originUrl = new URL(req.headers.origin); } catch { return { error: 'bad_origin' }; }
      if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return { error: 'bad_origin' };
      const originHost = originUrl.host.toLowerCase();
      if (originHost !== host && !allowedSet.has(originHost)) return { error: 'bad_origin' };
      const fwdHttps = String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
      if ((fwdHttps || host.endsWith('.ts.net') || host.replace(/:\d+$/, '').endsWith('.ts.net')) && originUrl.protocol !== 'https:') {
        return { error: 'bad_origin' };
      }
    }
    if (!isDirectLoopback && expectedTsUser && String(req.headers['tailscale-user-login'] || '').toLowerCase() !== expectedTsUser) {
      return { error: 'tailscale_user_mismatch' };
    }
    return { isDirectLoopback };
  }

  function authenticate(req, role) {
    if (role === 'public') return { device: null };
    const token = extractToken(req.headers);
    const verify = ctx && ctx.auth && typeof ctx.auth.verify === 'function' ? ctx.auth.verify : null;
    const device = token && verify ? verify(token) : null;
    if (!device) return { status: 401, error: 'unauthorized' };
    if (!(ROLE_ALLOW[role] || []).includes(device.role)) return { status: 403, error: 'forbidden' };
    return { device };
  }

  function handleSse(req, res) {
    const authRes = authenticate(req, 'device');
    if (authRes.error) return sendJson(req, res, authRes.status, { error: authRes.error });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Content-Type-Options': 'nosniff' });
    res.write('data: {"type":"resync"}\n\n');
    const onEvent = (obj) => {
      if (res.writableEnded || res.destroyed) return;
      let meta = obj && typeof obj === 'object' ? eventMeta.get(obj) : null;
      if (!meta) {
        meta = { seq: obj && obj.seq !== undefined ? obj.seq : (seqCounter += 1), ts: obj && obj.ts !== undefined ? obj.ts : Date.now() };
        if (obj && typeof obj === 'object') eventMeta.set(obj, meta);
      }
      res.write(`id: ${meta.seq}\ndata: ${JSON.stringify(Object.assign({}, obj, meta))}\n\n`);
    };
    const timer = setInterval(() => { if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n'); }, 20000);
    timer.unref();
    const entry = {
      res,
      cleanup() {
        if (!sseClients.delete(entry)) return;
        clearInterval(timer);
        bus.removeListener('event', onEvent);
        if (!sseClients.size) bus.emit('watch', false);
        if (!res.writableEnded) res.end();
      },
    };
    sseClients.add(entry);
    bus.on('event', onEvent);
    if (sseClients.size === 1) bus.emit('watch', true);
    req.on('close', entry.cleanup);
    res.on('close', entry.cleanup);
  }

  async function handleStatic(req, res, pathname) {
    if (!webDir || (req.method !== 'GET' && req.method !== 'HEAD')) return sendJson(req, res, 404, { error: 'not_found' });
    const fileName = pathname === '/' ? 'index.html' : STATIC_PATH_RE.test(pathname) && !pathname.includes('..') ? pathname.slice(1) : null;
    if (!fileName) return sendJson(req, res, 404, { error: 'not_found' });
    const baseDir = path.resolve(webDir);
    const fullPath = path.resolve(baseDir, fileName);
    if (path.dirname(fullPath) !== baseDir) return sendJson(req, res, 404, { error: 'not_found' });
    try {
      const st = await fs.promises.stat(fullPath);
      if (!st.isFile()) return sendJson(req, res, 404, { error: 'not_found' });
      const buf = await fs.promises.readFile(fullPath);
      const mime = MIME_TYPES[path.extname(fileName).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, Object.assign({}, SEC_HEADERS, { 'Content-Type': mime, 'Content-Length': buf.length }));
      res.end(req.method === 'HEAD' ? undefined : buf);
    } catch {
      sendJson(req, res, 404, { error: 'not_found' });
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const guard = checkGuard(req);
      if (guard.error) return sendJson(req, res, 403, { error: guard.error });
      const rawUrl = String(req.url || '/');
      const qIdx = rawUrl.indexOf('?');
      const pathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
      const rawQuery = qIdx === -1 ? '' : rawUrl.slice(qIdx + 1);

      if (req.method === 'GET' && pathname === '/v1/events') return handleSse(req, res);
      if (pathname === '/v1' || pathname.startsWith('/v1/')) {
        const matched = matchRoute(routes, req.method, pathname);
        if (!matched) return sendJson(req, res, 404, { error: 'not_found' });
        if (matched.badParam) return sendJson(req, res, 400, { error: 'bad_param' });
        const { route, params } = matched;
        const role = route.role || 'device';
        if ((role === 'local' || role === 'hook' || route.loopbackOnly === true) && !guard.isDirectLoopback) {
          return sendJson(req, res, 403, { error: 'loopback_only' });
        }
        const authRes = authenticate(req, role);
        if (authRes.error) return sendJson(req, res, authRes.status, { error: authRes.error });
        const body = BODY_METHODS.has(req.method) ? await readJsonBody(req, route.maxBytes || 65536) : undefined;
        const query = Object.fromEntries(new URLSearchParams(rawQuery));
        const out = await route.handler({ method: req.method, path: pathname, params, query, body, headers: req.headers, device: authRes.device, ctx, raw: req, res });
        if (!res.headersSent && !res.writableEnded) {
          const { status = 200, json, headers } = out || {};
          sendJson(req, res, status, json, headers);
        }
        return;
      }
      await handleStatic(req, res, pathname);
    } catch (err) {
      if (err && typeof err.status === 'number' && err.status >= 100 && err.status <= 599) {
        return sendJson(req, res, err.status, { error: err.code || 'error' });
      }
      sendJson(req, res, 500, { error: 'internal' });
    }
  });

  function listen(port = 0) {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', reject);
        const addr = server.address();
        boundPort = addr && typeof addr === 'object' ? addr.port : port;
        resolve({ port: boundPort });
      });
    });
  }

  function close() {
    const active = Array.from(sseClients);
    for (const client of active) client.cleanup();
    if (!server.listening) return Promise.resolve();
    return new Promise((resolve) => {
      const force = setTimeout(() => {
        for (const c of active) if (!c.res.destroyed) c.res.destroy();
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      }, 50);
      force.unref();
      server.close(() => { clearTimeout(force); resolve(); });
      if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
    });
  }

  // Lets one more address in, only for this Tailscale user.
  function allow(host, user) {
    allowedSet.add(String(host).toLowerCase());
    expectedTsUser = String(user).toLowerCase();
  }

  return { listen, close, bus, allow, port: () => boundPort };
}

module.exports = { createServer, httpError };
