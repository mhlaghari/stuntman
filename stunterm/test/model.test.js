'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { applyEvent, describe, projectRoot, groupByProject, buildState } = require('../src/main/model.js');

function record(overrides) {
  return Object.assign({
    address: 't1',
    name: 't1',
    cwd: 'C:\\work\\chit',
    state: 'running',
    foreground: { pid: 1111, name: 'codex.exe', argv: ['codex.exe'], cwd: 'C:\\work\\chit' },
    status: { state: 'working', app: 'codex' },
  }, overrides);
}

const HOME = 'C:\\Users\\me';

test('shell status is ignored', () => {
  const terminal = record({
    name: '',
    foreground: { pid: 2222, name: 'powershell.exe', argv: ['powershell.exe'], cwd: 'C:\\work' },
    status: { state: 'working', app: 'codex' },
  });
  const shown = describe(terminal);
  assert.equal(shown.state, '');
  assert.equal(shown.note, '');
  assert.equal(shown.agent, '');
  assert.equal(shown.label, 'powershell t1');
});

test('label without name and agent is program plus address', () => {
  const shell = describe(record({
    name: '',
    foreground: { pid: 2222, name: 'powershell.exe', argv: ['powershell.exe'], cwd: 'C:\\work' },
    status: null,
  }));
  assert.equal(shell.label, 'powershell t1');
  const named = describe(record({
    name: 'my shell',
    foreground: { pid: 2222, name: 'powershell.exe', argv: ['powershell.exe'], cwd: 'C:\\work' },
    status: null,
  }));
  assert.equal(named.label, 'my shell');
  const agented = describe(record({
    name: '',
    foreground: { pid: 1111, name: 'codex.exe', argv: ['codex.exe'], cwd: 'C:\\work\\chit' },
    status: { state: 'working', app: 'codex' },
  }));
  assert.equal(agented.label, 'codex');
  const lost = describe(record({ name: '', foreground: null, status: null, argv: ['node.exe'] }));
  assert.equal(lost.label, 'node t1');
});

test('blocked says why', () => {
  const shown = describe(record({ status: { state: 'blocked', kind: 'permission', app: 'codex' } }));
  assert.equal(shown.state, 'blocked');
  assert.equal(shown.note, 'needs you: permission');
  assert.equal(shown.agent, 'codex');
  const noKind = describe(record({ status: { state: 'blocked', app: 'codex' } }));
  assert.equal(noKind.note, 'needs you: input');
});

test('events do not mutate', () => {
  const base = new Map([['t1', record()]]);
  const pristine = JSON.stringify([...base.entries()]);
  const statusNext = applyEvent(base, { seq: 1, type: 'status', terminal: 't1', data: { status: { state: 'idle', app: 'codex' } } });
  assert.notEqual(statusNext, base);
  assert.notEqual(statusNext.get('t1'), base.get('t1'));
  assert.equal(statusNext.get('t1').status.state, 'idle');
  assert.equal(JSON.stringify([...base.entries()]), pristine);
  const foregroundNext = applyEvent(base, { seq: 2, type: 'foreground', terminal: 't1', data: { pid: 9, name: 'node.exe', argv: ['node.exe'], cwd: 'C:\\x' } });
  assert.equal(foregroundNext.get('t1').foreground.name, 'node.exe');
  assert.equal(JSON.stringify([...base.entries()]), pristine);
  const lostNext = applyEvent(base, { seq: 3, type: 'lost', terminal: 't1', data: { reason: 'crash', exit_code: 1, signal: null, finished_ms: null } });
  assert.equal(lostNext.get('t1').address, 't1');
  assert.equal(lostNext.get('t1').foreground, null);
  assert.equal(lostNext.get('t1').status, null);
  assert.equal(JSON.stringify([...base.entries()]), pristine);
  const removedNext = applyEvent(base, { seq: 4, type: 'removed', terminal: 't1', data: {} });
  assert.equal(removedNext.has('t1'), false);
  assert.equal(base.has('t1'), true);
  assert.equal(JSON.stringify([...base.entries()]), pristine);
  const unknownType = applyEvent(base, { seq: 5, type: 'nope', terminal: 't1', data: {} });
  const unknownTerminal = applyEvent(base, { seq: 6, type: 'status', terminal: 'ghost', data: { status: null } });
  assert.equal(unknownType.get('t1').status.state, 'working');
  assert.equal(unknownTerminal.has('ghost'), false);
  assert.equal(JSON.stringify([...base.entries()]), pristine);
});

