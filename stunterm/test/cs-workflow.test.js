'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { buildNode } = require('../src/node/main');
const { createWorkflow, clean } = require('../src/node/workflow');
const { quotaSnapshot, summarizeLedger } = require('../src/node/telemetry');
const ui = require('../src/web/workflow');
const view = require('../src/web/view');

async function setup(t, name = 'mac') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-test-'));
  const app = buildNode({ home, env: { CS_HOME: path.join(home, '.stuntman', 'callsheet'),
    CS_ADAPTERS: 'fake,hooks', CS_NAME: name, CS_PORT: '0', CS_QUIET: '1' } });
  t.after(async () => { await app.stop(); fs.rmSync(home, { recursive: true, force: true }); });
  const { port } = await app.start();
  const url = 'http://127.0.0.1:' + port;
  const { auth } = app.ctx;
  function token(role) { return auth.claim(auth.startPairing({ role }).code, 'client').token; }
  async function request(route, body, key = auth.localToken()) {
    const res = await fetch(url + '/v1/' + route, { method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, ...await res.json() };
  }
  return { ...app, url, home, token, request };
}

test('preview is read-only, requires authentication, edits dispatch once and follow the task', async t => {
  const { request, ctx, token, store } = await setup(t);
  const route = 'handoff?session=mac~fake~f1';
  assert.equal((await request(route, null, 'bad')).status, 401);
  const draft = await request(route);
  assert.match(draft.text, /Vite port binding/);
  assert.match(draft.text, /watching for changes/);
  assert.equal((await ctx.registry.list()).length, 5);
  const body = { id: draft.id, vendor: 'codex', text: 'Run just one test' };
  const post = 'handoff/launch';
  assert.equal((await request(post, body, token('device'))).status, 403);
  assert.equal((await request(post, { ...body, vendor: 'bash' })).status, 400);
  assert.equal((await request(post, { ...body, text: 'oops\x1b' })).status, 400);
  const results = await Promise.all([request(post, body), request(post, body)]);
  assert.deepEqual(results.map(x => x.status).sort(), [200, 409]);
  const result = results.find(x => x.status === 200);
  assert.equal((await ctx.registry.read(result.id)).messages[0].text, body.text);
  const next = await request('handoff?session=' + result.id);
  assert.equal(next.task, draft.task);
  assert.equal(next.history[0].to, 'codex');
  assert.equal((await ctx.registry.list()).length, 6);
  assert.doesNotMatch(fs.readFileSync(store.path('audit.jsonl'), 'utf8'), /one test/);
});

test('paired device forwards reviewed notes only to an idle agent on the same host and in the same folder', async t => {
  const a = await setup(t);
  const b = await setup(t, 'pc');
  a.ctx.peers.add({ name: 'pc', url: b.url, token: b.token('peer') });
  const key = a.token('device');
  const draft = await a.request('handoff?session=pc~fake~f1', null, key);
  assert.equal(draft.status, 200);
  const send = target => a.request('handoff/send', { node: 'pc', id: draft.id, target, text: 'Check branch' }, key);
  for (const bad of ['pc~fake~f2', 'pc~fake~f1', 'mac~fake~f3', 'pc~fake~f4']) {
    assert.equal((await send(bad)).status, 409);
  }
  assert.equal((await send('pc~fake~f3')).status, 200);
  assert.equal((await b.ctx.registry.read('pc~fake~f3')).messages.at(-2).text, 'Check branch');
  const report = await a.request('briefing?scope=all');
  assert.equal(report.events[0].node, 'pc');
  assert.equal(report.events[0].kind, 'handoff');
  assert.doesNotMatch(JSON.stringify(report), /Check branch/);
});

test('project notes, redaction, expiry and folder boundaries', async t => {
  const { home, ctx, store } = await setup(t);
  const hooks = ctx.adapters.hooks;
  const payload = { cwd: home, session_id: 'source', hook_event_name: 'UserPromptSubmit', prompt: 'Fix API_KEY=abcdef' };
  fs.writeFileSync(path.join(home, 'HANDOFF.md'), '# HANDOFF\n\n## Recent\nKeep the interface.\n## Old\nOld project');
  fs.writeFileSync(path.join(home, '.stuntman', 'board.md'), '## In progress\n### S12\nFix diff\n## Done\n### S11\nDone');
  await hooks.intake({ payload });
  let now = Date.now();
  const flow = createWorkflow({ node: 'mac', home, store, now: () => now });
  const draft = await flow.prepare(ctx, 'mac~hooks~source');
  assert.match(draft.text, /Keep the interface/);
  assert.doesNotMatch(draft.text, /abcdef|Old project/);
  assert.deepEqual(draft.cards, ['S12\nFix diff']);
  const body = { id: draft.id, target: 'mac~fake~f3', text: 'check' };
  await assert.rejects(flow.transfer(ctx, body, false), { code: 'target_unavailable' });
  now += 31 * 60000;
  await assert.rejects(flow.transfer(ctx, body, false), { code: 'preview_expired' });
  assert.doesNotMatch(clean('-----BEGIN PRIVATE KEY-----\nxyz\n-----END PRIVATE KEY-----', 100), /xyz/);
});

