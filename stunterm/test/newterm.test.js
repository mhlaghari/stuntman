'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hcCommand, HcClient } = require('../src/main/hc.js');
const { applyEvent, buildState, runParams } = require('../src/main/model.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(pred, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(20);
  }
  return false;
}

test('runParams is exactly the terminal.run object', () => {
  assert.deepEqual(runParams('C:\\a b'), {
    cwd: 'C:\\a b',
    keep: true,
    no_parent: true,
    no_notify: true,
    wait: false,
  });
});

test('terminal.run creates t3 and it shows up in the state', async (t) => {
  const command = hcCommand({ STUNTERM_FAKE: '1' }, process.platform);
  const client = new HcClient({ command });
  t.after(() => client.stop());
  const snapshots = [];
  client.on('snapshot', (list) => snapshots.push(list));
  const events = [];
  client.on('event', (event) => events.push(event));
  client.start();
  assert.ok(await waitFor(() => snapshots.length >= 1), 'no snapshot');

  let terminals = new Map(snapshots[0].map((record) => [record.address, record]));
  const result = await client.call('terminal.run', runParams('C:\\a b'));
  assert.equal(result.address, 't3');
  assert.ok(
    await waitFor(() => events.some((e) => e.type === 'created' && e.terminal === 't3')),
    'no created event for t3'
  );

  for (const event of events) terminals = applyEvent(terminals, event);
  const state = buildState({ connected: true, error: '', terminals, rootOf: () => null });
  const addresses = [];
  for (const project of state.projects) {
    for (const terminal of project.terminals) addresses.push(terminal.address);
  }
  assert.ok(addresses.includes('t3'), 't3 missing from state: ' + addresses.join(','));
});