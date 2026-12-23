'use strict';

// Codex, LLH and Antigravity in a terminal, and recent threads of the ChatGPT
// app. None of them has a list command, so this reads what they leave on disk.

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { makeError, normalizeSession, checkAdapter } = require('../adapter-contract');
const { readTranscript, readTail, parseCodex, parsePi, parseAgy, codexTurn, piInfo, createFollower } = require('../transcript');
const { findPanels, readRecords } = require('./cmux');

const VENDOR = { codex: 'codex', pi: 'llh', agy: 'agy' };
const PARSE = { codex: parseCodex, llh: parsePi, agy: parseAgy };
const LIFECYCLE = { running: 'working', idle: 'idle', needsInput: 'needs_you' };
const APP_THREAD_MS = 24 * 3600 * 1000;
const APP_BUSY_MS = 30 * 60 * 1000;
const ROLLOUT_RE = /\/rollout-[^/]*-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/;

// cmux also says needsInput when a finished answer ends in a question. Only a
// question in the middle of a turn blocks the agent.
const asking = (lifecycle, file) => (lifecycle !== 'needs_you' ? '' : file.state === 'idle' ? 'idle' : 'needs_you');

function run(execFileFn, bin, args) {
  return new Promise((resolve) => {
    execFileFn(bin, args, { timeout: 4000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => resolve(String(stdout || '')));
  });
}

// Agents in the foreground of a terminal. Headless workers have no terminal,
// and an agent below another one belongs to it.
async function liveAgents(execFileFn) {
  const table = new Map();
  for (const line of (await run(execFileFn, '/bin/ps', ['-axo', 'pid=,ppid=,stat=,lstart=,comm='])).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const vendor = VENDOR[path.basename(m[5].trim())];
    table.set(+m[1], { pid: +m[1], ppid: +m[2], started: Date.parse(m[4]), vendor: m[3].includes('+') ? vendor : undefined });
  }
  return [...table.values()].filter((p) => {
    if (!p.vendor) return false;
    for (let up = table.get(p.ppid), n = 0; up && n < 20; up = table.get(up.ppid), n++) if (up.vendor) return false;
    return true;
  });
}

function create({ home = os.homedir(), platform = process.platform, execFileFn = childProcess.execFile, now = Date.now } = {}) {
  const adapter = new EventEmitter();
  adapter.name = 'cli';
  adapter.caps = { list: true, read: true, send: false, approve: false, start: false };
  adapter.headless = new Set(); // Antigravity conversations that ran as another agent's worker
  const files = new Map(); // session id -> { file, vendor }
  const infoCache = new Map(); // file -> { stamp, info }
  const follower = createFollower((id) => adapter.emit('messages', id));

  async function codexThreads(ids) {
    let db;
    try {
      const dir = path.join(home, '.codex');
      const latest = (await fs.readdir(dir)).filter((f) => /^state_\d+\.sqlite$/.test(f))
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).pop();
      if (!latest) return [];
      const { DatabaseSync } = require('node:sqlite');
      db = new DatabaseSync(path.join(dir, latest), { readOnly: true });
      return db.prepare(`SELECT id, rollout_path AS file, source, cwd, name, title, recency_at_ms AS recent FROM threads
        WHERE id IN (${ids.map(() => '?').join(',')}) OR (source = 'vscode' AND archived = 0 AND recency_at_ms > ?)
        ORDER BY recency_at_ms DESC LIMIT 60`).all(...ids, now() - APP_THREAD_MS);
    } catch {
      return []; // Codex is not installed, or it holds the lock
    } finally { db?.close(); }
  }

  // What a conversation file says about itself. Unchanged files are not read again.
  async function info(file, summarize) {
    const stat = await fs.stat(file).catch(() => null);
    if (!stat) return { mtime: 0 };
    const stamp = `${stat.size}:${stat.mtimeMs}`;
    const hit = infoCache.get(file);
    if (hit?.stamp === stamp) return hit.info;
    const value = { mtime: Math.round(stat.mtimeMs), ...await summarize(file) };
    infoCache.set(file, { stamp, info: value });
    return value;
  }
  const codexInfo = (file) => info(file, async (f) => ({
    ...codexTurn(await readTail(f, 2 * 1024 * 1024)), tui: /"originator":"codex-tui"/.test(await readTail(f, 16 * 1024, 0)),
  }));
  const llhInfo = (file) => info(file, async (f) => piInfo(await readTail(f, 1024 * 1024), await readTail(f, 256 * 1024, 0)));

  const piDir = (cwd) => path.join(home, '.pi', 'agent', 'sessions', `--${cwd.replace(/^[\\/]/, '').replace(/[\\/:]/g, '-')}--`);

  // Codex can leave its files to a shared background server. Then the folder and
  // the start time identify the conversation, but only if one process fits: a
  // wrong match would send a reply to another agent.
  async function sharedConversation(p, cwd, live) {
    const argv = await run(execFileFn, '/bin/ps', ['-p', String(p.pid), '-o', 'args=']);
    const resumed = /\sresume\s+([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/.exec(argv)?.[1];
    for (const t of cwd ? await codexThreads([]) : []) {
      const created = parseInt(t.id.replaceAll('-', '').slice(0, 12), 16); // the id starts with its time
      if (t.source !== 'vscode' || t.cwd !== cwd || created < p.started || !(await codexInfo(t.file)).tui) continue;
      const others = live.filter((o) => o.pid !== p.pid && o.vendor === 'codex' && o.started <= created);
      const folders = await Promise.all(others.map((o) => run(execFileFn, '/usr/sbin/lsof', ['-a', '-p', String(o.pid), '-d', 'cwd', '-Fn'])));
      if (!folders.some((f) => f.split('\n').includes(`n${cwd}`))) return { id: t.id, cwd };
    }
    return resumed ? { id: resumed, cwd } : null;
  }

  // Only cmux keeps a note of which conversation a process has open.
  async function openConversation(p, taken, live) {
    if (p.vendor === 'agy') return null;
    const names = (await run(execFileFn, '/usr/sbin/lsof', ['-a', '-p', String(p.pid), ...(p.vendor === 'llh' ? ['-d', 'cwd'] : []), '-Fn']))
      .split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1));
    if (p.vendor === 'codex') {
      const open = names.map((n) => ROLLOUT_RE.exec(n)?.[1]).filter(Boolean);
      // Subagent threads are open in the same process.
      const own = (await codexThreads(open)).find((t) => open.includes(t.id) && t.source === 'cli');
      return own ? { id: own.id, cwd: own.cwd } : sharedConversation(p, names[0] || '', live);
    }
    const cwd = names[0] || '';
    const dir = piDir(cwd);
    let best = null;
    for (const name of cwd ? await fs.readdir(dir).catch(() => []) : []) {
      const id = /_([0-9a-f-]{36})\.jsonl$/.exec(name)?.[1];
      const mtime = id && !taken.has(id) && (await fs.stat(path.join(dir, name)).catch(() => null))?.mtimeMs;
      if (mtime >= p.started && mtime > (best?.mtime || 0)) best = { id, cwd, mtime };
    }
    return best;
  }

  adapter.list = async function list() {
    const unix = platform !== 'win32';
    const [records, live] = await Promise.all([unix ? readRecords(home) : [], unix ? liveAgents(execFileFn) : []]);
    const panels = platform === 'darwin' ? await findPanels(live.map((p) => p.pid), { execFileFn, home }) : new Map();
    const open = live.map((p) => ({ ...p, record: records.find((r) => r.pid === p.pid && r.vendor === p.vendor) }));
    const taken = new Set(open.map((p) => p.record?.id));
    await Promise.all(open.map(async (p) => { p.found = p.record || await openConversation(p, taken, live); }));
    const running = open.filter((p) => p.found);
    const ids = new Set(running.map((p) => p.found.id));
    adapter.headless = new Set(records.filter((r) => r.vendor === 'agy' && !ids.has(r.id)).map((r) => r.id));

    const threads = new Map((await codexThreads([...ids])).map((t) => [t.id, t]));
    const sessions = [];
    const push = (row) => {
      if (row.file) files.set(row.id, { file: row.file, vendor: row.vendor });
      const needs = row.state === 'needs_you'
        ? { kind: 'input', tool: row.vendor, requestId: '', summary: row.note || 'Waiting for your answer', fullCommand: null, since: row.updatedAt } : null;
      sessions.push(normalizeSession({ ...row, needs, caps: { read: Boolean(row.file), send: false, approve: false }, ports: [] }));
    };

    for (const { pid, vendor, record, found, started } of running) {
      const thread = threads.get(found.id);
      const base = { id: found.id, vendor, pid, cwd: found.cwd || thread?.cwd || '', carrier: panels.has(pid) ? { kind: 'cmux', id: panels.get(pid) } : null };
      const lifecycle = LIFECYCLE[record?.lifecycle];
      if (vendor === 'codex') {
        const file = thread?.file || record?.file;
        const turn = file ? await codexInfo(file) : {};
        // An interrupted turn ends in the file, but cmux is not told about it.
        push({ ...base, file, state: asking(lifecycle, turn) || turn.state || lifecycle || 'idle', note: record?.note, title: thread?.name || thread?.title || path.basename(base.cwd), updatedAt: turn.ts || thread?.recent || started });
      } else if (vendor === 'llh') {
        const dir = piDir(base.cwd);
        const name = (await fs.readdir(dir).catch(() => [])).find((f) => f.endsWith(`_${found.id}.jsonl`));
        const file = name && path.join(dir, name);
        const said = file ? await llhInfo(file) : {};
        push({ ...base, file, state: asking(lifecycle, said) || lifecycle || said.state || 'idle', note: record?.note, title: said.title || path.basename(base.cwd), updatedAt: said.ts || started });
      } else {
        const file = path.join(home, '.gemini', 'antigravity-cli', 'brain', found.id, '.system_generated', 'logs', 'transcript_full.jsonl');
        push({ ...base, file, state: lifecycle || 'unknown', note: record?.note, title: path.basename(base.cwd), updatedAt: record?.updatedAt || started });
      }
    }

    for (const t of threads.values()) {
      if (t.source !== 'vscode' || ids.has(t.id)) continue;
      const turn = await codexInfo(t.file);
      if (turn.tui) continue; // a terminal that is closed now
      // The app can be closed mid-turn, which leaves the turn open in the file.
      const state = turn.state === 'working' && now() - turn.mtime < APP_BUSY_MS ? 'working' : 'idle';
      push({ id: t.id, vendor: 'codex', file: t.file, state, title: t.name || t.title, cwd: t.cwd, carrier: { kind: 'chatgpt', id: t.id }, updatedAt: turn.ts || t.recent });
    }
    return sessions;
  };

  adapter.read = async (id, { limit = 50 } = {}) => {
    const known = files.get(id);
    if (!known) return { messages: [], complete: true };
    follower.follow(id, known.file);
    return readTranscript(known.file, { limit, parse: PARSE[known.vendor] });
  };
  adapter.start = async () => {};
  adapter.stop = async () => follower.stop();
  for (const method of ['send', 'approve', 'startSession']) {
    adapter[method] = async () => { throw makeError('unsupported', `cli does not support ${method}`, 409); };
  }
  return checkAdapter(adapter);
}

module.exports = { create };
