'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { wire, defaultSettingsPath, CLAUDE_EVENTS, CODEX_EVENTS } = require('../tools/cs-wire-hooks.js');
const { serviceSpec, xmlEscape } = require('../tools/cs-service.js');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-tools-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('wire dry-run adds 8 events for claude, touches nothing on disk, and returns preview JSON', (t) => {
  const dir = makeTempDir(t);
  const settingsPath = path.join(dir, 'settings.json');
  const res = wire({
    vendor: 'claude',
    settingsPath,
    nodePath: '/usr/local/bin/node',
    hookPath: '/opt/cs/callsheet-hook.js',
    apply: false,
  });

  assert.deepEqual(res.changed, CLAUDE_EVENTS);
  assert.equal(res.changed.length, 8);
  assert.equal(res.backup, null);
  assert.equal(fs.existsSync(settingsPath), false);

  const parsed = JSON.parse(res.preview);
  assert.equal(Object.keys(parsed.hooks).length, 8);
  assert.equal(parsed.hooks.PermissionRequest[0].hooks[0].timeout, 260);
  assert.equal(parsed.hooks.PreToolUse[0].hooks[0].timeout, 5);
  assert.equal(parsed.hooks.SessionStart[0].hooks[0].command, '"/usr/local/bin/node" "/opt/cs/callsheet-hook.js" claude');
});

test('wire with apply: true creates backup and writes atomically; second run has changed: []', (t) => {
  const dir = makeTempDir(t);
  const settingsPath = path.join(dir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ theme: 'dark' }, null, 2));

  let attempts = 0;
  const renameFn = (src, dest) => {
    attempts += 1;
    if (attempts === 1) {
      const err = new Error('busy');
      err.code = 'EBUSY';
      throw err;
    }
    fs.renameSync(src, dest);
  };

  const first = wire({
    vendor: 'claude',
    settingsPath,
    nodePath: '/usr/bin/node',
    hookPath: '/app/callsheet-hook.js',
    apply: true,
    now: () => 123456,
    renameFn,
  });

  assert.equal(attempts, 2);
  assert.equal(first.changed.length, 8);
  assert.equal(first.backup, `${settingsPath}.bak-callsheet-123456`);
  assert.equal(fs.existsSync(first.backup), true);

  const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.equal(saved.theme, 'dark');

  const second = wire({
    vendor: 'claude',
    settingsPath,
    nodePath: '/usr/bin/node',
    hookPath: '/app/callsheet-hook.js',
    apply: true,
  });

  assert.deepEqual(second.changed, []);
  assert.equal(second.backup, null);
});

test('wire updates stale callsheet-hook.js command in place while preserving foreign hooks', (t) => {
  const dir = makeTempDir(t);
  const settingsPath = path.join(dir, 'settings.json');
  const initial = {
    extraKey: 42,
    hooks: {
      PreToolUse: [
        { hooks: [{ type: 'command', command: '/usr/bin/foreign-hook', timeout: 10 }] },
        { hooks: [{ type: 'command', command: '"/old/node" "/old/callsheet-hook.js" claude', timeout: 1 }] },
      ],
    },
  };
  fs.writeFileSync(settingsPath, JSON.stringify(initial, null, 2));

  const res = wire({
    vendor: 'claude',
    settingsPath,
    nodePath: '/new/node',
    hookPath: '/new/callsheet-hook.js',
    apply: true,
  });

  assert.ok(res.changed.includes('PreToolUse'));
  const updated = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.equal(updated.extraKey, 42);
  assert.equal(updated.hooks.PreToolUse.length, 2);
  assert.equal(updated.hooks.PreToolUse[0].hooks[0].command, '/usr/bin/foreign-hook');
  assert.equal(
    updated.hooks.PreToolUse[1].hooks[0].command,
    '"/new/node" "/new/callsheet-hook.js" claude'
  );
  assert.equal(updated.hooks.PreToolUse[1].hooks[0].timeout, 5);
});

test('wire with remove: true removes only Callsheet hooks and preserves foreign hooks', (t) => {
  const dir = makeTempDir(t);
  const settingsPath = path.join(dir, 'settings.json');
  const initial = {
    hooks: {
      PreToolUse: [
        { hooks: [{ type: 'command', command: '/usr/bin/foreign-hook', timeout: 10 }] },
        { hooks: [{ type: 'command', command: '"/node" "/callsheet-hook.js" claude', timeout: 5 }] },
      ],
      Stop: [
        { hooks: [{ type: 'command', command: '"/node" "/callsheet-hook.js" claude', timeout: 5 }] },
      ],
    },
  };
  fs.writeFileSync(settingsPath, JSON.stringify(initial, null, 2));

  const res = wire({
    vendor: 'claude',
    settingsPath,
    remove: true,
    apply: true,
  });

  assert.deepEqual(res.changed, ['PreToolUse', 'Stop']);
  const updated = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.equal(updated.hooks.PreToolUse.length, 1);
  assert.equal(updated.hooks.PreToolUse[0].hooks[0].command, '/usr/bin/foreign-hook');
  assert.equal(updated.hooks.Stop, undefined);
});

test('wire emits warning when existing floor-hook/cmux PermissionRequest hook is present', (t) => {
  const dir = makeTempDir(t);
  const settingsPath = path.join(dir, 'settings.json');
  fs.writeFileSync(
    settingsPath,
    JSON.stringify({
      hooks: {
        PermissionRequest: [
          { hooks: [{ type: 'command', command: '/usr/local/bin/floor-hook', timeout: 30 }] },
          { hooks: [{ type: 'command', command: 'cmux-permission', timeout: 30 }] },
        ],
      },
    })
  );

  const res = wire({
    vendor: 'claude',
    settingsPath,
    nodePath: '/usr/bin/node',
    hookPath: '/app/callsheet-hook.js',
  });

  assert.equal(res.warnings.length, 2);
  assert.match(res.warnings[0], /floor-hook/);
  assert.match(res.warnings[1], /cmux-permission/);
});

