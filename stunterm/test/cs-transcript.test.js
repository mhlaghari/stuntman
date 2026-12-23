'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter, once } = require('node:events');
const { execFileSync } = require('node:child_process');
const { findTranscript, readTranscript, parseTranscript } = require('../src/node/transcript');
const { create } = require('../src/node/adapters/claude-agents');
const { createRegistry } = require('../src/node/registry');
const { createRepoInfo, createWorktree } = require('../src/node/repo');

function tempDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cs-tr-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const line = (type, content, extra = {}) => JSON.stringify({ type, timestamp: '2026-12-22T10:00:00Z', message: { role: type, content }, ...extra }) + '\n';
const text = (s) => [{ type: 'text', text: s }];

function writeTranscript(home, id, body, dir = '-work-app') {
  const folder = path.join(home, '.claude', 'projects', dir);
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, id + '.jsonl');
  fs.writeFileSync(file, body);
  return file;
}

test('parses prompts, replies and tool results, and drops harness records', () => {
  const { messages, complete } = parseTranscript([
    line('user', 'hidden', { isMeta: true }),
    line('user', '<local-command-stdout>x</local-command-stdout>'),
    line('user', '<command-name>/model</command-name><command-args>opus</command-args>'),
    line('user', [{ type: 'text', text: 'Fix it<system-reminder>secret</system-reminder>' }]),
    line('assistant', [{ type: 'thinking', thinking: 'hmm' }]),
    line('assistant', text('subagent'), { isSidechain: true }),
    line('assistant', [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'npm\n test' } }]),
    line('user', [{ type: 'tool_result', tool_use_id: 'a', is_error: true, content: 'no' }]),
    '{"message": broken\n',
    line('assistant', text('Done')),
  ].join(''));
  assert.equal(complete, true);
  assert.deepEqual(messages.map(({ ts, ...m }) => m), [
    { role: 'user', text: '/model opus' },
    { role: 'user', text: 'Fix it' },
    { role: 'tool', tool: 'Bash', text: 'npm test', status: 'error' },
    { role: 'assistant', text: 'Done' },
  ]);
});

test('reads the end of a long transcript without cutting a record or a character', async (t) => {
  const home = tempDir(t);
  const many = Array.from({ length: 3000 }, (_, i) => line('assistant', text(i + ' مرحبا ' + 'x'.repeat(400)))).join('');
  const file = writeTranscript(home, 'long', many);
  const { messages, complete } = await readTranscript(file, { limit: 20 });
  assert.equal(messages.length, 20);
  assert.equal(complete, false);
  assert.match(messages[19].text, /^2999 مرحبا/);
});

test('widens the window when one huge record hides the conversation', async (t) => {
  const file = writeTranscript(tempDir(t), 'wide',
    line('user', 'the request') + line('user', [{ type: 'tool_result', tool_use_id: 'z', content: 'y'.repeat(1500000) }]));
  assert.equal((await readTranscript(file)).messages[0].text, 'the request');
});

test('findTranscript refuses ids that could leave the projects folder', async (t) => {
  const home = tempDir(t);
  const file = writeTranscript(home, 'abc', '');
  assert.equal(await findTranscript(home, 'abc', '/moved/elsewhere'), file);
  assert.equal(await findTranscript(home, '../-work-app/abc'), null);
});

test('a listed Claude session is readable, and its file growing announces new messages', async (t) => {
  const home = tempDir(t);
  const file = writeTranscript(home, 's1', line('user', 'hello'));
  const adapter = create({ home, execFileFn: (_b, _a, _o, cb) => cb(null, JSON.stringify([
    { sessionId: 's1', pid: 7, cwd: '/work/app', name: 'App', status: 'busy' },
    { sessionId: 's2', pid: 8, cwd: '/work/app', status: 'idle' },
    { sessionId: 's3', pid: 9, cwd: '/home/me/.claude-mem/observer', status: 'busy' },
  ])) });
  t.after(() => adapter.stop());
  const rows = await adapter.list();
  assert.deepEqual(rows.map((r) => [r.id, r.caps.read]), [['s1', true], ['s2', true]]);
  assert.equal((await adapter.read('s1')).messages[0].text, 'hello');
  assert.deepEqual((await adapter.read('s2')).messages, [], 'no transcript before the first message');
  writeTranscript(home, 's2', line('user', 'first'));
  assert.equal((await adapter.read('s2')).messages[0].text, 'first', 'found without waiting for a new list');
  await new Promise((r) => setTimeout(r, 100));
  const grew = once(adapter, 'messages');
  fs.appendFileSync(file, line('assistant', text('hi')));
  assert.deepEqual(await grew, ['s1']);
  assert.equal((await adapter.read('s1')).messages.length, 2);
});

