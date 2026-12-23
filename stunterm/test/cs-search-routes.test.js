'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { createSearch, buildResumeArgv } = require('../src/node/search');
const { routes: inspectRoutes } = require('../src/node/routes/inspect');
const { openStore } = require('../src/node/store');
const { createProjects } = require('../src/node/projects');
const { createPeers } = require('../src/node/peers');
const { createTelemetry } = require('../src/node/telemetry');
const { createPortScanner } = require('../src/node/ports');
const { buildNode } = require('../src/node/main');

function makeTempDir(t, prefix = 'cs-sr-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function findRoute(method, routePath) {
  const r = inspectRoutes.find((x) => x.method === method && x.path === routePath);
  assert.ok(r, `missing route ${method} ${routePath}`);
  return r;
}

function makeReq(ctx, overrides = {}) {
  return {
    method: 'GET', path: '/', params: {}, query: {}, body: {}, headers: {},
    device: { role: 'local', deviceId: 'dev_test' }, ctx, ...overrides,
  };
}

function jsonRes(status, body) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}

test('1. search.query finds synthetic Codex session_index.jsonl entries', async (t) => {
  const home = makeTempDir(t);
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'session_index.jsonl'), [
    JSON.stringify({ id: 'cx-1', thread_name: 'Fix auth middleware', updated_at: '2026-12-18T10:00:00Z', cwd: '/work/api' }),
    'not-json',
    JSON.stringify({ id: 'cx-2', thread_name: 'Refactor CSS', updated_at: '2026-12-18T12:00:00Z', cwd: '/work/web' }),
  ].join('\n'));

  const search = createSearch({ home });
  const all = await search.query('');
  assert.equal(all.items.length, 2);
  assert.equal(all.items[0].sessionId, 'cx-2');
  assert.equal(all.items[1].resumeCmd, 'codex resume cx-1');

  const hit = await search.query('auth');
  assert.equal(hit.items.length, 1);
  assert.equal(hit.items[0].vendor, 'codex');
  assert.equal(hit.items[0].cwd, '/work/api');
});

test('2. search.query extracts cwd & first user message from synthetic Claude .jsonl (<= 16 KiB)', async (t) => {
  const home = makeTempDir(t);
  const projDir = path.join(home, '.claude', 'projects', '-work-app');
  const subDir = path.join(projDir, 'sess-1', 'subagents');
  fs.mkdirSync(subDir, { recursive: true });

  const headLines = [
    JSON.stringify({ type: 'system', cwd: '/work/app', sessionId: 'sess-1', timestamp: '2026-12-18T09:00:00Z' }),
    JSON.stringify({ type: 'user', isMeta: true, message: { role: 'user', content: 'skip meta' } }),
    JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Implement OAuth login' }] } }),
  ].join('\n');
  const tailLine = JSON.stringify({ type: 'user', message: { role: 'user', content: 'AFTER_16K_TAIL_MARKER' }, pad: ' '.repeat(17000) });
  fs.writeFileSync(path.join(projDir, 'sess-1.jsonl'), `${headLines}\n${tailLine}\n`);
  fs.writeFileSync(path.join(subDir, 'agent-1.jsonl'), JSON.stringify({ sessionId: 'sub-1', cwd: '/work/app', type: 'user', content: 'SUBAGENT_IGNORED' }) + '\n');

  const search = createSearch({ home });
  const hit = await search.query('oauth');
  assert.equal(hit.items.length, 1);
  assert.equal(hit.items[0].vendor, 'claude');
  assert.equal(hit.items[0].sessionId, 'sess-1');
  assert.equal(hit.items[0].cwd, '/work/app');
  assert.match(hit.items[0].title, /Implement OAuth login/);
  assert.equal((await search.query('AFTER_16K_TAIL_MARKER')).items.length, 0);
  assert.equal((await search.query('SUBAGENT_IGNORED')).items.length, 0);
});

test('3. search.query finds synthetic Vault decisions/*.md and projects/*.md notes', async (t) => {
  const home = makeTempDir(t);
  const vaultDir = makeTempDir(t, 'cs-vault-');
  fs.mkdirSync(path.join(vaultDir, 'decisions'), { recursive: true });
  fs.mkdirSync(path.join(vaultDir, 'projects'), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, 'decisions', '2026-12-01-auth.md'), '---\ntitle: "Zero Trust Auth"\n---\n# Overview\nUse tokens.\n');
  fs.writeFileSync(path.join(vaultDir, 'projects', 'callsheet.md'), '# Callsheet Roadmap\nLocal relay design.\n');

  const search = createSearch({ home, vaultDir });
  const res = await search.query('zero trust');
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].kind, 'vault');
  assert.equal(res.items[0].title, 'Zero Trust Auth');
  assert.equal(res.items[0].path, path.join(vaultDir, 'decisions', '2026-12-01-auth.md'));
  assert.equal((await search.query('roadmap')).items[0].title, 'Callsheet Roadmap');
});

