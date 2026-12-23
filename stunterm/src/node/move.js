'use strict';

const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { makeError } = require('./adapter-contract');
const { buildResumeArgv } = require('./search');
const { findTranscript } = require('./transcript');

// Commands the agent started and left running. Closing it would stop them.
const COMMAND = { claude: /\/shell-snapshots\//, codex: /(^|\/)(ba|z)?sh -l?c / };

function hasBackgroundWork(pid, vendor, execFileFn) {
  return new Promise((resolve, reject) => {
    execFileFn('/bin/ps', ['-axo', 'pid=,ppid=,command='], { timeout: 3000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(makeError('move_check_failed', 'Could not list processes', 500));
      const rows = String(stdout).split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean);
      const family = new Set([String(pid)]);
      for (let size = 0; size !== family.size;) {
        size = family.size;
        for (const [, id, parent] of rows) if (family.has(parent)) family.add(id);
      }
      resolve(rows.some(([, id, , command]) => id !== String(pid) && family.has(id) && COMMAND[vendor].test(command)));
    });
  });
}

function isRunning(pid, kill) {
  try { kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

// Close an idle Claude or Codex session in its own terminal and resume the same
// conversation in herdr-core. Every check comes before the close.
async function moveSession(id, {
  registry, hc, home = os.homedir(), platform = process.platform,
  execFileFn = childProcess.execFile, kill = process.kill.bind(process), waitMs = 10000,
}) {
  if (platform === 'win32') throw makeError('unsupported', 'Move is not available on Windows', 409);
  if (!hc?.connected()) throw makeError('no_terminal', 'herdr-core is not connected', 409);
  const { session, sessionId } = await registry.liveSession(id);
  if (!COMMAND[session.vendor]) throw makeError('unsupported', 'This agent cannot move', 409);
  if (session.carrier?.kind === 'hc') throw makeError('already_here', 'Already in herdr-core', 409);
  if (session.state !== 'idle' || !session.pid) throw makeError('not_idle', 'Session is not idle', 409);
  const argv = buildResumeArgv({ vendor: session.vendor, sessionId });
  const file = session.vendor === 'claude' && await findTranscript(home, sessionId, session.cwd);
  // Claude resumes a conversation only from the folder it belongs to.
  if (session.vendor === 'claude' && (!file || path.basename(path.dirname(file)) !== session.cwd.replace(/[^A-Za-z0-9]/g, '-'))) {
    throw makeError('not_resumable', 'No saved conversation for this folder', 409);
  }
  if (await hasBackgroundWork(session.pid, session.vendor, execFileFn)) throw makeError('background_work', 'Session has background commands', 409);

  kill(session.pid, 'SIGTERM');
  for (const end = Date.now() + waitMs; isRunning(session.pid, kill);) {
    if (Date.now() > end) throw makeError('still_running', 'The agent did not close', 409);
    await new Promise((r) => setTimeout(r, 100));
  }
  try {
    return await hc.resumeSession({ cwd: session.cwd, argv });
  } catch {
    throw makeError('move_unfinished', 'Closed, but not resumed', 502);
  }
}

module.exports = { moveSession };
