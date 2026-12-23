'use strict';

// Fake herdr-core for tests. Speaks the hc protocol over stdio: one hello
// line, then framed mode ([channel u32 LE][kind u8][len u32 LE][payload]).
//
// Test knobs (env):
//   FAKE_HC_DIE_MS=<n>    exit after n milliseconds
//   FAKE_HC_SPLIT=1       write every byte separately
//   FAKE_HC_STALE=1       after subscribe send missed(seq 10), a stale
//                         event(seq 9) and a fresh event(seq 11)
//   FAKE_HC_HANG=<method> never reply to that method (keeps a call pending)
//   FAKE_HC_NOISY=1       write 2 MB to stderr before answering hello
//   FAKE_HC_NOSUB=1       answer events.subscribe with an error
//   FAKE_HC_REUSE=1       reuse the previous attach channel once it is closed
//   FAKE_HC_BLOCKED=1     start t1 in blocked (permission) state

const DIE_MS = parseInt(process.env.FAKE_HC_DIE_MS || '0', 10);
const SPLIT = process.env.FAKE_HC_SPLIT === '1';
const STALE = process.env.FAKE_HC_STALE === '1';
const HANG = process.env.FAKE_HC_HANG || '';
const NOISY = process.env.FAKE_HC_NOISY === '1';
const NOSUB = process.env.FAKE_HC_NOSUB === '1';
const REUSE = process.env.FAKE_HC_REUSE === '1';
const BLOCKED = process.env.FAKE_HC_BLOCKED === '1';

const HEADER = 9;
const MAX_PAYLOAD = 16 * 1024 * 1024;
const DATA = 0, CREDIT = 1, CLOSE = 2;

function writeOut(buf) {
  if (SPLIT) {
    for (let i = 0; i < buf.length; i++) process.stdout.write(Buffer.from([buf[i]]));
  } else {
    process.stdout.write(buf);
  }
}

function encode(channel, kind, payload = Buffer.alloc(0)) {
  const buf = Buffer.alloc(HEADER + payload.length);
  buf.writeUInt32LE(channel, 0);
  buf.writeUInt8(kind, 4);
  buf.writeUInt32LE(payload.length, 5);
  payload.copy(buf, HEADER);
  return buf;
}

const CWD = process.cwd();

const terminals = [
  {
    address: 't1',
    name: 't1',
    cwd: CWD,
    state: 'running',
    foreground: { pid: 1111, name: 'codex.exe', argv: ['codex.exe'], cwd: CWD },
    status: BLOCKED ? { state: 'blocked', app: 'codex', kind: 'permission' } : { state: 'working', app: 'codex' },
  },
  {
    address: 't2',
    name: 't2',
    cwd: CWD,
    state: 'running',
    foreground: { pid: 2222, name: 'powershell.exe', argv: ['powershell.exe'], cwd: CWD },
  },
];

let seq = 1; // the seq reported by the snapshot
let framed = false;
let nextChannel = 1;
let subChannel = null;
let reuseChannel = null;
const attached = new Set();
const sentLines = new Map();

function notify(method, params, channel) {
  const ch = channel != null ? channel : subChannel;
  if (ch == null) return;
  writeOut(encode(ch, DATA, Buffer.from(JSON.stringify({ jsonrpc: '2.0', method, params }))));
}

function reply(id, result) {
  writeOut(encode(0, DATA, Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result }))));
}

function replyError(id, message) {
  writeOut(encode(0, DATA, Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message } }))));
}

