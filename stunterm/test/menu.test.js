'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { menuTemplate } = require('../src/main/menu.js');

function fakeActions() {
  const calls = [];
  return {
    calls,
    rename: () => calls.push(['rename']),
    color: (value) => calls.push(['color', value]),
    pin: (value) => calls.push(['pin', value]),
    copyFolder: () => calls.push(['copyFolder']),
    openFolder: () => calls.push(['openFolder']),
    close: () => calls.push(['close']),
  };
}

test('menu.js stays free of electron', () => {
  const src = readFileSync(join(__dirname, '..', 'src', 'main', 'menu.js'), 'utf8');
  assert.ok(!/require\(\s*['"]electron['"]\s*\)/.test(src));
});

test('items and their order', () => {
  const template = menuTemplate({ name: 'a', color: '', pinned: false, folder: 'C:\\work' }, fakeActions());
  const shape = template.map((item) => (item.type === 'separator' ? '--' : item.label));
  assert.deepEqual(shape, [
    'Rename\u2026', 'Highlight', 'Pin to top', '--',
    'Copy folder path', 'Open folder', '--', 'Close terminal\u2026',
  ]);
});

test('clicks reach the right action with the right argument', () => {
  const actions = fakeActions();
  const template = menuTemplate({ name: 'a', color: 'green', pinned: true, folder: 'C:\\work' }, actions);
  template[0].click(); // Rename…
  template[2].click(); // Unpin
  template[4].click(); // Copy folder path
  template[5].click(); // Open folder
  template[7].click(); // Close terminal…
  assert.deepEqual(actions.calls, [
    ['rename'], ['pin', false], ['copyFolder'], ['openFolder'], ['close'],
  ]);
});

test('highlight radios mirror the current color', () => {
  const actions = fakeActions();
  const template = menuTemplate({ name: 'a', color: 'yellow', pinned: false, folder: '' }, actions);
  const sub = template[1].submenu;
  assert.deepEqual(sub.map((item) => item.label), ['None', 'Red', 'Yellow', 'Green', 'Blue', 'Purple']);
  assert.ok(sub.every((item) => item.type === 'radio'));
  assert.deepEqual(sub.map((item) => item.checked), [false, false, true, false, false, false]);
  sub[3].click(); // Green
  assert.deepEqual(actions.calls, [['color', 'green']]);
});

test('None is checked when no color, and clears it', () => {
  const actions = fakeActions();
  const template = menuTemplate({ name: 'a', color: '', pinned: false, folder: '' }, actions);
  const sub = template[1].submenu;
  assert.equal(sub[0].checked, true);
  sub[0].click();
  assert.deepEqual(actions.calls, [['color', '']]);
});

test('an unknown color leaves no radio checked', () => {
  const template = menuTemplate({ name: 'a', color: 'orange', pinned: false, folder: '' }, fakeActions());
  const sub = template[1].submenu;
  assert.ok(sub.every((item) => !item.checked));
});

test('the pin item flips the current state', () => {
  const on = fakeActions();
  menuTemplate({ name: 'a', color: '', pinned: false, folder: '' }, on)[2].click();
  assert.deepEqual(on.calls, [['pin', true]]);
  const off = fakeActions();
  const template = menuTemplate({ name: 'a', color: '', pinned: true, folder: '' }, off);
  assert.equal(template[2].label, 'Unpin');
  template[2].click();
  assert.deepEqual(off.calls, [['pin', false]]);
});

test('folder items are enabled only with a folder', () => {
  const withFolder = menuTemplate({ name: 'a', color: '', pinned: false, folder: 'C:\\work' }, fakeActions());
  assert.equal(withFolder[4].enabled, true);
  assert.equal(withFolder[5].enabled, true);
  const without = menuTemplate({ name: 'a', color: '', pinned: false, folder: '' }, fakeActions());
  assert.equal(without[4].enabled, false);
  assert.equal(without[5].enabled, false);
});