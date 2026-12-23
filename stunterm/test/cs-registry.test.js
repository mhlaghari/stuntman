'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { makeError, checkAdapter } = require('../src/node/adapter-contract');
const { create: createFake } = require('../src/node/adapters/fake');
const { createRegistry, parseId } = require('../src/node/registry');

function makeMockAdapter(name, opts = {}) {
  const a = new EventEmitter();
  a.name = name;
  a.carrierOnly = Boolean(opts.carrierOnly);
  a.caps = {
    list: true,
    read: true,
    send: true,
    approve: false,
    start: false,
    ...(opts.caps || {}),
  };
  a.started = 0;
  a.stopped = 0;
  a.sent = [];
  a.approved = [];
  a.start = async () => { a.started += 1; };
  a.stop = async () => { a.stopped += 1; };
  a.list = opts.list || (async () => opts.rows || []);
  a.read = opts.read || (async () => ({ messages: [], complete: true }));
  a.send = opts.send || (async (id, text) => { a.sent.push({ id, text }); });
  a.approve = opts.approve || (async (id, reqId, dec) => { a.approved.push({ id, reqId, dec }); });
  a.startSession = opts.startSession || (async () => { throw makeError('unsupported', 'no', 409); });
  return checkAdapter(a);
}

test('1. list() qualifies IDs as <node>~<adapter>~<localId>', async () => {
  const fake = createFake({ name: 'fake' });
  const reg = createRegistry({ node: 'mac', adapters: [fake] });
  const list = await reg.list();
  assert.equal(list.length, 5);
  for (const s of list) {
    assert.equal(s.node, 'mac');
    assert.equal(s.adapter, 'fake');
    assert.match(s.id, /^mac~fake~f\d+$/);
  }
});

test('2. parseId handles ~ inside localId and rejects malformed IDs', () => {
  assert.deepEqual(parseId('mac~tmux~sess~pane~1'), {
    node: 'mac',
    adapter: 'tmux',
    localId: 'sess~pane~1',
  });
  assert.equal(parseId(null), null);
  assert.equal(parseId(''), null);
  assert.equal(parseId('mac~fake'), null);
  assert.equal(parseId('~fake~f1'), null);
  assert.equal(parseId('mac~~f1'), null);
  assert.equal(parseId('mac~fake~'), null);
});

test('3. ordering puts needs_you (oldest first) before working, idle, done, error, unknown', async () => {
  const a = makeMockAdapter('mix', {
    rows: [
      { id: 'u1', state: 'unknown', updatedAt: 900 },
      { id: 'e1', state: 'error', updatedAt: 800 },
      { id: 'd1', state: 'done', updatedAt: 700 },
      { id: 'i1', state: 'idle', updatedAt: 600 },
      { id: 'w1', state: 'working', updatedAt: 500 },
      { id: 'w2', state: 'working', updatedAt: 550 },
      { id: 'n2', state: 'needs_you', updatedAt: 950, needs: { since: 400, requestId: 'r2' } },
      { id: 'n1', state: 'needs_you', updatedAt: 300, needs: { since: 200, requestId: 'r1' } },
    ],
  });
  const reg = createRegistry({ node: 'n', adapters: [a] });
  const ids = (await reg.list()).map((s) => parseId(s.id).localId);
  assert.deepEqual(ids, ['n1', 'n2', 'w2', 'w1', 'i1', 'd1', 'e1', 'u1']);
});

test('4. send and approve route to the right adapter and preserve stale 409', async () => {
  const fake = createFake({ name: 'fake' });
  const other = makeMockAdapter('other', {
    rows: [{ id: 'o1', state: 'idle', caps: { read: true, send: true, approve: false }, updatedAt: 100 }],
  });
  const reg = createRegistry({ node: 'mac', adapters: [fake, other] });

  await reg.send('mac~other~o1', 'ping');
  assert.deepEqual(other.sent, [{ id: 'o1', text: 'ping' }]);

  await assert.rejects(
    () => reg.approve('mac~fake~f2', 'wrong', 'allow'),
    (err) => err.code === 'stale' && err.status === 409
  );
  await reg.approve('mac~fake~f2', 'r1', 'allow');
  const f2 = (await reg.list()).find((s) => s.id === 'mac~fake~f2');
  assert.equal(f2.state, 'working');
});

test('5. startSession returns qualified ID and rejects vendor shell with 400 bad_vendor', async () => {
  const noStart = makeMockAdapter('ro', { caps: { start: false } });
  const fake = createFake({ name: 'fake' });
  const reg = createRegistry({ node: 'win', adapters: [noStart, fake] });

  const created = await reg.startSession({ cwd: '/work/app', vendor: 'claude' });
  assert.deepEqual(created, { id: 'win~fake~f6' });

  await assert.rejects(
    () => reg.startSession({ cwd: '/work/app', vendor: 'shell' }),
    (err) => err.code === 'bad_vendor' && err.status === 400
  );
});

