'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const {
  createPortScanner,
  parseLsofPorts,
  parseNetstatPorts,
  parsePsParents
} = require('../src/node/ports.js');
const {
  createTelemetry,
  summarizeLedger
} = require('../src/node/telemetry.js');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-tp-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('parseLsofPorts parses IPv4, IPv6, and wildcard LISTEN entries', () => {
  const stdout = [
    'p101',
    'n*:3000',
    'n127.0.0.1:5173',
    'p202',
    'n[::1]:8080',
    'n[::]:9000'
  ].join('\n');

  assert.deepEqual(parseLsofPorts(stdout), [
    { pid: 101, port: 3000 },
    { pid: 101, port: 5173 },
    { pid: 202, port: 8080 },
    { pid: 202, port: 9000 }
  ]);
});

test('forSessions walks child PID tree and ignores port 4600 & 8787', async () => {
  const lsofOut = [
    'p300',
    'n127.0.0.1:5173',
    'n*:4600',
    'n*:8787',
    'n*:80',
    'p999',
    'n127.0.0.1:4000'
  ].join('\n');
  const psOut = [
    '100 1',
    '200 100',
    '300 200',
    '999 1'
  ].join('\n');

  const scanner = createPortScanner({
    platform: 'darwin',
    execFileFn: (cmd, args, opts, cb) => {
      if (cmd === 'lsof') cb(null, lsofOut);
      else if (cmd === 'ps') cb(null, psOut);
      else cb(new Error('unexpected'));
    }
  });

  const map = await scanner.forSessions([
    { id: 's1', pid: 100 },
    { id: 's2', pid: 555 }
  ]);

  assert.deepEqual(map.get('s1'), [5173]);
  assert.deepEqual(map.get('s2'), []);
});

test('scan() caches results for cacheMs without re-spawning', async () => {
  let calls = 0;
  let tNow = 1000;

  const scanner = createPortScanner({
    platform: 'linux',
    cacheMs: 4000,
    now: () => tNow,
    execFileFn: (cmd, args, opts, cb) => {
      calls += 1;
      if (cmd === 'lsof') cb(null, 'p10\nn*:3000\n');
      else cb(null, '10 1\n');
    }
  });

  const first = await scanner.scan();
  assert.equal(calls, 2);
  assert.deepEqual(first.listeners, [{ pid: 10, port: 3000 }]);

  tNow = 3500;
  const second = await scanner.scan();
  assert.equal(calls, 2);
  assert.deepEqual(second.listeners, [{ pid: 10, port: 3000 }]);

  tNow = 5500;
  await scanner.scan();
  assert.equal(calls, 4);
});

test('summarizeLedger counts today runs, pass/fail, tokens, byBackend, ignores malformed lines', () => {
  const nowMs = Date.parse('2026-12-18T12:00:00Z');
  const lines = [
    JSON.stringify({ ts: '2026-12-17T23:59:00Z', backend: 'claude', exit: 0, input_tokens: 999, output_tokens: 999 }),
    'not valid json {{{',
    '',
    JSON.stringify({ ts: '2026-12-18T01:00:00Z', backend: 'claude', model: 'sonnet', exit: 0, input_tokens: 100, output_tokens: 50, duration_s: 1.5 }),
    JSON.stringify({ ts: '2026-12-18T02:00:00Z', backend: 'codex', model: 'o3', ok: false, input_tokens: 200, output_tokens: 30, duration_s: 2.0 }),
    JSON.stringify({ ts: '2026-12-18T03:00:00Z', backend: 'claude', is_error: false, input_tokens: 40, output_tokens: 10 })
  ].join('\n');

  const summary = summarizeLedger(lines, nowMs);
  assert.equal(summary.todayRuns, 3);
  assert.equal(summary.todayPass, 2);
  assert.equal(summary.todayFail, 1);
  assert.equal(summary.inputTokens, 340);
  assert.equal(summary.outputTokens, 90);
  assert.deepEqual(summary.byBackend, { claude: 2, codex: 1 });
  assert.equal(summary.recentGates.length, 4);
  assert.equal(summary.recentGates[1].ok, true);
  assert.equal(summary.recentGates[2].ok, false);
  assert.equal(summary.recentGates[2].durationS, 2.0);
});

