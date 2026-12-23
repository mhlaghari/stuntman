'use strict';

window.CS_BOOT_MANUAL = true;

const platform = String(navigator.platform || '');
const isWindows = platform.startsWith('Win');
const isMac = platform.startsWith('Mac');

const topbar = document.createElement('div');
topbar.id = 'topbar';
topbar.hidden = true;

const content = document.createElement('div');
content.id = 'content';

const sidebar = document.createElement('div');
sidebar.id = 'sidebar';

const newBtn = document.createElement('button');
newBtn.id = 'new-terminal';
newBtn.type = 'button';
newBtn.textContent = '+';
newBtn.title = 'New terminal';
newBtn.setAttribute('aria-label', 'New terminal');

const sidebarHead = document.createElement('div');
sidebarHead.id = 'sidebar-head';
const sidebarTitle = document.createElement('span');
sidebarTitle.textContent = 'Terminals';
sidebarHead.append(sidebarTitle, newBtn);
sidebar.appendChild(sidebarHead);

const sidebarList = document.createElement('div');
sidebarList.id = 'sidebar-list';
sidebar.appendChild(sidebarList);

const main = document.createElement('div');
main.id = 'main';

function makeSvgIcon(items) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of items) {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
  }
  return svg;
}

const rail = document.createElement('div');
rail.id = 'rail';
const railCallsheet = document.createElement('button');
railCallsheet.type = 'button';
railCallsheet.className = 'rail-item';
railCallsheet.dataset.rail = 'callsheet';
railCallsheet.title = 'Callsheet';
railCallsheet.setAttribute('aria-label', 'Callsheet');
railCallsheet.dataset.label = 'Agents';
railCallsheet.appendChild(makeSvgIcon([
  ['path', { d: 'M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5z' }],
  ['path', { d: 'M9 10.5h7M9 14h4' }],
]));
const railBadge = document.createElement('span');
railBadge.className = 'rail-badge';
railBadge.hidden = true;
railCallsheet.appendChild(railBadge);
const railMark = document.createElement('button');
railMark.type = 'button';
railMark.className = 'rail-item';
railMark.dataset.rail = 'terminals';
railMark.title = 'Terminals';
railMark.setAttribute('aria-label', 'Terminals');
railMark.dataset.label = 'Terminals';
railMark.appendChild(makeSvgIcon([
  ['rect', { x: '2', y: '4', width: '20', height: '16', rx: '2' }],
  ['path', { d: 'M6 10l4 3-4 3' }],
  ['path', { d: 'M12 16h5' }],
]));
const railBrowser = document.createElement('button');
railBrowser.type = 'button';
railBrowser.className = 'rail-item';
railBrowser.dataset.rail = 'browser';
railBrowser.title = 'Split Browser';
railBrowser.setAttribute('aria-label', 'Split Browser');
railBrowser.dataset.label = 'Browser';
railBrowser.appendChild(makeSvgIcon([
  ['circle', { cx: '12', cy: '12', r: '9' }],
  ['path', { d: 'M3.6 9h16.8' }],
  ['path', { d: 'M3.6 15h16.8' }],
  ['path', { d: 'M12 3a14 14 0 0 1 0 18' }],
  ['path', { d: 'M12 3a14 14 0 0 0 0 18' }],
]));
rail.append(railCallsheet, railMark, railBrowser);

const paneHead = document.createElement('div');
paneHead.id = 'pane-head';
paneHead.hidden = true;
const paneTab = document.createElement('span');
paneTab.id = 'pane-tab';
const paneFolder = document.createElement('span');
paneFolder.id = 'pane-folder';
paneHead.append(paneTab, paneFolder);
main.appendChild(paneHead);

const statusBar = document.createElement('div');
statusBar.id = 'statusbar';

const placeholder = document.createElement('div');
placeholder.className = 'placeholder';
placeholder.textContent = 'Pick a terminal';
main.appendChild(placeholder);

const callsheetPane = document.createElement('div');
callsheetPane.id = 'callsheet-pane';
callsheetPane.hidden = true;
const callsheetStatus = document.createElement('div');
callsheetStatus.id = 'callsheet-status';
callsheetStatus.hidden = true;

