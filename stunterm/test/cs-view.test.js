'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  esc,
  needsYou,
  ready,
  matchProject,
  mergeProjects,
  actionsFor,
  composerModel,
  renderTop,
  renderMain,
  renderPalette,
  renderTabbar,
} = require('../src/web/view.js');

function assertSafeAttrs(html) {
  for (const tag of html.match(/<[^>]+>/g) || []) {
    assert.ok(!/\s(on\w+|style)=/i.test(tag), `forbidden inline attr in tag: ${tag}`);
  }
}

test('1. esc escapes <img onerror=x> and quotes cleanly', () => {
  assert.equal(esc('<img onerror=x>'), '&lt;img onerror=x&gt;');
  assert.equal(esc('a & "b" \'c\''), 'a &amp; &quot;b&quot; &#39;c&#39;');
  assert.equal(esc(null), '');
});

test('2. needsYou sorts oldest needs.since first', () => {
  const list = [
    { id: 's-new', state: 'needs_you', needs: { since: 300 } },
    { id: 's-idle', state: 'idle', needs: { since: 100 } },
    { id: 's-old', state: 'needs_you', needs: { since: 100 } },
    { id: 's-mid', state: 'needs_you', needs: { since: 200 } },
  ];
  assert.deepEqual(needsYou(list).map((s) => s.id), ['s-old', 's-mid', 's-new']);
});

test('3. ready returns only idle sessions with caps.send', () => {
  const list = [
    { id: 'a', state: 'idle', caps: { send: true } },
    { id: 'b', state: 'idle', caps: { send: false } },
    { id: 'c', state: 'working', caps: { send: true } },
    { id: 'd', state: 'needs_you', caps: { send: true } },
    { id: 'e', state: 'idle', caps: { send: true } },
  ];
  assert.deepEqual(ready(list).map((s) => s.id), ['a', 'e']);
});

test('4. matchProject enforces strict boundary (/work/app matches /work/app/src and exact, NOT /work/app-2)', () => {
  const projects = [
    { key: 'root', name: 'Work', node: 'mac', root: '/work' },
    { key: 'app', name: 'App', node: 'mac', root: '/work/app' },
    { key: 'pc-app', name: 'App', node: 'pc', root: '/work/app' },
  ];
  assert.equal(matchProject({ node: 'mac', cwd: '/work/app/src' }, projects)?.key, 'app');
  assert.equal(matchProject({ node: 'mac', cwd: '/work/app' }, projects)?.key, 'app');
  assert.equal(matchProject({ node: 'mac', cwd: '/work/app-2' }, projects)?.key, 'root');
  assert.equal(matchProject({ node: 'mac', cwd: '/work/app-2' }, [{ key: 'app', node: 'mac', root: '/work/app' }]), null);
});

test('5. matchProject handles Windows paths case-insensitively', () => {
  const projects = [
    { key: 'win-app', name: 'App', node: 'pc', root: 'C:\\Work\\App' },
    { key: 'mac-app', name: 'App', node: 'mac', root: 'C:\\Work\\App' },
  ];
  assert.equal(matchProject({ node: 'pc', cwd: 'c:\\work\\app\\sub' }, projects)?.key, 'win-app');
  assert.equal(matchProject({ node: 'pc', cwd: 'c:/work/app/sub' }, projects)?.key, 'win-app');
  assert.equal(matchProject({ node: 'pc', cwd: 'c:\\work\\app2' }, projects), null);
});

test('6. mergeProjects merges Mac + PC paths under one key sorted by name', () => {
  const merged = mergeProjects([
    { key: 'zeta', name: 'Zeta', node: 'pc', root: 'D:\\zeta' },
    { key: 'alpha', name: 'Alpha', node: 'mac', root: '/Users/h/alpha' },
    { key: 'alpha', name: 'Alpha', node: 'pc', root: 'C:\\dev\\alpha' },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].name, 'Alpha');
  assert.deepEqual(merged[0].places, [
    { node: 'mac', root: '/Users/h/alpha' },
    { node: 'pc', root: 'C:\\dev\\alpha' },
  ]);
  assert.equal(merged[1].name, 'Zeta');
});

