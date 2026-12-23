'use strict';

// The packaged service uses Electron's Node runtime. Child CLIs start normally.
if (require.main === module && process.versions.electron) delete process.env.ELECTRON_RUN_AS_NODE;

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');

const { stateDir, openStore } = require('./store');
const { loadConfig } = require('./config');
const { createAuth } = require('./auth');
const { createRegistry } = require('./registry');
const { createProjects } = require('./projects');
const { createCatalog } = require('./catalog');
const { createPeers } = require('./peers');
const { createServer } = require('./server');
const { createRepoInfo } = require('./repo');
const { projectRoot } = require('../main/model');

const ADAPTER_NAME_RE = /^[a-z0-9-]+$/;
const { createWorkflow } = require('./workflow');
const REQUIRED_ROUTES = ['./routes/workflow.js', './routes/pairing.js', './routes/sessions.js', './routes/projects.js'];
const OPTIONAL_ROUTES = ['./routes/hook.js', './routes/inspect.js', './routes/browser.js'];

function createRootOf(home) {
  const cache = new Map();
  function gitCommonDir(folder) {
    try {
      const out = execFileSync(
        'git',
        ['-C', folder, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
        { timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      return out.toString('utf8').trim() || null;
    } catch {
      return null;
    }
  }
  return function rootOf(folder) {
    if (cache.has(folder)) return cache.get(folder);
    const result = projectRoot(folder, { home, gitCommonDir });
    cache.set(folder, result);
    return result;
  };
}

function makeTryRequire(env) {
  return function tryRequire(relPath) {
    const fullPath = path.resolve(__dirname, relPath);
    try {
      return require(fullPath);
    } catch (err) {
      const missingDirect =
        err &&
        err.code === 'MODULE_NOT_FOUND' &&
        (err.message.includes(fullPath) || err.message.includes(relPath) || !fs.existsSync(fullPath));
      if (missingDirect) {
        if (!env || env.CS_QUIET !== '1') {
          process.stderr.write(`callsheet: optional module not found: ${relPath}\n`);
        }
        return null;
      }
      throw err;
    }
  };
}

function buildNode({ env = process.env, home = os.homedir(), platform = process.platform, hostname = os.hostname() } = {}) {
  const store = openStore(stateDir({ env, home, platform }), { platform });
  const config = loadConfig({ store, env, hostname });
  const bus = new EventEmitter();
  const workflow = createWorkflow({ store, home, node: config.name });
  const auth = createAuth({ store });
  const tryRequire = makeTryRequire(env);

  const adapterList = [];
  for (const name of config.adapters) {
    if (!ADAPTER_NAME_RE.test(name)) continue;
    const mod = tryRequire(`./adapters/${name}.js`);
    if (mod && typeof mod.create === 'function') {
      adapterList.push(mod.create({ store, env, platform, home, config, workflow }));
    }
  }
  const adaptersMap = Object.fromEntries(adapterList.map((a) => [a.name, a]));

  const registry = createRegistry({ node: config.name, adapters: adapterList, bus });
  const projects = createProjects({ store, node: config.name, bus, platform, rootOf: createRootOf(home) });
  const catalog = createCatalog({ projects, home, since: config.projectsSince, notesDir: config.projectNotes });
  const peers = createPeers({ store, node: config.name, bus });

  const repo = createRepoInfo({ changed: () => bus.emit('event', { type: 'repo.changed' }) });

  const optMod = (rel, fnName, opts) => {
    const m = tryRequire(rel);
    return m && typeof m[fnName] === 'function' ? m[fnName](opts) : null;
  };
  const ports = optMod('./ports.js', 'createPortScanner', { store, env, platform, config, bus });
  const telemetry = optMod('./telemetry.js', 'createTelemetry', { home, store, env, platform, config, bus });
  const search = optMod('./search.js', 'createSearch', { home, adapters: adaptersMap, vaultDir: config.vaultDir, store, env, platform, config, bus, projects });
  const diff = tryRequire('./diff.js');
  const markdown = tryRequire('./markdown.js');

  const routes = [];
  for (const rel of REQUIRED_ROUTES) {
    const mod = require(rel);
    if (mod && Array.isArray(mod.routes)) routes.push(...mod.routes);
  }
  for (const rel of OPTIONAL_ROUTES) {
    const mod = tryRequire(rel);
    if (mod && Array.isArray(mod.routes)) routes.push(...mod.routes);
  }

  const ctx = {
    node: config.name, config, store, auth, registry, projects, catalog, workflow, repo,
    adapters: adaptersMap, peers, ports, telemetry, search, diff, markdown, bus,
  };
  const server = createServer({
    ctx,
    routes,
    webDir: path.join(__dirname, '..', 'web'),
    allowedHosts: config.allowedHosts,
    tailscaleUser: config.tailscaleUser,
  });

  Object.assign(ctx, { allow: server.allow, port: server.port });

  async function start() {
    auth.localToken();
    auth.hookToken();
    await registry.start();
    // Peer discovery is only useful while a local dashboard is watching.
    bus.on('watch', (visible) => visible ? peers.start() : peers.stop());
    const { port } = await server.listen(config.port);
    store.write('node.json', { port, pid: process.pid, node: config.name, startedAt: Date.now() });
    return { port };
  }

  async function stop() {
    peers.stop();
    await registry.stop();
    await server.close();
  }

  return { start, stop, ctx, config, store, server };
}

function exitWithError(message) {
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
  return null;
}

async function fetchJson(url, { method = 'GET', token, body } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

async function localRequest(store, method, urlPath, body) {
  const info = store.read('node.json', null);
  const token = store.readText('local.token', '');
  if (!info || !info.port || !token) {
    process.stderr.write('callsheet is not running\n');
    process.exit(1);
  }
  let res;
  try {
    res = await fetchJson(`http://127.0.0.1:${info.port}${urlPath}`, { method, token, body });
  } catch {
    process.stderr.write('callsheet is not running\n');
    process.exit(1);
  }
  if (!res.ok) {
    process.stderr.write(`${(res.data && res.data.error) || `http_${res.status}`}\n`);
    process.exit(1);
  }
  return res.data;
}

async function handlePeerCli(args, store, config) {
  const [sub, a1, a2, a3] = args;
  const peers = createPeers({ store, node: config.name });

  if (sub === 'add') {
    if (!a1 || !a2 || !a3) return exitWithError('usage: peer add <name> <url> <code>');
    const cleanUrl = String(a2).replace(/\/+$/, '');
    let res;
    try {
      res = await fetchJson(`${cleanUrl}/v1/pair/claim`, {
        method: 'POST',
        body: { code: a3, name: config.name, returnToken: true },
      });
    } catch (err) {
      return exitWithError(`peer unreachable: ${err && err.message ? err.message : String(err)}`);
    }
    if (!res.ok || !res.data || !res.data.token) {
      return exitWithError((res.data && res.data.error) || `peer claim failed (${res.status})`);
    }
    peers.add({ name: a1, url: cleanUrl, token: res.data.token });
    process.stdout.write(`linked ${a1}\n`);
    return;
  }
  if (sub === 'ls') {
    for (const p of peers.list()) process.stdout.write(`${p.name} ${p.url}\n`);
    return;
  }
  if (sub === 'rm') {
    if (!a1) return exitWithError('usage: peer rm <name>');
    if (!peers.remove(a1)) return exitWithError(`unknown peer: ${a1}`);
    process.stdout.write(`removed ${a1}\n`);
    return;
  }
  return exitWithError('usage: peer <add|ls|rm>');
}

async function runCli(argv = process.argv.slice(2)) {
  const cmd = argv[0];

  if (cmd === 'serve') {
    const node = buildNode();
    const { port } = await node.start();
    process.stdout.write(`callsheet listening 127.0.0.1:${port} node=${node.config.name}\n`);
    let stopping = false;
    const shutdown = async () => {
      if (stopping) return;
      stopping = true;
      try { await node.stop(); } finally { process.exit(0); }
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return;
  }

  const store = openStore(stateDir());
  const config = loadConfig({ store });

  if (cmd === 'pair') {
    const role = argv.slice(1).includes('--peer') ? 'peer' : 'device';
    const data = await localRequest(store, 'POST', '/v1/pair/start', { role });
    process.stdout.write(`${data.code} role=${data.role} expiresAt=${data.expiresAt}\n`);
    return;
  }
  if (cmd === 'devices') {
    const data = await localRequest(store, 'GET', '/v1/devices');
    for (const d of (data && data.devices) || []) {
      process.stdout.write(`${d.id} ${d.role} ${d.name} expiresAt=${d.expiresAt}\n`);
    }
    return;
  }
  if (cmd === 'revoke') {
    if (!argv[1]) return exitWithError('usage: revoke <id>');
    await localRequest(store, 'DELETE', `/v1/devices/${encodeURIComponent(argv[1])}`);
    process.stdout.write(`revoked ${argv[1]}\n`);
    return;
  }
  if (cmd === 'peer') return handlePeerCli(argv.slice(1), store, config);
  if (cmd === 'away') {
    const arg = argv[1];
    if (arg !== undefined && arg !== 'on' && arg !== 'off') return exitWithError('usage: away [on|off]');
    const data = arg === undefined
      ? await localRequest(store, 'GET', '/v1/away')
      : await localRequest(store, 'PUT', '/v1/away', { on: arg === 'on' });
    process.stdout.write(`away=${data && data.away ? 'on' : 'off'}\n`);
    return;
  }
  return exitWithError('usage: callsheet <serve|pair|devices|revoke|peer|away>');
}

if (require.main === module) {
  runCli(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`${err && err.message ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}

module.exports = { buildNode, runCli };
