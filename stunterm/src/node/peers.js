'use strict';

const PEER_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PEERS_FILE = 'peers.json';
const CACHE_FILE = 'peer-cache.json';
const KIND_KEY = Object.freeze({ sessions: 'sessions', projects: 'projects', ports: 'ports', briefing: 'events', search: 'items', telemetry: 'telemetry' });

function makeError(code, message, status = 400) {
  const err = new Error(message || code);
  err.code = code;
  err.status = status;
  return err;
}

function validatePeerUrl(url) {
  if (typeof url !== 'string' || /\s/.test(url)) throw makeError('bad_url', 'invalid peer url', 400);
  const clean = url.replace(/\/+$/, '');
  if (!clean.startsWith('https://') && !clean.startsWith('http://127.0.0.1:') && !clean.startsWith('http://localhost:')) {
    throw makeError('bad_url', 'peer url must use https:// or loopback http://', 400);
  }
  let parsed;
  try { parsed = new URL(clean); } catch { throw makeError('bad_url', 'unparseable peer url', 400); }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || !parsed.hostname) {
    throw makeError('bad_url', 'invalid peer url components', 400);
  }
  if (parsed.protocol === 'http:' && ((parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') || !parsed.port)) {
    throw makeError('bad_url', 'http peer url must target 127.0.0.1:<port> or localhost:<port>', 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw makeError('bad_url', 'bad protocol', 400);
  return clean;
}

function extractPeerAway(data, peerName) {
  if (!data || typeof data !== 'object') return false;
  const peerNode = Array.isArray(data.nodes) ? data.nodes.find((n) => n && n.name === peerName) || data.nodes[0] : null;
  return Boolean((peerNode && peerNode.away) || data.away);
}

function extractTelemetryMap(data, peerName) {
  if (data && data.telemetry && typeof data.telemetry === 'object' && !Array.isArray(data.telemetry)) {
    return peerName in data.telemetry ? { ...data.telemetry } : { [peerName]: data.telemetry };
  }
  const copy = data && typeof data === 'object' ? { ...data } : {};
  delete copy.nodes;
  return { [peerName]: copy };
}

function createPeers({ store, node, bus = null, fetchFn = global.fetch, now = Date.now, pollMs = 3000, timeoutMs = 4000 } = {}) {
  if (!store || typeof store.read !== 'function' || typeof store.write !== 'function') {
    throw makeError('bad_store', 'store with read/write is required', 400);
  }
  if (typeof node !== 'string' || !node.trim()) throw makeError('bad_node', 'node required', 400);

  const memCache = new Map();
  const pollState = new Map();
  let timer = null;
  let running = false;
  let pollInFlight = false;

  function readPeers() {
    const raw = store.read(PEERS_FILE, []);
    return Array.isArray(raw) ? raw.filter((p) => p && typeof p.name === 'string' && typeof p.url === 'string') : [];
  }

  const pending = new Map();
  function peerGetJson(peer, suffix) {
    const key = JSON.stringify([peer.url, peer.token, suffix]);
    if (!pending.has(key)) {
      pending.set(key, fetchPeer(peer, suffix).finally(() => pending.delete(key)));
    }
    return pending.get(key);
  }

  async function fetchPeer(peer, suffix) {
    const res = await fetchFn(`${peer.url.replace(/\/+$/, '')}${suffix}`, {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${peer.token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res || !res.ok) throw new Error('peer_http_error');
    return res.json();
  }

  function list() {
    return readPeers().map((p) => ({ name: p.name, url: p.url.replace(/\/+$/, '') }));
  }

  function add({ name, url, token } = {}) {
    if (typeof name !== 'string' || !PEER_NAME_RE.test(name)) throw makeError('bad_name', 'invalid peer name', 400);
    const cleanUrl = validatePeerUrl(url);
    if (typeof token !== 'string' || token.trim().length === 0) throw makeError('bad_token', 'token required', 400);
    const peers = readPeers();
    const entry = { name, url: cleanUrl, token: token.trim() };
    const idx = peers.findIndex((p) => p.name === name);
    if (idx >= 0) peers[idx] = entry;
    else peers.push(entry);
    store.write(PEERS_FILE, peers);
    return { name, url: cleanUrl };
  }

  function remove(name) {
    const peers = readPeers();
    const next = peers.filter((p) => p.name !== name);
    if (next.length === peers.length) return false;
    store.write(PEERS_FILE, next);
    pollState.delete(name);
    return true;
  }

  async function aggregate(kind, local = {}, extraQuery = {}) {
    if (!Object.prototype.hasOwnProperty.call(KIND_KEY, kind)) throw makeError('bad_kind', `bad kind: ${String(kind)}`, 400);
    const prop = KIND_KEY[kind];
    const peers = readPeers();
    const qs = new URLSearchParams({ scope: 'local' });
    const extraParts = [];
    for (const k of Object.keys((extraQuery && typeof extraQuery === 'object' && extraQuery) || {}).sort()) {
      const v = extraQuery[k];
      if (k !== 'scope' && k !== 'node' && v !== undefined && v !== null) {
        qs.set(k, String(v));
        extraParts.push(`${k}=${v}`);
      }
    }
    const queryStr = qs.toString();
    const cacheSuffix = extraParts.join('&');
    const rawDisk = kind === 'projects' ? store.read(CACHE_FILE, {}) : null;
    const diskCache = rawDisk && typeof rawDisk === 'object' && !Array.isArray(rawDisk) ? { ...rawDisk } : {};
    let diskDirty = false;

    const results = await Promise.all(peers.map(async (peer) => {
      const memKey = `${kind}:${peer.name}:${cacheSuffix}`;
      // While subscribed, poll() owns the remote session fetch. An offline
      // machine must never delay the local queue or its permission prompts.
      if (running && kind === 'sessions') {
        const snapshot = pollState.get(peer.name);
        const current = snapshot && snapshot.url === peer.url && snapshot.token === peer.token;
        const ok = Boolean(current && snapshot.ok);
        return {
          name: peer.name, ok, stale: !ok, away: ok && snapshot.away,
          value: current ? snapshot.sessions : [],
        };
      }
      try {
        const data = await peerGetJson(peer, `/v1/${kind}?${queryStr}`);
        const value = kind === 'telemetry'
          ? extractTelemetryMap(data, peer.name)
          : (data && Array.isArray(data[prop]) ? data[prop] : []);
        if (kind !== 'search' && kind !== 'briefing') memCache.set(memKey, value);
        if (kind === 'projects') { diskCache[peer.name] = { projects: value, cachedAt: now() }; diskDirty = true; }
        return { name: peer.name, ok: true, stale: false, away: extractPeerAway(data, peer.name), value };
      } catch {
        let cached = memCache.get(memKey);
        if (cached === undefined && kind === 'projects' && diskCache[peer.name] && Array.isArray(diskCache[peer.name].projects)) {
          cached = diskCache[peer.name].projects;
          memCache.set(memKey, cached);
        }
        return { name: peer.name, ok: false, stale: true, away: false, value: cached !== undefined ? cached : (kind === 'telemetry' ? {} : []) };
      }
    }));

    if (kind === 'projects' && diskDirty) store.write(CACHE_FILE, diskCache);
    const nodes = Array.isArray(local.nodes) ? local.nodes.slice() : [{ name: node, ok: true, stale: false, away: false }];
    for (const r of results) nodes.push({ name: r.name, ok: r.ok, stale: r.stale, away: r.away });

    if (kind === 'telemetry') {
      let mergedMap = {};
      if (local.telemetry && typeof local.telemetry === 'object' && !Array.isArray(local.telemetry)) {
        mergedMap = { ...local.telemetry };
      } else if (local.node) {
        const copy = { ...local };
        delete copy.nodes;
        mergedMap = { [local.node]: copy };
      }
      for (const r of results) Object.assign(mergedMap, r.value);
      return { ...local, telemetry: mergedMap, nodes };
    }
    const mergedList = Array.isArray(local[prop]) ? local[prop].slice() : [];
    for (const r of results) mergedList.push(...r.value);
    return { ...local, [prop]: mergedList, nodes };
  }

  async function forwardIfRemote(req) {
    if (!req) return null;
    let target = '';
    if (req.params && typeof req.params.id === 'string' && req.params.id.includes('~')) {
      target = req.params.id.slice(0, req.params.id.indexOf('~'));
    } else if (req.query && typeof req.query.session === 'string' && req.query.session.includes('~')) {
      target = req.query.session.slice(0, req.query.session.indexOf('~'));
    } else if (req.query && req.query.node) target = String(req.query.node);
    else if (req.body && typeof req.body === 'object' && req.body.node) target = String(req.body.node);
    if (!target || target === node) return null;

    const peer = readPeers().find((p) => p.name === target);
    if (!peer) return { status: 404, json: { error: 'unknown_node' } };

    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries((req.query && typeof req.query === 'object' && req.query) || {})) {
      if (k !== 'node' && k !== 'scope' && v !== undefined && v !== null) qs.set(k, String(v));
    }
    const qStr = qs.toString();
    const targetUrl = `${peer.url.replace(/\/+$/, '')}${req.path || '/'}${qStr ? `?${qStr}` : ''}`;
    const method = String(req.method || 'GET').toUpperCase();
    const headers = { Accept: 'application/json', Authorization: `Bearer ${peer.token}` };
    const init = { method, headers, signal: AbortSignal.timeout(timeoutMs) };
    const hasBody = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) &&
      req.body != null && (typeof req.body !== 'object' || Object.keys(req.body).length > 0);
    if (hasBody) {
      headers['Content-Type'] = 'application/json';
      init.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    }
    try {
      const res = await fetchFn(targetUrl, init);
      let parsedJson = null;
      if (res && typeof res.json === 'function') {
        try { parsedJson = await res.json(); } catch (e) {
          if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw e;
        }
      }
      return { status: res.status, json: parsedJson };
    } catch { return { status: 504, json: { error: 'peer_unreachable' } }; }
  }

  async function poll() {
    if (!running || pollInFlight) return;
    pollInFlight = true;
    try {
      const peers = readPeers();
      const active = new Set(peers.map((p) => p.name));
      for (const k of Array.from(pollState.keys())) if (!active.has(k)) pollState.delete(k);
      await Promise.all(peers.map(async (peer) => {
        let ok = false;
        let summary = '';
        let sessions = [];
        let away = false;
        try {
          const data = await peerGetJson(peer, '/v1/sessions?scope=local');
          sessions = data && Array.isArray(data.sessions) ? data.sessions : [];
          ok = true;
          away = extractPeerAway(data, peer.name);
          summary = JSON.stringify({ away, sessions });
          memCache.set(`sessions:${peer.name}:`, sessions);
        } catch { ok = false; }
        if (!running) return;
        const prev = pollState.get(peer.name);
        const samePeer = prev && prev.url === peer.url && prev.token === peer.token;
        if (!samePeer || prev.ok !== ok || (ok && prev.summary !== summary)) {
          if (!ok && samePeer) sessions = prev.sessions;
          pollState.set(peer.name, { ok, summary, sessions, away, url: peer.url, token: peer.token });
          if (bus && typeof bus.emit === 'function') bus.emit('event', { type: 'node.changed', name: peer.name, ok });
        }
      }));
    } finally { pollInFlight = false; }
  }

  function start() {
    if (running) return;
    running = true;
    poll();
    timer = setInterval(poll, pollMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    running = false;
    pollState.clear();
    if (timer) { clearInterval(timer); timer = null; }
  }

  return { list, add, remove, aggregate, forwardIfRemote, start, stop };
}

module.exports = { createPeers, validatePeerUrl };
