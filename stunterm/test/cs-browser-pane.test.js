'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { BrowserPane, validateBrowserUrl } = require('../src/main/browser-pane');
const { takeShot, createClipRecorder } = require('../src/main/capture');

function makeTempDir(t, prefix = 'cs-browser-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakeHarness() {
  const calls = {
    added: [], removed: [], bounds: [], urls: [], execScripts: [],
    goBack: 0, goForward: 0, reload: 0, devTools: 0, closed: 0,
  };
  let nextExecResult = { url: 'http://127.0.0.1:3000/', title: 'Fake', elements: [] };
  let pngBuffer = Buffer.from('fake-png-bytes');

  const wc = new EventEmitter();
  wc.loadURL = async (url) => { calls.urls.push(url); wc.emit('did-navigate', {}, url); };
  wc.goBack = () => { calls.goBack += 1; };
  wc.goForward = () => { calls.goForward += 1; };
  wc.reload = () => { calls.reload += 1; };
  wc.toggleDevTools = () => { calls.devTools += 1; };
  wc.close = () => { calls.closed += 1; };
  wc.executeJavaScript = async (script) => {
    calls.execScripts.push(script);
    return typeof nextExecResult === 'function' ? nextExecResult(script) : nextExecResult;
  };
  wc.capturePage = async () => ({ toPNG: () => pngBuffer });

  const view = { webContents: wc, setBounds: (b) => { calls.bounds.push(b); } };
  const win = {
    contentView: {
      addChildView: (v) => { calls.added.push(v); },
      removeChildView: (v) => { calls.removed.push(v); },
    },
  };

  return {
    win, view, wc, calls,
    createViewFn: () => view,
    setExecResult: (val) => { nextExecResult = val; },
    setPngBuffer: (buf) => { pngBuffer = buf; },
  };
}

test('1. validateBrowserUrl allows http/https/file and rejects javascript/data/invalid with 400 bad_url', () => {
  assert.equal(validateBrowserUrl('http://127.0.0.1:3000'), 'http://127.0.0.1:3000/');
  assert.equal(validateBrowserUrl('https://example.com/path?a=1'), 'https://example.com/path?a=1');
  assert.equal(validateBrowserUrl('file:///tmp/index.html'), 'file:///tmp/index.html');

  for (const bad of ['javascript:alert(1)', 'data:text/html,<h1>hi</h1>', 'not-a-url', '']) {
    assert.throws(() => validateBrowserUrl(bad), (err) => err.code === 'bad_url' && err.status === 400);
  }
});

test('2. open, setBounds, navigate, back, forward, reload, toggleDevTools, close manage child view cleanly', async () => {
  const h = makeFakeHarness();
  const states = [];
  const pane = new BrowserPane({ win: h.win, createViewFn: h.createViewFn });
  pane.on('state', (s) => states.push(s));

  await pane.open('http://127.0.0.1:3000', { x: 0, y: 0, width: 400, height: 600 });
  assert.equal(h.calls.added.length, 1);
  assert.deepEqual(h.calls.bounds[0], { x: 0, y: 0, width: 400, height: 600 });

  pane.setBounds({ x: 10, y: 20, width: 500, height: 700 });
  assert.deepEqual(h.calls.bounds[1], { x: 10, y: 20, width: 500, height: 700 });

  await pane.navigate('https://example.com');
  h.wc.emit('page-title-updated', {}, 'Example');
  pane.back();
  pane.forward();
  pane.reload();
  pane.toggleDevTools();

  assert.equal(h.calls.urls.length, 2);
  assert.equal(h.calls.goBack, 1);
  assert.equal(h.calls.goForward, 1);
  assert.equal(h.calls.reload, 1);
  assert.equal(h.calls.devTools, 1);
  assert.equal(pane.status().title, 'Example');
  assert.ok(states.length >= 2);

  pane.close();
  assert.equal(h.calls.removed.length, 1);
  assert.equal(h.calls.closed, 1);
  assert.equal(pane.status().open, false);
});

