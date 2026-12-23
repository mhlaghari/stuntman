'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');

const { openStore, stateDir } = require('../src/node/store');
const { createAuth } = require('../src/node/auth');
const { createServer } = require('../src/node/server');
const { create: createHooks, INTERACTIVE_FALLTHROUGH_TOOLS } = require('../src/node/adapters/hooks');
const { routes: hookRoutes } = require('../src/node/routes/hook');

const HOOK_SCRIPT = path.resolve(__dirname, '../hooks/callsheet-hook.js');

function makeTempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-hooks-test-'));
  return { dir, store: openStore(dir), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function runHook({ env = {}, stdin = '', args = [] } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK_SCRIPT, ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
    child.stdin.end(stdin);
  });
}

async function startStubServer(handler) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, close: () => new Promise((r) => server.close(r)) };
}

test('1. callsheet-hook.js reads raw hook.token, sends bearer + carrier, trims >32K tool_response, prints allow', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  tmp.store.writeText('hook.token', 'raw-tok-123');
  let seenAuth = '';
  let seenBody = null;
  const srv = await startStubServer((req, rawBody, res) => {
    seenAuth = req.headers.authorization || '';
    seenBody = JSON.parse(rawBody);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ decision: 'allow' }));
  });
  t.after(srv.close);
  tmp.store.write('node.json', { port: srv.port });

  const bigInput = 'x'.repeat(40000);
  const res = await runHook({
    env: { CS_HOME: tmp.dir, HC_TERMINAL_ID: '', CMUX_PANEL_ID: 'cmux-7', TMUX_PANE: '%3' },
    args: ['claude'],
    stdin: JSON.stringify({
      session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'Bash',
      tool_input: { command: bigInput }, tool_response: 'y'.repeat(40000),
    }),
  });
  assert.equal(res.code, 0);
  assert.equal(res.stderr, '');
  assert.equal(seenAuth, 'Bearer raw-tok-123');
  assert.equal(seenBody.vendor, 'claude');
  assert.deepEqual(seenBody.carrier, { hc: '', cmux: 'cmux-7', tmux: '%3' });
  assert.equal(seenBody.payload.tool_input.command, bigInput);
  assert.equal(seenBody.payload.tool_response, '[trimmed]');
  assert.deepEqual(JSON.parse(res.stdout), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
});

test('2. callsheet-hook.js prints deny JSON and prints nothing on null or non-permission event', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  tmp.store.writeText('hook.token', 'tok-2');
  let nextDecision = 'deny';
  const srv = await startStubServer((_req, _b, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ decision: nextDecision }));
  });
  t.after(srv.close);
  tmp.store.write('node.json', { port: srv.port });

  const rDeny = await runHook({ env: { CS_HOME: tmp.dir }, stdin: JSON.stringify({ session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'Bash' }) });
  assert.equal(rDeny.code, 0);
  assert.equal(rDeny.stderr, '');
  assert.deepEqual(JSON.parse(rDeny.stdout), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'Denied from Callsheet' } } });

  nextDecision = null;
  const rNull = await runHook({ env: { CS_HOME: tmp.dir }, stdin: JSON.stringify({ session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'Bash' }) });
  assert.deepEqual([rNull.code, rNull.stdout, rNull.stderr], [0, '', '']);

  nextDecision = 'allow';
  const rStop = await runHook({ env: { CS_HOME: tmp.dir }, stdin: JSON.stringify({ session_id: 's1', hook_event_name: 'Stop' }) });
  assert.deepEqual([rStop.code, rStop.stdout, rStop.stderr], [0, '', '']);
});

test('3. callsheet-hook.js exits 0 silently when server is down, config missing, or stdin is bad JSON', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  const missing = await runHook({ env: { CS_HOME: tmp.dir }, stdin: '{"session_id":"s1"}' });
  assert.deepEqual([missing.code, missing.stdout, missing.stderr], [0, '', '']);

  const srv = await startStubServer((_req, _b, res) => res.end('{}'));
  const deadPort = srv.port;
  await srv.close();
  tmp.store.writeText('hook.token', 'tok-3');
  tmp.store.write('node.json', { port: deadPort });

  const down = await runHook({ env: { CS_HOME: tmp.dir }, stdin: JSON.stringify({ session_id: 's1', hook_event_name: 'Stop' }) });
  assert.deepEqual([down.code, down.stdout, down.stderr], [0, '', '']);

  const badJson = await runHook({ env: { CS_HOME: tmp.dir }, stdin: '{not-json' });
  assert.deepEqual([badJson.code, badJson.stdout, badJson.stderr], [0, '', '']);
});

