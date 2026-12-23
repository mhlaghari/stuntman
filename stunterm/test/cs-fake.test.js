'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  STATES,
  ALLOWED_START_VENDORS,
  makeError,
  normalizeSession,
  checkAdapter,
} = require('../src/node/adapter-contract');
const { create } = require('../src/node/adapters/fake');

test('seed list returns all 5 harnesses and f1 has port 5173', async () => {
  const adapter = create();
  const list = await adapter.list();
  assert.equal(list.length, 5);
  assert.deepEqual(
    list.map((s) => s.vendor),
    ['claude', 'codex', 'agy', 'opencode', 'llh']
  );
  const f1 = list.find((s) => s.id === 'f1');
  assert.ok(f1);
  assert.deepEqual(f1.ports, [5173]);
  const readF1 = await adapter.read('f1');
  assert.equal(readF1.messages.length, 2);
  assert.equal(readF1.complete, true);
});

test('f2.needs.fullCommand > 260 chars is preserved intact', async () => {
  const adapter = create();
  const list = await adapter.list();
  const f2 = list.find((s) => s.id === 'f2');
  assert.ok(f2);
  assert.equal(f2.state, 'needs_you');
  assert.ok(f2.needs);
  assert.ok(
    f2.needs.fullCommand.length > 260,
    `expected length > 260, got ${f2.needs.fullCommand.length}`
  );
  assert.ok(f2.needs.fullCommand.includes('\n'));
});

test('normalizeSession drops unknown keys and clamps bad state to unknown', () => {
  const normalized = normalizeSession({
    id: 's1',
    vendor: 'claude',
    title: 'demo',
    cwd: '/tmp/demo',
    state: 'bogus_state',
    extraSecret: 'should-be-dropped',
    anotherKey: 42,
    ports: [8080, 3000, 8080, 99999, -1, 3.14],
    pid: -5,
    updatedAt: 123456,
  });

  assert.equal(normalized.state, 'unknown');
  assert.equal('extraSecret' in normalized, false);
  assert.equal('anotherKey' in normalized, false);
  assert.deepEqual(normalized.ports, [3000, 8080]);
  assert.equal(normalized.pid, null);
  assert.deepEqual(
    Object.keys(normalized).sort(),
    [
      'caps',
      'carrier',
      'cwd',
      'id',
      'needs',
      'pid',
      'ports',
      'remote',
      'state',
      'title',
      'updatedAt',
      'vendor',
    ]
  );
  assert.ok(STATES.includes(normalized.state));
});

test('normalizeSession forces needs to null when state !== needs_you', () => {
  const normalized = normalizeSession({
    id: 's2',
    state: 'working',
    needs: {
      kind: 'permission',
      tool: 'Bash',
      requestId: 'req-1',
      summary: 'Run command',
      fullCommand: 'echo hi',
    },
  });
  assert.equal(normalized.state, 'working');
  assert.equal(normalized.needs, null);
});

test('normalizeSession throws bad_id when id is empty', () => {
  assert.throws(
    () => normalizeSession({ id: '   ' }),
    (err) => err.code === 'bad_id'
  );
});

test('checkAdapter names the exact first missing member', () => {
  const base = create();
  const noName = { ...base, name: '' };
  assert.throws(() => checkAdapter(noName), /name/);

  const noCaps = { ...base, caps: null };
  assert.throws(() => checkAdapter(noCaps), /caps/);

  const badCapKey = {
    ...base,
    caps: { list: true, read: true, send: 'yes', approve: true, start: true },
  };
  assert.throws(() => checkAdapter(badCapKey), /caps\.send/);

  const noApprove = { ...base, approve: undefined };
  assert.throws(() => checkAdapter(noApprove), /approve/);
});