test('4. buildResumeArgv returns exact argv for supported vendors and rejects bad vendor/sessionId', () => {
  assert.deepEqual(buildResumeArgv({ vendor: 'claude', sessionId: 'abc-123' }), ['claude', '--resume', 'abc-123']);
  assert.deepEqual(buildResumeArgv({ vendor: 'claude', sessionId: 'abc-123', fork: true }), ['claude', '--resume', 'abc-123', '--fork-session']);
  assert.deepEqual(buildResumeArgv({ vendor: 'codex', sessionId: 'cx_1:2' }), ['codex', 'resume', 'cx_1:2']);
  assert.deepEqual(buildResumeArgv({ vendor: 'opencode', sessionId: 'oc.9' }), ['opencode', '--session', 'oc.9']);
  assert.deepEqual(buildResumeArgv({ vendor: 'opencode', sessionId: 'oc.9', fork: true }), ['opencode', '--session', 'oc.9', '--fork']);
  assert.deepEqual(buildResumeArgv({ vendor: 'agy', sessionId: 'agy-7' }), ['agy', '--conversation', 'agy-7']);
  assert.throws(() => buildResumeArgv({ vendor: 'bash', sessionId: 'ok-1' }), (e) => e.status === 400 && e.code === 'bad_vendor');
  assert.throws(() => buildResumeArgv({ vendor: 'claude', sessionId: '../bad id' }), (e) => e.status === 400 && e.code === 'bad_session_id');
  assert.throws(() => buildResumeArgv({ vendor: 'claude', sessionId: '' }), (e) => e.status === 400 && e.code === 'bad_session_id');
});

test('5. GET /v1/diff returns parsed hunks for registered project/session and 404 for unknown', async (t) => {
  const storeDir = makeTempDir(t);
  const repoDir = makeTempDir(t, 'cs-repo-');
  execFileSync('git', ['init'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'a.txt'), 'one\n');
  execFileSync('git', ['add', 'a.txt'], { cwd: repoDir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'a.txt'), 'one\ntwo\n');

  const projects = createProjects({ store: openStore(storeDir), node: 'mac' });
  const proj = projects.add(repoDir);
  const ctx = { node: 'mac', projects, registry: { list: async () => [{ id: 'mac~fake~s1', cwd: repoDir }] } };
  const route = findRoute('GET', '/v1/diff');

  const byProj = await route.handler(makeReq(ctx, { query: { project: proj.key } }));
  assert.equal(byProj.status, 200);
  assert.equal(byProj.json.summary.files, 1);
  assert.equal(byProj.json.files[0].additions, 1);

  const bySess = await route.handler(makeReq(ctx, { query: { session: 'mac~fake~s1' } }));
  assert.equal(bySess.status, 200);
  assert.equal(bySess.json.files[0].path, 'a.txt');

  await assert.rejects(() => route.handler(makeReq(ctx, { query: { project: 'missing' } })), (e) => e.status === 404 && e.code === 'not_found');
});

test('6. GET /v1/docs lists HANDOFF.md, reads its content, and blocks traversal with 403', async (t) => {
  const storeDir = makeTempDir(t);
  const projDir = makeTempDir(t, 'cs-docproj-');
  const outsideDir = makeTempDir(t, 'cs-outside-');
  fs.writeFileSync(path.join(projDir, 'HANDOFF.md'), '# Handoff\nReady\n');
  fs.writeFileSync(path.join(outsideDir, 'secret.md'), '# Secret\n');

  const projects = createProjects({ store: openStore(storeDir), node: 'mac' });
  const proj = projects.add(projDir);
  const ctx = { node: 'mac', config: { vaultDir: '' }, projects };
  const route = findRoute('GET', '/v1/docs');

  const listed = await route.handler(makeReq(ctx));
  assert.equal(listed.status, 200);
  assert.ok(listed.json.docs.some((d) => d.relPath === 'HANDOFF.md'));

  const read = await route.handler(makeReq(ctx, { query: { project: proj.key, file: 'HANDOFF.md' } }));
  assert.equal(read.status, 200);
  assert.match(read.json.content, /Ready/);

  const relOutside = path.relative(projDir, path.join(outsideDir, 'secret.md'));
  await assert.rejects(() => route.handler(makeReq(ctx, { query: { project: proj.key, file: relOutside } })), (e) => e.status === 403 && e.code === 'forbidden_path');
  await assert.rejects(() => route.handler(makeReq(ctx, { query: { project: proj.key, file: '../../etc/passwd' } })), (e) => e.status === 403 && e.code === 'forbidden_path');
});

