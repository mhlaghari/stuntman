'use strict';

const http = require('node:http');
const { stateDir, openStore } = require('../src/node/store.js');

const MAX_STDIN_BYTES = 1048576;
const MAX_RESP_BYTES = 32768;

function readStdin(maxBytes) {
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let over = false;
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    process.stdin.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) { over = true; chunks.length = 0; return; }
      chunks.push(chunk);
    });
    process.stdin.on('end', () => finish(over ? null : Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => finish(null));
  });
}

function trimToolResponse(payload) {
  const tr = payload.tool_response;
  if (tr === undefined || tr === null) return;
  if (typeof tr === 'string') {
    if (Buffer.byteLength(tr, 'utf8') > MAX_RESP_BYTES) payload.tool_response = '[trimmed]';
    return;
  }
  if (typeof tr === 'object') {
    try {
      if (Buffer.byteLength(JSON.stringify(tr), 'utf8') > MAX_RESP_BYTES) payload.tool_response = '[trimmed]';
    } catch {
      payload.tool_response = '[trimmed]';
    }
  }
}

function postHook(port, token, bodyStr, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/v1/hook',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr, 'utf8'),
        Authorization: `Bearer ${token}`,
      },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) return done(null);
        try { done(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { done(null); }
      });
      res.on('error', () => done(null));
    });
    req.on('timeout', () => { req.destroy(); done(null); });
    req.on('error', () => done(null));
    req.end(bodyStr);
  });
}

async function main() {
  try {
    const vendor = process.argv[2] || 'claude';
    const store = openStore(stateDir({ env: process.env }));
    const nodeInfo = store.read('node.json', null);
    const token = store.readText('hook.token', '');
    const port = nodeInfo && Number(nodeInfo.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !token) return;

    const raw = await readStdin(MAX_STDIN_BYTES);
    if (!raw) return;

    let payload;
    try { payload = JSON.parse(raw); } catch { return; }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;

    trimToolResponse(payload);
    const carrier = {
      hc: process.env.HC_TERMINAL_ID || '',
      cmux: process.env.CMUX_PANEL_ID || '',
      tmux: process.env.TMUX_PANE || '',
    };
    const envTimeout = Number(process.env.CS_HOOK_TIMEOUT_MS);
    const timeoutMs = Number.isFinite(envTimeout) && envTimeout > 0
      ? envTimeout
      : (payload.hook_event_name === 'PermissionRequest' ? 250000 : 2000);

    const reply = await postHook(port, token, JSON.stringify({ vendor, payload, carrier }), timeoutMs);
    if (payload.hook_event_name !== 'PermissionRequest' || !reply) return;

    if (reply.decision === 'allow') {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
      }) + '\n');
    } else if (reply.decision === 'deny') {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'Denied from Callsheet' } },
      }) + '\n');
    }
  } catch {
    // Always exit 0 with empty stdout/stderr.
  }
}

main().then(() => { process.exitCode = 0; });
