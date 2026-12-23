'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { normalizeNodeName, loadConfig } = require('../src/node/config');
const { openStore } = require('../src/node/store');

const MAIN_PATH = path.resolve(__dirname, '..', 'src', 'node', 'main.js');
const LISTEN_RE = /^callsheet listening 127\.0\.0\.1:(\d+) node=(\S+)$/m;

function makeTempDir(t, prefix = 'cs-main-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function killChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const force = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
    }, 1500);
    force.unref();
    child.once('exit', () => {
      clearTimeout(force);
      resolve();
    });
    try { child.kill('SIGTERM'); } catch { resolve(); }
  });
}

function spawnServe(t, csHome, extraEnv = {}) {
  const child = spawn(process.execPath, [MAIN_PATH, 'serve'], {
    env: {
      ...process.env,
      CS_HOME: csHome,
      CS_FAKE: '1',
      CS_PORT: '0',
      CS_QUIET: '1',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => killChild(child));

  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      reject(new Error(`serve timeout; stdout=${stdout} stderr=${stderr}`));
    }, 10000);
    timer.unref();

    const onData = (chunk) => {
      stdout += chunk.toString('utf8');
      const m = LISTEN_RE.exec(stdout);
      if (m) {
        clearTimeout(timer);
        child.stdout.off('data', onData);
        resolve({
          child,
          port: Number(m[1]),
          node: m[2],
          line: m[0],
          stop: () => killChild(child),
        });
      }
    };

    child.stdout.on('data', onData);
    child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`serve exited early (${code}); stdout=${stdout} stderr=${stderr}`));
    });
  });
}

