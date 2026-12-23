'use strict';

const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
const { join } = require('node:path');
const { KIND, encode, FrameDecoder } = require('./frames.js');

const MAX_RETRY_MS = 10000;
const HISTORY_LINES = 5000;

function hcCommand(env, platform) {
  if (env.STUNTERM_FAKE === '1') {
    return {
      file: process.execPath,
      args: [join(__dirname, '..', '..', 'test', 'fake-hc.js')],
      env: Object.assign({}, env, { ELECTRON_RUN_AS_NODE: '1' }),
    };
  }
  if (env.STUNTERM_HC) {
    return { file: env.STUNTERM_HC, args: ['connect'], env: Object.assign({}, env) };
  }
  if ((platform || process.platform) === 'win32') {
    const local = env.LOCALAPPDATA || '';
    return { file: join(local, 'Programs', 'herdr-core', 'hc.exe'), args: ['connect'], env: Object.assign({}, env) };
  }
  return { file: 'hc', args: ['connect'], env: Object.assign({}, env) };
}

class Stream extends EventEmitter {
  constructor(channel, sendFrame) {
    super();
    this.channel = channel;
    this.sendFrame = sendFrame;
    this.closed = false;
    this.pendingData = [];
    this.on('newListener', (name) => {
      if (name === 'data' && this.listenerCount('data') === 0) {
        process.nextTick(() => this.flush());
      }
    });
  }

  flush() {
    if (this.listenerCount('data') === 0) return;
    while (this.pendingData.length > 0) {
      this.emit('data', this.pendingData.shift());
    }
  }

  receiveData(payload) {
    if (this.pendingData.length > 0 || this.listenerCount('data') === 0) this.pendingData.push(payload);
    else this.emit('data', payload);
  }

  write(data) {
    if (this.closed) return;
    this.sendFrame(this.channel, KIND.DATA, data);
  }

  ack(n) {
    if (this.closed) return;
    const buf = Buffer.alloc(4);
    buf.writeUInt32LE(n, 0);
    this.sendFrame(this.channel, KIND.CREDIT, buf);
  }

  resize(cols, rows) {
    if (this.closed) return;
    const buf = Buffer.alloc(4);
    buf.writeUInt16LE(cols, 0);
    buf.writeUInt16LE(rows, 2);
    this.sendFrame(this.channel, KIND.RESIZE, buf);
  }

  focus(gained) {
    if (this.closed) return;
    const buf = Buffer.alloc(1);
    buf.writeUInt8(gained ? 1 : 0, 0);
    this.sendFrame(this.channel, KIND.FOCUS, buf);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.sendFrame(this.channel, KIND.CLOSE);
    this.emit('close', null);
  }
}