const csAppRoot = document.createElement('div');
csAppRoot.id = 'app';
const csTopEl = document.createElement('header');
csTopEl.id = 'cs-top';
const csMainEl = document.createElement('main');
csMainEl.id = 'cs-main';
const csComposerEl = document.createElement('footer');
csComposerEl.id = 'cs-composer';
csComposerEl.hidden = true;
const csSendForm = document.createElement('form');
csSendForm.id = 'cs-send-form';
csSendForm.setAttribute('data-action', 'send');
const csSendInput = document.createElement('textarea');
csSendInput.id = 'cs-send-input';
csSendInput.name = 'text';
csSendInput.rows = 1;
csSendInput.placeholder = 'Reply to agent...';
csSendInput.setAttribute('aria-label', 'Reply');
const csSendBtn = document.createElement('button');
csSendBtn.type = 'submit';
csSendBtn.className = 'btn btn-primary';
csSendBtn.setAttribute('data-action', 'send-btn');
csSendBtn.textContent = 'Send';
csSendForm.append(csSendInput, csSendBtn);
const csSendRo = document.createElement('div');
csSendRo.id = 'cs-send-ro';
csSendRo.className = 'composer-ro';
csSendRo.hidden = true;
csComposerEl.append(csSendForm, csSendRo);
const csPaletteEl = document.createElement('div');
csPaletteEl.id = 'cs-palette';
csPaletteEl.className = 'palette-backdrop';
csPaletteEl.hidden = true;
const csTabbarEl = document.createElement('nav');
csTabbarEl.id = 'cs-tabbar';
csTabbarEl.className = 'm-tabbar';
csTabbarEl.setAttribute('aria-label', 'Mobile tabs');
csTabbarEl.hidden = true;
csAppRoot.append(csTopEl, csMainEl, csComposerEl, csPaletteEl, csTabbarEl);
callsheetPane.append(callsheetStatus, csAppRoot);

const browserSplit = document.createElement('div');
browserSplit.id = 'browser-split';
browserSplit.hidden = true;
const browserBar = document.createElement('div');
browserBar.id = 'browser-bar';
const mkBtn = (label, cls) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls || 'browser-btn';
  b.textContent = label;
  return b;
};
const browserBackBtn = mkBtn('\u2190');
browserBackBtn.title = 'Back';
const browserFwdBtn = mkBtn('\u2192');
browserFwdBtn.title = 'Forward';
const browserReloadBtn = mkBtn('\u21BB');
browserReloadBtn.title = 'Reload';
const browserUrlInput = document.createElement('input');
browserUrlInput.id = 'browser-url';
browserUrlInput.type = 'text';
browserUrlInput.placeholder = 'Enter URL (e.g. http://127.0.0.1:4600)';
const browserPickBtn = mkBtn('Pick');
browserPickBtn.title = 'Pick element';
const browserShotBtn = mkBtn('Shot');
browserShotBtn.title = 'Take screenshot';
const browserRecBtn = mkBtn('Record');
browserRecBtn.title = 'Record clip';
const browserDevBtn = mkBtn('DevTools');
browserDevBtn.title = 'Toggle DevTools';
const browserErrorsPill = document.createElement('span');
browserErrorsPill.id = 'browser-errors';
browserErrorsPill.textContent = '0 errors';
const browserPickedPill = document.createElement('span');
browserPickedPill.id = 'browser-picked';
browserPickedPill.hidden = true;
browserBar.append(
  browserBackBtn, browserFwdBtn, browserReloadBtn, browserUrlInput,
  browserPickBtn, browserShotBtn, browserRecBtn, browserDevBtn,
  browserErrorsPill, browserPickedPill
);
const browserSlot = document.createElement('div');
browserSlot.id = 'browser-slot';
browserSplit.append(browserBar, browserSlot);

document.body.classList.toggle('mac', isMac);
content.append(rail, sidebar, main, callsheetPane, browserSplit);
document.body.append(topbar, content, statusBar);

let lastState = null;
let selectedAddress = null;
let pendingSelectAddress = null; // set by a new terminal, selected once it shows up in a state
let pane = null; // { term, fit, host }
let paneId = null; // id from main; null until the attach reply arrives
let attachSerial = 0;
const pendingData = new Map(); // id -> [Uint8Array], for data that beats the id reply
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

function writeData(id, data) {
  if (paneId !== id || !pane) return;
  pane.term.write(data, () => { window.stunterm.ack(id, data.length); });
}

function bufferData(id, data) {
  let list = pendingData.get(id);
  if (!list) {
    list = [];
    pendingData.set(id, list);
  }
  list.push(data);
  let size = 0;
  for (const b of list) size += b.length;
  while (size > MAX_BUFFERED_BYTES && list.length > 1) {
    size -= list[0].length;
    list.shift();
  }
}

window.stunterm.onData((id, data) => {
  if (paneId === id) writeData(id, data);
  else bufferData(id, data);
});

window.stunterm.onClosed((id, text) => {
  if (paneId !== id || !pane) return;
  pane.term.write('\r\n[closed: ' + text + ']\r\n');
  paneId = null;
});

