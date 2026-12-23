'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const childProcess = require('node:child_process');

const NAME_RE = /^[a-z0-9][a-z0-9.-]*$/;

function validateName(name) {
  if (typeof name !== 'string' || !NAME_RE.test(name) || name.includes('..')) {
    const err = new Error('invalid store file name: ' + String(name));
    err.code = 'bad_name';
    throw err;
  }
  return name;
}

function stateDir({ env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  if (env && typeof env.CS_HOME === 'string' && env.CS_HOME.length > 0) {
    return env.CS_HOME;
  }
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  return join(home, '.stuntman', 'callsheet');
}

function openStore(
  dir,
  {
    platform = process.platform,
    execFileSyncFn = childProcess.execFileSync,
    renameFn = fs.renameSync,
    now = Date.now,
    maxAuditBytes = 2 * 1024 * 1024,
  } = {}
) {
  let aclApplied = false;
  let seq = 0;

  function filePath(name) {
    validateName(name);
    return path.join(dir, name);
  }

  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (platform === 'win32' && !aclApplied) {
      aclApplied = true;
      const principal = (process.env.USERNAME || '*S-1-3-4') + ':(OI)(CI)F';
      try {
        execFileSyncFn(
          'icacls',
          [dir, '/inheritance:r', '/grant:r', principal],
          { windowsHide: true, stdio: 'ignore' }
        );
      } catch {
        // Best-effort ACL tightening on Windows.
      }
    }
  }

  function atomicWrite(name, contentStr) {
    const target = filePath(name);
    ensureDir();
    seq += 1;
    const tmp = `${target}.tmp-${process.pid}-${seq}`;
    fs.writeFileSync(tmp, contentStr, { encoding: 'utf8', mode: 0o600 });

    for (let attempt = 0; ; attempt += 1) {
      try {
        renameFn(tmp, target);
        return;
      } catch (err) {
        const retryable = err && (err.code === 'EPERM' || err.code === 'EBUSY');
        if (retryable && attempt < 3) {
          continue;
        }
        try {
          fs.unlinkSync(tmp);
        } catch {
          // Ignore cleanup errors.
        }
        throw err;
      }
    }
  }

  function write(name, value) {
    atomicWrite(name, JSON.stringify(value, null, 2) + '\n');
  }

  function read(name, fallback) {
    const target = filePath(name);
    let raw;
    try {
      raw = fs.readFileSync(target, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return fallback;
      }
      throw err;
    }

    try {
      return JSON.parse(raw);
    } catch (err) {
      if (err instanceof SyntaxError) {
        try {
          renameFn(target, `${target}.corrupt-${now()}`);
        } catch {
          // Best-effort quarantine of corrupt file.
        }
        return fallback;
      }
      throw err;
    }
  }

  function writeText(name, text) {
    atomicWrite(name, String(text));
  }

  function readText(name, fallback = '') {
    const target = filePath(name);
    try {
      return fs.readFileSync(target, 'utf8').replace(/[\r\n]+$/, '');
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return fallback;
      }
      throw err;
    }
  }

  function appendJsonl(name, obj) {
    const target = filePath(name);
    ensureDir();
    try {
      const st = fs.statSync(target);
      if (st.size >= maxAuditBytes) {
        try {
          renameFn(target, `${target}.1`);
        } catch {
          // Best-effort rotation.
        }
      }
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        throw err;
      }
    }

    const line = JSON.stringify(Object.assign({ ts: now() }, obj)) + '\n';
    fs.appendFileSync(target, line, { encoding: 'utf8', mode: 0o600 });
  }

  return {
    dir,
    path: filePath,
    read,
    write,
    readText,
    writeText,
    appendJsonl,
  };
}

module.exports = {
  stateDir,
  openStore,
  validateName,
};