function handleRequest(msg) {
  const id = msg.id;
  const method = msg.method;
  const params = msg.params || {};
  if (HANG && method === HANG) return; // never reply (test knob)
  if (method === 'events.subscribe') {
    if (NOSUB) {
      replyError(id, 'subscribe is unavailable');
      return;
    }
    subChannel = nextChannel++;
    reply(id, { seq, terminals, channel: subChannel });
    if (STALE) {
      notify('missed', { seq: 10, terminals }, 0);
      notify('event', { seq: 9, type: 'status', terminal: 't1', data: { status: null } }, subChannel);
      notify('event', { seq: 11, type: 'status', terminal: 't1', data: { status: { state: 'working', app: 'codex' } } }, subChannel);
    }
    return;
  }
  if (method === 'terminal.attach') {
    const term = terminals.find((x) => x.address === params.terminal);
    if (!term) {
      replyError(id, 'no such terminal: ' + params.terminal);
      return;
    }
    let ch;
    if (REUSE && reuseChannel != null && !attached.has(reuseChannel)) {
      ch = reuseChannel; // the core reuses a channel number once it is closed
    } else {
      ch = nextChannel++;
    }
    reuseChannel = ch;
    attached.add(ch);
    reply(id, { channel: ch });
    writeOut(encode(ch, DATA, Buffer.from('fake screen مرحبا\r\n', 'utf8')));
    return;
  }
  if (method === 'terminal.run') {
    const rec = {
      address: 't3',
      name: 't3',
      cwd: CWD,
      state: 'running',
      foreground: { pid: 3333, name: 'powershell.exe', argv: ['powershell.exe'], cwd: CWD },
    };
    if (!terminals.some((x) => x.address === 't3')) terminals.push(rec);
    reply(id, { address: 't3', terminal: rec });
    seq += 1;
    notify('event', { seq, type: 'created', terminal: 't3', data: rec });
    return;
  }
  if (method === 'terminal.label') {
    const term = terminals.find((x) => x.address === params.terminal);
    if (!term) {
      replyError(id, 'no such terminal: ' + params.terminal);
      return;
    }
    const labels = params.labels;
    if (!labels || typeof labels !== 'object') {
      replyError(id, 'labels must be an object');
      return;
    }
    if (!term.labels || typeof term.labels !== 'object') term.labels = {};
    for (const key of Object.keys(labels)) {
      const value = labels[key];
      if (value === '' || value == null) delete term.labels[key]; // '' removes
      else term.labels[key] = String(value);
    }
    reply(id, { labels: term.labels });
    seq += 1;
    notify('event', { seq, type: 'labels', terminal: term.address, data: { labels: term.labels } });
    return;
  }
  if (method === 'terminal.kill') {
    const term = terminals.find((x) => x.address === params.terminal);
    if (!term) {
      replyError(id, 'no such terminal: ' + params.terminal);
      return;
    }
    reply(id, {});
    seq += 1;
    notify('event', {
      seq,
      type: 'finished',
      terminal: term.address,
      data: { reason: 'killed', exit_code: 0, signal: null, finished_ms: Date.now() },
    });
    return;
  }
  if (method === 'terminal.rm') {
    const index = terminals.findIndex((x) => x.address === params.terminal);
    if (index < 0) {
      replyError(id, 'no such terminal: ' + params.terminal);
      return;
    }
    terminals.splice(index, 1);
    reply(id, {});
    seq += 1;
    notify('event', { seq, type: 'removed', terminal: params.terminal, data: {} });
    return;
  }
  if (method === 'terminal.list') {
    reply(id, { terminals, hidden_finished: 0, machines: [] });
    return;
  }
  if (method === 'terminal.read') {
    const term = terminals.find((x) => x.address === params.terminal);
    if (!term) {
      replyError(id, 'no such terminal: ' + params.terminal);
      return;
    }
    let lines = ['fake screen ' + term.address, ...(sentLines.get(term.address) || [])];
    if (Number.isInteger(params.lines) && params.lines > 0) {
      lines = lines.slice(-params.lines);
    }
    reply(id, { text: lines.join('\n'), complete: true, how: 'screen', why: null });
    return;
  }
  if (method === 'terminal.send') {
    const term = terminals.find((x) => x.address === params.terminal);
    if (!term) {
      replyError(id, 'no such terminal: ' + params.terminal);
      return;
    }
    if (term.status && term.status.state === 'blocked' && !params.force) {
      replyError(id, 'terminal is blocked: ' + term.address);
      return;
    }
    const list = sentLines.get(term.address) || [];
    list.push(String(params.text || ''));
    sentLines.set(term.address, list);
    term.status = { state: 'working', app: (term.status && term.status.app) || 'codex' };
    reply(id, { started: true, status: 'working', turn: 1, wait: null });
    seq += 1;
    notify('event', { seq, type: 'status', terminal: term.address, data: { status: term.status } });
    return;
  }
  if (method === 'terminal.keys') {
    const term = terminals.find((x) => x.address === params.terminal);
    if (!term) {
      replyError(id, 'no such terminal: ' + params.terminal);
      return;
    }
    reply(id, { turn: 1, status: null });
    return;
  }
  replyError(id, 'method not found: ' + method);
}

function handleFrame(f) {
  if (f.channel === 0) {
    if (f.kind !== DATA) return;
    let msg = null;
    try {
      msg = JSON.parse(f.payload.toString('utf8'));
    } catch (e) {
      msg = null;
    }
    if (msg && typeof msg.method === 'string') handleRequest(msg);
    return;
  }
  if (!attached.has(f.channel)) return;
  if (f.kind === DATA) {
    writeOut(encode(f.channel, DATA, f.payload)); // echo input back
  } else if (f.kind === CLOSE) {
    attached.delete(f.channel);
    writeOut(encode(f.channel, CLOSE)); // answer our CLOSE with an empty CLOSE
  }
  // CREDIT, RESIZE, FOCUS, FACTS, AUTOMATIC_INPUT: ignored
}

let inBuf = Buffer.alloc(0);

process.stdin.on('data', (d) => {
  inBuf = Buffer.concat([inBuf, d]);
  if (!framed) {
    const nl = inBuf.indexOf(10);
    if (nl < 0) return;
    const line = inBuf.subarray(0, nl).toString('utf8').trim();
    inBuf = inBuf.subarray(nl + 1);
    if (line.length > 0) {
      let msg = null;
      try {
        msg = JSON.parse(line);
      } catch (e) {
        msg = null;
      }
      if (msg && msg.method === 'hello') {
        if (NOISY) process.stderr.write(Buffer.alloc(2 * 1024 * 1024, 0x61));
        writeOut(Buffer.from(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { framed: true, version: '0.0.0-fake', features: {} },
        }) + '\n'));
        framed = true;
      } else if (msg && msg.id !== undefined) {
        replyError(msg.id, 'send hello first');
      }
    }
  }
  if (framed) {
    while (inBuf.length >= HEADER) {
      const len = inBuf.readUInt32LE(5);
      if (len > MAX_PAYLOAD) process.exit(1);
      if (inBuf.length < HEADER + len) break;
      const f = {
        channel: inBuf.readUInt32LE(0),
        kind: inBuf.readUInt8(4),
        payload: Buffer.from(inBuf.subarray(HEADER, HEADER + len)),
      };
      inBuf = inBuf.subarray(HEADER + len);
      handleFrame(f);
    }
  }
});

process.stdin.on('end', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));
process.stdout.on('error', () => process.exit(0));

if (DIE_MS > 0) setTimeout(() => process.exit(0), DIE_MS);