class HcClient extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.command = opts.command;
    this.spawnFn = opts.spawnFn || childProcess.spawn;
    this.retryMs = opts.retryMs != null ? opts.retryMs : 1000;
    this.deadMs = opts.deadMs != null ? opts.deadMs : 35000;
    this.stopped = false;
    this.child = null;
    this.retryTimer = null;
    this.backoff = this.retryMs;
    this.generation = 0;
    this.pending = new Map();
    this.nextId = 1;
    this.streams = new Map();
    this.bufChannels = new Map();
    this.subChannel = null;
    this.lastSeq = -1;
    this.deadTimer = null;
    this.framed = false;
    this.lineBuf = Buffer.alloc(0);
    this.decoder = null;
    this.connecting = false;
  }

  start() {
    this.stopped = false;
    this.backoff = this.retryMs;
    this._connect();
  }

  stop() {
    this.stopped = true;
    this.generation++;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this._clearDeadTimer();
    this._rejectPending(new Error('client stopped'));
    for (const s of this.streams.values()) s._closedByClient('stopped');
    this.streams.clear();
    this.bufChannels.clear();
    const child = this.child;
    this.child = null;
    if (child) {
      child.removeAllListeners('exit');
      child.removeAllListeners('error');
      try { child.kill(); } catch (e) { /* already gone */ }
    }
  }

  call(method, params = {}) {
    if (this.stopped) return Promise.reject(new Error('client stopped'));
    if (!this.connected()) return Promise.reject(new Error('not connected'));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject, method });
      try {
        this.sendFrame(0, KIND.DATA, Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, method, params })));
      } catch (e) {
        this.pending.delete(id);
        reject(new Error(method + ': ' + e.message));
      }
    });
  }

  attach(terminal, cols, rows) {
    // The reply handler registers the Stream and resolves with it.
    // history: earlier lines come with the first paint, so the pane can scroll back.
    return this.call('terminal.attach', { terminal, cols, rows, observe: false, history: HISTORY_LINES });
  }

  connected() {
    return this.framed && this.child && this.child.stdin && !this.child.killed;
  }

  _connect() {
    if (this.stopped) return;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const gen = ++this.generation;
    const cmd = this.command;
    let child;
    try {
      child = this.spawnFn(cmd.file, cmd.args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: cmd.env,
      });
    } catch (e) {
      this._down('spawn failed: ' + e.message, gen);
      return;
    }
    this.child = child;
    if (child.stdout) child.stdout.on('error', () => {});
    if (child.stderr) {
      child.stderr.on('error', () => {});
      child.stderr.resume(); // a chatty core must never be able to block us
    }
    if (child.stdin) child.stdin.on('error', () => {});
    child.on('error', (err) => {
      if (gen !== this.generation || this.stopped) return;
      this._down('spawn failed: ' + err.message, gen);
    });
    child.on('exit', (code, signal) => {
      if (gen !== this.generation || this.stopped) return;
      this._down('child exited (code=' + code + ', signal=' + signal + ')', gen);
    });

    this.framed = false;
    this.lineBuf = Buffer.alloc(0);
    this.decoder = new FrameDecoder();
    this.subChannel = null;
    this.lastSeq = -1;

    child.stdout.on('data', (d) => {
      if (gen !== this.generation) return;
      try {
        this._onBytes(d, gen);
        if (gen === this.generation) this._armDeadTimer(gen);
      } catch (e) {
        this._down('protocol error: ' + e.message, gen);
      }
    });

    this._armDeadTimer(gen);
    this.sendLine({ jsonrpc: '2.0', id: 0, method: 'hello', params: { framed: true } });
  }

  _armDeadTimer(gen) {
    this._clearDeadTimer();
    this.deadTimer = setTimeout(() => {
      if (gen !== this.generation || this.stopped) return;
      this._down('no message for ' + this.deadMs + ' ms', gen);
    }, this.deadMs);
    if (this.deadTimer.unref) this.deadTimer.unref();
  }

  _clearDeadTimer() {
    if (this.deadTimer) {
      clearTimeout(this.deadTimer);
      this.deadTimer = null;
    }
  }

  _down(reason, gen) {
    if (this.stopped || gen !== this.generation) return;
    this.generation++;
    this._clearDeadTimer();
    this.framed = false;
    this._rejectPending(new Error('connection lost: ' + reason));
    for (const s of this.streams.values()) s._closedByClient('down');
    this.streams.clear();
    this.bufChannels.clear();
    this.subChannel = null;
    const child = this.child;
    this.child = null;
    if (child) {
      child.removeAllListeners('exit');
      child.removeAllListeners('error');
      try { child.kill(); } catch (e) { /* already gone */ }
    }
    this.emit('down', reason);
    this._scheduleReconnect(reason);
  }

  _scheduleReconnect(reason) {
    if (this.stopped) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const delay = this.backoff;
    this.backoff = Math.min(this.backoff * 2, MAX_RETRY_MS);
    const genAtSchedule = this.generation;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.stopped || genAtSchedule !== this.generation) return;
      this._connect();
    }, delay);
    if (this.retryTimer.unref) this.retryTimer.unref();
  }

  _rejectPending(err) {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  _registerStream(channel) {
    let s = this.streams.get(channel);
    if (s && s.closed) {
      // The core reused a channel number: drop the dead stream and its leftovers.
      this.streams.delete(channel);
      this.bufChannels.delete(channel);
      s = null;
    }
    if (!s) {
      s = new Stream(channel, (ch, kind, payload) => this.sendFrame(ch, kind, payload));
      this.streams.set(channel, s);
      const buffered = this.bufChannels.get(channel);
      if (buffered) {
        this.bufChannels.delete(channel);
        for (const f of buffered) this._applyStreamFrame(s, f);
      }
    }
    return s;
  }

  _applyStreamFrame(s, f) {
    if (f.kind === KIND.CLOSE) {
      // The channel is over, whether the core closed it itself or this answers our CLOSE.
      if (!s.closed) {
        let reason = null;
        if (f.payload.length > 0) {
          try { reason = JSON.parse(f.payload.toString('utf8')); } catch (e) { reason = null; }
        }
        s.closed = true;
        s.emit('close', reason);
      }
      if (this.streams.get(s.channel) === s) this.streams.delete(s.channel);
      this.bufChannels.delete(s.channel);
      return;
    }
    if (s.closed) return;
    if (f.kind === KIND.DATA) {
      s.receiveData(f.payload);
    } else if (f.kind === KIND.RESIZE) {
      if (f.payload.length >= 4) s.emit('resize', f.payload.readUInt16LE(0), f.payload.readUInt16LE(2));
    } else if (f.kind === KIND.FOCUS) {
      if (f.payload.length >= 1) s.emit('focus', f.payload.readUInt8(0) === 1);
    }
  }

  sendLine(obj) {
    if (!this.child || !this.child.stdin) throw new Error('not connected');
    this.child.stdin.write(JSON.stringify(obj) + '\n');
  }

  sendFrame(channel, kind, payload = Buffer.alloc(0)) {
    if (!this.child || !this.child.stdin) return;
    this.child.stdin.write(encode(channel, kind, payload));
  }

  _onBytes(d, gen) {
    if (!this.framed) {
      this.lineBuf = this.lineBuf.length === 0 ? d : Buffer.concat([this.lineBuf, d]);
      const nl = this.lineBuf.indexOf(10);
      if (nl < 0) return;
      const line = this.lineBuf.subarray(0, nl).toString('utf8').trim();
      this.lineBuf = this.lineBuf.subarray(nl + 1);
      if (line.length > 0) this._onHelloLine(line, gen);
      if (this.lineBuf.length > 0) this._processChunk(this.lineBuf, gen);
      this.lineBuf = Buffer.alloc(0);
      return;
    }
    this._processChunk(d, gen);
  }

  _processChunk(chunk, gen) {
    const frames = this.decoder.push(chunk);
    for (const f of frames) {
      if (gen !== this.generation) return;
      if (f.channel === 0) {
        if (f.kind !== KIND.DATA) continue;
        let msg;
        try {
          msg = JSON.parse(f.payload.toString('utf8'));
        } catch (e) {
          throw new Error('bad JSON on channel 0');
        }
        this._onMessage(msg);
      } else {
        this._onStreamFrame(f);
      }
    }
  }

  _onHelloLine(line, gen) {
    if (gen !== this.generation) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (e) {
      this._down('bad hello reply: ' + e.message, gen);
      return;
    }
    if (msg.error) {
      this._down('hello failed: ' + JSON.stringify(msg.error), gen);
      return;
    }
    this.framed = true;
    this.backoff = this.retryMs;
    const subGen = this.generation;
    this.call('events.subscribe', {}).catch((e) => {
      if (this.stopped || subGen !== this.generation) return; // stale or already down
      this._down('events.subscribe failed: ' + (e && e.message ? e.message : String(e)), subGen);
    });
  }

  _onMessage(msg) {
    if (msg == null || typeof msg !== 'object') return;
    if (msg.id !== undefined && msg.id !== null && this.pending.has(msg.id)) {
      this._onReply(msg);
      return;
    }
    if (typeof msg.method === 'string') {
      this._onNotification(msg);
    }
  }

  _onReply(msg) {
    const p = this.pending.get(msg.id);
    this.pending.delete(msg.id);
    if (msg.error) {
      const e = msg.error;
      const text = e && e.message != null ? String(e.message) : JSON.stringify(e);
      p.reject(new Error((p.method || 'call') + ': ' + text));
      return;
    }
    if (p.method === 'events.subscribe') {
      const r = msg.result || {};
      this.subChannel = typeof r.channel === 'number' ? r.channel : null;
      const terminals = Array.isArray(r.terminals) ? r.terminals : [];
      this.lastSeq = typeof r.seq === 'number' ? r.seq : this.lastSeq;
      this.emit('snapshot', terminals);
      return;
    }
    if (p.method === 'terminal.attach') {
      const r = msg.result || {};
      const stream = this._registerStream(r.channel);
      if (stream.closed) {
        p.reject(new Error('terminal.attach: stream closed before the reply arrived'));
        return;
      }
      p.resolve(stream);
      return;
    }
    p.resolve(msg.result);
  }

  _onNotification(msg) {
    const params = msg.params || {};
    if (msg.method === 'event') {
      const seq = typeof params.seq === 'number' ? params.seq : -1;
      if (seq > this.lastSeq) {
        this.lastSeq = seq;
        this.emit('event', { seq, type: params.type, terminal: params.terminal, data: params.data });
      }
    } else if (msg.method === 'heartbeat') {
      const seq = typeof params.seq === 'number' ? params.seq : -1;
      if (seq > this.lastSeq) this.lastSeq = seq;
    } else if (msg.method === 'missed') {
      const seq = typeof params.seq === 'number' ? params.seq : this.lastSeq;
      this.lastSeq = seq;
      if (Array.isArray(params.terminals)) {
        this.emit('snapshot', params.terminals);
      }
    }
  }

  _onStreamFrame(f) {
    const s = this.streams.get(f.channel);
    if (s) {
      this._applyStreamFrame(s, f);
      return;
    }
    if (f.channel === this.subChannel) {
      if (f.kind === KIND.DATA) {
        // One frame can carry several events, one per line.
        for (const line of f.payload.toString('utf8').split('\n')) {
          if (!line.trim()) continue;
          let msg = null;
          try {
            msg = JSON.parse(line);
          } catch (e) {
            throw new Error('bad JSON on the subscription channel');
          }
          if (msg && typeof msg.method === 'string') this._onNotification(msg);
        }
      }
      return;
    }
    let list = this.bufChannels.get(f.channel);
    if (!list) {
      list = [];
      this.bufChannels.set(f.channel, list);
    }
    list.push(f);
  }
}

Stream.prototype._closedByClient = function (why) {
  if (this.closed) return;
  this.closed = true;
  this.emit('close', null);
};

module.exports = { hcCommand, HcClient };