'use strict';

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

const rail = document.createElement('div');
rail.id = 'rail';
const railMark = document.createElement('div');
railMark.className = 'rail-item';
railMark.title = 'Terminals';
railMark.textContent = '>_';
rail.appendChild(railMark);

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

content.append(rail, sidebar, main);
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

window.addEventListener('resize', () => {
  if (!pane) return;
  pane.fit.fit();
  if (paneId !== null) window.stunterm.resize(paneId, pane.term.cols, pane.term.rows);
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