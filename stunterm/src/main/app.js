'use strict';

const { app, BrowserWindow, ipcMain, clipboard, dialog, Menu, shell } = require('electron');
const { execFileSync } = require('node:child_process');
const { writeFileSync, statSync } = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');
const { HcClient, hcCommand } = require('./hc.js');
const { applyEvent, buildState, projectRoot, runParams, describe, cleanName } = require('./model.js');
const { menuTemplate } = require('./menu.js');
const { Panes } = require('./panes.js');

const SEND_COALESCE_MS = 100;
const SMOKE_CAPTURE_MS = 2000;
const SMOKE_GIVEUP_MS = 20000;

const rootCache = new Map();

function gitCommonDir(folder) {
  try {
    const out = execFileSync('git', [
      '-C', folder, 'rev-parse', '--path-format=absolute', '--git-common-dir',
    ], { timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const text = out.toString('utf8').trim();
    return text === '' ? null : text;
  } catch (e) {
    return null;
  }
}

function rootOf(folder) {
  if (rootCache.has(folder)) return rootCache.get(folder);
  const result = projectRoot(folder, { home: os.homedir(), gitCommonDir });
  rootCache.set(folder, result);
  return result;
}

let win = null;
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
    const result = await client.call('terminal.run', runParams(picked.filePaths[0]));
    const address = result && typeof result.address === 'string' ? result.address : '';
    if (address === '') return { error: 'terminal.run returned no address' };
    return { address };
  } catch (e) {
    return { error: e && e.message ? e.message : String(e) };
  }
});

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 760,
    title: 'Stunterm',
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

  app.whenReady().then(() => {
    if (smokePath !== '') {
      smokeDeadline = setTimeout(() => app.exit(1), SMOKE_GIVEUP_MS);
    }
    createWindow();
    client.start();
  });

  app.on('window-all-closed', () => { app.quit(); });
  app.on('will-quit', () => { client.stop(); });
}