test('7. GET /v1/ports returns local ports and aggregates on scope=all', async (t) => {
  const store = openStore(makeTempDir(t));
  const ports = createPortScanner({ platform: 'linux', execFileFn: (cmd, _a, _o, cb) => cb(null, cmd === 'lsof' ? 'p11\nn127.0.0.1:5173\n' : '11 1\n') });
  const peers = createPeers({ store, node: 'mac', fetchFn: async () => jsonRes(200, { node: 'pc', ports: [{ pid: 22, port: 3000 }], nodes: [{ name: 'pc', ok: true, stale: false }] }) });
  peers.add({ name: 'pc', url: 'https://pc.ts.net', token: 'tok' });

  const route = findRoute('GET', '/v1/ports');
  const localRes = await route.handler(makeReq({ node: 'mac', ports, peers }));
  assert.equal(localRes.status, 200);
  assert.deepEqual(localRes.json.ports, [{ pid: 11, port: 5173 }]);

  const allRes = await route.handler(makeReq({ node: 'mac', ports, peers }, { query: { scope: 'all' } }));
  assert.equal(allRes.status, 200);
  assert.deepEqual(allRes.json.ports, [{ pid: 11, port: 5173 }, { pid: 22, port: 3000 }]);
  assert.equal(allRes.json.nodes.length, 2);
});

test('8. GET /v1/telemetry returns ledger + quota snapshot and aggregates on scope=all', async (t) => {
  const home = makeTempDir(t);
  const store = openStore(makeTempDir(t));
  fs.mkdirSync(path.join(home, '.stuntman'), { recursive: true });
  fs.writeFileSync(path.join(home, '.stuntman', 'ledger.jsonl'), JSON.stringify({ ts: new Date().toISOString(), backend: 'claude', exit: 0, input_tokens: 10, output_tokens: 5 }) + '\n');

  const telemetry = createTelemetry({ home, platform: 'linux', execFileFn: (cmd, _a, _o, cb) => cb(null, cmd === 'usages' ? '5h: 10%' : '') });
  const peers = createPeers({ store, node: 'mac', fetchFn: async () => jsonRes(200, { node: 'pc', telemetry: { pc: { quotasText: '5h: 20%', onBattery: true } }, nodes: [{ name: 'pc', ok: true, stale: false }] }) });
  peers.add({ name: 'pc', url: 'https://pc.ts.net', token: 'tok' });

  const route = findRoute('GET', '/v1/telemetry');
  const localRes = await route.handler(makeReq({ node: 'mac', telemetry, peers }));
  assert.equal(localRes.status, 200);
  assert.equal(localRes.json.telemetry.mac.ledger.todayRuns, 1);
  assert.equal(localRes.json.telemetry.mac.quotasText, '5h: 10%');

  const allRes = await route.handler(makeReq({ node: 'mac', telemetry, peers }, { query: { scope: 'all' } }));
  assert.equal(allRes.status, 200);
  assert.equal(allRes.json.telemetry.mac.quotasText, '5h: 10%');
  assert.equal(allRes.json.telemetry.pc.quotasText, '5h: 20%');
});

test('9. GET /v1/search?q=auth&scope=all forwards q=auth to peers and merges items', async (t) => {
  const home = makeTempDir(t);
  const store = openStore(makeTempDir(t));
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'session_index.jsonl'), JSON.stringify({ id: 'cx-auth', thread_name: 'auth refactor', updated_at: 1000 }) + '\n');

  const seenUrls = [];
  const search = createSearch({ home });
  const peers = createPeers({
    store, node: 'mac',
    fetchFn: async (url) => { seenUrls.push(url); return jsonRes(200, { items: [{ kind: 'conversation', vendor: 'claude', sessionId: 'peer-1', title: 'auth gateway' }] }); },
  });
  peers.add({ name: 'pc', url: 'https://pc.ts.net', token: 'tok' });

  const route = findRoute('GET', '/v1/search');
  const res = await route.handler(makeReq({ node: 'mac', search, peers }, { query: { q: 'auth', scope: 'all' } }));
  assert.equal(res.status, 200);
  assert.equal(new URL(seenUrls[0]).searchParams.get('q'), 'auth');
  assert.equal(res.json.items.length, 2);
});