test('wire for codex adds 7 events and warns when config.toml lacks hooks = true', (t) => {
  const dir = makeTempDir(t);
  const settingsPath = path.join(dir, 'hooks.json');
  const configPath = path.join(dir, 'config.toml');
  fs.writeFileSync(configPath, '[features]\nother = true\n');

  const res = wire({
    vendor: 'codex',
    settingsPath,
    nodePath: '/usr/bin/node',
    hookPath: '/app/callsheet-hook.js',
  });

  assert.deepEqual(res.changed, CODEX_EVENTS);
  assert.equal(res.changed.length, 7);
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /hooks = true/);

  fs.writeFileSync(configPath, '[features]\nhooks = true\n');
  const cleanRes = wire({
    vendor: 'codex',
    settingsPath,
    nodePath: '/usr/bin/node',
    hookPath: '/app/callsheet-hook.js',
  });
  assert.equal(cleanRes.warnings.length, 0);
});

test('serviceSpec on darwin escapes & in XML, includes EnvironmentVariables.PATH with ~/.local/bin, and uses launchctl bootstrap / bootout', () => {
  assert.equal(xmlEscape('a&b<c>'), 'a&amp;b&lt;c&gt;');
  const spec = serviceSpec({
    platform: 'darwin',
    nodePath: '/opt/node & bin/node',
    mainPath: '/Users/dev/app&1/main.js',
    home: '/Users/dev',
    uid: 502,
  });

  assert.deepEqual(spec.install, ['launchctl', 'bootstrap', 'gui/502', '/Users/dev/Library/LaunchAgents/com.stuntman.callsheet.plist']);
  assert.deepEqual(spec.uninstall, ['launchctl', 'bootout', 'gui/502/com.stuntman.callsheet']);
  assert.equal(spec.files.length, 1);
  const plist = spec.files[0].content;
  assert.match(plist, /\/opt\/node &amp; bin\/node/);
  assert.match(plist, /\/Users\/dev\/app&amp;1\/main\.js/);
  assert.match(plist, /<key>EnvironmentVariables<\/key>/);
  assert.match(plist, /\/Users\/dev\/\.local\/bin/);
});

test('serviceSpec on linux throws unsupported', () => {
  assert.throws(
    () => serviceSpec({ platform: 'linux', mainPath: '/app/main.js' }),
    (err) => err && err.code === 'unsupported'
  );
});

test('win32: defaultSettingsPath uses backslashes for claude and codex', () => {
  assert.equal(
    defaultSettingsPath({ vendor: 'claude', home: 'C:\\Users\\Alice', platform: 'win32' }),
    'C:\\Users\\Alice\\.claude\\settings.json'
  );
  assert.equal(
    defaultSettingsPath({ vendor: 'codex', home: 'C:\\Users\\Alice', env: {}, platform: 'win32' }),
    'C:\\Users\\Alice\\.codex\\hooks.json'
  );
  assert.equal(
    defaultSettingsPath({ vendor: 'codex', home: 'C:\\Users\\Alice', env: { CODEX_HOME: 'D:\\CodexHome' }, platform: 'win32' }),
    'D:\\CodexHome\\hooks.json'
  );
});

test('win32: wire quotes C:\\Program Files\\nodejs\\node.exe cleanly across JSON round trip', (t) => {
  const dir = makeTempDir(t);
  const settingsPath = path.join(dir, 'settings.json');
  const nodePath = 'C:\\Program Files\\nodejs\\node.exe';
  const hookPath = 'C:\\Users\\Alice\\callsheet-hook.js';

  const res = wire({
    vendor: 'claude',
    settingsPath,
    nodePath,
    hookPath,
    apply: true,
  });

  assert.equal(res.changed.length, 8);
  const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.equal(
    parsed.hooks.SessionStart[0].hooks[0].command,
    '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Alice\\callsheet-hook.js" claude'
  );
});

test('win32: serviceSpec generates hidden VBS launcher for paths with spaces', () => {
  const spec = serviceSpec({
    platform: 'win32',
    nodePath: 'C:\\Program Files\\nodejs\\node.exe',
    mainPath: 'C:\\My Projects\\stuntman callsheet\\main.js',
    home: 'C:\\Users\\Office PC',
  });

  assert.equal(spec.files.length, 1);
  assert.equal(
    spec.files[0].path,
    'C:\\Users\\Office PC\\.stuntman\\callsheet\\launch-hidden.vbs'
  );
  assert.equal(
    spec.files[0].content,
    'CreateObject("WScript.Shell").Run """" & "C:\\Program Files\\nodejs\\node.exe" & """ """ & "C:\\My Projects\\stuntman callsheet\\main.js" & """ serve", 0, False\r\n'
  );
});

test('win32: serviceSpec install/uninstall use schtasks /Create and /Delete with wscript.exe', () => {
  const spec = serviceSpec({
    platform: 'win32',
    nodePath: 'C:\\Program Files\\nodejs\\node.exe',
    mainPath: 'C:\\Callsheet\\main.js',
    home: 'C:\\Users\\Office',
  });

  const expectedVbs = 'C:\\Users\\Office\\.stuntman\\callsheet\\launch-hidden.vbs';
  assert.deepEqual(spec.install, ['schtasks', '/Create', '/TN', 'Callsheet', '/SC', 'ONLOGON', '/TR', `wscript.exe "${expectedVbs}"`, '/F']);
  assert.deepEqual(spec.uninstall, ['schtasks', '/Delete', '/TN', 'Callsheet', '/F']);
});
