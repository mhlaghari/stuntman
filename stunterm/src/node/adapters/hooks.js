'use strict';

const path = require('node:path');
const { EventEmitter } = require('node:events');
const { makeError, normalizeSession, checkAdapter } = require('../adapter-contract');

const INTERACTIVE_FALLTHROUGH_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode', 'ask_user']);
const STORE_FILE = 'hook-sessions.json';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_MESSAGES = 20;

function pickCarrier(carrier, existing) {
  if (carrier && typeof carrier === 'object') {
    for (const kind of ['hc', 'cmux', 'tmux']) {
      const val = typeof carrier[kind] === 'string' ? carrier[kind].trim() : '';
      if (val) return { kind, id: val };
    }
  }
  return existing || null;
}

function cwdTitle(cwd, fallback) {
  if (!cwd) return fallback;
  const base = cwd.includes('\\') && !cwd.includes('/') ? path.win32.basename(cwd) : path.basename(cwd);
  return base || fallback;
}

function buildFullCommand(toolInput) {
  if (toolInput && typeof toolInput.command === 'string') return toolInput.command.slice(0, 16384);
  if (toolInput) return JSON.stringify(toolInput, null, 2).slice(0, 16384);
  return '';
}

function appendReadableMessages(session, payload, ts) {
  if (!Array.isArray(session.messages)) session.messages = [];
  for (const [role, raw] of [
    ['user', payload.prompt],
    ['assistant', payload.last_assistant_message],
    ['assistant', payload.message],
  ]) {
    if (typeof raw === 'string' && raw.length > 0) session.messages.push({ role, text: raw.slice(0, 8000), ts });
  }
  if (session.messages.length > MAX_MESSAGES) session.messages = session.messages.slice(-MAX_MESSAGES);
}

