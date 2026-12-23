'use strict';

const childProcess = require('node:child_process');

const SOURCES = Object.freeze(['unstaged', 'staged', 'branch', 'last-turn']);
const DIFF_HEADER_RE = /^diff --git a\/(.+?) b\/(.+)$/;

function makeError(status, code, message) {
  const err = new Error(message || code);
  err.status = status;
  err.code = code;
  return err;
}

function unquoteGitPath(p) {
  const s = String(p || '').trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return s.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  return s;
}

function parseUnifiedDiff(text) {
  const raw = String(text || '');
  const lines = raw.split(/\r?\n/);
  const files = [];
  let cur = null;

  function flush() {
    if (!cur) return;
    files.push({
      path: cur.path,
      status: cur.status,
      additions: cur.additions,
      deletions: cur.deletions,
      patch: cur.lines.join('\n'),
    });
    cur = null;
  }

  for (const line of lines) {
    const match = DIFF_HEADER_RE.exec(line);
    if (match) {
      flush();
      cur = {
        aPath: match[1],
        path: match[2],
        status: 'modified',
        additions: 0,
        deletions: 0,
        lines: [line],
      };
      continue;
    }
    if (!cur) continue;
    cur.lines.push(line);
    if (line === '--- /dev/null') {
      cur.status = 'added';
    } else if (line === '+++ /dev/null') {
      cur.status = 'deleted';
      cur.path = cur.aPath;
    } else if (line.startsWith('+') && !line.startsWith('+++')) {
      cur.additions += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      cur.deletions += 1;
    }
  }
  flush();

  let additions = 0;
  let deletions = 0;
  for (const f of files) {
    additions += f.additions;
    deletions += f.deletions;
  }

  return {
    files,
    summary: { files: files.length, additions, deletions },
  };
}

function runGit(execFileFn, args, maxBuffer) {
  return new Promise((resolve, reject) => {
    const opts = { windowsHide: true, timeout: 5000, maxBuffer };
    execFileFn('git', args, opts, (err, stdout, stderr) => {
      if (err) {
        if (stderr && !err.stderr) err.stderr = stderr;
        reject(err);
        return;
      }
      resolve(String(stdout || ''));
    });
  });
}

function parseUntracked(porcelain) {
  const untracked = [];
  for (const line of String(porcelain || '').split(/\r?\n/)) {
    if (line.startsWith('?? ')) {
      const p = unquoteGitPath(line.slice(3));
      if (p) untracked.push(p);
    }
  }
  return untracked;
}

async function getDiff({
  cwd,
  source = 'unstaged',
  execFileFn = childProcess.execFile,
  maxBytes = 256 * 1024,
} = {}) {
  if (!SOURCES.includes(source)) {
    throw makeError(400, 'bad_source', `Invalid diff source: ${source}`);
  }

  const maxBuffer = Math.max(maxBytes * 2, 1024 * 1024);
  let porcelain = '';
  try {
    porcelain = await runGit(execFileFn, ['-C', cwd, 'status', '--porcelain', '-uall'], maxBuffer);
  } catch (err) {
    const msg = `${err.stderr || ''} ${err.message || ''}`;
    if (/not a git repository/i.test(msg)) {
      throw makeError(400, 'not_a_repo', 'Not a git repository');
    }
    if (/cannot change to/i.test(msg)) throw makeError(404, 'folder_missing', 'Folder does not exist');
    throw err;
  }

  let rawDiff = '';
  if (source === 'unstaged') {
    rawDiff = await runGit(execFileFn, ['-C', cwd, 'diff', '--no-color', '--unified=3'], maxBuffer);
  } else if (source === 'staged') {
    rawDiff = await runGit(execFileFn, ['-C', cwd, 'diff', '--cached', '--no-color', '--unified=3'], maxBuffer);
  } else if (source === 'branch') {
    try {
      rawDiff = await runGit(execFileFn, ['-C', cwd, 'diff', '--no-color', '--unified=3', 'main...HEAD'], maxBuffer);
    } catch {
      rawDiff = await runGit(execFileFn, ['-C', cwd, 'diff', '--no-color', '--unified=3', 'HEAD~1..HEAD'], maxBuffer);
    }
  } else if (source === 'last-turn') {
    const ref = porcelain.trim().length > 0 ? 'HEAD' : 'HEAD~1..HEAD';
    rawDiff = await runGit(execFileFn, ['-C', cwd, 'diff', '--no-color', '--unified=3', ref], maxBuffer);
  }

  const buf = Buffer.from(rawDiff, 'utf8');
  const truncated = buf.length > maxBytes;
  const text = truncated ? buf.subarray(0, maxBytes).toString('utf8') : rawDiff;
  const parsed = parseUnifiedDiff(text);

  if (source === 'unstaged' || source === 'last-turn') {
    const seen = new Set(parsed.files.map((f) => f.path));
    for (const p of parseUntracked(porcelain)) {
      if (!seen.has(p)) {
        seen.add(p);
        parsed.files.push({
          path: p,
          status: 'untracked',
          additions: 0,
          deletions: 0,
          patch: '',
        });
      }
    }
    parsed.summary.files = parsed.files.length;
  }

  return {
    cwd,
    source,
    truncated,
    summary: parsed.summary,
    files: parsed.files,
  };
}

module.exports = { getDiff, parseUnifiedDiff, SOURCES };
