'use strict';

// Offline comparison. Point the optional argument at another copy of src/.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const src = path.resolve(process.argv[2] || path.join(__dirname, '../src'));
const { createSearch } = require(path.join(src, 'node/search'));
const { start } = require(path.join(src, 'web/app'));
const view = require(path.join(src, 'web/view'));

async function switches() {
  let requests = 0;
  const sessions = Array.from({ length: 100 }, (_, i) => ({
    id: 'mac~hooks~' + i, title: 'Project ' + i, vendor: 'codex', node: 'mac',
    state: 'working', updatedAt: 1000, caps: { read: true, send: true },
  }));
  const api = {
    me: async () => ({ role: 'local', node: 'mac' }),
    sessions: async () => ({ sessions, nodes: [{ name: 'mac', ok: true }] }),
    projects: async () => ({ projects: [] }),
    telemetry: async () => ({}),
    messages: async id => ({ messages: [{ text: id, role: 'user' }] }),
  };
  for (const [name, fn] of Object.entries(api)) {
    api[name] = (...args) => { requests++; return fn(...args); };
  }
  const events = {};
  const document = {
    addEventListener() {}, removeEventListener() {},
    getElementById: () => ({
      setAttribute() {}, removeEventListener() {},
      addEventListener(type, fn) { events[type] = fn; },
    }),
  };
  const app = start({ document, api, view });
  await app.refresh();
  requests = 0;
  for (const s of sessions.slice(1, 21)) {
    const attrs = { 'data-action': 'select-session', 'data-id': s.id };
    await events.click({ target: { getAttribute: key => attrs[key] } });
  }
  app.destroy();
  return requests;
}

async function benchmark() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-bench-'));
  try {
    const project = path.join(home, '.claude/projects/test');
    fs.mkdirSync(project, { recursive: true });
    const record = JSON.stringify({ type: 'user', content: 'Mock project', cwd: '/test' });
    for (let n = 0; n < 300; n++) fs.writeFileSync(path.join(project, n + '.jsonl'), record);
    fs.mkdirSync(path.join(home, '.codex'));
    fs.writeFileSync(path.join(home, '.codex/session_index.jsonl'), Array.from({ length: 3000 },
      (_, n) => JSON.stringify({ id: 'id-' + n, thread_name: 'Mock project ' + n })).join('\n'));
    const search = createSearch({ home });
    const cpu = process.cpuUsage();
    const samples = [];
    for (let i = 0; i < 21; i++) {
      const t = performance.now();
      const result = await search.query('project ' + i);
      if (!result.items.length) throw new Error('Missing results');
      samples.push(performance.now() - t);
    }
    const usage = process.cpuUsage(cpu);
    const cold = samples.shift();
    samples.sort((a, b) => a - b);
    console.log({ firstSearchMs: cold.toFixed(2), warmMedianMs: samples[10].toFixed(2),
      totalSearchCpuMs: ((usage.user + usage.system) / 1000).toFixed(1),
      requestsFor20Switches: await switches() });
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}

benchmark().catch(err => { console.error(err); process.exitCode = 1; });
