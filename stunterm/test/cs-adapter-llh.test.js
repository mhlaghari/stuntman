'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { create, parseSseEvents } = require('../src/node/adapters/llh');
const { checkAdapter } = require('../src/node/adapter-contract');

const VALID_TOKEN = 'a'.repeat(64);
const VALID_ID = '0123456789abcdef';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cs-llh-test-'));
}

function writeToken(dir, token) {
  fs.writeFileSync(path.join(dir, 'llh-phone-token'), token, 'utf8');
}

test('1. missing token file returns [] without throwing or fetching', async () => {
  const dir = makeTempDir();
  let fetched = false;
  const adapter = create({
    env: { CS_LLH_DIR: dir },
    fetchFn: async () => {
      fetched = true;
      return { ok: true, json: async () => ({ sessions: [] }) };
    },
  });
  checkAdapter(adapter);
  const sessions = await adapter.list();
  assert.deepEqual(sessions, []);
  assert.equal(fetched, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('2. invalid token file format returns [] without fetching', async () => {
  const dir = makeTempDir();
  writeToken(dir, 'not-a-64-hex-token\n');
  let fetched = false;
  const adapter = create({
    env: { CS_LLH_DIR: dir },
    fetchFn: async () => {
      fetched = true;
      return { ok: true, json: async () => ({ sessions: [] }) };
    },
  });
  const sessions = await adapter.list();
  assert.deepEqual(sessions, []);
  assert.equal(fetched, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('3. list() maps active/thinking to working and waiting to needs_you with approve=false', async () => {
  const dir = makeTempDir();
  writeToken(dir, VALID_TOKEN + '\n');
  const fixedNow = () => 1700000000000;
  let seenAuth = '';
  const adapter = create({
    env: { CS_LLH_DIR: dir, CS_LLH_URL: 'http://127.0.0.1:9999' },
    now: fixedNow,
    fetchFn: async (url, opts) => {
      assert.equal(url, 'http://127.0.0.1:9999/api/sessions');
      seenAuth = opts.headers.Authorization;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sessions: [
            {
              id: VALID_ID,
              project: '/Users/test/proj1',
              title: 'Fix auth',
              phase: 'thinking',
              active: true,
              waiting: false,
            },
            {
              id: 'fedcba9876543210',
              project: '/Users/test/proj2',
              title: '',
              tool: 'bash',
              phase: 'tool',
              active: true,
              waiting: true,
            },
          ],
        }),
      };
    },
  });

  const sessions = await adapter.list();
  assert.equal(seenAuth, `Bearer ${VALID_TOKEN}`);
  assert.equal(adapter.caps.approve, false);
  assert.equal(sessions.length, 2);

  assert.equal(sessions[0].vendor, 'llh');
  assert.equal(sessions[0].state, 'working');
  assert.equal(sessions[0].needs, null);
  assert.equal(sessions[0].caps.approve, false);
  assert.equal(sessions[0].title, 'Fix auth');

  assert.equal(sessions[1].state, 'needs_you');
  assert.equal(sessions[1].caps.approve, false);
  assert.equal(sessions[1].title, '/Users/test/proj2');
  assert.deepEqual(sessions[1].needs, {
    kind: 'input',
    tool: 'bash',
    requestId: '',
    summary: 'LLH waiting on Mac (bash)',
    fullCommand: null,
    since: 1700000000000,
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('4. list() returns [] gracefully when phone-hub refuses connection', async () => {
  const dir = makeTempDir();
  writeToken(dir, VALID_TOKEN);
  const adapter = create({
    env: { CS_LLH_DIR: dir },
    fetchFn: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  const sessions = await adapter.list();
  assert.deepEqual(sessions, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('5. read(id) parses SSE user, assistant, and tool events into normalized messages', async () => {
  const dir = makeTempDir();
  writeToken(dir, VALID_TOKEN);
  const ssePayload = [
    'event: state\ndata: {"phase":"thinking"}\n\n',
    'event: user\ndata: {"text":"hello llh","ts":1001}\n\n',
    'event: assistant\ndata: {"preview":"working on it","ts":1002}\n\n',
    'event: tool\ndata: {"tool":"read_file","ts":1003}\n\n',
    'event: assistant\ndata: {"text":""}\n\n',
  ].join('');

  const adapter = create({
    env: { CS_LLH_DIR: dir },
    now: () => 2000,
    fetchFn: async (url, opts) => {
      assert.equal(url, `http://127.0.0.1:8787/api/s/${VALID_ID}/events`);
      assert.equal(opts.headers.Authorization, `Bearer ${VALID_TOKEN}`);
      return { ok: true, status: 200, text: async () => ssePayload };
    },
  });

  const res = await adapter.read(VALID_ID);
  assert.equal(res.complete, false);
  assert.deepEqual(res.messages, [
    { role: 'user', text: 'hello llh', ts: 1001 },
    { role: 'assistant', text: 'working on it', ts: 1002 },
    { role: 'assistant', text: 'read_file', ts: 1003 },
  ]);
  assert.equal(parseSseEvents(ssePayload, () => 2000).length, 3);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('6. read(unknownId) maps 404 to not_found', async () => {
  const dir = makeTempDir();
  writeToken(dir, VALID_TOKEN);
  const adapter = create({
    env: { CS_LLH_DIR: dir },
    fetchFn: async () => ({ ok: false, status: 404, text: async () => 'not found' }),
  });

  await assert.rejects(() => adapter.read(VALID_ID), (err) => {
    assert.equal(err.code, 'not_found');
    assert.equal(err.status, 404);
    return true;
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('7. send(id, "continue") sends Bearer token and JSON body', async () => {
  const dir = makeTempDir();
  writeToken(dir, VALID_TOKEN);
  let captured = null;
  const adapter = create({
    env: { CS_LLH_DIR: dir },
    fetchFn: async (url, opts) => {
      captured = { url, opts };
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  const res = await adapter.send(VALID_ID, 'continue');
  assert.deepEqual(res, { ok: true });
  assert.equal(captured.url, `http://127.0.0.1:8787/api/s/${VALID_ID}/send`);
  assert.equal(captured.opts.method, 'POST');
  assert.equal(captured.opts.headers.Authorization, `Bearer ${VALID_TOKEN}`);
  assert.deepEqual(JSON.parse(captured.opts.body), { text: 'continue' });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('8. approve() rejects with unsupported', async () => {
  const dir = makeTempDir();
  const adapter = create({ env: { CS_LLH_DIR: dir } });
  await assert.rejects(() => adapter.approve(VALID_ID, 'req1', 'allow'), (err) => {
    assert.equal(err.code, 'unsupported');
    assert.equal(err.status, 409);
    return true;
  });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('9. startSession() rejects with unsupported', async () => {
  const dir = makeTempDir();
  const adapter = create({ env: { CS_LLH_DIR: dir } });
  await assert.rejects(() => adapter.startSession({ cwd: '/tmp' }), (err) => {
    assert.equal(err.code, 'unsupported');
    assert.equal(err.status, 409);
    return true;
  });
  fs.rmSync(dir, { recursive: true, force: true });
});
