'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { HcClient } = require('../src/main/hc');
const { checkAdapter } = require('../src/node/adapter-contract');
const { create, resolveHcCommand } = require('../src/node/adapters/hc');

async function startFakeAdapter(t, extraEnv = {}, opts = {}) {
  const adapter = create(Object.assign({
    env: Object.assign({}, process.env, { STUNTERM_FAKE: '1' }, extraEnv),
    now: () => 1700000000000,
  }, opts));
  checkAdapter(adapter);
  t.after(() => adapter.stop());
  await adapter.start();
  return adapter;
}

test('1. list() returns t1 (codex, working) and t2 (shell, unknown)', async (t) => {
  const adapter = create({ env: Object.assign({}, process.env, { STUNTERM_FAKE: '1' }), now: () => 1000 });
  assert.deepEqual(await adapter.list(), []);
  t.after(() => adapter.stop());
  await adapter.start();

  const list = await adapter.list();
  assert.equal(list.length, 2);
  const t1 = list.find((s) => s.id === 't1');
  const t2 = list.find((s) => s.id === 't2');
  assert.ok(t1);
  assert.equal(t1.vendor, 'codex');
  assert.equal(t1.state, 'working');
  assert.equal(t1.needs, null);
  assert.equal(t1.pid, 1111);
  assert.deepEqual(t1.caps, { read: true, send: true, approve: false });

  assert.ok(t2);
  assert.equal(t2.vendor, 'shell');
  assert.equal(t2.state, 'unknown');
  assert.equal(t2.needs, null);
  assert.equal(t2.pid, 2222);
  assert.deepEqual(t2.caps, { read: true, send: true, approve: false });
});

test('2. stale status on powershell.exe foreground terminal is ignored (unknown, not needs_you)', async (t) => {
  class MockClient extends EventEmitter {
    start() {
      this.emit('snapshot', [
        {
          address: 'ps1',
          name: 'ps1',
          cwd: 'C:\\Work\\Repo',
          state: 'running',
          foreground: { pid: 4444, name: 'powershell.exe', argv: ['powershell.exe'], cwd: 'C:\\Work\\Repo' },
          status: { state: 'blocked', kind: 'permission', app: 'claude' },
        },
      ]);
    }
    stop() {}
    call() { return Promise.resolve({}); }
  }

  const adapter = create({ HcClientCtor: MockClient, now: () => 2000 });
  t.after(() => adapter.stop());
  await adapter.start();

  const list = await adapter.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'ps1');
  assert.equal(list[0].vendor, 'shell');
  assert.equal(list[0].state, 'unknown');
  assert.equal(list[0].needs, null);
  assert.equal(list[0].caps.send, true);
});

test('3. FAKE_HC_BLOCKED=1 produces needs_you (kind: permission, caps.send: false)', async (t) => {
  const adapter = await startFakeAdapter(t, { FAKE_HC_BLOCKED: '1' });
  const list = await adapter.list();
  const t1 = list.find((s) => s.id === 't1');
  assert.ok(t1);
  assert.equal(t1.state, 'needs_you');
  assert.equal(t1.caps.send, false);
  assert.equal(t1.caps.read, true);
  assert.equal(t1.caps.approve, false);
  assert.deepEqual(t1.needs, {
    kind: 'permission',
    tool: 'codex',
    requestId: '',
    summary: 'needs you: permission',
    fullCommand: null,
    since: 1700000000000,
  });
});

test('4. send() on a blocked terminal rejects 409 blocked_needs_approval without calling terminal.send', async (t) => {
  const calls = [];
  class SpyHcClient extends HcClient {
    call(method, params) {
      calls.push({ method, params });
      return super.call(method, params);
    }
  }
  const adapter = await startFakeAdapter(t, { FAKE_HC_BLOCKED: '1' }, { HcClientCtor: SpyHcClient });
  await assert.rejects(
    () => adapter.send('t1', 'proceed'),
    (err) => err.code === 'blocked_needs_approval' && err.status === 409
  );
  assert.equal(calls.some((c) => c.method === 'terminal.send'), false);
});

test("5. read('t1') returns { messages: [{ role: 'screen', text: 'fake screen t1' }], complete: true }", async (t) => {
  const adapter = await startFakeAdapter(t);
  const res = await adapter.read('t1');
  assert.equal(res.complete, true);
  assert.equal(res.messages.length, 1);
  assert.equal(res.messages[0].role, 'screen');
  assert.equal(res.messages[0].text, 'fake screen t1');
  assert.equal(res.messages[0].ts, 1700000000000);
});

test("6. send('t1', 'hello') succeeds and subsequent read('t1') includes 'hello'", async (t) => {
  const adapter = await startFakeAdapter(t);
  let changes = 0;
  adapter.on('change', () => { changes += 1; });

  await adapter.send('t1', 'hello');
  const res = await adapter.read('t1');
  assert.equal(res.messages[0].text, 'fake screen t1\nhello');
  assert.ok(changes >= 1);
});

test('7. startSession calls terminal.run with argv: [claude] returning { id: t3 } and rejects shell', async (t) => {
  const calls = [];
  class SpyHcClient extends HcClient {
    call(method, params) {
      calls.push({ method, params });
      return super.call(method, params);
    }
  }
  const adapter = await startFakeAdapter(t, {}, { HcClientCtor: SpyHcClient });
  const created = await adapter.startSession({ cwd: '/work/demo', vendor: 'claude' });
  assert.deepEqual(created, { id: 't3' });

  const runCall = calls.find((c) => c.method === 'terminal.run');
  assert.ok(runCall);
  assert.deepEqual(runCall.params.argv, ['claude']);
  assert.equal(runCall.params.cwd, '/work/demo');

  await assert.rejects(
    () => adapter.startSession({ cwd: '/work/demo', vendor: 'shell' }),
    (err) => err.code === 'bad_vendor' && err.status === 400
  );
});

