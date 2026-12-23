'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { hcCommand, HcClient } = require('../src/main/hc.js');
const { FrameDecoder, KIND } = require('../src/main/frames.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(pred, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(20);
  }
  return false;
}

function fakeClient(extraEnv = {}, opts = {}) {
  const command = hcCommand(Object.assign({ STUNTERM_FAKE: '1' }, extraEnv), process.platform);
  return new HcClient(Object.assign({ command }, opts));
}

function creditFramesFrom(writes) {
  const frames = new FrameDecoder().push(Buffer.concat(writes));
  return frames.filter((f) => f.kind === KIND.CREDIT);
}

async function snapshotAttachTypeClose(t, client) {
  const snapshots = [];
  client.on('snapshot', (terminals) => snapshots.push(terminals));
  client.start();
  assert.ok(await waitFor(() => snapshots.length >= 1), 'no snapshot');
  const addresses = snapshots[0].map((x) => x.address);
  assert.ok(addresses.includes('t1'), 'snapshot lacks t1: ' + JSON.stringify(addresses));
  assert.ok(addresses.includes('t2'), 'snapshot lacks t2: ' + JSON.stringify(addresses));

  const stream = await client.attach('t1', 80, 24);
  const chunks = [];
  stream.on('data', (b) => chunks.push(b));
  assert.ok(await waitFor(() => Buffer.concat(chunks).toString('utf8').includes('مرحبا')), 'no first paint');

  stream.write(Buffer.from('x'));
  assert.ok(await waitFor(() => Buffer.concat(chunks).toString('utf8').includes('x')), 'echo missing');

  const closed = new Promise((resolve) => stream.on('close', resolve));
  stream.close();
  const reason = await closed;
  assert.equal(reason, null);
}

test('snapshot, then attach, type and close', async (t) => {
  const client = fakeClient();
  t.after(() => client.stop());
  await snapshotAttachTypeClose(t, client);
});

test('split bytes still work', async (t) => {
  const client = fakeClient({ FAKE_HC_SPLIT: '1' });
  t.after(() => client.stop());
  await snapshotAttachTypeClose(t, client);
});

test('credit is sent only on ack', async (t) => {
  let captured;
  const spawnFn = (file, args, opts) => {
    const child = spawn(file, args, opts);
    captured = child;
    return child;
  };
  const client = fakeClient({}, { spawnFn });
  t.after(() => client.stop());
  const snapshots = [];
  client.on('snapshot', (s) => snapshots.push(s));
  client.start();
  assert.ok(await waitFor(() => snapshots.length >= 1), 'no snapshot');

  // From here on every stdin write is a frame.
  const writes = [];
  const origWrite = captured.stdin.write.bind(captured.stdin);
  captured.stdin.write = (chunk, encoding, callback) => {
    writes.push(Buffer.from(chunk));
    return origWrite(chunk, encoding, callback);
  };

  const stream = await client.attach('t1', 80, 24);
  const chunks = [];
  stream.on('data', (b) => chunks.push(b));
  assert.ok(await waitFor(() => Buffer.concat(chunks).toString('utf8').includes('مرحبا')), 'no first paint');
  stream.write(Buffer.from('y'));
  assert.ok(await waitFor(() => Buffer.concat(chunks).toString('utf8').includes('y')), 'echo missing');

  assert.equal(creditFramesFrom(writes).length, 0, 'CREDIT written before ack');
  stream.ack(4242);
  const credits = creditFramesFrom(writes);
  assert.equal(credits.length, 1, 'expected exactly one CREDIT after ack');
  assert.equal(credits[0].channel, stream.channel);
  assert.equal(credits[0].payload.length, 4);
  assert.equal(credits[0].payload.readUInt32LE(0), 4242);
});

test('a dead child is reported and reconnected', async (t) => {
  const client = fakeClient({ FAKE_HC_DIE_MS: '300', FAKE_HC_HANG: 'terminal.attach' }, { retryMs: 50 });
  t.after(() => client.stop());
  const downs = [];
  const snapshots = [];
  client.on('down', (reason) => downs.push(reason));
  client.on('snapshot', (s) => snapshots.push(s));
  client.start();
  assert.ok(await waitFor(() => snapshots.length >= 1), 'no first snapshot');

  // terminal.attach hangs in the fake, so this call is still pending when the child dies.
  let pendingError = null;
  client.call('terminal.attach', { terminal: 't1', cols: 80, rows: 24, observe: false })
    .catch((e) => { pendingError = e; });

  assert.ok(await waitFor(() => downs.length >= 1), 'no down');
  assert.equal(typeof downs[0], 'string');
  assert.ok(await waitFor(() => pendingError !== null), 'pending call was not rejected');
  assert.ok(pendingError instanceof Error);
  assert.ok(await waitFor(() => snapshots.length >= 2), 'no second snapshot after reconnect');
});

