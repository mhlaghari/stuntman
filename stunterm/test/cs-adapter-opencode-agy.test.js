'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const { checkAdapter } = require('../src/node/adapter-contract');
const opencode = require('../src/node/adapters/opencode');
const agy = require('../src/node/adapters/agy');

function makeFakeExec(handler) {
  const calls = [];
  const fn = (bin, args, opts, cb) => {
    calls.push({ bin, args, opts });
    try {
      const res = handler(bin, args, opts);
      cb(null, typeof res === 'string' ? res : JSON.stringify(res));
    } catch (err) {
      cb(err);
    }
  };
  return { fn, calls };
}

function makeFakeAgySpawn(onRpc) {
  const sent = [];
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.killed = false;
  proc.kill = () => {
    proc.killed = true;
    proc.emit('exit', 0);
  };

  let buf = '';
  proc.stdin.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      sent.push(msg);
      if (msg.method && msg.id != null) {
        const result = onRpc(msg);
        proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n`);
      }
    }
  });

  const spawnFn = () => proc;
  return { spawnFn, proc, sent };
}

test('1. OpenCode list() returns running and idle sessions via fake execFileFn', async () => {
  const { fn, calls } = makeFakeExec((_bin, args) => {
    if (args[2] === '/api/session') {
      return [
        { id: 'oc-1', title: 'Build API', directory: '/repo/a', status: 'running', updatedAt: 100 },
        { id: 'oc-2', title: 'Idle task', directory: '/repo/b', status: 'idle', updatedAt: 200 },
      ];
    }
    return [];
  });
  const adapter = checkAdapter(opencode.create({ execFileFn: fn, now: () => 500 }));
  const list = await adapter.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'oc-1');
  assert.equal(list[0].vendor, 'opencode');
  assert.equal(list[0].state, 'working');
  assert.equal(list[1].id, 'oc-2');
  assert.equal(list[1].state, 'idle');
  assert.equal(calls[0].args[0], 'api');
});

test('2. OpenCode list() attaches pending permission with fullCommand and caps.approve', async () => {
  const { fn } = makeFakeExec((_bin, args) => {
    if (args[2] === '/api/session') {
      return [{ id: 'oc-1', title: 'Deploy', status: 'running' }];
    }
    if (args[2] === '/api/permission/request') {
      return [{
        id: 'perm-9',
        sessionID: 'oc-1',
        tool: 'bash',
        title: 'Run shell command',
        command: 'rm -rf /tmp/build-cache && npm run build',
      }];
    }
    return [];
  });
  const adapter = opencode.create({ execFileFn: fn, now: () => 999 });
  const list = await adapter.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].state, 'needs_you');
  assert.equal(list[0].caps.approve, true);
  assert.equal(list[0].needs.kind, 'permission');
  assert.equal(list[0].needs.requestId, 'perm-9');
  assert.equal(list[0].needs.tool, 'bash');
  assert.equal(list[0].needs.fullCommand, 'rm -rf /tmp/build-cache && npm run build');
});

test('3. OpenCode read(id) normalizes messages', async () => {
  const { fn } = makeFakeExec((_bin, args) => {
    assert.equal(args[2], '/api/session/oc-1/message');
    return [
      { info: { role: 'user', time: { created: 10 } }, parts: [{ type: 'text', text: 'hi' }] },
      { role: 'assistant', text: 'hello there', ts: 20 },
      { role: 'assistant', content: 'done', ts: 30 },
    ];
  });
  const adapter = opencode.create({ execFileFn: fn, now: () => 50 });
  const res = await adapter.read('oc-1', { limit: 2 });
  assert.equal(res.complete, false);
  assert.deepEqual(res.messages, [
    { role: 'assistant', text: 'hello there', ts: 20 },
    { role: 'assistant', text: 'done', ts: 30 },
  ]);
});

test('4. OpenCode send(id, text) posts prompt payload', async () => {
  const { fn, calls } = makeFakeExec(() => ({ ok: true }));
  const adapter = opencode.create({ execFileFn: fn });
  let changed = 0;
  adapter.on('change', () => { changed += 1; });
  await adapter.send('oc-1', 'continue please');
  assert.equal(calls[0].args[1], 'POST');
  assert.equal(calls[0].args[2], '/api/session/oc-1/prompt');
  assert.equal(calls[0].args[3], '--data');
  assert.deepEqual(JSON.parse(calls[0].args[4]), {
    parts: [{ type: 'text', text: 'continue please' }],
  });
  assert.equal(changed, 1);
});

test('5. OpenCode approve(id, reqId, allow/deny) posts permission reply', async () => {
  const { fn, calls } = makeFakeExec(() => ({ ok: true }));
  const adapter = opencode.create({ execFileFn: fn });
  await adapter.approve('oc-1', 'perm-1', 'allow');
  await adapter.approve('oc-1', 'perm-2', 'deny');
  assert.equal(calls[0].args[2], '/api/session/oc-1/permission/perm-1/reply');
  assert.deepEqual(JSON.parse(calls[0].args[4]), { reply: 'once' });
  assert.equal(calls[1].args[2], '/api/session/oc-1/permission/perm-2/reply');
  assert.deepEqual(JSON.parse(calls[1].args[4]), { reply: 'reject' });
});

test('6. OpenCode missing binary (ENOENT) returns [] cleanly', async () => {
  const { fn } = makeFakeExec(() => {
    const err = new Error('spawn opencode ENOENT');
    err.code = 'ENOENT';
    throw err;
  });
  const adapter = opencode.create({ execFileFn: fn });
  const list = await adapter.list();
  assert.deepEqual(list, []);
});

test('7. AGY ACP sends initialize and parses session/list over fake stdio', async (t) => {
  const { spawnFn, sent } = makeFakeAgySpawn((msg) => {
    if (msg.method === 'initialize') return { protocolVersion: 1 };
    if (msg.method === 'session/list') {
      return {
        sessions: [
          { sessionId: 'agy-1', title: 'Fix tests', cwd: '/proj', status: 'running' },
          { sessionId: 'agy-2', title: 'Review', cwd: '/proj', status: 'idle' },
        ],
      };
    }
    return {};
  });
  const adapter = checkAdapter(agy.create({ spawnFn, now: () => 1000 }));
  t.after(() => adapter.stop());

  const list = await adapter.list();
  assert.equal(sent[0].method, 'initialize');
  assert.equal(sent[0].params.protocolVersion, 1);
  assert.equal(sent[1].method, 'session/list');
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'agy-1');
  assert.equal(list[0].vendor, 'agy');
  assert.equal(list[0].state, 'working');
  assert.equal(list[1].state, 'idle');
});

test('8. AGY ACP send(id, text) sends session/prompt', async (t) => {
  const { spawnFn, sent } = makeFakeAgySpawn(() => ({}));
  const adapter = agy.create({ spawnFn });
  t.after(() => adapter.stop());

  let changed = 0;
  adapter.on('change', () => { changed += 1; });
  await adapter.send('agy-1', 'run unit tests');
  const promptReq = sent.find((m) => m.method === 'session/prompt');
  assert.ok(promptReq);
  assert.deepEqual(promptReq.params, {
    sessionId: 'agy-1',
    prompt: [{ type: 'text', text: 'run unit tests' }],
  });
  assert.equal(changed, 1);
});

test('9. AGY ACP permission request marks needs_you and approve writes JSON-RPC reply', async (t) => {
  const { spawnFn, proc, sent } = makeFakeAgySpawn((msg) => {
    if (msg.method === 'session/list') {
      return { sessions: [{ sessionId: 'agy-1', title: 'Agent', status: 'running' }] };
    }
    return {};
  });
  const adapter = agy.create({ spawnFn, now: () => 2000 });
  t.after(() => adapter.stop());

  await adapter.list();
  proc.stdout.write(`${JSON.stringify({
    jsonrpc: '2.0',
    id: 901,
    method: 'session/request_permission',
    params: {
      sessionId: 'agy-1',
      requestId: 'req-42',
      toolCall: {
        toolCallId: 'tc-42',
        title: 'Run terminal command',
        rawInput: { command: 'git status --short' },
      },
    },
  })}\n`);
  await new Promise((r) => setImmediate(r));

  const list1 = await adapter.list();
  assert.equal(list1[0].state, 'needs_you');
  assert.equal(list1[0].caps.approve, true);
  assert.equal(list1[0].needs.requestId, 'req-42');
  assert.equal(list1[0].needs.fullCommand, 'git status --short');

  await adapter.approve('agy-1', 'req-42', 'allow');
  const reply = sent.find((m) => m.id === 901 && !m.method);
  assert.ok(reply);
  assert.deepEqual(reply.result, {
    outcome: { outcome: 'selected', optionId: 'allow_once' },
  });

  const list2 = await adapter.list();
  assert.equal(list2[0].state, 'working');
  assert.equal(list2[0].needs, null);
});

test('10. AGY ACP approve with unknown requestId rejects 409 stale', async (t) => {
  const { spawnFn } = makeFakeAgySpawn(() => ({}));
  const adapter = agy.create({ spawnFn });
  t.after(() => adapter.stop());

  await assert.rejects(
    () => adapter.approve('agy-1', 'missing-req', 'allow'),
    (err) => err && err.status === 409 && err.code === 'stale'
  );
});

test('11. AGY missing binary (ENOENT) returns [] cleanly without throwing', async (t) => {
  const spawnFn = () => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.kill = () => {};
    process.nextTick(() => {
      const err = new Error('spawn agy ENOENT');
      err.code = 'ENOENT';
      proc.emit('error', err);
    });
    return proc;
  };
  const adapter = agy.create({ spawnFn });
  t.after(() => adapter.stop());

  const list = await adapter.list();
  assert.deepEqual(list, []);
});

test('12. AGY filters out old inactive conversations (>6h) and caps non-active rows at 15', async (t) => {
  const baseNow = 1_750_000_000_000;
  const sevenHoursAgo = baseNow - 7 * 3600 * 1000;
  const oneHourAgo = baseNow - 1 * 3600 * 1000;
  const recentSessions = Array.from({ length: 18 }, (_, i) => ({
    sessionId: `recent-${i}`,
    title: `Recent ${i}`,
    status: i % 2 === 0 ? 'saved' : 'resting',
    updatedAt: oneHourAgo + i * 1000,
  }));
  const { spawnFn, proc } = makeFakeAgySpawn((msg) => {
    if (msg.method === 'session/list') {
      return {
        sessions: [
          { sessionId: 'old-idle', status: 'idle', updatedAt: new Date(sevenHoursAgo).toISOString() },
          { sessionId: 'old-unknown', status: 'archived', last_modified_time: Math.floor(sevenHoursAgo / 1000) },
          { sessionId: 'old-working', status: 'running', updatedAt: sevenHoursAgo },
          { sessionId: 'old-perm', status: 'saved', lastModified: sevenHoursAgo },
          ...recentSessions,
        ],
      };
    }
    return {};
  });
  const adapter = agy.create({ spawnFn, now: () => baseNow });
  t.after(() => adapter.stop());

  await adapter.list();
  proc.stdout.write(`${JSON.stringify({
    jsonrpc: '2.0',
    id: 902,
    method: 'session/request_permission',
    params: { sessionId: 'old-perm', requestId: 'req-old', toolCall: { title: 'Approve' } },
  })}\n`);
  await new Promise((r) => setImmediate(r));

  const list = await adapter.list();
  const ids = list.map((s) => s.id);
  assert.equal(ids.includes('old-idle'), false);
  assert.equal(ids.includes('old-unknown'), false);
  assert.equal(ids.includes('old-working'), true);
  assert.equal(ids.includes('old-perm'), true);
  assert.equal(list.find((s) => s.id === 'old-working').state, 'working');
  assert.equal(list.find((s) => s.id === 'old-perm').state, 'needs_you');
  const inactiveRows = list.filter((s) => s.state === 'idle');
  assert.equal(inactiveRows.length, 15);
  assert.equal(inactiveRows[0].id, 'recent-17');
  assert.equal(inactiveRows[14].id, 'recent-3');
});

test('AGY archive stays searchable and concurrent reads share one load', async t => {
  const { spawnFn, sent } = makeFakeAgySpawn(msg => {
    if (msg.method === 'initialize') return { protocolVersion: 1 };
    if (msg.method === 'session/list') return { sessions: [
      { sessionId: 'arch', title: 'Older', updatedAt: 1700000000000, cwd: '/archive' },
      { sessionId: 'live', title: 'Today', status: 'running' },
    ] };
    if (msg.method === 'session/load') return { messages: [{ text: 'Hi' }] };
    return {};
  });
  const a = agy.create({ spawnFn, now: () => 1800000000000 });
  t.after(() => a.stop());
  assert.equal((await a.list()).length, 1);
  assert.equal(a.history().length, 2);
  const [left, right] = await Promise.all([a.read('live'), a.read('live')]);
  assert.deepEqual(left, right);
  assert.equal(left.messages[0].text, 'Hi');
  assert.equal(sent.filter(msg => msg.method === 'session/load').length, 1);
});
