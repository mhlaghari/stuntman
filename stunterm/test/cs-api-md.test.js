'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { esc, renderMarkdown } = require('../src/web/markdown-view.js');
const { createApi } = require('../src/web/api.js');

function makeFetchMock(handler) {
  const calls = [];
  async function fetchFn(url, opts) {
    calls.push({ url, opts });
    return handler(url, opts);
  }
  return { fetchFn, calls };
}

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
  };
}

test('1. renderMarkdown renders headings, fenced code blocks, and inline bold/code', () => {
  const md = [
    '# Title',
    '### Subheading',
    '',
    'Text with **bold** and `inline <code/>`.',
    '',
    '```js',
    'const x = 1 < 2 && 3 > 1;',
    '```',
  ].join('\n');

  const html = renderMarkdown(md);
  assert.ok(html.includes('<h1>Title</h1>'));
  assert.ok(html.includes('<h3>Subheading</h3>'));
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<code>inline &lt;code/&gt;</code>'));
  assert.ok(html.includes('<pre><code>const x = 1 &lt; 2 &amp;&amp; 3 &gt; 1;</code></pre>'));
});

test('2. renderMarkdown renders GFM pipe tables and task checklists', () => {
  const md = [
    '| Name | Status |',
    '| :--- | ---: |',
    '| api | **ok** |',
    '| ui | `todo` |',
    '',
    '- [x] Done item',
    '- [ ] Open item',
    '- Plain item',
  ].join('\n');

  const html = renderMarkdown(md);
  assert.ok(html.includes('<table><thead><tr><th>Name</th><th>Status</th></tr></thead>'));
  assert.ok(html.includes('<tbody><tr><td>api</td><td><strong>ok</strong></td></tr><tr><td>ui</td><td><code>todo</code></td></tr></tbody></table>'));
  assert.ok(html.includes('<ul><li><input type="checkbox" checked disabled> Done item</li>'));
  assert.ok(html.includes('<li><input type="checkbox" disabled> Open item</li>'));
  assert.ok(html.includes('<li>Plain item</li></ul>'));
});

test('3. renderMarkdown escapes <script>alert(1)</script> and <img onerror=x> with zero unescaped HTML', () => {
  const md = [
    '# <script>alert(1)</script>',
    '',
    'Hello <img onerror=x src=y> and **<svg onload=alert(1)>**',
    '',
    '> <iframe src="x"></iframe>',
  ].join('\n');

  const html = renderMarkdown(md);
  assert.equal(esc('<script>"\'&'), '&lt;script&gt;&quot;&#39;&amp;');
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('<svg'));
  assert.ok(!html.includes('<iframe'));
  for (const tag of html.match(/<[^>]+>/g) || []) {
    assert.ok(!/\s(on\w+|style)=/i.test(tag), `forbidden attr in tag: ${tag}`);
  }
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img onerror=x src=y&gt;'));
});

test('4. renderMarkdown blocks javascript:alert(1) links while allowing https://example.com', () => {
  const md = [
    '[bad1](javascript:alert(1))',
    '[bad2](data:text/html,<script>alert(1)</script>)',
    '[bad3](vbscript:msgbox(1))',
    '[good](https://example.com/a?x=1&y=2)',
    '[rel](/docs/readme.md)',
  ].join('\n');

  const html = renderMarkdown(md);
  assert.ok(!html.includes('javascript:'));
  assert.ok(!html.includes('data:text/html'));
  assert.ok(!html.includes('vbscript:'));
  assert.ok(html.includes('bad1'));
  assert.ok(html.includes('<a href="https://example.com/a?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">good</a>'));
  assert.ok(html.includes('<a href="/docs/readme.md" target="_blank" rel="noopener noreferrer">rel</a>'));
});

