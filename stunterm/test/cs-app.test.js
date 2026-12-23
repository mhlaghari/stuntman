'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const view = require('../src/web/view.js');
const { start } = require('../src/web/app.js');

function createDomStub() {
  const listeners = new Map();
  const byId = new Map();

  function makeEl(id, parent = null) {
    const el = {
      id, parentElement: parent, innerHTML: '', textContent: '', value: '', placeholder: '', hidden: false,
      attrs: {}, elements: {},
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      addEventListener(type, fn) {
        const list = listeners.get(this) || new Map();
        const fns = list.get(type) || [];
        fns.push(fn);
        list.set(type, fns);
        listeners.set(this, list);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(this);
        if (list) list.set(type, (list.get(type) || []).filter((f) => f !== fn));
      },
      async dispatch(type, evProps = {}) {
        const list = listeners.get(this);
        if (!list) return;
        const ev = { type, target: this, preventDefault() {}, ...evProps };
        for (const fn of list.get(type) || []) await fn(ev);
      },
    };
    if (id) byId.set(id, el);
    return el;
  }

  const appEl = makeEl('app');
  const topEl = makeEl('cs-top', appEl);
  const mainEl = makeEl('cs-main', appEl);
  const composerEl = makeEl('cs-composer', appEl);
  composerEl.hidden = true;
  const sendFormEl = makeEl('cs-send-form', composerEl);
  sendFormEl.setAttribute('data-action', 'send');
  const sendInputEl = makeEl('cs-send-input', sendFormEl);
  const sendRoEl = makeEl('cs-send-ro', composerEl);
  sendRoEl.hidden = true;
  const paletteEl = makeEl('cs-palette', appEl);
  paletteEl.hidden = true;
  const tabbarEl = makeEl('cs-tabbar', appEl);
  tabbarEl.hidden = true;

  const document = {
    getElementById(id) { return byId.get(id) || null; },
    addEventListener(type, fn) { appEl.addEventListener('doc:' + type, fn); },
    removeEventListener(type, fn) { appEl.removeEventListener('doc:' + type, fn); },
    dispatchKey(ev) { return appEl.dispatch('doc:keydown', ev); },
  };
  const actionTarget = (attrs, extra = {}) => {
    const el = makeEl('', appEl);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    return Object.assign(el, extra);
  };
  return { document, appEl, topEl, mainEl, composerEl, sendFormEl, sendInputEl, sendRoEl, paletteEl, tabbarEl, actionTarget };
}

function createApiStub(overrides = {}) {
  const calls = [];
  let sseCb = null;
  const baseSessions = [{
    id: 'mac~claude~s1', node: 'mac', vendor: 'claude', title: 'Fix auth bug', cwd: '/work/app',
    state: 'needs_you', ports: [5173], caps: { send: true, approve: true },
    needs: { kind: 'permission', tool: 'Bash', requestId: 'req-1', fullCommand: 'npm test', since: 10 },
  }];
  return {
    calls,
    emitSse(evt) { if (sseCb) sseCb(evt); },
    async me() { calls.push(['me']); return { role: 'device', deviceId: 'd1', node: 'mac' }; },
    async sessions(scope) { calls.push(['sessions', scope]); return { sessions: baseSessions, nodes: [{ name: 'mac', ok: true, away: true }] }; },
    async projects(scope) { calls.push(['projects', scope]); return { projects: [{ key: 'app', name: 'App', node: 'mac', root: '/work/app' }] }; },
    async telemetry(scope) { calls.push(['telemetry', scope]); return { telemetry: { todayRuns: 4, todayPass: 3, todayFail: 1, quotasText: 'Claude 80%' } }; },
    async messages(id) { calls.push(['messages', id]); return { messages: [{ role: 'assistant', text: 'Need permission' }] }; },
    async send(id, text) { calls.push(['send', id, text]); return { ok: true }; },
    async approve(id, reqId, decision) { calls.push(['approve', id, reqId, decision]); return { ok: true }; },
    async claim(code, name) { calls.push(['claim', code, name]); return { deviceId: 'd1', role: 'device' }; },
    async setAway(on, node) { calls.push(['setAway', on, node]); return { ok: true }; },
    async diff(opts) { calls.push(['diff', opts]); return { summary: { files: 1, additions: 2, deletions: 0 }, files: [{ path: 'src/index.js', status: 'modified', patch: '+ok' }] }; },
    async docs(opts) { calls.push(['docs', opts]); return opts && opts.file ? { path: opts.file, content: '# Doc' } : { docs: [{ path: 'README.md', label: 'README.md' }] }; },
    async search(q, scope) { calls.push(['search', q, scope]); return { items: [{ kind: 'conversation', vendor: 'claude', sessionId: 'c-99', title: 'Auth history' }] }; },
    async resumeSession(body) { calls.push(['resumeSession', body]); return { ok: true }; },
    async browserPreview(node) { calls.push(['browserPreview', node]); return { url: 'http://127.0.0.1:5173', pngBase64: 'AAAA', consoleErrors: [] }; },
    subscribe(cb) { sseCb = cb; calls.push(['subscribe']); return () => { sseCb = null; calls.push(['unsub']); }; },
    ...overrides,
  };
}