test('7. renderMain displays a 500-char needs.fullCommand in full without truncation', () => {
  const longCmd = 'npm run build -- ' + 'x'.repeat(483);
  assert.equal(longCmd.length, 500);
  const html = renderMain({
    tab: 'needs',
    selectedId: 's1',
    nodes: [{ name: 'mac', ok: true, away: true }],
    sessions: [{
      id: 's1',
      node: 'mac',
      state: 'needs_you',
      caps: { send: true, approve: true },
      needs: { kind: 'permission', tool: 'Bash', requestId: 'req-1', fullCommand: longCmd, since: 10 },
    }],
  });
  assert.ok(html.includes(`<pre class="perm-cmd">${longCmd}</pre>`));
  assert.ok(html.includes('data-action="approve"'));
  assert.ok(html.includes('data-action="deny"'));
  assertSafeAttrs(html);
});

test('8. actionsFor enables approve when caps.approve & requestId set, and shows Away is off when disabled', () => {
  const base = {
    id: 's1',
    node: 'mac',
    state: 'needs_you',
    caps: { send: true, approve: true },
    needs: { kind: 'permission', requestId: 'r1' },
  };
  assert.deepEqual(actionsFor(base, [{ name: 'mac', ok: true }]), { reply: true, approve: true, reason: '' });

  const noAway = { ...base, caps: { send: true, approve: false } };
  const acts = actionsFor(noAway, [{ name: 'mac', ok: true }]);
  assert.equal(acts.reply, true);
  assert.equal(acts.approve, false);
  assert.match(acts.reason, /Away is off/i);

  const cm = composerModel({ tab: 'needs', selectedId: 's1', sessions: [noAway], nodes: [{ name: 'mac', ok: true }] });
  assert.equal(cm.visible, true);
  assert.equal(cm.canSend, true);
});

test('9. actionsFor disables reply & approve when session node is offline (ok: false)', () => {
  const s = {
    id: 's1',
    node: 'pc',
    state: 'needs_you',
    caps: { send: true, approve: true },
    needs: { kind: 'permission', requestId: 'r1' },
  };
  const acts = actionsFor(s, [{ name: 'pc', ok: false }]);
  assert.deepEqual(acts, { reply: false, approve: false, reason: 'pc is offline' });

  const cm = composerModel({ tab: 'sessions', selectedId: 's1', sessions: [s], nodes: [{ name: 'pc', ok: false }] });
  assert.equal(cm.visible, true);
  assert.equal(cm.canSend, false);
  assert.equal(cm.readOnlyReason, 'pc is offline');
});

test('10. renderMain renders Pair form with name="code" and name="name"', () => {
  const html = renderMain({ tab: 'pair' });
  assert.ok(html.includes('data-action="pair"'));
  assert.ok(html.includes('name="code"'));
  assert.ok(html.includes('name="name"'));
  assertSafeAttrs(html);
});

