'use strict';

const { app, BrowserWindow, ipcMain, clipboard, dialog, Menu, shell } = require('electron');
const { execFile } = require('node:child_process');
const { writeFileSync, statSync, mkdirSync, watch } = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');
const { HcClient, hcCommand } = require('./hc.js');
const { applyEvent, buildState, projectRoot, runParams, describe, cleanName } = require('./model.js');
const { menuTemplate } = require('./menu.js');
const { Panes } = require('./panes.js');
const { Issues, pythonCommand } = require('./issues.js');
const { columns } = require('./board-model.js');
const callsheet = require('./callsheet.js');

// Finder launches don't inherit the user's interactive shell PATH.
if (app.isPackaged && process.platform === 'darwin') {
  process.env.PATH = [...new Set([...(process.env.PATH || '').split(':').filter(Boolean),
    join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'])].join(':');
}

const SEND_COALESCE_MS = 100;
const SMOKE_CAPTURE_MS = 2000;
const SMOKE_GIVEUP_MS = 20000;

const rootCache = new Map();

const resolving = new Map();
const pendingRoots = [];
let activeLookups = 0;

function lookupNextRoot() {
  if (activeLookups >= 3 || !pendingRoots.length) return;
  const { folder, done } = pendingRoots.shift();
  activeLookups++;
  execFile('git', ['-C', folder, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
    { timeout: 5000, windowsHide: true }, (err, stdout) => {
      activeLookups--;
      const common = err ? null : stdout.trim();
      const root = projectRoot(folder, { home: os.homedir(), gitCommonDir: () => common });
      rootCache.set(folder, root);
      resolving.delete(folder);
      done();
      if (root !== folder) queueSend();
      lookupNextRoot();
    });
}

function rootOf(folder) {
  if (rootCache.has(folder)) return rootCache.get(folder);
  const provisional = projectRoot(folder, { home: os.homedir() });
  if (provisional && !resolving.has(folder)) {
    resolving.set(folder, new Promise(done => pendingRoots.push({ folder, done })));
    lookupNextRoot();
  }
  return provisional;
}

let win = null;
let callsheetHandle = null;
let terminals = new Map();
let connected = false;
let lastError = '';
let sendTimer = null;

const smokePath = process.env.STUNTERM_SMOKE || '';
const smokeTerminal = process.env.STUNTERM_SMOKE_TERMINAL || '';
let smokeArmed = false;
let smokeDeadline = null;

const client = new HcClient({ command: hcCommand(process.env, process.platform) });
const panes = new Panes(client);

function currentState() {
  return buildState({ connected, error: lastError, terminals, rootOf });
}

// capturePage can fail for a moment (UnknownVizError) while the GPU is busy.
async function capture(tries = 8) {
  try {
    return await win.webContents.capturePage();
  } catch (e) {
    if (tries <= 1) throw e;
    await new Promise((done) => setTimeout(done, 500));
    return capture(tries - 1);
  }
}

function maybeSmoke(state) {
  if (smokePath === '' || smokeArmed) return false;
  if (!Array.isArray(state.projects) || state.projects.length === 0) return false;
  smokeArmed = true;
  if (smokeDeadline) {
    clearTimeout(smokeDeadline);
    smokeDeadline = null;
  }
  setTimeout(async () => {
    try {
      if (!win || win.isDestroyed()) throw new Error('window is gone');
      writeFileSync(smokePath, (await capture()).toPNG());
      app.quit();
    } catch (e) {
      app.exit(1);
    }
  }, SMOKE_CAPTURE_MS);
  return true;
}

function sendToRenderer(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

function emitState() {
  sendTimer = null;
  const state = currentState();
  const armed = maybeSmoke(state);
  if (win && !win.isDestroyed()) {
    win.webContents.send('state', state);
    // Smoke mode with a terminal: select it right after the first state,
    // so the pane is live 2 s later when the screenshot is taken.
    if (armed && smokeTerminal !== '') sendToRenderer('select', smokeTerminal);
  }
}

function queueSend() {
  if (sendTimer) return;
  sendTimer = setTimeout(emitState, SEND_COALESCE_MS);
}

client.on('snapshot', (list) => {
  const next = new Map();
  if (Array.isArray(list)) {
    for (const record of list) {
      if (record && typeof record === 'object' && typeof record.address === 'string' && record.address !== '') {
        next.set(record.address, record);
      }
    }
  }
  terminals = next;
  connected = true;
  lastError = '';
  queueSend();
});

client.on('event', (event) => {
  terminals = applyEvent(terminals, event);
  queueSend();
});

client.on('down', (reason) => {
  connected = false;
  lastError = typeof reason === 'string' ? reason : String(reason);
  queueSend();
});

function validDim(n) {
  return Number.isInteger(n) && n >= 1 && n <= 1000;
}

function closeReasonText(reason) {
  if (reason == null) return 'closed';
  if (typeof reason === 'string') return reason;
  if (typeof reason.reason === 'string' && reason.reason !== '') return reason.reason;
  try {
    return JSON.stringify(reason);
  } catch (e) {
    return 'closed';
  }
}

function currentStream(id) {
  if (!Number.isInteger(id)) return null;
  return panes.get(id);
}

ipcMain.handle('attach', async (_event, address, cols, rows) => {
  if (typeof address !== 'string' || !terminals.has(address)) {
    return { error: 'no such terminal: ' + String(address) };
  }
  if (!validDim(cols) || !validDim(rows)) {
    return { error: 'cols and rows must be integers between 1 and 1000' };
  }
  let opened;
  try {
    opened = await panes.open(address, cols, rows);
  } catch (e) {
    return { error: e && e.message ? e.message : String(e) };
  }
  if (opened == null) return { superseded: true };
  const { id, stream } = opened;
  // Data for this pane starts flowing now; the renderer buffers anything that
  // arrives before the { id } reply reaches it, so nothing is lost.
  stream.on('data', (buf) => {
    if (panes.get(id) !== stream) return;
    sendToRenderer('data', id, new Uint8Array(buf));
  });
  stream.on('close', (reason) => {
    if (panes.get(id) !== stream) return;
    sendToRenderer('closed', id, closeReasonText(reason));
  });
  return { id };
});

ipcMain.on('ack', (_event, id, n) => {
  const stream = currentStream(id);
  if (!stream) return;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) return;
  stream.ack(n);
});

ipcMain.on('input', (_event, id, s) => {
  const stream = currentStream(id);
  if (!stream || typeof s !== 'string') return;
  stream.write(Buffer.from(s, 'utf8'));
});

// onBinary strings are latin1-per-character; they travel on their own channel.
ipcMain.on('binary', (_event, id, s) => {
  const stream = currentStream(id);
  if (!stream || typeof s !== 'string') return;
  stream.write(Buffer.from(s, 'latin1'));
});

ipcMain.on('resize', (_event, id, cols, rows) => {
  const stream = currentStream(id);
  if (!stream || !validDim(cols) || !validDim(rows)) return;
  stream.resize(cols, rows);
});

ipcMain.on('focus', (_event, id, gained) => {
  const stream = currentStream(id);
  if (!stream || typeof gained !== 'boolean') return;
  stream.focus(gained);
});

ipcMain.on('detach', (_event, id) => {
  panes.close(id);
});

// The sandboxed preload cannot touch the clipboard; main does it for it.
ipcMain.handle('copy', (_event, text) => {
  if (typeof text === 'string') clipboard.writeText(text);
});

ipcMain.handle('paste', () => clipboard.readText());

// ---- row menu -----------------------------------------------------------

const LABEL_KEYS = new Set(['stuntman.name', 'stuntman.color', 'stuntman.pin']);

function showError(e) {
  sendToRenderer('error', e && e.message ? e.message : String(e));
}

// The only way a label changes. An empty value removes the label.
function setLabel(address, key, value) {
  if (!LABEL_KEYS.has(key)) return Promise.reject(new Error('not a stuntman label: ' + key));
  const labels = {};
  labels[key] = value == null ? '' : String(value);
  return client.call('terminal.label', { terminal: address, labels });
}

// The core can be slow to forget a terminal after a kill; try rm for a while.
async function removeTerminal(address) {
  let lastError = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await client.call('terminal.rm', { terminal: address });
      return;
    } catch (e) {
      lastError = e;
      if (attempt < 9) await new Promise((done) => setTimeout(done, 300));
    }
  }
  throw lastError;
}

function closeTerminal(address, described) {
  dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Cancel', 'Close terminal'],
    defaultId: 0,
    cancelId: 0,
    message: 'Close "' + described.label + '"?',
    detail: 'The program running in it will be stopped.',
  }).then((result) => {
    if (!result || result.response !== 1) return null;
    return client.call('terminal.kill', { terminal: address })
      .then(() => removeTerminal(address))
      .catch(showError);
  }).catch(showError);
}