function attachKeyHandler(term) {
  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== 'keydown') return true;
    const mod = isMac ? ev.metaKey : ev.ctrlKey;
    if (!mod || ev.altKey) return true;
    const key = String(ev.key || '').toLowerCase();
    if (key === 'c' && !ev.shiftKey) {
      // With a selection: copy and swallow. Without: pass through (SIGINT).
      if (term.hasSelection()) {
        window.stunterm.copy(term.getSelection());
        term.clearSelection();
        return false;
      }
      return true;
    }
    if (key === 'v') {
      ev.preventDefault();
      window.stunterm.paste().then((text) => {
        if (typeof text === 'string' && text !== '' && pane) pane.term.paste(text);
      });
      return false;
    }
    return true;
  });
}

// "Laghari Labs Arcade (Parchment)" terminal colours.
const TERM_THEME = {
  background: '#1E4FB5', foreground: '#F2EBDA', cursor: '#FFD23F', cursorAccent: '#0E0E12',
  selectionBackground: '#FFD23F66', selectionInactiveBackground: '#FFD23F33',
  scrollbarSliderBackground: '#F2EBDA4D', scrollbarSliderHoverBackground: '#F2EBDA80',
  scrollbarSliderActiveBackground: '#FFD23F',
  black: '#0B2657', red: '#FFB3A3', green: '#6FE7C4', yellow: '#FFD23F',
  blue: '#A9CBFF', magenta: '#D3C2FF', cyan: '#8FE9F7', white: '#E8DFC6',
  brightBlack: '#9FB4E0', brightRed: '#FFCFC4', brightGreen: '#A3F2DA', brightYellow: '#FFE38A',
  brightBlue: '#CDE0FF', brightMagenta: '#E5DBFF', brightCyan: '#BDF3FB', brightWhite: '#FFFFFF',
};

function makePane() {
  if (placeholder.parentNode) placeholder.remove();
  const host = document.createElement('div');
  host.className = 'term-host';
  main.appendChild(host);
  const options = {
    fontFamily: '"Cascadia Mono", Consolas, "Courier New", monospace',
    fontSize: 14,
    scrollback: 10000,
    cursorBlink: true,
    theme: TERM_THEME,
  };
  if (isWindows) options.windowsPty = { backend: 'conpty' };
  const term = new Terminal(options);
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(host);
  // A click in the padding around the screen should still focus the terminal.
  host.addEventListener('mouseup', () => term.focus());
  fit.fit();
  attachKeyHandler(term);
  // Right-click as in Windows Terminal: copy a selection, otherwise paste.
  host.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    if (term.hasSelection()) {
      window.stunterm.copy(term.getSelection());
      term.clearSelection();
      return;
    }
    window.stunterm.paste().then((text) => {
      if (typeof text === 'string' && text !== '' && pane && pane.term === term) term.paste(text);
    });
  });
  term.onData((data) => {
    if (paneId !== null) window.stunterm.input(paneId, data);
  });
  term.onBinary((data) => {
    if (paneId !== null) window.stunterm.binary(paneId, data);
  });
  return { term, fit, host };
}

function markRows() {
  for (const row of sidebar.querySelectorAll('.row')) {
    row.classList.toggle('selected', row.dataset.address === selectedAddress);
  }
}

function selectTerminal(address) {
  if (address === selectedAddress && paneId !== null) return;
  selectedAddress = address;
  if (pane) {
    if (paneId !== null) window.stunterm.detach(paneId);
    pane.term.dispose();
    pane.host.remove();
    pane = null;
    paneId = null;
  }
  pendingData.clear();
  const serial = ++attachSerial;
  pane = makePane();
  markRows();
  if (lastState) {
    renderChrome(lastState, Boolean(lastState.connected));
    pane.fit.fit();
  }
  window.stunterm.attach(address, pane.term.cols, pane.term.rows).then((res) => {
    if (serial !== attachSerial) return; // a newer click owns the pane now
    if (!res || res.superseded) return;
    if (res.error) {
      pane.term.write('\r\n[error: ' + res.error + ']\r\n');
      return;
    }
    paneId = res.id;
    const buffered = pendingData.get(res.id);
    if (buffered) {
      pendingData.delete(res.id);
      for (const b of buffered) writeData(res.id, b);
    }
    window.stunterm.resize(res.id, pane.term.cols, pane.term.rows);
    pane.term.focus();
  }).catch(() => { /* the reply never comes; the pane shows nothing */ });
}

function stateHasAddress(state, address) {
  const projects = Array.isArray(state.projects) ? state.projects : [];
  for (const project of projects) {
    if (!Array.isArray(project.terminals)) continue;
    for (const terminal of project.terminals) {
      if (terminal.address === address) return true;
    }
  }
  return false;
}

