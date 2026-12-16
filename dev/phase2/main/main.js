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
const shortageReport = require('./shortage-report.js');

let win = null;
let busy = false;
let lastResult = null; // { buffer, filename, stats }

// ---- Updater state (electron-updater is loaded lazily inside the Electron main process) ----
// electron-updater creates its singleton on first require and reads app.getVersion(),
// so it must never be loaded outside a real Electron main process (e.g. plain Node).
let autoUpdater = null;
let autoUpdaterEventsBound = false;
let updaterInitError = null;

function isPortableBuild() {
  return !!(process.env.PORTABLE_EXECUTABLE_DIR || process.env.PORTABLE_EXECUTABLE_FILE);
}

function sendToRenderer(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function setUpdater() {
  if (autoUpdater) return autoUpdater;
  if (updaterInitError) throw updaterInitError;
  let mod;
  try {
    mod = require('electron-updater');
    autoUpdater = mod.autoUpdater;
  } catch (err) {
    updaterInitError = err;
    throw err;
  }
  autoUpdater.autoDownload = false; // download only after explicit user confirmation
  autoUpdater.autoInstallOnAppQuit = false; // install only through the "install now" button
  if (!autoUpdaterEventsBound) {
    autoUpdaterEventsBound = true;
    autoUpdater.on('checking-for-update', () => {
      console.log('[autoUpdater] Checking for update...');
    });
    autoUpdater.on('update-available', (info) => {
      console.log('[autoUpdater] Update available:', info.version);
    });
    autoUpdater.on('update-not-available', (info) => {
      console.log('[autoUpdater] Update not available:', info.version);
    });
    autoUpdater.on('error', (err) => {
      console.error('[autoUpdater] Error:', err && err.message ? err.message : err);
    });
    autoUpdater.on('download-progress', (progress) => {
      const p = {
        percent: Math.max(0, Math.min(100, Math.round(Number(progress && progress.percent) || 0))),
        transferred: progress && progress.transferred,
        total: progress && progress.total,
        bytesPerSecond: progress && progress.bytesPerSecond
      };
      console.log('[autoUpdater] Download progress: ' + p.percent + '%');
      sendToRenderer('updater:progress', p);
    });
    autoUpdater.on('update-downloaded', (info) => {
      console.log('[autoUpdater] Update downloaded:', info.version);
    });
  }
  return autoUpdater;
}

function friendlyUpdaterError(err, prefix) {
  const code = err && err.code ? err.code : 'unknown';
  const message = err && err.message ? err.message : String(err);
  let arabicMessage;
  if (code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' || /latest\.yml|latest\.yml/i.test(message)) {
    arabicMessage = 'ملفات التحديث غير متوفرة على الخادم. حاول لاحقًا أو نزّل النسخة الجديدة يدويًا من صفحة الإصدارات.';
  } else if (code === 'ERR_UPDATER_INVALID_VERSION' || code === 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND') {
    arabicMessage = 'تعذر قراءة معلومات الإصدار الجديد من الخادم. حاول مرة أخرى لاحقًا.';
  } else if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NETWORK|net::|socket hang up|network/i.test(code + ' ' + message)) {
    arabicMessage = 'تعذر الاتصال بالإنترنت. تحقق من الاتصال ثم حاول مرة أخرى.';
  } else {
    arabicMessage = 'تعذر إكمال عملية التحديث. حاول مرة أخرى.';
  }
  return {
    ok: false,
    error: code,
    message,
    arabicMessage: prefix ? prefix + ' ' + arabicMessage : arabicMessage,
    currentVersion: app.getVersion()
  };
}

function normalizeReleaseNotes(raw) {
  if (!raw) return [];
  const items = Array.isArray(raw)
    ? raw.map((n) => (n && typeof n === 'object' && 'note' in n ? n.note : n))
    : [raw];
  const out = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const text = item
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|li|h\d|div|ul|ol)>/gi, '\n')
      .replace(/<li[^>]*>/gi, '')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'");
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim().replace(/^#{1,6}\s+/, '').replace(/^[-*•]\s+/, '');
      if (t) out.push(t);
    }
  }
  return out;
}

// Configure autoUpdater once Electron is ready (non-portable builds only).
function initAutoUpdater() {
  if (isPortableBuild()) return; // portable builds do not support safe in-app self-update
  try {
    setUpdater();
  } catch (err) {
    console.error('[balbaa] autoUpdater init failed:', err && err.message ? err.message : err);
  }
}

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
    initAutoUpdater();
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
  packaged: app.isPackaged,
  portable: isPortableBuild()
}));

// ---- IPC: standalone shortage report (independent of the order pipeline) --
shortageReport.registerShortageReport(ipcMain, {
  dialog,
  app,
  getWindow: () => win
});

// ---- IPC: auto-updater (electron-updater) ----
const PORTABLE_UPDATE_MSG = 'النسخة المحمولة (Portable) لا تدعم التحديث التلقائي. التحديث التلقائي متاح فقط لنسخة التثبيت (Setup)؛ يمكنك تنزيل الإصدار الجديد يدويًا من صفحة الإصدارات.';

// Check for updates using electron-updater (uses GitHub releases via publish config)
ipcMain.handle('updater:check', async () => {
  const current = app.getVersion();
  if (isPortableBuild()) {
    return {
      ok: true,
      portable: true,
      supported: false,
      currentVersion: current,
      latestVersion: current,
      updateAvailable: false,
      upToDate: false,
      behind: false,
      notes: [],
      message: PORTABLE_UPDATE_MSG
    };
  }
  try {
    const updater = setUpdater();
    const result = await updater.checkForUpdates();
    if (!result || !result.updateInfo) {
      return { ok: true, portable: false, supported: true, currentVersion: current, latestVersion: current, updateAvailable: false, upToDate: true, behind: false, notes: [] };
    }
    const info = result.updateInfo;
    const latest = info.version;
    const cmp = compareSemverStrict(latest, current);
    return {
      ok: true,
      portable: false,
      supported: true,
      currentVersion: current,
      latestVersion: latest,
      updateAvailable: cmp === 1,
      upToDate: cmp === 0,
      behind: cmp === -1,
      notes: normalizeReleaseNotes(info.releaseNotes)
    };
  } catch (err) {
    return friendlyUpdaterError(err);
  }
});

// Download the update after user confirmation (electron-updater handles the installer artifacts)
ipcMain.handle('updater:download', async () => {
  if (isPortableBuild()) {
    return { ok: false, portable: true, error: 'PORTABLE_NOT_SUPPORTED', arabicMessage: PORTABLE_UPDATE_MSG, message: PORTABLE_UPDATE_MSG };
  }
  try {
    const updater = setUpdater();
    await updater.downloadUpdate();
    return { ok: true };
  } catch (err) {
    return friendlyUpdaterError(err, 'فشل تنزيل التحديث.');
  }
});

// Install update (quit, run silent installer, relaunch)
ipcMain.handle('updater:install', async () => {
  if (isPortableBuild()) {
    return { ok: false, portable: true, error: 'PORTABLE_NOT_SUPPORTED', arabicMessage: PORTABLE_UPDATE_MSG, message: PORTABLE_UPDATE_MSG };
  }
  try {
    const updater = setUpdater();
    // isSilent=true + isForceRunAfter=true: NSIS assisted installer installs silently
    // and relaunches the updated app automatically (required for non-oneClick installers).
    updater.quitAndInstall(true, true);
    return { ok: true };
  } catch (err) {
    return friendlyUpdaterError(err, 'تعذر بدء تثبيت التحديث.');
  }
});

// Semver comparison helper (kept for version comparison)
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