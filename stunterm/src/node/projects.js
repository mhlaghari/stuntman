'use strict';

const fs = require('node:fs');

const PROJECTS_FILE = 'projects.json';

function makeError(status, code, message) {
  const err = new Error(message || code);
  err.status = status;
  err.code = code;
  return err;
}

function defaultIsFolder(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function folderBaseName(p) {
  if (typeof p !== 'string') return '';
  const trimmed = p.replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  const parts = trimmed.split(/[\\/]+/);
  return parts[parts.length - 1] || '';
}

function keyOf(name, takenSet) {
  const slug = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const base = slug || 'project';
  if (!takenSet || !takenSet.has(base)) return base;
  let n = 2;
  while (takenSet.has(`${base}-${n}`)) {
    n += 1;
  }
  return `${base}-${n}`;
}

function normalizeCompareKey(root, platform) {
  const trimmed = String(root).replace(/[\\/]+$/, '');
  if (platform === 'win32' || platform === 'darwin') {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

function createProjects({
  store,
  node,
  bus = null,
  now = Date.now,
  platform = process.platform,
  rootOf = (p) => p,
  isFolder = defaultIsFolder,
} = {}) {
  function readList() {
    const raw = store.read(PROJECTS_FILE, []);
    return Array.isArray(raw) ? raw : [];
  }

  function writeList(items) {
    store.write(PROJECTS_FILE, items);
  }

  function emitEvent(evt) {
    if (bus && typeof bus.emit === 'function') {
      bus.emit('event', evt);
    }
  }

  function add(folderPath) {
    if (
      typeof folderPath !== 'string' ||
      folderPath.length < 1 ||
      folderPath.length > 4096 ||
      !isFolder(folderPath)
    ) {
      throw makeError(400, 'not_a_folder', 'folderPath must be an existing directory');
    }

    const root = rootOf(folderPath);
    if (root === null || root === undefined || root === '') {
      throw makeError(400, 'root_not_allowed', 'cannot register home or drive root as a project');
    }

    const items = readList();
    const cmp = normalizeCompareKey(root, platform);
    const existing = items.find((p) => normalizeCompareKey(p.root, platform) === cmp);
    if (existing) {
      existing.lastOpenedAt = now();
      writeList(items);
      emitEvent({ type: 'project.upsert', project: existing });
      return existing;
    }

    const taken = new Set(items.map((p) => p.key));
    const name = folderBaseName(root) || 'project';
    const ts = now();
    const project = {
      key: keyOf(name, taken),
      name,
      root,
      node,
      addedAt: ts,
      lastOpenedAt: ts,
    };
    items.push(project);
    writeList(items);
    emitEvent({ type: 'project.upsert', project });
    return project;
  }

  function list() {
    return readList()
      .slice()
      .sort((a, b) => {
        const an = String(a.name || '').toLowerCase();
        const bn = String(b.name || '').toLowerCase();
        if (an !== bn) return an < bn ? -1 : 1;
        return String(a.key || '').localeCompare(String(b.key || ''));
      });
  }

  function remove(key) {
    const items = readList();
    const idx = items.findIndex((p) => p.key === key);
    if (idx === -1) return false;
    items.splice(idx, 1);
    writeList(items);
    emitEvent({ type: 'project.remove', key });
    return true;
  }

  function pin(key, on) {
    const items = readList();
    const project = items.find((p) => p.key === key);
    if (!project) return null;
    project.pinned = on;
    writeList(items);
    emitEvent({ type: 'project.upsert', project });
    return project;
  }

  const folders = new Map(); // folder -> project root
  function ensure(folder) {
    const known = folders.has(folder) && readList().find((p) => p.root === folders.get(folder));
    const project = known || add(folder);
    folders.set(folder, project.root);
    return project;
  }

  function setCard(key, card) {
    const items = readList();
    const project = items.find((p) => p.key === key);
    if (!project || JSON.stringify(project.card) === JSON.stringify(card)) return;
    project.card = card;
    writeList(items);
  }

  // Each folder counts once per run.
  const seen = new Set();
  function ensureFromSessions(sessions) {
    if (!sessions) return;
    for (const s of sessions) {
      if (!s || typeof s.cwd !== 'string' || !s.cwd || seen.has(s.cwd)) continue;
      seen.add(s.cwd);
      try {
        add(s.cwd);
      } catch {
        // Best-effort registration from active sessions.
      }
    }
  }

  return {
    add,
    list,
    remove,
    pin,
    ensure,
    setCard,
    ensureFromSessions,
  };
}

module.exports = {
  createProjects,
  keyOf,
  folderBaseName,
};
