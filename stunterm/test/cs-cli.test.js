'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { DatabaseSync } = require('node:sqlite');

const { create } = require('../src/node/adapters/cli');
const { createRegistry } = require('../src/node/registry');
const { createProjects } = require('../src/node/projects');
const { openStore } = require('../src/node/store');
const { parseAgy } = require('../src/node/transcript');
const { projectHome, nextStep } = require('../src/node/project-home');
const { openAccess, linkPeer } = require('../src/node/connect');
const { moveSession } = require('../src/node/move');
const view = require('../src/web/view');

const NOW = Date.parse('2026-12-23T00:00:00Z');
const at = (min) => new Date(NOW - min * 60000).toISOString();
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PANEL = 'AAAAAAAA-0000-4000-8000-000000000001';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const jsonl = (file, rows) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); };

const START = 'Tue Dec 22 10:00:00 2026';
const idAt = (ms, n) => ms.toString(16).padStart(12, '0').replace(/^(.{8})/, '$1-') + `-7000-8000-00000000000${n}`;
const SHARED = idAt(Date.parse(START) + 5000, 1);
const CLOSED = idAt(Date.parse(START) + 5000, 2);

function setup(t, { second = false } = {}) {
  const home = tempDir(t);
  const event = (type, min) => ({ timestamp: at(min), type: 'event_msg', payload: { type } });
  const said = (role, ...text) => ({ timestamp: at(5), type: 'response_item', payload: { type: 'message', role, content: text.map((x) => ({ type: 'input_text', text: x })) } });
  const rollout = (n, rows) => { const f = path.join(home, `.codex/sessions/rollout-x-${uuid(n)}.jsonl`); jsonl(f, rows); return f; };
  const files = {
    1: rollout(1, [event('task_started', 9), said('user', '# AGENTS.md instructions for /w', 'Fix the bug'), said('developer', 'secret'),
      { timestamp: at(5), type: 'response_item', payload: { type: 'function_call', name: 'shell', call_id: 'c', arguments: '{"command":["ls","-la"]}' } },
      { timestamp: at(5), type: 'response_item', payload: { type: 'function_call_output', call_id: 'c', output: 'x' } }, said('assistant', 'Fixed'), event('task_complete', 4)]),
    2: rollout(2, [event('task_started', 3)]),
    3: rollout(3, [event('task_started', 300)]),
  };
  const old = (NOW - 300 * 60000) / 1000;
  fs.utimesSync(files[3], old, old);
  const db = new DatabaseSync(path.join(home, '.codex/state_5.sqlite'));
  db.exec('CREATE TABLE threads (id, rollout_path, source, cwd, name, title, recency_at_ms, archived)');
  const add = db.prepare('INSERT INTO threads VALUES (?,?,?,?,?,?,?,?)');
  add.run(uuid(1), files[1], 'cli', '/w/a', 'Bug', 'Fix the bug', NOW, 0);
  add.run(uuid(2), files[2], 'cli', '/w/a', null, 'Second', NOW, 0);
  add.run(uuid(3), files[3], 'vscode', '/w/b', 'App thread', '', NOW - 3600000, 0);
  add.run(uuid(4), files[3], 'vscode', '/w/b', 'Archived', '', NOW, 1);
  add.run(uuid(5), files[3], '{"subagent":1}', '/w/b', 'Sub', '', NOW, 0);
  add.run(SHARED, rollout('shared', [{ type: 'session_meta', payload: { originator: 'codex-tui' } }, event('task_started', 2)]), 'vscode', '/w/s', 'Shared', '', NOW, 0);
  add.run(CLOSED, rollout('closed', [{ type: 'session_meta', payload: { originator: 'codex-tui' } }]), 'vscode', '/w/z', 'Closed', '', NOW, 0);
  db.close();
  jsonl(path.join(home, `.pi/agent/sessions/--w-c--/x_${uuid(6)}.jsonl`), [
    { type: 'session', id: uuid(6), cwd: '/w/c' },
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'Hello' }], timestamp: NOW - 9 } },
    { type: 'session_info', name: 'Greeting' },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'Anything else?' }], timestamp: NOW - 5 } },
  ]);
  const note = (id, pid, agentLifecycle, cwd, surfaceId = PANEL) => ({ sessionId: id, pid, agentLifecycle, cwd, surfaceId, updatedAt: NOW / 1000 });
  const notes = (name, rows) => jsonl(path.join(home, `.cmuxterm/${name}-hook-sessions.json`), [{ sessions: Object.fromEntries(rows.map((r) => [r.sessionId, r])) }]);
  notes('codex', [note(uuid(1), 101, 'running', '/w/a'), note(uuid(9), 999, 'running', '/w/a')]);
  notes('pi', [note(uuid(6), 103, 'needsInput', '/w/c', PANEL.replace(/1$/, '3'))]);
  notes('antigravity', [note(uuid(7), 104, 'running', '/w/d')]);
  const start = START;
  const ps = [`1 0 Ss ${start} /Applications/cmux.app/Contents/MacOS/cmux`, `101 1 S+ ${start} /x/bin/codex`, `105 101 S+ ${start} codex`,
    `102 50 S+ ${start} codex`, `103 1 S+ ${start} pi`, `106 1 S+ ${start} codex`, ...(second ? [`107 1 S+ ${start} codex`] : []), `104 1 S ${start} agy`].join('\n');
  const execFileFn = (bin, args, opts, cb) => {
    if (bin.endsWith('lsof') && /^10[67]$/.test(args[2])) return cb(null, `p${args[2]}\nfcwd\nn/w/s\n`);
    if (bin.endsWith('lsof')) return cb(null, `p102\nn/w/a\nn/h/rollout-x-${uuid(5)}.jsonl\nn/h/rollout-x-${uuid(2)}.jsonl\n`);
    if (args[0] === 'eww') return cb(null, `101 codex CMUX_PANEL_ID=${PANEL} X=1\n`);
    cb(null, args[1].includes('lstart') ? ps : ps.replaceAll(` ${start}`, ''));
  };
  return { home, adapter: create({ home, platform: 'darwin', execFileFn, now: () => NOW }) };
}