test('6. false cap throws 409 unsupported and unknown id throws 404 not_found', async () => {
  const a = makeMockAdapter('ro', {
    caps: { read: false, send: false, approve: false, start: false },
    rows: [{ id: 's1', state: 'working', caps: { read: false, send: false, approve: false }, updatedAt: 10 }],
  });
  const reg = createRegistry({ node: 'mac', adapters: [a] });

  await assert.rejects(() => reg.read('mac~ro~missing'), (e) => e.code === 'not_found' && e.status === 404);
  await assert.rejects(() => reg.send('other~ro~s1', 'x'), (e) => e.code === 'not_found' && e.status === 404);
  await assert.rejects(() => reg.read('mac~ro~s1'), (e) => e.code === 'unsupported' && e.status === 409);
  await assert.rejects(() => reg.send('mac~ro~s1', 'x'), (e) => e.code === 'unsupported' && e.status === 409);
  await assert.rejects(() => reg.approve('mac~ro~s1', 'r', 'allow'), (e) => e.code === 'unsupported' && e.status === 409);
  await assert.rejects(
    () => reg.startSession({ cwd: '/tmp', vendor: 'claude' }),
    (e) => e.code === 'unsupported' && e.status === 409
  );
});

test('7. carrier join hides live hc row while fresh and routes send to hc (blocks needs_you on hc)', async () => {
  const ts = 1_000_000;
  let hookState = 'working';
  const hooks = makeMockAdapter('hooks', {
    caps: { send: false },
    list: async () => [{
      id: 'h1',
      vendor: 'claude',
      state: hookState,
      needs: hookState === 'needs_you' ? { kind: 'permission', requestId: 'r9', since: ts } : null,
      caps: { read: true, send: false, approve: true },
      carrier: { kind: 'hc', id: 'term-1' },
      updatedAt: ts - 5000,
    }],
  });
  const hc = makeMockAdapter('hc', {
    rows: [{ id: 'term-1', vendor: 'claude', state: 'working', caps: { read: true, send: true, approve: false }, updatedAt: ts }],
  });
  const reg = createRegistry({ node: 'mac', adapters: [hooks, hc], now: () => ts });

  const list1 = await reg.list();
  assert.deepEqual(list1.map((s) => s.id), ['mac~hooks~h1']);
  assert.equal(list1[0].caps.send, true);
  await reg.send('mac~hooks~h1', 'ship it');
  assert.deepEqual(hc.sent, [{ id: 'term-1', text: 'ship it' }]);

  hookState = 'needs_you';
  const list2 = await reg.list();
  assert.equal(list2[0].caps.send, false);
  await assert.rejects(() => reg.send('mac~hooks~h1', 'blocked'), (e) => e.code === 'unsupported' && e.status === 409);
});

test('8. carrier send collapses CR/LF newlines to spaces and trims', async () => {
  const ts = 50_000;
  const hooks = makeMockAdapter('hooks', {
    caps: { send: false },
    rows: [{ id: 'h1', state: 'working', caps: { read: true, send: false, approve: false }, carrier: { kind: 'hc', id: 't1' }, updatedAt: ts }],
  });
  const hc = makeMockAdapter('hc', {
    rows: [{ id: 't1', state: 'working', caps: { read: true, send: true, approve: false }, updatedAt: ts }],
  });
  const reg = createRegistry({ node: 'mac', adapters: [hooks, hc], now: () => ts });

  await reg.send('mac~hooks~h1', '  echo one\r\nrm -rf /\n\rthree  ');
  assert.deepEqual(hc.sent, [{ id: 't1', text: 'echo one rm -rf / three' }]);
});

test('9. carrier join does NOT hide live hc row once hook session is stale (> 15 min)', async () => {
  let clock = 2_000_000;
  const hooks = makeMockAdapter('hooks', {
    caps: { send: false },
    rows: [{ id: 'h1', state: 'idle', caps: { read: true, send: false, approve: false }, carrier: { kind: 'hc', id: 't1' }, updatedAt: clock }],
  });
  const hc = makeMockAdapter('hc', {
    rows: [{ id: 't1', state: 'working', caps: { read: true, send: true, approve: false }, updatedAt: clock }],
  });
  const reg = createRegistry({ node: 'mac', adapters: [hooks, hc], now: () => clock });

  assert.deepEqual((await reg.list()).map((s) => s.id), ['mac~hooks~h1']);
  clock += 15 * 60 * 1000 + 1;
  const staleList = await reg.list();
  assert.deepEqual(staleList.map((s) => s.id), ['mac~hc~t1', 'mac~hooks~h1']);
  assert.equal(staleList.find((s) => s.id === 'mac~hooks~h1').caps.send, false);
});

