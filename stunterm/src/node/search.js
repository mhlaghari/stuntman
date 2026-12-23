'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Worker, workerData, parentPort } = require('node:worker_threads');

const SESSION_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9._:-]{0,127}$/;
const CLAUDE_MAX_FILES = 80;
const CLAUDE_HEAD_BYTES = 16 * 1024;
const VAULT_HEAD_BYTES = 4 * 1024;
const VAULT_SUBDIRS = ['decisions', 'projects', 'me'];

function makeError(status, code, message) {
  const err = new Error(message || code);
  err.status = status;
  err.code = code;
  return err;
}

function buildResumeArgv({ vendor, sessionId, fork = false } = {}) {
  if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) {
    throw makeError(400, 'bad_session_id', 'Invalid sessionId');
  }
  if (vendor === 'claude') return ['claude', '--resume', sessionId, ...(fork ? ['--fork-session'] : [])];
  if (vendor === 'codex') return ['codex', fork ? 'fork' : 'resume', sessionId];
  if (vendor === 'opencode') return ['opencode', '--session', sessionId, ...(fork ? ['--fork'] : [])];
  if (vendor === 'agy') return ['agy', '--conversation', sessionId];
  throw makeError(400, 'bad_vendor', `Unsupported vendor: ${String(vendor || '')}`);
}

function parseTs(raw, fallback = 0) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const t = raw.trim();
    if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
    const ms = Date.parse(t);
    if (Number.isFinite(ms)) return ms;
  }
  return fallback;
}

function readChunk(filePath, maxBytes, offset = 0) {
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, offset);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch { return ''; } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch {}
  }
}

function readJsonLines(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try {
      const rec = JSON.parse(t);
      if (rec && typeof rec === 'object') out.push(rec);
    } catch {}
  }
  return out;
}

function extractMessageText(content) {
  if (typeof content === 'string') return content.replace(/\s+/g, ' ').trim();
  if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part === 'string' && part.trim()) return part.replace(/\s+/g, ' ').trim();
      if (part && part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
        return part.text.replace(/\s+/g, ' ').trim();
      }
    }
  }
  return '';
}

// Codex often omits cwd from session_index.jsonl. Resolve just the indexed
// thread IDs, in the search worker. Older Node versions can still use JSONL.
function fillCodexFolders(home, items) {
  if (!items.some(item => !item.cwd)) return;
  let db;
  try {
    const dir = path.join(home, '.codex');
    const files = fs.readdirSync(dir).filter(f => /^state_\d+\.sqlite$/.test(f));
    if (!files.length) return;
    const latest = files.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).pop();
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(path.join(dir, latest), { readOnly: true });
    const lookup = db.prepare('SELECT cwd FROM threads WHERE id = ?');
    for (const item of items) {
      if (item.cwd) continue;
      const cwd = lookup.get(item.sessionId)?.cwd;
      if (typeof cwd === 'string') item.cwd = item.snippet = cwd;
    }
  } catch {
    // Optional metadata, including when Codex holds the database lock.
  } finally { db?.close(); }
}

function scanCodex(home) {
  const indexPath = path.join(home, '.codex', 'session_index.jsonl');
  let raw = '';
  let fallbackTs = 0;
  try {
    fallbackTs = fs.statSync(indexPath).mtimeMs;
    raw = fs.readFileSync(indexPath, 'utf8');
  } catch { return []; }

  const byId = new Map();
  for (const rec of readJsonLines(raw)) {
    if (typeof rec.id !== 'string' || !rec.id) continue;
    const cwd = typeof rec.cwd === 'string' ? rec.cwd : '';
    const title = typeof rec.thread_name === 'string' && rec.thread_name.trim() ? rec.thread_name.trim() : rec.id;
    byId.set(rec.id, {
      kind: 'conversation', vendor: 'codex', sessionId: rec.id, title, snippet: cwd, cwd,
      updatedAt: parseTs(rec.updated_at, fallbackTs), resumeCmd: `codex resume ${rec.id}`,
    });
  }
  const items = Array.from(byId.values());
  fillCodexFolders(home, items);
  return items;
}