const rowByAddress = new Map();
const headerById = new Map();

// Highlight colours, shared with style.css (hl-<color> classes).
const HL_COLORS = new Set(['red', 'yellow', 'green', 'blue', 'purple']);
const TAB_BORDER = {
  red: '#FF4D2E',
  yellow: '#FFD23F',
  green: '#2FBF8F',
  blue: '#1E4FB5',
  purple: '#7C5CD6',
};

let renaming = null; // { address, input, cancel } while an inline rename is open

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function makeRow(address) {
  const row = document.createElement('div');
  row.tabIndex = 0;
  row.setAttribute('role', 'button');
  row.dataset.address = address;
  const head = document.createElement('div');
  head.className = 'head';
  const label = document.createElement('span');
  label.className = 'label';
  const stateWord = document.createElement('span');
  stateWord.className = 'state';
  head.append(label, stateWord);
  const note = document.createElement('div');
  note.className = 'note';
  row.append(head, note);
  // While this row is being renamed, the input lives inside it: its events
  // must not reach the row's own handlers.
  row.addEventListener('click', (ev) => {
    if (renaming && renaming.address === address) return;
    selectTerminal(address);
  });
  row.addEventListener('keydown', (ev) => {
    if (renaming && renaming.address === address) return;
    if (ev.key === 'F2') {
      ev.preventDefault();
      startRename(address);
      return;
    }
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      selectTerminal(address);
    }
  });
  row.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    window.stunterm.rowMenu(address);
  });
  return { row, head, label, stateWord, note };
}

// Inline rename: an <input> replaces the label. Enter or blur saves,
// Escape cancels (and the blur that follows must not save).
function startRename(address) {
  if (renaming) {
    if (renaming.address === address) {
      renaming.input.focus();
      return;
    }
    renaming.finish(true); // leaving the old input is like blurring it
  }
  const parts = rowByAddress.get(address);
  if (!parts) return;
  const input = document.createElement('input');
  input.className = 'rename-input';
  input.value = parts.label.textContent;
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    renaming = null;
    const text = input.value;
    parts.label.hidden = false;
    input.remove();
    if (save) window.stunterm.rename(address, text);
  };
  const cancel = () => {
    if (done) return;
    done = true; // the blur that follows this must not save
    renaming = null;
    parts.label.hidden = false;
    input.remove();
  };
  input.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') {
      ev.preventDefault();
      finish(true);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      cancel();
    }
  });
  input.addEventListener('blur', () => { if (!done) finish(true); });
  parts.head.insertBefore(input, parts.label);
  parts.label.hidden = true;
  renaming = { address, input, cancel, finish };
  input.focus();
  input.select();
}

// Keeps every existing element and only changes what differs, so an update that
// arrives between mouse down and mouse up cannot swallow the click.
function renderList(s, connected) {
  const wanted = [];
  const seenRows = new Set();
  const seenHeaders = new Set();
  const projects = Array.isArray(s.projects) ? s.projects : [];
  for (const project of projects) {
    let header = headerById.get(project.id);
    if (!header) {
      header = document.createElement('div');
      header.className = 'project';
      headerById.set(project.id, header);
    }
    setText(header, project.name);
    seenHeaders.add(project.id);
    wanted.push(header);
    for (const terminal of project.terminals) {
      let parts = rowByAddress.get(terminal.address);
      if (!parts) {
        parts = makeRow(terminal.address);
        rowByAddress.set(terminal.address, parts);
      }
      let className = 'row';
      if (!connected) className += ' grey';
      if (terminal.state === 'blocked') className += ' blocked';
      if (terminal.color && HL_COLORS.has(terminal.color)) className += ' hl-' + terminal.color;
      if (terminal.address === selectedAddress) className += ' selected';
      if (parts.row.className !== className) parts.row.className = className;
      setText(parts.label, terminal.label);
      setText(parts.stateWord, terminal.state);
      setText(parts.note, terminal.note || '');
      parts.note.hidden = !terminal.note;
      parts.row.title = terminal.folder || '';
      seenRows.add(terminal.address);
      wanted.push(parts.row);
    }
  }
  wanted.forEach((el, i) => {
    if (sidebarList.children[i] !== el) sidebarList.insertBefore(el, sidebarList.children[i] || null);
  });
  while (sidebarList.children.length > wanted.length) sidebarList.lastChild.remove();
  for (const address of rowByAddress.keys()) {
    if (seenRows.has(address)) continue;
    // The row (and any rename input inside it) is gone with the terminal.
    if (renaming && renaming.address === address) renaming = null;
    rowByAddress.delete(address);
  }
  for (const id of headerById.keys()) if (!seenHeaders.has(id)) headerById.delete(id);
}