test('10. carrier read fallback returns carrier screen text when primary returns empty or unsupported', async () => {
  const ts = 10_000;
  let throwUnsupported = false;
  const hooks = makeMockAdapter('hooks', {
    rows: [{ id: 'h1', state: 'working', caps: { read: false, send: false, approve: false }, carrier: { kind: 'hc', id: 't1' }, updatedAt: ts }],
    read: async () => {
      if (throwUnsupported) throw makeError('unsupported', 'no transcript', 409);
      return { messages: [], complete: false };
    },
  });
  const hc = makeMockAdapter('hc', {
    rows: [{ id: 't1', state: 'working', caps: { read: true, send: true, approve: false }, updatedAt: ts }],
    read: async () => ({ messages: [{ role: 'assistant', text: 'screen dump', ts }], complete: false }),
  });
  const reg = createRegistry({ node: 'mac', adapters: [hooks, hc], now: () => ts });

  const res1 = await reg.read('mac~hooks~h1', { limit: 20 });
  assert.equal(res1.messages[0].text, 'screen dump');
  throwUnsupported = true;
  const res2 = await reg.read('mac~hooks~h1', { limit: 20 });
  assert.equal(res2.messages[0].text, 'screen dump');
});

test('11. carrierOnly: true adapter binds send without showing in list()', async () => {
  const ts = 10_000;
  const hooks = makeMockAdapter('hooks', {
    caps: { send: false },
    rows: [{ id: 'h1', state: 'working', caps: { read: true, send: false, approve: false }, carrier: { kind: 'cmux', id: 'panel-7' }, updatedAt: ts }],
  });
  const cmux = makeMockAdapter('cmux', {
    carrierOnly: true,
    caps: { list: false, read: false, send: true, approve: false, start: false },
    list: async () => { throw new Error('carrierOnly list must not be called'); },
  });
  const reg = createRegistry({ node: 'mac', adapters: [hooks, cmux], now: () => ts });

  const list = await reg.list();
  assert.deepEqual(list.map((s) => s.id), ['mac~hooks~h1']);
  assert.equal(list[0].caps.send, true);
  await reg.send('mac~hooks~h1', 'hello\ncmux');
  assert.deepEqual(cmux.sent, [{ id: 'panel-7', text: 'hello\ncmux' }]);
});

test('12. failing adapter list() error is isolated and reported in health()', async () => {
  const broken = makeMockAdapter('broken', {
    list: async () => { throw new Error('rpc socket down'); },
  });
  const fake = createFake({ name: 'fake' });
  const reg = createRegistry({ node: 'mac', adapters: [broken, fake] });

  const list = await reg.list();
  assert.equal(list.length, 5);
  assert.deepEqual(reg.health(), [
    { adapter: 'broken', ok: false, error: 'rpc socket down' },
    { adapter: 'fake', ok: true, error: null },
  ]);
});

test('13. refresh emits needs_you, then resolved after approving fake f2, and stop cleans up', async () => {
  const bus = new EventEmitter();
  const events = [];
  bus.on('event', (ev) => events.push(ev));

  const fake = createFake({ name: 'fake' });
  const reg = createRegistry({ node: 'mac', adapters: [fake], bus });
  await reg.start();
  await reg.list();

  const needsEv = events.find((e) => e.type === 'needs_you');
  assert.ok(needsEv);
  assert.equal(needsEv.id, 'mac~fake~f2');
  assert.equal(needsEv.needs.requestId, 'r1');

  await reg.approve('mac~fake~f2', 'r1', 'allow');
  await new Promise((r) => setTimeout(r, 90));

  const resolvedEv = events.find((e) => e.type === 'resolved');
  assert.ok(resolvedEv);
  assert.equal(resolvedEv.id, 'mac~fake~f2');

  await reg.stop();
  assert.equal(fake.listenerCount('change'), 0);
});

test('a blocked CLI scan never stalls hooks or duplicates work across dashboard reads', async t => {
  let scans = 0;
  let finish;
  const slow = makeMockAdapter('opencode', {
    list: () => new Promise(resolve => { scans++; finish = resolve; }),
  });
  const live = makeMockAdapter('hooks', { rows: [{ id: 'h', state: 'needs_you', updatedAt: 1 }] });
  const reg = createRegistry({ node: 'mac', adapters: [slow, live], bus: new EventEmitter() });
  t.after(() => reg.stop());
  await reg.start();
  const lists = await Promise.all(Array.from({ length: 20 }, () => reg.list()));
  assert.equal(scans, 1);
  assert.equal(lists[0][0].id, 'mac~hooks~h');
  await reg.list();
  assert.equal(scans, 1);
  finish([{ id: 'oc', state: 'idle', updatedAt: 2 }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await reg.list()).length, 2);
  assert.equal(scans, 1);
});

test('an unseen dashboard does not launch CLIs when a hook changes', async t => {
  const live = makeMockAdapter('hooks');
  let scans = 0;
  const cli = makeMockAdapter('claude-agents', { list: async () => { scans++; return []; } });
  const reg = createRegistry({ node: 'mac', adapters: [live, cli], bus: new EventEmitter() });
  t.after(() => reg.stop());
  await reg.start();
  live.emit('change');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(scans, 0);
});