ipcMain.on('rowMenu', (_event, address) => {
  if (!win || win.isDestroyed()) return;
  if (typeof address !== 'string' || !terminals.has(address)) return;
  const described = describe(terminals.get(address));
  const info = {
    name: described.name,
    color: described.color,
    pinned: described.pinned,
    folder: described.folder,
  };
  const actions = {
    rename: () => { sendToRenderer('rename', address); },
    color: (value) => { setLabel(address, 'stuntman.color', value).catch(showError); },
    pin: (pinned) => { setLabel(address, 'stuntman.pin', pinned ? '1' : '').catch(showError); },
    copyFolder: () => { if (info.folder !== '') clipboard.writeText(info.folder); },
    openFolder: () => {
      const folder = info.folder;
      if (folder === '') return;
      let isDir = false;
      try {
        isDir = statSync(folder).isDirectory();
      } catch (e) {
        showError(e);
        return;
      }
      if (!isDir) return;
      shell.openPath(folder).then((error) => {
        if (error) showError(new Error(error));
      }).catch(showError);
    },
    close: () => { closeTerminal(address, described); },
  };
  const menu = Menu.buildFromTemplate(menuTemplate(info, actions));
  menu.popup({ window: win });
});

ipcMain.handle('rename', (_event, address, text) => {
  if (typeof address !== 'string' || !terminals.has(address)) return;
  return setLabel(address, 'stuntman.name', cleanName(typeof text === 'string' ? text : ''))
    .catch(showError);
});