function runCliProc(csHome, args, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MAIN_PATH, ...args], {
      env: { ...process.env, CS_HOME: csHome, CS_QUIET: '1', ...extraEnv },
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

async function api(port, urlPath, { method = 'GET', token, body } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, init);
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function pairDevice(csHome, port, name = 'phone') {
  const pairRes = await runCliProc(csHome, ['pair']);
  assert.equal(pairRes.code, 0, pairRes.stderr);
  const code = pairRes.stdout.trim().split(/\s+/)[0];
  const claim = await api(port, '/v1/pair/claim', {
    method: 'POST',
    body: { code, name, returnToken: true },
  });
  assert.equal(claim.status, 200);
  return { code, deviceId: claim.json.deviceId, token: claim.json.token };
}

test('serve prints callsheet listening line and /v1/health returns 200', async (t) => {
  const home = makeTempDir(t);
  const srv = await spawnServe(t, home, { CS_NAME: 'node-one' });
  assert.equal(srv.line, `callsheet listening 127.0.0.1:${srv.port} node=node-one`);

  const health = await api(srv.port, '/v1/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.json, { ok: true, node: 'node-one', version: 1 });
});

test('pair -> /v1/pair/claim -> /v1/sessions returns all 5 fake sessions', async (t) => {
  const home = makeTempDir(t);
  const srv = await spawnServe(t, home, { CS_NAME: 'fake-node' });
  const { token } = await pairDevice(home, srv.port);

  const res = await api(srv.port, '/v1/sessions', { token });
  assert.equal(res.status, 200);
  assert.equal(res.json.sessions.length, 5);
  const ids = res.json.sessions.map((s) => s.id.split('~')[2]).sort();
  assert.deepEqual(ids, ['f1', 'f2', 'f3', 'f4', 'f5']);
});

test('unpaired GET /v1/sessions returns 401', async (t) => {
  const home = makeTempDir(t);
  const srv = await spawnServe(t, home);

  const noAuth = await api(srv.port, '/v1/sessions');
  assert.equal(noAuth.status, 401);

  const badAuth = await api(srv.port, '/v1/sessions', { token: 'invalid-token' });
  assert.equal(badAuth.status, 401);
});

test('project and device token persist across node restart', async (t) => {
  const home = makeTempDir(t);
  const projDir = makeTempDir(t, 'cs-proj-');
  const srv1 = await spawnServe(t, home, { CS_NAME: 'persist' });
  const { token } = await pairDevice(home, srv1.port, 'tablet');
  const localToken = fs.readFileSync(path.join(home, 'local.token'), 'utf8').trim();

  const added = await api(srv1.port, '/v1/projects', {
    method: 'POST',
    token: localToken,
    body: { path: projDir },
  });
  assert.equal(added.status, 201);
  await srv1.stop();

  const srv2 = await spawnServe(t, home, { CS_NAME: 'persist' });
  const sess = await api(srv2.port, '/v1/sessions', { token });
  assert.equal(sess.status, 200);

  const projs = await api(srv2.port, '/v1/projects', { token });
  assert.equal(projs.status, 200);
  assert.equal(projs.json.projects.length, 1);
  assert.equal(projs.json.projects[0].root, projDir);
});

test('devices lists paired device and revoke invalidates it', async (t) => {
  const home = makeTempDir(t);
  const srv = await spawnServe(t, home);
  const { deviceId, token } = await pairDevice(home, srv.port, 'pixel');

  const listed = await runCliProc(home, ['devices']);
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, new RegExp(deviceId));
  assert.match(listed.stdout, /pixel/);

  const revoked = await runCliProc(home, ['revoke', deviceId]);
  assert.equal(revoked.code, 0, revoked.stderr);
  assert.equal(revoked.stdout.trim(), `revoked ${deviceId}`);

  const after = await api(srv.port, '/v1/sessions', { token });
  assert.equal(after.status, 401);
});

test('peer add links two running nodes without restarting A and aggregates sessions', async (t) => {
  const homeA = makeTempDir(t, 'cs-a-');
  const homeB = makeTempDir(t, 'cs-b-');
  const nodeA = await spawnServe(t, homeA, { CS_NAME: 'alpha' });
  const nodeB = await spawnServe(t, homeB, { CS_NAME: 'beta' });
  const { token: tokenA } = await pairDevice(homeA, nodeA.port, 'phone-a');

  const peerPair = await runCliProc(homeB, ['pair', '--peer']);
  assert.equal(peerPair.code, 0, peerPair.stderr);
  const peerCode = peerPair.stdout.trim().split(/\s+/)[0];

  const linkRes = await runCliProc(homeA, ['peer', 'add', 'beta', `http://127.0.0.1:${nodeB.port}`, peerCode]);
  assert.equal(linkRes.code, 0, linkRes.stderr);
  assert.equal(linkRes.stdout.trim(), 'linked beta');

  const lsRes = await runCliProc(homeA, ['peer', 'ls']);
  assert.equal(lsRes.code, 0);
  assert.match(lsRes.stdout, /beta http:\/\/127\.0\.0\.1:/);

  const all = await api(nodeA.port, '/v1/sessions?scope=all', { token: tokenA });
  assert.equal(all.status, 200);
  assert.equal(all.json.sessions.length, 10);
  assert.equal(all.json.sessions.filter((s) => s.node === 'alpha').length, 5);
  assert.equal(all.json.sessions.filter((s) => s.node === 'beta').length, 5);
});

test('approving B f2 through A updates B f2 to working', async (t) => {
  const homeA = makeTempDir(t, 'cs-ap-a-');
  const homeB = makeTempDir(t, 'cs-ap-b-');
  const nodeA = await spawnServe(t, homeA, { CS_NAME: 'alpha' });
  const nodeB = await spawnServe(t, homeB, { CS_NAME: 'beta' });
  const { token: tokenA } = await pairDevice(homeA, nodeA.port, 'phone-a');

  const peerPair = await runCliProc(homeB, ['pair', '--peer']);
  const peerCode = peerPair.stdout.trim().split(/\s+/)[0];
  const linkRes = await runCliProc(homeA, ['peer', 'add', 'beta', `http://127.0.0.1:${nodeB.port}`, peerCode]);
  assert.equal(linkRes.code, 0, linkRes.stderr);

  const approveRes = await api(nodeA.port, '/v1/sessions/beta~fake~f2/approve', {
    method: 'POST',
    token: tokenA,
    body: { requestId: 'r1', decision: 'allow' },
  });
  assert.equal(approveRes.status, 200);
  assert.deepEqual(approveRes.json, { ok: true });

  const localB = fs.readFileSync(path.join(homeB, 'local.token'), 'utf8').trim();
  const sessB = await api(nodeB.port, '/v1/sessions', { token: localB });
  assert.equal(sessB.status, 200);
  const f2 = sessB.json.sessions.find((s) => s.id === 'beta~fake~f2');
  assert.equal(f2.state, 'working');
});

test('pair when no server is running exits 1 with callsheet is not running', async (t) => {
  const emptyHome = makeTempDir(t, 'cs-empty-');
  const res = await runCliProc(emptyHome, ['pair']);
  assert.equal(res.code, 1);
  assert.match(res.stderr, /callsheet is not running/);
});

test('win32: hostname DESKTOP-AB12 normalizes to desktop-ab12', (t) => {
  assert.equal(normalizeNodeName('DESKTOP-AB12'), 'desktop-ab12');
  assert.equal(normalizeNodeName('  My_Win--Box!  '), 'my-win-box');
  assert.equal(normalizeNodeName('---'), 'node');

  const home = makeTempDir(t, 'cs-cfg-');
  const store = openStore(home);
  store.write('config.json', { port: 4777, allowDeviceAway: false, launch: { claude: 'claude-custom' } });
  const cfg = loadConfig({
    store,
    hostname: 'DESKTOP-AB12',
    env: { CS_PORT: '0', CS_ALLOWED_HOSTS: 'a.ts.net, b.ts.net', CS_ALLOW_DEVICE_AWAY: '1' },
  });
  assert.equal(cfg.name, 'desktop-ab12');
  assert.equal(cfg.port, 0);
  assert.deepEqual(cfg.allowedHosts, ['a.ts.net', 'b.ts.net']);
  assert.equal(cfg.allowDeviceAway, true);
  assert.equal(cfg.launch.claude, 'claude-custom');
  assert.equal(cfg.launch.codex, 'codex');
});
