'use strict';

const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');
const { HcClient, hcCommand } = require('./hc.js');
const { applyEvent, buildState, projectRoot } = require('./model.js');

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
let smokeArmed = false;
let smokeDeadline = null;

const client = new HcClient({ command: hcCommand(process.env, process.platform) });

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
  if (smokePath === '' || smokeArmed) return;
  if (!Array.isArray(state.projects) || state.projects.length === 0) return;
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
}

function emitState() {
  sendTimer = null;
  const state = currentState();
  maybeSmoke(state);
  if (win && !win.isDestroyed()) win.webContents.send('state', state);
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