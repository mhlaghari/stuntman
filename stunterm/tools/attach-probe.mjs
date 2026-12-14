// Spike: draw and drive ONE probe terminal through `hc connect`.
// Frame layout from herdrdev/herdr-core v0.1.23 crates/herdr-core/src/wire.rs:
//   [channel u32 LE][kind u8][len u32 LE][payload]
// Touches only the terminal it creates itself.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const HC = join(process.env.LOCALAPPDATA, 'Programs', 'herdr-core', 'hc.exe');
const NAME = 'cockpit-probe';
const DATA = 0, CREDIT = 1, CLOSE = 2, RESIZE = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  const child = spawn(HC, ['connect'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  let buf = Buffer.alloc(0), framed = false, nextId = 1;
  const pending = new Map(), channels = new Map();
  let onHello;
  const hello = new Promise((r) => (onHello = r));
  const stream = (ch) => {
    if (!channels.has(ch)) channels.set(ch, { bytes: [], resizes: [], closed: null });
    return channels.get(ch);
  };
  const send = (channel, kind, payload = Buffer.alloc(0)) => {
    const h = Buffer.alloc(9);
    h.writeUInt32LE(channel, 0);
    h.writeUInt8(kind, 4);
    h.writeUInt32LE(payload.length, 5);
    child.stdin.write(Buffer.concat([h, payload]));
  };
  child.stdout.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    if (!framed) {
      const nl = buf.indexOf(10);
      if (nl < 0) return;
      onHello(JSON.parse(buf.subarray(0, nl).toString()));
      buf = buf.subarray(nl + 1);
      framed = true;
    }
    while (buf.length >= 9) {
      const ch = buf.readUInt32LE(0), kind = buf.readUInt8(4), len = buf.readUInt32LE(5);
      if (buf.length < 9 + len) return;
      const payload = Buffer.from(buf.subarray(9, 9 + len));
      buf = buf.subarray(9 + len);
      if (ch === 0) {
        if (kind !== DATA) continue;
        const msg = JSON.parse(payload.toString());
        pending.get(msg.id)?.(msg);
        continue;
      }
      const s = stream(ch);
      if (kind === DATA) {
        s.bytes.push(payload);
        const n = Buffer.alloc(4);
        n.writeUInt32LE(payload.length);
        send(ch, CREDIT, n);
      } else if (kind === RESIZE) s.resizes.push([payload.readUInt16LE(0), payload.readUInt16LE(2)]);
      else if (kind === CLOSE) s.closed = payload.toString();
    }
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'hello', params: { framed: true } }) + '\n');
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error(`${method}: timeout`)), 20000);
      pending.set(id, (m) => {
        clearTimeout(timer);
        pending.delete(id);
        m.error ? reject(new Error(`${method}: ${JSON.stringify(m.error)}`)) : resolve(m.result);
      });
      send(0, DATA, Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, method, params })));
    });
  const info = await hello;
  return { child, call, send, stream, version: info.result.version };
}

const text = (s) => Buffer.concat(s.bytes).toString('utf8');
async function until(what, ok, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok()) return true;
    await sleep(100);
  }
  console.log('TIMEOUT:', what);
  return false;
}

const results = {};
let conn = await connect();
let probe; // the address terminal.run returned; the only thing ever acted on
const screen = async () => (await conn.call('terminal.read', { terminal: probe, lines: 200 }));
const lines = async () => JSON.stringify(await screen()).split('\\n').map((l) => l.replace(/\\r/g, '').trim());
const lastTick = async () =>
  Math.max(0, ...[...JSON.stringify(await screen()).matchAll(/tick (\d+)/g)].map((m) => +m[1]));

try {
  console.log('core', conn.version);
  const made = await conn.call('terminal.run', {
    name: NAME, argv: ['powershell.exe', '-NoLogo', '-NoProfile'],
    no_parent: true, no_notify: true, wait: false, size: { cols: 80, rows: 24 },
  });
  probe = made.terminal?.address ?? made.address;
  if (!probe) throw new Error('no address: ' + JSON.stringify(made));
  const got = await conn.call('terminal.get', { terminal: probe });
  if (!JSON.stringify(got).includes(NAME)) throw new Error('not our probe: ' + JSON.stringify(got));
  console.log('probe', probe);

  // 1. observer
  const obs = await conn.call('terminal.attach', {
    terminal: probe, cols: 80, rows: 24, observe: true, resize_notifications: true,
  });
  const o = conn.stream(obs.channel);
  results.observe = await until('prompt', () => text(o).includes('PS '));

  // 2. interactive type
  const inter = await conn.call('terminal.attach', { terminal: probe, cols: 80, rows: 24, observe: false });
  const a = conn.stream(inter.channel);
  await until('interactive paint', () => text(a).includes('PS '));
  const before = [text(o).length, text(a).length];
  conn.send(inter.channel, DATA, Buffer.from('echo hi\r'));
  results.echo = await until('hi', async () => (await lines()).includes('hi'));
  await sleep(300);
  console.log('new output bytes: observer', text(o).length - before[0], 'interactive', text(a).length - before[1]);

  // 3. resize: ask the program itself what width it sees
  const size = Buffer.alloc(4);
  size.writeUInt16LE(100, 0);
  size.writeUInt16LE(30, 2);
  conn.send(inter.channel, RESIZE, size);
  await sleep(700);
  conn.send(inter.channel, DATA, Buffer.from('"W=$($Host.UI.RawUI.WindowSize.Width) H=$($Host.UI.RawUI.WindowSize.Height)"\r'));
  results.resize = await until('new size', async () => (await lines()).includes('W=100 H=30'));
  console.log('observer RESIZE frames', JSON.stringify(o.resizes));

  // 4. detach leaves a running program running
  conn.send(inter.channel, DATA, Buffer.from('$i=0; while($true){$i++; "tick $i"; Start-Sleep -Milliseconds 300}\r'));
  await until('ticking', async () => (await lastTick()) >= 2);
  conn.send(inter.channel, CLOSE);
  conn.send(obs.channel, CLOSE);
  const t1 = await lastTick();
  await sleep(1500);
  const t2 = await lastTick();
  // harder case: the whole client process goes away while attached
  await conn.call('terminal.attach', { terminal: probe, cols: 100, rows: 30, observe: false });
  conn.child.kill();
  await sleep(1500);
  conn = await connect();
  const t3 = await lastTick();
  console.log('ticks after CLOSE', t1, '->', t2, '; after client killed', t3);
  results.detach = t2 > t1 && t3 > t2;
  writeFileSync(new URL('./capture-observer.bin', import.meta.url), Buffer.concat(o.bytes));
} finally {
  if (probe) {
    await conn.call('terminal.kill', { terminal: probe }).catch((e) => console.log(e.message));
    await until('rm', () => conn.call('terminal.rm', { terminal: probe }).then(() => true, () => false), 10000);
  }
  conn.child.stdin.end();
  conn.child.kill();
}
console.log(JSON.stringify(results));
