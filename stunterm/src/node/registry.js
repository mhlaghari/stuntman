'use strict';

const { createHash } = require('node:crypto');
const { ALLOWED_START_VENDORS, makeError, normalizeSession, checkAdapter } = require('./adapter-contract');

const { createDiscovery } = require('./discovery');

const KEYS = new Set(['1', '2', '3', '4', '5', '6', '7', '8', '9', 'y', 'n', 'enter', 'esc', 'up', 'down', 'tab', 'space']);

// The same question gives the same mark. Timers and spinners do not change it.
const screenMark = (text) => createHash('sha1').update(String(text).replace(/[^A-Za-z]+/g, '')).digest('hex');

const STATE_RANK = Object.freeze({ needs_you: 0, working: 1, idle: 2, done: 3, error: 4, unknown: 5 });

function parseId(id) {
  if (typeof id !== 'string') return null;
  const first = id.indexOf('~');
  if (first <= 0) return null;
  const second = id.indexOf('~', first + 1);
  if (second <= first + 1) return null;
  const localId = id.slice(second + 1);
  if (!localId) return null;
  return { node: id.slice(0, first), adapter: id.slice(first + 1, second), localId };
}

function compareSessions(a, b) {
  const ra = STATE_RANK[a.state] ?? 5;
  const rb = STATE_RANK[b.state] ?? 5;
  if (ra !== rb) return ra - rb;
  if (a.state === 'needs_you') {
    const sa = a.needs && Number.isFinite(a.needs.since) ? a.needs.since : a.updatedAt;
    const sb = b.needs && Number.isFinite(b.needs.since) ? b.needs.since : b.updatedAt;
    if (sa !== sb) return sa - sb;
  }
  return b.updatedAt !== a.updatedAt ? b.updatedAt - a.updatedAt : a.id.localeCompare(b.id);
}

