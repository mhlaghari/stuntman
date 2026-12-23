'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { buildState } = require('../src/main/model.js');

function terminals() {
  return new Map([
    ['t1', {
      address: 't1',
      name: 'alpha',
      cwd: 'C:\\work\\alpha',
      state: 'running',
      foreground: { pid: 1111, name: 'codex.exe', argv: ['codex.exe'], cwd: 'C:\\work\\alpha' },
      status: { state: 'working', app: 'codex' },
    }],
    ['t2', {
      address: 't2',
      name: 'beta',
      cwd: 'C:\\work\\beta',
      state: 'running',
      foreground: { pid: 2222, name: 'powershell.exe', argv: ['powershell.exe'], cwd: 'C:\\work\\beta' },
    }],
  ]);
}

const rootOf = (folder) => folder;

test('buildState with two projects', () => {
  const state = buildState({ connected: true, error: '', terminals: terminals(), rootOf });
  assert.equal(state.connected, true);
  assert.equal(state.error, '');
  assert.deepEqual(state.projects.map((p) => p.name), ['alpha', 'beta']);
  const [alpha, beta] = state.projects;
  assert.deepEqual(alpha.terminals.map((t) => t.address), ['t1']);
  assert.equal(alpha.terminals[0].label, 'alpha');
  assert.equal(alpha.terminals[0].state, 'working');
  assert.equal(beta.terminals[0].label, 'beta');
  assert.equal(beta.terminals[0].state, '');
});

test('after down nothing shows as live', () => {
  const state = buildState({
    connected: false,
    error: 'child exited (code=1, signal=null)',
    terminals: terminals(),
    rootOf,
  });
  assert.equal(state.connected, false);
  assert.equal(state.error, 'child exited (code=1, signal=null)');
  for (const project of state.projects) {
    for (const terminal of project.terminals) {
      assert.equal(terminal.state, '');
      assert.equal(terminal.note, '');
    }
  }
});

test('app.js is sandboxed and index.html has the CSP', () => {
  const appSrc = readFileSync(join(__dirname, '..', 'src', 'main', 'app.js'), 'utf8');
  assert.ok(appSrc.includes('contextIsolation: true'));
  assert.ok(appSrc.includes('sandbox: true'));
  assert.ok(appSrc.includes('nodeIntegration: false'));
  const html = readFileSync(join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.includes(
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; connect-src \'self\' http://127.0.0.1:*; img-src \'self\' data:; font-src \'self\'">'
  ));
});