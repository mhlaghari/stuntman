'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MAIN_PATH = path.resolve(__dirname, '..', 'src', 'node', 'main.js');
const HOOK_PATH = path.resolve(__dirname, '..', 'hooks', 'callsheet-hook.js');
const LISTEN_RE = /^callsheet listening 127\.0\.0\.1:(\d+) node=(\S+)$/m;

function makeTempDir(t, prefix = 'cs-hk-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function killChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const force = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 1500);
    force.unref();
    child.once('exit', () => { clearTimeout(force); resolve(); });
    try { child.kill('SIGTERM'); } catch { resolve(); }
  });
}

function spawnServe(t, csHome, extraEnv = {}) {
  const child = spawn(process.execPath, [MAIN_PATH, 'serve'], {
    env: { ...process.env, CS_HOME: csHome, CS_ADAPTERS: 'hooks,fake', CS_PORT: '0', CS_HOLD_MS: '4000', CS_QUIET: '1', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => killChild(child));
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`serve timeout; stdout=${stdout} stderr=${stderr}`)), 10000);
    timer.unref();
    const onData = (chunk) => {
      stdout += chunk.toString('utf8');
      const m = LISTEN_RE.exec(stdout);
      if (m) {
        clearTimeout(timer);
        child.stdout.off('data', onData);
        resolve({ child, port: Number(m[1]), node: m[2], stop: () => killChild(child) });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`serve exited (${code}); ${stderr}`)); });
  });
}