test('Codex and LLH terminals and ChatGPT threads are listed with their real state', async (t) => {
  const { adapter } = setup(t);
  t.after(() => adapter.stop());
  const rows = Object.fromEntries((await adapter.list()).map((s) => [s.title, s]));
  assert.deepEqual(Object.keys(rows).sort(), ['App thread', 'Bug', 'Greeting', 'Second', 'Shared']);
  // Codex behind its shared server: same folder, created after this process started.
  assert.deepEqual([rows.Shared.id, rows.Shared.pid, rows.Shared.state], [SHARED, 106, 'working']);
  // The turn ended in the file, although cmux still says running.
  assert.deepEqual([rows.Bug.state, rows.Bug.pid, rows.Bug.carrier.id], ['idle', 101, PANEL]);
  assert.equal(rows.Bug.updatedAt, NOW - 4 * 60000);
  // Outside cmux, the open file tells which conversation it is.
  assert.deepEqual([rows.Second.state, rows.Second.pid, rows.Second.carrier], ['working', 102, null]);
  // A finished answer that ends in a question does not block the agent.
  assert.deepEqual([rows.Greeting.state, rows.Greeting.vendor, rows.Greeting.carrier.kind], ['idle', 'llh', 'cmux']);
  assert.deepEqual([rows['App thread'].state, rows['App thread'].carrier.kind], ['idle', 'chatgpt']);
  assert.ok(adapter.headless.has(uuid(7)));

  const { messages } = await adapter.read(uuid(1));
  assert.deepEqual(messages.map((m) => [m.role, m.text]), [['user', 'Fix the bug'], ['tool', 'ls -la'], ['assistant', 'Fixed']]);
  assert.deepEqual((await adapter.read(uuid(6))).messages.map((m) => m.text), ['Hello', 'Anything else?']);
});

test('two Codex terminals in one folder are not guessed', async (t) => {
  const { adapter } = setup(t, { second: true });
  t.after(() => adapter.stop());
  assert.ok(!(await adapter.list()).some((s) => s.id === SHARED));
});