test('4. hooks.js: SessionStart -> idle, UserPromptSubmit -> working, Stop -> idle with last_assistant_message', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  const hooks = createHooks({ store: tmp.store });

  await hooks.intake({ vendor: 'claude', payload: { session_id: 's1', hook_event_name: 'SessionStart', cwd: '/repo/app' } });
  assert.equal((await hooks.list())[0].state, 'idle');
  await hooks.intake({ payload: { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: 'run tests' } });
  assert.equal((await hooks.list())[0].state, 'working');
  await hooks.intake({ payload: { session_id: 's1', hook_event_name: 'Stop', last_assistant_message: 'All tests passed.' } });
  assert.equal((await hooks.list())[0].state, 'idle');
  const readRes = await hooks.read('s1');
  assert.deepEqual(readRes.messages.map((m) => [m.role, m.text]), [['user', 'run tests'], ['assistant', 'All tests passed.']]);
});

test('5. Away OFF: PermissionRequest resolves { decision: null } immediately and caps.approve is false', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  const hooks = createHooks({ store: tmp.store });
  assert.equal(hooks.away(), false);

  const res = await hooks.intake({ payload: { session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls -la' } } });
  assert.deepEqual(res, { decision: null });
  const [s] = await hooks.list();
  assert.equal(s.state, 'needs_you');
  assert.equal(s.caps.approve, false);
});

test('6. Away ON: PermissionRequest holds, keeps 500-char fullCommand intact, approve allow -> working', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  const hooks = createHooks({ store: tmp.store, env: { CS_HOLD_MS: '5000' } });
  hooks.setAway(true);

  const longCmd = 'echo ' + 'a'.repeat(495);
  assert.equal(longCmd.length, 500);
  const pending = hooks.intake({
    payload: { session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_use_id: 'req-1', tool_input: { command: longCmd } },
  });
  const [s] = await hooks.list();
  assert.equal(s.state, 'needs_you');
  assert.equal(s.caps.approve, true);
  assert.equal(s.needs.fullCommand, longCmd);

  await hooks.approve('s1', 'req-1', 'allow');
  assert.deepEqual(await pending, { decision: 'allow' });
  const [after] = await hooks.list();
  assert.equal(after.state, 'working');
  assert.equal(after.needs, null);
  assert.equal(after.caps.approve, false);
});

test('7. Away ON: approve deny resolves { decision: deny } and moves session to idle', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  const hooks = createHooks({ store: tmp.store, env: { CS_HOLD_MS: '5000' } });
  hooks.setAway(true);

  const pending = hooks.intake({ payload: { session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_use_id: 'req-2' } });
  await hooks.approve('s1', 'req-2', 'deny');
  assert.deepEqual(await pending, { decision: 'deny' });
  const [after] = await hooks.list();
  assert.equal(after.state, 'idle');
  assert.equal(after.needs, null);
});

test('8. Away ON: hold times out after CS_HOLD_MS=120 to { decision: null }', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  const hooks = createHooks({ store: tmp.store, env: { CS_HOLD_MS: '120' } });
  hooks.setAway(true);

  const t0 = Date.now();
  const res = await hooks.intake({ payload: { session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_use_id: 'req-to' } });
  assert.deepEqual(res, { decision: null });
  assert.ok(Date.now() - t0 >= 90);
  assert.equal((await hooks.list())[0].caps.approve, false);
});

test('9. approve without active hold throws 409 stale', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  const hooks = createHooks({ store: tmp.store });
  await assert.rejects(() => hooks.approve('s1', 'missing', 'allow'), (e) => e.code === 'stale' && e.status === 409);
});

test('10. Notification idle_prompt is IGNORED (stays idle, NOT needs_you)', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  const hooks = createHooks({ store: tmp.store });
  await hooks.intake({ payload: { session_id: 's1', hook_event_name: 'SessionStart' } });
  await hooks.intake({ payload: { session_id: 's1', hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Waiting' } });
  const [s] = await hooks.list();
  assert.equal(s.state, 'idle');
  assert.equal(s.needs, null);
});

test('11. Notification elicitation_dialog sets needs_you', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  const hooks = createHooks({ store: tmp.store });
  await hooks.intake({ payload: { session_id: 's1', hook_event_name: 'Notification', notification_type: 'elicitation_dialog', message: 'Pick option' } });
  const [s] = await hooks.list();
  assert.equal(s.state, 'needs_you');
  assert.equal(s.needs.kind, 'input');
  assert.equal(s.needs.summary, 'Pick option');
});

test('12. Subagent PreToolUse with agent_id does NOT clear parent needs_you', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  const hooks = createHooks({ store: tmp.store, env: { CS_HOLD_MS: '5000' } });
  hooks.setAway(true);

  const pending = hooks.intake({ payload: { session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_use_id: 'req-parent' } });
  await hooks.intake({ payload: { session_id: 's1', hook_event_name: 'PreToolUse', agent_id: 'sub-1', tool_name: 'Read' } });
  const [s] = await hooks.list();
  assert.equal(s.state, 'needs_you');
  assert.equal(s.needs.requestId, 'req-parent');
  assert.equal(s.caps.approve, true);
  await hooks.approve('s1', 'req-parent', 'allow');
  await pending;
});

