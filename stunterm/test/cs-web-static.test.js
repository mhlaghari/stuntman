'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const { createServer } = require('../src/node/server.js');

const WEB_DIR = path.resolve(__dirname, '../src/web');

function readWeb(name) {
  return fs.readFileSync(path.join(WEB_DIR, name), 'utf8');
}

function httpGet(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: reqPath, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('index.html has exact CSP meta header', () => {
  const html = readWeb('index.html');
  const expectedCsp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'self\'; connect-src \'self\'; img-src \'self\' data:; font-src \'self\'; manifest-src \'self\'">';
  assert.ok(html.includes(expectedCsp), 'missing exact CSP meta tag');
});

test('index.html loads scripts in exact order', () => {
  const html = readWeb('index.html');
  const expected = [
    '<script src="markdown-view.js"></script>',
    '<script src="view.js"></script>',
    '<script src="workflow.js"></script>',
    '<script src="api.js"></script>',
    '<script src="app.js"></script>',
  ];
  let lastIdx = -1;
  for (const tag of expected) {
    const idx = html.indexOf(tag);
    assert.ok(idx > lastIdx, `script out of order or missing: ${tag}`);
    lastIdx = idx;
  }
});

test('index.html has zero inline scripts and zero style attributes', () => {
  const html = readWeb('index.html');
  const scriptTags = html.match(/<script\b[^>]*>/gi) || [];
  assert.equal(scriptTags.length, 5);
  for (const tag of scriptTags) {
    assert.match(tag, /\bsrc=["'][^"']+["']/i, `inline script tag forbidden: ${tag}`);
  }
  assert.equal(/\sstyle\s*=/i.test(html), false, 'style= attributes are forbidden');
});

test('index.html contains all 5 permanent DOM regions and #cs-send-input', () => {
  const html = readWeb('index.html');
  for (const id of ['cs-top', 'cs-main', 'cs-composer', 'cs-palette', 'cs-tabbar', 'cs-send-input']) {
    assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
  }
  assert.ok(html.includes('id="cs-send-form"'), 'missing #cs-send-form');
  assert.ok(html.includes('id="cs-send-ro"'), 'missing #cs-send-ro');
});

test('style.css defines Arcade Pop + Cream tokens and 44px tap targets', () => {
  const css = readWeb('style.css');
  for (const token of ['#F2EBDA', '#FF4D2E', '#FFD23F', 'prefers-color-scheme: dark', 'min-height: 44px']) {
    assert.ok(css.includes(token), `style.css missing ${token}`);
  }
  for (const cls of ['.needs-row', '.perm-card', '.perm-cmd', '.telemetry-strip', '.port-pill', '.diff-file', '.md-doc', '.preview-img']) {
    assert.ok(css.includes(cls), `style.css missing ${cls}`);
  }
});

test('manifest.webmanifest parses with required PWA fields', () => {
  const raw = readWeb('manifest.webmanifest');
  const manifest = JSON.parse(raw);
  assert.equal(manifest.name, 'Callsheet');
  assert.equal(manifest.short_name, 'Callsheet');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, '#F2EBDA');
  assert.equal(manifest.theme_color, '#FF4D2E');
});

test('createServer serves GET / with 200 text/html and nosniff', async (t) => {
  const srv = createServer({ webDir: WEB_DIR });
  const { port } = await srv.listen(0);
  t.after(() => srv.close());

  const res = await httpGet(port, '/');
  assert.equal(res.status, 200);
  assert.match(String(res.headers['content-type'] || ''), /^text\/html/i);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.ok(res.text.includes('id="cs-composer"'));
});

test('createServer serves GET /manifest.webmanifest and GET /style.css with 200', async (t) => {
  const srv = createServer({ webDir: WEB_DIR });
  const { port } = await srv.listen(0);
  t.after(() => srv.close());

  const manifestRes = await httpGet(port, '/manifest.webmanifest');
  assert.equal(manifestRes.status, 200);
  assert.match(String(manifestRes.headers['content-type'] || ''), /manifest\+json/i);

  const cssRes = await httpGet(port, '/style.css');
  assert.equal(cssRes.status, 200);
  assert.match(String(cssRes.headers['content-type'] || ''), /^text\/css/i);
});
