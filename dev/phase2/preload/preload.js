'use strict';
/*
 * preload.js — restricted bridge exposed to the sandboxed renderer.
 * Exposes ONLY: chooseInputs, run, save, onProgress, appInfo.
 * No Node/Electron objects leak to the page (contextIsolation + sandbox).
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  chooseInputs: () => ipcRenderer.invoke('inputs:choose'),
  run: (payload) => ipcRenderer.invoke('calc:run', payload),
  save: () => ipcRenderer.invoke('calc:save'),
  appInfo: () => ipcRenderer.invoke('app:info'),
  checkUpdate: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: (type) => ipcRenderer.invoke('updater:download', { type: type }),
  onProgress: (cb) => {
    const handler = (_e, p) => { try { cb(p); } catch (_) {} };
    ipcRenderer.on('calc:progress', handler);
    return () => ipcRenderer.removeListener('calc:progress', handler);
  }
});