'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('stunterm', {
  onState(callback) {
    ipcRenderer.on('state', (_event, state) => callback(state));
  },
});