function createRegistry({ node, adapters = [], bus = null, now = Date.now, staleCarrierHideMs = 15 * 60 * 1000 } = {}) {
  if (typeof node !== 'string' || !node.trim()) {
    throw makeError('bad_node', 'node must be a non-empty string', 400);
  }
  const adapterList = Array.from(adapters, (a) => checkAdapter(a));
  const adapterMap = new Map();
  const healthMap = new Map();
  for (const a of adapterList) {
    if (adapterMap.has(a.name)) throw new Error(`duplicate adapter: ${a.name}`);
    adapterMap.set(a.name, a);
    healthMap.set(a.name, { adapter: a.name, ok: true, error: null });
  }

  let prevSnapshot = new Map();
  let sessionsById = new Map();
  let carrierBinding = new Map();
  let dirty = true;
  let started = false;
  let debounceTimer = null;
  let listeners = [];
  const discovery = new Map();
  const watched = () => Boolean(bus?.listenerCount?.('event'));
  let listing = null;

  function emitDiffs(nextSessions) {
    const nextMap = new Map();
    const canEmit = Boolean(bus && typeof bus.emit === 'function');
    for (const s of nextSessions) {
      const json = JSON.stringify(s);
      const reqId = s.needs ? s.needs.requestId : null;
      nextMap.set(s.id, { json, state: s.state, reqId });
      if (!canEmit) continue;
      const prev = prevSnapshot.get(s.id);
      if (!prev || prev.json !== json) {
        bus.emit('event', { type: 'session.upsert', session: s });
      }
      if (s.state === 'needs_you') {
        if (!prev || prev.state !== 'needs_you' || prev.reqId !== reqId) {
          bus.emit('event', { type: 'needs_you', id: s.id, needs: s.needs });
        }
      } else if (prev && prev.state === 'needs_you') {
        bus.emit('event', { type: 'resolved', id: s.id });
      }
    }
    if (canEmit) {
      for (const [id, prev] of prevSnapshot.entries()) {
        if (!nextMap.has(id)) {
          if (prev.state === 'needs_you') bus.emit('event', { type: 'resolved', id });
          bus.emit('event', { type: 'session.remove', id });
        }
      }
    }
    prevSnapshot = nextMap;
  }

  // One agent process can surface three times: as a listed row, as a row of its
  // own service and as the terminal it runs in. Keep one row with all abilities.
  function joinAgents(rows) {
    const terminalByPid = new Map(rows.filter(e => e.adapter.name === 'hc' && e.session.pid)
      .map(e => [e.session.pid, e]));
    const twins = new Map(rows.filter(e => ['hooks', 'agy', 'llh'].includes(e.adapter.name)).map(e => [e.localId, e]));
    const workers = adapterMap.get('cli')?.headless;
    return rows.filter(entry => {
      const cli = entry.adapter.name === 'cli';
      if (entry.adapter.name === 'agy' && entry.session.state === 'idle' && workers?.has(entry.localId)) return false;
      if (!cli && entry.adapter.name !== 'claude-agents') return true;
      const { session } = entry;
      const twin = twins.get(entry.localId);
      const kept = twin || entry;
      if (twin) {
        twin.transcript = entry.adapter;
        if (cli) {
          if (twin.session.state !== 'needs_you') Object.assign(twin.session, { state: session.state, needs: session.needs });
        } else twin.session.title = session.title;
        twin.session.pid = session.pid;
        twin.session.remote = session.remote;
      }
      if (session.carrier) {
        kept.session.carrier = session.carrier;
        kept.samePid = true;
      }
      const terminal = terminalByPid.get(session.pid);
      if (terminal) {
        kept.session.carrier = { kind: 'hc', id: terminal.localId };
        kept.samePid = true;
        // herdr-core sees an open question that these agents do not write down.
        if (cli && terminal.session.state === 'needs_you') Object.assign(kept.session, { state: 'needs_you', needs: terminal.session.needs });
      }
      return !twin;
    });
  }

  function list() {
    if (!listing) listing = collect().finally(() => { listing = null; });
    return listing;
  }

  async function collect() {
    const listable = adapterList.filter((a) => a.carrierOnly !== true);
    const groups = await Promise.all(
      listable.map(async (a) => {
        try {
          const source = discovery.get(a);
          const rawRows = source ? source.list() : await a.list();
          const entries = (Array.isArray(rawRows) ? rawRows : []).map((raw) => {
            const norm = normalizeSession(raw);
            return {
              session: { ...norm, id: `${node}~${a.name}~${norm.id}`, node, adapter: a.name },
              adapter: a,
              localId: norm.id,
            };
          });
          healthMap.set(a.name, { adapter: a.name, ok: true, error: null });
          return entries;
        } catch (err) {
          healthMap.set(a.name, {
            adapter: a.name,
            ok: false,
            error: err && err.message ? err.message : String(err),
          });
          return [];
        }
      })
    );

    const collected = joinAgents(groups.flat());
    const listedKeys = new Set(collected.map((e) => `${e.adapter.name}:${e.localId}`));
    const ts = now();
    const hiddenCarrierKeys = new Set();
    const nextCarrierBinding = new Map();

    for (const { session, adapter, localId, samePid } of collected) {
      if (!session.carrier) continue;
      const K = adapterMap.get(session.carrier.kind);
      const X = session.carrier.id;
      if (!K || !X || (K.name === adapter.name && X === localId)) continue;
      const key = `${K.name}:${X}`;
      const exists = K.carrierOnly === true || listedKeys.has(key);
      if (exists && (samePid || ts - session.updatedAt <= staleCarrierHideMs)) {
        nextCarrierBinding.set(session.id, { adapter: K, localId: X });
        if (K.caps.send) session.caps.send = !(session.state === 'needs_you' && ['hc', 'cmux'].includes(K.name));
        if (K.caps.read) session.caps.read = true;
        hiddenCarrierKeys.add(key);
      }
    }

    const visible = [];
    const nextById = new Map();
    for (const entry of collected) {
      if (hiddenCarrierKeys.has(`${entry.adapter.name}:${entry.localId}`)) {
        nextCarrierBinding.delete(entry.session.id);
        continue;
      }
      visible.push(entry.session);
      nextById.set(entry.session.id, entry);
    }

    visible.sort(compareSessions);
    sessionsById = nextById;
    carrierBinding = nextCarrierBinding;
    dirty = false;
    emitDiffs(visible);
    return visible;
  }

  function scheduleRefresh() {
    dirty = true;
    if (!started || !watched()) return;
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (started && watched()) list().catch(() => {});
    }, 50);
    if (typeof debounceTimer.unref === 'function') debounceTimer.unref();
  }

  // The open conversation grew. Clients reload its messages, not the list.
  function onMessages(localId) {
    for (const [id, entry] of sessionsById) {
      if (entry.localId === localId) bus?.emit?.('event', { type: 'session.messages', id });
    }
  }

  async function start() {
    if (started) return;
    started = true;
    for (const a of adapterList) {
      const source = createDiscovery(a, { now, watched, changed: scheduleRefresh });
      if (source) discovery.set(a, source);
      const fn = () => {
        if (source) source.invalidate();
        else scheduleRefresh();
      };
      a.on('change', fn);
      a.on('messages', onMessages);
      listeners.push({ adapter: a, fn });
    }
    await Promise.all(adapterList.filter(a => !discovery.has(a)).map(a => {
      if (a.name !== 'hc') return a.start();
      // hc emits a snapshot when connected. Keep the API available during startup.
      a.start().catch(err => healthMap.set(a.name, { adapter: a.name, ok: false, error: err.message }));
    }));
  }

  async function stop() {
    started = false;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = null;
    for (const { adapter, fn } of listeners) {
      if (typeof adapter.off === 'function') adapter.off('change', fn);
      else if (typeof adapter.removeListener === 'function') adapter.removeListener('change', fn);
      adapter.off?.('messages', onMessages);
    }
    listeners = [];
    for (const source of discovery.values()) source.stop();
    discovery.clear();
    await Promise.all(adapterList.map((a) => a.stop()));
  }

  async function resolveSession(id) {
    const parsed = parseId(id);
    if (!parsed || parsed.node !== node || !adapterMap.has(parsed.adapter)) {
      throw makeError('not_found', 'session not found', 404);
    }
    if (dirty || !sessionsById.has(id)) await list();
    const entry = sessionsById.get(id);
    if (!entry) throw makeError('not_found', 'session not found', 404);
    return { ...entry, carrier: carrierBinding.get(id) || null };
  }

  async function read(id, { limit = 50 } = {}) {
    const { session, adapter, localId, carrier, transcript } = await resolveSession(id);
    if (!session.caps.read) throw makeError('unsupported', 'read unsupported', 409);
    let res = null;
    let unsupportedErr = null;
    try {
      res = transcript ? await transcript.read(localId, { limit }).catch(() => null) : null;
      if (!res?.messages.length) res = await adapter.read(localId, { limit });
    } catch (err) {
      if (err && err.code === 'unsupported') unsupportedErr = err;
      else throw err;
    }
    if ((!res || !Array.isArray(res.messages) || res.messages.length === 0) && carrier && carrier.adapter.caps.read) {
      return carrier.adapter.read(carrier.localId, { limit });
    }
    if (unsupportedErr) throw unsupportedErr;
    return res;
  }

  // Recheck a cached provider only at dispatch, without slowing normal listing.
  async function verifyIdle(id, expected) {
    const { session, adapter, localId } = await resolveSession(id);
    const current = discovery.has(adapter)
      ? (await adapter.list()).find(row => row.id === localId)
      : session;
    if (!current || current.state !== 'idle' || !session.caps.send || current.cwd !== expected.cwd ||
        current.vendor !== expected.vendor || (expected.pid && current.pid !== expected.pid))
      throw makeError('target_changed', 'Destination changed since preview', 409);
  }

  // A session as it is this moment, not as last listed.
  async function liveSession(id) {
    const { session, localId } = await resolveSession(id);
    const cli = adapterMap.get(session.adapter === 'cli' ? 'cli' : 'claude-agents');
    const current = cli && (await cli.list()).find(row => row.id === localId);
    if (!current) throw makeError('not_found', 'not a running session', 404);
    return { sessionId: localId, session: { ...current, carrier: session.carrier } };
  }

  async function send(id, text) {
    const { session, adapter, localId, carrier } = await resolveSession(id);
    if (!session.caps.send) throw makeError('unsupported', 'send unsupported', 409);
    dirty = true;
    if (carrier && carrier.adapter.caps.send) {
      if (carrier.adapter.name === 'cmux') return carrier.adapter.send(carrier.localId, text, { pid: session.pid });
      const singleLine = String(text == null ? '' : text).replace(/[\r\n]+/g, ' ').trim();
      return carrier.adapter.send(carrier.localId, singleLine);
    }
    return adapter.send(localId, text);
  }

  async function terminalFor(id) {
    const { session, adapter, localId, carrier } = await resolveSession(id);
    const host = carrier || { adapter, localId };
    if (!host.adapter.screen) throw makeError('unsupported', 'no terminal to read', 409);
    return { host, pid: session.pid };
  }

  async function screen(id) {
    const { host, pid } = await terminalFor(id);
    const text = await host.adapter.screen(host.localId, { pid });
    return { text, mark: screenMark(text) };
  }

  // Presses one key, only while the terminal still shows what the person saw.
  async function press(id, key, mark) {
    if (!KEYS.has(key)) throw makeError('bad_key', 'key not allowed', 400);
    const { host, pid } = await terminalFor(id);
    if (screenMark(await host.adapter.screen(host.localId, { pid })) !== mark) throw makeError('screen_changed', 'The terminal changed', 409);
    dirty = true;
    await host.adapter.press(host.localId, key, { pid });
  }

  async function approve(id, requestId, decision) {
    const { session, adapter, localId } = await resolveSession(id);
    if (!session.caps.approve) throw makeError('unsupported', 'approve unsupported', 409);
    dirty = true;
    try {
      return await adapter.approve(localId, requestId, decision);
    } catch (err) {
      if (err && err.code === 'stale' && err.status == null) err.status = 409;
      throw err;
    }
  }

  async function startSession({ adapter: adapterName, cwd, vendor, prompt } = {}) {
    if (!ALLOWED_START_VENDORS.includes(vendor)) {
      throw makeError('bad_vendor', 'unsupported vendor: ' + vendor, 400);
    }
    const target = adapterName ? adapterMap.get(adapterName) : adapterList.find((a) => a.caps.start === true);
    if (!target || !target.caps.start) throw makeError('unsupported', 'start unsupported', 409);
    const res = await target.startSession({ cwd, vendor, ...(prompt ? { prompt } : {}) });
    dirty = true;
    return { id: `${node}~${target.name}~${res.id}` };
  }

  function health() {
    return adapterList.map((a) => ({ ...healthMap.get(a.name) }));
  }

  return { start, stop, list, read, send, verifyIdle, liveSession, screen, press, approve, startSession, health };
}

module.exports = { createRegistry, parseId };
