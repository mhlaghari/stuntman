'use strict';

const STATES = Object.freeze([
  'working',
  'needs_you',
  'idle',
  'done',
  'error',
  'unknown',
]);

const ALLOWED_START_VENDORS = Object.freeze([
  'claude',
  'codex',
  'opencode',
  'agy',
  'llh',
]);

const CAPS_KEYS = Object.freeze(['list', 'read', 'send', 'approve', 'start']);
const METHOD_KEYS = Object.freeze([
  'start',
  'stop',
  'list',
  'read',
  'send',
  'approve',
  'startSession',
  'on',
]);

function makeError(code, message, status) {
  const err = new Error(message || code);
  err.code = code;
  if (status != null) {
    err.status = status;
  }
  return err;
}

function normalizeNeeds(rawNeeds, updatedAt) {
  if (!rawNeeds || typeof rawNeeds !== 'object' || Array.isArray(rawNeeds)) {
    return null;
  }
  return {
    kind: rawNeeds.kind === 'permission' ? 'permission' : 'input',
    tool: String(rawNeeds.tool || '').slice(0, 80),
    requestId: String(rawNeeds.requestId || '').slice(0, 120),
    summary: String(rawNeeds.summary || '').slice(0, 300),
    fullCommand:
      rawNeeds.fullCommand == null
        ? null
        : String(rawNeeds.fullCommand).slice(0, 16384),
    since: Number.isFinite(rawNeeds.since) ? rawNeeds.since : updatedAt,
  };
}

function normalizePorts(rawPorts) {
  if (!Array.isArray(rawPorts)) {
    return [];
  }
  const unique = new Set();
  for (const port of rawPorts) {
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      unique.add(port);
    }
  }
  return Array.from(unique).sort((a, b) => a - b);
}

function normalizeCarrier(rawCarrier) {
  if (
    rawCarrier &&
    typeof rawCarrier === 'object' &&
    typeof rawCarrier.kind === 'string' &&
    typeof rawCarrier.id === 'string'
  ) {
    return { kind: rawCarrier.kind, id: rawCarrier.id };
  }
  return null;
}

function normalizeSession(raw) {
  const id =
    raw && typeof raw === 'object' && typeof raw.id === 'string'
      ? raw.id.trim().slice(0, 200)
      : '';
  if (!id) {
    throw makeError('bad_id', 'session id must be a non-empty string', 400);
  }

  const vendorRaw = typeof raw.vendor === 'string' ? raw.vendor.trim() : '';
  const vendor = vendorRaw ? vendorRaw.slice(0, 40) : 'unknown';
  const title = raw.title == null ? '' : String(raw.title).slice(0, 120);
  const cwd = raw.cwd == null ? '' : String(raw.cwd).slice(0, 4096);
  const state = STATES.includes(raw.state) ? raw.state : 'unknown';
  const updatedAt = Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now();
  const needs =
    state === 'needs_you' ? normalizeNeeds(raw.needs, updatedAt) : null;

  return {
    id,
    vendor,
    title,
    cwd,
    state,
    needs,
    caps: {
      read: Boolean(raw.caps && raw.caps.read),
      send: Boolean(raw.caps && raw.caps.send),
      approve: Boolean(raw.caps && raw.caps.approve),
    },
    carrier: normalizeCarrier(raw.carrier),
    pid: Number.isInteger(raw.pid) && raw.pid > 0 ? raw.pid : null,
    ports: normalizePorts(raw.ports),
    remote: raw.remote === true,
    updatedAt,
  };
}

function checkAdapter(a) {
  if (!a || typeof a !== 'object') {
    throw new Error('adapter must be an object');
  }
  if (typeof a.name !== 'string' || a.name.trim().length === 0) {
    throw new Error('adapter missing or invalid member: name');
  }
  if (!a.caps || typeof a.caps !== 'object') {
    throw new Error('adapter missing or invalid member: caps');
  }
  for (const key of CAPS_KEYS) {
    if (typeof a.caps[key] !== 'boolean') {
      throw new Error(`adapter missing or invalid member: caps.${key}`);
    }
  }
  for (const method of METHOD_KEYS) {
    if (typeof a[method] !== 'function') {
      throw new Error(`adapter missing or invalid member: ${method}`);
    }
  }
  return a;
}

module.exports = {
  STATES,
  ALLOWED_START_VENDORS,
  makeError,
  normalizeSession,
  checkAdapter,
};
