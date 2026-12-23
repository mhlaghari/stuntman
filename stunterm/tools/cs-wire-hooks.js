'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLAUDE_EVENTS = Object.freeze([
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
  'PermissionRequest', 'Notification', 'Stop', 'SessionEnd',
]);

const CODEX_EVENTS = Object.freeze([
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
  'PermissionRequest', 'Stop', 'SessionEnd',
]);

const VENDOR_EVENTS = { claude: CLAUDE_EVENTS, codex: CODEX_EVENTS };

function defaultSettingsPath({ vendor, home = os.homedir(), env = process.env, platform = process.platform } = {}) {
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  if (vendor === 'claude') return join(home, '.claude', 'settings.json');
  if (vendor === 'codex') return join(env.CODEX_HOME || join(home, '.codex'), 'hooks.json');
  throw new Error(`Unsupported vendor: ${vendor}`);
}

function isCallsheetCommand(cmd) {
  return typeof cmd === 'string' && cmd.includes('callsheet-hook.js');
}

function isCallsheetEntry(entry) {
  return Boolean(
    entry &&
      Array.isArray(entry.hooks) &&
      entry.hooks.some((h) => h && isCallsheetCommand(h.command))
  );
}

function makeEntry(evt, command) {
  return { hooks: [{ type: 'command', command, timeout: evt === 'PermissionRequest' ? 260 : 5 }] };
}

function sameEntry(a, b) {
  if (!a || !b || !Array.isArray(a.hooks) || !Array.isArray(b.hooks)) return false;
  if (a.hooks.length !== b.hooks.length) return false;
  return a.hooks.every((h, i) => {
    const o = b.hooks[i];
    return o && h.type === o.type && h.command === o.command && h.timeout === o.timeout;
  });
}

function collectWarnings({ vendor, existingHooks, settingsPath, codexConfigPath }) {
  const warnings = [];
  const permEntries = Array.isArray(existingHooks.PermissionRequest)
    ? existingHooks.PermissionRequest
    : [];

  for (const entry of permEntries) {
    const hooks = Array.isArray(entry && entry.hooks) ? entry.hooks : [];
    for (const h of hooks) {
      if (h && typeof h.command === 'string' && !isCallsheetCommand(h.command)) {
        warnings.push(
          `Existing PermissionRequest hook may conflict with Callsheet: ${h.command}`
        );
      }
    }
  }

  if (vendor === 'codex') {
    const cfgPath = codexConfigPath || path.join(path.dirname(settingsPath), 'config.toml');
    if (fs.existsSync(cfgPath)) {
      const toml = fs.readFileSync(cfgPath, 'utf8');
      if (!/^\s*(?:codex_)?hooks\s*=\s*true\b/m.test(toml)) {
        warnings.push(
          `Codex config ${cfgPath} lacks hooks = true; add [features]\\nhooks = true`
        );
      }
    }
  }

  return warnings;
}

function renameWithRetry(tmpPath, destPath, renameFn) {
  const retryCodes = new Set(['EPERM', 'EBUSY']);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      renameFn(tmpPath, destPath);
      return;
    } catch (err) {
      if (!retryCodes.has(err && err.code) || attempt === 3) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
        throw err;
      }
    }
  }
}

function wire({
  vendor,
  settingsPath = defaultSettingsPath({ vendor }),
  codexConfigPath = '',
  nodePath = process.execPath,
  hookPath = path.resolve(__dirname, '..', 'src', 'node', 'adapters', 'callsheet-hook.js'),
  apply = false,
  remove = false,
  now = Date.now,
  renameFn = fs.renameSync,
} = {}) {
  const events = VENDOR_EVENTS[vendor];
  if (!events) throw new Error(`Unsupported vendor: ${vendor}`);

  const fileExisted = fs.existsSync(settingsPath);
  const raw = fileExisted ? fs.readFileSync(settingsPath, 'utf8').trim() : '';
  const doc = raw ? JSON.parse(raw) : {};
  const existingHooks =
    doc.hooks && typeof doc.hooks === 'object' && !Array.isArray(doc.hooks) ? doc.hooks : {};

  const warnings = collectWarnings({ vendor, existingHooks, settingsPath, codexConfigPath });
  const nextHooks = { ...existingHooks };
  const changed = [];
  const command = `"${nodePath}" "${hookPath}" ${vendor}`;

  if (remove) {
    for (const evt of Object.keys(nextHooks)) {
      const list = Array.isArray(nextHooks[evt]) ? nextHooks[evt] : [];
      const filtered = list.filter((entry) => !isCallsheetEntry(entry));
      if (filtered.length !== list.length) {
        changed.push(evt);
        if (filtered.length > 0) nextHooks[evt] = filtered;
        else delete nextHooks[evt];
      }
    }
  } else {
    for (const evt of events) {
      const desired = makeEntry(evt, command);
      const list = Array.isArray(nextHooks[evt]) ? [...nextHooks[evt]] : [];
      const idx = list.findIndex(isCallsheetEntry);
      if (idx === -1) {
        list.push(desired);
        nextHooks[evt] = list;
        changed.push(evt);
      } else if (!sameEntry(list[idx], desired)) {
        list[idx] = desired;
        nextHooks[evt] = list;
        changed.push(evt);
      }
    }
  }

  const nextDoc = { ...doc, hooks: nextHooks };
  const preview = JSON.stringify(nextDoc, null, 2) + '\n';

  let backup = null;
  if (apply && changed.length > 0) {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    if (fileExisted) {
      backup = `${settingsPath}.bak-callsheet-${now()}`;
      fs.copyFileSync(settingsPath, backup);
    }
    const tmpPath = `${settingsPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmpPath, preview, 'utf8');
    renameWithRetry(tmpPath, settingsPath, renameFn);
  }

  return { changed, backup, warnings, preview };
}

function runCli(argv = process.argv.slice(2), io = { stdout: process.stdout }) {
  const opts = { apply: false, remove: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--vendor') opts.vendor = argv[++i];
    else if (arg === '--settings') opts.settingsPath = argv[++i];
    else if (arg === '--hook') opts.hookPath = argv[++i];
    else if (arg === '--node') opts.nodePath = argv[++i];
    else if (arg === '--codex-config') opts.codexConfigPath = argv[++i];
    else if (arg === '--apply') opts.apply = true;
    else if (arg === '--remove') opts.remove = true;
  }

  const res = wire(opts);
  for (const w of res.warnings) io.stdout.write(`WARNING: ${w}\n`);
  io.stdout.write(`Changed (${res.changed.length}): ${res.changed.join(', ') || 'none'}\n`);
  if (res.backup) io.stdout.write(`Backup: ${res.backup}\n`);
  if (!opts.apply) io.stdout.write(res.preview);
  return res;
}

if (require.main === module) {
  runCli();
}

module.exports = {
  wire,
  defaultSettingsPath,
  CLAUDE_EVENTS,
  CODEX_EVENTS,
  runCli,
};
