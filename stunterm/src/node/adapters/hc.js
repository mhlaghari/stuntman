'use strict';

const path = require('node:path');
const { EventEmitter } = require('node:events');
const { ALLOWED_START_VENDORS, makeError, normalizeSession, checkAdapter } = require('../adapter-contract');
const { hcCommand, HcClient } = require('../../main/hc');
const { applyEvent, describe, runParams } = require('../../main/model');

const DEFAULT_LAUNCH = Object.freeze({ claude: 'claude', codex: 'codex', opencode: 'opencode', agy: 'agy', llh: 'llh' });
const KNOWN_STATES = new Set(['working', 'idle', 'done', 'error']);

function resolveHcCommand(env = process.env, platform = process.platform) {
  const e = env || process.env;
  const plat = platform || process.platform;
  if (e.STUNTERM_FAKE === '1') return hcCommand(e, plat);
  if (e.STUNTERM_HC) return { file: e.STUNTERM_HC, args: ['connect'], env: Object.assign({}, e) };
  if (plat === 'win32') {
    const file = path.win32.join(e.LOCALAPPDATA || '', 'Programs', 'herdr-core', 'hc.exe');
    return { file, args: ['connect'], env: Object.assign({}, e) };
  }
  return { file: 'hc', args: ['connect'], env: Object.assign({}, e) };
}

function mapState(rawState) {
  if (rawState === 'blocked') return 'needs_you';
  if (KNOWN_STATES.has(rawState)) return rawState;
  return 'unknown';
}

function mapHcError(err) {
  const msg = err && err.message ? err.message : String(err || 'hc error');
  if (/no such terminal/i.test(msg)) {
    return makeError('not_found', msg, 404);
  }
  if (/terminal is blocked/i.test(msg)) {
    return makeError('blocked_needs_approval', msg, 409);
  }
  return err instanceof Error ? err : new Error(msg);
}

function toSession(rec, now) {
  const d = describe(rec);
  const state = mapState(d.state);
  const ts = now();
  let needs = null;
  if (d.state === 'blocked') {
    const rawKind = rec.status && rec.status.kind === 'permission' ? 'permission' : 'input';
    needs = {
      kind: rawKind,
      tool: d.agent || 'terminal',
      requestId: '',
      summary: d.note || 'needs you',
      fullCommand: null,
      since: ts,
    };
  }
  const fgPid = rec.foreground && Number.isInteger(rec.foreground.pid) ? rec.foreground.pid : null;
  const pid = fgPid !== null ? fgPid : (Number.isInteger(rec.pid) ? rec.pid : null);
  return normalizeSession({
    id: rec.address,
    vendor: d.agent || 'shell',
    title: d.label || rec.address,
    cwd: d.folder || rec.cwd || '',
    state,
    needs,
    caps: {
      read: true,
      send: state !== 'needs_you',
      approve: false,
    },
    carrier: null,
    pid,
    ports: [],
    updatedAt: ts,
  });
}