test('approve allow transitions f2 to working, clears needs, appends assistant message', async () => {
  const adapter = create();
  let changes = 0;
  adapter.on('change', () => {
    changes += 1;
  });

  await adapter.approve('f2', 'r1', 'allow');
  assert.equal(changes, 1);

  const list = await adapter.list();
  const f2 = list.find((s) => s.id === 'f2');
  assert.equal(f2.state, 'working');
  assert.equal(f2.needs, null);
  assert.equal(f2.caps.approve, false);

  const { messages } = await adapter.read('f2');
  const last = messages[messages.length - 1];
  assert.equal(last.role, 'assistant');
  assert.equal(last.text, 'approved: continuing');
});

test('approve deny transitions f2 to idle and appends denial message', async () => {
  const adapter = create();
  await adapter.approve('f2', 'r1', 'deny');

  const list = await adapter.list();
  const f2 = list.find((s) => s.id === 'f2');
  assert.equal(f2.state, 'idle');
  assert.equal(f2.needs, null);

  const { messages } = await adapter.read('f2');
  const last = messages[messages.length - 1];
  assert.equal(last.role, 'assistant');
  assert.equal(last.text, 'denied by user');
});

test('approve with wrong or already-resolved requestId rejects with stale', async () => {
  const adapter = create();
  await assert.rejects(
    () => adapter.approve('f2', 'wrong-id', 'allow'),
    (err) => err.code === 'stale' && err.status === 409
  );

  await adapter.approve('f2', 'r1', 'allow');
  await assert.rejects(
    () => adapter.approve('f2', 'r1', 'allow'),
    (err) => err.code === 'stale' && err.status === 409
  );
});

test('send echoes text and emits change', async () => {
  const adapter = create();
  const events = [];
  adapter.on('change', (ev) => events.push(ev));

  await adapter.send('f3', 'hello stuntman');
  assert.equal(events.length, 1);
  assert.equal(events[0].id, 'f3');

  const list = await adapter.list();
  const f3 = list.find((s) => s.id === 'f3');
  assert.equal(f3.state, 'working');

  const { messages } = await adapter.read('f3');
  assert.equal(messages.length, 2);
  assert.deepEqual(
    messages.map((m) => ({ role: m.role, text: m.text })),
    [
      { role: 'user', text: 'hello stuntman' },
      { role: 'assistant', text: 'echo: hello stuntman' },
    ]
  );
});

test('startSession creates f6 for claude and rejects shell with bad_vendor', async () => {
  const adapter = create();
  assert.equal(ALLOWED_START_VENDORS.includes('shell'), false);

  let changes = 0;
  adapter.on('change', () => {
    changes += 1;
  });

  const created = await adapter.startSession({
    cwd: '/work/new-proj',
    vendor: 'claude',
  });
  assert.deepEqual(created, { id: 'f6' });
  assert.equal(changes, 1);

  const list = await adapter.list();
  const f6 = list.find((s) => s.id === 'f6');
  assert.ok(f6);
  assert.equal(f6.vendor, 'claude');
  assert.equal(f6.cwd, '/work/new-proj');

  await assert.rejects(
    () => adapter.startSession({ cwd: '/work/bad', vendor: 'shell' }),
    (err) => err.code === 'bad_vendor' && err.status === 400
  );
});

test('unknown id on read, send, and approve rejects with not_found', async () => {
  const adapter = create();
  await assert.rejects(
    () => adapter.read('missing'),
    (err) => err.code === 'not_found' && err.status === 404
  );
  await assert.rejects(
    () => adapter.send('missing', 'hi'),
    (err) => err.code === 'not_found' && err.status === 404
  );
  await assert.rejects(
    () => adapter.approve('missing', 'r1', 'allow'),
    (err) => err.code === 'not_found' && err.status === 404
  );
});

test('makeError sets code and optional status', () => {
  const e1 = makeError('custom_err', 'boom', 418);
  assert.equal(e1.code, 'custom_err');
  assert.equal(e1.message, 'boom');
  assert.equal(e1.status, 418);

  const e2 = makeError('only_code');
  assert.equal(e2.code, 'only_code');
  assert.equal(e2.message, 'only_code');
  assert.equal('status' in e2, false);
});
