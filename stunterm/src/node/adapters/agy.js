'use strict';

const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { makeError, normalizeSession, checkAdapter } = require('../adapter-contract');

const ACTIVE_STATES = new Set(['active', 'running', 'busy', 'in_progress']);

function mapSessionState(s) {
  const st = s && typeof s.status === 'string' ? s.status.toLowerCase() : '';
  if (s && (s.active === true || ACTIVE_STATES.has(st))) return 'working';
  return st === 'error' ? 'error' : 'idle';
}

function parseUpdatedAt(s, fallbackTs) {
  const raw = s.updatedAt ?? s.updated_at ?? s.lastModified ?? s.last_modified_time;
  if (raw == null || raw === '') return fallbackTs;
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (Number.isFinite(num) && num > 0) return num < 1e11 ? num * 1000 : num;
  const parsed = typeof raw === 'string' ? Date.parse(raw) : NaN;
  return Number.isFinite(parsed) ? parsed : fallbackTs;
}

function normalizeMsg(m, fallbackTs) {
  if (!m || typeof m !== 'object') return null;
  let text = typeof m.text === 'string' ? m.text : (typeof m.content === 'string' ? m.content : '');
  if (!text && Array.isArray(m.content)) {
    text = m.content.filter((p) => p && (p.type === 'text' || typeof p.text === 'string')).map((p) => p.text || '').join('\n');
  }
  return { role: String(m.role || 'assistant'), text, ts: Number.isFinite(m.ts) ? m.ts : fallbackTs };
}