function runCli(csHome, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MAIN_PATH, ...args], {
      env: { ...process.env, CS_HOME: csHome, CS_QUIET: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
    child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function spawnHook(t, csHome, payload, extraEnv = {}) {
  const child = spawn(process.execPath, [HOOK_PATH, 'claude'], {
    env: { ...process.env, CS_HOME: csHome, CS_QUIET: '1', ...extraEnv },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => killChild(child));
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
  child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  child.stdin.end(JSON.stringify(payload));
  return { child, done };
}

async function api(port, urlPath, { method = 'GET', token, body } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const init = { method, headers };
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, init);
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function pairPhone(csHome, port) {
  const pairRes = await runCli(csHome, ['pair']);
  assert.equal(pairRes.code, 0, pairRes.stderr);
  const code = pairRes.stdout.trim().split(/\s+/)[0];
  const claim = await api(port, '/v1/pair/claim', { method: 'POST', body: { code, name: 'phone', returnToken: true } });
  assert.equal(claim.status, 200);
  return claim.json.token;
}

async function waitForSession(port, token, sessionId, pred, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await api(port, '/v1/sessions', { token });
    if (res.status === 200 && res.json && Array.isArray(res.json.sessions)) {
      const s = res.json.sessions.find((x) => x.id.endsWith(`~hooks~${sessionId}`));
      if (s && pred(s)) return s;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`timed out waiting for session ${sessionId}`);
}

test('SessionStart creates live session visible to phone and persists across restart', async (t) => {
  const home = makeTempDir(t);
  const srv1 = await spawnServe(t, home, { CS_NAME: 'hk-node' });
  const token = await pairPhone(home, srv1.port);

  const hk = await spawnHook(t, home, {
    session_id: 'hk-1',
    hook_event_name: 'SessionStart',
    cwd: '/tmp/proj-hk',
  }).done;
  assert.equal(hk.code, 0);
  assert.equal(hk.stdout, '');

  const found1 = await waitForSession(srv1.port, token, 'hk-1', () => true);
  assert.equal(found1.state, 'idle');

  await srv1.stop();
  const srv2 = await spawnServe(t, home, { CS_NAME: 'hk-node' });
  const found2 = await waitForSession(srv2.port, token, 'hk-1', () => true);
  assert.equal(found2.id, found1.id);
});

test('Away ON: PermissionRequest holds 400-char command and allow prints exact hookSpecificOutput', async (t) => {
  const home = makeTempDir(t);
  const srv = await spawnServe(t, home, { CS_NAME: 'hk-allow' });
  const token = await pairPhone(home, srv.port);
  assert.equal((await runCli(home, ['away', 'on'])).code, 0);

  const cmd = 'echo ' + 'a'.repeat(395);
  assert.equal(cmd.length, 400);
  const { done } = spawnHook(t, home, {
    session_id: 'hk-2',
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_use_id: 'tu-allow',
    tool_input: { command: cmd },
    cwd: '/tmp/proj-hk',
  });

  const sess = await waitForSession(srv.port, token, 'hk-2', (s) => s.caps.approve === true);
  assert.equal(sess.needs.fullCommand, cmd);
  assert.equal(sess.needs.fullCommand.length, 400);

  const app = await api(srv.port, `/v1/sessions/${encodeURIComponent(sess.id)}/approve`, {
    method: 'POST',
    token,
    body: { requestId: sess.needs.requestId, decision: 'allow' },
  });
  assert.equal(app.status, 200);

  const res = await done;
  assert.equal(res.code, 0);
  assert.deepEqual(JSON.parse(res.stdout), {
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
  });
});

test('Away ON: phone deny prints exact deny hookSpecificOutput JSON and exits 0', async (t) => {
  const home = makeTempDir(t);
  const srv = await spawnServe(t, home, { CS_NAME: 'hk-deny' });
  const token = await pairPhone(home, srv.port);
  assert.equal((await runCli(home, ['away', 'on'])).code, 0);

  const { done } = spawnHook(t, home, {
    session_id: 'hk-3',
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_use_id: 'tu-deny',
    tool_input: { command: 'rm -rf /tmp/test' },
  });

  const sess = await waitForSession(srv.port, token, 'hk-3', (s) => s.caps.approve === true);
  const app = await api(srv.port, `/v1/sessions/${encodeURIComponent(sess.id)}/approve`, {
    method: 'POST',
    token,
    body: { requestId: sess.needs.requestId, decision: 'deny' },
  });
  assert.equal(app.status, 200);

  const res = await done;
  assert.equal(res.code, 0);
  assert.deepEqual(JSON.parse(res.stdout), {
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: { behavior: 'deny', message: 'Denied from Callsheet' },
    },
  });
});

test('Away OFF: PermissionRequest exits within 2s with empty stdout and approve returns 409 stale', async (t) => {
  const home = makeTempDir(t);
  const srv = await spawnServe(t, home, { CS_NAME: 'hk-off' });
  const token = await pairPhone(home, srv.port);
  assert.equal((await runCli(home, ['away', 'off'])).code, 0);

  const t0 = Date.now();
  const res = await spawnHook(t, home, {
    session_id: 'hk-4',
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_use_id: 'tu-off',
    tool_input: { command: 'ls' },
  }).done;
  assert.equal(res.code, 0);
  assert.equal(res.stdout, '');
  assert.ok(Date.now() - t0 < 2000);

  const sess = await waitForSession(srv.port, token, 'hk-4', () => true);
  const app = await api(srv.port, `/v1/sessions/${encodeURIComponent(sess.id)}/approve`, {
    method: 'POST',
    token,
    body: { requestId: 'tu-off', decision: 'allow' },
  });
  assert.equal(app.status, 409);
  assert.ok(app.json.error === 'stale' || app.json.error === 'unsupported');
});

test('AskUserQuestion exits immediately with empty stdout even when Away is ON', async (t) => {
  const home = makeTempDir(t);
  await spawnServe(t, home, { CS_NAME: 'hk-ask' });
  assert.equal((await runCli(home, ['away', 'on'])).code, 0);

  const t0 = Date.now();
  const res = await spawnHook(t, home, {
    session_id: 'hk-5',
    hook_event_name: 'PermissionRequest',
    tool_name: 'AskUserQuestion',
    tool_use_id: 'tu-ask',
    tool_input: { question: 'Continue?' },
  }).done;
  assert.equal(res.code, 0);
  assert.equal(res.stdout, '');
  assert.ok(Date.now() - t0 < 2000);
});

test('killing held hook child mid-hold cancels server hold promptly and clears caps.approve', async (t) => {
  const home = makeTempDir(t);
  const srv = await spawnServe(t, home, { CS_NAME: 'hk-kill' });
  const token = await pairPhone(home, srv.port);
  assert.equal((await runCli(home, ['away', 'on'])).code, 0);

  const { child, done } = spawnHook(t, home, {
    session_id: 'hk-6',
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_use_id: 'tu-kill',
    tool_input: { command: 'sleep 10' },
  });

  await waitForSession(srv.port, token, 'hk-6', (s) => s.caps.approve === true);
  child.kill('SIGTERM');
  await done;

  const cleared = await waitForSession(srv.port, token, 'hk-6', (s) => s.caps.approve === false, 2000);
  assert.equal(cleared.caps.approve, false);
});

test('POST /v1/hook with device token returns 403 and idle_prompt does not mark needs_you', async (t) => {
  const home = makeTempDir(t);
  const srv = await spawnServe(t, home, { CS_NAME: 'hk-sec' });
  const token = await pairPhone(home, srv.port);

  const badHook = await api(srv.port, '/v1/hook', {
    method: 'POST',
    token,
    body: { payload: { session_id: 'hk-7', hook_event_name: 'SessionStart' } },
  });
  assert.equal(badHook.status, 403);

  await spawnHook(t, home, { session_id: 'hk-7', hook_event_name: 'SessionStart' }).done;
  await spawnHook(t, home, {
    session_id: 'hk-7',
    hook_event_name: 'Notification',
    notification_type: 'idle_prompt',
    message: 'Waiting for input',
  }).done;

  const sess = await waitForSession(srv.port, token, 'hk-7', () => true);
  assert.notEqual(sess.state, 'needs_you');
  assert.equal(sess.state, 'idle');
});