test('1. Initial refresh() loads sessions/projects/telemetry and renders Needs You', async () => {
  const dom = createDomStub();
  const api = createApiStub();
  const app = start({ document: dom.document, windowObj: {}, api, view });
  await app.refresh();

  assert.equal(app.getState().selectedId, 'mac~claude~s1');
  assert.ok(dom.topEl.innerHTML.includes('Runs: 4'));
  assert.ok(dom.mainEl.innerHTML.includes('Needs You (1)'));
  assert.ok(dom.mainEl.innerHTML.includes('npm test'));
  assert.equal(dom.composerEl.hidden, false);
  assert.equal(dom.sendFormEl.hidden, false);
  app.destroy();
});

test('2. api.me() throwing 401 unauthorized switches to tab === pair', async () => {
  const dom = createDomStub();
  const api = createApiStub({
    async me() { const err = new Error('unauthorized'); err.status = 401; err.code = 'unauthorized'; throw err; },
  });
  const app = start({ document: dom.document, windowObj: {}, api, view });
  await app.refresh();

  assert.equal(app.getState().tab, 'pair');
  assert.ok(dom.mainEl.innerHTML.includes('data-action="pair"'));
  assert.equal(dom.tabbarEl.hidden, true);
  assert.equal(dom.composerEl.hidden, true);
  app.destroy();
});

test('3. SR1: sendInputEl instance and typed draft survive SSE resync + refresh()', async () => {
  const dom = createDomStub();
  const api = createApiStub();
  const timers = [];
  const app = start({
    document: dom.document, windowObj: {}, api, view,
    setTimeoutFn(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    clearTimeoutFn() {},
  });
  await app.refresh();

  const originalInput = dom.document.getElementById('cs-send-input');
  originalInput.value = 'half typed reply';
  const composerSnapshot = dom.composerEl.innerHTML;

  api.emitSse({ type: 'resync' });
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 300);
  await timers[0].fn();
  await app.refresh();

  assert.strictEqual(dom.document.getElementById('cs-send-input'), originalInput);
  assert.equal(originalInput.value, 'half typed reply');
  assert.equal(dom.composerEl.innerHTML, composerSnapshot);
  app.destroy();
});

test('4. Submitting #cs-send-form calls api.send(selectedId, text) and clears input', async () => {
  const dom = createDomStub();
  const api = createApiStub();
  const app = start({ document: dom.document, windowObj: {}, api, view });
  await app.refresh();

  dom.sendInputEl.value = 'continue with tests';
  await dom.appEl.dispatch('submit', { target: dom.sendFormEl });
  assert.deepEqual(api.calls.find((c) => c[0] === 'send'), ['send', 'mac~claude~s1', 'continue with tests']);
  assert.equal(dom.sendInputEl.value, '');
  app.destroy();
});

