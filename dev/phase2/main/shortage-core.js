'use strict';
/*
 * shortage-core.js — Shortage report logic built from a sales-movements
 * file. Standalone copy of the New Feature prototype core (verified
 * independent of the order engine: no imports, no engine/pipeline calls).
 * Fully standalone logic over AOA (array-of-arrays) data. No DOM.
 * Works in browser (global ShortageCore) and Node (module.exports).
 *
 * Period months:
 * - The sales files carry no date column, so the period length cannot be
 *   inferred from the data. The caller declares how many months the file
 *   covers: buildRows(items, meta, { periodMonths }) — falling back to
 *   meta.periodMonths, then the default PERIOD_MONTHS (4).
 * - المتوسط = totalQty / periodMonths; المطلوب uses that average.
 *   Visibility (diff > 0) never depends on the period length.
 *
 * Visibility rule (final):
 * - diff = totalQty (whole file period) - max(0, balance).
 * - Item appears only when the displayed diff (rounded to 2 decimals)
 *   is > 0. diff <= 0 is excluded.
 * - Items without positive sales never appear.
 * - Negative balances count as 0 inside diff, but the recorded
 *   balance is what gets displayed.
 * - diff is a review indicator, not a final purchase quantity.
 *   (No averaging, no coverage days, no multiplier in visibility.)
 * - Balance source (approved): the «الكمية» column of the branch
 *   balance file (parseBalanceFile), matched by item code within the
 *   same branch and taken exactly as-is (decimals/negatives preserved,
 *   never rounded, never recomputed from عبوات/اجزاء, never inferred
 *   from sales movements). An item with NO balance row is treated as
 *   balance 0 and included through the normal visibility check (its
 *   الموجود shows 0) — counted in stats.missingBalance for reporting
 *   only, with no user alert. Duplicate balance rows with differing
 *   quantities stay excluded and reported (ambiguousBalance).
 *   Without an external balance file the legacy movement balance is
 *   used (prototype compatibility only).
 * - Rounding: المتوسط is displayed rounded to the nearest integer;
 *   المطلوب = MAX(round(avgRaw - clampedBalance), 0) — computed from
 *   the UNrounded average, then rounded to integer. الموجود is never
 *   rounded in any stage.
 * - Status column stays empty (no source in current inputs).
 * - Optional purchases file only completes last-purchase columns;
 *   branch mismatches in test files never block generation.
 * - Export visual format matches the Sidi Bishr reference report
 *   (inspected directly): sheet "General", dark-blue (FF00008B) header
 *   with white bold Calibri 11, centerContinuous header alignment,
 *   no borders, reference per-column number formats and widths,
 *   autofilter, no freeze, non-RTL sheet view.
 * - Final column layout (exactly 10, legacy names/order as instructed):
 *   المطلوب = integer need from the unrounded monthly average;
 *   الموجود = balance-file «الكمية» as-is; المتوسط = monthly average
 *   (total / periodMonths) rounded to integer for display; supplier
 *   and standalone total/balance/diff columns are not exported.
 *   Visibility stays diff-driven.
 */