// The folder comes from the system picker here, never from the renderer.
ipcMain.handle('newTerminal', async () => {
  if (!connected) {
    return { error: lastError !== '' ? 'herdr is not connected: ' + lastError : 'herdr is not connected' };
  }
  const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  if (picked.canceled || !Array.isArray(picked.filePaths) || picked.filePaths.length === 0) return null;
  try {
    const folder = picked.filePaths[0];
    const result = await client.call('terminal.run', runParams(folder));
    const address = result && typeof result.address === 'string' ? result.address : '';
    if (address === '') return { error: 'terminal.run returned no address' };
    if (callsheetHandle) callsheetHandle.registerFolder(folder);
    return { address };
  } catch (e) {
    return { error: e && e.message ? e.message : String(e) };
  }
});

ipcMain.handle('callsheet:pickFolder', async () => {
  const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  return picked.canceled ? null : picked.filePaths[0] || null;
});

// ---- issues board --------------------------------------------------------

const issues = new Issues({
  python: pythonCommand(process.env, process.platform),
  script: app.isPackaged ? join(process.resourcesPath, 'bin', 'stuntman_issues.py')
    : join(__dirname, '../../../bin/stuntman_issues.py'),
  env: process.env,
});

// Projects that exist only as open terminal folders get an opaque 'term:<n>'
// id here; the renderer passes the id back and main looks up the folder, so
// the renderer never sends a path.
const terminalFoldersById = new Map(); // 'term:<n>' -> root
const terminalIdByRoot = new Map(); // lowercased root -> 'term:<n>'
let nextTerminalId = 0;
let issuesSilenceUntil = 0;
let watchTimer = null;

function trackerHome() {
  const given = process.env.STUNTERM_HOME;
  return typeof given === 'string' && given !== '' ? given : join(os.homedir(), '.stuntman', 'stunterm');
}

// Our own CLI write trips fs.watch too; stay quiet briefly so the board
// reloads once per change, not twice.
function notifyIssuesChanged() {
  issuesSilenceUntil = Date.now() + 500;
  sendToRenderer('issues:changed');
}