// The tab above the pane and the status bar.
function renderChrome(s, connected) {
  let selected = null;
  let count = 0;
  for (const project of Array.isArray(s.projects) ? s.projects : []) {
    for (const terminal of project.terminals) {
      count += 1;
      if (terminal.address === selectedAddress) selected = terminal;
    }
  }
  paneHead.hidden = selected === null;
  if (selected) {
    setText(paneTab, selected.label);
    setText(paneFolder, selected.folder || '');
    paneTab.style.borderTopColor = selected.color && TAB_BORDER[selected.color]
      ? TAB_BORDER[selected.color]
      : '';
  }
  setText(statusBar, (connected ? 'herdr connected' : 'herdr disconnected') + '  \u00b7  ' + count + ' terminals');
}

function render(state) {
  const s = state || {};
  lastState = s;
  const connected = Boolean(s.connected);
  if (connected) {
    topbar.hidden = true;
    topbar.textContent = '';
  } else {
    topbar.hidden = false;
    topbar.textContent = 'herdr is not connected: ' + (s.error || '');
  }
  renderList(s, connected);
  renderChrome(s, connected);
  // The 'created' event can arrive after the newTerminal reply; attach needs
  // the address in the terminals Map, so select only once it shows up here.
  if (pendingSelectAddress !== null && stateHasAddress(s, pendingSelectAddress)) {
    const address = pendingSelectAddress;
    pendingSelectAddress = null;
    selectTerminal(address);
  }
}

let callsheetVisible = false;
let browserVisible = false;
let browserStarted = false;
let browserRecording = false;
let browserLoadError = null;
let lastBrowserUrl = '';
let callsheetInfoCache = null;
let csApp = null;
let csMountPromise = null;

function getBrowserRect() {
  const r = browserSlot.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.top), width: Math.max(0, Math.round(r.width)), height: Math.max(0, Math.round(r.height)) };
}

function syncBrowserBounds() {
  if (!window.stunterm.browserBounds) return;
  const boardEl = document.getElementById('board');
  const boardOpen = Boolean(boardEl && !boardEl.hidden);
  if (browserVisible && !browserSplit.hidden && !boardOpen && browserStarted && !browserLoadError) {
    window.stunterm.browserBounds(getBrowserRect()).catch(() => {});
  } else if (browserStarted) {
    window.stunterm.browserBounds({ x: 0, y: 0, width: 0, height: 0 }).catch(() => {});
  }
}

function collectDetectedPorts() {
  const ports = new Set();
  if (csApp && typeof csApp.getState === 'function') {
    const st = csApp.getState() || {};
    for (const p of Array.isArray(st.ports) ? st.ports : []) {
      const n = Number(p);
      if (Number.isInteger(n) && n > 0 && n <= 65535) ports.add(n);
    }
    for (const s of Array.isArray(st.sessions) ? st.sessions : []) {
      for (const p of Array.isArray(s && s.ports) ? s.ports : []) {
        const n = Number(p);
        if (Number.isInteger(n) && n > 0 && n <= 65535) ports.add(n);
      }
    }
  }
  const csPort = callsheetInfoCache && callsheetInfoCache.port ? Number(callsheetInfoCache.port) : 4600;
  ports.delete(csPort);
  return { csPort, devPorts: Array.from(ports).sort((a, b) => a - b) };
}

