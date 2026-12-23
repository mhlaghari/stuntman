'use strict';

const crypto = require('node:crypto');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const HEX64_RE = /^[a-f0-9]{64}$/;
const PAIR_TTL_MS = 5 * 60 * 1000;
const MAX_PAIR_TRIES = 5;
const LAST_SEEN_STEP_MS = 60 * 1000;
const DEFAULT_TTL_MS = 30 * 86400 * 1000;

function makeError(code, msg, status) {
  const err = new Error(msg);
  err.code = code;
  err.status = status;
  return err;
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function sha256Buf(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function safeEqualUtf8(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function cleanDeviceName(name) {
  if (typeof name !== 'string') return 'device';
  const cleaned = name.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 40);
  return cleaned || 'device';
}

function createAuth({
  store,
  now = Date.now,
  randomBytes = crypto.randomBytes,
  ttlMs = DEFAULT_TTL_MS,
} = {}) {
  let active = null;

  function ensureHexToken(filename) {
    const existing = store.readText(filename, '');
    if (HEX64_RE.test(existing)) {
      return existing;
    }
    const token = randomBytes(32).toString('hex');
    store.writeText(filename, token);
    return token;
  }

  function localToken() {
    return ensureHexToken('local.token');
  }

  function hookToken() {
    return ensureHexToken('hook.token');
  }

  function readDevices() {
    const list = store.read('devices.json', []);
    return Array.isArray(list) ? list : [];
  }

  function startPairing({ role = 'device' } = {}) {
    if (role !== 'device' && role !== 'peer') {
      throw makeError('bad_role', 'role must be device or peer', 400);
    }
    const bytes = randomBytes(8);
    let code = '';
    for (let i = 0; i < 8; i += 1) {
      code += ALPHABET[bytes[i] % ALPHABET.length];
    }
    const expiresAt = now() + PAIR_TTL_MS;
    active = { code, role, expiresAt, tries: 0 };
    return { code, role, expiresAt };
  }

  function claim(code, name) {
    const ts = now();
    if (!active || ts > active.expiresAt) {
      active = null;
      throw makeError('bad_code', 'invalid or expired code', 403);
    }

    const normalized =
      typeof code === 'string'
        ? code.replace(/[-\s]+/g, '').toUpperCase()
        : '';

    if (!safeEqualUtf8(normalized, active.code)) {
      active.tries += 1;
      if (active.tries >= MAX_PAIR_TRIES) {
        active = null;
      }
      throw makeError('bad_code', 'invalid pairing code', 403);
    }

    const role = active.role;
    active = null;

    const cleanName = cleanDeviceName(name);
    const deviceId = 'dev_' + randomBytes(6).toString('hex');
    const token = randomBytes(32).toString('base64url');
    const hash = sha256Hex(token);
    const createdAt = now();
    const expiresAt = createdAt + ttlMs;

    const list = readDevices();
    list.push({
      id: deviceId,
      name: cleanName,
      role,
      hash,
      createdAt,
      expiresAt,
      lastSeen: createdAt,
    });
    store.write('devices.json', list);
    store.appendJsonl('audit.jsonl', {
      event: 'pair.claim',
      deviceId,
      name: cleanName,
      role,
    });

    return { deviceId, role, token, expiresAt };
  }

  function verify(token) {
    if (typeof token !== 'string' || token.length === 0) {
      return null;
    }

    const tokenDigest = sha256Buf(token);
    if (crypto.timingSafeEqual(tokenDigest, sha256Buf(localToken()))) {
      return { role: 'local', deviceId: 'local' };
    }
    if (crypto.timingSafeEqual(tokenDigest, sha256Buf(hookToken()))) {
      return { role: 'hook', deviceId: 'hook' };
    }

    const tokenHash = tokenDigest.toString('hex');
    const list = readDevices();
    const ts = now();

    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i];
      if (!entry || !safeEqualUtf8(entry.hash, tokenHash)) {
        continue;
      }
      if (!(entry.expiresAt > ts)) {
        return null;
      }
      if (ts - entry.lastSeen >= LAST_SEEN_STEP_MS) {
        entry.lastSeen = ts;
        store.write('devices.json', list);
      }
      return { role: entry.role, deviceId: entry.id };
    }

    return null;
  }

  function devices() {
    return readDevices().map((d) => ({
      id: d.id,
      name: d.name,
      role: d.role,
      createdAt: d.createdAt,
      expiresAt: d.expiresAt,
      lastSeen: d.lastSeen,
    }));
  }

  function revoke(id) {
    const list = readDevices();
    const next = list.filter((d) => d && d.id !== id);
    if (next.length === list.length) {
      return false;
    }
    store.write('devices.json', next);
    store.appendJsonl('audit.jsonl', {
      event: 'pair.revoke',
      deviceId: id,
    });
    return true;
  }

  return {
    localToken,
    hookToken,
    startPairing,
    claim,
    verify,
    devices,
    revoke,
  };
}

module.exports = { createAuth };