test('one process seen as CLI, hook and terminal becomes one readable, repliable row', async () => {
  const caps = { list: true, read: true, send: true, approve: false, start: false };
  const sent = [];
  const make = (name, rows, extra) => Object.assign(new EventEmitter(), {
    name, caps, start: async () => {}, stop: async () => {}, list: async () => rows, approve: async () => {}, startSession: async () => {},
    read: async () => ({ messages: [{ role: 'assistant', text: name }], complete: true }), send: async (...a) => { sent.push([name, ...a]); }, ...extra,
  });
  const cli = (id, pid) => ({ id, pid, vendor: 'claude', title: 'Real title', cwd: '/a', state: 'idle', caps: { read: true }, updatedAt: 1 });
  const reg = createRegistry({ node: 'mac', adapters: [
    make('claude-agents', [cli('s1', 41), cli('s2', 42)]),
    make('hooks', [{ id: 's2', title: 'a', cwd: '/a', state: 'working', caps: { read: true }, updatedAt: Date.now() }]),
    make('hc', [{ id: 't1', pid: 41, title: 'claude-code', cwd: '/a', state: 'done', caps, updatedAt: 1 }]),
  ] });
  const rows = await reg.list();
  assert.deepEqual(rows.map((r) => [r.id, r.title, r.caps.send]).sort(), [
    ['mac~claude-agents~s1', 'Real title', true], ['mac~hooks~s2', 'Real title', false]]);
  await reg.send('mac~claude-agents~s1', 'go');
  assert.deepEqual(sent, [['hc', 't1', 'go']]);
  assert.equal((await reg.read('mac~hooks~s2')).messages[0].text, 'claude-agents');
});

test('createWorktree isolates a branch, and repo info links it to the main checkout', async (t) => {
  const dir = tempDir(t);
  const main = path.join(dir, 'app');
  const git = (...a) => execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe' });
  fs.mkdirSync(main);
  git('init', '-b', 'main');
  git('commit', '--allow-empty', '-m', 'x');
  const made = await createWorktree({ cwd: main, branch: 'agent/fix-1', dir: path.join(dir, 'trees') });
  assert.equal(made, path.join(dir, 'trees', 'app', 'agent-fix-1'));
  await new Promise((resolve) => {
    const repo = createRepoInfo({ changed: () => {
      assert.deepEqual(repo.get(made), { root: main, branch: 'agent/fix-1', worktree: true });
      resolve();
    } });
    assert.equal(repo.get(made), null);
  });
  const code = (branch, cwd = main) => createWorktree({ cwd, branch, dir: path.join(dir, 'other') }).then(() => 'made', (e) => e.code);
  assert.equal(await code('agent/fix-1'), 'branch_exists');
  assert.equal(await code('--force'), 'bad_branch');
  assert.equal(await code('a..b'), 'bad_branch');
  assert.equal(await code('ok', dir), 'not_a_repo');
});

test('a session with a Remote Control link is marked, unless the file is from an older process', async (t) => {
  const home = tempDir(t);
  const dir = path.join(home, '.claude', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const record = (pid, body) => fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify(body));
  record(1, { sessionId: 'a', bridgeSessionId: 'x' });
  record(2, { sessionId: 'b' });
  record(3, { sessionId: 'old', bridgeSessionId: 'x' });
  const rows = ['a', 'b', 'c', 'd'].map((sessionId, i) => ({ sessionId, pid: i + 1, cwd: '/work', status: 'idle' }));
  const adapter = create({ home, execFileFn: (_b, _a, _o, cb) => cb(null, JSON.stringify(rows)) });
  assert.deepEqual((await adapter.list()).map((s) => s.remote), [true, false, false, false]);
});

test('the age of a session is its last turn, not the last write to its file', async (t) => {
  const home = tempDir(t);
  writeTranscript(home, 'a', line('user', 'old'));
  fs.mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'sessions', '1.json'), JSON.stringify({ sessionId: 'a', statusUpdatedAt: 1234 }));
  const adapter = create({ home, execFileFn: (_b, _a, _o, cb) => cb(null, JSON.stringify([{ sessionId: 'a', pid: 1, cwd: '/work/app', status: 'idle' }])) });
  assert.equal((await adapter.list())[0].updatedAt, 1234);
});
