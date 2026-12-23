'use strict';

const childProcess = require('node:child_process');

function parseLsofPorts(stdout) {
  const results = [];
  let currentPid = null;
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('p')) {
      const pid = Number.parseInt(line.slice(1), 10);
      currentPid = Number.isInteger(pid) && pid > 0 ? pid : null;
    } else if (line.startsWith('n') && currentPid !== null) {
      const addr = line.slice(1).replace(/\s*\(LISTEN\)\s*$/i, '').trim();
      const match = /:(\d+)$/.exec(addr);
      if (match) {
        const port = Number.parseInt(match[1], 10);
        if (Number.isInteger(port) && port > 0) results.push({ pid: currentPid, port });
      }
    }
  }
  return results;
}

function parseNetstatPorts(stdout) {
  const results = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const parts = rawLine.trim().split(/\s+/);
    if (parts.length < 5) continue;
    if (parts[0].toUpperCase() !== 'TCP' || parts[3].toUpperCase() !== 'LISTENING') continue;
    const match = /:(\d+)$/.exec(parts[1]);
    const pid = Number.parseInt(parts[4], 10);
    if (!match || !Number.isInteger(pid) || pid <= 0) continue;
    const port = Number.parseInt(match[1], 10);
    if (Number.isInteger(port) && port > 0) results.push({ pid, port });
  }
  return results;
}

function parsePsParents(stdout) {
  const parents = new Map();
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const parts = rawLine.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const pid = Number.parseInt(parts[0], 10);
    const ppid = Number.parseInt(parts[1], 10);
    if (Number.isInteger(pid) && pid > 0 && Number.isInteger(ppid) && ppid >= 0) {
      parents.set(pid, ppid);
    }
  }
  return parents;
}

function execText(execFileFn, cmd, args) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    try {
      const ret = execFileFn(cmd, args, { timeout: 3000, windowsHide: true }, (err, stdout) => {
        finish(err ? '' : String(stdout || ''));
      });
      if (ret && typeof ret.then === 'function') {
        ret.then(
          (res) => finish(typeof res === 'string' ? res : String(res?.stdout || '')),
          () => finish('')
        );
      }
    } catch {
      finish('');
    }
  });
}

function createPortScanner({
  platform = process.platform,
  execFileFn = childProcess.execFile,
  ignorePorts = [4600, 8787],
  cacheMs = 20000,
  bus,
  now = Date.now
} = {}) {
  const ignoreSet = new Set((ignorePorts || []).map((p) => Number(p)));
  let cached = null;
  let cachedAt = -Infinity;

  function filterAndDedupe(rawListeners) {
    const seen = new Set();
    const out = [];
    for (const item of rawListeners) {
      if (!item) continue;
      const { pid, port } = item;
      if (port < 1024 || port > 65535 || ignoreSet.has(port)) continue;
      const key = `${pid}:${port}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ pid, port });
    }
    return out;
  }

  let pending;
  function scan() {
    if (!pending) pending = collect().finally(() => { pending = null; });
    return pending;
  }

  async function collect() {
    if (cached && cacheMs > 0 && (now() - cachedAt) < cacheMs) return cached;

    let rawListeners = [];
    let parents = new Map();
    if (platform === 'win32') {
      const netstatOut = await execText(execFileFn, 'netstat', ['-ano', '-p', 'tcp']);
      rawListeners = parseNetstatPorts(netstatOut);
    } else {
      const [lsofOut, psOut] = await Promise.all([
        execText(execFileFn, 'lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pn']),
        execText(execFileFn, 'ps', ['-axo', 'pid=,ppid='])
      ]);
      rawListeners = parseLsofPorts(lsofOut);
      parents = parsePsParents(psOut);
    }

    cached = { listeners: filterAndDedupe(rawListeners), parents };
    cachedAt = now();
    return cached;
  }

  async function forSessions(sessions) {
    if (!(sessions || []).some((s) => s && s.pid > 0)) return new Map();
    // In a streaming dashboard, return the queue immediately and announce
    // fresh ports separately. One-shot API clients still get a complete scan.
    if (bus?.listenerCount('event') && now() - cachedAt >= cacheMs) {
      if (!pending) scan().then(() => bus.emit('event', { type: 'ports.changed' })).catch(() => {});
      if (!cached) return new Map();
    }
    const { listeners, parents } = cached && bus?.listenerCount('event') ? cached : await scan();
    const byPid = new Map();
    const portSets = new Map();

    for (const s of sessions || []) {
      if (!s || s.id == null) continue;
      if (!portSets.has(s.id)) portSets.set(s.id, new Set());
      const spid = Number(s.pid);
      if (Number.isInteger(spid) && spid > 0) {
        if (!byPid.has(spid)) byPid.set(spid, []);
        byPid.get(spid).push(s.id);
      }
    }

    for (const { pid, port } of listeners) {
      let cur = pid;
      for (let depth = 0; depth <= 12 && cur > 0; depth += 1) {
        const matchedIds = byPid.get(cur);
        if (matchedIds) {
          for (const id of matchedIds) portSets.get(id).add(port);
          break;
        }
        const parent = parents.get(cur);
        if (!parent || parent === cur) break;
        cur = parent;
      }
    }

    const result = new Map();
    for (const [id, set] of portSets.entries()) {
      result.set(id, Array.from(set).sort((a, b) => a - b));
    }
    return result;
  }

  async function listAll() {
    return (await scan()).listeners;
  }

  return { scan, forSessions, listAll };
}

module.exports = { createPortScanner, parseLsofPorts, parseNetstatPorts, parsePsParents };