test('5. api.sessions("all") calls /v1/sessions?scope=all with credentials: same-origin', async () => {
  const { fetchFn, calls } = makeFetchMock(() => jsonRes(200, { sessions: [] }));
  const api = createApi({ fetchFn });
  const data = await api.sessions('all');
  assert.deepEqual(data, { sessions: [] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/v1/sessions?scope=all');
  assert.equal(calls[0].opts.method, 'GET');
  assert.equal(calls[0].opts.credentials, 'same-origin');
  assert.equal(calls[0].opts.headers, undefined);
});

test('6. api.messages("pc~hooks~a/b") encodes :id properly', async () => {
  const { fetchFn, calls } = makeFetchMock(() => jsonRes(200, { messages: [] }));
  const api = createApi({ fetchFn, base: 'https://host.test' });
  await api.messages('pc~hooks~a/b', 25);
  assert.equal(calls[0].url, 'https://host.test/v1/sessions/pc~hooks~a%2Fb/messages?limit=25');
});

test('7. api.send and api.approve send exact JSON bodies', async () => {
  const { fetchFn, calls } = makeFetchMock(() => jsonRes(200, { ok: true }));
  const api = createApi({ fetchFn });

  await api.send('s/1', 'hello world');
  assert.equal(calls[0].url, '/v1/sessions/s%2F1/send');
  assert.equal(calls[0].opts.method, 'POST');
  assert.equal(calls[0].opts.headers['Content-Type'], 'application/json');
  assert.equal(calls[0].opts.body, JSON.stringify({ text: 'hello world' }));

  await api.approve('s/1', 'req-9', 'allow');
  assert.equal(calls[1].url, '/v1/sessions/s%2F1/approve');
  assert.equal(calls[1].opts.method, 'POST');
  assert.equal(calls[1].opts.body, JSON.stringify({ requestId: 'req-9', decision: 'allow' }));
});

test('8. Non-2xx (401 { error: "unauthorized" }) throws Error with .status === 401 and .code === "unauthorized"', async () => {
  const { fetchFn } = makeFetchMock(() => jsonRes(401, { error: 'unauthorized' }));
  const api = createApi({ fetchFn });
  await assert.rejects(
    () => api.me(),
    (err) => err instanceof Error && err.status === 401 && err.code === 'unauthorized'
  );
});

test('9. api.diff, api.docs, api.telemetry, api.search, and api.browserPreview hit expected URLs', async () => {
  const { fetchFn, calls } = makeFetchMock(() => jsonRes(200, {}));
  const api = createApi({ fetchFn });

  await api.diff({ session: 's1', project: 'p1', source: 'staged' });
  await api.docs({ project: 'p1', file: 'README.md', node: 'n1' });
  await api.telemetry('local');
  await api.search('foo bar', 'all');
  await api.browserPreview('n2');

  assert.equal(calls[0].url, '/v1/diff?session=s1&project=p1&source=staged');
  assert.equal(calls[1].url, '/v1/docs?project=p1&file=README.md&node=n1');
  assert.equal(calls[2].url, '/v1/telemetry?scope=local');
  assert.equal(calls[3].url, '/v1/search?q=foo%20bar&scope=all');
  assert.equal(calls[4].url, '/v1/browser/preview?node=n2');
});

test('10. api.subscribe delivers parsed SSE JSON events', () => {
  const instances = [];
  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      instances.push(this);
    }
    close() { this.closed = true; }
  }

  const events = [];
  const api = createApi({ base: '/api' });
  const close = api.subscribe((ev) => events.push(ev), { EventSourceCtor: FakeEventSource });

  assert.equal(instances.length, 1);
  assert.equal(instances[0].url, '/api/v1/events');

  instances[0].onmessage({ data: JSON.stringify({ type: 'session', id: '1' }) });
  instances[0].onmessage({ data: 'not-json' });
  instances[0].onmessage({ data: JSON.stringify({ type: 'ping' }) });

  assert.deepEqual(events, [{ type: 'session', id: '1' }, { type: 'ping' }]);
  close();
  assert.equal(instances[0].closed, true);
});

test('11. api.subscribe reconnects after onerror and stops after close()', () => {
  const instances = [];
  const timers = [];
  const cleared = [];

  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      instances.push(this);
    }
    close() { this.closed = true; }
  }

  const api = createApi();
  const close = api.subscribe(() => {}, {
    EventSourceCtor: FakeEventSource,
    retryMs: 1234,
    setTimeoutFn: (fn, ms) => {
      const id = timers.length + 1;
      timers.push({ id, fn, ms });
      return id;
    },
    clearTimeoutFn: (id) => cleared.push(id),
  });

  assert.equal(instances.length, 1);
  instances[0].onerror();
  assert.equal(instances[0].closed, true);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 1234);

  timers[0].fn();
  assert.equal(instances.length, 2);

  instances[1].onerror();
  assert.equal(timers.length, 2);
  close();
  assert.deepEqual(cleared, [2]);
  timers[1].fn();
  assert.equal(instances.length, 2);
});

test('12. createApi with token sends Authorization Bearer header and omits credentials when base is set', async () => {
  const { fetchFn, calls } = makeFetchMock(() => jsonRes(200, { ok: true }));
  const api = createApi({ fetchFn, base: 'http://127.0.0.1:4600', token: 'local-tok-9' });

  await api.me();
  await api.send('s1', 'hi');

  assert.equal(calls[0].url, 'http://127.0.0.1:4600/v1/me');
  assert.equal(calls[0].opts.credentials, undefined);
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer local-tok-9');
  assert.equal(calls[1].opts.headers.Authorization, 'Bearer local-tok-9');
  assert.equal(calls[1].opts.headers['Content-Type'], 'application/json');
});

test('13. api.subscribe with token uses Authorization Bearer stream/polling fallback and cleans up on close()', async () => {
  const events = [];
  const timers = [];
  const cleared = [];
  let fetchCount = 0;
  let capturedHeaders = null;

  const fetchFn = async (url, opts) => {
    fetchCount += 1;
    capturedHeaders = opts.headers;
    if (fetchCount === 1) {
      const chunk = Buffer.from('data: {"type":"session","id":"s1"}\n\n', 'utf8');
      let readIdx = 0;
      return {
        ok: true,
        status: 200,
        body: {
          getReader() {
            return {
              async read() {
                if (readIdx++ === 0) return { done: false, value: chunk };
                return { done: true, value: undefined };
              },
            };
          },
        },
      };
    }
    return { ok: true, status: 200, body: null };
  };

  const api = createApi({ fetchFn, base: 'http://127.0.0.1:4600', token: 'tok-sse' });
  const close = api.subscribe((ev) => events.push(ev), {
    retryMs: 500,
    pollMs: 900,
    setTimeoutFn: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeoutFn: (id) => cleared.push(id),
  });

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(capturedHeaders.Authorization, 'Bearer tok-sse');
  assert.deepEqual(events, [{ type: 'session', id: 's1' }]);
  assert.equal(timers[0].ms, 500);

  await timers[0].fn();
  assert.deepEqual(events, [{ type: 'session', id: 's1' }, { type: 'resync' }]);
  assert.equal(timers[1].ms, 900);

  close();
  assert.deepEqual(cleared, [2]);
});
