'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { makeError, checkAdapter } = require('../adapter-contract');

const PANEL_ID_RE = /^[A-Za-z0-9:_-]{1,80}$/;
const DEFAULT_CMUX_BIN =
  '/Applications/cmux.app/Contents/Resources/bin/cmux';
const DIALOG_RE = /dialog|draft|--force/i;

function buildChildEnv(env, config) {
  const childEnv = Object.assign({}, env);
  const password =
    (config && config.cmuxPassword) || (env && env.CMUX_SOCKET_PASSWORD);
  const socketPath =
    (config && config.cmuxSocketPath) || (env && env.CMUX_SOCKET_PATH);
  if (password) childEnv.CMUX_SOCKET_PASSWORD = password;
  if (socketPath) childEnv.CMUX_SOCKET_PATH = socketPath;
  return childEnv;
}

function mapCmuxError(err, stderr) {
  const detail = `${String(stderr || '')}\n${String((err && err.stderr) || '')}\n${String((err && err.message) || '')}`;
  if (DIALOG_RE.test(detail)) {
    return makeError(
      'dialog_open',
      'reply at the machine: cmux panel has an open dialog or draft',
      409
    );
  }
  return makeError('carrier_failed', (err && err.message) || 'cmux failed', 502);
}

function runCmux(execFileFn, bin, args, env) {
  return new Promise((resolve, reject) => {
    try {
      execFileFn(
        bin,
        args,
        { timeout: 5000, windowsHide: true, env },
        (err, stdout, stderr) => {
          if (err) return reject(mapCmuxError(err, stderr));
          resolve(String(stdout == null ? '' : stdout));
        }
      );
    } catch (err) {
      reject(mapCmuxError(err, ''));
    }
  });
}

function ps(execFileFn, args) {
  return new Promise((resolve) => {
    execFileFn('/bin/ps', args, { timeout: 3000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) =>
      resolve(err ? '' : String(stdout)));
  });
}

// cmux notes the conversation, process and panel of each agent it hosts.
// Workers that ran inside an agent are in the same notes. Newest first.
async function readRecords(home = os.homedir()) {
  const groups = await Promise.all([['codex', 'codex'], ['pi', 'llh'], ['antigravity', 'agy']].map(async ([name, vendor]) => {
    try {
      const { sessions } = JSON.parse(await fs.readFile(path.join(home, '.cmuxterm', `${name}-hook-sessions.json`), 'utf8'));
      return Object.values(sessions).filter((r) => r && r.sessionId && PANEL_ID_RE.test(r.surfaceId)).map((r) => ({
        vendor, id: r.sessionId, pid: r.pid, panel: r.surfaceId, cwd: r.cwd || '', file: r.transcriptPath || '',
        lifecycle: r.agentLifecycle, note: r.lastBody || r.lastSubtitle || '', updatedAt: Math.round(r.updatedAt * 1000) || 0,
      }));
    } catch { return []; }
  }));
  return groups.flat().sort((a, b) => b.updatedAt - a.updatedAt);
}

// Which cmux panel each process is running in, as Map(pid -> panel id).
// A process inherits CMUX_PANEL_ID even after it leaves cmux, so it only counts
// while it is in the foreground of a terminal that cmux itself owns.
async function findPanels(pids, { execFileFn = childProcess.execFile, home } = {}) {
  const table = new Map();
  for (const line of (await ps(execFileFn, ['-axo', 'pid=,ppid=,stat=,comm='])).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]), stat: m[3], comm: m[4] });
  }
  const inCmux = pids.filter((pid) => {
    if (!table.get(pid)?.stat.includes('+')) return false;
    for (let p = table.get(pid), n = 0; p && n < 20; p = table.get(p.ppid), n++) {
      if (/(^|\/)cmux$/.test(p.comm)) return true;
    }
    return false;
  });
  const found = new Map();
  if (!inCmux.length) return found;
  for (const line of (await ps(execFileFn, ['eww', '-o', 'pid=,command=', '-p', inCmux.join(',')])).split('\n')) {
    const panels = [...line.matchAll(/ CMUX_PANEL_ID=([0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12})(?= |$)/gi)];
    if (panels.length) found.set(parseInt(line, 10), panels.at(-1)[1]); // arguments print before the environment
  }
  // Some agents hide their environment. cmux's own notes name their panel.
  if (inCmux.some((pid) => !found.has(pid))) {
    const records = await readRecords(home);
    for (const pid of inCmux) {
      const note = !found.has(pid) && records.find((r) => r.pid === pid);
      if (note) found.set(pid, note.panel);
    }
  }
  const uses = [...found.values()];
  for (const [pid, panel] of found) if (uses.indexOf(panel) !== uses.lastIndexOf(panel)) found.delete(pid);
  return found;
}

function create({
  env = process.env,
  platform = process.platform,
  home = os.homedir(),
  config = {},
  execFileFn = childProcess.execFile,
} = {}) {
  const adapter = new EventEmitter();
  adapter.name = 'cmux';
  adapter.carrierOnly = true;
  adapter.caps = {
    list: false,
    read: false,
    send: true,
    approve: false,
    start: false,
  };

  const bin =
    (env && (env.CS_CMUX || env.CMUX_BUNDLED_CLI_PATH)) || DEFAULT_CMUX_BIN;

  adapter.start = async function start() {};
  adapter.stop = async function stop() {};
  adapter.list = async function list() {
    return [];
  };

  async function checkPanel(panelId, pid) {
    if (platform !== 'darwin') {
      throw makeError('unsupported', 'cmux is macOS only', 409);
    }
    if (typeof panelId !== 'string' || !PANEL_ID_RE.test(panelId)) {
      throw makeError('bad_id', 'invalid panel id', 400);
    }
    // If the agent has quit, its panel is a shell and the text would run as a command.
    if (pid && (await findPanels([pid], { execFileFn, home })).get(pid) !== panelId) {
      throw makeError('agent_left', 'The agent is no longer running in that panel', 409);
    }
  }

  // What the terminal shows now, and one key press, to answer an open question.
  adapter.screen = async (panelId, { pid } = {}) => {
    await checkPanel(panelId, pid);
    return runCmux(execFileFn, bin, ['read-screen', '--surface', panelId], buildChildEnv(env, config));
  };
  adapter.press = async (panelId, key, { pid } = {}) => {
    await checkPanel(panelId, pid);
    await runCmux(execFileFn, bin, ['send-key', '--surface', panelId, '--force', '--', key], buildChildEnv(env, config));
  };

  adapter.send = async function send(panelId, text, { pid } = {}) {
    await checkPanel(panelId, pid);
    // One paste keeps line breaks together. cmux refuses it over a draft or an open dialog.
    await runCmux(
      execFileFn,
      bin,
      ['paste', '--surface', panelId, '--submit', '--', String(text == null ? '' : text)],
      buildChildEnv(env, config)
    );
    return { ok: true };
  };

  adapter.read = async () => {
    throw makeError('unsupported', 'cmux does not support read', 409);
  };
  adapter.approve = async () => {
    throw makeError('unsupported', 'cmux does not support approve', 409);
  };
  adapter.startSession = async () => {
    throw makeError('unsupported', 'cmux does not support startSession', 409);
  };

  return checkAdapter(adapter);
}

module.exports = { create, findPanels, readRecords };
