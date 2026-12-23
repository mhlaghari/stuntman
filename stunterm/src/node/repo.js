'use strict';

const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { makeError } = require('./adapter-contract');

const TTL_MS = 30000;

function git(args, timeout = 3000) {
  return new Promise((resolve, reject) => {
    childProcess.execFile('git', args, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr: String(stderr || '') }));
      else resolve(String(stdout).trim());
    });
  });
}

// Branch and main checkout for a folder. get() answers from memory so a slow
// disk never delays the session list; changed() fires when a lookup lands.
function createRepoInfo({ now = Date.now, changed = () => {}, gitFn = git } = {}) {
  const cache = new Map();

  async function lookup(cwd, entry) {
    let info = null;
    try {
      const [common, top, branch] = (await gitFn(['--no-optional-locks', '-C', cwd, 'rev-parse', '--path-format=absolute',
        '--git-common-dir', '--show-toplevel', '--abbrev-ref', 'HEAD'])).split(/\r?\n/);
      const main = path.basename(common) === '.git' ? path.dirname(common) : top;
      info = { root: main, branch: branch === 'HEAD' ? 'detached' : branch, worktree: path.resolve(main) !== path.resolve(top) };
    } catch { /* not a repository, or no commit yet */ }
    const differs = JSON.stringify(info) !== JSON.stringify(entry.info);
    Object.assign(entry, { info, expires: now() + TTL_MS, pending: false });
    if (differs) changed();
  }

  return {
    get(cwd) {
      if (!cwd) return null;
      let entry = cache.get(cwd);
      if (!entry) cache.set(cwd, entry = { info: null, expires: 0, pending: false });
      if (!entry.pending && now() >= entry.expires) {
        entry.pending = true;
        lookup(cwd, entry);
      }
      return entry.info;
    },
  };
}

// A new branch in its own folder, so parallel agents never share a checkout.
async function createWorktree({ cwd, branch, dir, gitFn = git }) {
  const name = String(branch || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(name)) throw makeError('bad_branch', 'Invalid branch name', 400);
  try { await gitFn(['check-ref-format', '--branch', name]); }
  catch { throw makeError('bad_branch', 'Invalid branch name', 400); }
  let top;
  try { top = await gitFn(['-C', cwd, 'rev-parse', '--show-toplevel']); }
  catch { throw makeError('not_a_repo', 'Not a git repository', 400); }
  const target = path.join(dir, path.basename(top), name.replace(/\//g, '-'));
  if (fs.existsSync(target)) throw makeError('branch_exists', 'Worktree already exists', 409);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    await gitFn(['-C', top, 'worktree', 'add', '-b', name, target, 'HEAD'], 60000);
  } catch (err) {
    if (/already exists/i.test(err.stderr)) throw makeError('branch_exists', 'Branch already exists', 409);
    throw makeError('worktree_failed', err.stderr || err.message, 500);
  }
  return target;
}

module.exports = { git, createRepoInfo, createWorktree };
