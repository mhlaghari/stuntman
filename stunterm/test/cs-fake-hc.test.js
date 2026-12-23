'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hcCommand, HcClient } = require('../src/main/hc.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(pred, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(20);
  }
  return false;
}

async function startFakeClient(t, extraEnv = {}) {
  const command = hcCommand(Object.assign({ STUNTERM_FAKE: '1' }, extraEnv), process.platform);
  const client = new HcClient({ command });
  t.after(() => client.stop());
  let ready = false;
  client.on('snapshot', () => {
    ready = true;
  });
  client.start();
  assert.ok(await waitFor(() => ready), 'client did not receive initial snapshot');
  return client;
}

test('terminal.list returns t1 and t2', async (t) => {
  const client = await startFakeClient(t);
  const res = await client.call('terminal.list', {});
  assert.equal(res.hidden_finished, 0);
  assert.deepEqual(res.machines, []);
  const addresses = res.terminals.map((x) => x.address);
  assert.ok(addresses.includes('t1'));
  assert.ok(addresses.includes('t2'));
});

test('terminal.read returns fake screen t1', async (t) => {
  const client = await startFakeClient(t);
  const res = await client.call('terminal.read', { terminal: 't1' });
  assert.equal(res.text, 'fake screen t1');
  assert.equal(res.complete, true);
  assert.equal(res.how, 'screen');
  assert.equal(res.why, null);
});

test('terminal.send emits status working and updates terminal.read', async (t) => {
  const client = await startFakeClient(t);
  const events = [];
  client.on('event', (ev) => events.push(ev));

  const res = await client.call('terminal.send', { terminal: 't1', text: 'hello world' });
  assert.deepEqual(res, { started: true, status: 'working', turn: 1, wait: null });

  assert.ok(
    await waitFor(() => events.some((ev) => ev.type === 'status' && ev.terminal === 't1' && ev.data && ev.data.status && ev.data.status.state === 'working')),
    'missing status working event'
  );

  const read = await client.call('terminal.read', { terminal: 't1' });
  assert.equal(read.text, 'fake screen t1\nhello world');

  const tailed = await client.call('terminal.read', { terminal: 't1', lines: 1 });
  assert.equal(tailed.text, 'hello world');
});

test('FAKE_HC_BLOCKED=1 starts t1 with blocked permission status', async (t) => {
  const client = await startFakeClient(t, { FAKE_HC_BLOCKED: '1' });
  const res = await client.call('terminal.list', {});
  const t1 = res.terminals.find((x) => x.address === 't1');
  assert.ok(t1);
  assert.equal(t1.status.state, 'blocked');
  assert.equal(t1.status.kind, 'permission');
});

test('terminal.send on blocked terminal fails with terminal is blocked', async (t) => {
  const client = await startFakeClient(t, { FAKE_HC_BLOCKED: '1' });
  await assert.rejects(
    client.call('terminal.send', { terminal: 't1', text: 'blocked text' }),
    /terminal is blocked: t1/
  );
});

test('terminal.keys succeeds on t1', async (t) => {
  const client = await startFakeClient(t);
  const res = await client.call('terminal.keys', { terminal: 't1', keys: ['Enter'] });
  assert.deepEqual(res, { turn: 1, status: null });
});

test('unknown terminal on read, send, and keys rejects with no such terminal', async (t) => {
  const client = await startFakeClient(t);
  await assert.rejects(client.call('terminal.read', { terminal: 'missing' }), /no such terminal: missing/);
  await assert.rejects(client.call('terminal.send', { terminal: 'missing', text: 'x' }), /no such terminal: missing/);
  await assert.rejects(client.call('terminal.keys', { terminal: 'missing', keys: ['Enter'] }), /no such terminal: missing/);
});
