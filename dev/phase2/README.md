# Balbaa Desktop — Phase 2 (Electron foundation)

Windows desktop app for Balbaa branch shortages. Integrates the **accepted,
unmodified Phase 1** calculation engine + Excel output. No business logic lives
here; this directory only wires the engine into a secure Electron shell.

## Architecture
- **Main process** (`main/`): runs the Phase 1 engine + ExcelJS in **one JS
  realm** (no `vm`), handles native dialogs and file IO, prevents concurrent
  runs, validates IPC input, and uses the **real system date**.
- **Preload** (`preload/preload.js`): restricted `contextBridge` API only
  (`chooseInputs`, `run`, `save`, `onProgress`, `appInfo`).
- **Renderer** (`renderer/`): sandboxed Arabic RTL UI
  (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`).

## Layout
```
dev/phase2/
  package.json          # main = main/main.js ; scripts: start, test:regression
  main/main.js          # Electron main, BrowserWindow, IPC, dialogs
  main/pipeline.js      # integrate Phase 1 engine+output (real date, no freeze)
  preload/preload.js    # contextBridge API
  renderer/index.html   # RTL UI
  renderer/styles.css
  renderer/renderer.js  # UI logic (no Node access)
  test/regression.js    # headless integration test -> out/generated.xlsx
  out/                  # generated workbook from the test
```
The Phase 1 modules are required from `../../phase1/engine/` and are never
edited.

## Run (development)
```
cd dev/phase2
npm install            # electron + xlsx@0.18.5 + exceljs@4.4.0 (local only)
npm start              # launches the Electron desktop window
```

> Note: some automated/CI shells set `ELECTRON_RUN_AS_NODE=1`, which makes the
> Electron binary behave as plain Node. Clear it before launching:
> `cmd /c "set ELECTRON_RUN_AS_NODE=&& node_modules\electron\dist\electron.exe ."`
> A normal user desktop session does not set this, so `npm start` just works.

## Regression (headless, same code path as the app)
```
node test/regression.js        # writes out/generated.xlsx
python ..\phase1\harness\compare.py out\generated.xlsx
```
The test freezes the clock to 2026-11-22 **in the test process only**; the
production app always uses the real system date.

## Eventual Windows build (Phase 3, not started)
Package with electron-builder/electron-forge into an NSIS installer / portable
exe. Bundle the Phase 1 engine + local `node_modules`. Optional engine
protection (asar + obfuscation / native addon) is explicitly deferred and must be
re-validated against the Golden Output after any such change.