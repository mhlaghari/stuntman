'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('stunterm', {
  onState(callback) {
    ipcRenderer.on('state', (_event, state) => callback(state));
  },
  onSelect(callback) {
    ipcRenderer.on('select', (_event, address) => callback(address));
  },
  onData(callback) {
    ipcRenderer.on('data', (_event, id, data) => callback(id, data));
  },
  onClosed(callback) {
    ipcRenderer.on('closed', (_event, id, text) => callback(id, text));
  },
  onRename(callback) {
    ipcRenderer.on('rename', (_event, address) => callback(address));
  },
  onError(callback) {
    ipcRenderer.on('error', (_event, message) => callback(message));
  },
  onIssuesChanged(callback) {
    ipcRenderer.on('issues:changed', (_event) => callback());
  },
  rowMenu(address) {
    ipcRenderer.send('rowMenu', address);
  },
  rename(address, text) {
    return ipcRenderer.invoke('rename', address, text);
  },
  attach(address, cols, rows) {
    return ipcRenderer.invoke('attach', address, cols, rows);
  },
  ack(id, n) {
    ipcRenderer.send('ack', id, n);
  },
  input(id, s) {
    ipcRenderer.send('input', id, s);
  },
  binary(id, s) {
    ipcRenderer.send('binary', id, s);
  },
  resize(id, cols, rows) {
    ipcRenderer.send('resize', id, cols, rows);
  },
  focus(id, gained) {
    ipcRenderer.send('focus', id, gained);
  },
  detach(id) {
    ipcRenderer.send('detach', id);
  },
  copy(text) {
    return ipcRenderer.invoke('copy', text);
  },
  paste() {
    return ipcRenderer.invoke('paste');
  },
  newTerminal() {
    return ipcRenderer.invoke('newTerminal');
  },
  issuesLoad(projectKey) {
    return ipcRenderer.invoke('issues:load', projectKey);
  },
  issuesShow(id) {
    return ipcRenderer.invoke('issues:show', id);
  },
  issuesAdd(fields) {
    return ipcRenderer.invoke('issues:add', fields);
  },
  issuesMove(id, status) {
    return ipcRenderer.invoke('issues:move', id, status);
  },
  issuesEdit(id, fields) {
    return ipcRenderer.invoke('issues:edit', id, fields);
  },
  issuesComment(id, text) {
    return ipcRenderer.invoke('issues:comment', id, text);
  },
  issuesMenu(info) {
    ipcRenderer.send('issues:menu', info);
  },
});