function create({ env = process.env, platform = process.platform, config = {}, workflow, HcClientCtor = HcClient, now = Date.now } = {}) {
  const adapter = new EventEmitter();
  adapter.name = 'hc';
  adapter.caps = { list: true, read: true, send: true, approve: false, start: true };

  let client = null;
  let connected = false;
  let terminals = new Map();
  const observed = new WeakMap();
  let resolveReady = null;
  let readyPromise = null;

  function settleReady() {
    if (resolveReady) {
      const fn = resolveReady;
      resolveReady = null;
      fn();
    }
  }

  adapter.connected = () => connected;
  adapter.start = async function start() {
    if (client) return readyPromise;
    const command = resolveHcCommand(env, platform);
    client = new HcClientCtor({ command });

    readyPromise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolveReady = null;
        resolve();
      }, 2000);
      if (typeof timer.unref === 'function') timer.unref();
      resolveReady = () => {
        clearTimeout(timer);
        resolve();
      };
    });

    client.on('snapshot', (list) => {
      connected = true;
      const next = new Map();
      if (Array.isArray(list)) {
        for (const rec of list) {
          if (rec && typeof rec.address === 'string' && rec.address) {
            next.set(rec.address, rec);
          }
        }
      }
      terminals = next;
      settleReady();
      adapter.emit('change');
    });

    client.on('event', (ev) => {
      if (workflow && ev?.type === 'finished') {
        const old = terminals.get(ev.terminal);
        const info = old && describe(old);
        if (info?.agent && old.state !== 'finished') {
          workflow.record({ kind: 'ended', title: info.label, vendor: info.agent });
        }
      }
      terminals = applyEvent(terminals, ev);
      adapter.emit('change');
    });

    client.on('down', () => {
      connected = false;
      terminals = new Map();
      settleReady();
      adapter.emit('change');
    });

    client.start();
    return readyPromise;
  };

  adapter.stop = async function stop() {
    settleReady();
    connected = false;
    terminals = new Map();
    if (client) {
      const c = client;
      client = null;
      c.stop();
    }
  };

  adapter.list = async function list() {
    if (!connected) return [];
    const out = [];
    for (const rec of terminals.values()) {
      if (!rec || rec.state === 'finished') continue;
      if (!observed.has(rec)) observed.set(rec, now());
      out.push(toSession(rec, () => observed.get(rec)));
    }
    return out;
  };

  async function callRpc(method, params) {
    if (!client) throw makeError('not_connected', 'hc client not started', 503);
    try {
      return await client.call(method, params);
    } catch (err) {
      throw mapHcError(err);
    }
  }

  adapter.read = async function read(id, { limit = 50 } = {}) {
    const res = await callRpc('terminal.read', { terminal: id, lines: limit });
    return {
      messages: [{ role: 'screen', text: (res && res.text) || '', ts: now() }],
      complete: Boolean(res && res.complete),
    };
  };

  adapter.screen = async (id) => String((await callRpc('terminal.read', { terminal: id, lines: 0 }))?.text || '');
  adapter.press = async (id, key) => { await callRpc('terminal.keys', { terminal: id, keys: [key] }); };

  adapter.send = async function send(id, text) {
    const rec = terminals.get(id);
    if (rec && describe(rec).state === 'blocked') {
      throw makeError('blocked_needs_approval', 'terminal is waiting for approval', 409);
    }
    await callRpc('terminal.send', { terminal: id, text });
  };

  adapter.approve = async function approve() {
    throw makeError('unsupported', 'hc cannot approve', 409);
  };

  adapter.startSession = async function startSession({ cwd, vendor, prompt } = {}) {
    if (!ALLOWED_START_VENDORS.includes(vendor)) {
      throw makeError('bad_vendor', 'unsupported vendor: ' + vendor, 400);
    }
    const launch = Object.assign({}, DEFAULT_LAUNCH, config.launch || {});
    const argv = [launch[vendor]];
    if (prompt) {
      if (vendor === 'agy') argv.push('--prompt-interactive');
      if (vendor === 'opencode') argv.push('--prompt');
      // A leading space keeps it from being read as a flag, or as an LLH profile name.
      argv.push(vendor === 'llh' || /^-/.test(prompt) ? ' ' + prompt : prompt);
    }
    const res = await callRpc('terminal.run', { ...runParams(cwd), argv });
    if (!res?.address) throw makeError('start_failed', 'No terminal opened', 502);
    return { id: res && res.address };
  };

  adapter.resumeSession = async ({ cwd, argv }) => {
    if (!cwd) throw makeError('missing_session_folder', 'Session folder is unknown', 400);
    const res = await callRpc('terminal.run', { ...runParams(cwd), argv });
    if (!res || !res.address) throw makeError('resume_failed', 'No terminal opened', 502);
    return { id: res.address };
  };

  return checkAdapter(adapter);
}

module.exports = { create, resolveHcCommand };
