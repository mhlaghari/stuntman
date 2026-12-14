'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { columns } = require('../src/main/board-model.js');

function issue(over) {
  return Object.assign({
    id: 'X-1',
    project: 'X',
    number: 1,
    title: 'a title',
    description: '',
    priority: 'none',
    status: 'backlog',
    assignee: '',
    flag: 'none',
    reason: '',
    created_by: 'owner',
    created_at: '2026-12-14T00:00:00+00:00',
    updated_at: '2026-12-14T00:00:00+00:00',
  }, over || {});
}

function cardsOf(cols, status) {
  const col = cols.find((c) => c.status === status);
  assert.ok(col, 'column missing: ' + status);
  return col.cards.map((card) => card.id);
}

test('five columns in order, cancelled and unknown statuses hidden', () => {
  const cols = columns([
    issue({ id: 'X-1', status: 'cancelled' }),
    issue({ id: 'X-2', status: 'weird' }),
  ], '');
  assert.deepEqual(cols.map((c) => c.status), ['backlog', 'todo', 'in_progress', 'in_review', 'done']);
  assert.deepEqual(cols.map((c) => c.title), ['Backlog', 'Todo', 'In progress', 'In review', 'Done']);
  assert.deepEqual(cols.map((c) => c.cards.length), [0, 0, 0, 0, 0]);
});

test('cards land in their own column', () => {
  const cols = columns([
    issue({ id: 'X-1', status: 'todo' }),
    issue({ id: 'X-2', status: 'in_progress' }),
    issue({ id: 'X-3', status: 'in_review' }),
    issue({ id: 'X-4', status: 'done' }),
    issue({ id: 'X-5', status: 'backlog' }),
  ], '');
  assert.deepEqual(cardsOf(cols, 'backlog'), ['X-5']);
  assert.deepEqual(cardsOf(cols, 'todo'), ['X-1']);
  assert.deepEqual(cardsOf(cols, 'in_progress'), ['X-2']);
  assert.deepEqual(cardsOf(cols, 'in_review'), ['X-3']);
  assert.deepEqual(cardsOf(cols, 'done'), ['X-4']);
});

test('project filter is case-insensitive; empty key means all projects', () => {
  const list = [
    issue({ id: 'X-1', project: 'X', status: 'todo' }),
    issue({ id: 'Y-2', project: 'Y', status: 'todo' }),
    issue({ id: 'Z-3', project: 'Z', status: 'todo' }),
  ];
  assert.deepEqual(cardsOf(columns(list, 'x'), 'todo'), ['X-1']);
  assert.deepEqual(cardsOf(columns(list, ' X '), 'todo'), ['X-1']);
  assert.deepEqual(cardsOf(columns(list, ''), 'todo'), ['X-1', 'Y-2', 'Z-3']);
  assert.deepEqual(cardsOf(columns(list, 'nope'), 'todo'), []);
});

test('order: flagged first, then priority urgent..none, then number', () => {
  const cols = columns([
    issue({ id: 'X-9', number: 9, status: 'todo', priority: 'urgent' }),
    issue({ id: 'X-1', number: 1, status: 'todo', flag: 'needs-you' }),
    issue({ id: 'X-5', number: 5, status: 'todo', priority: 'high' }),
    issue({ id: 'X-3', number: 3, status: 'todo' }),
    issue({ id: 'X-2', number: 2, status: 'todo', priority: 'low' }),
    issue({ id: 'X-7', number: 7, status: 'todo', flag: 'failed', priority: 'low' }),
  ], '');
  // Flagged first (X-7 low before X-1 none), then urgent, high, low, none.
  assert.deepEqual(cardsOf(cols, 'todo'), ['X-7', 'X-1', 'X-9', 'X-5', 'X-2', 'X-3']);
});

test('same priority sorts by number ascending', () => {
  const cols = columns([
    issue({ id: 'X-10', number: 10, status: 'backlog' }),
    issue({ id: 'X-2', number: 2, status: 'backlog' }),
    issue({ id: 'X-1', number: 1, status: 'backlog' }),
  ], '');
  assert.deepEqual(cardsOf(cols, 'backlog'), ['X-1', 'X-2', 'X-10']);
});

test('an unknown priority ranks like none; a missing flag is not flagged', () => {
  const cols = columns([
    issue({ id: 'X-1', number: 1, status: 'todo', priority: 'bogus' }),
    issue({ id: 'X-2', number: 2, status: 'todo', flag: undefined }),
    issue({ id: 'X-3', number: 3, status: 'todo', priority: 'medium' }),
  ], '');
  // X-3 (medium) first; X-1 (bogus, number 1) then X-2 (none, number 2).
  assert.deepEqual(cardsOf(cols, 'todo'), ['X-3', 'X-1', 'X-2']);
});

test('junk input still yields the five empty columns', () => {
  for (const junk of [null, undefined, 'x', 42, {}]) {
    const cols = columns(junk, '');
    assert.equal(cols.length, 5);
    for (const col of cols) assert.deepEqual(col.cards, []);
  }
  const cols = columns([null, 7, 'x', issue({ status: 'done' })], '');
  assert.deepEqual(cardsOf(cols, 'done'), ['X-1']);
});

test('the input list is not reordered in place', () => {
  const list = [
    issue({ id: 'X-2', number: 2, status: 'backlog' }),
    issue({ id: 'X-1', number: 1, status: 'backlog' }),
  ];
  columns(list, '');
  assert.deepEqual(list.map((i) => i.id), ['X-2', 'X-1']);
});