function renderBrowserSlot() {
  browserSlot.textContent = '';
  if (browserLoadError) {
    const errUrl = browserLoadError.url || lastBrowserUrl || browserUrlInput.value || 'page';
    const card = document.createElement('div');
    card.className = 'browser-card browser-card-error';
    const title = document.createElement('h3');
    title.className = 'browser-card-title';
    title.textContent = 'Could not connect to ' + errUrl;
    const desc = document.createElement('p');
    desc.className = 'browser-card-desc';
    desc.textContent = browserLoadError.description || 'Connection refused or page failed to load.';
    const actions = document.createElement('div');
    actions.className = 'browser-card-actions';
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'browser-btn';
    retryBtn.textContent = 'Retry';
    retryBtn.addEventListener('click', () => openBrowserUrl(errUrl));
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'browser-btn';
    resetBtn.textContent = 'Launchpad';
    resetBtn.addEventListener('click', () => {
      browserLoadError = null;
      browserStarted = false;
      if (window.stunterm.browserAction) window.stunterm.browserAction('close').catch(() => {});
      renderBrowserSlot();
    });
    actions.append(retryBtn, resetBtn);
    card.append(title, desc, actions);
    browserSlot.appendChild(card);
    return;
  }
  if (browserStarted) return;
  const card = document.createElement('div');
  card.className = 'browser-card';
  const title = document.createElement('h3');
  title.className = 'browser-card-title';
  title.textContent = 'Split Browser';
  const desc = document.createElement('p');
  desc.className = 'browser-card-desc';
  desc.textContent = 'Enter a URL above or click a port pill from any session';
  const portsWrap = document.createElement('div');
  portsWrap.className = 'browser-card-ports';
  const { csPort, devPorts } = collectDetectedPorts();
  const csBtn = document.createElement('button');
  csBtn.type = 'button';
  csBtn.className = 'browser-btn';
  csBtn.textContent = 'Callsheet (:' + csPort + ')';
  csBtn.addEventListener('click', () => openBrowserUrl('http://127.0.0.1:' + csPort));
  portsWrap.appendChild(csBtn);
  for (const port of devPorts) {
    const pBtn = document.createElement('button');
    pBtn.type = 'button';
    pBtn.className = 'browser-btn';
    pBtn.textContent = ':' + port;
    pBtn.addEventListener('click', () => openBrowserUrl('http://127.0.0.1:' + port));
    portsWrap.appendChild(pBtn);
  }
  card.append(title, desc, portsWrap);
  browserSlot.appendChild(card);
}

function syncCallsheetChrome() {
  if (!csApp || typeof csApp.getState !== 'function') return;
  const st = csApp.getState();
  const needsCount = st.sessions.filter((s) => s.state === 'needs_you').length;
  railBadge.hidden = needsCount === 0;
  setText(railBadge, String(needsCount));
  if (browserVisible && !browserStarted && !browserLoadError) renderBrowserSlot();
}

function refitTerminalPane() {
  if (!pane) return;
  pane.fit.fit();
  if (paneId !== null) window.stunterm.resize(paneId, pane.term.cols, pane.term.rows);
}