test('10. POST /v1/sessions/resume is local/loopbackOnly and returns exact resume argv', async () => {
  const route = findRoute('POST', '/v1/sessions/resume');
  assert.equal(route.role, 'local');
  assert.equal(route.loopbackOnly, true);

  const noHc = await route.handler(makeReq({ node: 'mac', adapters: {} }, {
    method: 'POST', body: { vendor: 'claude', sessionId: 's-42', cwd: '/work/app', fork: true },
  }));
  assert.equal(noHc.status, 200);
  assert.deepEqual(noHc.json, { ok: true, argv: ['claude', '--resume', 's-42', '--fork-session'], cwd: '/work/app', launched: false });

  const calls = [];
  const withHc = await route.handler(makeReq({
    node: 'mac', adapters: { hc: { resumeSession: async (args) => { calls.push(args); return { id: 't9' }; } } },
  }, { method: 'POST', body: { vendor: 'codex', sessionId: 'cx-9', cwd: '/work/app' } }));
  assert.equal(withHc.status, 200);
  assert.equal(withHc.json.launched, true);
  assert.equal(withHc.json.id, 'mac~hc~t9');
  assert.deepEqual(calls[0].argv, ['codex', 'resume', 'cx-9']);
});

test('11. buildNode wires ports, telemetry, search, diff, markdown, and inspect routes end-to-end', async (t) => {
  const csHome = makeTempDir(t, 'cs-node-');
  const home = makeTempDir(t, 'cs-userhome-');
  const vaultDir = makeTempDir(t, 'cs-nodevault-');
  fs.mkdirSync(path.join(vaultDir, 'decisions'), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, 'decisions', 'd1.md'), '# Decision One\nAuth check\n');

  const node = buildNode({ home, env: { ...process.env, CS_HOME: csHome, CS_FAKE: '1', CS_PORT: '0', CS_QUIET: '1', CS_VAULT_DIR: vaultDir } });
  assert.ok(node.ctx.ports && node.ctx.telemetry && node.ctx.search && node.ctx.diff && node.ctx.markdown);
  const { port } = await node.start();
  t.after(() => node.stop());

  const localToken = fs.readFileSync(path.join(csHome, 'local.token'), 'utf8').trim();
  const res = await fetch(`http://127.0.0.1:${port}/v1/search?q=decision`, { headers: { Authorization: `Bearer ${localToken}` } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).items[0].title, 'Decision One');

  const docsRes = await fetch(`http://127.0.0.1:${port}/v1/docs`, { headers: { Authorization: `Bearer ${localToken}` } });
  assert.equal(docsRes.status, 200);
  assert.ok((await docsRes.json()).docs.some((d) => d.relPath === 'decisions/d1.md'));
});

test('warm searches reuse one index, expire, and include Antigravity history without another CLI', async t => {
  let now = 0;
  const home = makeTempDir(t);
  fs.mkdirSync(path.join(home, '.codex'));
  const agy = { history: () => [{ title: 'Archived task', vendor: 'agy', sessionId: 'old', updatedAt: 1 }] };
  const search = createSearch({ home, now: () => now, adapters: { agy } });
  assert.equal((await search.query('archived')).items[0].vendor, 'agy');
  fs.writeFileSync(path.join(home, '.codex/session_index.jsonl'), JSON.stringify({ id: 'new', thread_name: 'Fresh task' }));
  assert.equal((await search.query('fresh')).items.length, 0);
  now += 31000;
  assert.equal((await search.query('fresh')).items[0].sessionId, 'new');
});

test('Claude tail lookup uses only matching folder metadata after a long setup', async t => {
  const home = makeTempDir(t);
  const dir = path.join(home, '.claude/projects/mock');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.jsonl'), [
    { sessionId: 'a', setup: 'x'.repeat(68000) },
    { sessionId: 'a', cwd: '/work/my app', type: 'user', content: 'late text' },
    { sessionId: 'b', cwd: '/wrong' },
  ].map(row => JSON.stringify(row)).join('\n'));
  const search = createSearch({ home });
  const { items } = await search.query('my app');
  assert.equal(items[0].cwd, '/work/my app');
  assert.equal((await search.query('late text')).items.length, 0);
});

test('Codex duplicates collapse to the latest entry and a missing cwd is resolved read-only', async t => {
  const DatabaseSync = process.getBuiltinModule?.('node:sqlite')?.DatabaseSync;
  const home = makeTempDir(t);
  const dir = path.join(home, '.codex');
  fs.mkdirSync(dir);
  if (DatabaseSync) {
    const db = new DatabaseSync(path.join(dir, 'state_5.sqlite'));
    db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT); INSERT INTO threads VALUES ('s1', '/work/demo')");
    db.close();
  }
  fs.writeFileSync(path.join(dir, 'session_index.jsonl'), ['before', 'after'].map(thread_name =>
    JSON.stringify({ id: 's1', thread_name })).join('\n'));
  const { items } = await createSearch({ home }).query('');
  assert.equal(items.length, 1);
  assert.equal(items[0].cwd, DatabaseSync ? '/work/demo' : '');
  assert.equal(items[0].title, 'after');
});