test('literal folder names', () => {
  const folder = 'C:\\p\\ERDC%20-%20Phase%202';
  const terminals = new Map([['t4', record({
    address: 't4',
    name: 't4',
    cwd: folder,
    foreground: { pid: 4, name: 'pwsh.exe', argv: ['pwsh.exe'], cwd: folder },
    status: null,
  })]]);
  const rootOf = (f) => projectRoot(f, { home: HOME, gitCommonDir: () => null });
  const projects = groupByProject(terminals, rootOf);
  assert.equal(projects.length, 1);
  assert.equal(projects[0].name, 'ERDC%20-%20Phase%202');
  assert.equal(projects[0].terminals[0].folder, folder);
});

test('worktree and subfolder group together', () => {
  const gitCommonDir = (folder) => (folder.startsWith('C:\\repo') ? 'C:\\repo\\.git' : null);
  const terminals = new Map([
    ['t5', record({
      address: 't5', name: 't5', cwd: 'C:\\repo',
      foreground: { pid: 5, name: 'pwsh.exe', argv: ['pwsh.exe'], cwd: 'C:\\repo' }, status: null,
    })],
    ['t6', record({
      address: 't6', name: 't6', cwd: 'C:\\repo\\.wt\\CHIT-1',
      foreground: { pid: 6, name: 'pwsh.exe', argv: ['pwsh.exe'], cwd: 'C:\\repo\\.wt\\CHIT-1' }, status: null,
    })],
  ]);
  const rootOf = (f) => projectRoot(f, { home: HOME, gitCommonDir });
  const projects = groupByProject(terminals, rootOf);
  assert.equal(projects.length, 1);
  assert.equal(projects[0].id, 'C:\\repo');
  assert.equal(projects[0].name, 'repo');
  assert.deepEqual(projects[0].terminals.map((t) => t.address), ['t5', 't6']);
});

test('home is No project', () => {
  const rootOf = (f) => projectRoot(f, { home: HOME, gitCommonDir: () => null });
  assert.equal(rootOf(HOME), null);
  assert.equal(rootOf('c:\\USERS\\ME'), null);
  assert.equal(rootOf(HOME + '\\work'), HOME + '\\work');
  const terminals = new Map([['t7', record({
    address: 't7', name: 't7', cwd: HOME,
    foreground: { pid: 7, name: 'pwsh.exe', argv: ['pwsh.exe'], cwd: HOME }, status: null,
  })]]);
  const projects = groupByProject(terminals, rootOf);
  assert.equal(projects.length, 1);
  assert.equal(projects[0].id, '');
  assert.equal(projects[0].name, 'No project');
});

test('buildState disconnected blanks state and note', () => {
  const terminals = new Map([['t1', record()]]);
  const rootOf = () => 'C:\\repo';
  const off = buildState({ connected: false, error: 'hc died', terminals, rootOf });
  assert.equal(off.connected, false);
  assert.equal(off.error, 'hc died');
  assert.equal(off.projects.length, 1);
  assert.equal(off.projects[0].terminals[0].state, '');
  assert.equal(off.projects[0].terminals[0].note, '');
  const on = buildState({ connected: true, error: null, terminals, rootOf });
  assert.equal(on.connected, true);
  assert.equal(on.error, '');
  assert.equal(on.projects[0].terminals[0].state, 'working');
});

test('applyEvent created adds the record', () => {
  const terminals = new Map();
  const data = {
    address: 't8', name: 't8', cwd: 'C:\\x', state: 'running',
    foreground: { pid: 8, name: 'pwsh.exe', argv: ['pwsh.exe'], cwd: 'C:\\x' },
  };
  const next = applyEvent(terminals, { seq: 1, type: 'created', terminal: 't8', data });
  assert.equal(next.size, 1);
  assert.equal(next.get('t8').address, 't8');
  assert.notEqual(next.get('t8'), data);
  assert.equal(terminals.size, 0);
});

test('applyEvent finished marks the record and leaves grouping', () => {
  const terminals = new Map([['t1', record()]]);
  const next = applyEvent(terminals, {
    seq: 2, type: 'finished', terminal: 't1',
    data: { reason: 'exit', exit_code: 0, signal: null, finished_ms: 123 },
  });
  const finished = next.get('t1');
  assert.equal(finished.state, 'finished');
  assert.equal(finished.foreground, null);
  assert.equal(finished.status, null);
  assert.equal(terminals.get('t1').state, 'running');
  assert.equal(groupByProject(next, () => 'C:\\repo').length, 0);
});

test('applyEvent turn sets the turn counter', () => {
  const terminals = new Map([['t1', record()]]);
  const next = applyEvent(terminals, { seq: 3, type: 'turn', terminal: 't1', data: { turn: 4, state: 'idle' } });
  assert.equal(next.get('t1').turn, 4);
  assert.equal(terminals.get('t1').turn, undefined);
});