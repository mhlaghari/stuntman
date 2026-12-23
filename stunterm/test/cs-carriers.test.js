'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { create: createClaudeAgents } = require('../src/node/adapters/claude-agents');
const { create: createTmux } = require('../src/node/adapters/tmux');
const { create: createCmux, findPanels } = require('../src/node/adapters/cmux');

test('1. claude-agents parses busy, waiting (with waitingFor), and idle rows', async () => {
  const rows = [
    {
      pid: 101,
      cwd: '/tmp/repo-a',
      kind: 'cli',
      startedAt: 1000,
      sessionId: 'sess-1',
      name: 'Alpha',
      status: 'busy',
    },
    {
      pid: 102,
      cwd: '/tmp/repo-b',
      kind: 'cli',
      startedAt: 1100,
      sessionId: 'sess-2',
      status: 'waiting',
      waitingFor: 'Confirm deploy?',
    },
    {
      pid: 103,
      cwd: '/tmp/repo-c',
      kind: 'cli',
      startedAt: 1200,
      sessionId: 'sess-3',
      name: 'Gamma',
      status: 'idle',
    },
  ];
  let seen = null;
  const adapter = createClaudeAgents({
    env: { CS_CLAUDE: '/custom/claude' },
    platform: 'linux',
    now: () => 5000,
    execFileFn(bin, args, opts, cb) {
      seen = { bin, args, opts };
      cb(null, JSON.stringify(rows), '');
    },
  });

  const list = await adapter.list();
  assert.equal(seen.bin, '/custom/claude');
  assert.deepEqual(seen.args, ['agents', '--json']);
  assert.equal(seen.opts.timeout, 3000);
  assert.equal(seen.opts.windowsHide, true);
  assert.equal(list.length, 3);

  assert.equal(list[0].id, 'sess-1');
  assert.equal(list[0].vendor, 'claude');
  assert.equal(list[0].title, 'Alpha');
  assert.equal(list[0].state, 'working');
  assert.equal(list[0].needs, null);
  assert.equal(list[0].pid, 101);

  assert.equal(list[1].id, 'sess-2');
  assert.equal(list[1].title, 'repo-b');
  assert.equal(list[1].state, 'needs_you');
  assert.deepEqual(list[1].needs, {
    kind: 'input',
    tool: 'claude',
    requestId: '',
    summary: 'Confirm deploy?',
    fullCommand: null,
    since: 5000,
  });

  assert.equal(list[2].id, 'sess-3');
  assert.equal(list[2].state, 'idle');
  assert.equal(list[2].needs, null);
});

test('2. claude-agents returns [] gracefully when claude binary returns ENOENT', async () => {
  const adapter = createClaudeAgents({
    execFileFn(_bin, _args, _opts, cb) {
      const err = new Error('spawn claude ENOENT');
      err.code = 'ENOENT';
      cb(err, '', '');
    },
  });
  const list = await adapter.list();
  assert.deepEqual(list, []);
});

test('3. tmux read("%3", { limit: 40 }) runs capture-pane and returns screen message', async () => {
  let called = null;
  const adapter = createTmux({
    platform: 'darwin',
    now: () => 9000,
    execFileFn(bin, args, opts, cb) {
      called = { bin, args, opts };
      cb(null, 'line1\nline2\n', '');
    },
  });

  const res = await adapter.read('%3', { limit: 40 });
  assert.equal(called.bin, 'tmux');
  assert.deepEqual(called.args, ['capture-pane', '-p', '-t', '%3', '-S', '-40']);
  assert.equal(called.opts.timeout, 3000);
  assert.deepEqual(res, {
    messages: [{ role: 'screen', text: 'line1\nline2\n', ts: 9000 }],
    complete: true,
  });
});

test('4. tmux send("%3", "hi\\nthere") collapses newline and runs send-keys -l -- then Enter', async () => {
  const calls = [];
  const adapter = createTmux({
    platform: 'linux',
    execFileFn(bin, args, opts, cb) {
      calls.push({ bin, args, timeout: opts.timeout });
      cb(null, '', '');
    },
  });

  await adapter.send('%3', 'hi\nthere\x07');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], {
    bin: 'tmux',
    args: ['send-keys', '-t', '%3', '-l', '--', 'hi there'],
    timeout: 3000,
  });
  assert.deepEqual(calls[1], {
    bin: 'tmux',
    args: ['send-keys', '-t', '%3', 'Enter'],
    timeout: 3000,
  });
});

test('5. tmux rejects invalid pane id (foo;rm) with bad_id', async () => {
  let spawned = false;
  const adapter = createTmux({
    platform: 'darwin',
    execFileFn() {
      spawned = true;
    },
  });

  await assert.rejects(
    () => adapter.send('foo;rm', 'hello'),
    (err) => err.code === 'bad_id' && err.status === 400
  );
  await assert.rejects(
    () => adapter.read('foo;rm'),
    (err) => err.code === 'bad_id' && err.status === 400
  );
  assert.equal(spawned, false);
});

test('6. tmux list() returns [] and carrierOnly === true', async () => {
  const adapter = createTmux({ platform: 'darwin' });
  assert.equal(adapter.carrierOnly, true);
  assert.deepEqual(await adapter.list(), []);
});

