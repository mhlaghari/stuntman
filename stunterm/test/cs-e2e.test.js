'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MAIN_PATH = path.resolve(__dirname, '..', 'src', 'node', 'main.js');
const LISTEN_RE = /^callsheet listening 127\.0\.0\.1:(\d+) node=(\S+)$/m;

function makeTempDir(t, prefix = 'cs-e2e-') {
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
    env: { ...process.env, CS_HOME: csHome, CS_FAKE: '1', CS_PORT: '0', CS_QUIET: '1', ...extraEnv },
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

async function api(port, urlPath, { method = 'GET', token, body, headers: extraHeaders } = {}) {
  const headers = { Accept: 'application/json', ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, text, json };
}

async function pairNode(csHome, port, name, role = 'device') {
  const args = role === 'peer' ? ['pair', '--peer'] : ['pair'];
  const pairRes = await runCli(csHome, args);
  assert.equal(pairRes.code, 0, pairRes.stderr);
  const code = pairRes.stdout.trim().split(/\s+/)[0];
  if (role === 'peer') return code;
  const claim = await api(port, '/v1/pair/claim', {
    method: 'POST',
    body: { code, name, returnToken: true },
  });
  assert.equal(claim.status, 200);
  return { code, deviceId: claim.json.deviceId, token: claim.json.token };
}

async function setupMesh(t) {
  const macHome = makeTempDir(t, 'cs-mac-');
  const pcHome = makeTempDir(t, 'cs-pc-');
  const mac = await spawnServe(t, macHome, { CS_NAME: 'mac' });
  const pc = await spawnServe(t, pcHome, { CS_NAME: 'pc' });

  const codeForPc = await pairNode(macHome, mac.port, 'pc', 'peer');
  const linkPc = await runCli(pcHome, ['peer', 'add', 'mac', `http://127.0.0.1:${mac.port}`, codeForPc]);
  assert.equal(linkPc.code, 0, linkPc.stderr);

  const codeForMac = await pairNode(pcHome, pc.port, 'mac', 'peer');
  const linkMac = await runCli(macHome, ['peer', 'add', 'pc', `http://127.0.0.1:${pc.port}`, codeForMac]);
  assert.equal(linkMac.code, 0, linkMac.stderr);

  const iphone = await pairNode(pcHome, pc.port, 'iPhone', 'device');
  const macLocal = fs.readFileSync(path.join(macHome, 'local.token'), 'utf8').trim();
  const pcLocal = fs.readFileSync(path.join(pcHome, 'local.token'), 'utf8').trim();
  return { macHome, pcHome, mac, pc, iphone, macLocal, pcLocal };
}

test('scope=all /v1/sessions returns all 10 sessions with nodes including away', async (t) => {
  const { pc, iphone } = await setupMesh(t);
  const res = await api(pc.port, '/v1/sessions?scope=all', { token: iphone.token });
  assert.equal(res.status, 200);
  assert.equal(res.json.sessions.length, 10);
  assert.equal(res.json.sessions.filter((s) => s.node === 'mac').length, 5);
  assert.equal(res.json.sessions.filter((s) => s.node === 'pc').length, 5);
  const nodes = new Map(res.json.nodes.map((n) => [n.name, n]));
  assert.equal(typeof nodes.get('mac')?.away, 'boolean');
  assert.equal(typeof nodes.get('pc')?.away, 'boolean');
});

test('remote approve on mac f2 preserves >260-char fullCommand and writes audit.jsonl', async (t) => {
  const { macHome, mac, pc, iphone, macLocal } = await setupMesh(t);
  const before = await api(pc.port, '/v1/sessions?scope=all', { token: iphone.token });
  const f2 = before.json.sessions.find((s) => s.id === 'mac~fake~f2');
  assert.ok(f2);
  assert.ok(f2.needs.fullCommand.length > 260);

  const approve = await api(pc.port, '/v1/sessions/mac~fake~f2/approve', {
    method: 'POST',
    token: iphone.token,
    body: { requestId: f2.needs.requestId, decision: 'allow' },
  });
  assert.equal(approve.status, 200);
  assert.deepEqual(approve.json, { ok: true });

  const after = await api(mac.port, '/v1/sessions', { token: macLocal });
  const macF2 = after.json.sessions.find((s) => s.id === 'mac~fake~f2');
  assert.equal(macF2.state, 'working');

  const auditLines = fs.readFileSync(path.join(macHome, 'audit.jsonl'), 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((l) => JSON.parse(l));
  assert.ok(auditLines.some((e) => e.event === 'session.approve' && e.decision === 'allow' && e.id.includes('f2')));
});

test('remote send to mac f1 through pc echoes message back', async (t) => {
  const { pc, iphone } = await setupMesh(t);
  const sent = await api(pc.port, '/v1/sessions/mac~fake~f1/send', {
    method: 'POST',
    token: iphone.token,
    body: { text: 'ping mac from iphone' },
  });
  assert.equal(sent.status, 200);
  assert.deepEqual(sent.json, { ok: true });

  const msgs = await api(pc.port, '/v1/sessions/mac~fake~f1/messages', { token: iphone.token });
  assert.equal(msgs.status, 200);
  const last = msgs.json.messages[msgs.json.messages.length - 1];
  assert.equal(last.text, 'echo: ping mac from iphone');
});

test('project added on mac appears in iPhone /v1/projects?scope=all on pc', async (t) => {
  const { mac, pc, iphone, macLocal } = await setupMesh(t);
  const projDir = makeTempDir(t, 'cs-proj-');
  const added = await api(mac.port, '/v1/projects', {
    method: 'POST',
    token: macLocal,
    body: { path: projDir },
  });
  assert.equal(added.status, 201);

  const list = await api(pc.port, '/v1/projects?scope=all', { token: iphone.token });
  assert.equal(list.status, 200);
  assert.ok(list.json.projects.some((p) => p.root === projDir && p.node === 'mac'));
});

test('token, peers, and project persist across full restart of both nodes', async (t) => {
  const { macHome, pcHome, mac, pc, iphone, macLocal } = await setupMesh(t);
  const projDir = makeTempDir(t, 'cs-persist-');
  const added = await api(mac.port, '/v1/projects', {
    method: 'POST',
    token: macLocal,
    body: { path: projDir },
  });
  assert.equal(added.status, 201);

  const macPort = mac.port;
  const pcPort = pc.port;
  await mac.stop();
  await pc.stop();

  await spawnServe(t, macHome, { CS_NAME: 'mac', CS_PORT: String(macPort) });
  const pc2 = await spawnServe(t, pcHome, { CS_NAME: 'pc', CS_PORT: String(pcPort) });

  const sess = await api(pc2.port, '/v1/sessions?scope=all', { token: iphone.token });
  assert.equal(sess.status, 200);
  assert.equal(sess.json.sessions.length, 10);

  const projs = await api(pc2.port, '/v1/projects?scope=all', { token: iphone.token });
  assert.equal(projs.status, 200);
  assert.ok(projs.json.projects.some((p) => p.root === projDir && p.node === 'mac'));
});

test('auth enforcement: missing token returns 401 and revoked device returns 401', async (t) => {
  const home = makeTempDir(t, 'cs-auth-');
  const srv = await spawnServe(t, home, { CS_NAME: 'auth' });
  const dev = await pairNode(home, srv.port, 'iPhone', 'device');

  for (const p of ['/v1/sessions', '/v1/projects', '/v1/events']) {
    const res = await api(srv.port, p);
    assert.equal(res.status, 401, p);
  }

  const rev = await runCli(home, ['revoke', dev.deviceId]);
  assert.equal(rev.code, 0, rev.stderr);
  const after = await api(srv.port, '/v1/sessions', { token: dev.token });
  assert.equal(after.status, 401);
});

test('pairing lockout: 5 wrong codes kill live code so 6th right code gets 403', async (t) => {
  const home = makeTempDir(t, 'cs-lock-');
  const srv = await spawnServe(t, home, { CS_NAME: 'lock' });
  const pairRes = await runCli(home, ['pair']);
  assert.equal(pairRes.code, 0, pairRes.stderr);
  const code = pairRes.stdout.trim().split(/\s+/)[0];

  for (let i = 0; i < 5; i += 1) {
    const bad = await api(srv.port, '/v1/pair/claim', {
      method: 'POST',
      body: { code: 'WRONG123', name: 'bad' },
    });
    assert.equal(bad.status, 403);
  }

  const sixth = await api(srv.port, '/v1/pair/claim', {
    method: 'POST',
    body: { code, name: 'iPhone', returnToken: true },
  });
  assert.equal(sixth.status, 403);
});

test('security lockdown: device POST /v1/sessions 403 and forwarded https loopback_only 403', async (t) => {
  const home = makeTempDir(t, 'cs-sec-');
  const srv = await spawnServe(t, home, { CS_NAME: 'sec' });
  const dev = await pairNode(home, srv.port, 'iPhone', 'device');
  const localToken = fs.readFileSync(path.join(home, 'local.token'), 'utf8').trim();
  const hookToken = fs.readFileSync(path.join(home, 'hook.token'), 'utf8').trim();

  const createSess = await api(srv.port, '/v1/sessions', {
    method: 'POST',
    token: dev.token,
    body: { cwd: '/tmp', vendor: 'claude' },
  });
  assert.equal(createSess.status, 403);

  const pairFwd = await api(srv.port, '/v1/pair/start', {
    method: 'POST',
    token: localToken,
    headers: { 'X-Forwarded-Proto': 'https' },
    body: { role: 'device' },
  });
  assert.equal(pairFwd.status, 403);
  assert.equal(pairFwd.json.error, 'loopback_only');

  const hookFwd = await api(srv.port, '/v1/hook', {
    method: 'POST',
    token: hookToken,
    headers: { 'X-Forwarded-Proto': 'https' },
    body: { payload: { session_id: 'x' } },
  });
  assert.equal(hookFwd.status, 403);
  assert.equal(hookFwd.json.error, 'loopback_only');
});

test('inspect endpoints /v1/docs, /v1/telemetry?scope=all, /v1/search?q=&scope=all return 200 JSON', async (t) => {
  const { pc, iphone } = await setupMesh(t);

  const docs = await api(pc.port, '/v1/docs', { token: iphone.token });
  assert.equal(docs.status, 200);
  assert.ok(Array.isArray(docs.json.docs));

  const tel = await api(pc.port, '/v1/telemetry?scope=all', { token: iphone.token });
  assert.equal(tel.status, 200);
  assert.ok(tel.json.telemetry && tel.json.telemetry.mac && tel.json.telemetry.pc);

  const search = await api(pc.port, '/v1/search?q=&scope=all', { token: iphone.token });
  assert.equal(search.status, 200);
  assert.ok(Array.isArray(search.json.items));
});

test('static Arcade Pop web UI at / returns 200 HTML with #cs-composer and strict CSP', async (t) => {
  const home = makeTempDir(t, 'cs-web-');
  const srv = await spawnServe(t, home, { CS_NAME: 'web' });
  const res = await api(srv.port, '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/html/);
  assert.match(res.text, /id="cs-composer"/);
  assert.match(res.text, /Content-Security-Policy/i);
  assert.match(res.text, /default-src 'none'/);
});
