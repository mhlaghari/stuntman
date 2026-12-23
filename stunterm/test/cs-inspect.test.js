'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');

const { getDiff, parseUnifiedDiff, SOURCES } = require('../src/node/diff.js');
const { listDocs, readDoc, watchDocs, isInsideRoot } = require('../src/node/markdown.js');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-inspect-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('1. parseUnifiedDiff parses modified, added, and deleted hunks and sums additions/deletions', () => {
  const sample = [
    'diff --git a/src/a.js b/src/a.js',
    'index 1111111..2222222 100644',
    '--- a/src/a.js',
    '+++ b/src/a.js',
    '@@ -1,2 +1,3 @@',
    ' const x = 1;',
    '-const y = 2;',
    '+const y = 3;',
    '+const z = 4;',
    'diff --git a/src/new.js b/src/new.js',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/src/new.js',
    '@@ -0,0 +1,2 @@',
    '+line1',
    '+line2',
    'diff --git a/src/old.js b/src/old.js',
    'deleted file mode 100644',
    '--- a/src/old.js',
    '+++ /dev/null',
    '@@ -1,1 +0,0 @@',
    '-gone',
  ].join('\n');

  const res = parseUnifiedDiff(sample);
  assert.equal(res.files.length, 3);
  assert.deepEqual(res.summary, { files: 3, additions: 4, deletions: 2 });

  assert.equal(res.files[0].path, 'src/a.js');
  assert.equal(res.files[0].status, 'modified');
  assert.equal(res.files[0].additions, 2);
  assert.equal(res.files[0].deletions, 1);

  assert.equal(res.files[1].path, 'src/new.js');
  assert.equal(res.files[1].status, 'added');
  assert.equal(res.files[1].additions, 2);
  assert.equal(res.files[1].deletions, 0);

  assert.equal(res.files[2].path, 'src/old.js');
  assert.equal(res.files[2].status, 'deleted');
  assert.equal(res.files[2].additions, 0);
  assert.equal(res.files[2].deletions, 1);
});

test('2. getDiff (unstaged) returns modified hunks + untracked porcelain files', async () => {
  const calls = [];
  const execFileFn = (cmd, args, opts, cb) => {
    calls.push({ cmd, args, opts });
    if (args.includes('status')) {
      cb(null, ' M src/a.js\n?? notes.md\n', '');
      return;
    }
    const diff = [
      'diff --git a/src/a.js b/src/a.js',
      '--- a/src/a.js',
      '+++ b/src/a.js',
      '@@ -1 +1 @@',
      '-old',
      '+new',
    ].join('\n');
    cb(null, diff, '');
  };

  const res = await getDiff({ cwd: '/repo', source: 'unstaged', execFileFn });
  assert.equal(res.cwd, '/repo');
  assert.equal(res.source, 'unstaged');
  assert.equal(res.truncated, false);
  assert.deepEqual(res.summary, { files: 2, additions: 1, deletions: 1 });
  assert.equal(res.files[0].status, 'modified');
  assert.deepEqual(res.files[1], {
    path: 'notes.md',
    status: 'untracked',
    additions: 0,
    deletions: 0,
    patch: '',
  });
  assert.equal(calls[0].opts.windowsHide, true);
});

test('3. getDiff (staged and last-turn) invokes right git args; bad source throws 400 bad_source', async () => {
  assert.deepEqual(SOURCES, ['unstaged', 'staged', 'branch', 'last-turn']);

  await assert.rejects(
    () => getDiff({ cwd: '/repo', source: 'invalid', execFileFn: () => {} }),
    (err) => err.code === 'bad_source' && err.status === 400
  );

  const stagedCalls = [];
  await getDiff({
    cwd: '/repo',
    source: 'staged',
    execFileFn: (_cmd, args, _opts, cb) => {
      stagedCalls.push(args);
      cb(null, '', '');
    },
  });
  assert.deepEqual(stagedCalls[1], ['-C', '/repo', 'diff', '--cached', '--no-color', '--unified=3']);

  const dirtyLastTurnCalls = [];
  await getDiff({
    cwd: '/repo',
    source: 'last-turn',
    execFileFn: (_cmd, args, _opts, cb) => {
      dirtyLastTurnCalls.push(args);
      cb(null, args.includes('status') ? ' M file.js\n' : '', '');
    },
  });
  assert.deepEqual(dirtyLastTurnCalls[1], ['-C', '/repo', 'diff', '--no-color', '--unified=3', 'HEAD']);

  const cleanLastTurnCalls = [];
  await getDiff({
    cwd: '/repo',
    source: 'last-turn',
    execFileFn: (_cmd, args, _opts, cb) => {
      cleanLastTurnCalls.push(args);
      cb(null, '', '');
    },
  });
  assert.deepEqual(cleanLastTurnCalls[1], ['-C', '/repo', 'diff', '--no-color', '--unified=3', 'HEAD~1..HEAD']);
});

test('4. getDiff on non-git folder throws 400 not_a_repo', async () => {
  const execFileFn = (_cmd, _args, _opts, cb) => {
    const err = new Error('Command failed');
    err.stderr = 'fatal: not a git repository (or any of the parent directories): .git';
    cb(err, '', err.stderr);
  };

  await assert.rejects(
    () => getDiff({ cwd: '/tmp/not-a-repo', execFileFn }),
    (err) => err.code === 'not_a_repo' && err.status === 400
  );
});

