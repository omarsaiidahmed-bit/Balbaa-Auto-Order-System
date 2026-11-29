'use strict';
/*
 * main.js — Electron main process (secure defaults).
 *  - contextIsolation: true, nodeIntegration: false, sandbox: true
 *  - Renderer is a sandboxed page; only the restricted preload bridge is exposed.
 *  - Engine + ExcelJS run HERE (main), same JS realm.
 *  - File reads are limited to paths returned by the native open dialog; writes
 *    go only to the path chosen in the native save dialog.
 *  - Concurrent calculation runs are prevented.
 *  - Single instance lock.
 */

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const pipeline = require('./pipeline.js');

let win = null;
let busy = false;
let lastResult = null; // { buffer, filename, stats }

function createWindow() {
  win = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0f1620',
    show: false,
    webPreferences: {
      // Phase 2.9B: extended preload = identical api bridge + webUtils for
      // drag & drop path resolution. The protected preload.js is unchanged.
      preload: path.join(__dirname, '..', 'preload', 'preload.extended.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: !app.isPackaged
    }
  });
  win.setMenuBarVisibility(false);
  win.removeMenu();
  win.once('ready-to-show', () => { win.show(); console.log('[balbaa] window shown (real desktop window)'); });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // Surface renderer console errors/warnings in the main log (dev diagnostic).
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 2) console.log(`[renderer] ${message} (${sourceId}:${line})`);
  });
  win.on('closed', () => { win = null; });
}

// Global error handling — log diagnostics, show Arabic message, exit on fatal.
function handleFatalError(err, context) {
  const msg = err && err.stack ? err.stack : String(err);
  console.error('[balbaa] FATAL [' + context + ']:', msg);
  if (win && !win.isDestroyed()) {
    const { dialog } = require('electron');
    dialog.showMessageBoxSync(win, {
      type: 'error',
      title: 'خطأ فادح',
      message: 'حدث خطأ غير متوقع في التطبيق.\n\n' + (err && err.message ? err.message : String(err)),
      buttons: ['إغلاق']
    });
  }
  app.exit(1);
}

process.on('uncaughtException', (err) => handleFatalError(err, 'uncaughtException'));
process.on('unhandledRejection', (reason) => handleFatalError(reason, 'unhandledRejection'));

// Single instance lock — only one app window at a time.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    console.log('[balbaa] electron ready; app version', app.getVersion(), '| electron', process.versions.electron);
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

// ---- IPC: choose input files (native dialog) ------------------------------
ipcMain.handle('inputs:choose', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'اختر ملفات تصدير الفرع',
    defaultPath: app.getPath('documents'),
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Excel', extensions: ['xlsx', 'xls', 'xlsm'] }]
  });
  if (res.canceled || !res.filePaths) return [];
  return res.filePaths.map((p) => {
    const name = path.basename(p);
    const slot = pipeline.classify(name);
    return { name, path: p, slot, slotLabel: pipeline.SLOT_LABELS[slot] || '' };
  });
});

// ---- IPC: run the calculation --------------------------------------------
ipcMain.handle('calc:run', async (_evt, payload) => {
  if (busy) throw new Error('هناك عملية حساب جارية بالفعل');
  const files = payload && payload.files;
  const options = (payload && payload.options) || {};
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('لم يتم اختيار ملفات');
  }
  const paths = [];
  const slotByPath = {};
  for (const f of files) {
    if (!f || typeof f.path !== 'string') throw new Error('مسار ملف غير صالح');
    const ext = path.extname(f.path).toLowerCase();
    if (!['.xlsx', '.xls', '.xlsm'].includes(ext)) {
      throw new Error('نوع ملف غير مدعوم: ' + ext);
    }
    if (!fs.existsSync(f.path) || !fs.statSync(f.path).isFile()) {
      throw new Error('الملف غير موجود: ' + f.path);
    }
    paths.push(f.path);
    // Phase 2.9A: honor the category the user assigned in the UI. When absent,
    // the pipeline falls back to the legacy filename classifier.
    if (f && typeof f.slot === 'string' && f.slot) slotByPath[f.path] = f.slot;
  }

  busy = true;
  try {
    const progress = (p) => {
      if (win && !win.isDestroyed()) win.webContents.send('calc:progress', p);
    };
    const result = await pipeline.runPipeline(paths, options, progress, slotByPath);
    lastResult = result;
    return { ok: true, filename: result.filename, stats: result.stats };
  } finally {
    busy = false;
  }
});

// ---- IPC: save the generated workbook (native save dialog) ----------------
ipcMain.handle('calc:save', async () => {
  if (!lastResult) throw new Error('لا يوجد ناتج للحفظ');
  const res = await dialog.showSaveDialog(win, {
    title: 'حفظ ملف النواقص',
    defaultPath: path.join(app.getPath('documents'), lastResult.filename),
    filters: [{ name: 'Excel', extensions: ['xlsx'] }]
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };
  let outPath = res.filePath;
  if (path.extname(outPath).toLowerCase() !== '.xlsx') outPath += '.xlsx';
  fs.writeFileSync(outPath, lastResult.buffer);
  return { ok: true, path: outPath };
});

// Report the real OS/process versions to the renderer for the status bar.
ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  node: process.versions.node,
  platform: process.platform,
  packaged: app.isPackaged
}));

