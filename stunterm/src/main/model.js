'use strict';

const SHELLS = new Set(['powershell', 'pwsh', 'cmd', 'bash', 'zsh', 'sh', 'nu']);
const HL_COLORS = new Set(['red', 'yellow', 'green', 'blue', 'purple']);
const KNOWN_TYPES = new Set([
  'created', 'lost', 'restarted', 'finished', 'removed', 'status',
  'turn', 'title', 'labels', 'size', 'foreground', 'keep',
]);

function copyValue(value) {
  if (Array.isArray(value)) return value.map(copyValue);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = copyValue(value[key]);
    return out;
  }
  return value;
}

function splitPath(path) {
  return String(path).split(/[\\/]+/).filter((segment) => segment.length > 0);
}

function baseName(path) {
  if (typeof path !== 'string' || path === '') return '';
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return cut >= 0 ? path.slice(cut + 1) : path;
}

function stripExe(name) {
  return /\.exe$/i.test(name) ? name.slice(0, -4) : name;
}

function isShell(name) {
  if (typeof name !== 'string' || name === '') return false;
  return SHELLS.has(stripExe(baseName(name).toLowerCase()));
}

// A rename goes through here: no control characters, no leading/trailing
// whitespace, never longer than 40 characters.
function cleanName(text) {
  let s = text == null ? '' : String(text);
  s = s.replace(/[\u0000-\u001F\u007F-\u009F]/g, '');
  s = s.trim();
  return s.length > 40 ? s.slice(0, 40) : s;
}

function folderOf(record) {
  const foreground = record.foreground;
  if (foreground && typeof foreground.cwd === 'string' && foreground.cwd !== '') return foreground.cwd;
  if (typeof record.cwd === 'string') return record.cwd;
  return '';
}

function applyEvent(terminals, event) {
  const source = terminals instanceof Map ? terminals : new Map();
  const next = new Map(source);
  if (!event || typeof event !== 'object') return next;
  const type = event.type;
  if (!KNOWN_TYPES.has(type)) return next;
  const address = event.terminal;
  const data = event.data;
  if (type === 'created' || type === 'restarted') {
    if (typeof address !== 'string' || address === '') return next;
    if (!data || typeof data !== 'object') return next;
    next.set(address, copyValue(data));
    return next;
  }
  if (typeof address !== 'string' || address === '') return next;
  const old = source.get(address);
  if (!old || typeof old !== 'object') {
    if (type === 'labels' && data && typeof data.record === 'object' && data.record !== null) {
      const added = copyValue(data.record);
      if (data.labels !== undefined) added.labels = copyValue(data.labels);
      next.set(address, added);
    }
    return next;
  }
  if (type === 'removed') {
    next.delete(address);
    return next;
  }
  const payload = data && typeof data === 'object' ? data : {};
  const record = copyValue(old);
  if (type === 'lost') {
    record.foreground = null;
    record.status = null;
  } else if (type === 'finished') {
    record.state = 'finished';
    record.foreground = null;
    record.status = null;
  } else if (type === 'status') {
    // A question before the first turn, such as Codex's hook review, has no status of its own.
    record.status = copyValue(payload.status ?? Object.values(payload.records || {}).find((r) => r?.state === 'blocked') ?? null);
  } else if (type === 'turn') {
    if (payload.turn !== undefined) record.turn = payload.turn;
  } else if (type === 'title') {
    if (payload.title !== undefined) record.title = payload.title;
  } else if (type === 'labels') {
    if (payload.labels !== undefined) record.labels = copyValue(payload.labels);
  } else if (type === 'size') {
    if (payload.cols !== undefined) record.cols = payload.cols;
    if (payload.rows !== undefined) record.rows = payload.rows;
  } else if (type === 'foreground') {
    record.foreground = data && typeof data === 'object' ? copyValue(data) : null;
  } else if (type === 'keep') {
    if (payload.keep !== undefined) record.keep = payload.keep;
  }
  next.set(address, record);
  return next;
}

function describe(record) {
  const rec = record && typeof record === 'object' ? record : {};
  const foreground = rec.foreground && typeof rec.foreground === 'object' ? rec.foreground : null;
  const foregroundName = foreground && typeof foreground.name === 'string' ? foreground.name : '';
  const status = rec.status && typeof rec.status === 'object' ? rec.status : null;
  const shell = isShell(foregroundName);
  let agent = '';
  let state = '';
  let note = '';
  if (!shell) {
    if (status && typeof status.app === 'string' && status.app !== '') agent = status.app;
    else agent = stripExe(baseName(foregroundName));
    if (status && typeof status.state === 'string') state = status.state;
    if (state === 'blocked') {
      const kind = status && typeof status.kind === 'string' && status.kind !== '' ? status.kind : 'input';
      note = 'needs you: ' + kind;
    }
  }
  const argv0 = (foreground && Array.isArray(foreground.argv) && foreground.argv[0])
    || (Array.isArray(rec.argv) && rec.argv[0])
    || '';
  const address = typeof rec.address === 'string' ? rec.address : '';
  const labels = rec.labels && typeof rec.labels === 'object' ? rec.labels : {};
  const name = typeof labels['stuntman.name'] === 'string' ? labels['stuntman.name'] : '';
  const colorKey = labels['stuntman.color'];
  const color = typeof colorKey === 'string' && HL_COLORS.has(colorKey) ? colorKey : '';
  const pinned = labels['stuntman.pin'] === '1';
  let label;
  if (name !== '') {
    label = name;
  } else {
    if (typeof rec.name === 'string' && rec.name !== '') {
      label = rec.name;
    } else if (agent !== '') {
      label = agent;
    } else {
      const program = stripExe(baseName(foregroundName !== '' ? foregroundName : argv0));
      label = program !== '' && address !== '' ? program + ' ' + address : program;
    }
    label = baseName(label);
  }
  return {
    address,
    label,
    name,
    color,
    pinned,
    agent,
    state,
    note,
    folder: folderOf(rec),
  };
}

