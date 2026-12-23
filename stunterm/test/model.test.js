'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { applyEvent, describe, projectRoot, groupByProject, buildState, cleanName } = require('../src/main/model.js');
const { hcCommand, HcClient } = require('../src/main/hc.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(pred, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(20);
  }
  return false;
}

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

test('describe exposes the stuntman labels', () => {
  const tagged = describe(record({
    labels: { 'stuntman.name': 'Build box', 'stuntman.color': 'green', 'stuntman.pin': '1' },
  }));
  assert.equal(tagged.name, 'Build box');
  assert.equal(tagged.color, 'green');
  assert.equal(tagged.pinned, true);
  assert.equal(tagged.label, 'Build box'); // a non-empty name is the row label
  const blank = describe(record({ labels: {} }));
  assert.equal(blank.name, '');
  assert.equal(blank.color, '');
  assert.equal(blank.pinned, false);
  assert.equal(blank.label, 't1'); // falls back to the record name
  const none = describe(record());
  assert.equal(none.name, '');
  assert.equal(none.color, '');
  assert.equal(none.pinned, false);
});

test('an unknown color and a stray pin value are ignored', () => {
  const shown = describe(record({ labels: { 'stuntman.color': 'orange', 'stuntman.pin': 'yes' } }));
  assert.equal(shown.color, '');
  assert.equal(shown.pinned, false);
  for (const color of ['red', 'yellow', 'green', 'blue', 'purple']) {
    assert.equal(describe(record({ labels: { 'stuntman.color': color } })).color, color);
  }
  assert.equal(describe(record({ labels: { 'stuntman.pin': 1 } })).pinned, false);
});

test('cleanName strips control characters, trims and cuts to 40', () => {
  assert.equal(cleanName('  hello\u0000world\u001b[0m  '), 'helloworld[0m');
  assert.equal(cleanName('a\tb\nc'), 'abc');
  assert.equal(cleanName('  padded  '), 'padded');
  assert.equal(cleanName('x'.repeat(45)), 'x'.repeat(40));
  assert.equal(cleanName(''), '');
  assert.equal(cleanName(null), '');
  assert.equal(cleanName(undefined), '');
});

test('pinned terminals lead in their own group, by address number', () => {
  const inFolder = (address, folder, labels) => record({
    address,
    name: address,
    cwd: folder,
    foreground: { pid: 1, name: 'pwsh.exe', argv: ['pwsh.exe'], cwd: folder },
    status: null,
    labels,
  });
  const terminals = new Map([
    ['t1', inFolder('t1', 'C:\\work\\alpha')],
    ['t2', inFolder('t2', 'C:\\work\\beta', { 'stuntman.pin': '1' })],
    ['t10', inFolder('t10', 'C:\\work\\gamma', { 'stuntman.pin': '1' })],
  ]);
  const state = buildState({ connected: true, error: '', terminals, rootOf: (f) => f });
  assert.equal(state.projects.length, 2);
  assert.equal(state.projects[0].id, '__pinned__');
  assert.equal(state.projects[0].name, 'Pinned');
  assert.deepEqual(state.projects[0].terminals.map((t) => t.address), ['t2', 't10']);
  assert.deepEqual(state.projects[1].name, 'alpha');
});

test('a project emptied by pinning disappears', () => {
  const terminals = new Map([
    ['t1', record({
      address: 't1',
      cwd: 'C:\\work\\alpha',
      foreground: { pid: 1, name: 'pwsh.exe', argv: ['pwsh.exe'], cwd: 'C:\\work\\alpha' },
      status: null,
      labels: { 'stuntman.pin': '1' },
    })],
  ]);
  const state = buildState({ connected: true, error: '', terminals, rootOf: (f) => f });
  assert.equal(state.projects.length, 1);
  assert.equal(state.projects[0].id, '__pinned__');
});

test('no Pinned group when nothing is pinned', () => {
  const terminals = new Map([
    ['t1', record({
      address: 't1',
      cwd: 'C:\\work\\alpha',
      foreground: { pid: 1, name: 'pwsh.exe', argv: ['pwsh.exe'], cwd: 'C:\\work\\alpha' },
      status: null,
    })],
  ]);
  const state = buildState({ connected: true, error: '', terminals, rootOf: (f) => f });
  assert.equal(state.projects.length, 1);
  assert.equal(state.projects[0].id, 'C:\\work\\alpha');
});

test('labels, pin, kill and rm through the fake core', async (t) => {
  const command = hcCommand({ STUNTERM_FAKE: '1' }, process.platform);
  const client = new HcClient({ command });
  t.after(() => client.stop());
  const snapshots = [];
  client.on('snapshot', (list) => snapshots.push(list));
  const events = [];
  client.on('event', (event) => events.push(event));
  client.start();
  assert.ok(await waitFor(() => snapshots.length >= 1), 'no snapshot');
  let terminals = new Map(snapshots[0].map((rec) => [rec.address, rec]));
  const absorb = () => {
    for (const event of events) terminals = applyEvent(terminals, event);
    events.length = 0;
  };

  await client.call('terminal.label', {
    terminal: 't1',
    labels: { 'stuntman.name': 'Build box', 'stuntman.color': 'blue', 'stuntman.pin': '1' },
  });
  assert.ok(await waitFor(() => events.some((e) => e.type === 'labels' && e.terminal === 't1')), 'no labels event');
  absorb();
  const shown = describe(terminals.get('t1'));
  assert.equal(shown.name, 'Build box');
  assert.equal(shown.color, 'blue');
  assert.equal(shown.pinned, true);
  let state = buildState({ connected: true, error: '', terminals, rootOf: () => null });
  assert.equal(state.projects.length, 2); // t1 pinned, t2 still in its own group
  assert.equal(state.projects[0].id, '__pinned__');
  assert.equal(state.projects[0].terminals[0].label, 'Build box');

  await client.call('terminal.label', { terminal: 't1', labels: { 'stuntman.color': '' } });
  assert.ok(await waitFor(() => events.length >= 1), 'no second labels event');
  absorb();
  const afterRemoval = describe(terminals.get('t1'));
  assert.equal(afterRemoval.color, ''); // '' removed the color
  assert.equal(afterRemoval.name, 'Build box'); // labels merge, they do not replace
  assert.equal(afterRemoval.pinned, true);

  await client.call('terminal.kill', { terminal: 't2' });
  assert.ok(await waitFor(() => events.some((e) => e.type === 'finished' && e.terminal === 't2')), 'no finished event');
  absorb();
  state = buildState({ connected: true, error: '', terminals, rootOf: () => null });
  const listed = [];
  for (const project of state.projects) {
    for (const terminal of project.terminals) listed.push(terminal.address);
  }
  assert.deepEqual(listed, ['t1']);

  await client.call('terminal.rm', { terminal: 't2' });
  assert.ok(await waitFor(() => events.some((e) => e.type === 'removed' && e.terminal === 't2')), 'no removed event');
  absorb();
  assert.equal(terminals.has('t2'), false);
});
test('a question before the first turn counts as blocked', () => {
  const base = new Map([['t1', record({ status: null })]]);
  const blocked = { app: 'codex', kind: 'permission', state: 'blocked' };
  const next = applyEvent(base, { seq: 1, type: 'status', terminal: 't1', data: { records: { 'startup/hooks': blocked }, status: null } });
  assert.deepEqual(next.get('t1').status, blocked);
});