test('createTelemetry handles missing ledger.jsonl and missing usages binary cleanly', async (t) => {
  const home = makeTempDir(t);
  const telemetry = createTelemetry({
    home,
    platform: 'linux',
    execFileFn: (cmd, args, opts, cb) => {
      const err = new Error('ENOENT');
      err.code = 'ENOENT';
      cb(err, '');
    }
  });

  const snap = await telemetry.snapshot();
  assert.equal(snap.ledger.todayRuns, 0);
  assert.equal(snap.ledger.todayPass, 0);
  assert.equal(snap.ledger.todayFail, 0);
  assert.deepEqual(snap.ledger.byBackend, {});
  assert.deepEqual(snap.ledger.recentGates, []);
  assert.equal(snap.quotasText, '');
  assert.equal(snap.onBattery, false);
  assert.equal(typeof snap.updatedAt, 'number');
});

test('createTelemetry caches quotasText for quotaTtlMs and detects onBattery from pmset', async (t) => {
  const home = makeTempDir(t);
  let tNow = 10000;
  let usagesCalls = 0;
  let pmsetCalls = 0;

  const telemetry = createTelemetry({
    home,
    platform: 'darwin',
    quotaTtlMs: 60000,
    now: () => tNow,
    execFileFn: (cmd, args, opts, cb) => {
      if (cmd === 'usages') {
        usagesCalls += 1;
        cb(null, `quota-${usagesCalls}`);
      } else if (cmd === 'pmset') {
        pmsetCalls += 1;
        cb(null, "Now drawing from 'Battery Power'\n -InternalBattery-0 82%; discharging\n");
      } else {
        cb(new Error('unexpected'));
      }
    }
  });

  const s1 = await telemetry.snapshot();
  assert.equal(s1.quotasText, 'quota-1');
  assert.equal(s1.onBattery, true);
  assert.equal(usagesCalls, 1);
  assert.equal(pmsetCalls, 1);

  tNow = 40000;
  const s2 = await telemetry.snapshot();
  assert.equal(s2.quotasText, 'quota-1');
  assert.equal(usagesCalls, 1);
  assert.equal(pmsetCalls, 1);

  tNow = 80000;
  const s3 = await telemetry.snapshot();
  assert.equal(s3.quotasText, 'quota-2');
  assert.equal(usagesCalls, 2);
  assert.equal(pmsetCalls, 2);
});

test('listAll() deduplicates ports cleanly', async () => {
  const lsofOut = [
    'p50',
    'n127.0.0.1:5173',
    'n127.0.0.1:5173',
    'n*:8080',
    'p60',
    'n[::1]:5173'
  ].join('\n');

  const scanner = createPortScanner({
    platform: 'darwin',
    execFileFn: (cmd, args, opts, cb) => {
      if (cmd === 'lsof') cb(null, lsofOut);
      else cb(null, '');
    }
  });

  const all = await scanner.listAll();
  assert.deepEqual(all, [
    { pid: 50, port: 5173 },
    { pid: 50, port: 8080 },
    { pid: 60, port: 5173 }
  ]);
  assert.deepEqual(parsePsParents('  50 1\n  60 50\n'), new Map([[50, 1], [60, 50]]));
});

test('win32: parseNetstatPorts extracts LISTENING TCP ports and PIDs (ignores ESTABLISHED)', () => {
  const netstatOut = [
    'Active Connections',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       4421',
    '  TCP    127.0.0.1:5174         127.0.0.1:59001        ESTABLISHED     4421',
    '  TCP    [::]:3000              [::]:0                 LISTENING       8812'
  ].join('\r\n');

  assert.deepEqual(parseNetstatPorts(netstatOut), [
    { pid: 4421, port: 5173 },
    { pid: 8812, port: 3000 }
  ]);
});

test('win32: createPortScanner runs netstat on win32 and maps port to session PID', async () => {
  const seenCmds = [];
  const netstatOut = [
    '  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       4421',
    '  TCP    127.0.0.1:4600         0.0.0.0:0              LISTENING       4421'
  ].join('\r\n');

  const scanner = createPortScanner({
    platform: 'win32',
    execFileFn: (cmd, args, opts, cb) => {
      seenCmds.push({ cmd, args });
      cb(null, netstatOut);
    }
  });

  const map = await scanner.forSessions([{ id: 'win-s1', pid: 4421 }]);
  assert.equal(seenCmds.length, 1);
  assert.equal(seenCmds[0].cmd, 'netstat');
  assert.deepEqual(seenCmds[0].args, ['-ano', '-p', 'tcp']);
  assert.deepEqual(map.get('win-s1'), [5173]);
});