function create({ env = process.env, config = {}, spawnFn = childProcess.spawn, now = Date.now, maxIdleAgeMs = 6 * 3600 * 1000 } = {}) {
  const adapter = new EventEmitter();
  adapter.name = 'agy';
  adapter.caps = { list: true, read: true, send: true, approve: true, start: false };

  let proc = null;
  let initPromise = null;
  let unavailable = false;
  let nextId = 1;
  let stdoutBuf = '';
  const pendingRpc = new Map();
  const pendingPerms = new Map();
  const msgBuffers = new Map();
  const loading = new Map();
  let history = [];
  adapter.history = () => history;

  function failAllPending(err) {
    for (const [id, entry] of pendingRpc.entries()) {
      pendingRpc.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
  }

  function writeJson(obj) {
    if (!proc || !proc.stdin || proc.stdin.destroyed) throw makeError('unavailable', 'agy ACP process is not running', 502);
    proc.stdin.write(`${JSON.stringify(obj)}\n`);
  }

  function rpc(method, params, timeoutMs = 5000) {
    if (unavailable) return Promise.reject(makeError('unavailable', 'agy binary unavailable', 502));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRpc.delete(id);
        reject(makeError('timeout', `ACP ${method} timed out`, 504));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      pendingRpc.set(id, { resolve, reject, timer });
      try { writeJson({ jsonrpc: '2.0', id, method, params }); } catch (err) {
        clearTimeout(timer);
        pendingRpc.delete(id);
        reject(err);
      }
    });
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.id != null && !msg.method) {
      const entry = pendingRpc.get(msg.id);
      if (!entry) return;
      pendingRpc.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.error) entry.reject(makeError('rpc_error', msg.error.message || 'ACP error', 502));
      else entry.resolve(msg.result);
      return;
    }
    if (msg.id != null && msg.method === 'session/request_permission') {
      const p = msg.params || {};
      const tc = p.toolCall || {};
      const sessionId = String(p.sessionId || '');
      const requestId = String(p.requestId || tc.toolCallId || msg.id);
      const fullCmd = p.fullCommand || p.command ||
        (tc.rawInput && (tc.rawInput.command || JSON.stringify(tc.rawInput))) || JSON.stringify(p, null, 2);
      pendingPerms.set(`${sessionId}\0${requestId}`, {
        rpcId: msg.id,
        sessionId,
        requestId,
        tool: String(p.tool || tc.title || tc.kind || 'agy'),
        summary: String(p.summary || tc.title || 'Permission requested').slice(0, 240),
        fullCommand: String(fullCmd).slice(0, 16384),
        since: now(),
      });
      adapter.emit('change');
      return;
    }
    if (msg.method === 'session/update') {
      const p = msg.params || {};
      const sid = String(p.sessionId || '');
      const rawMsg = p.message || (p.update && p.update.message) || p.update;
      const norm = sid ? normalizeMsg(rawMsg, now()) : null;
      if (norm && norm.text) {
        const buf = msgBuffers.get(sid) || [];
        buf.push(norm);
        if (buf.length > 200) buf.shift();
        msgBuffers.set(sid, buf);
      }
      // session/load can replay the whole conversation as update notifications.
      if (!loading.has(sid)) adapter.emit('change');
    }
  }

  function startProcess() {
    if (unavailable) return Promise.reject(makeError('unavailable', 'agy unavailable', 502));
    if (initPromise) return initPromise;
    const bin = (env && env.CS_AGY) || (config && config.agyBin) || 'agy';
    try {
      proc = spawnFn(bin, ['acp'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch (err) {
      unavailable = true;
      proc = null;
      return Promise.reject(err);
    }
    const onDown = (err) => {
      unavailable = true;
      proc = null;
      initPromise = null;
      failAllPending(err || makeError('unavailable', 'agy process exited', 502));
    };
    proc.on('error', onDown);
    proc.on('exit', () => onDown());
    if (proc.stdout) {
      proc.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        let idx;
        while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (line) {
            try { handleMessage(JSON.parse(line)); } catch { /* ignore malformed lines */ }
          }
        }
      });
    }
    initPromise = rpc('initialize', { protocolVersion: 1, clientInfo: { name: 'callsheet', version: '1.0.0' } })
      .catch((err) => { initPromise = null; throw err; });
    return initPromise;
  }

  adapter.start = async () => { try { await startProcess(); } catch { /* unavailable handled cleanly */ } };

  adapter.stop = async () => {
    const p = proc;
    proc = null;
    initPromise = null;
    pendingPerms.clear();
    failAllPending(makeError('stopped', 'agy adapter stopped', 502));
    if (p && typeof p.kill === 'function') { try { p.kill(); } catch { /* ignore */ } }
  };

  adapter.list = async function list() {
    try {
      await startProcess();
      const res = await rpc('session/list', {});
      const rawList = Array.isArray(res) ? res : (res && Array.isArray(res.sessions) ? res.sessions : []);
      const ts = now();
      const archive = [];
      const active = [];
      const inactive = [];
      for (const s of rawList) {
        if (!s || typeof s !== 'object') continue;
        const id = String(s.sessionId || s.id || '').trim();
        if (!id) continue;
        let perm = null;
        for (const p of pendingPerms.values()) { if (p.sessionId === id) { perm = p; break; } }
        const state = perm ? 'needs_you' : mapSessionState(s);
        const updatedAt = parseUpdatedAt(s, ts);
        archive.push({ kind: 'conversation', vendor: 'agy', sessionId: id, title: String(s.title || s.name || id), cwd: String(s.cwd || ''), updatedAt });
        if (!perm && state !== 'working' && state !== 'needs_you' && (ts - updatedAt) > maxIdleAgeMs) continue;
        const needs = perm ? { kind: 'permission', tool: perm.tool, requestId: perm.requestId, summary: perm.summary, fullCommand: perm.fullCommand, since: perm.since } : null;
        const norm = normalizeSession({
          id, vendor: 'agy', title: s.title || s.name || id, cwd: s.cwd || '',
          state, needs, caps: { read: true, send: true, approve: true }, updatedAt,
        });
        if (state === 'working' || state === 'needs_you') active.push(norm);
        else inactive.push(norm);
      }
      inactive.sort((a, b) => b.updatedAt - a.updatedAt);
      history = archive;
      return [...active, ...inactive.slice(0, 15)];
    } catch { return []; }
  };

  adapter.read = async function read(id, { limit = 50 } = {}) {
    await startProcess();
    const ts = now();
    if (!loading.has(id)) {
      const previous = msgBuffers.get(id) || [];
      msgBuffers.set(id, []);
      const load = rpc('session/load', { sessionId: id }).then(res => {
        if (Array.isArray(res?.messages)) {
          return res.messages.slice(-200).map(m => normalizeMsg(m, ts)).filter(Boolean);
        }
        return null;
      }).catch(() => null).then(messages => {
        const replay = msgBuffers.get(id);
        const result = messages || (replay?.length ? replay : previous);
        msgBuffers.set(id, result);
        return result;
      }).finally(() => loading.delete(id));
      loading.set(id, load);
    }
    const messages = await loading.get(id);
    return { messages: messages.slice(-limit), complete: false };
  };

  adapter.send = async function send(id, text) {
    await startProcess();
    await rpc('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: String(text == null ? '' : text) }] });
    adapter.emit('change');
    return { ok: true };
  };

  adapter.approve = async function approve(id, requestId, decision) {
    const reqStr = String(requestId);
    const idStr = id == null ? '' : String(id);
    let foundKey = null, foundPerm = null;
    for (const [k, p] of pendingPerms.entries()) {
      if (p.requestId === reqStr && (!idStr || p.sessionId === idStr)) { foundKey = k; foundPerm = p; break; }
    }
    if (!foundPerm) throw makeError('stale', 'permission request not found or already resolved', 409);
    pendingPerms.delete(foundKey);
    writeJson({ jsonrpc: '2.0', id: foundPerm.rpcId, result: { outcome: { outcome: 'selected', optionId: decision === 'allow' ? 'allow_once' : 'reject_once' } } });
    adapter.emit('change');
    return { ok: true };
  };

  adapter.startSession = async () => { throw makeError('unsupported', 'agy adapter does not support startSession', 409); };

  return checkAdapter(adapter);
}

module.exports = { create };