test('3. console and did-fail-load events populate ring buffer capped at maxLogs and count errors', async () => {
  const h = makeFakeHarness();
  let tick = 1000;
  const pane = new BrowserPane({ win: h.win, createViewFn: h.createViewFn, maxLogs: 3, now: () => ++tick });
  await pane.open('http://127.0.0.1:3000');

  h.wc.emit('console-message', {}, 0, 'info-1', 10, 'app.js');
  h.wc.emit('console-message', {}, 1, 'log-2', 11, 'app.js');
  h.wc.emit('console-message', {}, 2, 'warn-3', 12, 'app.js');
  h.wc.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://127.0.0.1:3000/');

  const all = pane.logs();
  assert.equal(all.length, 3);
  assert.equal(all[0].message, 'log-2');
  assert.equal(all[2].message, 'load failed (-102): ERR_CONNECTION_REFUSED');

  const st = pane.status();
  assert.equal(st.errorCount, 2);
  assert.equal(pane.logs({ errorsOnly: true }).length, 2);

  pane.clearLogs();
  assert.equal(pane.logs().length, 0);
  assert.equal(pane.status().errorCount, 0);
});

test('4. snapshot() calls executeJavaScript and returns element list', async () => {
  const h = makeFakeHarness();
  h.setExecResult({
    url: 'http://127.0.0.1:3000/',
    title: 'App',
    elements: [{ ref: 'e0', tag: 'button', role: '', text: 'Save', selector: '#save', rect: { x: 1, y: 2, width: 80, height: 30 } }],
  });
  const pane = new BrowserPane({ win: h.win, createViewFn: h.createViewFn });
  await pane.open('http://127.0.0.1:3000');

  const snap = await pane.snapshot({ selector: '#main', maxNodes: 25 });
  assert.equal(h.calls.execScripts.length, 1);
  assert.match(h.calls.execScripts[0], /"#main"/);
  assert.equal(snap.title, 'App');
  assert.equal(snap.elements.length, 1);
  assert.equal(snap.elements[0].selector, '#save');
});

test('5. act() supports click, fill, press and rejects unknown op with 400 bad_op', async () => {
  const h = makeFakeHarness();
  h.setExecResult({ ok: true });
  const pane = new BrowserPane({ win: h.win, createViewFn: h.createViewFn });
  await pane.open('http://127.0.0.1:3000');

  assert.deepEqual(await pane.act({ op: 'click', selector: '#btn' }), { ok: true });
  assert.deepEqual(await pane.act({ op: 'fill', selector: 'input[name="q"]', value: 'hello "world"' }), { ok: true });
  assert.deepEqual(await pane.act({ op: 'press', key: 'Enter' }), { ok: true });
  assert.equal(h.calls.execScripts.length, 3);
  assert.match(h.calls.execScripts[1], /hello \\"world\\"/);

  await assert.rejects(
    pane.act({ op: 'hover', selector: '#btn' }),
    (err) => err.code === 'bad_op' && err.status === 400
  );
});

test('6. pickElement() resolves element info and emits picked with formatted summary', async () => {
  const h = makeFakeHarness();
  const pickedInfo = {
    selector: '#hero-cta',
    tag: 'button',
    text: 'Deploy Now',
    rect: { x: 20, y: 40, width: 120, height: 40 },
    styles: { color: 'rgb(255, 255, 255)', backgroundColor: 'rgb(37, 99, 235)', fontSize: '14px' },
  };
  h.setExecResult(pickedInfo);
  const pane = new BrowserPane({ win: h.win, createViewFn: h.createViewFn });
  await pane.open('http://127.0.0.1:3000');

  const events = [];
  pane.on('picked', (ev) => events.push(ev));

  const info = await pane.pickElement();
  assert.deepEqual(info, pickedInfo);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].info, pickedInfo);
  assert.match(events[0].summary, /<button> #hero-cta/);
  assert.match(events[0].summary, /120x40/);
});

test('7. screenshot() returns PNG Buffer from capturePage().toPNG()', async () => {
  const h = makeFakeHarness();
  const expected = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  h.setPngBuffer(expected);
  const pane = new BrowserPane({ win: h.win, createViewFn: h.createViewFn });
  await pane.open('http://127.0.0.1:3000');

  const buf = await pane.screenshot();
  assert.ok(Buffer.isBuffer(buf));
  assert.deepEqual(buf, expected);
});

