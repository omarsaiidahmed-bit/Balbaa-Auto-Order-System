'use strict';
/*
 * pipeline.js — Main-process integration of the ACCEPTED Phase 1 engine + output.
 *
 * Runs entirely in the Electron MAIN process so the Phase 1 engine and ExcelJS
 * share ONE JavaScript realm (avoids the vm cross-realm array bug found in
 * Phase 0). The Phase 1 modules are required as-is and are never modified.
 *
 * Date handling: PRODUCTION uses the real system date. No date is injected
 * here. The regression test freezes the clock in its OWN process only.
 *
 * File access: reads ONLY the file paths passed in (which originate from the
 * native open dialog) and returns a buffer; writing is done by main.js only to
 * the path chosen in the native save dialog.
 */

const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');        // SheetJS 0.18.5 (local dep)
const ExcelJS = require('exceljs');  // ExcelJS 4.4.0 (local dep)

function resolveEnginePath() {
  const isPackaged = (typeof process !== 'undefined' && process.resourcesPath && !process.resourcesPath.includes('node_modules'));
  if (isPackaged) {
    const engineDir = path.join(process.resourcesPath, 'engine');
    const enginePath = path.join(engineDir, 'engine.js');
    const outputPath = path.join(engineDir, 'output.js');
    if (!fs.existsSync(enginePath) || !fs.existsSync(outputPath)) {
      throw new Error('Engine resources not found at ' + engineDir + '. Ensure extraResources includes ../phase1/engine/.');
    }
    return { engine: enginePath, output: outputPath };
  }
  const enginePath = path.join(__dirname, '..', '..', 'phase1', 'engine', 'engine.js');
  const outputPath = path.join(__dirname, '..', '..', 'phase1', 'engine', 'output.js');
  if (!fs.existsSync(enginePath) || !fs.existsSync(outputPath)) {
    throw new Error('Engine sources not found at ' + path.dirname(enginePath) + '. Expected dev/phase1/engine/.');
  }
  return { engine: enginePath, output: outputPath };
}

const { engine: enginePath, output: outputPath } = resolveEnginePath();
const engine = require(enginePath);
const output = require(outputPath);

// Expose the engine's classify function for filename-based slot detection
// (used by main.js inputs:choose handler). Uses the SAME engine instance
// that runPipeline uses — respects dev vs packaged resolution.
function classify(filename) {
  return engine.classify(filename);
}

// Default options = original index.html form defaults.
const DEFAULT_OPTIONS = {
  days: 30,
  partial: true, // الشهر الحالي بنسبة الأيام اللي عدّت
  cs: true,      // إضافة المستحضرات
  only: true,    // عرض المطلوب فقط (no effect on the workbook)
  cats: '',
  xcats: 'كاشير, مستورد, toxic, xxx',
  mcx: 'Medical Cosmetics',
  mcats: 'مستلزمات أطفال, مستحضرات تجميل, صبغات, مستلزمات طبيه, حفاضات وورقيات, مبيدات + منظفات, برفان',
  coveragePct: 75
};

// Every file is required except purchases (mirrors REQ in index.html).
const REQUIRED_SLOTS = ['base', 'bs', 'wh', 'sales', 'final', 'cosm', 'push', 'multi', 'items'];
const SLOT_LABELS = {
  base: 'تقرير النواقص', bs: 'رصيد الفرع', wh: 'رصيد المخزن',
  sales: 'مبيعات الشهر الحالي', final: 'المبيعات النهائية', purch: 'المشتريات',
  cosm: 'المستحضرات', push: 'قائمة البوشينج', multi: 'الكروت المتعددة الأسعار',
  items: 'تقرير الأصناف'
};

function fileFromPath(p) {
  const buf = fs.readFileSync(p);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return { name: path.basename(p), arrayBuffer: async () => ab };
}

function sanitizeOptions(o) {
  const r = {};
  if (o && typeof o === 'object') {
    if (Number.isFinite(o.days)) r.days = Math.min(120, Math.max(1, Math.round(o.days)));
    if (typeof o.partial === 'boolean') r.partial = o.partial;
    if (typeof o.cs === 'boolean') r.cs = o.cs;
    if (typeof o.reasonCols === 'boolean') r.reasonCols = o.reasonCols;
    if (Number.isFinite(o.coveragePct)) r.coveragePct = Math.min(100, Math.max(1, Number(o.coveragePct)));
    for (const key of ['cats', 'xcats', 'mcx', 'mcats']) {
      if (typeof o[key] === 'string') r[key] = o[key];
    }
  }
  return r;
}

// Display-only financial aggregation over the ACCEPTED result. Reads result
// only; changes NO calculation, quantity, rounding, grouping, or workbook
// data. Grouping reuses the exact same split() the Excel output uses, so the
// financials match the three sheets row-for-row. Price validity: a unit price
// counts only if it is a finite number > 0; otherwise the item is tallied in
// missingPriceItems and excluded from value (never treated as a valid zero).
function buildFinancial(result, sp) {
  const O = result.O;
  const P = result.P;
  const isValidPrice = (p) => typeof p === 'number' && isFinite(p) && p > 0;
  const agg = (indices) => {
    let totalQty = 0;
    let value = 0;
    let missingPriceItems = 0;
    for (const i of indices) {
      const q = P.out[i];
      if (!(q > 0)) continue;
      totalQty += q;
      const price = O[i].price;
      if (isValidPrice(price)) value += q * price;
      else missingPriceItems += 1;
    }
    return { totalQty, value: Math.round(value * 100) / 100, missingPriceItems };
  };
  const medicines = agg(sp.drg);
  const cosmetics = agg(sp.sev);
  const medCosmetics = agg(sp.mc);
  const value = Math.round((medicines.value + cosmetics.value + medCosmetics.value) * 100) / 100;
  const missingPriceItems = medicines.missingPriceItems + cosmetics.missingPriceItems + medCosmetics.missingPriceItems;
  const totalQty = medicines.totalQty + cosmetics.totalQty + medCosmetics.totalQty;
  return {
    currency: 'EGP',
    overall: { totalQty, value, missingPriceItems, complete: missingPriceItems === 0 },
    categories: {
      medicines: Object.assign({ key: 'medicines', label: 'الأدوية' }, medicines),
      cosmetics: Object.assign({ key: 'cosmetics', label: 'مخزن مستحضرات' }, cosmetics),
      medCosmetics: Object.assign({ key: 'medCosmetics', label: 'Medical Cosmetics' }, medCosmetics)
    }
  };
}