test('stale events are dropped', async (t) => {
  const client = fakeClient({ FAKE_HC_STALE: '1' });
  t.after(() => client.stop());
  const events = [];
  const snapshots = [];
  client.on('event', (e) => events.push(e));
  client.on('snapshot', (s) => snapshots.push(s));
  client.start();
  assert.ok(await waitFor(() => snapshots.length >= 1), 'no snapshot');
  // The fake sends missed(seq 10), then event seq 9 (stale) and event seq 11 (fresh).
  assert.ok(await waitFor(() => events.length >= 1), 'no fresh event arrived');
  assert.equal(events.length, 1, 'stale event was not dropped: ' + JSON.stringify(events.map((e) => e.seq)));
  assert.equal(events[0].seq, 11);
  assert.equal(events[0].type, 'status');
});

test('a missing program reports down, not a crash', async (t) => {
  const client = new HcClient({ command: { file: '/no/such/hc', args: ['connect'] }, retryMs: 50 });
  t.after(() => client.stop());
  const downs = [];
  client.on('down', (reason) => downs.push(reason));
  client.start();
  assert.ok(await waitFor(() => downs.length >= 1), 'no down');
  assert.equal(typeof downs[0], 'string');
  // Still alive and usable: calls reject cleanly instead of throwing.
  await assert.rejects(client.call('terminal.attach', { terminal: 't1' }), /not connected/);
  client.stop();
  client.stop(); // idempotent
});

test('call rejects when not connected and after stop', async (t) => {
  const client = fakeClient();
  t.after(() => client.stop());
  await assert.rejects(client.call('terminal.attach', { terminal: 't1' }), /not connected/);
  let snap = false;
  client.on('snapshot', () => { snap = true; });
  client.start();
  assert.ok(await waitFor(() => snap), 'no snapshot');
  client.stop();
  await assert.rejects(client.call('terminal.attach', { terminal: 't1' }), /client stopped/);
});

test('a JSON-RPC error reply rejects with the error message', async (t) => {
  const client = fakeClient();
  t.after(() => client.stop());
  let snap = false;
  client.on('snapshot', () => { snap = true; });
  client.start();
  assert.ok(await waitFor(() => snap), 'no snapshot');
  await assert.rejects(
    client.call('terminal.attach', { terminal: 'nope', cols: 80, rows: 24 }),
    /no such terminal: nope/
  );
});

test('a closed channel can be reused by the core', async (t) => {
  const client = fakeClient({ FAKE_HC_REUSE: '1' });
  t.after(() => client.stop());
  const snapshots = [];
  client.on('snapshot', (s) => snapshots.push(s));
  client.start();
  assert.ok(await waitFor(() => snapshots.length >= 1), 'no snapshot');
  const s1 = await client.attach('t1', 80, 24);
  const ch = s1.channel;
  const chunks1 = [];
  s1.on('data', (b) => chunks1.push(b));
  assert.ok(await waitFor(() => Buffer.concat(chunks1).toString('utf8').includes('مرحبا')), 'no first paint');
  s1.close();
  // The fake answers our CLOSE with an empty CLOSE; once processed, the client must forget the channel.
  assert.ok(await waitFor(() => !client.streams.has(ch), 3000), 'closed stream was never unregistered');
  const s2 = await client.attach('t1', 80, 24);
  assert.equal(s2.channel, ch, 'expected the core to reuse channel ' + ch);
  assert.notEqual(s2, s1, 'expected a fresh Stream');
  const chunks2 = [];
  s2.on('data', (b) => chunks2.push(b));
  assert.ok(await waitFor(() => Buffer.concat(chunks2).toString('utf8').includes('مرحبا')), 'no repaint on the reused channel');
});

test('a chatty stderr does not block the client', async (t) => {
  const client = fakeClient({ FAKE_HC_NOISY: '1' });
  t.after(() => client.stop());
  const snapshots = [];
  client.on('snapshot', (s) => snapshots.push(s));
  client.start();
  assert.ok(await waitFor(() => snapshots.length >= 1), 'no snapshot with a chatty stderr');
});

test('a failed events.subscribe reports down and reconnects', async (t) => {
  const client = fakeClient({ FAKE_HC_NOSUB: '1' }, { retryMs: 50 });
  t.after(() => client.stop());
  const downs = [];
  client.on('down', (r) => downs.push(r));
  client.start();
  assert.ok(await waitFor(() => downs.length >= 1), 'no down after a subscribe error');
  assert.ok(String(downs[0]).includes('events.subscribe'), 'reason lacks events.subscribe: ' + downs[0]);
});
test('one subscription frame can carry several events', () => {
  const client = new HcClient({ command: { file: 'none', args: [], env: {} } });
  const seen = [];
  client.on('event', (e) => seen.push(e.seq));
  client.subChannel = 5;
  const line = (seq) => JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { seq, type: 'title', terminal: 't1', data: {} } }) + '\n';
  client._onStreamFrame({ channel: 5, kind: KIND.DATA, payload: Buffer.from(line(1) + line(2)) });
  assert.deepEqual(seen, [1, 2]);
});