async function fetchCallsheetInfoWithRetry(retries = 20, delayMs = 150) {
  if (callsheetInfoCache && callsheetInfoCache.url) return callsheetInfoCache;
  if (!window.stunterm || typeof window.stunterm.callsheetInfo !== 'function') return null;
  for (let i = 0; i <= retries; i++) {
    try {
      const info = await window.stunterm.callsheetInfo();
      if (info) callsheetInfoCache = info;
      return info;
    } catch (err) {
      const msg = String((err && err.message) || err || '');
      if (i < retries && msg.includes('No handler registered')) {
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    }
  }
  return null;
}

function ensureCallsheetMounted(prefetchedInfo) {
  if (csApp) {
    callsheetStatus.hidden = true;
    csAppRoot.hidden = false;
    csApp.setActive(true);
    return Promise.resolve(csApp);
  }
  if (csMountPromise) return csMountPromise;
  csMountPromise = (prefetchedInfo ? Promise.resolve(prefetchedInfo) : fetchCallsheetInfoWithRetry(4, 150))
    .then((info) => {
      csMountPromise = null;
      if (!info || !info.url || !window.CSApp || !window.CSApi || !window.CSView) {
        callsheetStatus.hidden = false;
        csAppRoot.hidden = true;
        setText(callsheetStatus, 'Callsheet server unavailable');
        return null;
      }
      callsheetInfoCache = info;
      callsheetStatus.hidden = true;
      csAppRoot.hidden = false;
      let api;
      if (window.stunterm && typeof window.stunterm.callsheetFetch === 'function') {
        const fetchFn = async (url, init) => {
          const raw = String(url || '');
          const reqPath = raw.startsWith(info.url) ? raw.slice(info.url.length) : raw;
          const r = await window.stunterm.callsheetFetch(reqPath, {
            method: init && init.method,
            body: init && init.body,
          });
          return {
            ok: Boolean(r && r.ok),
            status: (r && r.status) || 503,
            async json() { return JSON.parse((r && r.text) || 'null'); },
            async text() { return (r && r.text) || ''; },
          };
        };
        api = window.CSApi.createApi({
          fetchFn,
          base: info.url,
          token: info.token || '',
          pollOnly: true,
        });
        if (window.stunterm.watchCallsheet) api.subscribe = window.stunterm.watchCallsheet;
      } else {
        api = window.CSApi.createApi({
          fetchFn: window.fetch.bind(window),
          base: info.url,
          token: info.token || '',
          pollOnly: false,
        });
      }
      csApp = window.CSApp.start({
        onResume(id) {
          railMark.click();
          const address = id.split('~').slice(2).join('~');
          if (lastState && stateHasAddress(lastState, address)) selectTerminal(address);
          else pendingSelectAddress = address;
        },
        onPaint: () => syncCallsheetChrome(),
        document,
        windowObj: window,
        api,
        view: window.CSView,
        EventSourceCtor: window.EventSource,
      });
      if (callsheetVisible) csApp.refresh();
      else csApp.setActive(false);
      syncCallsheetChrome();
      return csApp;
    })
    .catch(() => {
      csMountPromise = null;
      callsheetStatus.hidden = false;
      csAppRoot.hidden = true;
      setText(callsheetStatus, 'Callsheet server unavailable');
      return null;
    });
  return csMountPromise;
}

function hideCallsheet() {
  if (!callsheetVisible) return;
  callsheetVisible = false;
  if (csApp) csApp.setActive(false);
  callsheetPane.hidden = true;
  railCallsheet.classList.remove('rail-active');
}

function showCallsheet(prefetchedInfo) {
  const boardEl = document.getElementById('board');
  if (boardEl && !boardEl.hidden) railMark.click();
  if (!callsheetVisible) {
    callsheetVisible = true;
    sidebar.style.display = 'none';
    main.style.display = 'none';
    browserSplit.hidden = !browserVisible;
    callsheetPane.hidden = false;
    railMark.classList.remove('rail-active');
    railCallsheet.classList.add('rail-active');
    requestAnimationFrame(syncBrowserBounds);
  }
  ensureCallsheetMounted(prefetchedInfo);
}

function openBrowserUrl(rawUrl) {
  const u = String(rawUrl || '').trim();
  if (!u || !window.stunterm.openBrowser) return;
  const full = /^https?:\/\/|^file:\/\//i.test(u) ? u : 'http://' + u;
  browserUrlInput.value = full;
  lastBrowserUrl = full;
  browserLoadError = null;
  browserStarted = true;
  if (!browserVisible) {
    browserVisible = true;
    browserSplit.hidden = false;
    content.classList.add('has-browser');
    railBrowser.classList.add('rail-active');
  }
  renderBrowserSlot();
  syncBrowserBounds();
  window.stunterm.openBrowser(full, getBrowserRect()).then((s) => {
    if (s && s.loadError) {
      browserLoadError = s.loadError;
      syncBrowserBounds();
      renderBrowserSlot();
    } else {
      browserLoadError = null;
      renderBrowserSlot();
      requestAnimationFrame(syncBrowserBounds);
    }
  }).catch((err) => {
    browserLoadError = { url: full, description: String((err && err.message) || err || 'Connection refused') };
    syncBrowserBounds();
    renderBrowserSlot();
  });
}

function toggleBrowser() {
  const boardEl = document.getElementById('board');
  if (boardEl && !boardEl.hidden) railMark.click();
  browserVisible = !browserVisible;
  browserSplit.hidden = !browserVisible;
  content.classList.toggle('has-browser', browserVisible);
  railBrowser.classList.toggle('rail-active', browserVisible);
  renderBrowserSlot();
  refitTerminalPane();
  requestAnimationFrame(syncBrowserBounds);
}

railCallsheet.addEventListener('click', () => showCallsheet());
railBrowser.addEventListener('click', toggleBrowser);
rail.addEventListener('click', (ev) => {
  const item = ev.target && ev.target.closest ? ev.target.closest('.rail-item') : null;
  if (!item || item === railCallsheet || item === railBrowser) return;
  hideCallsheet();
  if (item === railMark) {
    sidebar.style.display = '';
    main.style.display = '';
    browserSplit.hidden = !browserVisible;
    railMark.classList.add('rail-active');
    refitTerminalPane();
    requestAnimationFrame(syncBrowserBounds);
  } else {
    browserSplit.hidden = true;
    syncBrowserBounds();
  }
});

browserBackBtn.addEventListener('click', () => window.stunterm.browserAction && window.stunterm.browserAction('back'));
browserFwdBtn.addEventListener('click', () => window.stunterm.browserAction && window.stunterm.browserAction('forward'));
browserReloadBtn.addEventListener('click', () => {
  browserLoadError = null;
  renderBrowserSlot();
  syncBrowserBounds();
  if (window.stunterm.browserAction) window.stunterm.browserAction('reload');
});
browserDevBtn.addEventListener('click', () => window.stunterm.browserAction && window.stunterm.browserAction('devtools'));
browserUrlInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') { ev.preventDefault(); openBrowserUrl(browserUrlInput.value); }
});
browserPickBtn.addEventListener('click', () => {
  if (window.stunterm.browserGrab) window.stunterm.browserGrab().catch(() => {});
});
browserShotBtn.addEventListener('click', () => {
  if (window.stunterm.browserShot) window.stunterm.browserShot().catch(() => {});
});
browserRecBtn.addEventListener('click', () => {
  if (!window.stunterm.browserRecord) return;
  const next = browserRecording ? 'stop' : 'start';
  window.stunterm.browserRecord(next).then(() => {
    browserRecording = !browserRecording;
    browserRecBtn.textContent = browserRecording ? 'Stop' : 'Record';
    browserRecBtn.classList.toggle('recording', browserRecording);
  }).catch(() => {});
});