test('briefing uses worker end time, separates errors from stops, retains history across restarts', async t => {
  const { ctx, home, store } = await setup(t);
  const ts = (Date.now() - 60000) / 1000;
  const row = { ts, backend: 'codex', exit: 0, is_error: true, duration_s: 57, cwd: '/work/project' };
  const ledger = [row, { ...row, is_error: false }, { ...row, duration_s: 1 }].map(r => JSON.stringify(r)).join('\n');
  fs.writeFileSync(path.join(home, '.stuntman', 'ledger.jsonl'), ledger + '\n{');
  const counts = summarizeLedger(ledger, ts * 1000);
  assert.equal(counts.todayFail, 2);
  assert.equal(counts.todayPass, 1);
  for (const hook_event_name of ['Stop', 'SessionEnd']) {
    await ctx.adapters.hooks.intake({ payload: { hook_event_name, session_id: 'x', cwd: home, last_assistant_message: 'private' } });
  }
  const flow = createWorkflow({ home, store, node: 'mac' });
  const events = await flow.briefing(Date.now() - 30000);
  assert.deepEqual(events.map(e => e.kind).sort(), ['ended', 'failed', 'finished', 'review']);
  assert.doesNotMatch(JSON.stringify(events), /private/);
  const html = ui.digest({ events, nodes: [{ name: 'pc', ok: false }] },
    [{ node: 'mac', id: 'a', state: 'needs_you', title: '<img>', updatedAt: Date.now() }], view.esc);
  assert.match(html, /Offline · pc/);
  assert.match(html, /data-session="a"/);
  assert.doesNotMatch(html, /<img>/);
  assert.equal(ui.previousEvening(new Date(2026, 11, 20, 9)), +new Date(2026, 11, 19, 18));
});

test('quota ranking respects short and weekly limits, reset, stale snapshots and unavailable probes', () => {
  const now = Date.now();
  const input = { claude: { available: true, five_hour_pct: 12, seven_day_pct: 42 },
    codex: { available: true, snapshot_age_s: 2, five_hour_pct: 4, weekly_pct: 96 }, private: 'secret' };
  const parse = () => quotaSnapshot(JSON.stringify(input), now);
  assert.doesNotMatch(JSON.stringify(parse()), /secret/);
  assert.equal(parse().quotas.claude.remaining, 58);
  const rank = task => ui.recommend([{ vendor: 'codex' }, { vendor: 'claude' }], task, 'agy', parse().quotas, now);
  assert.equal(rank('build')[0].vendor, 'claude');
  input.codex.weekly_pct = 42;
  assert.equal(rank('build')[0].vendor, 'codex');
  assert.equal(rank('plan')[0].vendor, 'claude');
  assert.match(rank('build')[0].note, /snapshot/);
  input.codex.weekly_expired = true;
  assert.match(rank('build')[0].note, /unknown/);
  input.codex.snapshot_age_s = 900;
  assert.match(rank('build')[0].note, /stale/);
  input.codex.snapshot_age_s = 1;
  input.codex.blocked = true;
  assert.equal(rank('build')[0].vendor, 'claude');
  assert.equal(ui.taskType('Improve the layout'), 'design');
});

test('focus follows registered projects across OS paths, retains urgent sessions and excludes sibling folders', () => {
  const projects = [{ node: 'mac', name: 'App', key: 'app', root: '/work/app' },
    { node: 'pc', name: 'App', key: 'app', root: 'D:\\work\\App' }];
  const sessions = [{ node: 'mac', cwd: '/work/app/src' }, { node: 'pc', cwd: 'd:\\WORK\\app' },
    { node: 'pc', cwd: 'd:\\work\\app2' }, { node: 'mac', cwd: '/other', state: 'needs_you' },
    { node: 'pc', cwd: '/other', state: 'error' }];
  const focus = ui.projectFocus(sessions[0], projects, view);
  assert.deepEqual(ui.inFocus(sessions, focus, view.matchProject), [sessions[0], sessions[1], sessions[3], sessions[4]]);
});

test('a short follow-up retains the prior request and a busy target is rechecked at send time', async t => {
  const { ctx } = await setup(t);
  await ctx.registry.send('mac~fake~f1', 'build it');
  const preview = await ctx.workflow.prepare(ctx, 'mac~fake~f1');
  assert.match(preview.text, /Vite port binding\.\nbuild it/);
  assert.ok(preview.targets.includes('mac~fake~f3'));
  await ctx.registry.send('mac~fake~f3', 'some other work');
  await assert.rejects(ctx.workflow.transfer(ctx, {
    id: preview.id, target: 'mac~fake~f3', text: 'test',
  }, false), { code: 'target_changed' });
});

test('terminal launches pass a private file reference and hooks keep the same task after launch', async t => {
  const { ctx, store } = await setup(t);
  const calls = [];
  ctx.adapters.hc = {
    connected: () => true,
    startSession: async args => { calls.push(args); return { id: 'term7' }; },
  };
  const draft = await ctx.workflow.prepare(ctx, 'mac~fake~f1');
  const transfer = { id: draft.id, vendor: 'codex', text: 'Review the private changes' };
  const result = await ctx.workflow.transfer(ctx, transfer, true);
  const file = store.path('handoff-' + draft.id + '.md');
  assert.equal(result.id, 'mac~hc~term7');
  assert.equal(fs.readFileSync(file, 'utf8'), transfer.text);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0);
  assert.doesNotMatch(JSON.stringify(calls), /private changes/);
  assert.ok(calls[0].prompt.includes(JSON.stringify(file)));
  assert.equal(calls[0].cwd, draft.cwd);
  await ctx.adapters.hooks.intake({ vendor: 'codex', carrier: { hc: 'term7' },
    payload: { session_id: 'new', cwd: draft.cwd, hook_event_name: 'SessionStart' } });
  const follow = await ctx.workflow.prepare(ctx, 'mac~hooks~new');
  assert.equal(follow.task, draft.task);
  assert.match(follow.text, /Review the private changes/);

  ctx.adapters.hc.startSession = async () => { throw new Error('unreachable'); };
  await assert.rejects(ctx.workflow.transfer(ctx, { ...transfer, id: follow.id }, true), /unreachable/);
  assert.equal(fs.existsSync(store.path('handoff-' + follow.id + '.md')), false);
});
