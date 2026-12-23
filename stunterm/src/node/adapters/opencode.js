'use strict';

const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { makeError, normalizeSession, checkAdapter } = require('../adapter-contract');

function mapSessionState(s) {
  if (s && (s.status === 'running' || s.active)) return 'working';
  if (s && s.status === 'error') return 'error';
  return 'idle';
}

function extractMsgText(m) {
  if (!m || typeof m !== 'object') return '';
  if (typeof m.text === 'string') return m.text;
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.parts)) {
    return m.parts
      .filter((p) => p && (p.type === 'text' || typeof p.text === 'string'))
      .map((p) => p.text || '')
      .join('\n');
  }
  return '';
}

function create({
  env = process.env,
  config = {},
  execFileFn = childProcess.execFile,
  fetchFn = global.fetch,
  now = Date.now,
} = {}) {
  const adapter = new EventEmitter();
  adapter.name = 'opencode';
  adapter.caps = { list: true, read: true, send: true, approve: true, start: false };

  async function ocRequest(method, apiPath, bodyObj) {
    const baseUrl = (env && env.CS_OPENCODE_URL) || (config && config.opencodeUrl) || '';
    if (baseUrl) {
      if (typeof fetchFn !== 'function') throw makeError('unavailable', 'fetch unavailable', 502);
      const url = `${String(baseUrl).replace(/\/+$/, '')}${apiPath}`;
      const headers = { Accept: 'application/json' };
      if (bodyObj !== undefined) headers['Content-Type'] = 'application/json';
      if (env && env.OPENCODE_SERVER_PASSWORD) {
        headers.Authorization = `Basic ${Buffer.from(`opencode:${env.OPENCODE_SERVER_PASSWORD}`).toString('base64')}`;
      }
      const res = await fetchFn(url, {
        method,
        signal: AbortSignal.timeout(5000),
        headers,
        body: bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined,
      });
      if (!res.ok) throw makeError('opencode_error', `opencode HTTP ${res.status}`, res.status);
      const text = await res.text();
      return text && text.trim() ? JSON.parse(text) : null;
    }

    const bin = (env && env.CS_OPENCODE) || 'opencode';
    const args = ['api', method, apiPath];
    if (bodyObj !== undefined) args.push('--data', JSON.stringify(bodyObj));
    return new Promise((resolve, reject) => {
      try {
        execFileFn(bin, args, { timeout: 4000, windowsHide: true }, (err, stdout) => {
          if (err) return reject(err);
          const text = String(stdout == null ? '' : stdout).trim();
          if (!text) return resolve(null);
          try {
            resolve(JSON.parse(text));
          } catch (parseErr) {
            reject(makeError('bad_response', parseErr.message, 502));
          }
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  adapter.start = () => {};
  adapter.stop = () => {};

  adapter.list = async function list() {
    let rawSessions;
    try {
      rawSessions = await ocRequest('GET', '/api/session');
    } catch {
      return [];
    }
    if (Array.isArray(rawSessions) && !rawSessions.length) return [];
    let rawPerms = [];
    try {
      rawPerms = await ocRequest('GET', '/api/permission/request');
    } catch {
      rawPerms = [];
    }

    const sessions = Array.isArray(rawSessions)
      ? rawSessions
      : (rawSessions && Array.isArray(rawSessions.sessions) ? rawSessions.sessions : []);
    const perms = Array.isArray(rawPerms)
      ? rawPerms
      : (rawPerms && Array.isArray(rawPerms.requests) ? rawPerms.requests : []);

    const permBySession = new Map();
    for (const p of perms) {
      const sid = p && (p.sessionID || p.sessionId);
      if (sid && !permBySession.has(String(sid))) permBySession.set(String(sid), p);
    }

    const ts = now();
    const out = [];
    for (const s of sessions) {
      if (!s || typeof s !== 'object') continue;
      const id = String(s.id || s.sessionID || '').trim();
      if (!id) continue;
      const perm = permBySession.get(id);
      const state = perm ? 'needs_you' : mapSessionState(s);
      const needs = perm ? {
        kind: 'permission',
        tool: String(perm.tool || perm.type || 'opencode'),
        requestId: String(perm.id),
        summary: String(perm.title || perm.description || 'Permission requested').slice(0, 240),
        fullCommand: String(perm.command || perm.pattern || JSON.stringify(perm.metadata || perm, null, 2)).slice(0, 16384),
        since: ts,
      } : null;
      out.push(normalizeSession({
        id,
        vendor: 'opencode',
        title: s.title || s.name || id,
        cwd: s.directory || s.cwd || '',
        state,
        needs,
        caps: { read: true, send: true, approve: true },
        pid: Number.isInteger(s.pid) ? s.pid : null,
        updatedAt: Number.isFinite(s.updatedAt) ? s.updatedAt : ts,
      }));
    }
    return out;
  };

  adapter.read = async function read(id, { limit = 50 } = {}) {
    const raw = await ocRequest('GET', `/api/session/${encodeURIComponent(id)}/message`);
    const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.messages) ? raw.messages : []);
    const ts = now();
    const messages = list.slice(-limit).map((m) => ({
      role: String((m && (m.role || (m.info && m.info.role))) || 'assistant'),
      text: extractMsgText(m),
      ts: (m && (m.ts || m.createdAt || (m.info && m.info.time && m.info.time.created))) || ts,
    }));
    return { messages, complete: false };
  };

  adapter.send = async function send(id, text) {
    await ocRequest('POST', `/api/session/${encodeURIComponent(id)}/prompt`, {
      parts: [{ type: 'text', text: String(text == null ? '' : text) }],
    });
    adapter.emit('change');
    return { ok: true };
  };

  adapter.approve = async function approve(id, requestId, decision) {
    await ocRequest(
      'POST',
      `/api/session/${encodeURIComponent(id)}/permission/${encodeURIComponent(requestId)}/reply`,
      { reply: decision === 'allow' ? 'once' : 'reject' }
    );
    adapter.emit('change');
    return { ok: true };
  };

  adapter.startSession = async function startSession() {
    throw makeError('unsupported', 'opencode adapter does not support startSession', 409);
  };

  return checkAdapter(adapter);
}

module.exports = { create };