test('Antigravity conversations show the request, the answer and the steps', () => {
  const { messages } = parseAgy([
    { type: 'USER_INPUT', created_at: at(1), content: '<USER_REQUEST>\nDo it\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>' },
    { type: 'PLANNER_RESPONSE', created_at: at(1), content: 'Done', tool_calls: [{ name: 'read_file', args: { path: '/a' } }] },
  ].map((r) => JSON.stringify(r)).join('\n'));
  assert.deepEqual(messages.map((m) => [m.role, m.text]), [['user', 'Do it'], ['assistant', 'Done'], ['tool', '/a']]);
});

test('an agent in herdr-core takes its open question from the terminal, and a key needs the same screen', async () => {
  let screen = '❯ 1. Yes  (3s)\n  2. No';
  const pressed = [];
  const make = (name, rows, extra) => Object.assign(new EventEmitter(), {
    name, caps: { list: true, read: true, send: true, approve: false, start: false }, start: async () => {}, stop: async () => {}, list: async () => rows,
    read: async () => ({ messages: [] }), send: async () => {}, approve: async () => {}, startSession: async () => {}, ...extra,
  });
  const caps = { read: true, send: true };
  const reg = createRegistry({ node: 'mac', adapters: [
    make('cli', [{ id: 'c1', pid: 7, vendor: 'codex', title: 'Bug', cwd: '/w', state: 'working', caps, updatedAt: 1 }], { headless: new Set(['old']) }),
    make('agy', [{ id: 'old', vendor: 'agy', state: 'idle', caps }, { id: 'mine', vendor: 'agy', state: 'idle', caps }]),
    make('hc', [{ id: 't1', pid: 7, vendor: 'codex', state: 'needs_you', needs: { kind: 'permission', summary: 'Run ls?' }, caps }],
      { screen: async () => screen, press: async (id, key) => pressed.push([id, key]) }),
  ] });
  const rows = await reg.list();
  assert.deepEqual(rows.map((r) => [r.id, r.state, r.carrier?.id]).sort(), [['mac~agy~mine', 'idle', undefined], ['mac~cli~c1', 'needs_you', 't1']]);
  const { mark } = await reg.screen('mac~cli~c1');
  screen = '❯ 1. Yes  (9s)\n  2. No';
  await reg.press('mac~cli~c1', '1', mark);
  await assert.rejects(reg.press('mac~cli~c1', 'ctrl+c', mark), { code: 'bad_key' });
  screen = '$ ';
  await assert.rejects(reg.press('mac~cli~c1', 'enter', mark), { code: 'screen_changed' });
  assert.deepEqual(pressed, [['t1', '1']]);
});

test('Move closes a Codex terminal and resumes it, but not while it runs a command', async () => {
  let command = '';
  const killed = [];
  const move = () => moveSession('id', {
    registry: { liveSession: async () => ({ sessionId: uuid(1), session: { vendor: 'codex', state: 'idle', pid: 7, cwd: '/w', carrier: null } }) },
    hc: { connected: () => true, resumeSession: async (o) => o }, platform: 'darwin',
    execFileFn: (b, a, o, cb) => cb(null, `7 1 codex\n8 7 ${command}\n`),
    kill: (pid, sig) => { if (sig) killed.push(pid); else if (killed.length) throw Object.assign(new Error(), { code: 'ESRCH' }); },
  });
  command = '/bin/zsh -lc npm run dev';
  await assert.rejects(move(), { code: 'background_work' });
  command = 'node mcp-server.js';
  assert.deepEqual((await move()).argv, ['codex', 'resume', uuid(1)]);
});

test('a project page finds the next step, and a pin is kept', async (t) => {
  assert.equal(nextStep('# H\n- **Next:** ship it\n- Next: old'), 'ship it');
  assert.equal(nextStep('text\n## Next step\n\nCall the\nshop\n\nOther'), 'Call the\nshop');
  assert.equal(nextStep('The next: nothing\n## Nextcloud'), '');
  const root = tempDir(t);
  fs.writeFileSync(path.join(root, 'HANDOFF.md'), 'Next: go');
  const issues = { list: async () => [{ id: 'A-1', title: 'x', project: 'A', status: 'todo' }, { id: 'A-2', project: 'A', status: 'done' }, { id: 'B-1', project: 'B', status: 'todo' }], projects: async () => [{ key: 'A', root }] };
  const home = await projectHome(root, { issues });
  assert.deepEqual([home.git, home.next.text, home.next.from, home.notes.length, home.issues.map((i) => i.id)], [null, 'go', 'HANDOFF.md', 1, ['A-1']]);
  const projects = createProjects({ store: openStore(tempDir(t)), node: 'mac', isFolder: () => true });
  const { key } = projects.add('/w/app');
  assert.equal(projects.pin(key, true).pinned, true);
  assert.equal(projects.add('/w/app').pinned, true);
  assert.equal(projects.pin('none', true), null);
});