test('5. Clicking approve and deny calls api.approve(id, requestId, allow|deny)', async () => {
  const dom = createDomStub();
  const api = createApiStub();
  const app = start({ document: dom.document, windowObj: {}, api, view });
  await app.refresh();

  await dom.appEl.dispatch('click', { target: dom.actionTarget({ 'data-action': 'approve', 'data-id': 'mac~claude~s1', 'data-val': 'req-1' }) });
  await dom.appEl.dispatch('click', { target: dom.actionTarget({ 'data-action': 'deny', 'data-id': 'mac~claude~s1', 'data-val': 'req-1' }) });
  assert.deepEqual(api.calls.filter((c) => c[0] === 'approve'), [
    ['approve', 'mac~claude~s1', 'req-1', 'allow'],
    ['approve', 'mac~claude~s1', 'req-1', 'deny'],
  ]);
  app.destroy();
});

test('6. Submitting Pair form calls api.claim(code, name) and switches to needs', async () => {
  const dom = createDomStub();
  let authed = false;
  const api = createApiStub({
    async me() {
      if (!authed) { const e = new Error('unauthorized'); e.code = 'unauthorized'; throw e; }
      return { role: 'device', deviceId: 'd1', node: 'mac' };
    },
    async claim(code, name) { authed = true; api.calls.push(['claim', code, name]); return { deviceId: 'd1' }; },
  });
  const app = start({ document: dom.document, windowObj: {}, api, view });
  await app.refresh();
  assert.equal(app.getState().tab, 'pair');

  const pairForm = dom.actionTarget({ 'data-action': 'pair' }, { elements: { code: { value: '123456' }, name: { value: 'iPhone' } } });
  await dom.appEl.dispatch('submit', { target: pairForm });
  assert.deepEqual(api.calls.find((c) => c[0] === 'claim'), ['claim', '123456', 'iPhone']);
  assert.equal(app.getState().tab, 'needs');
  app.destroy();
});

test('7. open-port calls openBrowser on Desktop and loads browserPreview on iPhone', async () => {
  const dom1 = createDomStub();
  const api1 = createApiStub();
  const opened = [];
  const desktopApp = start({ document: dom1.document, windowObj: { stunterm: { openBrowser(u) { opened.push(u); } } }, api: api1, view });
  await desktopApp.refresh();
  await dom1.appEl.dispatch('click', { target: dom1.actionTarget({ 'data-action': 'open-port', 'data-val': '5173' }) });
  assert.deepEqual(opened, ['http://127.0.0.1:5173']);
  assert.equal(api1.calls.filter((c) => c[0] === 'browserPreview').length, 0);
  desktopApp.destroy();

  const dom2 = createDomStub();
  const api2 = createApiStub();
  const mobileApp = start({ document: dom2.document, windowObj: {}, api: api2, view });
  await mobileApp.refresh();
  await dom2.appEl.dispatch('click', { target: dom2.actionTarget({ 'data-action': 'open-port', 'data-val': '5173' }) });
  assert.equal(mobileApp.getState().tab, 'preview');
  assert.deepEqual(api2.calls.find((c) => c[0] === 'browserPreview'), ['browserPreview', 'mac']);
  assert.ok(dom2.mainEl.innerHTML.includes('http://127.0.0.1:5173'));
  mobileApp.destroy();
});

test('8. quote-diff and insertIntoComposer append text without wiping existing draft', async () => {
  const dom = createDomStub();
  const api = createApiStub();
  const app = start({ document: dom.document, windowObj: {}, api, view });
  await app.refresh();

  dom.sendInputEl.value = 'Please check';
  await dom.appEl.dispatch('click', { target: dom.actionTarget({ 'data-action': 'tab', 'data-val': 'diff' }) });
  await dom.appEl.dispatch('click', { target: dom.actionTarget({ 'data-action': 'quote-diff' }) });
  assert.equal(dom.sendInputEl.value, 'Please check Regarding src/index.js: ');

  app.insertIntoComposer('line 42');
  assert.equal(dom.sendInputEl.value, 'Please check Regarding src/index.js: line 42');
  app.destroy();
});

