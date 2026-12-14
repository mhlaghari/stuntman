'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hcCommand, HcClient } = require('../src/main/hc.js');
const { Panes } = require('../src/main/panes.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(pred, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(20);
  }
  return false;
}

async function startClient(t, extraEnv = {}, opts = {}) {
  const command = hcCommand(Object.assign({ STUNTERM_FAKE: '1' }, extraEnv), process.platform);
  const client = new HcClient(Object.assign({ command }, opts));
  t.after(() => client.stop());
  const snapshots = [];
  client.on('snapshot', (s) => snapshots.push(s));
  client.start();
  assert.ok(await waitFor(() => snapshots.length >= 1), 'no snapshot');
  return client;
}

test('opening a second pane closes the first', async (t) => {
  const client = await startClient(t);
  const panes = new Panes(client);

  const first = await panes.open('t1', 80, 24);
  assert.ok(first && typeof first.id === 'number', 'first open must resolve with an id');
  assert.equal(first.id, 1, 'ids start at 1 and increase');
  assert.equal(panes.get(first.id), first.stream, 'get returns the current stream');

  const second = await panes.open('t2', 80, 24);
  assert.ok(second && typeof second.id === 'number');
  assert.equal(second.id, 2, 'ids are increasing integers');
  assert.notEqual(second.id, first.id);

  // The first pane is gone: get only knows the current pane, its stream is closed.
  assert.equal(panes.get(first.id), null);
  assert.equal(panes.get(second.id), second.stream);
  assert.equal(first.stream.closed, true, 'the previous pane stream must be closed');
  assert.equal(second.stream.closed, false);

  // close(id) closes only the current pane.
  panes.close(second.id);
  assert.equal(panes.get(second.id), null);
  assert.equal(second.stream.closed, true);

  // A stale id is a no-op and must not throw.
  panes.close(first.id);
  assert.equal(panes.get(first.id), null);
  assert.equal(first.stream.closed, true);
});

test('a late attach for an old click is closed', async (t) => {
  const client = await startClient(t);
  const panes = new Panes(client);

  // Two clicks without awaiting: the first reply is late and must be dropped.
  const p1 = panes.open('t1', 80, 24);
  const p2 = panes.open('t2', 80, 24);
  const r1 = await p1;
  const r2 = await p2;

  assert.equal(r1, null, 'the stale open resolves null');
  assert.ok(r2 && typeof r2.id === 'number', 'the newer open resolves with a pane');
  assert.equal(panes.get(r2.id), r2.stream);
  assert.equal(r2.stream.closed, false);

  // Exactly one stream stays open: the stale one was closed and unregistered.
  assert.ok(await waitFor(() => client.streams.size === 1, 3000), 'more than one stream stayed open');
});

test('input reaches the program', async (t) => {
  const client = await startClient(t);
  const panes = new Panes(client);
  const pane = await panes.open('t1', 80, 24);
  assert.ok(pane && pane.stream);

  const chunks = [];
  pane.stream.on('data', (b) => chunks.push(b));
  assert.ok(await waitFor(() => Buffer.concat(chunks).toString('utf8').includes('fake screen')), 'no first paint');

  pane.stream.write(Buffer.from('abc'));
  assert.ok(await waitFor(() => Buffer.concat(chunks).toString('utf8').includes('abc')), 'echo of abc missing');
});