test('8. actions when pane is closed reject/throw with 503 browser_not_open', async () => {
  const h = makeFakeHarness();
  const pane = new BrowserPane({ win: h.win, createViewFn: h.createViewFn });
  const isClosedErr = (err) => err.code === 'browser_not_open' && err.status === 503;

  assert.throws(() => pane.navigate('http://127.0.0.1:3000'), isClosedErr);
  assert.throws(() => pane.back(), isClosedErr);
  assert.throws(() => pane.forward(), isClosedErr);
  assert.throws(() => pane.reload(), isClosedErr);
  assert.throws(() => pane.toggleDevTools(), isClosedErr);
  await assert.rejects(pane.snapshot(), isClosedErr);
  await assert.rejects(pane.act({ op: 'click', selector: '#a' }), isClosedErr);
  await assert.rejects(pane.pickElement(), isClosedErr);
  await assert.rejects(pane.screenshot(), isClosedErr);
});

test('9. takeShot writes PNG file with sanitized label and returns { path, bytes, ts }', async (t) => {
  const dir = makeTempDir(t);
  const png = Buffer.from('png-data-123');
  const res = await takeShot({
    captureFn: async () => png,
    dir,
    label: 'Hero View/v1',
    now: () => 1700000000000,
  });

  assert.equal(path.basename(res.path), 'Hero-View-v1-1700000000000.png');
  assert.equal(res.bytes, png.length);
  assert.equal(res.ts, 1700000000000);
  assert.deepEqual(fs.readFileSync(res.path), png);
});

test('10. ClipRecorder records multiple frames, writes clip.json, and sets mp4Path null on ffmpeg ENOENT', async (t) => {
  const dir = makeTempDir(t);
  let seq = 0;
  const recorder = createClipRecorder({
    captureFn: async () => Buffer.from(`frame-${++seq}`),
    dir,
    fps: 25,
    maxSeconds: 2,
    execFileFn: (_cmd, _args, _opts, cb) => {
      const err = new Error('spawn ffmpeg ENOENT');
      err.code = 'ENOENT';
      cb(err);
    },
    now: () => 4242,
  });

  recorder.start('demo clip');
  assert.equal(recorder.status().recording, true);
  await new Promise((r) => setTimeout(r, 140));

  const out = await recorder.stop();
  assert.equal(recorder.status().recording, false);
  assert.ok(out.frameCount >= 2, `expected >= 2 frames, got ${out.frameCount}`);
  assert.equal(out.mp4Path, null);
  assert.ok(fs.existsSync(out.manifestPath));

  const manifest = JSON.parse(fs.readFileSync(out.manifestPath, 'utf8'));
  assert.equal(manifest.label, 'demo-clip');
  assert.equal(manifest.fps, 25);
  assert.equal(manifest.frames.length, out.frameCount);
  assert.equal(manifest.frames[0], 'frame-0001.png');
  assert.ok(fs.existsSync(path.join(out.dir, 'frame-0001.png')));
});

test('11. ClipRecorder returns mp4Path when ffmpeg succeeds and rejects double start with already_recording', async (t) => {
  const dir = makeTempDir(t);
  let ffmpegArgs = null;
  const recorder = createClipRecorder({
    captureFn: async () => Buffer.from('frame'),
    dir,
    fps: 20,
    maxSeconds: 1,
    execFileFn: (cmd, args, opts, cb) => {
      assert.equal(cmd, 'ffmpeg');
      assert.equal(opts.windowsHide, true);
      assert.equal(opts.timeout, 10000);
      ffmpegArgs = args;
      fs.writeFileSync(path.join(opts.cwd, 'clip.mp4'), 'mp4');
      cb(null, '', '');
    },
    now: () => 9999,
  });

  recorder.start('run');
  assert.throws(() => recorder.start('run-again'), (err) => err.code === 'already_recording' && err.status === 409);
  await new Promise((r) => setTimeout(r, 80));

  const out = await recorder.stop();
  assert.equal(out.mp4Path, path.join(out.dir, 'clip.mp4'));
  assert.ok(fs.existsSync(out.mp4Path));
  assert.deepEqual(ffmpegArgs, ['-y', '-framerate', '20', '-i', 'frame-%04d.png', '-pix_fmt', 'yuv420p', 'clip.mp4']);
});