test('11. renderMain renders Diff tab with hunks and quote-diff button', () => {
  const html = renderMain({
    tab: 'diff',
    diffSource: 'staged',
    diff: {
      summary: { files: 1, additions: 1, deletions: 1 },
      files: [{
        path: 'src/app.js',
        status: 'modified',
        patch: '@@ -1,2 +1,2 @@\n-oldLine()\n+newLine(<script>)',
      }],
    },
  });
  assert.ok(html.includes('data-action="diff-source" data-val="staged"'));
  assert.ok(html.includes('data-action="quote-diff"'));
  assert.ok(html.includes('diff-hunk'));
  assert.ok(html.includes('diff-add'));
  assert.ok(html.includes('diff-del'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(!html.includes('<script>'));
  assertSafeAttrs(html);
});

test('12. renderMain renders Docs tab via CSMarkdown.renderMarkdown safely escaped', () => {
  const html = renderMain({
    tab: 'docs',
    docsList: [{ label: 'SPEC.md', path: '/repo/SPEC.md' }],
    activeDoc: { path: '/repo/SPEC.md', content: '# Heading\n\n<img onerror=x src=y>\n\n**safe**' },
  });
  assert.ok(html.includes('data-action="open-doc"'));
  assert.ok(html.includes('<h1>Heading</h1>'));
  assert.ok(html.includes('<strong>safe</strong>'));
  assert.ok(html.includes('&lt;img onerror=x src=y&gt;'));
  assert.ok(!html.includes('<img'));
  assertSafeAttrs(html);
});

test('13. renderMain renders Preview tab with base64 PNG, console errors, and port pills', () => {
  const html = renderMain({
    tab: 'preview',
    selectedId: 's1',
    sessions: [{ id: 's1', node: 'mac', state: 'working', ports: [5173, 3000], caps: { send: true } }],
    preview: {
      url: 'http://localhost:5173/home',
      pngBase64: 'iVBORw0KGgoAAAANSUhEUg==',
      consoleErrors: ['TypeError: x is undefined', '<img onerror=x>'],
    },
  });
  assert.ok(html.includes('<img class="preview-img" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=="'));
  assert.ok(html.includes('http://localhost:5173/home'));
  assert.ok(html.includes('TypeError: x is undefined'));
  assert.ok(html.includes('&lt;img onerror=x&gt;'));
  assert.ok(html.includes('data-action="open-port" data-val="5173"'));
  assert.ok(html.includes('data-action="preview-refresh"'));
  assertSafeAttrs(html);
});

test('14. renderTop renders unreachable banner, telemetry strip, and zero style= or onerror= attrs', () => {
  const html = renderTop({
    nodes: [
      { name: 'mac', ok: false, away: false },
      { name: 'pc', ok: true, away: true },
    ],
    telemetry: {
      todayRuns: 12,
      todayPass: 10,
      todayFail: 2,
      quotasText: 'Claude 42%',
      onBattery: true,
    },
  });
  assert.ok(html.includes('CALLSHEET'));
  assert.ok(html.includes('mac is unreachable'));
  assert.ok(html.includes('Runs: 12'));
  assert.ok(html.includes('Pass 10 / Fail 2'));
  assert.ok(html.includes('Claude 42%'));
  assert.ok(html.includes('Battery'));
  assert.ok(html.includes('data-action="palette-open"'));
  assertSafeAttrs(html);
});

test('15. renderPalette, renderTabbar, and Projects tab render expected actions safely', () => {
  const pal = renderPalette({
    searchQuery: 'auth <x>',
    searchResults: {
      items: [
        { kind: 'conversation', vendor: 'claude', sessionId: 'c1', title: 'Fix auth' },
        { kind: 'vault', path: '/vault/me/profile.md', title: 'Profile' },
      ],
    },
  });
  assert.ok(pal.includes('data-action="palette-search"'));
  assert.ok(pal.includes('value="auth &lt;x&gt;"'));
  assert.ok(pal.includes('data-action="resume-session" data-id="c1"'));
  assert.ok(pal.includes('data-action="open-doc" data-id="/vault/me/profile.md"'));
  assertSafeAttrs(pal);

  const tabbar = renderTabbar({ tab: 'needs', sessions: [{ id: '1', state: 'needs_you' }] });
  assert.ok(tabbar.includes('Sessions (1)'));
  assertSafeAttrs(tabbar);

  const projHtml = renderMain({
    tab: 'projects',
    projects: [
      { key: 'app', name: 'App', node: 'mac', root: '/work/app' },
      { key: 'app', name: 'App', node: 'pc', root: 'C:\\work\\app' },
    ],
    sessions: [{ id: 's1', node: 'mac', cwd: '/work/app/src', state: 'working' }],
  });
  assert.match(projHtml, /badge-mac">mac<.*badge-pc">pc</);
  assertSafeAttrs(projHtml);

  const now = 1_700_000_000_000;
  const card = (at, extra) => ({ about: 'A <b>tool</b>', last: { vendor: 'codex', at, asked: 'fix it', answer: 'Fixed.' }, next: 'Ship it', at, ...extra });
  const list = renderMain({ tab: 'projects', now, seen: {},
    projects: [
      { key: 'old', name: 'Old', node: 'mac', root: '/w/old', card: card(now - 20 * 86400000) },
      { key: 'busy', name: 'Busy', node: 'mac', root: '/w/busy', card: card(now) },
      { key: 'asks', name: 'Asks', node: 'mac', root: '/w/asks', card: card(now - 5) },
      { key: 'w', name: 'Holder', node: 'mac', root: '/w', card: card(now, { holds: true }) },
    ],
    sessions: [{ id: 'a', node: 'mac', cwd: '/w/busy', state: 'working', updatedAt: now }, { id: 'b', node: 'mac', cwd: '/w/asks', state: 'needs_you', updatedAt: now }] });
  assert.deepEqual([...list.matchAll(/<h3>([^<]+)<|<strong>([^<]+)</g)].map((m) => m[1] || m[2]),
    ['Needs you (1)', 'Asks', 'Working now (1)', 'Busy', 'Earlier (1)', 'Old']);
  assert.ok(list.includes('A &lt;b&gt;tool&lt;/b&gt;') && list.includes('Fixed.') && list.includes('Ship it'));
  assertSafeAttrs(list);
});

test('16. renderMain renders filter pills, nodeFilter, relative ages, and chat bubbles safely', () => {
  const now = 1_700_000_000_000;
  const baseState = {
    tab: 'needs',
    nodeFilter: 'pc',
    selectedId: 'pc-1',
    now,
    projects: [{ key: 'app', name: 'App', node: 'pc', root: 'C:\\Work\\app' }],
    sessions: [
      {
        id: 'pc-1', node: 'pc', vendor: 'codex', cwd: 'C:\\Work\\app', carrierLabel: 'hc:t7',
        state: 'needs_you', updatedAt: now - 180_000, caps: { send: true, approve: true },
        needs: { kind: 'permission', tool: 'Bash', requestId: 'r1', fullCommand: 'npm test', holdLeft: 90 },
      },
      {
        id: 'mac-1', node: 'mac', vendor: 'claude', cwd: '/work/other',
        state: 'working', updatedAt: now - 7_200_000, caps: { send: true },
      },
    ],
    messages: [
      { role: 'user', ts: '18:36', text: 'Run tests' },
      { role: 'assistant', ts: '18:37', text: 'Checking output' },
      { role: 'screen', ts: '18:38', text: '$ npm test' },
    ],
  };

  const html = renderMain(baseState);
  assert.ok(html.includes('data-action="filter-node" data-val="pc"'));
  assert.ok(html.includes('class="s-row st-needs needs-row selected"'));
  assert.ok(html.includes('class="s-time">3m</span>'));
  assert.ok(html.includes('class="vendor-tag v-codex"'));
  assert.ok(html.includes('class="badge badge-pc"'));
  assert.ok(!html.includes('data-id="mac-1"'), 'nodeFilter=pc should filter out mac sessions from queue');
  assert.ok(html.includes('class="msg msg-user"'));
  assert.ok(html.includes('class="msg msg-assistant"'));
  assert.ok(html.includes('class="msg msg-screen"'));
  assert.ok(html.includes('class="msg-body md-doc"><p>Checking output</p></div>'));
  assertSafeAttrs(html);

  const allHtml = renderMain({ ...baseState, nodeFilter: 'all' });
  assert.ok(allHtml.includes('data-id="mac-1"'));
  assert.ok(allHtml.includes('class="s-time">2h</span>'));
  assertSafeAttrs(allHtml);
});

test('17. sessions group under their project, worktrees included, with a start button per project', () => {
  const me = { role: 'local', node: 'mac' };
  const session = (id, extra) => ({ id, node: 'mac', vendor: 'claude', title: id, state: 'idle', caps: { read: true }, ...extra });
  const state = {
    tab: 'sessions', wide: true, me, selectedId: 'mac~claude-agents~a', panel: 'diff', diff: { files: [] },
    projects: [{ key: 'app', name: 'App', node: 'mac', root: '/work/app' }],
    sessions: [
      session('mac~claude-agents~a', { adapter: 'claude-agents', cwd: '/work/app', branch: 'main' }),
      session('mac~hc~t2', { cwd: '/state/trees/app/fix', root: '/work/app', branch: 'agent/fix', worktree: true }),
      session('mac~hc~t3', { cwd: '/work/site' }),
    ],
  };
  const html = renderMain(state);
  assert.deepEqual([...html.matchAll(/group-label">(?:<button[^>]*>|<span>)([^<]+)/g)].map((m) => m[1]), ['App', 'site']);
  assert.ok(html.includes('data-action="new-session" data-id="/work/app"'));
  assert.ok(html.includes('class="d-panel"'));
  assert.equal(composerModel(state).fork, true);
  assertSafeAttrs(html);
  const phone = { ...state, me: { role: 'device', node: 'mac' } };
  assert.ok(renderMain(phone).includes('data-action="new-session"'), 'a paired phone starts agents in known projects');
  assert.equal(composerModel(phone).fork, false);
});

test('17a. busy projects come first, then the latest turn, and requests stay on top', () => {
  const row = (title, state, updatedAt) => ({ id: title, node: 'mac', vendor: 'claude', title, state, updatedAt, cwd: `/w/${title.split('-')[0]}`, caps: {} });
  const html = renderMain({ tab: 'sessions', sessions: [
    row('alpha-old', 'idle', 10), row('beta-old', 'idle', 20), row('beta-new', 'idle', 90), row('gamma-busy', 'working', 5), row('delta-ask', 'needs_you', 1),
  ] });
  assert.deepEqual([...html.matchAll(/class="s-row[^>]*data-key="([^"]+)/g)].map((m) => m[1]), ['delta-ask', 'gamma-busy', 'beta-new', 'beta-old', 'alpha-old']);
});

test('17b. replies render as Markdown, prompts as text, and tool calls fold into one step list', () => {
  const html = renderMain({
    tab: 'sessions', selectedId: 's', sessions: [{ id: 's', node: 'mac', vendor: 'claude', state: 'idle', caps: { read: true } }],
    messages: [
      { role: 'user', text: '**raw** <b>', ts: 1 },
      { role: 'tool', tool: 'Bash', text: 'npm test', status: 'error', ts: 2 },
      { role: 'tool', tool: 'Bash', text: '<img onerror=x>', status: 'ok', ts: 3 },
      { role: 'assistant', text: '1. **one**', ts: 4 },
    ],
  });
  assert.ok(html.includes('**raw** &lt;b&gt;'));
  assert.match(html, /2 steps <span class="tools-names">Bash ×2<\/span><span class="tools-failed">1 failed/);
  assert.ok(html.includes('<ol start="1"><li><strong>one</strong></li></ol>'));
  assert.ok(html.includes('&lt;img onerror=x&gt;'));
  assertSafeAttrs(html);
});

test('18. createApi({ pollOnly: true }).subscribe schedules resync without EventSource or /v1/events fetch', () => {
  const { createApi } = require('../src/web/api.js');
  let fetchCalled = 0;
  let esCalled = 0;
  const scheduled = [];
  const cleared = [];
  let nextId = 1;

  const api = createApi({
    fetchFn: async () => { fetchCalled += 1; return { ok: true }; },
    base: 'http://127.0.0.1:4600',
    token: 'tok',
    pollOnly: true,
  });

  const events = [];
  const close = api.subscribe((ev) => events.push(ev), {
    EventSourceCtor: function FakeES() { esCalled += 1; },
    pollMs: 1234,
    setTimeoutFn: (fn, ms) => {
      const id = nextId++;
      scheduled.push({ id, fn, ms });
      return id;
    },
    clearTimeoutFn: (id) => cleared.push(id),
  });

  assert.equal(fetchCalled, 0);
  assert.equal(esCalled, 0);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 1234);

  scheduled[0].fn();
  assert.deepEqual(events, [{ type: 'resync' }]);
  assert.equal(scheduled.length, 2);
  assert.equal(scheduled[1].ms, 1234);

  close();
  assert.deepEqual(cleared, [2]);
  assert.equal(fetchCalled, 0);
  assert.equal(esCalled, 0);
});

test('19. renderTop compacts verbose bin/usages quotas and renderMain formats numeric epoch-ms timestamps', () => {
  const verboseQuotas = [
    'claude n/a — no session token',
    'codex n/a — not logged in',
    'deepseek balance $6.19 USD (live, metered — balance is the limit)',
  ].join('\n');

  const topHtml = renderTop({
    nodes: [{ name: 'mac', ok: true, away: false }],
    telemetry: { todayRuns: 3, todayPass: 3, todayFail: 0, quotasText: verboseQuotas },
  });
  assert.ok(topHtml.includes('>deepseek $6.19</span>'));
  assert.ok(topHtml.includes('title="claude n/a'));
  assert.equal(topHtml.includes('no session token</span>'), false);
  assertSafeAttrs(topHtml);

  const msgHtml = renderMain({
    tab: 'needs',
    selectedId: 's1',
    sessions: [{ id: 's1', node: 'mac', vendor: 'claude', state: 'working', caps: { send: true } }],
    messages: [
      { role: 'user', ts: 1797623118529, text: 'Numeric ts' },
      { role: 'assistant', ts: '18:36', text: 'String ts' },
    ],
  });
  const tsMatches = [...msgHtml.matchAll(/<div class="msg-meta"><span>[^<]+<\/span><span>([^<]*)<\/span><\/div>/g)].map((m) => m[1]);
  assert.equal(tsMatches.length, 2);
  assert.match(tsMatches[0], /^\d{2}:\d{2}$/);
  assert.equal(tsMatches[1], '18:36');
  assertSafeAttrs(msgHtml);
});
