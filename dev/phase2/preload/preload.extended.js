'use strict';
/*
 * preload.extended.js — Phase 2.9B drag & drop support.
 *
 * This file does NOT modify the protected preload.js. It exposes the EXACT same
 * restricted `api` bridge (identical behavior) and ADDITIONALLY exposes
 * `electron.showFilePath(file)` via Electron's sanctioned webUtils API so the
 * sandboxed renderer can resolve the absolute path of a file the user dragged
 * onto a category drop zone. (Electron >= 32 removed File.path, so webUtils is
 * the supported way to obtain a dropped file's path.)
 *
 * Security: getPathForFile only resolves a path for a File the renderer already
 * holds from a user-initiated drop. It does not grant new filesystem access;
 * reads still happen in the main process only for the chosen/dropped paths.
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  chooseInputs: () => ipcRenderer.invoke('inputs:choose'),
  run: (payload) => ipcRenderer.invoke('calc:run', payload),
  save: () => ipcRenderer.invoke('calc:save'),
  appInfo: () => ipcRenderer.invoke('app:info'),
  checkUpdate: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: (type) => ipcRenderer.invoke('updater:download', { type: type }),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  onUpdateProgress: (cb) => {
    const handler = (_e, p) => { try { cb(p); } catch (_) {} };
    ipcRenderer.on('updater:progress', handler);
    return () => ipcRenderer.removeListener('updater:progress', handler);
  },
  shortageBuild: (payload) => ipcRenderer.invoke('shortage:build', payload),
  shortageSave: () => ipcRenderer.invoke('shortage:save'),
  onProgress: (cb) => {
    const handler = (_e, p) => { try { cb(p); } catch (_) {} };
    ipcRenderer.on('calc:progress', handler);
    return () => ipcRenderer.removeListener('calc:progress', handler);
  }
});

contextBridge.exposeInMainWorld('electron', {
  webUtils: {
    getPathForFile: (file) => {
      try {
        const p = webUtils.getPathForFile(file);
        return p || '';
      } catch (e) {
        return '';
      }
    }
  }
});