(function (global) {
  const PERIOD_MONTHS = 4;
  const r2 = x => Math.round(x * 100) / 100;
  const r1 = x => Math.round(x * 10) / 10;
  const r6 = x => Math.round(x * 1e6) / 1e6;
  const toNum = v => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    if (typeof v === 'string') { const n = Number(v.replace(',', '.')); return Number.isFinite(n) ? n : 0; }
    return 0;
  };
  const norm = s => String(s == null ? '' : s).trim().toLowerCase()
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
  const codeKey = v => {
    if (v == null || v === '') return '';
    const n = Number(v);
    if (Number.isFinite(n)) return String(Math.trunc(n));
    return String(v).trim();
  };
  function parseDate(v) {
    if (v == null || v === '') return null;
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
    if (typeof v === 'number' && v > 10000 && v < 90000) {
      const d = new Date(Date.UTC(1899, 11, 30) + v * 86400000);
      return isNaN(d.getTime()) ? null : d;
    }
    if (typeof v === 'string') {
      const t = v.trim();
      if (!t) return null;
      let d = new Date(t);
      if (!isNaN(d.getTime()) && /\d/.test(t)) return d;
      const m = t.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/);
      if (m) {
        let a = +m[1], b = +m[2], y = +m[3];
        if (y < 100) y += 2000;
        d = new Date(y, a - 1, b);
        if (!isNaN(d.getTime()) && (a > 12 || b > 12)) return d;
        d = new Date(y, b - 1, a);
        return isNaN(d.getTime()) ? null : d;
      }
    }
    return null;
  }
  const FIELD_KEYWORDS = {
    code: ['كود الصنف', 'كود', 'code', 'رقم الصنف'],
    name: ['اسم الصنف', 'الاسم', 'الصنف', 'name'],
    packs: ['عبوات'],
    parts: ['اجزاء', 'أجزاء', 'جزء'],
    qty: ['الكمية', 'الكميه', 'كمية', 'qty'],
    price: ['سعر البيع', 'السعر', 'price'],
    discount: ['الخصم'],
    total: ['المجموع'],
    balance: ['الرصيد الحالي', 'الرصيد'],
    supplier: ['المورد'],
    dept: ['القسم'],
    category: ['فئة التصنيف', 'فئه التصنيف', 'التصنيف', 'الفئة', 'الفئه', 'category'],
    branch: ['الفرع']
  };
  const PURCHASE_KEYWORDS = {
    code: ['كود الصنف', 'كود', 'code'],
    cost: ['سعر التكلفة', 'سعر الشراء', 'التكلفة'],
    date: ['التاريخ', 'تاريخ'],
    fromBranch: ['من فرع'],
    supplier: ['المورد'],
    qtyPacks: ['عبوات']
  };
  const BALANCE_KEYWORDS = {
    code: ['كود', 'كود الصنف', 'code', 'رقم الصنف'],
    name: ['الاسم', 'اسم الصنف', 'الصنف', 'name'],
    qty: ['الكمية', 'الكميه', 'كمية', 'qty'],
    packs: ['عبوات'],
    parts: ['اجزاء', 'أجزاء', 'جزء'],
    price: ['سعر البيع', 'السعر', 'price'],
    branch: ['الفرع']
  };
  function detectColumns(headers, keywordMap) {
    const normed = headers.map(norm);
    const used = new Set();
    const map = {};
    for (const field of Object.keys(keywordMap)) {
      let best = -1;
      for (const kw of keywordMap[field]) {
        const k = norm(kw);
        let idx = normed.findIndex((h, i) => !used.has(i) && h === k);
        if (idx < 0 && field === 'code') idx = normed.findIndex((h, i) => !used.has(i) && h.includes(k) && !h.includes('عمليه') && !h.includes('عملية'));
        if (idx < 0) idx = normed.findIndex((h, i) => !used.has(i) && h.includes(k));
        if (idx >= 0) { best = idx; break; }
      }
      if (best >= 0) { map[field] = best; used.add(best); }
    }
    return map;
  }
  function findHeaderRow(aoa) {
    const maxScan = Math.min(6, aoa.length);
    for (let r = 0; r < maxScan; r++) {
      const row = aoa[r] || [];
      const map = detectColumns(row, FIELD_KEYWORDS);
      if (map.code != null && (map.name != null || map.qty != null)) return { rowIndex: r, map };
    }
    return { rowIndex: 0, map: detectColumns(aoa[0] || [], FIELD_KEYWORDS) };
  }
  function parseBalanceCell(v) {
    if (v == null || v === '') return { ok: false };
    if (typeof v === 'number') return Number.isFinite(v) ? { ok: true, value: v, raw: String(v) } : { ok: false };
    const s = String(v).trim();
    const m = s.match(/^(-?\d+(?:\.\d+)?)\s*:\s*(-?\d+(?:\.\d+)?)$/);
    if (m) return { ok: true, ps: true, packs: Number(m[1]), parts: Number(m[2]), raw: s };
    const n = Number(s);
    if (Number.isFinite(n)) return { ok: true, value: n, raw: s };
    return { ok: false, raw: s };
  }
  function deriveFactor(rows, cols) {
    if (cols.packs == null || cols.parts == null || cols.qty == null) return null;
    const bag = {};
    for (const row of rows) {
      const packs = toNum(row[cols.packs]), parts = toNum(row[cols.parts]), qty = toNum(row[cols.qty]);
      if (parts !== 0) {
        const f = r6((qty - packs) / parts);
        if (f > 0 && f <= 1.000001) bag[f] = (bag[f] || 0) + 1;
      }
    }
    const keys = Object.keys(bag);
    if (!keys.length) return null;
    keys.sort((a, b) => bag[b] - bag[a]);
    return Number(keys[0]);
  }
  function convertBalance(parsed, factor) {
    if (!parsed || !parsed.ok) return { value: 0, exact: false };
    if (!parsed.ps) return { value: parsed.value, exact: true };
    if (parsed.parts === 0) return { value: parsed.packs, exact: true };
    if (factor != null) return { value: parsed.packs + parsed.parts * factor, exact: true };
    return { value: parsed.packs, exact: false };
  }
  function modeValue(values) {
    const bag = new Map();
    for (const v of values) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) bag.set(v, (bag.get(v) || 0) + 1);
    }
    if (!bag.size) return 0;
    let best = 0, bestCount = -1;
    for (const [v, c] of bag) if (c > bestCount) { bestCount = c; best = v; }
    return best;
  }
  function aggregateSales(aoa) {
    const { rowIndex, map } = findHeaderRow(aoa);
    const cols = map;
    const items = new Map();
    let movements = 0, skippedRows = 0;
    const branches = new Set();
    for (let r = rowIndex + 1; r < aoa.length; r++) {
      const row = aoa[r] || [];
      const code = codeKey(row[cols.code]);
      if (!code) { skippedRows++; continue; }
      const branch = cols.branch != null ? String(row[cols.branch] == null ? '' : row[cols.branch]).trim() : '';
      const br = branch || '—';
      branches.add(br);
      movements++;
      const key = br + '|' + code;
      let it = items.get(key);
      if (!it) {
        it = {
          key, branch: br, code,
          name: cols.name != null ? String(row[cols.name] == null ? '' : row[cols.name]).trim() : '',
          category: cols.category != null ? String(row[cols.category] == null ? '' : row[cols.category]).trim() : '',
          supplier: cols.supplier != null ? String(row[cols.supplier] == null ? '' : row[cols.supplier]).trim() : '',
          movements: 0, totalQty: 0, prices: [], balanceRaws: new Set(), lastBalanceRaw: '', rowIdxs: []
        };
        items.set(key, it);
      }
      it.movements++;
      const qty = cols.qty != null ? toNum(row[cols.qty]) : toNum(row[cols.packs]) + toNum(row[cols.parts]);
      it.totalQty += qty;
      if (cols.price != null) it.prices.push(toNum(row[cols.price]));
      if (cols.balance != null) {
        it.balanceRaws.add(String(row[cols.balance]));
        it.lastBalanceRaw = row[cols.balance];
      }
      it.rowIdxs.push(r);
    }
    const outItems = [...items.values()];
    for (const it of outItems) {
      const rawRows = it.rowIdxs.map(i => aoa[i]);
      it.factor = deriveFactor(rawRows, cols);
      const parsed = parseBalanceCell(it.lastBalanceRaw);
      const conv = convertBalance(parsed, it.factor);
      it.balance = conv.value;
      it.balanceExact = conv.exact;
      it.balanceCertain = parsed.ok && it.balanceRaws.size <= 1;
      it.price = modeValue(it.prices);
      delete it.prices; delete it.balanceRaws; delete it.rowIdxs; delete it.lastBalanceRaw;
    }
    return {
      items: outItems,
      meta: {
        headerRow: rowIndex, columns: cols,
        movements, skippedRows, branches: [...branches], itemCount: outItems.length,
        periodMonths: PERIOD_MONTHS,
        requiredMissing: ['code', 'qty', 'balance'].filter(f => cols[f] == null)
      }
    };
  }
  // Parse the branch balance file. The ONLY approved balance source is
  // its «الكمية» column, taken exactly as-is (no rounding, decimals and
  // negatives preserved). «عبوات»/«اجزاء» are NOT recombined: in the real
  // reference file الكمية is already the converted packs-equivalent
  // (e.g. packs 1 + parts 1 -> qty 1.5; parts 1 -> qty 0.142857...).
  // Matching is by item code within the same branch. Duplicate rows for
  // the same branch+code are never summed: identical quantities collapse
  // to one value, differing quantities are flagged ambiguous.
  function parseBalanceFile(aoa) {
    const empty = { index: new Map(), branches: [], branchNorms: [], hasBranchColumn: false, columns: {}, stats: { rows: 0, skipped: 0, duplicateCodes: 0, ambiguousCodes: 0 } };
    if (!aoa || !aoa.length) return empty;
    let hr = -1, cols = null;
    for (let r = 0; r < Math.min(6, aoa.length); r++) {
      const m = detectColumns(aoa[r] || [], BALANCE_KEYWORDS);
      if (m.code != null && m.qty != null) { hr = r; cols = m; break; }
    }
    if (hr < 0) return empty;
    const byKey = new Map();
    const branchNames = {};
    let rows = 0, skipped = 0;
    for (let r = hr + 1; r < aoa.length; r++) {
      const row = aoa[r] || [];
      const code = codeKey(row[cols.code]);
      if (!code) { skipped++; continue; }
      const qtyCell = row[cols.qty];
      let qty;
      if (typeof qtyCell === 'number' && Number.isFinite(qtyCell)) qty = qtyCell;
      else if (typeof qtyCell === 'string' && qtyCell.includes(':')) qty = NaN; // "P : S" not expected here
      else qty = toNum(qtyCell);
      const branchRaw = cols.branch != null ? String(row[cols.branch] ?? '').trim() : '';
      const branchNorm = norm(branchRaw);
      if (branchNorm && !branchNames[branchNorm]) branchNames[branchNorm] = branchRaw;
      const key = branchNorm + '|' + code;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(qty);
      rows++;
    }
    const index = new Map();
    let duplicateCodes = 0, ambiguousCodes = 0;
    for (const [key, qtys] of byKey) {
      const valid = qtys.filter((q) => Number.isFinite(q));
      const identical = valid.length === qtys.length && valid.every((q) => q === valid[0]);
      if (qtys.length > 1) duplicateCodes++;
      if (!identical) ambiguousCodes++;
      index.set(key, { qty: identical ? valid[0] : null, count: qtys.length, ambiguous: !identical });
    }
    return {
      index,
      branches: Object.values(branchNames),
      branchNorms: Object.keys(branchNames),
      hasBranchColumn: cols.branch != null,
      columns: cols,
      stats: { rows, skipped, duplicateCodes, ambiguousCodes }
    };
  }
  function lookupBalance(balanceFile, branch, code) {
    if (!balanceFile || !balanceFile.index) return { found: false };
    let e = balanceFile.index.get(norm(branch || '') + '|' + code);
    if (!e && !balanceFile.hasBranchColumn) e = balanceFile.index.get('|' + code);
    if (!e) return { found: false };
    if (e.ambiguous) return { found: true, ambiguous: true };
    return { found: true, qty: e.qty };
  }
  function buildRows(items, meta, opts) {
    const pmCandidate = opts && opts.periodMonths != null ? Number(opts.periodMonths)
      : (meta && meta.periodMonths != null ? Number(meta.periodMonths) : PERIOD_MONTHS);
    const periodMonths = Number.isFinite(pmCandidate) && pmCandidate > 0 ? pmCandidate : PERIOD_MONTHS;
    const balanceFile = opts && opts.balanceFile ? opts.balanceFile : null;
    const rows = [];
    const stats = { total: items.length, noSales: 0, diffCovered: 0, included: 0, negativeBalance: 0, uncertainBalance: 0, missingBalance: 0, ambiguousBalance: 0 };
    const missingBalanceCodes = [];
    const ambiguousBalanceCodes = [];
    for (const it of items) {
      if (!(it.totalQty > 0)) { stats.noSales++; continue; }
      let balRaw;
      if (balanceFile) {
        const lk = lookupBalance(balanceFile, it.branch, it.code);
        if (!lk.found) {
          // No balance row for this code: balance is treated as 0 and
          // the item flows through the normal visibility check (with a
          // positive total it always passes, since diff = total - 0).
          stats.missingBalance++;
          if (missingBalanceCodes.length < 500) missingBalanceCodes.push({ branch: it.branch, code: it.code, name: it.name });
          balRaw = 0;
        } else if (lk.ambiguous) {
          stats.ambiguousBalance++;
          if (ambiguousBalanceCodes.length < 500) ambiguousBalanceCodes.push({ branch: it.branch, code: it.code, name: it.name });
          continue;
        } else {
          balRaw = lk.qty;
        }
      } else {
        balRaw = it.balance || 0;
      }
      const balCalc = Math.max(0, balRaw);
      if (balRaw < 0) stats.negativeBalance++;
      if (!balanceFile && (!it.balanceCertain || !it.balanceExact)) stats.uncertainBalance++;
      const diff = r2(it.totalQty - balCalc);
      if (!(diff > 0)) { stats.diffCovered++; continue; }
      const avgMonthlyRaw = it.totalQty / periodMonths;
      const needed = Math.max(0, Math.round(avgMonthlyRaw - balCalc));
      rows.push({
        branch: it.branch, code: it.code, name: it.name,
        totalSales: r2(it.totalQty), balance: balRaw, diff: diff,
        avgMonthly: Math.round(avgMonthlyRaw), avgMonthlyRaw: r6(avgMonthlyRaw), needed: needed,
        price: it.price || 0, supplier: it.supplier || '',
        lastBuyFrom: '', lastBuyPrice: '', lastBuyPct: '', status: '',
        _certain: it.balanceCertain && it.balanceExact
      });
      stats.included++;
    }
    rows.sort((a, b) => (a.branch < b.branch ? -1 : a.branch > b.branch ? 1 : (Number(a.code) || 0) - (Number(b.code) || 0)));
    return {
      rows, stats, missingBalanceCodes, ambiguousBalanceCodes,
      explain: { periodMonths: periodMonths, rule: 'diff = totalSales - max(0,balance); show when diff > 0; المطلوب = max(0, round(avgMonthlyRaw - max(0,balance))); المتوسط (معروض) = round(totalSales / periodMonths)' }
    };
  }
  function parsePurchases(aoa) {
    if (!aoa || !aoa.length) return new Map();
    let hr = 0, map = detectColumns(aoa[0] || [], PURCHASE_KEYWORDS);
    for (let r = 0; r < Math.min(6, aoa.length); r++) {
      const m = detectColumns(aoa[r] || [], PURCHASE_KEYWORDS);
      if (m.code != null && m.cost != null) { hr = r; map = m; break; }
    }
    const best = new Map();
    for (let r = hr + 1; r < aoa.length; r++) {
      const row = aoa[r] || [];
      const code = codeKey(row[map.code]);
      if (!code) continue;
      const d = map.date != null ? parseDate(row[map.date]) : null;
      const t = d ? d.getTime() : 0;
      const prev = best.get(code);
      if (!prev || t >= prev.t) {
        best.set(code, {
          t, date: d,
          from: map.fromBranch != null ? String(row[map.fromBranch] == null ? '' : row[map.fromBranch]).trim() : '',
          supplier: map.supplier != null ? String(row[map.supplier] == null ? '' : row[map.supplier]).trim() : '',
          cost: toNum(row[map.cost])
        });
      }
    }
    return best;
  }
  function enrichRows(rows, purchases) {
    if (!purchases || !purchases.size) return rows;
    for (const row of rows) {
      const p = purchases.get(String(row.code));
      if (!p) continue;
      row.lastBuyFrom = p.from || p.supplier || '';
      row.lastBuyPrice = p.cost > 0 ? p.cost : '';
      row.lastBuyPct = (p.cost > 0 && row.price > 0) ? r1((p.cost / row.price) * 100) : '';
    }
    return rows;
  }
  const REPORT_COLUMNS = ['الكود', 'الاسم', 'المطلوب', 'السعر', 'الموجود', 'المتوسط', 'اخر شراء من', 'اخر سعر شراء', 'نسبة آخر سعر شراء', 'الحالة'];
  function rowValues(r) {
    return [Number(r.code) || r.code, r.name, r.needed, r.price || '', r.balance, r.avgMonthly, r.lastBuyFrom || '', r.lastBuyPrice === '' ? '' : r.lastBuyPrice, r.lastBuyPct === '' ? '' : r.lastBuyPct, r.status || ''];
  }
  function rowsToAoa(rows) {
    const aoa = [REPORT_COLUMNS.slice()];
    for (const r of rows) aoa.push(rowValues(r));
    return aoa;
  }
  function fillSheet(ws, rows) {
    ws.views = [{ rightToLeft: false, state: 'normal', showGridLines: true }];
    const widths = [7.5546875, 87.77734375, 10.33203125, 10.109375, 9.88671875, 10.44140625, 12.6640625, 13.77734375, 18, 8.109375];
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    const headerFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF00008B' } };
    const headerFont = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    const dataFont = { name: 'Calibri', size: 11 };
    const headerAlign = { horizontal: 'centerContinuous', vertical: 'middle' };
    const centerAlign = { horizontal: 'center', vertical: 'middle' };
    const leftAlign = { horizontal: 'left', vertical: 'middle' };
    const numFmts = ['0', '@', '0', '#,##0.00', '#,##0.00', '0', '@', '@', '@', '@'];
    const centerCols = new Set([0, 2, 3, 4, 5]);
    const hr = ws.getRow(1);
    REPORT_COLUMNS.forEach((h, i) => {
      const c = hr.getCell(i + 1);
      c.value = h; c.font = headerFont; c.fill = headerFill; c.alignment = headerAlign; c.numFmt = numFmts[i];
    });
    rows.forEach((r, idx) => {
      const row = ws.getRow(idx + 2);
      rowValues(r).forEach((v, i) => {
        const c = row.getCell(i + 1);
        c.value = (v === '' || v == null) ? null : v;
        c.font = dataFont;
        c.alignment = centerCols.has(i) ? centerAlign : leftAlign;
        c.numFmt = numFmts[i];
      });
    });
    if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: rows.length + 1, column: 10 } };
    return ws;
  }
  const api = {
    PERIOD_MONTHS, r1, r2, toNum, norm, codeKey, parseDate, parseBalanceCell, deriveFactor, convertBalance,
    detectColumns, findHeaderRow, aggregateSales, buildRows, parseBalanceFile, lookupBalance,
    parsePurchases, enrichRows, rowsToAoa, rowValues, fillSheet, REPORT_COLUMNS, FIELD_KEYWORDS, PURCHASE_KEYWORDS, BALANCE_KEYWORDS
  };
  global.ShortageCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