// ---- IPC: check for updates (main-process only; renderer never touches network) ----
const LATEST_JSON_URL = 'https://raw.githubusercontent.com/omarsaiidahmed-bit/Balbaa-Auto-Order-System/main/latest.json';

const GITHUB_HOST = 'github.com';
const GITHUB_REPO_PATH = '/omarsaiidahmed-bit/Balbaa-Auto-Order-System';
const RELEASE_DOWNLOAD_PREFIX = GITHUB_REPO_PATH + '/releases/download/';

let validatedUrls = { setup: null, portable: null };
let validatedVersion = null;

function isValidGithubReleaseDownloadUrl(url, expectedVersion, type) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    if (u.hostname !== GITHUB_HOST) return false;
    if (u.port) return false;
    if (u.search) return false;
    if (u.hash) return false;
    
    const expectedPrefix = RELEASE_DOWNLOAD_PREFIX + 'v' + expectedVersion + '/';
    if (!u.pathname.startsWith(expectedPrefix)) return false;
    
    const filename = u.pathname.slice(expectedPrefix.length);
    if (!filename) return false;
    
    const expectedFilename = type === 'setup'
      ? 'Balbaa-Auto-Order-System-' + expectedVersion + '-setup.exe'
      : 'Balbaa-Auto-Order-System-' + expectedVersion + '-portable.exe';
    
    return filename === expectedFilename;
  } catch (e) {
    return false;
  }
}

function parseSemver(v) {
  const m = String(v).match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  const prerelease = m[4] || null;
  if (prerelease) {
    const parts = prerelease.split('.');
    for (const part of parts) {
      if (/^\d+$/.test(part) && part.length > 1 && part.startsWith('0')) {
        return null;
      }
    }
  }
  return { major, minor, patch, prerelease };
}

function compareSemverStrict(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] > pb[key]) return 1;
    if (pa[key] < pb[key]) return -1;
  }
  if (pa.prerelease === null && pb.prerelease !== null) return 1;
  if (pa.prerelease !== null && pb.prerelease === null) return -1;
  if (pa.prerelease && pb.prerelease) {
    const aa = pa.prerelease.split('.');
    const bb = pb.prerelease.split('.');
    const n = Math.max(aa.length, bb.length);
    for (let i = 0; i < n; i++) {
      const x = aa[i] || '';
      const y = bb[i] || '';
      const xNum = /^\d+$/.test(x) ? Number(x) : null;
      const yNum = /^\d+$/.test(y) ? Number(y) : null;
      if (xNum !== null && yNum !== null) {
        if (xNum > yNum) return 1;
        if (xNum < yNum) return -1;
      } else if (xNum !== null) {
        return -1;
      } else if (yNum !== null) {
        return 1;
      } else {
        if (x > y) return 1;
        if (x < y) return -1;
      }
    }
    return 0;
  }
  return 0;
}

function validateNotes(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  for (const n of value) {
    if (typeof n !== 'string') return null;
  }
  return value;
}

ipcMain.handle('updater:check', async () => {
  const current = app.getVersion();
  validatedUrls = { setup: null, portable: null };
  validatedVersion = null;
  try {
    const res = await fetch(LATEST_JSON_URL, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) {
      return { ok: false, error: 'http_' + res.status, currentVersion: current };
    }
    const data = await res.json();

    const latest = String(data.version || '').trim();
    if (!latest || !parseSemver(latest)) {
      return { ok: false, error: 'invalid_version', currentVersion: current };
    }

    const notes = validateNotes(data.notes);
    if (notes === null) {
      return { ok: false, error: 'invalid_notes', currentVersion: current };
    }

    if (!data.setupUrl || !isValidGithubReleaseDownloadUrl(String(data.setupUrl), latest, 'setup')) {
      return { ok: false, error: 'invalid_setup_url', currentVersion: current };
    }
    if (!data.portableUrl || !isValidGithubReleaseDownloadUrl(String(data.portableUrl), latest, 'portable')) {
      return { ok: false, error: 'invalid_portable_url', currentVersion: current };
    }

    const setupUrl = String(data.setupUrl);
    const portableUrl = String(data.portableUrl);
    validatedUrls = { setup: setupUrl, portable: portableUrl };
    validatedVersion = latest;

    const cmp = compareSemverStrict(latest, current);
    return {
      ok: true,
      currentVersion: current,
      latestVersion: latest,
      updateAvailable: cmp === 1,
      upToDate: cmp === 0,
      behind: cmp === -1,
      setupUrl: setupUrl,
      portableUrl: portableUrl,
      notes: notes
    };
  } catch (err) {
    return { ok: false, error: err && err.code ? err.code : 'unknown', currentVersion: current, message: err && err.message ? err.message : String(err) };
  }
});

ipcMain.handle('updater:download', async (_evt, { type } = {}) => {
  if (type !== 'setup' && type !== 'portable') {
    return { ok: false, error: 'invalid_type' };
  }
  const url = validatedUrls[type];
  const version = validatedVersion;
  if (!url || !version || !isValidGithubReleaseDownloadUrl(url, version, type)) {
    return { ok: false, error: 'no_url' };
  }
  await shell.openExternal(url);
  return { ok: true };
});