function watchTrackerFolder() {
  const folder = trackerHome();
  let watcher;
  try {
    mkdirSync(folder, { recursive: true });
    watcher = watch(folder, () => {
      if (watchTimer) return;
      watchTimer = setTimeout(() => {
        watchTimer = null;
        if (Date.now() < issuesSilenceUntil) return;
        sendToRenderer('issues:changed');
      }, 200);
    });
    watcher.on('error', () => { /* the board shows the reason when it loads */ });
  } catch (e) {
    // Watching is best-effort; every issue call still refreshes the board.
  }
}

// Tracker projects first, then the roots of open terminals, without
// duplicates: roots are compared case-insensitively.
function mergedProjects(tracker) {
  const merged = [];
  const seen = new Set();
  for (const entry of Array.isArray(tracker) ? tracker : []) {
    if (!entry || typeof entry !== 'object') continue;
    const key = typeof entry.key === 'string' ? entry.key : '';
    const root = typeof entry.root === 'string' ? entry.root : '';
    if (key === '' || root === '') continue;
    const cmp = root.toLowerCase();
    if (seen.has(cmp)) continue;
    seen.add(cmp);
    const name = typeof entry.name === 'string' && entry.name !== '' ? entry.name : key;
    merged.push({ id: key, key, name, root });
  }
  const state = currentState();
  for (const project of state.projects) {
    for (const terminal of project.terminals) {
      const folder = terminal.folder;
      if (typeof folder !== 'string' || folder === '') continue;
      let root = null;
      try {
        root = rootOf(folder);
      } catch (e) {
        root = null;
      }
      if (typeof root !== 'string' || root === '') continue;
      const cmp = root.toLowerCase();
      if (seen.has(cmp)) continue;
      seen.add(cmp);
      let id = terminalIdByRoot.get(cmp);
      if (id === undefined) {
        id = 'term:' + nextTerminalId;
        nextTerminalId += 1;
        terminalIdByRoot.set(cmp, id);
      }
      terminalFoldersById.set(id, root);
      const segments = root.split(/[\\/]+/).filter((segment) => segment !== '');
      merged.push({ id, key: '', name: segments.length > 0 ? segments[segments.length - 1] : root, root });
    }
  }
  return merged;
}

function resolveProjectId(projectId) {
  if (typeof projectId !== 'string' || projectId === '') {
    throw new Error('pick a project');
  }
  if (projectId.startsWith('term:')) {
    const folder = terminalFoldersById.get(projectId);
    if (folder === undefined) throw new Error('unknown project: ' + projectId);
    return { folder };
  }
  if (/^[A-Za-z0-9]{1,8}$/.test(projectId)) return { project: projectId.toUpperCase() };
  throw new Error('unknown project: ' + projectId);
}