test('Connect opens one free port to the owner only, and never replaces another service', async (t) => {
  const store = openStore(tempDir(t));
  let served = {};
  const calls = [];
  const allowed = [];
  const execFileFn = (bin, args, opts, cb) => {
    calls.push(args.join(' '));
    if (args[0] === 'status') return cb(null, JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'mac.t.ts.net.', UserID: 1 }, User: { 1: { LoginName: 'me@x' } } }));
    cb(null, args.includes('--json') ? JSON.stringify(served) : '');
  };
  const open = () => openAccess({ store, port: 4600, allow: (...a) => allowed.push(a), execFileFn });
  assert.deepEqual(await open(), { url: 'https://mac.t.ts.net:4600' });
  assert.equal(calls.at(-1), 'serve --bg --https=4600 http://127.0.0.1:4600');
  assert.deepEqual(allowed, [['mac.t.ts.net:4600', 'me@x']]);
  assert.deepEqual(store.read('config.json'), { allowedHosts: ['mac.t.ts.net:4600'], tailscaleUser: 'me@x' });
  served = { TCP: { 4600: {} }, Web: { 'mac.t.ts.net:4600': { Handlers: { '/': { Proxy: 'http://127.0.0.1:1' } } } } };
  await assert.rejects(open(), { code: 'port_in_use' });

  const added = [];
  const fetchFn = async (url) => ({ ok: true, json: async () => (url.endsWith('/health') ? { node: 'pc' } : { token: 'tok' }) });
  await linkPeer({ url: 'https://pc.t.ts.net:4600/', code: 'C', node: 'mac', peers: { add: (p) => added.push(p) }, fetchFn });
  assert.deepEqual(added, [{ name: 'pc', url: 'https://pc.t.ts.net:4600', token: 'tok' }]);
  await assert.rejects(linkPeer({ url: 'http://pc:4600', code: 'C', node: 'mac', peers: {}, fetchFn }), { code: 'bad_url' });
});

test('finished agents wait under Your turn until seen, and pinned projects stay on top', () => {
  const s = (id, state, updatedAt, cwd) => ({ id, node: 'mac', vendor: 'codex', title: id, state, updatedAt, cwd, caps: {} });
  const state = {
    tab: 'sessions', me: { role: 'local', node: 'mac' }, now: NOW, seen: { read: NOW },
    projects: [{ key: 'z', name: 'Zed', node: 'mac', root: '/w/z', pinned: true }, { key: 'a', name: 'App', node: 'mac', root: '/w/a' }],
    sessions: [s('fresh', 'idle', NOW - 1000, '/w/a'), s('read', 'idle', NOW - 1000, '/w/a'), s('stale', 'idle', NOW - 86400000, '/w/a'), s('busy', 'working', NOW, '/w/a')],
  };
  const html = view.renderQueue(state);
  assert.deepEqual([...html.matchAll(/data-key="([^"]+)"/g)].map((m) => m[1]), ['turn', 'fresh', 'p-Zed', 'p-App', 'busy', 'read', 'stale']);
  const asking = { ...s('ask', 'needs_you', NOW, '/w/a'), needs: { summary: 'x', since: NOW }, carrier: { kind: 'cmux', id: 'p' } };
  const page = view.renderMain({ ...state, sessions: [asking], selectedId: 'ask', screen: { id: 'ask', text: 'Run <b>?\n│ ❯ 1. Yes      │\n│   2. No, stop │' } });
  assert.match(page, /data-action="key"[^>]*data-val="1">1\. Yes</);
  assert.match(page, /data-val="2">2\. No, stop</);
  assert.ok(!page.includes('Run <b>?'));
});
