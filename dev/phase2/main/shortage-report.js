'use strict';
/*
 * shortage-report.js — Main-process module for the standalone shortage
 * report feature ("إنشاء تقرير النواقص").
 *
 * Fully independent from the order pipeline: it never imports or calls
 * pipeline.js / the Phase 1 engine, and keeps its own cached workbook
 * (separate from main.js `lastResult` used by calc:save).
 *
 * Channels (registered via registerShortageReport):
 *   shortage:build  { salesPath, balancePath, purchasesPath?, periodMonths? }
 *                   -> { stats, meta, explain, previewAoa, totalRows, filename }
 *                   balancePath is REQUIRED: the balance file's «الكمية»
 *                   column is the only approved balance source.
 *   shortage:save   -> native save dialog, writes the cached workbook
 *
 * File access: reads ONLY the paths supplied by the renderer, which the
 * renderer obtained from its own <input type=file> via the sanctioned
 * webUtils bridge (same pattern as prepare drag & drop). Paths are
 * re-validated here (extension + existence) before any read.
 */

const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');       // SheetJS 0.18.5 (existing app dependency)
const ExcelJS = require('exceljs'); // ExcelJS 4.4.0 (existing app dependency)
const C = require('./shortage-core.js');

const EXCEL_EXTS = ['.xlsx', '.xls', '.xlsm'];
const MAX_PERIOD_MONTHS = 60;

let busy = false;
let cached = null; // { buffer, filename } — shortage feature only

function validateExcelPath(p, label) {
  if (typeof p !== 'string' || !p) throw new Error('لم يتم اختيار ' + label);
  const ext = path.extname(p).toLowerCase();
  if (!EXCEL_EXTS.includes(ext)) throw new Error('نوع ملف غير مدعوم: ' + ext);
  if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new Error('الملف غير موجود: ' + p);
  return p;
}

function validatePeriodMonths(v) {
  if (v == null || v === '') return C.PERIOD_MONTHS;
  const n = Number(v);
  if (!Number.isFinite(n) || !(n > 0) || n > MAX_PERIOD_MONTHS) {
    throw new Error('عدد شهور الفترة غير صالح (يجب أن يكون أكبر من صفر وألا يتجاوز ' + MAX_PERIOD_MONTHS + ')');
  }
  return n;
}

function readAoa(filePath) {
  const wb = XLSX.read(fs.readFileSync(filePath), { type: 'buffer', cellDates: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true });
}

function sanitizeBranchForFilename(branch) {
  return String(branch || '').replace(/[\\/:*?"<>|]/g, ' ').trim();
}

function dateStamp() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate());
}

async function buildShortageReport(payload) {
  if (busy) throw new Error('هناك عملية جارية بالفعل');
  const p = payload || {};
  const salesPath = validateExcelPath(p.salesPath, 'ملف المبيعات');
  const balancePath = validateExcelPath(p.balancePath, 'ملف رصيد الفرع');
  const purchasesPath = (p.purchasesPath == null || p.purchasesPath === '')
    ? null
    : validateExcelPath(p.purchasesPath, 'ملف المشتريات');
  const periodMonths = validatePeriodMonths(p.periodMonths);

  busy = true;
  try {
    const agg = C.aggregateSales(readAoa(salesPath));
    const balanceFile = C.parseBalanceFile(readAoa(balancePath));
    if (!balanceFile.stats.rows) {
      throw new Error('تعذر قراءة ملف رصيد الفرع: لم يتم العثور على أعمدة «كود» و«الكمية» أو لا توجد صفوف بيانات.');
    }
    if (balanceFile.hasBranchColumn && balanceFile.branchNorms.length) {
      const salesNorms = agg.meta.branches.map((b) => C.norm(b));
      const overlap = balanceFile.branchNorms.some((n) => salesNorms.includes(n));
      if (!overlap) {
        throw new Error('ملف رصيد الفرع لا يخص فرع المبيعات. فروع المبيعات: ' + agg.meta.branches.join('، ') + ' — فروع ملف الرصيد: ' + balanceFile.branches.join('، '));
      }
    }
    const built = C.buildRows(agg.items, agg.meta, { periodMonths, balanceFile });
    if (purchasesPath) {
      const purchases = C.parsePurchases(readAoa(purchasesPath));
      C.enrichRows(built.rows, purchases);
    }

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('General');
    C.fillSheet(ws, built.rows);
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());

    const branch = sanitizeBranchForFilename(agg.meta.branches[0] || '');
    const filename = 'تقرير نواقص' + (branch ? ' ' + branch : '') + ' ' + dateStamp() + '.xlsx';
    cached = { buffer, filename };

    const negativeBalanceItems = agg.items.filter((i) => (i.balance || 0) < 0).length;
    const uncertainBalanceItems = agg.items.filter((i) => !i.balanceCertain || !i.balanceExact).length;
    const zeroSalesItems = agg.items.filter((i) => !(i.totalQty > 0)).length;

    return {
      ok: true,
      stats: built.stats,
      explain: built.explain,
      totalRows: built.rows.length,
      filename,
      meta: {
        movements: agg.meta.movements,
        itemCount: agg.meta.itemCount,
        branches: agg.meta.branches,
        skippedRows: agg.meta.skippedRows,
        columnsDetected: Object.keys(agg.meta.columns).length,
        requiredMissing: agg.meta.requiredMissing,
        periodMonths,
        negativeBalanceItems,
        uncertainBalanceItems,
        zeroSalesItems,
        balanceRows: balanceFile.stats.rows,
        balanceBranches: balanceFile.branches,
        balanceDuplicateCodes: balanceFile.stats.duplicateCodes,
        missingBalanceCount: built.stats.missingBalance,
        missingBalanceCodes: built.missingBalanceCodes.slice(0, 20),
        ambiguousBalanceCount: built.stats.ambiguousBalance,
        ambiguousBalanceCodes: built.ambiguousBalanceCodes.slice(0, 20),
        purchasesRowsFilled: purchasesPath ? built.rows.filter((r) => r.lastBuyPrice !== '').length : 0
      },
      previewAoa: C.rowsToAoa(built.rows.slice(0, 150))
    };
  } finally {
    busy = false;
  }
}

async function saveShortageReport(deps) {
  if (!cached) throw new Error('أنشئ التقرير أولًا');
  const res = await deps.dialog.showSaveDialog(deps.getWindow(), {
    title: 'حفظ تقرير النواقص',
    defaultPath: path.join(deps.app.getPath('documents'), cached.filename),
    filters: [{ name: 'Excel', extensions: ['xlsx'] }]
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };
  let outPath = res.filePath;
  if (path.extname(outPath).toLowerCase() !== '.xlsx') outPath += '.xlsx';
  fs.writeFileSync(outPath, cached.buffer);
  return { ok: true, path: outPath };
}

function registerShortageReport(ipcMain, deps) {
  ipcMain.handle('shortage:build', (_evt, payload) => buildShortageReport(payload));
  ipcMain.handle('shortage:save', () => saveShortageReport(deps));
}

module.exports = {
  buildShortageReport,
  saveShortageReport,
  registerShortageReport,
  _test: { validateExcelPath, validatePeriodMonths, readAoa, sanitizeBranchForFilename }
};
