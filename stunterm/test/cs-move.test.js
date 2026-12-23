'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { moveSession } = require('../src/node/move');

function setup(t, { session = {}, ps = '', connected = true, dies = true, resume } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-move-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, '.claude', 'projects', '-work-app');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'abc.jsonl'), '{}');
  const log = [];
  let alive = true;
  const live = { state: 'idle', pid: 50, cwd: '/work/app', carrier: { kind: 'cmux', id: 'p' }, ...session };
  const run = () => moveSession('mac~claude-agents~abc', {
    home, platform: 'darwin', waitMs: 150,
    registry: { liveSession: async () => ({ sessionId: 'abc', session: { vendor: "claude", ...live } }) },
    hc: {
      connected: () => connected,
      resumeSession: resume || (async (x) => { log.push(['resume', x.cwd, x.argv.join(' '), alive]); return { id: 't9' }; }),
    },
    execFileFn: (_b, _a, _o, cb) => cb(null, ps),
    kill: (pid, sig) => {
      if (sig) { log.push([sig, pid]); alive = !dies; }
      else if (!alive) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    },
  });
  return { run, log };
}

test('move closes the session first, then resumes the same conversation', async (t) => {
  const { run, log } = setup(t, { ps: '50 1 claude\n51 50 npm exec some-mcp\n60 1 /bin/zsh -c source /me/.claude/shell-snapshots/x.sh' });
  assert.deepEqual(await run(), { id: 't9' });
  assert.deepEqual(log, [['SIGTERM', 50], ['resume', '/work/app', 'claude --resume abc', false]]);
});

test('move leaves the session alone when it could lose work or not come back', async (t) => {
  const cases = {
    no_terminal: { connected: false },
    not_idle: { session: { state: 'working' } },
    already_here: { session: { carrier: { kind: 'hc', id: 't1' } } },
    not_resumable: { session: { cwd: '/work/elsewhere' } },
    background_work: { ps: '50 1 claude\n51 50 /bin/sh -c wrapper\n52 51 /bin/zsh -c source /me/.claude/shell-snapshots/x.sh && npm run dev' },
  };
  for (const [code, options] of Object.entries(cases)) {
    const { run, log } = setup(t, options);
    await assert.rejects(run, (err) => err.code === code, code);
    assert.deepEqual(log, [], code);
  }
});

test('move never opens a second copy while the first is still running', async (t) => {
  const { run, log } = setup(t, { dies: false });
  await assert.rejects(run, (err) => err.code === 'still_running');
  assert.deepEqual(log, [['SIGTERM', 50]]);
});

test('move says so when the session closed but did not reopen', async (t) => {
  const { run } = setup(t, { resume: async () => { throw new Error('x'); } });
  await assert.rejects(run, (err) => err.code === 'move_unfinished');
});