function scanClaude(home) {
  const projectsDir = path.join(home, '.claude', 'projects');
  let projEntries;
  try { projEntries = fs.readdirSync(projectsDir, { withFileTypes: true }); } catch { return []; }

  const files = [];
  for (const proj of projEntries) {
    if (!proj.isDirectory()) continue;
    const subDir = path.join(projectsDir, proj.name);
    let entries;
    try { entries = fs.readdirSync(subDir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (!ent.isFile() || !/\.jsonl$/i.test(ent.name)) continue;
      const fullPath = path.join(subDir, ent.name);
      try {
        const { mtimeMs, size } = fs.statSync(fullPath);
        files.push({ fullPath, mtimeMs, size });
      } catch {}
    }
  }

  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const items = [];
  for (const file of files.slice(0, CLAUDE_MAX_FILES)) {
    const text = readChunk(file.fullPath, CLAUDE_HEAD_BYTES);
    if (!text) continue;
    let cwd = '', sessionId = '', firstPrompt = '', updatedAt = file.mtimeMs;
    for (const rec of readJsonLines(text)) {
      if (!cwd && typeof rec.cwd === 'string' && rec.cwd) cwd = rec.cwd;
      if (!sessionId && typeof rec.sessionId === 'string' && rec.sessionId) sessionId = rec.sessionId;
      if (rec.timestamp !== undefined) updatedAt = parseTs(rec.timestamp, updatedAt);
      if (!firstPrompt && !rec.isMeta && (rec.type === 'user' || rec.role === 'user' || rec.message?.role === 'user')) {
        firstPrompt = extractMessageText(rec.message ? rec.message.content : (rec.content ?? rec.text ?? rec.prompt));
      }
    }
    const id = sessionId || path.basename(file.fullPath, '.jsonl');
    // Large setup records can push cwd past the searchable header. Consult
    // only complete records for this session in a bounded tail for metadata.
    if (!cwd && file.size > CLAUDE_HEAD_BYTES) {
      const bytes = 65536;
      const offset = Math.max(0, file.size - bytes);
      const tail = readChunk(file.fullPath, bytes, offset);
      const records = readJsonLines(offset ? tail.slice(tail.indexOf('\n') + 1) : tail);
      const last = records.reverse().find(r => r.sessionId === id && typeof r.cwd === 'string' && r.cwd);
      if (last) cwd = last.cwd;
    }
    items.push({
      kind: 'conversation', vendor: 'claude', sessionId: id,
      title: (firstPrompt || id).slice(0, 120), snippet: (firstPrompt || cwd).slice(0, 240),
      cwd, updatedAt, resumeCmd: `claude --resume ${id}`,
    });
  }
  return items;
}

function walkVaultMd(dir, depth = 0, out = []) {
  if (depth > 3 || out.length >= 200) return out;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const ent of entries) {
    if (out.length >= 200) break;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkVaultMd(full, depth + 1, out);
    else if (ent.isFile() && /\.md$/i.test(ent.name)) out.push(full);
  }
  return out;
}

function parseVaultHead(text, filePath) {
  const lines = text.split(/\r?\n/);
  let idx = 0, fmTitle = '', heading = '';
  if (lines[0] && lines[0].trim() === '---') {
    for (idx = 1; idx < lines.length && lines[idx].trim() !== '---'; idx += 1) {
      const m = /^title:\s*(.+)$/i.exec(lines[idx].trim());
      if (m) fmTitle = m[1].trim().replace(/^(['"])(.*)\1$/, '$2').trim();
    }
    if (idx < lines.length && lines[idx].trim() === '---') idx += 1;
  }
  const bodyBits = [];
  for (; idx < lines.length; idx += 1) {
    const line = lines[idx].trim();
    if (!line) continue;
    const hm = /^#{1,6}\s+(.+)$/.exec(line);
    if (hm) {
      if (!heading) heading = hm[1].trim();
      bodyBits.push(hm[1].trim());
    } else if (bodyBits.length < 4) bodyBits.push(line);
  }
  return { title: fmTitle || heading || path.basename(filePath, '.md'), snippet: bodyBits.join(' ').slice(0, 240) };
}

function scanVault(vaultDir) {
  if (!vaultDir) return [];
  const items = [];
  for (const sub of VAULT_SUBDIRS) {
    for (const fullPath of walkVaultMd(path.join(vaultDir, sub))) {
      let mtimeMs = 0;
      try { mtimeMs = fs.statSync(fullPath).mtimeMs; } catch { continue; }
      const { title, snippet } = parseVaultHead(readChunk(fullPath, VAULT_HEAD_BYTES), fullPath);
      items.push({ kind: 'vault', title, snippet, path: fullPath, updatedAt: mtimeMs });
    }
  }
  return items;
}

function createSearch({ home = os.homedir(), vaultDir = '', adapters = {}, now = Date.now, config = null } = {}) {
  const resolvedVault = vaultDir || (config && config.vaultDir) || '';
  let index;
  let expires = 0;
  let loading;
  function getIndex() {
    if (index && now() < expires) return index;
    if (!loading) {
      loading = new Promise((resolve, reject) => {
        const worker = new Worker(__filename, { workerData: { home, vault: resolvedVault } });
        worker.once('message', (items) => {
          index = items;
          expires = now() + 30000;
          resolve(items);
        });
        worker.once('error', reject);
        worker.once('exit', () => reject(new Error('Search worker stopped')));
      }).finally(() => { loading = null; });
    }
    return loading;
  }

  async function query(q = '', { limit = 30 } = {}) {
    const needle = String(q || '').trim().toLowerCase();
    const rawLim = Number(limit);
    const lim = Number.isFinite(rawLim) ? Math.max(1, Math.min(200, Math.trunc(rawLim))) : 30;
    // Reuse Antigravity's session/list metadata, including conversations
    // intentionally omitted from the live queue. Search never starts a CLI.
    const all = (await getIndex()).concat(adapters.agy?.history?.() || []);
    const items = !needle ? all : all.filter((it) =>
      [it.title, it.snippet, it.cwd, it.vendor, it.path].some((f) => typeof f === 'string' && f.toLowerCase().includes(needle))
    );
    items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return { items: items.slice(0, lim) };
  }

  return { query };
}

module.exports = { createSearch, buildResumeArgv };

if (parentPort && require.main === module) {
  const { home, vault } = workerData;
  parentPort.postMessage([...scanCodex(home), ...scanClaude(home), ...scanVault(vault)]);
}
