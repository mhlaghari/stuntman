'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { parseTap, outOfScope, checkFiles } = require('../tools/cs-check');

const CS_CHECK_PATH = path.resolve(__dirname, '..', 'tools', 'cs-check.js');

test('parseTap counts passing TAP sample', () => {
  const tap = [
    'TAP version 13',
    '# Subtest: alpha',
    'ok 1 - alpha',
    'ok 2 - beta',
    '1..2'
  ].join('\n');

  assert.deepEqual(parseTap(tap), {
    pass: 2,
    fail: 0,
    skip: 0,
    todo: 0,
    win: 0
  });
});

test('parseTap counts failing TAP sample', () => {
  const tap = [
    'TAP version 13',
    'ok 1 - passes',
    'not ok 2 - fails',
    '  ---',
    '  error: boom',
    '  ...',
    '1..2'
  ].join('\n');

  assert.deepEqual(parseTap(tap), {
    pass: 1,
    fail: 1,
    skip: 0,
    todo: 0,
    win: 0
  });
});

test('parseTap excludes # SKIP and # TODO from pass and increments skip/todo', () => {
  const tap = [
    'TAP version 13',
    'ok 1 - normal pass',
    'ok 2 - win32: skipped test # SKIP not on windows',
    'ok 3 - win32: todo test # todo pending',
    'not ok 4 - known todo failure # TODO fix later',
    '1..4'
  ].join('\n');

  assert.deepEqual(parseTap(tap), {
    pass: 1,
    fail: 0,
    skip: 1,
    todo: 2,
    win: 0
  });
});

test('parseTap counts indented subtests and win32: tests', () => {
  const tap = [
    'TAP version 13',
    '# Subtest: suite',
    '    ok 1 - inner pass',
    '    ok 2 - win32: inner win pass',
    '    1..2',
    'ok 1 - suite',
    'ok 2 - win32: top win pass',
    '1..2'
  ].join('\n');

  assert.deepEqual(parseTap(tap), {
    pass: 4,
    fail: 0,
    skip: 0,
    todo: 0,
    win: 2
  });
});

test('outOfScope returns empty array when all changed files are allowed (ignoring .opencode/)', () => {
  const changed = [
    './stunterm/tools/cs-check.js',
    'stunterm/test/cs-check.test.js',
    '.opencode/state/session.json',
    '.claude/settings.local.json'
  ];
  const allowed = [
    'stunterm/tools/cs-check.js',
    './stunterm/test/cs-check.test.js'
  ];

  assert.deepEqual(outOfScope(changed, allowed), []);
});

test('outOfScope finds stray files', () => {
  const changed = [
    'stunterm/tools/cs-check.js',
    'stunterm/package.json',
    'README.md'
  ];
  const allowed = ['stunterm/tools/cs-check.js'];

  assert.deepEqual(outOfScope(changed, allowed), [
    'README.md',
    'stunterm/package.json'
  ]);
});

test('win32: backslash paths equal slash paths in outOfScope', () => {
  const changed = [
    '.\\stunterm\\tools\\cs-check.js',
    'stunterm\\test\\cs-check.test.js'
  ];
  const allowed = [
    'stunterm/tools/cs-check.js',
    'stunterm/test/cs-check.test.js'
  ];

  assert.deepEqual(outOfScope(changed, allowed), []);
});

test('checkFiles validates existence and line limits', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-check-files-'));
  try {
    const shortFile = path.join(tmpDir, 'short.js');
    const longFile = path.join(tmpDir, 'long.js');
    fs.writeFileSync(shortFile, 'a\nb\nc\n', 'utf8');
    fs.writeFileSync(longFile, 'x\n'.repeat(12), 'utf8');

    const errs = checkFiles([shortFile, longFile, path.join(tmpDir, 'missing.js')], {
      rootDir: tmpDir,
      maxLines: 5,
      maxTestLines: 10
    });

    assert.equal(errs.length, 2);
    assert.match(errs[0], /line limit exceeded/);
    assert.match(errs[1], /missing file/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI end-to-end passes on passing test file and fails on # SKIP test file', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-check-e2e-'));
  try {
    const passFile = path.join(tmpDir, 'pass.test.js');
    const skipFile = path.join(tmpDir, 'skip.test.js');

    fs.writeFileSync(
      passFile,
      [
        "'use strict';",
        "const test = require('node:test');",
        "const assert = require('node:assert/strict');",
        "test('ok', () => assert.equal(1, 1));",
        "test('win32: ok', () => assert.equal(2, 2));"
      ].join('\n'),
      'utf8'
    );

    fs.writeFileSync(
      skipFile,
      [
        "'use strict';",
        "const test = require('node:test');",
        "test('skipped', { skip: 'reason' }, () => {});"
      ].join('\n'),
      'utf8'
    );

    const passRun = spawnSync(
      process.execPath,
      [CS_CHECK_PATH, '--test', passFile, '--min', '2', '--win', '1', '--files', passFile],
      { encoding: 'utf8' }
    );
    assert.equal(passRun.status, 0, passRun.stdout + passRun.stderr);
    assert.match(passRun.stdout.trim(), /^PASS pass=2 win=1$/);

    const skipRun = spawnSync(
      process.execPath,
      [CS_CHECK_PATH, '--test', skipFile, '--min', '0', '--files', skipFile],
      { encoding: 'utf8' }
    );
    assert.equal(skipRun.status, 1, skipRun.stdout + skipRun.stderr);
    assert.match(skipRun.stdout.trim(), /^FAIL tap skip=1$/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
