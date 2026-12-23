'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { makeError, normalizeSession, checkAdapter } = require('../adapter-contract');

const TOKEN_RE = /^[a-f0-9]{64}$/;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function parseSseEvents(text, now = Date.now) {
  if (!text || typeof text !== 'string') return [];
  const messages = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;
    let eventType = '';
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) eventType = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (eventType !== 'user' && eventType !== 'assistant' && eventType !== 'tool') continue;
    if (dataLines.length === 0) continue;
    let data;
    try {
      data = JSON.parse(dataLines.join('\n'));
    } catch {
      continue;
    }
    if (!data || typeof data !== 'object') continue;
    const msgText = String(data.text || data.preview || data.tool || '');
    if (!msgText) continue;
    messages.push({
      role: eventType === 'user' ? 'user' : 'assistant',
      text: msgText,
      ts: Number(data.ts) || now(),
    });
  }
  return messages;
}

async function readSseBody(res) {
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let out = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) out += decoder.decode(value, { stream: true });
      }
    } catch (err) {
      if (err && err.name !== 'AbortError') throw err;
    }
    return out + decoder.decode();
  }
  return typeof res.text === 'function' ? await res.text() : '';
}

function mapState(row) {
  if (row.waiting) return 'needs_you';
  if (row.active || row.phase === 'thinking' || row.phase === 'tool') return 'working';
  if (row.phase === 'error') return 'error';
  return 'idle';
}

function create({
  env = process.env,
  home = os.homedir(),
  config = {},
  fetchFn = global.fetch,
  now = Date.now,
} = {}) {
  const emitter = new EventEmitter();
  const baseUrl = String(env.CS_LLH_URL || config.llhUrl || 'http://127.0.0.1:8787').replace(/\/+$/, '');
  const llhDir = env.CS_LLH_DIR || env.PI_CODING_AGENT_DIR || path.join(home, '.pi', 'agent');
  const tokenPath = path.join(llhDir, 'llh-phone-token');

  function readToken() {
    try {
      const raw = fs.readFileSync(tokenPath, 'utf8').trim();
      return TOKEN_RE.test(raw) ? raw : '';
    } catch {
      return '';
    }
  }

  function validateId(id) {
    const s = typeof id === 'string' ? id.trim() : '';
    if (!SAFE_ID_RE.test(s)) throw makeError('bad_id', 'invalid session id', 400);
    return s;
  }

  async function fetchWithTimeout(url, opts, timeoutMs) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    try {
      return await fetchFn(url, { ...opts, signal: ac.signal });
    } finally {
      clearTimeout(t);
    }
  }

  async function list() {
    const token = readToken();
    if (!token || typeof fetchFn !== 'function') return [];
    let res;
    try {
      res = await fetchWithTimeout(`${baseUrl}/api/sessions`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      }, 2000);
    } catch {
      return [];
    }
    if (!res || !res.ok) return [];
    let payload;
    try {
      payload = await res.json();
    } catch {
      return [];
    }
    const rows = payload && Array.isArray(payload.sessions) ? payload.sessions : [];
    const ts = now();
    return rows
      .filter((r) => r && r.id)
      .map((row) =>
        normalizeSession({
          id: String(row.id),
          vendor: 'llh',
          title: String(row.title || row.project || row.id),
          cwd: String(row.project || ''),
          state: mapState(row),
          needs: row.waiting
            ? {
                kind: 'input',
                tool: row.tool || 'llh',
                requestId: '',
                summary: 'LLH waiting on Mac' + (row.tool ? ' (' + row.tool + ')' : ''),
                fullCommand: null,
                since: ts,
              }
            : null,
          caps: { read: true, send: true, approve: false },
          updatedAt: ts,
        })
      );
  }

  async function read(id, { limit = 50 } = {}) {
    const sid = validateId(id);
    const token = readToken();
    if (!token) throw makeError('unauthorized', 'missing or invalid llh token', 401);
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 800);
    try {
      const res = await fetchFn(`${baseUrl}/api/s/${encodeURIComponent(sid)}/events`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: ac.signal,
      });
      if (res.status === 404) throw makeError('not_found', 'session not found', 404);
      if (!res.ok) throw makeError('llh_error', `llh events failed: ${res.status}`, 502);
      const text = await readSseBody(res);
      return { messages: parseSseEvents(text, now).slice(-Math.max(1, limit)), complete: false };
    } catch (err) {
      if (err && err.name === 'AbortError') return { messages: [], complete: false };
      throw err;
    } finally {
      clearTimeout(t);
    }
  }

  async function send(id, text) {
    const sid = validateId(id);
    const token = readToken();
    if (!token) throw makeError('unauthorized', 'missing or invalid llh token', 401);
    const res = await fetchWithTimeout(`${baseUrl}/api/s/${encodeURIComponent(sid)}/send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: String(text == null ? '' : text) }),
    }, 2000);
    if (res.status === 404) throw makeError('not_found', 'session not found', 404);
    if (!res.ok) throw makeError('llh_error', `llh send failed: ${res.status}`, 502);
    return { ok: true };
  }

  async function approve() {
    throw makeError('unsupported', 'LLH approvals never leave the Mac', 409);
  }

  async function startSession() {
    throw makeError('unsupported', 'LLH sessions cannot be started remotely', 409);
  }

  return checkAdapter(
    Object.assign(emitter, {
      name: 'llh',
      caps: { list: true, read: true, send: true, approve: false, start: false },
      start() {},
      stop() {},
      list,
      read,
      send,
      approve,
      startSession,
    })
  );
}

module.exports = { create, parseSseEvents };
