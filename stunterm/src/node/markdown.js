'use strict';

const fs = require('node:fs');
const path = require('node:path');

const STANDARD_DOCS = ['HANDOFF.md', 'SPEC.md', 'STATUS.md', 'CAPABILITIES.md', 'README.md'];
const VAULT_SUBDIRS = ['decisions', 'projects', 'me'];

function makeError(status, code, message) {
  const err = new Error(message || code);
  err.status = status;
  err.code = code;
  return err;
}

function stripTrailingSep(p) {
  const s = String(p || '');
  if (s === '/' || /^[A-Za-z]:[\\/]?$/.test(s)) {
    return s.replace(/[\\/]+$/, (m) => (s.length <= 3 ? m[0] : ''));
  }
  return s.replace(/[\\/]+$/, '');
}

function isInsideRoot(targetReal, rootReal, platform = process.platform) {
  let target = stripTrailingSep(targetReal);
  let root = stripTrailingSep(rootReal);
  if (!target || !root) return false;

  if (platform === 'win32' || platform === 'darwin') {
    target = target.toLowerCase();
    root = root.toLowerCase();
  }

  if (target === root) return true;
  if (!target.startsWith(root)) return false;

  if (root === '/' || /^[a-z]:[\\/]$/.test(root)) {
    return true;
  }
  const nextChar = target[root.length];
  return nextChar === '/' || nextChar === '\\';
}

function walkMdFiles(dir, { maxDepth = 3, maxFiles = 40, depth = 0, out = [] } = {}) {
  if (out.length >= maxFiles || depth > maxDepth) return out;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }

  for (const entry of entries) {
    if (out.length >= maxFiles) break;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (depth + 1 <= maxDepth) walkMdFiles(full, { maxDepth, maxFiles, depth: depth + 1, out });
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function listDocs({ roots = [], vaultDir = '' } = {}) {
  const results = [];

  for (const root of roots || []) {
    if (!root) continue;
    let count = 0;
    const seen = new Set();

    for (const name of STANDARD_DOCS) {
      if (count >= 40) break;
      const full = path.join(root, name);
      try {
        if (fs.statSync(full).isFile()) {
          seen.add(full);
          results.push({ label: name, relPath: name, path: full, root, source: 'project' });
          count += 1;
        }
      } catch {
        // ignore missing
      }
    }

    const docsDir = path.join(root, 'docs');
    const docsFiles = walkMdFiles(docsDir, { maxDepth: 3, maxFiles: 40 - count });
    for (const full of docsFiles) {
      if (seen.has(full)) continue;
      seen.add(full);
      const relPath = path.relative(root, full).replace(/\\/g, '/');
      results.push({ label: relPath, relPath, path: full, root, source: 'project' });
    }
  }

  if (vaultDir) {
    const vaultFiles = [];
    for (const sub of VAULT_SUBDIRS) {
      const subDir = path.join(vaultDir, sub);
      const files = walkMdFiles(subDir, { maxDepth: 3, maxFiles: 200 });
      for (const full of files) {
        try {
          const st = fs.statSync(full);
          vaultFiles.push({ full, mtimeMs: st.mtimeMs });
        } catch {
          // ignore
        }
      }
    }
    vaultFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const item of vaultFiles.slice(0, 50)) {
      const relPath = path.relative(vaultDir, item.full).replace(/\\/g, '/');
      results.push({ label: relPath, relPath, path: item.full, root: vaultDir, source: 'vault' });
    }
  }

  return results;
}

function readDoc({ allowedRoots = [], targetPath, maxBytes = 512 * 1024, platform = process.platform } = {}) {
  if (typeof targetPath !== 'string' || !/\.md$/i.test(targetPath)) {
    throw makeError(403, 'forbidden_path', 'Only .md files are allowed');
  }

  let realTarget;
  try {
    realTarget = fs.realpathSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      throw makeError(404, 'not_found', 'Document not found');
    }
    throw makeError(403, 'forbidden_path', 'Cannot resolve target path');
  }

  const allowed = (allowedRoots || []).some((r) => {
    try {
      const realRoot = fs.realpathSync(r);
      return isInsideRoot(realTarget, realRoot, platform);
    } catch {
      return false;
    }
  });

  if (!allowed) {
    throw makeError(403, 'forbidden_path', 'Target path is outside allowed roots');
  }

  const stat = fs.statSync(realTarget);
  if (stat.size > maxBytes) {
    throw makeError(413, 'too_large', `Document exceeds ${maxBytes} bytes`);
  }

  const content = fs.readFileSync(realTarget, 'utf8');
  return {
    path: realTarget,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    content,
  };
}

function watchDocs({ roots = [], bus = null, debounceMs = 250 } = {}) {
  const watchers = [];
  const timers = new Map();

  function scheduleEmit(fullPath) {
    if (timers.has(fullPath)) {
      clearTimeout(timers.get(fullPath));
    }
    const timer = setTimeout(() => {
      timers.delete(fullPath);
      if (bus && typeof bus.emit === 'function') {
        bus.emit('event', { type: 'doc.changed', path: fullPath });
      }
    }, debounceMs);
    if (typeof timer.unref === 'function') timer.unref();
    timers.set(fullPath, timer);
  }

  function addWatcher(dir) {
    try {
      if (!fs.statSync(dir).isDirectory()) return;
      const w = fs.watch(dir, { recursive: false }, (_eventType, filename) => {
        if (!filename || !/\.md$/i.test(String(filename))) return;
        scheduleEmit(path.join(dir, String(filename)));
      });
      w.on('error', () => {});
      watchers.push(w);
    } catch {
      // ignore unsupported or missing dir
    }
  }

  for (const root of roots || []) {
    if (!root) continue;
    addWatcher(root);
    addWatcher(path.join(root, 'docs'));
  }

  return {
    close() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      for (const w of watchers) {
        try { w.close(); } catch { /* ignore */ }
      }
      watchers.length = 0;
    },
  };
}

module.exports = { listDocs, readDoc, watchDocs, isInsideRoot };
