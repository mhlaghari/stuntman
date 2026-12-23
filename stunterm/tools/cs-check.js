'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const TEST_LINE_RE = /^\s*(not )?ok \d+ - (.*)$/;
const SKIP_RE = /(?:^|[^\\])#\s*SKIP\b/i;
const TODO_RE = /(?:^|[^\\])#\s*TODO\b/i;

function parseTap(text) {
  const counts = { pass: 0, fail: 0, skip: 0, todo: 0, win: 0 };
  const lines = String(text || '').split(/\r?\n/);

  for (const line of lines) {
    const match = TEST_LINE_RE.exec(line);
    if (!match) continue;

    const isNotOk = Boolean(match[1]);
    const desc = match[2];

    if (SKIP_RE.test(desc)) {
      counts.skip += 1;
      continue;
    }
    if (TODO_RE.test(desc)) {
      counts.todo += 1;
      continue;
    }
    if (isNotOk) {
      counts.fail += 1;
      continue;
    }

    counts.pass += 1;
    if (desc.includes('win32:')) {
      counts.win += 1;
    }
  }

  return counts;
}

function normalizePath(p) {
  return String(p).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
}

function isIgnoredScopePath(p) {
  return p.startsWith('.opencode/') || p.startsWith('.claude/');
}

function outOfScope(changed, allowed) {
  const allowedSet = new Set((allowed || []).map(normalizePath));
  const stray = new Set();

  for (const rawPath of changed || []) {
    const norm = normalizePath(rawPath);
    if (!norm || isIgnoredScopePath(norm)) continue;
    if (!allowedSet.has(norm)) {
      stray.add(norm);
    }
  }

  return Array.from(stray).sort();
}

function countLines(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  if (raw.length === 0) return 0;
  const trimmed = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
  return trimmed.split(/\r?\n/).length;
}

function checkFiles(files, opts = {}) {
  const rootDir = opts.rootDir || process.cwd();
  const maxLines = opts.maxLines ?? 300;
  const maxTestLines = opts.maxTestLines ?? 360;
  const errors = [];

  for (const file of files || []) {
    const fullPath = path.resolve(rootDir, file);
    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      errors.push(`missing file: ${file}`);
      continue;
    }

    if (!stat.isFile()) {
      errors.push(`not a file: ${file}`);
      continue;
    }

    const limit = file.endsWith('.test.js') ? maxTestLines : maxLines;
    const lines = countLines(fullPath);
    if (lines > limit) {
      errors.push(`line limit exceeded: ${file} (${lines} > ${limit})`);
    }
  }

  return errors;
}

function unquoteGitPath(p) {
  const s = p.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return s.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  return s;
}

function parsePorcelainOutput(stdout) {
  const paths = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (line.length < 4) continue;
    const body = line.slice(3);
    const arrowIdx = body.indexOf(' -> ');
    const target = arrowIdx !== -1 ? body.slice(arrowIdx + 4) : body;
    const unquoted = unquoteGitPath(target);
    if (unquoted) paths.push(unquoted);
  }
  return paths;
}

function splitCsv(val) {
  return String(val || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseArgs(argv) {
  const args = {
    testFiles: [],
    min: 0,
    win: 0,
    files: [],
    strictTree: false,
    base: null,
    maxLines: null
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--strict-tree') {
      args.strictTree = true;
      continue;
    }

    const eqIdx = token.indexOf('=');
    const flag = eqIdx !== -1 ? token.slice(0, eqIdx) : token;
    const nextVal = () => {
      if (eqIdx !== -1) return token.slice(eqIdx + 1);
      i += 1;
      if (i >= argv.length) throw new Error(`missing value for ${flag}`);
      return argv[i];
    };

    if (flag === '--test') {
      args.testFiles = splitCsv(nextVal());
    } else if (flag === '--files') {
      args.files = splitCsv(nextVal());
    } else if (flag === '--min') {
      args.min = Number(nextVal());
    } else if (flag === '--win') {
      args.win = Number(nextVal());
    } else if (flag === '--base') {
      args.base = nextVal();
    } else if (flag === '--max-lines') {
      args.maxLines = Number(nextVal());
    } else {
      throw new Error(`unknown flag: ${flag}`);
    }
  }

  if (args.testFiles.length === 0) throw new Error('missing --test');
  if (args.files.length === 0) throw new Error('missing --files');
  if (!Number.isInteger(args.min) || args.min < 0) throw new Error('invalid --min');
  if (!Number.isInteger(args.win) || args.win < 0) throw new Error('invalid --win');
  if (args.maxLines !== null && (!Number.isInteger(args.maxLines) || args.maxLines <= 0)) {
    throw new Error('invalid --max-lines');
  }

  return args;
}

function getStrictTreeChanged(rootDir, baseRef) {
  const statusRes = spawnSync('git', ['status', '--porcelain', '-uall'], {
    cwd: rootDir,
    encoding: 'utf8'
  });
  if (statusRes.error || statusRes.status !== 0) {
    return { error: `git status failed: ${(statusRes.stderr || '').trim() || 'unknown error'}` };
  }

  const diffRes = spawnSync('git', ['diff', '--name-only', `${baseRef}...HEAD`], {
    cwd: rootDir,
    encoding: 'utf8'
  });
  if (diffRes.error || diffRes.status !== 0) {
    return { error: `git diff failed: ${(diffRes.stderr || '').trim() || 'unknown error'}` };
  }

  const changed = [
    ...parsePorcelainOutput(statusRes.stdout),
    ...String(diffRes.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  ];
  return { changed };
}

function fail(reason) {
  console.log(`FAIL ${reason}`);
  return 1;
}

function runCli(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    return fail(err.message);
  }

  const rootDir = path.resolve(__dirname, '..', '..');
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  const testRes = spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', ...args.testFiles],
    { cwd: rootDir, encoding: 'utf8', env: childEnv }
  );

  const tap = parseTap(testRes.stdout);
  const fileOpts = { rootDir };
  if (args.maxLines !== null) {
    fileOpts.maxLines = args.maxLines;
    fileOpts.maxTestLines = Math.max(args.maxLines, 360);
  }
  const fileErrors = checkFiles(args.files, fileOpts);

  if (testRes.error) return fail(`test runner error: ${testRes.error.message}`);
  if (testRes.status !== 0) return fail(`test runner exited ${testRes.status}`);
  if (tap.fail > 0) return fail(`tap fail=${tap.fail}`);
  if (tap.skip > 0) return fail(`tap skip=${tap.skip}`);
  if (tap.todo > 0) return fail(`tap todo=${tap.todo}`);
  if (tap.pass < args.min) return fail(`pass=${tap.pass} < min=${args.min}`);
  if (tap.win < args.win) return fail(`win=${tap.win} < winMin=${args.win}`);
  if (fileErrors.length > 0) return fail(fileErrors.join('; '));

  if (args.strictTree) {
    const baseRef = args.base || process.env.CS_BASE || 'feat/callsheet';
    const treeRes = getStrictTreeChanged(rootDir, baseRef);
    if (treeRes.error) return fail(treeRes.error);
    const stray = outOfScope(treeRes.changed, args.files);
    if (stray.length > 0) return fail(`out of scope: ${stray.join(', ')}`);
  }

  console.log(`PASS pass=${tap.pass} win=${tap.win}`);
  return 0;
}

if (require.main === module) {
  process.exitCode = runCli(process.argv.slice(2));
}

module.exports = { parseTap, outOfScope, checkFiles, runCli };