if (window.stunterm.onBrowserState) {
  window.stunterm.onBrowserState((s) => {
    if (!s) return;
    if (s.url) lastBrowserUrl = s.url;
    if (s.url && document.activeElement !== browserUrlInput) browserUrlInput.value = s.url;
    const count = Number(s.errorCount || 0);
    setText(browserErrorsPill, count + (count === 1 ? ' error' : ' errors'));
    browserErrorsPill.classList.toggle('has-errors', count > 0);
    browserLoadError = s.loadError || null;
    if (s.open) {
      browserStarted = true;
      if (!browserVisible) {
        const boardEl = document.getElementById('board');
        if (boardEl && !boardEl.hidden) railMark.click();
        browserVisible = true;
        browserSplit.hidden = false;
        content.classList.add('has-browser');
        railBrowser.classList.add('rail-active');
      }
    } else {
      browserStarted = false;
    }
    renderBrowserSlot();
    requestAnimationFrame(syncBrowserBounds);
  });
}

window.addEventListener('DOMContentLoaded', () => {
  const issuesItem = Array.from(rail.querySelectorAll('.rail-item')).find((el) => el.title === 'Issues');
  if (issuesItem) {
    issuesItem.textContent = '';
    issuesItem.dataset.rail = 'issues';
    issuesItem.dataset.label = 'Issues';
    issuesItem.setAttribute('aria-label', 'Issues');
    issuesItem.appendChild(makeSvgIcon([
      ['rect', { x: '3', y: '4', width: '4.5', height: '14', rx: '1' }],
      ['rect', { x: '9.75', y: '4', width: '4.5', height: '9', rx: '1' }],
      ['rect', { x: '16.5', y: '4', width: '4.5', height: '16', rx: '1' }],
    ]));
    rail.replaceChildren(railCallsheet, railMark, issuesItem, railBrowser);
  } else {
    rail.replaceChildren(railCallsheet, railMark, railBrowser);
  }

  renderBrowserSlot();

  fetchCallsheetInfoWithRetry(20, 150).then((info) => {
    if (info && info.url && !info.smoke) {
      renderBrowserSlot();
      showCallsheet(info);
    }
  }).catch(() => {
    // Keep Terminals active when Callsheet is unavailable (smoke mode or CALLSHEET=0).
  });
});

if (window.stunterm.onElementPicked) {
  window.stunterm.onElementPicked((payload) => {
    if (!payload || !payload.summary) return;
    browserPickedPill.hidden = false;
    setText(browserPickedPill, payload.summary);
  });
}

window.addEventListener('resize', () => {
  refitTerminalPane();
  syncBrowserBounds();
});

window.addEventListener('focus', () => {
  if (paneId !== null) window.stunterm.focus(paneId, true);
});

window.addEventListener('blur', () => {
  if (paneId !== null) window.stunterm.focus(paneId, false);
});

// Smoke mode: main selects a terminal right after the first state.
window.stunterm.onSelect((address) => {
  if (typeof address !== 'string' || address === '') return;
  selectTerminal(address);
});

window.stunterm.onRename((address) => {
  if (typeof address !== 'string' || address === '') return;
  startRename(address);
});

// Row-menu errors land in the top bar until the next state replaces it.
window.stunterm.onError((message) => {
  topbar.hidden = false;
  topbar.textContent = String(message || '');
});

newBtn.addEventListener('click', () => {
  newBtn.disabled = true;
  const reenable = () => { newBtn.disabled = false; };
  window.stunterm.newTerminal().then((res) => {
    reenable();
    if (res == null) return; // the picker was cancelled
    if (res.error) {
      // Shown until the next state replaces the top bar.
      topbar.hidden = false;
      topbar.textContent = res.error;
      return;
    }
    if (typeof res.address !== 'string' || res.address === '') return;
    // The terminal may already be listed if its 'created' event beat this reply.
    if (lastState && stateHasAddress(lastState, res.address)) selectTerminal(res.address);
    else pendingSelectAddress = res.address;
  }).catch(reenable);
});

window.stunterm.onState(render);