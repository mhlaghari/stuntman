'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openStore } = require('../src/node/store');
const { createAuth } = require('../src/node/auth');

function makeTempStore(t, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-auth-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, store: openStore(dir, opts) };
}

test('1. local.token and hook.token on disk are raw 64-hex text with no quotes', (t) => {
  const { dir, store } = makeTempStore(t);
  const auth = createAuth({ store });

  const local = auth.localToken();
  const hook = auth.hookToken();

  assert.match(local, /^[a-f0-9]{64}$/);
  assert.match(hook, /^[a-f0-9]{64}$/);
  assert.notEqual(local, hook);

  const rawLocal = fs.readFileSync(path.join(dir, 'local.token'), 'utf8');
  const rawHook = fs.readFileSync(path.join(dir, 'hook.token'), 'utf8');
  assert.equal(rawLocal, local);
  assert.equal(rawHook, hook);
  assert.equal(rawLocal.includes('"'), false);
  assert.equal(rawHook.includes('"'), false);
});

test('2. verify recognizes local and hook tokens', (t) => {
  const { store } = makeTempStore(t);
  const auth = createAuth({ store });

  const local = auth.localToken();
  const hook = auth.hookToken();

  assert.deepEqual(auth.verify(local), { role: 'local', deviceId: 'local' });
  assert.deepEqual(auth.verify(hook), { role: 'hook', deviceId: 'hook' });
});

test('3. startPairing defaults to device, supports peer, and rejects local with 400 bad_role', (t) => {
  const { store } = makeTempStore(t);
  const auth = createAuth({ store });

  const p1 = auth.startPairing();
  assert.equal(p1.role, 'device');
  assert.equal(p1.code.length, 8);
  assert.match(p1.code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);

  const p2 = auth.startPairing({ role: 'peer' });
  assert.equal(p2.role, 'peer');

  assert.throws(
    () => auth.startPairing({ role: 'local' }),
    (err) => err.code === 'bad_role' && err.status === 400
  );
});

test('4. claim binds role from startPairing even if extra args passed and returns verifiable token', (t) => {
  const { store } = makeTempStore(t);
  const auth = createAuth({ store });

  const { code } = auth.startPairing({ role: 'peer' });
  const spaced = `${code.slice(0, 4).toLowerCase()}-${code.slice(4).toLowerCase()} `;
  const claimed = auth.claim(spaced, '  \x00My Phone\x1f  ', { role: 'local' });

  assert.equal(claimed.role, 'peer');
  assert.match(claimed.deviceId, /^dev_[a-f0-9]{12}$/);
  assert.equal(typeof claimed.token, 'string');
  assert.deepEqual(auth.verify(claimed.token), {
    role: 'peer',
    deviceId: claimed.deviceId,
  });
});

test('5. pairing code is single-use and second claim fails with 403', (t) => {
  const { store } = makeTempStore(t);
  const auth = createAuth({ store });

  const { code } = auth.startPairing();
  auth.claim(code, 'laptop');

  assert.throws(
    () => auth.claim(code, 'laptop-2'),
    (err) => err.code === 'bad_code' && err.status === 403
  );
});

test('6. expired pairing code fails with 403', (t) => {
  const { store } = makeTempStore(t);
  let clock = 100000;
  const auth = createAuth({ store, now: () => clock });

  const { code } = auth.startPairing();
  clock += 5 * 60 * 1000 + 1;

  assert.throws(
    () => auth.claim(code, 'late-device'),
    (err) => err.code === 'bad_code' && err.status === 403
  );
});

test('7. fifth wrong try locks out and kills the live pairing code', (t) => {
  const { store } = makeTempStore(t);
  const auth = createAuth({ store });

  const { code } = auth.startPairing();
  const wrong = code === 'AAAAAAAA' ? 'BBBBBBBB' : 'AAAAAAAA';

  for (let i = 0; i < 5; i += 1) {
    assert.throws(
      () => auth.claim(wrong, 'attacker'),
      (err) => err.code === 'bad_code' && err.status === 403
    );
  }

  assert.throws(
    () => auth.claim(code, 'legit'),
    (err) => err.code === 'bad_code' && err.status === 403
  );
});

test('8. expired device token past ttlMs returns null on verify', (t) => {
  const { store } = makeTempStore(t);
  let clock = 1_000_000;
  const ttlMs = 10_000;
  const auth = createAuth({ store, now: () => clock, ttlMs });

  const { code } = auth.startPairing();
  const { token, deviceId } = auth.claim(code, 'tablet');
  assert.deepEqual(auth.verify(token), { role: 'device', deviceId });

  clock += ttlMs;
  assert.equal(auth.verify(token), null);
});

test('9. revoke removes device, writes audit.jsonl, and invalidates token', (t) => {
  const { dir, store } = makeTempStore(t);
  const auth = createAuth({ store });

  const { code } = auth.startPairing();
  const { token, deviceId } = auth.claim(code, 'phone');

  assert.equal(auth.revoke('dev_nonexistent'), false);
  assert.equal(auth.revoke(deviceId), true);
  assert.equal(auth.verify(token), null);
  assert.deepEqual(auth.devices(), []);

  const lines = fs
    .readFileSync(path.join(dir, 'audit.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));

  assert.equal(lines.length, 2);
  assert.equal(lines[0].event, 'pair.claim');
  assert.equal(lines[0].deviceId, deviceId);
  assert.equal(lines[1].event, 'pair.revoke');
  assert.equal(lines[1].deviceId, deviceId);
});

test('10. a second createAuth on the same store verifies persisted device tokens', (t) => {
  const { store } = makeTempStore(t);
  const auth1 = createAuth({ store });

  const { code } = auth1.startPairing({ role: 'device' });
  const { token, deviceId } = auth1.claim(code, 'desktop');

  const auth2 = createAuth({ store });
  assert.deepEqual(auth2.verify(token), { role: 'device', deviceId });
  assert.equal(auth2.devices().length, 1);
});

test('11. devices() never leaks hash', (t) => {
  const { store } = makeTempStore(t);
  const auth = createAuth({ store });

  const { code } = auth.startPairing();
  auth.claim(code, 'watch');

  const list = auth.devices();
  assert.equal(list.length, 1);
  assert.equal('hash' in list[0], false);
  assert.deepEqual(
    Object.keys(list[0]).sort(),
    ['createdAt', 'expiresAt', 'id', 'lastSeen', 'name', 'role']
  );
});

test('12. verify handles undefined, empty string, null, and non-string without throwing', (t) => {
  const { store } = makeTempStore(t);
  const auth = createAuth({ store });

  assert.equal(auth.verify(undefined), null);
  assert.equal(auth.verify(''), null);
  assert.equal(auth.verify(null), null);
  assert.equal(auth.verify(123), null);
  assert.equal(auth.verify({}), null);
});