test('8. unknown terminal on read/send rejects 404 not_found; approve rejects 409 unsupported', async (t) => {
  const adapter = await startFakeAdapter(t);
  await assert.rejects(
    () => adapter.read('missing'),
    (err) => err.code === 'not_found' && err.status === 404
  );
  await assert.rejects(
    () => adapter.send('missing', 'hi'),
    (err) => err.code === 'not_found' && err.status === 404
  );
  await assert.rejects(
    () => adapter.approve('t1', 'req-1', 'allow'),
    (err) => err.code === 'unsupported' && err.status === 409
  );
});

test('9. spy on client.call confirms only allowed methods are called (never terminal.attach)', async (t) => {
  const calls = [];
  class SpyHcClient extends HcClient {
    call(method, params) {
      calls.push(method);
      return super.call(method, params);
    }
  }
  const adapter = await startFakeAdapter(t, {}, { HcClientCtor: SpyHcClient });
  await adapter.list();
  await adapter.read('t1');
  await adapter.send('t1', 'ping');
  await adapter.startSession({ cwd: '/work/demo', vendor: 'codex' });

  const allowed = new Set(['events.subscribe', 'terminal.read', 'terminal.send', 'terminal.run']);
  for (const method of calls) {
    assert.ok(allowed.has(method), `unexpected RPC method: ${method}`);
  }
  assert.ok(calls.includes('events.subscribe'));
  assert.ok(calls.includes('terminal.read'));
  assert.ok(calls.includes('terminal.send'));
  assert.ok(calls.includes('terminal.run'));
  assert.equal(calls.includes('terminal.attach'), false);
});

test('10. down event disconnects adapter and clears list()', async (t) => {
  let activeClient = null;
  class MockClient extends EventEmitter {
    start() {
      activeClient = this;
      this.emit('snapshot', [{ address: 't1', name: 't1', state: 'running', foreground: { name: 'codex' }, status: { state: 'working', app: 'codex' } }]);
    }
    stop() {}
    call() { return Promise.resolve({}); }
  }
  const adapter = create({ HcClientCtor: MockClient });
  t.after(() => adapter.stop());
  await adapter.start();
  assert.equal((await adapter.list()).length, 1);

  let changes = 0;
  adapter.on('change', () => { changes += 1; });
  activeClient.emit('down', 'eof');
  assert.equal(changes, 1);
  assert.deepEqual(await adapter.list(), []);
});

test('win32: resolveHcCommand builds backslash path under LOCALAPPDATA', () => {
  const cmd = resolveHcCommand({ LOCALAPPDATA: 'C:\\Users\\hamza\\AppData\\Local' }, 'win32');
  assert.equal(cmd.file, 'C:\\Users\\hamza\\AppData\\Local\\Programs\\herdr-core\\hc.exe');
  assert.deepEqual(cmd.args, ['connect']);

  const override = resolveHcCommand({ STUNTERM_HC: 'D:\\bin\\hc.exe', LOCALAPPDATA: 'C:\\Users\\hamza\\AppData\\Local' }, 'win32');
  assert.equal(override.file, 'D:\\bin\\hc.exe');
});

test('win32: C:\\Work\\Repo cwd passes through terminal.run unchanged', async (t) => {
  const calls = [];
  class SpyHcClient extends HcClient {
    call(method, params) {
      calls.push({ method, params });
      return super.call(method, params);
    }
  }
  const adapter = await startFakeAdapter(t, {}, { HcClientCtor: SpyHcClient, config: { launch: { claude: 'claude.exe' } } });
  const res = await adapter.startSession({ cwd: 'C:\\Work\\Repo', vendor: 'claude' });
  assert.deepEqual(res, { id: 't3' });

  const runCall = calls.find((c) => c.method === 'terminal.run');
  assert.ok(runCall);
  assert.equal(runCall.params.cwd, 'C:\\Work\\Repo');
  assert.deepEqual(runCall.params.argv, ['claude.exe']);
});

test('real adapter resumes Codex through fake herdr with exact argv and folder', async t => {
  const calls = [];
  class Spy extends HcClient {
    call(method, params) {
      if (method === 'terminal.run') calls.push(params);
      return super.call(method, params);
    }
  }
  const hc = await startFakeAdapter(t, {}, { HcClientCtor: Spy });
  const route = require('../src/node/routes/inspect').routes.find(r => r.path === '/v1/sessions/resume');
  const result = await route.handler({
    ctx: { node: 'mac', adapters: { hc } },
    body: { vendor: 'codex', sessionId: 'test-session', cwd: '/work/with spaces' },
  });
  assert.equal(result.json.launched, true);
  assert.equal(result.json.id, 'mac~hc~t3');
  assert.deepEqual(calls[0].argv, ['codex', 'resume', 'test-session']);
  assert.equal(calls[0].cwd, '/work/with spaces');
});

test('handoff prompts stay a single argument in each interactive CLI', async t => {
  const calls = [];
  class Spy extends HcClient {
    call(method, params) {
      if (method === 'terminal.run') calls.push(params);
      return super.call(method, params);
    }
  }
  const hc = await startFakeAdapter(t, {}, { HcClientCtor: Spy });
  const prompt = 'Read the notes in "C:\\Work Folder\\notes.md".';
  for (const [vendor, flags] of [['codex', []], ['claude', []], ['agy', ['--prompt-interactive']], ['opencode', ['--prompt']]]) {
    await hc.startSession({ cwd: 'C:\\Work Folder', vendor, prompt });
    assert.deepEqual(calls.at(-1).argv, [vendor, ...flags, prompt]);
  }
});