// Classify + read + validate the given files, then run the engine and build the
// workbook. Returns { buffer, filename, stats }. Uses the REAL system date.
//
// Category resolution (Phase 2.9A):
//   If `slotByPath` is supplied (maps absolute path -> slot key), the file's
//   category comes from that EXPLICIT assignment (set by the user in the UI),
//   never from the filename. Supplied keys are validated against the allowed
//   categories and rejected if invalid. When no assignment exists for a path,
//   the legacy filename classifier (engine.classify) is used as a fallback so
//   older callers keep working unchanged.
async function runPipeline(filePaths, rawOptions, onProgress, slotByPath) {
  if (!Array.isArray(filePaths) || filePaths.length === 0) {
    throw new Error('لم يتم اختيار أي ملفات');
  }
  const options = Object.assign({}, DEFAULT_OPTIONS, sanitizeOptions(rawOptions));
  const ALLOWED = new Set(Object.keys(SLOT_LABELS));

  engine.configure({ XLSX });

  const filesMap = {};
  const dataMap = {};
  const present = new Set();
  const unrecognized = [];

  for (let i = 0; i < filePaths.length; i++) {
    const p = filePaths[i];
    const name = path.basename(p);
    let k;
    if (slotByPath && Object.prototype.hasOwnProperty.call(slotByPath, p)) {
      k = slotByPath[p];
      if (!k || !ALLOWED.has(k)) {
        throw new Error('فئة غير صالحة للملف ' + name + ': ' + k);
      }
    } else {
      k = engine.classify(name);
    }
    if (!k) { unrecognized.push(name); continue; }
    if (onProgress) onProgress({ stage: 'reading', name, slot: k, index: i + 1, total: filePaths.length });
    const f = fileFromPath(p);
    const a = await engine.readAoa(f);
    // [v0.2.2] Clean trailing whitespace from ITEM NAME column (auto-detected per sheet)
    // Strategy: read first worksheet (index 0), scan header row for "الاسم" or "اسم الصنف"
    // Only clean trailing whitespace ([\s\u00A0]+$) from that column; preserve leading/middle spaces
    let nameColIndex = -1;
    if (a.length > 0 && Array.isArray(a[0])) {
      const headerRow = a[0];
      for (let c = 0; c < headerRow.length; c++) {
        const h = String(headerRow[c] || '').trim();
        if (h === 'الاسم' || h === 'اسم الصنف') {
          nameColIndex = c;
          break;
        }
      }
    }
    if (nameColIndex >= 0) {
      for (let r = 1; r < a.length; r++) { // start at 1 to skip header row
        const row = a[r];
        if (nameColIndex < row.length) {
          const v = row[nameColIndex];
          if (typeof v === 'string') {
            row[nameColIndex] = v.replace(/[\s\u00A0]+$/, '');
          }
        }
      }
    } else {
      console.warn(`[pipeline] Warning: Name column not found in ${k} (${name}). Searched for "الاسم" or "اسم الصنف" in first worksheet header. No name cleaning applied.`);
    }
    const err = engine.validate(k, a);
    if (err) throw new Error(`${name}: ${err}`);
    filesMap[k] = f;
    dataMap[k] = a;
    present.add(k);
  }

  const missing = REQUIRED_SLOTS.filter((s) => !present.has(s));
  if (missing.length) {
    throw new Error('ملفات ناقصة: ' + missing.map((s) => SLOT_LABELS[s]).join('، '));
  }

  if (onProgress) onProgress({ stage: 'calculating' });

  engine.setInputs({ files: filesMap, data: dataMap, fixFile: null });
  engine.setOptions({ days: options.days, partial: options.partial, cs: options.cs, coveragePct: options.coveragePct });

  const result = await engine.build();

  if (onProgress) onProgress({ stage: 'writing' });
  // output.generate uses opts.now || new Date(); we DO NOT pass now in
  // production, so the real system date is used. ExcelJS is injected (same
  // realm as the engine — both required in this main process).
  const out = await output.generate(result, Object.assign({}, options, { ExcelJS }));
  const buffer = Buffer.from(out.buffer);

  const required = result.P.out.filter((x) => x > 0).length;
  const stats = {
    branch: result.bShown,
    totalItems: result.O.length,
    requiredItems: required,
    counts: {
      base: result.cnt[0], purch: result.cnt[1], cosm: result.cnt[2],
      push: result.cnt[3], multi: result.cnt[4]
    },
    fxAdd: result.fxAdd,
    warn: result.warn || [],
    unrecognized,
    financial: buildFinancial(result, output.split(result, options))
  };

  return { buffer, filename: out.filename, stats };
}

module.exports = { runPipeline, DEFAULT_OPTIONS, REQUIRED_SLOTS, SLOT_LABELS, sanitizeOptions, classify };