function create({ store, config, workflow, now = Date.now, env = process.env } = {}) {
  const adapter = new EventEmitter();
  adapter.name = 'hooks';
  adapter.caps = { list: true, read: true, send: false, approve: true, start: false };

  const persisted = store ? store.read(STORE_FILE, { away: false, sessions: {} }) : null;
  let isAway = Boolean(persisted && persisted.away);
  const sessions = new Map();
  if (persisted && persisted.sessions && typeof persisted.sessions === 'object' && !Array.isArray(persisted.sessions)) {
    for (const [id, rec] of Object.entries(persisted.sessions)) {
      if (rec && typeof rec === 'object' && typeof id === 'string' && id.length > 0) {
        const copy = { ...rec, id, messages: Array.isArray(rec.messages) ? rec.messages.slice(-MAX_MESSAGES) : [] };
        if (copy.needs && typeof copy.needs === 'object') copy.needs = { ...copy.needs, requestId: '' };
        sessions.set(id, copy);
      }
    }
  }

  const pendingHolds = new Map();
  let seq = 0;

  function persist() {
    if (store) store.write(STORE_FILE, { away: isAway, sessions: Object.fromEntries(sessions.entries()) });
  }

  function findHoldForSession(sessionId) {
    for (const hold of pendingHolds.values()) {
      if (hold.sessionId === sessionId) return hold;
    }
    return null;
  }

  function cancelSessionHolds(sessionId) {
    for (const [reqId, hold] of Array.from(pendingHolds.entries())) {
      if (hold.sessionId !== sessionId) continue;
      pendingHolds.delete(reqId);
      hold.cleanup();
      hold.resolve({ decision: null });
    }
  }

  adapter.away = () => isAway;
  adapter.setAway = (on) => { isAway = Boolean(on); persist(); adapter.emit('change'); };
  adapter.start = async () => {};
  adapter.stop = async () => {
    for (const [reqId, hold] of Array.from(pendingHolds.entries())) {
      pendingHolds.delete(reqId);
      hold.cleanup();
      hold.resolve({ decision: null });
    }
  };

  adapter.list = async () => {
    const cutoff = now() - SESSION_TTL_MS;
    const out = [];
    let pruned = false;
    for (const [id, s] of Array.from(sessions.entries())) {
      if (!Number.isFinite(s.updatedAt) || s.updatedAt < cutoff) {
        cancelSessionHolds(id);
        sessions.delete(id);
        pruned = true;
        continue;
      }
      const canApprove = Boolean(s.needs && s.needs.requestId && pendingHolds.has(s.needs.requestId));
      out.push(normalizeSession({ ...s, caps: { read: true, send: false, approve: canApprove } }));
    }
    if (pruned) persist();
    return out;
  };

  adapter.read = async (id, { limit = 50 } = {}) => {
    const s = sessions.get(id);
    if (!s) throw makeError('not_found', `session not found: ${id}`, 404);
    const msgs = Array.isArray(s.messages) ? s.messages : [];
    const n = Number.isInteger(limit) && limit >= 0 ? limit : 50;
    const slice = n === 0 ? [] : msgs.slice(-n);
    return { messages: slice.map((m) => ({ role: m.role, text: m.text, ts: m.ts })), complete: true };
  };

  adapter.send = async () => { throw makeError('unsupported', 'hooks adapter cannot send', 409); };
  adapter.startSession = async () => { throw makeError('unsupported', 'hooks adapter cannot start', 409); };

  adapter.approve = async (sessionId, requestId, decision) => {
    if (decision !== 'allow' && decision !== 'deny') throw makeError('bad_decision', `invalid decision: ${String(decision)}`, 400);
    const hold = pendingHolds.get(requestId);
    if (!hold || hold.sessionId !== sessionId) throw makeError('stale', 'no pending hold', 409);
    pendingHolds.delete(requestId);
    hold.cleanup();

    const s = sessions.get(sessionId);
    if (s) {
      s.updatedAt = now();
      const remaining = findHoldForSession(sessionId);
      s.state = remaining ? 'needs_you' : (decision === 'allow' ? 'working' : 'idle');
      s.needs = remaining ? remaining.needs : null;
      persist();
      adapter.emit('change', { id: sessionId });
    }
    hold.resolve({ decision });
  };

  adapter.intake = async ({ vendor = 'claude', payload, carrier = {} } = {}, { signal } = {}) => {
    if (!payload || typeof payload !== 'object' || typeof payload.session_id !== 'string' || !payload.session_id.length) {
      throw makeError('bad_payload', 'missing session_id', 400);
    }
    const sessionId = payload.session_id;
    const ts = now();
    const evt = payload.hook_event_name;
    const existing = sessions.get(sessionId);
    const kind = evt === 'Stop' ? 'review' : evt === 'SessionEnd' ? 'ended'
      : evt === 'StopFailure' || evt === 'PostToolUseFailure' ? 'failed' : null;
    if (workflow && kind && !payload.agent_id) {
      workflow.record({ kind, title: existing?.title || cwdTitle(payload.cwd || '', vendor),
        vendor: existing?.vendor || vendor, session: config.name + '~hooks~' + sessionId });
    }

    if (evt === 'SessionEnd') {
      cancelSessionHolds(sessionId);
      if (sessions.delete(sessionId)) { persist(); adapter.emit('change', { id: sessionId }); }
      return { decision: null };
    }

    const cleanVendor = typeof vendor === 'string' && vendor.trim() ? vendor.trim().slice(0, 40) : (existing?.vendor || 'claude');
    const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : (existing?.cwd || '');
    const s = existing || {
      id: sessionId, vendor: cleanVendor, title: cwdTitle(cwd, cleanVendor), cwd, state: 'idle',
      needs: null, carrier: null, pid: Number.isInteger(payload.pid) && payload.pid > 0 ? payload.pid : null,
      ports: [], updatedAt: ts, messages: [],
    };
    s.vendor = cleanVendor;
    if (cwd) { s.cwd = cwd; if (!existing || !s.title) s.title = cwdTitle(cwd, cleanVendor); }
    s.carrier = pickCarrier(carrier, s.carrier);
    s.updatedAt = ts;
    sessions.set(sessionId, s);

    const nt = payload.notification_type;
    if (!(evt === 'Notification' && nt === 'idle_prompt')) appendReadableMessages(s, payload, ts);

    if (evt === 'SessionStart' || evt === 'Stop') {
      s.state = 'idle';
      s.needs = null;
    } else if (evt === 'UserPromptSubmit' || ((evt === 'PreToolUse' || evt === 'PostToolUse') && !payload.agent_id)) {
      s.state = 'working';
      s.needs = null;
    } else if (evt === 'Notification') {
      if (nt === 'idle_prompt') { persist(); return { decision: null }; }
      if ((nt === 'permission_prompt' || nt === 'elicitation_dialog' || nt === 'agent_needs_input') && !findHoldForSession(sessionId)) {
        s.state = 'needs_you';
        s.needs = {
          kind: nt === 'permission_prompt' ? 'permission' : 'input',
          tool: String(payload.tool_name || nt),
          requestId: '',
          summary: String(payload.message || nt).slice(0, 300),
          fullCommand: null,
          since: ts,
        };
      }
    } else if (evt === 'PermissionRequest') {
      const tool = String(payload.tool_name || 'Tool');
      const fullCommand = buildFullCommand(payload.tool_input);
      const summary = `${tool}: ${fullCommand.replace(/\s+/g, ' ')}`.slice(0, 240);

      if (INTERACTIVE_FALLTHROUGH_TOOLS.has(tool)) {
        s.state = 'needs_you';
        s.needs = { kind: 'input', tool, requestId: '', summary, fullCommand, since: ts };
        persist();
        adapter.emit('change', { id: sessionId });
        return { decision: null };
      }

      const requestId = String(payload.tool_use_id || `${sessionId}:${++seq}`);
      const needs = { kind: 'permission', tool, requestId, summary, fullCommand, since: ts };
      s.state = 'needs_you';
      s.needs = needs;

      if (!isAway || (signal && signal.aborted)) {
        persist();
        adapter.emit('change', { id: sessionId });
        return { decision: null };
      }

      const rawHold = Number(env && env.CS_HOLD_MS);
      const holdMs = Number.isFinite(rawHold) && rawHold > 0 ? rawHold : 240000;
      const prevHold = pendingHolds.get(requestId);
      if (prevHold) { pendingHolds.delete(requestId); prevHold.cleanup(); prevHold.resolve({ decision: null }); }

      return new Promise((resolve) => {
        const settleNull = (clearNeeds) => {
          pendingHolds.delete(requestId);
          cleanup();
          if (clearNeeds && s.needs && s.needs.requestId === requestId) {
            const remaining = findHoldForSession(sessionId);
            s.state = remaining ? 'needs_you' : 'idle';
            s.needs = remaining ? remaining.needs : null;
          } else if (!clearNeeds && s.needs && s.needs.requestId === requestId) {
            s.needs.requestId = '';
          }
          persist();
          adapter.emit('change', { id: sessionId });
          resolve({ decision: null });
        };

        const timer = setTimeout(() => settleNull(false), holdMs);
        if (typeof timer.unref === 'function') timer.unref();
        const onAbort = () => settleNull(true);
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        const cleanup = () => {
          clearTimeout(timer);
          if (signal) signal.removeEventListener('abort', onAbort);
        };

        pendingHolds.set(requestId, { sessionId, needs, resolve, timer, cleanup });
        persist();
        adapter.emit('change', { id: sessionId });
      });
    }

    persist();
    adapter.emit('change', { id: sessionId });
    return { decision: null };
  };

  return checkAdapter(adapter);
}

module.exports = { create, INTERACTIVE_FALLTHROUGH_TOOLS };
