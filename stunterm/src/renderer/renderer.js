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
newBtn.textContent = '+ New terminal';
sidebar.appendChild(newBtn);

const sidebarList = document.createElement('div');
sidebarList.id = 'sidebar-list';
sidebar.appendChild(sidebarList);

const main = document.createElement('div');
main.id = 'main';

const placeholder = document.createElement('div');
placeholder.className = 'placeholder';
placeholder.textContent = 'Pick a terminal';
main.appendChild(placeholder);

content.appendChild(sidebar);
content.appendChild(main);
document.body.appendChild(topbar);
document.body.appendChild(content);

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

function makePane() {
  if (placeholder.parentNode) placeholder.remove();
  const host = document.createElement('div');
  host.className = 'term-host';
  main.appendChild(host);
  const options = {
    fontFamily: 'Consolas, "Courier New", monospace',
    fontSize: 13,
    scrollback: 5000,
  };
  if (isWindows) options.windowsPty = { backend: 'conpty' };
  const term = new Terminal(options);
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(host);
  fit.fit();
  attachKeyHandler(term);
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
  sidebarList.textContent = '';
  const projects = Array.isArray(s.projects) ? s.projects : [];
  for (const project of projects) {
    const header = document.createElement('div');
    header.className = 'project';
    header.textContent = project.name;
    sidebarList.appendChild(header);
    for (const terminal of project.terminals) {
      let className = 'row';
      if (!connected) className += ' grey';
      if (terminal.state === 'blocked') className += ' blocked';
      if (terminal.address === selectedAddress) className += ' selected';
      const row = document.createElement('div');
      row.className = className;
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.dataset.address = terminal.address;
      const head = document.createElement('div');
      head.className = 'head';
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = terminal.label;
      head.appendChild(label);
      const stateWord = document.createElement('span');
      stateWord.className = 'state';
      stateWord.textContent = terminal.state;
      head.appendChild(stateWord);
      row.appendChild(head);
      if (terminal.note) {
        const note = document.createElement('div');
        note.className = 'note';
        note.textContent = terminal.note;
        row.appendChild(note);
      }
      row.addEventListener('click', () => { selectTerminal(terminal.address); });
      row.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectTerminal(terminal.address);
        }
      });
      sidebarList.appendChild(row);
    }
  }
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