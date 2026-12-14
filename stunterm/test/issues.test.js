'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Issues, pythonCommand } = require('../src/main/issues.js');

const SCRIPT = path.join(__dirname, '..', '..', 'bin', 'stuntman_issues.py');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stunterm-issues-'));
}

function client(env = {}) {
  return new Issues({ python: pythonCommand(env, process.platform), script: SCRIPT, env });
}

function brokenClient(env = {}) {
  return new Issues({ python: '/no/such/python', script: SCRIPT, env });
}

test('pythonCommand picks STUNTERM_PYTHON, else python/python3', () => {
  assert.equal(pythonCommand({ STUNTERM_PYTHON: 'C:/py/python.exe' }, 'win32'), 'C:/py/python.exe');
  assert.equal(pythonCommand({ STUNTERM_PYTHON: 'C:/py/python.exe' }, 'darwin'), 'C:/py/python.exe');
  assert.equal(pythonCommand({}, 'win32'), 'python');
  assert.equal(pythonCommand({}, 'darwin'), 'python3');
  assert.equal(pythonCommand({}, 'linux'), 'python3');
});

test('round trip: add, list, show, move, edit, comment, remove, projects', async () => {
  const home = tempDir();
  const proj = tempDir();
  const issues = client({ STUNTERM_HOME: home });

  const tricky = '--priority "x"\nمرحبا';
  const made = await issues.add({
    title: tricky,
    folder: proj,
    priority: 'high',
    description: 'a note',
    assignee: 'claude',
    status: 'todo',
  });
  assert.equal(made.title, tricky);
  assert.equal(made.status, 'todo');
  assert.equal(made.priority, 'high');
  assert.equal(made.assignee, 'claude');
  assert.equal(made.description, 'a note');
  assert.match(made.id, /^[A-Za-z0-9]+-\d+$/);

  const second = await issues.add({ title: 'second', project: made.project });
  assert.equal(second.project, made.project);
  assert.equal(second.status, 'backlog');

  await issues.comment(made.id, '-m hi');
  const shown = await issues.show(made.id);
  assert.equal(shown.title, tricky);
  const comments = shown.activity.filter((a) => a.kind === 'comment');
  assert.equal(comments.length, 1);
  assert.equal(comments[0].text, '-m hi');

  const all = await issues.list();
  assert.ok(all.some((i) => i.id === made.id));
  assert.ok(all.some((i) => i.id === second.id));

  await issues.move(made.id, 'in_progress');
  assert.equal((await issues.show(made.id)).status, 'in_progress');

  await issues.move(second.id, 'done');
  const listed = await issues.list();
  assert.ok(listed.some((i) => i.id === second.id && i.status === 'done'));

  await issues.edit(made.id, { title: 'renamed', priority: 'urgent', description: 'new desc' });
  const edited = await issues.show(made.id);
  assert.equal(edited.title, 'renamed');
  assert.equal(edited.priority, 'urgent');
  assert.equal(edited.description, 'new desc');

  await issues.edit(made.id, { assignee: 'codex' });
  assert.equal((await issues.show(made.id)).assignee, 'codex');
  await issues.edit(made.id, { assignee: '' });
  assert.equal((await issues.show(made.id)).assignee, '');

  const projects = await issues.projects();
  const entry = projects.find((p) => p.key === made.project);
  assert.ok(entry, 'project missing from projects list');
  assert.equal(entry.name, path.basename(proj));
  assert.ok(entry.root);

  await issues.remove(made.id);
  await assert.rejects(() => issues.show(made.id), /no such issue/);
  const after = await issues.list();
  assert.ok(!after.some((i) => i.id === made.id));
});

test('validation rejects before any process starts', async () => {
  const issues = brokenClient({ STUNTERM_HOME: tempDir() });
  const folder = tempDir();
  await assert.rejects(() => issues.show('bad id'), /issue id/);
  await assert.rejects(() => issues.show('PROJ-1; rm -rf /'), /issue id/);
  await assert.rejects(() => issues.move('PROJ-1', 'bogus'), /status/);
  await assert.rejects(() => issues.remove('x y'), /issue id/);
  await assert.rejects(() => issues.comment('x y', '-m'), /issue id/);
  await assert.rejects(
    () => issues.add({ title: 't', folder, priority: 'bogus' }),
    /priority/,
  );
  await assert.rejects(
    () => issues.add({ title: 't', folder, status: 'done' }),
    /status/,
  );
  await assert.rejects(
    () => issues.add({ title: 't', folder, assignee: 'bad assignee!' }),
    /assignee/,
  );
  await assert.rejects(
    () => issues.edit('PROJ-1', { priority: 'bogus' }),
    /priority/,
  );
  await assert.rejects(
    () => issues.edit('PROJ-1', { assignee: 'bad assignee!' }),
    /assignee/,
  );
});

test('missing python rejects without throwing synchronously', async () => {
  const issues = brokenClient({ STUNTERM_HOME: tempDir() });
  const pending = issues.list();
  assert.ok(pending instanceof Promise);
  await assert.rejects(pending);
});