test('9. windowObj.stunterm.onElementPicked inserts grabbed DOM element into #cs-send-input', async () => {
  const dom = createDomStub();
  const api = createApiStub();
  let pickedCb = null;
  const app = start({ document: dom.document, windowObj: { stunterm: { onElementPicked(cb) { pickedCb = cb; } } }, api, view });
  await app.refresh();

  dom.sendInputEl.value = 'Fix button';
  assert.equal(typeof pickedCb, 'function');
  pickedCb('<button.btn-primary>Save</button>');
  assert.equal(dom.sendInputEl.value, 'Fix button <button.btn-primary>Save</button>');
  app.destroy();
});

test('10. palette-open + search queries api.search and resume-session calls api.resumeSession', async () => {
  const dom = createDomStub();
  const api = createApiStub();
  const app = start({ document: dom.document, windowObj: {}, api, view });
  await app.refresh();

  await dom.appEl.dispatch('click', { target: dom.actionTarget({ 'data-action': 'palette-open' }) });
  assert.equal(app.getState().paletteOpen, true);
  assert.equal(dom.paletteEl.hidden, false);

  await dom.appEl.dispatch('input', { target: dom.actionTarget({ 'data-action': 'palette-search' }, { value: 'auth' }) });
  assert.deepEqual(api.calls.find((c) => c[0] === 'search'), ['search', 'auth', 'all']);
  assert.ok(dom.paletteEl.innerHTML.includes('data-action="resume-session"'));

  await dom.appEl.dispatch('click', { target: dom.actionTarget({ 'data-action': 'resume-session', 'data-id': 'c-99', 'data-val': 'claude' }) });
  assert.deepEqual(api.calls.find((c) => c[0] === 'resumeSession'), ['resumeSession', { sessionId: 'c-99', vendor: 'claude' }]);
  assert.equal(app.getState().paletteOpen, false);
  app.destroy();
});

test('11. API error sets state.error to err.code and paints error banner cleanly', async () => {
  const dom = createDomStub();
  const api = createApiStub({
    async send() { const err = new Error('rate limited'); err.code = 'rate_limited'; throw err; },
  });
  const app = start({ document: dom.document, windowObj: {}, api, view });
  await app.refresh();

  dom.sendInputEl.value = 'hi';
  await dom.appEl.dispatch('submit', { target: dom.sendFormEl });
  assert.equal(app.getState().error, 'rate_limited');
  assert.ok(dom.topEl.innerHTML.includes('rate_limited'));
  app.destroy();
});

test('12. filter-node updates state.nodeFilter and tabs switch', async () => {
  const dom = createDomStub();
  const api = createApiStub({
    async sessions(scope) {
      api.calls.push(['sessions', scope]);
      return {
        sessions: [
          { id: 'mac~claude~s1', node: 'mac', vendor: 'claude', title: 'Mac job', state: 'needs_you', caps: { send: true, approve: true }, needs: { kind: 'permission', requestId: 'r1', fullCommand: 'ls' } },
          { id: 'pc~codex~s2', node: 'pc', vendor: 'codex', title: 'PC job', state: 'working', caps: { send: true } },
        ],
        nodes: [{ name: 'mac', ok: true, away: true }, { name: 'pc', ok: true, away: true }],
      };
    },
  });
  const app = start({ document: dom.document, windowObj: {}, api, view });
  await app.refresh();

  await dom.appEl.dispatch('click', { target: dom.actionTarget({ 'data-action': 'filter-node', 'data-val': 'pc' }) });
  assert.equal(app.getState().nodeFilter, 'pc');
  assert.ok(dom.mainEl.innerHTML.includes('data-action="select-session" data-id="pc~codex~s2"'));
  assert.ok(!dom.mainEl.innerHTML.includes('data-action="select-session" data-id="mac~claude~s1"'));

  await dom.appEl.dispatch('click', { target: dom.actionTarget({ 'data-action': 'tab', 'data-val': 'projects' }) });
  assert.ok(dom.mainEl.innerHTML.includes('class="proj-grid"'));
  app.destroy();
});