test('7. cmux send is one submitted paste, so line breaks and leading dashes stay text', async () => {
  const calls = [];
  const adapter = createCmux({
    platform: 'darwin',
    env: { CS_CMUX: '/usr/local/bin/cmux' },
    execFileFn(bin, args, opts, cb) {
      calls.push({ bin, args, timeout: opts.timeout });
      cb(null, '', '');
    },
  });

  await adapter.send('panel-1:2_a', '--help\nplease');
  assert.deepEqual(calls, [{
    bin: '/usr/local/bin/cmux',
    args: ['paste', '--surface', 'panel-1:2_a', '--submit', '--', '--help\nplease'],
    timeout: 5000,
  }]);
});

const PANEL = (n) => `B02164D5-706E-4F7C-9B99-0F06B0E47B5${n}`;
function fakePs(table, envs) {
  return (bin, args, _opts, cb) => {
    if (bin !== '/bin/ps') return cb(null, '', '');
    if (args[0] === '-axo') return cb(null, table.join('\n'));
    const pids = args.at(-1).split(',');
    cb(null, pids.map((pid) => `${pid} ${envs[pid] || 'claude'}`).join('\n'));
  };
}

test('7b. findPanels trusts only a foreground process that cmux itself hosts', async () => {
  const table = [
    '1 0 Ss /sbin/launchd', '10 1 S /Applications/cmux.app/Contents/MacOS/cmux', '11 10 Ss /usr/bin/login', '12 11 S -/bin/zsh',
    '20 12 S+ claude', // in cmux
    '21 12 S claude', // in cmux, in the background
    '30 1 S herdr-core', '31 30 S+ claude', // left cmux, still carries its variable
    '40 12 S+ claude', '41 12 S+ claude', // two in one panel
    '50 12 S+ claude',
  ];
  const at = (n) => `claude PATH=/bin CMUX_PANEL_ID=${PANEL(n)} HOME=/me`;
  const envs = { 20: at(0), 21: at(1), 31: at(2), 40: at(3), 41: at(3), 50: `claude CMUX_PANEL_ID=${PANEL(9)} is text ${at(4)}` };
  const found = await findPanels([20, 21, 31, 40, 41, 50, 99], { execFileFn: fakePs(table, envs) });
  assert.deepEqual([...found], [[20, PANEL(0)], [50, PANEL(4)]]);
});

test('7c. cmux sends nothing once the agent has left its panel', async () => {
  const pasted = [];
  let table = ['10 1 S /Applications/cmux.app/Contents/MacOS/cmux', '20 10 S+ claude'];
  const adapter = createCmux({
    platform: 'darwin',
    env: {},
    execFileFn(bin, args, opts, cb) {
      if (args[0] === 'paste') pasted.push(args.at(-1));
      fakePs(table, { 20: `claude CMUX_PANEL_ID=${PANEL(0)}` })(bin, args, opts, cb);
    },
  });
  await adapter.send(PANEL(0), 'hello', { pid: 20 });
  table = [table[0], '21 10 S+ -/bin/zsh'];
  await assert.rejects(() => adapter.send(PANEL(0), 'rm -rf x', { pid: 20 }), (err) => err.code === 'agent_left' && err.status === 409);
  assert.deepEqual(pasted, ['hello']);
});

test('8. cmux passes CMUX_SOCKET_PASSWORD and CMUX_SOCKET_PATH from config/env', async () => {
  const envs = [];
  const adapter = createCmux({
    platform: 'darwin',
    env: { PATH: '/usr/bin', CMUX_SOCKET_PATH: '/tmp/cmux.sock' },
    config: { cmuxPassword: 'secret-pw' },
    execFileFn(_bin, _args, opts, cb) {
      envs.push(opts.env);
      cb(null, '', '');
    },
  });

  await adapter.send('p1', 'ok');
  assert.equal(envs.length, 1);
  assert.equal(envs[0].CMUX_SOCKET_PASSWORD, 'secret-pw');
  assert.equal(envs[0].CMUX_SOCKET_PATH, '/tmp/cmux.sock');
});

test('9. cmux maps dialog/draft refusal stderr to 409 dialog_open', async () => {
  const adapter = createCmux({
    platform: 'darwin',
    execFileFn(_bin, _args, _opts, cb) {
      const err = new Error('exit 1');
      cb(err, '', 'refused: panel has an open dialog (pass --force)');
    },
  });

  await assert.rejects(
    () => adapter.send('panel-9', 'hello'),
    (err) => err.code === 'dialog_open' && err.status === 409
  );
});

test('10. cmux rejects bad panel id with bad_id', async () => {
  let spawned = false;
  const adapter = createCmux({
    platform: 'darwin',
    execFileFn() {
      spawned = true;
    },
  });

  await assert.rejects(
    () => adapter.send('bad/panel;id', 'hello'),
    (err) => err.code === 'bad_id' && err.status === 400
  );
  assert.equal(spawned, false);
});

test('11. win32: tmux send rejects unsupported without spawning', async () => {
  let spawned = false;
  const adapter = createTmux({
    platform: 'win32',
    execFileFn() {
      spawned = true;
    },
  });

  await assert.rejects(
    () => adapter.send('%3', 'hello'),
    (err) => err.code === 'unsupported' && err.status === 409
  );
  assert.equal(spawned, false);
});

test('12. win32: cmux send rejects unsupported without spawning', async () => {
  let spawned = false;
  const adapter = createCmux({
    platform: 'win32',
    execFileFn() {
      spawned = true;
    },
  });

  await assert.rejects(
    () => adapter.send('panel-1', 'hello'),
    (err) => err.code === 'unsupported' && err.status === 409
  );
  assert.equal(spawned, false);
});
