'use strict';

const path = require('node:path');
const { EventEmitter } = require('node:events');
const {
  ALLOWED_START_VENDORS,
  makeError,
  normalizeSession,
  checkAdapter,
} = require('../adapter-contract');

const LONG_PERMISSION_CMD = [
  'git status --short && \\',
  'node --test stunterm/test/cs-check.test.js stunterm/test/cs-fake.test.js && \\',
  'git diff --stat -- stunterm/src/node/adapter-contract.js stunterm/src/node/adapters/fake.js && \\',
  'echo "all verification checks completed cleanly for stuntman-callsheet"',
].join('\n');

function create({ name = 'fake', cwd = '/work/stuntman', now = Date.now } = {}) {
  const adapter = new EventEmitter();
  const baseTs = now();
  let nextNum = 6;
  const sessions = new Map();
  const messages = new Map();

  function seed(session, initialMessages = []) {
    sessions.set(session.id, session);
    messages.set(session.id, initialMessages.slice());
  }

  seed(
    {
      id: 'f1',
      vendor: 'claude',
      title: 'stuntman',
      cwd,
      state: 'working',
      needs: null,
      caps: { read: true, send: true, approve: false },
      carrier: null,
      pid: 1001,
      ports: [5173],
      updatedAt: baseTs - 30000,
    },
    [
      { role: 'user', text: 'Wire the live dev server and check Vite port binding.', ts: baseTs - 40000 },
      { role: 'assistant', text: 'Dev server is running on port 5173; watching for changes.', ts: baseTs - 30000 },
    ]
  );

  seed(
    {
      id: 'f2',
      vendor: 'codex',
      title: 'stuntman',
      cwd,
      state: 'needs_you',
      needs: {
        kind: 'permission',
        tool: 'Bash',
        requestId: 'r1',
        summary: 'Run stunterm tests and diff check',
        fullCommand: LONG_PERMISSION_CMD,
        since: baseTs - 60000,
      },
      caps: { read: true, send: true, approve: true },
      carrier: null,
      pid: 1002,
      ports: [],
      updatedAt: baseTs - 60000,
    },
    [
      { role: 'user', text: 'Verify adapter contract tests and inspect diff.', ts: baseTs - 70000 },
      { role: 'assistant', text: 'Waiting for Bash permission to run test suite and diff.', ts: baseTs - 60000 },
    ]
  );

  for (const [id, vendor, title, state, pid, age] of [
    ['f3', 'agy', 'callsheet', 'idle', 1003, 90000],
    ['f4', 'opencode', 'l-agents', 'working', 1004, 15000],
    ['f5', 'llh', 'laghari-vault', 'working', 1005, 10000],
  ]) {
    seed({
      id,
      vendor,
      title,
      cwd,
      state,
      needs: null,
      caps: { read: true, send: true, approve: false },
      carrier: null,
      pid,
      ports: [],
      updatedAt: baseTs - age,
    });
  }

  function requireSession(id) {
    const session = sessions.get(id);
    if (!session) {
      throw makeError('not_found', `session not found: ${id}`, 404);
    }
    return session;
  }

  adapter.name = name;
  adapter.caps = { list: true, read: true, send: true, approve: true, start: true };
  adapter.start = async function start() {};
  adapter.stop = async function stop() {};

  adapter.list = async function list() {
    return Array.from(sessions.values(), (s) => normalizeSession(s));
  };

  adapter.read = async function read(id, { limit = 50 } = {}) {
    requireSession(id);
    const list = messages.get(id) || [];
    const n = Number.isInteger(limit) && limit >= 0 ? limit : 50;
    const slice = n === 0 ? [] : list.slice(-n);
    return {
      messages: slice.map((m) => ({ role: m.role, text: m.text, ts: m.ts })),
      complete: true,
    };
  };

  adapter.send = async function send(id, text) {
    const session = requireSession(id);
    const ts = now();
    const list = messages.get(id);
    list.push({ role: 'user', text, ts }, { role: 'assistant', text: 'echo: ' + text, ts });
    session.state = 'working';
    session.needs = null;
    session.updatedAt = ts;
    adapter.emit('change', { id });
  };

  adapter.approve = async function approve(id, requestId, decision) {
    const session = requireSession(id);
    if (session.state !== 'needs_you' || !session.needs || session.needs.requestId !== requestId) {
      throw makeError('stale', 'no matching request', 409);
    }
    if (decision !== 'allow' && decision !== 'deny') {
      throw makeError('bad_decision', `invalid decision: ${decision}`, 400);
    }
    const ts = now();
    const list = messages.get(id);
    session.state = decision === 'allow' ? 'working' : 'idle';
    list.push({
      role: 'assistant',
      text: decision === 'allow' ? 'approved: continuing' : 'denied by user',
      ts,
    });
    session.needs = null;
    session.caps.approve = false;
    session.updatedAt = ts;
    adapter.emit('change', { id });
  };

  adapter.startSession = async function startSession({ cwd: dir, vendor, prompt } = {}) {
    if (!ALLOWED_START_VENDORS.includes(vendor)) {
      throw makeError('bad_vendor', `unsupported vendor: ${String(vendor)}`, 400);
    }
    const id = `f${nextNum++}`;
    const targetCwd = dir || cwd;
    seed({
      id,
      vendor,
      title: path.basename(targetCwd) || vendor,
      cwd: targetCwd,
      state: 'working',
      needs: null,
      caps: { read: true, send: true, approve: false },
      carrier: null,
      pid: 1000 + nextNum,
      ports: [],
      updatedAt: now(),
    }, prompt ? [{ role: 'user', text: prompt, ts: now() }] : []);
    adapter.emit('change', { id });
    return { id };
  };

  return checkAdapter(adapter);
}

module.exports = { create };