function isRootLike(segments, homeSegments) {
  if (segments.length === 0) return true;
  if (segments.length === 1 && /^[A-Za-z]:$/.test(segments[0])) return true;
  if (homeSegments && segments.length === homeSegments.length) {
    let same = true;
    for (let i = 0; i < segments.length; i++) {
      if (segments[i].toLowerCase() !== homeSegments[i].toLowerCase()) {
        same = false;
        break;
      }
    }
    if (same) return true;
  }
  return false;
}

function projectRoot(folder, options) {
  const opts = options || {};
  const home = typeof opts.home === 'string' ? opts.home : '';
  const homeSegments = home !== '' ? splitPath(home) : null;
  if (typeof folder !== 'string' || folder.trim() === '') return null;
  const segments = splitPath(folder);
  if (isRootLike(segments, homeSegments)) return null;
  let common = null;
  if (typeof opts.gitCommonDir === 'function') {
    try {
      common = opts.gitCommonDir(folder);
    } catch (error) {
      common = null;
    }
  }
  if (typeof common !== 'string' || common === '') return folder;
  const commonSegments = splitPath(common);
  if (commonSegments[commonSegments.length - 1] !== '.git') return folder;
  const trimmed = common.replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const parent = cut >= 0 ? trimmed.slice(0, cut) : '';
  if (isRootLike(splitPath(parent), homeSegments)) return null;
  return parent;
}

function addressNumber(address) {
  const match = /(\d+)(?=[^0-9]*$)/.exec(String(address));
  return match ? Number(match[1]) : Infinity;
}

function compareTerminals(a, b) {
  const na = addressNumber(a.address);
  const nb = addressNumber(b.address);
  if (na !== nb) return na < nb ? -1 : 1;
  const sa = String(a.address);
  const sb = String(b.address);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function groupByProject(terminals, rootOf) {
  const source = terminals instanceof Map ? terminals : new Map();
  const groups = new Map();
  const pinned = [];
  for (const [address, record] of source) {
    if (!record || typeof record !== 'object') continue;
    if (record.state === 'finished') continue;
    const described = describe(record);
    if (described.address === '') described.address = String(address);
    if (described.pinned) {
      pinned.push(described);
      continue;
    }
    const folder = described.folder;
    let root = null;
    if (typeof rootOf === 'function') {
      try {
        root = rootOf(folder);
      } catch (error) {
        root = null;
      }
    }
    if (typeof root !== 'string' || root === '') root = null;
    const key = root === null ? '' : root;
    if (!groups.has(key)) {
      const segments = root === null ? [] : splitPath(root);
      groups.set(key, {
        id: key,
        name: segments.length > 0 ? segments[segments.length - 1] : 'No project',
        terminals: [],
      });
    }
    groups.get(key).terminals.push(described);
  }
  const projects = [];
  for (const project of groups.values()) {
    if (project.terminals.length === 0) continue; // every terminal is pinned
    projects.push(project);
  }
  projects.sort((a, b) => {
    const an = a.name.toLowerCase() === 'no project' ? 1 : 0;
    const bn = b.name.toLowerCase() === 'no project' ? 1 : 0;
    if (an !== bn) return an - bn;
    const al = a.name.toLowerCase();
    const bl = b.name.toLowerCase();
    return al < bl ? -1 : al > bl ? 1 : 0;
  });
  for (const project of projects) project.terminals.sort(compareTerminals);
  if (pinned.length > 0) {
    pinned.sort(compareTerminals);
    projects.unshift({ id: '__pinned__', name: 'Pinned', terminals: pinned });
  }
  return projects;
}

function runParams(folder) {
  return { cwd: folder, keep: true, no_parent: true, no_notify: true, wait: false };
}

function buildState(input) {
  const opts = input || {};
  const connected = Boolean(opts.connected);
  const projects = groupByProject(opts.terminals, opts.rootOf);
  if (!connected) {
    for (const project of projects) {
      for (const terminal of project.terminals) {
        terminal.state = '';
        terminal.note = '';
      }
    }
  }
  return { connected, error: opts.error || '', projects };
}

module.exports = { applyEvent, describe, projectRoot, groupByProject, buildState, runParams, cleanName };