ipcMain.handle('issues:load', async (_event, projectKey) => {
  try {
    const key = typeof projectKey === 'string' ? projectKey.trim() : '';
    // Terminal rows can render provisionally. The issue picker needs the real repo root.
    currentState();
    const [list, tracker] = await Promise.all([issues.list(), issues.projects(), ...resolving.values()]);
    return { ok: true, value: { columns: columns(list, key), projects: mergedProjects(tracker) } };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
});

ipcMain.handle('issues:show', async (_event, id) => {
  try {
    return { ok: true, value: await issues.show(id) };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
});

ipcMain.handle('issues:add', async (_event, fields) => {
  try {
    const given = fields && typeof fields === 'object' ? fields : {};
    const title = typeof given.title === 'string' ? given.title : '';
    if (title.trim() === '') return { ok: false, error: 'give the issue a title' };
    const opts = { title };
    const resolved = resolveProjectId(given.projectId);
    if (resolved.project !== undefined) opts.project = resolved.project;
    if (resolved.folder !== undefined) opts.folder = resolved.folder;
    if (typeof given.priority === 'string') opts.priority = given.priority;
    if (typeof given.assignee === 'string') opts.assignee = given.assignee;
    const value = await issues.add(opts);
    notifyIssuesChanged();
    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
});

ipcMain.handle('issues:move', async (_event, id, status) => {
  try {
    const value = await issues.move(id, status);
    notifyIssuesChanged();
    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
});

ipcMain.handle('issues:edit', async (_event, id, fields) => {
  try {
    const given = fields && typeof fields === 'object' ? fields : {};
    const opts = {};
    if (given.title !== undefined) opts.title = given.title;
    if (given.description !== undefined) opts.description = given.description;
    if (given.priority !== undefined) opts.priority = given.priority;
    if (given.assignee !== undefined) opts.assignee = given.assignee;
    const value = await issues.edit(id, opts);
    notifyIssuesChanged();
    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
});

ipcMain.handle('issues:comment', async (_event, id, text) => {
  try {
    const value = await issues.comment(id, text);
    notifyIssuesChanged();
    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
});

// The right-click menu for a card. Radio submenus mirror the card's current
// status, priority and assignee; Delete always asks first.
const ISSUE_ID_RE = /^[A-Za-z0-9]{1,9}-\d{1,7}$/;
const MOVE_TARGETS = [
  ['backlog', 'Backlog'],
  ['todo', 'Todo'],
  ['in_progress', 'In progress'],
  ['in_review', 'In review'],
  ['done', 'Done'],
  ['cancelled', 'Cancelled'],
];
const MENU_PRIORITIES = [
  ['none', 'None'],
  ['urgent', 'Urgent'],
  ['high', 'High'],
  ['medium', 'Medium'],
  ['low', 'Low'],
];
const MENU_ASSIGNEES = [
  ['', 'Nobody'],
  ['claude', 'claude'],
  ['codex', 'codex'],
  ['opencode', 'opencode'],
  ['agy', 'agy'],
];

function deleteIssue(id) {
  dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Cancel', 'Delete'],
    defaultId: 0,
    cancelId: 0,
    message: 'Delete ' + id + '?',
    detail: 'The issue and its activity are removed.',
  }).then((result) => {
    if (!result || result.response !== 1) return;
    issues.remove(id).then(notifyIssuesChanged).catch(showError);
  }).catch(showError);
}

ipcMain.on('issues:menu', (_event, payload) => {
  if (!win || win.isDestroyed()) return;
  const given = payload && typeof payload === 'object' ? payload : {};
  const id = typeof given.id === 'string' ? given.id : '';
  if (!ISSUE_ID_RE.test(id)) return;
  const status = typeof given.status === 'string' ? given.status : '';
  const priority = typeof given.priority === 'string' ? given.priority : '';
  const assignee = typeof given.assignee === 'string' ? given.assignee : '';
  const move = (target) => {
    issues.move(id, target).then(notifyIssuesChanged).catch(showError);
  };
  const editField = (fields) => {
    issues.edit(id, fields).then(notifyIssuesChanged).catch(showError);
  };
  const radios = (entries, current, click) => entries.map(([value, label]) => ({
    label,
    type: 'radio',
    checked: current === value,
    click: () => click(value),
  }));
  const menu = Menu.buildFromTemplate([
    { label: 'Move to', submenu: radios(MOVE_TARGETS, status, move) },
    { label: 'Priority', submenu: radios(MENU_PRIORITIES, priority, (value) => editField({ priority: value })) },
    { label: 'Assign', submenu: radios(MENU_ASSIGNEES, assignee, (value) => editField({ assignee: value })) },
    { type: 'separator' },
    { label: 'Delete\u2026', click: () => deleteIssue(id) },
  ]);
  menu.popup({ window: win });
});

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    title: 'Stunterm',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 11, y: 15 } } : {}),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => { event.preventDefault(); });
  win.webContents.on('did-finish-load', () => { emitState(); });
  win.on('closed', () => { win = null; });
  win.loadFile(join(__dirname, '..', 'renderer', 'index.html'));
}

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    if (smokePath !== '') {
      smokeDeadline = setTimeout(() => app.exit(1), SMOKE_GIVEUP_MS);
    }
    createWindow();
    client.start();
    watchTrackerFolder();
    const ready = callsheet.boot({ win, ipcMain, packaged: app.isPackaged }).catch(() => null);
    // Resolve the first render against the pending boot instead of retrying IPC.
    ipcMain.handle('callsheet:info', async () => {
      const handle = await ready;
      return handle && { port: handle.port, url: 'http://127.0.0.1:' + handle.port, token: handle.token };
    });
    callsheetHandle = await ready;
  });

  app.on('window-all-closed', () => { app.quit(); });
  app.on('will-quit', () => {
    client.stop();
    if (callsheetHandle && typeof callsheetHandle.close === 'function') {
      callsheetHandle.close();
    }
  });
}