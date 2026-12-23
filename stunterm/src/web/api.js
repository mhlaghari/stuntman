(function () {
  'use strict';

  const enc = encodeURIComponent;

  function qs(params) {
    const parts = [];
    for (const [k, v] of Object.entries(params || {})) {
      if (v !== undefined && v !== null && v !== '') {
        parts.push(enc(k) + '=' + enc(v));
      }
    }
    return parts.length ? '?' + parts.join('&') : '';
  }

  function createApi({ fetchFn = globalThis.fetch, base = '', token = '', pollOnly = false } = {}) {
    const authToken = token ? String(token) : '';

    function buildHeaders(extra) {
      const h = extra ? { ...extra } : {};
      if (authToken) h.Authorization = 'Bearer ' + authToken;
      return Object.keys(h).length ? h : undefined;
    }

    async function req(method, url, body) {
      const opts = { method };
      if (base === '') opts.credentials = 'same-origin';
      const headers = buildHeaders(body !== undefined ? { 'Content-Type': 'application/json' } : null);
      if (headers) opts.headers = headers;
      if (body !== undefined) opts.body = JSON.stringify(body);
      const res = await fetchFn(base + url, opts);
      let json = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      if (!res.ok) {
        const code = (json && json.error) || 'http_' + res.status;
        const err = new Error(code);
        err.status = res.status;
        err.code = code;
        throw err;
      }
      return json;
    }

    function parseSseBlock(block, onEvent) {
      for (const line of block.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        const raw = line.slice(5).trim();
        if (!raw) continue;
        try {
          onEvent(JSON.parse(raw));
        } catch {
          // ignore malformed JSON frames
        }
      }
    }

    function subscribe(onEvent, opts = {}) {
      const {
        EventSourceCtor = globalThis.EventSource,
        retryMs = 3000,
        pollMs = 2500,
        setTimeoutFn = setTimeout,
        clearTimeoutFn = clearTimeout,
      } = opts;
      let closed = false;
      let es = null;
      let timer = null;
      let abortCtrl = null;

      function schedule(fn, ms) {
        if (closed) return;
        timer = setTimeoutFn(() => {
          timer = null;
          fn();
        }, ms);
      }

      function openEs(url, retryFn) {
        es = new EventSourceCtor(url);
        es.onmessage = (ev) => {
          try { onEvent(JSON.parse(ev.data)); } catch {}
        };
        es.onerror = () => {
          if (es) { try { es.close(); } catch {} es = null; }
          schedule(retryFn, retryMs);
        };
      }

      async function connectTokenStream() {
        if (closed) return;
        if (typeof fetchFn !== 'function') {
          if (typeof EventSourceCtor === 'function') openEs(base + '/v1/events' + qs({ token: authToken }), connectTokenStream);
          return;
        }
        abortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
        try {
          const fetchOpts = { method: 'GET', headers: buildHeaders() };
          if (abortCtrl) fetchOpts.signal = abortCtrl.signal;
          const res = await fetchFn(base + '/v1/events', fetchOpts);
          if (closed) return;
          if (!res || !res.ok) { schedule(connectTokenStream, retryMs); return; }
          if (res.body && typeof res.body.getReader === 'function') {
            const reader = res.body.getReader();
            const dec = typeof TextDecoder === 'function' ? new TextDecoder() : null;
            let buf = '';
            while (!closed) {
              const { done, value } = await reader.read();
              if (done) break;
              buf += dec ? dec.decode(value, { stream: true }) : String(value || '');
              const parts = buf.split(/\r?\n\r?\n/);
              buf = parts.pop() || '';
              for (const part of parts) parseSseBlock(part, onEvent);
            }
            if (!closed) schedule(connectTokenStream, retryMs);
            return;
          }
          onEvent({ type: 'resync' });
          schedule(connectTokenStream, pollMs);
        } catch {
          if (!closed) schedule(connectTokenStream, retryMs);
        } finally {
          abortCtrl = null;
        }
      }

      function pollLoop() {
        if (closed) return;
        onEvent({ type: 'resync' });
        schedule(pollLoop, opts.pollMs || 4000);
      }

      function connect() {
        if (closed) return;
        if (pollOnly) { schedule(pollLoop, opts.pollMs || 4000); return; }
        if (authToken) { connectTokenStream(); return; }
        openEs(base + '/v1/events', connect);
      }

      connect();

      return function close() {
        closed = true;
        if (timer !== null) { clearTimeoutFn(timer); timer = null; }
        if (abortCtrl) { try { abortCtrl.abort(); } catch {} abortCtrl = null; }
        if (es) { try { es.close(); } catch {} es = null; }
      };
    }

    return {
      me: () => req('GET', '/v1/me'),
      claim: (code, name) => req('POST', '/v1/pair/claim', { code, name }),
      logout: () => req('POST', '/v1/logout'),
      sessions: (scope = 'all') => req('GET', '/v1/sessions' + qs({ scope })),
      messages: (id, limit = 80) => req('GET', '/v1/sessions/' + enc(id) + '/messages' + qs({ limit })),
      send: (id, text) => req('POST', '/v1/sessions/' + enc(id) + '/send', { text }),
      approve: (id, requestId, decision) => req('POST', '/v1/sessions/' + enc(id) + '/approve', { requestId, decision }),
      screen: (id) => req('GET', '/v1/sessions/' + enc(id) + '/screen'),
      pressKey: (id, key, mark) => req('POST', '/v1/sessions/' + enc(id) + '/key', { key, mark }),
      projectHome: (key, node) => req('GET', '/v1/projects/' + enc(key) + '/home' + qs({ node })),
      pinProject: (key, node, pinned) => req('POST', '/v1/projects/' + enc(key) + '/pin', { node, pinned }),
      connect: (role) => req('POST', '/v1/connect', { role }),
      addPeer: (url, code) => req('POST', '/v1/peers', { url, code }),
      startSession: (body) => req('POST', '/v1/sessions', body),
      away: (node) => req('GET', '/v1/away' + (node ? qs({ node }) : '')),
      setAway: (on, node) => req('PUT', '/v1/away', { on, ...(node ? { node } : {}) }),
      projects: (scope = 'all', fresh) => req('GET', '/v1/projects' + qs({ scope, fresh: fresh ? 1 : undefined })),
      addProject: (path, node) => req('POST', '/v1/projects', { path, ...(node ? { node } : {}) }),
      diff: ({ session, project, source = 'unstaged', node } = {}) => req('GET', '/v1/diff' + qs({ session, project, source, node })),
      docs: ({ session, project, file, node } = {}) => req('GET', '/v1/docs' + qs({ session, project, file, node })),
      ports: (scope = 'all') => req('GET', '/v1/ports' + qs({ scope })),
      handoff: session => req('GET', '/v1/handoff' + qs({ session })),
      transfer: (body, launch) => req('POST', launch ? '/v1/handoff/launch' : '/v1/handoff/send', body),
      briefing: since => req('GET', '/v1/briefing' + qs({ scope: 'all', since })),
      telemetry: (scope = 'all') => req('GET', '/v1/telemetry' + qs({ scope })),
      search: (q, scope = 'all') => req('GET', '/v1/search' + qs({ q, scope })),
      moveSession: (id) => req('POST', '/v1/sessions/' + enc(id) + '/move', {}),
      resumeSession: (body) => req('POST', '/v1/sessions/resume', body),
      browserStatus: (node) => req('GET', '/v1/browser/status' + (node ? qs({ node }) : '')),
      browserPreview: (node) => req('GET', '/v1/browser/preview' + (node ? qs({ node }) : '')),
      browserCommand: (body) => req('POST', '/v1/browser/command', body),
      subscribe,
    };
  }

  const api = { createApi };
  if (typeof module === 'object') module.exports = api; else window.CSApi = api;
})();
