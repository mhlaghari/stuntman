'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { stateDir, openStore, validateName } = require('../src/node/store.js');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('JSON round trip (write / read)', (t) => {
  const dir = makeTempDir(t);
  const store = openStore(dir);
  const payload = { ok: true, count: 42, items: ['a', 'b'] };

  store.write('state.json', payload);
  assert.deepEqual(store.read('state.json', null), payload);
});

test('readText / writeText stores raw unquoted 64-hex token', (t) => {
  const dir = makeTempDir(t);
  const store = openStore(dir);
  const token = 'a1b2c3d4'.repeat(8);

  store.writeText('local.token', token);
  const raw = fs.readFileSync(store.path('local.token'), 'utf8');
  assert.equal(raw.includes('"'), false);
  assert.equal(raw, token);
  assert.equal(store.readText('local.token'), token);
});

test('missing file returns fallback for both read and readText', (t) => {
  const dir = makeTempDir(t);
  const store = openStore(dir);
  const fallback = { empty: true };

  assert.deepEqual(store.read('missing.json', fallback), fallback);
  assert.equal(store.readText('missing.token', 'default-tok'), 'default-tok');
  assert.equal(store.readText('missing.token'), '');
});

test('corrupt JSON file is renamed to *.corrupt-* and returns fallback', (t) => {
  const dir = makeTempDir(t);
  const store = openStore(dir, { now: () => 1700000000000 });
  const target = store.path('broken.json');
  fs.writeFileSync(target, '{not valid json', 'utf8');

  const fallback = { recovered: true };
  assert.deepEqual(store.read('broken.json', fallback), fallback);
  assert.equal(fs.existsSync(target), false);
  assert.equal(fs.existsSync(`${target}.corrupt-1700000000000`), true);
});

test('no .tmp- file remains after write', (t) => {
  const dir = makeTempDir(t);
  const store = openStore(dir);

  store.write('clean.json', { hello: 'world' });
  const entries = fs.readdirSync(dir);
  assert.equal(entries.some((name) => name.includes('.tmp-')), false);
  assert.deepEqual(entries, ['clean.json']);
});

test('bad names throw .code === bad_name', () => {
  for (const bad of ['../x', '.hidden', 'a/b', 'UPPER', 'a..b', '']) {
    assert.throws(
      () => validateName(bad),
      (err) => err instanceof Error && err.code === 'bad_name'
    );
  }
});

test('two stores on same folder see each other writes', (t) => {
  const dir = makeTempDir(t);
  const storeA = openStore(dir);
  const storeB = openStore(dir);

  storeA.write('shared.json', { from: 'A' });
  assert.deepEqual(storeB.read('shared.json', null), { from: 'A' });

  storeB.writeText('hook.token', 'deadbeef');
  assert.equal(storeA.readText('hook.token'), 'deadbeef');
});

test('rename retries on injected EPERM (succeeds on 3rd try)', (t) => {
  const dir = makeTempDir(t);
  let calls = 0;
  const store = openStore(dir, {
    renameFn: (from, to) => {
      calls += 1;
      if (calls < 3) {
        const err = new Error('EPERM: operation not permitted');
        err.code = 'EPERM';
        throw err;
      }
      fs.renameSync(from, to);
    },
  });

  store.write('retry.json', { retried: true });
  assert.equal(calls, 3);
  assert.deepEqual(store.read('retry.json', null), { retried: true });
});

test('appendJsonl appends valid JSONL lines and rotates to .1 when exceeding maxAuditBytes', (t) => {
  const dir = makeTempDir(t);
  let tick = 100;
  const store = openStore(dir, { now: () => ++tick, maxAuditBytes: 60 });

  store.appendJsonl('audit.jsonl', { event: 'first', msg: 'hello world' });
  store.appendJsonl('audit.jsonl', { event: 'second', msg: 'rotate check' });

  const primaryBefore = fs.readFileSync(store.path('audit.jsonl'), 'utf8');
  assert.ok(Buffer.byteLength(primaryBefore, 'utf8') >= 60);

  store.appendJsonl('audit.jsonl', { event: 'third' });

  const rotated = fs.readFileSync(`${store.path('audit.jsonl')}.1`, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const current = fs.readFileSync(store.path('audit.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));

  assert.equal(rotated.length, 2);
  assert.equal(rotated[0].event, 'first');
  assert.equal(rotated[1].event, 'second');
  assert.equal(current.length, 1);
  assert.equal(current[0].event, 'third');
  assert.equal(current[0].ts, 103);
});

test('win32: stateDir joins with backslashes and CS_HOME wins', () => {
  const joined = stateDir({
    env: {},
    home: 'C:\\Users\\hamza',
    platform: 'win32',
  });
  assert.equal(joined, 'C:\\Users\\hamza\\.stuntman\\callsheet');

  const overridden = stateDir({
    env: { CS_HOME: 'D:\\Custom\\State' },
    home: 'C:\\Users\\hamza',
    platform: 'win32',
  });
  assert.equal(overridden, 'D:\\Custom\\State');
});

test('win32: icacls is invoked once on first dir write', (t) => {
  const dir = makeTempDir(t);
  const invocations = [];
  const store = openStore(dir, {
    platform: 'win32',
    execFileSyncFn: (cmd, args, opts) => {
      invocations.push({ cmd, args, opts });
    },
  });

  store.write('one.json', { a: 1 });
  store.write('two.json', { b: 2 });
  store.appendJsonl('audit.jsonl', { c: 3 });

  assert.equal(invocations.length, 1);
  assert.equal(invocations[0].cmd, 'icacls');
  assert.equal(invocations[0].args[0], dir);
  assert.equal(invocations[0].args[1], '/inheritance:r');
  assert.equal(invocations[0].args[2], '/grant:r');
  assert.match(invocations[0].args[3], /:\(OI\)\(CI\)F$/);
  assert.deepEqual(invocations[0].opts, { windowsHide: true, stdio: 'ignore' });
});
