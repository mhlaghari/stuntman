'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const {
  makeError,
  normalizeSession,
  checkAdapter,
} = require('../adapter-contract');
const { findTranscript, readTranscript, createFollower } = require('../transcript');
const { findPanels } = require('./cmux');

function mapStatus(row, ts) {
  const raw = typeof row.status === 'string' ? row.status.toLowerCase() : '';
  if (raw === 'busy' || raw === 'working') {
    return { state: 'working', needs: null };
  }
  if (raw === 'waiting' || raw === 'blocked') {
    return {
      state: 'needs_you',
      needs: {
        kind: 'input',
        tool: 'claude',
        requestId: '',
        summary: String(row.waitingFor || 'waiting'),
        fullCommand: null,
        since: ts,
      },
    };
  }
  if (raw === 'idle') return { state: 'idle', needs: null };
  if (raw === 'done') return { state: 'done', needs: null };
  if (raw === 'failed') return { state: 'error', needs: null };
  return { state: 'unknown', needs: null };
}

function execJson(execFileFn, bin, args, env) {
  return new Promise((resolve) => {
    try {
      execFileFn(
        bin,
        args,
        { timeout: 3000, windowsHide: true, env },
        (err, stdout) => {
          if (err) return resolve([]);
          try {
            const parsed = JSON.parse(String(stdout || '[]'));
            resolve(Array.isArray(parsed) ? parsed : []);
          } catch {
            resolve([]);
          }
        }
      );
    } catch {
      resolve([]);
    }
  });
}

// The CLI's own file knows more than `claude agents --json`: the Remote Control
// link, and when the last turn started or ended.
async function ownRecord(home, pid, sessionId) {
  try {
    const file = path.join(home, '.claude', 'sessions', `${Number(pid)}.json`);
    const record = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    return record.sessionId === sessionId ? record : {};
  } catch {
    return {};
  }
}

function create({
  env = process.env,
  home = os.homedir(),
  execFileFn = childProcess.execFile,
  now = Date.now,
  platform = process.platform,
} = {}) {
  const adapter = new EventEmitter();
  adapter.name = 'claude-agents';
  adapter.caps = {
    list: true,
    read: true,
    send: false,
    approve: false,
    start: false,
  };
  const files = new Map(); // session id -> transcript path
  // Listing runs a CLI, so an open conversation follows its file instead.
  const follower = createFollower((id) => adapter.emit('messages', id));

  adapter.list = async function list() {
    const bin = (env && env.CS_CLAUDE) || 'claude';
    const rows = await execJson(execFileFn, bin, ['agents', '--json'], env);
    const panels = platform === 'darwin' ? await findPanels(rows.map((r) => r?.pid).filter(Number.isInteger), { execFileFn, home }) : new Map();
    const ts = now();
    const sessions = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const rawId = row.sessionId || row.pid;
      if (rawId == null || rawId === '') continue;
      const { state, needs } = mapStatus(row, ts);
      const cwd = String(row.cwd || '');
      if (/[\\/]\.claude-mem[\\/]/.test(cwd)) continue; // plugin's own background session
      const id = String(rawId);
      let file = files.get(id);
      if (!file && (file = await findTranscript(home, id, cwd))) files.set(id, file);
      let updatedAt = Number.isFinite(row.startedAt) ? row.startedAt : ts;
      const record = await ownRecord(home, row.pid, id);
      // Claude also writes to idle transcripts, so a file's date is only the fallback.
      if (Number.isFinite(record.statusUpdatedAt)) updatedAt = record.statusUpdatedAt;
      else if (file) updatedAt = await fs.promises.stat(file).then((s) => Math.round(s.mtimeMs), () => updatedAt);
      const title = String(row.name || path.basename(cwd || 'claude'));
      sessions.push(
        normalizeSession({
          id,
          vendor: 'claude',
          title,
          cwd,
          state,
          needs,
          caps: { read: true, send: false, approve: false },
          carrier: panels.has(row.pid) ? { kind: 'cmux', id: panels.get(row.pid) } : null,
          pid: Number.isInteger(row.pid) ? row.pid : null,
          ports: [],
          remote: Boolean(record.bridgeSessionId),
          updatedAt,
        })
      );
    }
    return sessions;
  };

  adapter.start = () => {};
  adapter.stop = () => follower.stop();

  adapter.read = async (id, { limit = 50 } = {}) => {
    // Claude writes the transcript with the first message, so a new session has none yet.
    const file = files.get(id) || await findTranscript(home, id);
    if (!file) return { messages: [], complete: true };
    files.set(id, file);
    follower.follow(id, file);
    return readTranscript(file, { limit });
  };
  adapter.send = async () => {
    throw makeError('unsupported', 'claude-agents does not support send', 409);
  };
  adapter.approve = async () => {
    throw makeError('unsupported', 'claude-agents does not support approve', 409);
  };
  adapter.startSession = async () => {
    throw makeError('unsupported', 'claude-agents does not support startSession', 409);
  };

  return checkAdapter(adapter);
}

module.exports = { create };