test('switches read only the selected conversation and isolate drafts and late replies', async t => {
  const dom = createDomStub();
  let finish;
  const ids = ['a', 'b', 'c'];
  const api = createApiStub({
    sessions: async () => ({
      nodes: [{ name: 'mac', ok: true }],
      sessions: ids.map(id => ({ id, title: id, node: 'mac', state: 'idle', caps: { send: true, read: true } })),
    }),
    messages: id => id === 'b' ? new Promise(resolve => { finish = resolve; }) : Promise.resolve([{ text: id }]),
  });
  const app = start({ document: dom.document, api, view });
  t.after(app.destroy);
  await app.refresh();
  api.calls.length = 0;
  const choose = id => dom.appEl.dispatch('click', {
    target: dom.actionTarget({ 'data-action': 'select-session', 'data-id': id }),
  });
  dom.sendInputEl.value = 'for A';
  const slow = choose('b');
  assert.equal(dom.sendInputEl.value, '');
  dom.sendInputEl.value = 'for B';
  await choose('c');
  finish([{ text: 'late' }]);
  await slow;
  assert.deepEqual(app.getState().messages, [{ text: 'c' }]);
  await choose('a');
  assert.equal(dom.sendInputEl.value, 'for A');
  assert.deepEqual(api.calls, []);
});

test('hidden dashboard disconnects, skips requests and re-subscribes once on return', async t => {
  const dom = createDomStub();
  const api = createApiStub();
  const app = start({ document: dom.document, api, view });
  t.after(app.destroy);
  await app.refresh();
  api.calls.length = 0;
  app.setActive(false);
  await app.refresh();
  assert.deepEqual(api.calls, [['unsub']]);
  await app.setActive(true);
  assert.deepEqual(api.calls.map(c => c[0]), ['unsub', 'subscribe', 'sessions']);
});

test('live search appears before history returns and the palette keeps its focused input', async t => {
  const dom = createDomStub();
  const api = createApiStub();
  const results = { innerHTML: '' };
  let focused = 0;
  dom.paletteEl.querySelector = selector => selector === 'input' ? { focus() { focused++; } } : focused ? results : null;
  const app = start({ document: dom.document, api, view });
  t.after(app.destroy);
  await app.refresh();
  await dom.document.dispatchKey({ metaKey: true, key: 'k' });
  const type = value => dom.appEl.dispatch('input', { target: dom.actionTarget({ 'data-action': 'palette-search' }, { value }) });
  const first = type('a');
  const second = type('app');
  assert.match(results.innerHTML, /select-session/);
  await Promise.all([first, second]);
  assert.equal(focused, 1);
  assert.deepEqual(api.calls.filter(c => c[0] === 'search'), [['search', 'app', 'all']]);
});

test('resume preserves the original folder and reports an unavailable runtime', async t => {
  const dom = createDomStub();
  let body;
  const api = createApiStub({ me: async () => ({ node: 'mac', role: 'local' }), resumeSession: async payload => { body = payload; return { launched: false }; } });
  const app = start({ document: dom.document, api, view });
  t.after(app.destroy);
  await app.refresh();
  await dom.appEl.dispatch('click', { target: dom.actionTarget({
    'data-action': 'resume-session', 'data-id': 'c42', 'data-val': 'codex', 'data-node': 'mac', 'data-cwd': '/work/space repo',
  }) });
  assert.equal(body.cwd, '/work/space repo');
  assert.match(app.getState().error, /herdr-core/);
});

test('next request cycles by waiting time across real machine names', async t => {
  const dom = createDomStub();
  const api = createApiStub({
    sessions: async () => ({
      sessions: ['office-win', 'home-studio'].map((node, i) => ({
        id: String(i), node, state: 'needs_you', needs: { since: 10 - i },
        title: node, vendor: 'codex', caps: { read: true },
      })),
      nodes: [{ name: 'office-win', ok: true }, { name: 'home-studio', ok: true }],
    }),
  });
  const app = start({ document: dom.document, api, view });
  t.after(app.destroy);
  await app.refresh();
  assert.equal(app.getState().selectedId, '1');
  await dom.document.dispatchKey({ metaKey: true, shiftKey: true, key: 'u' });
  assert.equal(app.getState().selectedId, '0');
  await dom.appEl.dispatch('click', { target: dom.actionTarget({ 'data-action': 'next-need' }) });
  assert.equal(app.getState().selectedId, '1');
  assert.match(dom.mainEl.innerHTML, /data-val="office-win"/);
});