test('5. getDiff sets truncated: true when diff exceeds maxBytes', async () => {
  const bigDiff = [
    'diff --git a/big.txt b/big.txt',
    '--- a/big.txt',
    '+++ b/big.txt',
    '@@ -1 +1 @@',
    `+${'x'.repeat(300)}`,
  ].join('\n');

  const execFileFn = (_cmd, args, _opts, cb) => {
    if (args.includes('status')) {
      cb(null, '', '');
      return;
    }
    cb(null, bigDiff, '');
  };

  const res = await getDiff({ cwd: '/repo', source: 'unstaged', execFileFn, maxBytes: 120 });
  assert.equal(res.truncated, true);
  assert.equal(res.files.length, 1);
  assert.ok(Buffer.byteLength(res.files[0].patch, 'utf8') <= 120);
});

test('6. listDocs finds HANDOFF.md, SPEC.md, docs/a.md, and vault decisions/*.md', (t) => {
  const root = makeTempDir(t);
  const vault = makeTempDir(t);

  fs.writeFileSync(path.join(root, 'HANDOFF.md'), '# Handoff\n');
  fs.writeFileSync(path.join(root, 'SPEC.md'), '# Spec\n');
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'a.md'), '# Doc A\n');

  fs.mkdirSync(path.join(vault, 'decisions'), { recursive: true });
  fs.writeFileSync(path.join(vault, 'decisions', '2026-01-01-arch.md'), '# Decision\n');

  const docs = listDocs({ roots: [root], vaultDir: vault });
  const relPaths = docs.map((d) => `${d.source}:${d.relPath}`);

  assert.ok(relPaths.includes('project:HANDOFF.md'));
  assert.ok(relPaths.includes('project:SPEC.md'));
  assert.ok(relPaths.includes('project:docs/a.md'));
  assert.ok(relPaths.includes('vault:decisions/2026-01-01-arch.md'));
});

test('7. readDoc reads allowed .md file and returns content + mtimeMs', (t) => {
  const root = makeTempDir(t);
  const filePath = path.join(root, 'SPEC.md');
  fs.writeFileSync(filePath, '# Hello\nWorld\n');

  const doc = readDoc({ allowedRoots: [root], targetPath: filePath });
  assert.equal(doc.path, fs.realpathSync(filePath));
  assert.equal(doc.content, '# Hello\nWorld\n');
  assert.equal(typeof doc.mtimeMs, 'number');
  assert.equal(doc.size, Buffer.byteLength('# Hello\nWorld\n'));
});

test('8. readDoc rejects ../../etc/passwd, non-.md files, and symlink pointing outside allowedRoots with 403 forbidden_path', (t) => {
  const root = makeTempDir(t);
  const outside = makeTempDir(t);

  const txtFile = path.join(root, 'notes.txt');
  fs.writeFileSync(txtFile, 'plain text');

  const outsideMd = path.join(outside, 'secret.md');
  fs.writeFileSync(outsideMd, '# Secret\n');
  const symlinkMd = path.join(root, 'link.md');
  fs.symlinkSync(outsideMd, symlinkMd);

  assert.throws(
    () => readDoc({ allowedRoots: [root], targetPath: path.join(root, '../../etc/passwd') }),
    (err) => err.code === 'forbidden_path' && err.status === 403
  );

  assert.throws(
    () => readDoc({ allowedRoots: [root], targetPath: txtFile }),
    (err) => err.code === 'forbidden_path' && err.status === 403
  );

  assert.throws(
    () => readDoc({ allowedRoots: [root], targetPath: symlinkMd }),
    (err) => err.code === 'forbidden_path' && err.status === 403
  );
});

test('9. watchDocs emits doc.changed when a .md file is edited and cleans up on close()', async (t) => {
  const root = makeTempDir(t);
  const mdFile = path.join(root, 'STATUS.md');
  fs.writeFileSync(mdFile, '# Initial\n');

  const bus = new EventEmitter();
  const watcher = watchDocs({ roots: [root], bus, debounceMs: 50 });
  t.after(() => watcher.close());

  const eventPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for doc.changed')), 3000);
    bus.once('event', (evt) => {
      clearTimeout(timer);
      resolve(evt);
    });
  });

  await new Promise((r) => setTimeout(r, 50));
  fs.writeFileSync(mdFile, '# Updated\n');

  const evt = await eventPromise;
  assert.equal(evt.type, 'doc.changed');
  assert.equal(evt.path, mdFile);

  watcher.close();
});

test('10. win32: isInsideRoot enforces backslash boundary (C:\\Work\\App does not match C:\\Work\\App-2)', () => {
  assert.equal(isInsideRoot('C:\\Work\\App\\README.md', 'C:\\Work\\App', 'win32'), true);
  assert.equal(isInsideRoot('c:\\work\\app\\docs\\a.md', 'C:\\Work\\App\\', 'win32'), true);
  assert.equal(isInsideRoot('C:\\Work\\App', 'C:\\Work\\App', 'win32'), true);
  assert.equal(isInsideRoot('C:\\Work\\App-2\\README.md', 'C:\\Work\\App', 'win32'), false);
  assert.equal(isInsideRoot('C:\\Work\\App-2', 'C:\\Work\\App', 'win32'), false);
});
