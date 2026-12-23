'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createCatalog, firstParagraph } = require('../src/node/catalog');
const { createProjects } = require('../src/node/projects');
const { openStore } = require('../src/node/store');

const NOW = Date.parse('2026-12-23T08:00:00Z');
const DAY = 24 * 3600 * 1000;

test('every project an agent worked in keeps a card, also after its conversation is deleted', async (t) => {
  // Outside the system temp folder, which the catalog ignores.
  const tmp = fs.mkdtempSync(path.join(__dirname, 'cat-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home');
  const work = path.join(tmp, 'work');
  const write = (file, text, at = NOW) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); fs.utimesSync(file, at / 1000, at / 1000); };
  const talk = (name, cwd, at, ...said) => {
    const file = path.join(home, '.claude/projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${name}.jsonl`);
    write(file, [{ type: 'system', cwd }, ...said.map((text, i) => ({ type: i % 2 ? 'assistant' : 'user', message: { role: i % 2 ? 'assistant' : 'user', content: [{ type: 'text', text }] } }))].map((r) => JSON.stringify(r)).join('\n') + '\n', at);
    return file;
  };
  const app = path.join(work, 'app');
  write(path.join(app, 'README.md'), '# App\n\n![x](y)\n\nIt turns [photos](a) into **stickers** for you.\n');
  write(path.join(app, 'HANDOFF.md'), '# H\n\n## Next step\nShip it.\n');
  const kept = talk('a', app, NOW - 10, 'Make it blue', '## Done\n\n| a | b |\n\nIt is `blue` now.');
  talk('b', app, NOW - 5); // opened, nothing said
  talk('c', work, NOW, 'hi', 'Hello');
  for (const old of ['old', 'gone', 'headless']) fs.mkdirSync(path.join(work, old));
  talk('d', path.join(work, 'old'), NOW - 90 * DAY, 'x', 'y');
  talk('e', path.join(work, 'deleted'), NOW, 'x', 'y');
  talk('f', path.join(work, '.cache', 'job'), NOW, 'x', 'y');
  const rollout = path.join(home, '.codex/r.jsonl');
  write(rollout, JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'You are the executor.' }] } }) + '\n');
  const db = new DatabaseSync(path.join(home, '.codex/state_5.sqlite'));
  db.exec('CREATE TABLE threads (cwd, rollout_path, source, recency_at_ms)');
  db.prepare('INSERT INTO threads VALUES (?,?,?,?)').run(path.join(work, 'headless'), rollout, 'exec', NOW - 1);
  db.close();

  const projects = createProjects({ store: openStore(path.join(tmp, 'store')), node: 'mac' });
  const scan = () => createCatalog({ projects, home, since: NOW - 9 * DAY, notesDir: path.join(tmp, 'notes'), now: () => NOW }).refresh();
  await scan();
  const byName = () => Object.fromEntries(projects.list().map((p) => [p.name, p.card]));
  assert.deepEqual(Object.keys(byName()).sort(), ['app', 'headless', 'work']);
  const expected = { about: 'It turns photos into stickers for you.', last: { vendor: 'claude', at: NOW - 10, asked: 'Make it blue', answer: 'Done It is blue now.' }, next: 'Ship it.', at: NOW - 5 };
  assert.deepEqual(byName().app, expected);
  assert.equal(byName().work.holds, true);
  // A worker's instructions are not something the person asked.
  assert.equal(byName().headless.last.asked, '');

  fs.rmSync(path.dirname(kept), { recursive: true });
  write(path.join(tmp, 'notes', 'app.md'), '---\ntitle: App\ndescription: "Sticker maker"\n---\n');
  await scan();
  assert.deepEqual(byName().app, { ...expected, about: 'Sticker maker' });
});

test('the description skips headings, link lists and text that tools insert', () => {
  assert.equal(firstParagraph('---\na: b\n---\n# T\n\n<claude-mem-context>\n\nsome words that a tool put here\n\n</claude-mem-context>\n\n[One page](a) | [Another long page](b)\n\nRun this from the root folder now.\n\nA real description of the thing.'), 'A real description of the thing.');
});