test('13. AskUserQuestion falls through immediately ({ decision: null }) even when Away is ON', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  const hooks = createHooks({ store: tmp.store, env: { CS_HOLD_MS: '5000' } });
  hooks.setAway(true);
  assert.ok(INTERACTIVE_FALLTHROUGH_TOOLS.has('AskUserQuestion'));

  const res = await hooks.intake({ payload: { session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: { q: 'Pick' } } });
  assert.deepEqual(res, { decision: null });
  const [s] = await hooks.list();
  assert.equal(s.state, 'needs_you');
  assert.equal(s.needs.kind, 'input');
  assert.equal(s.caps.approve, false);
});

test('14. Two concurrent PermissionRequest holds with different requestIds resolve independently', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  const hooks = createHooks({ store: tmp.store, env: { CS_HOLD_MS: '5000' } });
  hooks.setAway(true);

  const p1 = hooks.intake({ payload: { session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_use_id: 'rA' } });
  const p2 = hooks.intake({ payload: { session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_use_id: 'rB' } });
  await hooks.approve('s1', 'rB', 'deny');
  assert.deepEqual(await p2, { decision: 'deny' });
  assert.equal((await hooks.list())[0].caps.approve, true);
  await hooks.approve('s1', 'rA', 'allow');
  assert.deepEqual(await p1, { decision: 'allow' });
  assert.equal((await hooks.list())[0].state, 'working');
});

test('15. Aborting the signal (client disconnect) cancels hold immediately and clears caps.approve', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  const hooks = createHooks({ store: tmp.store, env: { CS_HOLD_MS: '10000' } });
  hooks.setAway(true);

  const ac = new AbortController();
  const pending = hooks.intake({ payload: { session_id: 's1', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_use_id: 'r-abort' } }, { signal: ac.signal });
  assert.equal((await hooks.list())[0].caps.approve, true);
  ac.abort();
  assert.deepEqual(await pending, { decision: null });
  const [after] = await hooks.list();
  assert.equal(after.caps.approve, false);
  assert.equal(after.needs, null);
});

test('16. PUT /v1/away rejects "false" (400 bad_away), rejects device without allowDeviceAway (403), accepts local', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  const auth = createAuth({ store: tmp.store });
  const localTok = auth.localToken();
  const paired = auth.claim(auth.startPairing('device').code, 'phone');
  const hooks = createHooks({ store: tmp.store });
  const config = { allowDeviceAway: false };
  const server = createServer({ ctx: { auth, config, adapters: { hooks } }, routes: hookRoutes });
  const { port } = await server.listen(0);
  t.after(() => server.close());

  const putAway = (tok, body) => fetch(`http://127.0.0.1:${port}/v1/away`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` }, body: JSON.stringify(body),
  });

  const rDev = await putAway(paired.token, { on: true });
  assert.equal(rDev.status, 403);
  assert.equal((await rDev.json()).error, 'forbidden');

  const rBad = await putAway(localTok, { on: 'false' });
  assert.equal(rBad.status, 400);
  assert.equal((await rBad.json()).error, 'bad_away');

  const rLocal = await putAway(localTok, { on: true });
  assert.equal(rLocal.status, 200);
  assert.deepEqual(await rLocal.json(), { away: true });

  config.allowDeviceAway = true;
  const rAllowed = await putAway(paired.token, { on: false });
  assert.equal(rAllowed.status, 200);
  assert.deepEqual(await rAllowed.json(), { away: false });
});

test('17. win32: callsheet-hook.js works with backslash CS_HOME', async (t) => {
  const tmp = makeTempStore();
  t.after(tmp.cleanup);
  assert.equal(stateDir({ env: { CS_HOME: 'C:\\Users\\hamza\\.stuntman\\callsheet' }, platform: 'win32' }), 'C:\\Users\\hamza\\.stuntman\\callsheet');

  const winHome = path.join(tmp.dir, 'win\\state');
  const winStore = openStore(winHome);
  winStore.writeText('hook.token', 'win-tok');
  const srv = await startStubServer((req, _b, res) => {
    assert.equal(req.headers.authorization, 'Bearer win-tok');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ decision: 'allow' }));
  });
  t.after(srv.close);
  winStore.write('node.json', { port: srv.port });

  const res = await runHook({ env: { CS_HOME: winHome }, stdin: JSON.stringify({ session_id: 'w1', hook_event_name: 'PermissionRequest', tool_name: 'Bash' }) });
  assert.equal(res.code, 0);
  assert.equal(res.stderr, '');
  assert.deepEqual(JSON.parse(res.stdout), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
});
