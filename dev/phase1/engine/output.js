'use strict';
/*
 * output.js — Excel output layer extracted from
 * reference/original_html_js/index.html (split/kept/download).
 *
 * This is the PRESENTATION/OUTPUT layer, not the calculation engine. It turns
 * the engine's `result` into the 3-sheet workbook. It has NO DOM dependency:
 * values the original read from the DOM (the category-filter and sheet-split
 * inputs) are injected via `opts`, ExcelJS is injected via `opts.ExcelJS`, and
 * instead of triggering a browser download it returns the generated buffer.
 *
 * The sheet-building code is a verbatim copy of the original `download()`;
 * the only substitutions are:
 *   - result            -> function argument
 *   - $('cats').value   -> opts.cats     (and xcats/mcx/mcats likewise)
 *   - new Date()        -> (opts.now || new Date())
 *   - new ExcelJS.Workbook() -> new opts.ExcelJS.Workbook()
 *   - split()/kept()    -> split(result,opts) / kept(result,opts)
 *   - Blob/URL/a.click()-> return { buffer, filename }
 */

const { AR, nameKey } = require('./engine.js');

function kept(result, opts) {
  const sp = id => String(opts[id] == null ? '' : opts[id]).split(/[,،]/).map(AR).filter(x => x), A = sp('cats'), X = sp('xcats'), n = result.O.length, k = [];
  for (let i = 0; i < n; i++) { const c = AR(result.O[i].cat); if ((!A.length || A.some(t => c.includes(t))) && !X.some(t => c.includes(t))) k.push(i) } return k
}

function split(result, opts) {
  const KP = kept(result, opts), L = id => String(opts[id] == null ? '' : opts[id]).split(/[,،]/).map(AR).filter(x => x), MX = L('mcx'), SV = L('mcats'),
    has = (i, T) => { const c = AR(result.O[i].cat); return T.some(t => c.includes(t)) }, mc = [], sev = [], drg = [];
  KP.forEach(i => { if (has(i, MX)) mc.push(i); else if (has(i, SV)) sev.push(i); else drg.push(i) }); return { KP, mc, sev, drg }
}

// ---- Reason translation (English -> Arabic), DISPLAY ONLY ----------------
// Rewrites only the human-readable text of the "السبب" (reason) column into
// Arabic. Numbers, quantities, rates and product/solution names (RINGER,
// SODIUM CHLORIDE) are preserved verbatim. No calculation value is touched.
function translateRate(rs) {
  // "3.8 / 30d" -> "3.8 خلال 30 يوم"
  return String(rs).replace(/(\d+(?:\.\d+)?)\s*\/\s*(\d+)d\b/g, '$1 خلال $2 يوم');
}
function translateBase(w) {
  const s = String(w);
  const map = [
    ['2+ boxes every month: keep 3', 'المبيعات مستمرة (عبوتان أو أكثر شهريًا)؛ الكمية المطلوب الاحتفاظ بها: 3 وحدات'],
    ['sold in one month only: keep 1', 'المبيعات مسجلة في شهر واحد فقط؛ الكمية المطلوب الاحتفاظ بها: وحدة واحدة'],
    ['keep 3 (send max 2)', 'الكمية المطلوب الاحتفاظ بها: 3 وحدات، مع حد أقصى للإرسال: وحدتان'],
    ['keep 3', 'الكمية المطلوب الاحتفاظ بها: 3 وحدات'],
    ['keep 2', 'الكمية المطلوب الاحتفاظ بها: وحدتان'],
    ['keep 1', 'الكمية المطلوب الاحتفاظ بها: وحدة واحدة'],
    ['no sales', 'لا توجد مبيعات خلال فترة التحليل']
  ];
  for (let i = 0; i < map.length; i++) if (s === map[i][0]) return map[i][1];
  return s;
}
function translateW(w) {
  const s = String(w);
  let m;
  if ((m = /^stock enough \(([\s\S]*), (\d+)\)$/.exec(s))) {
    return 'لا يحتاج الصنف إلى استكمال؛ المخزون الحالي كافٍ (' + translateBase(m[1]) + '، الكمية المستهدفة: ' + m[2] + ' وحدة)';
  }
  if ((m = /^([\s\S]+) - (\d+)$/.exec(s))) {
    return translateBase(m[1]) + '، والكمية المستهدفة: ' + m[2] + ' وحدة';
  }
  if ((m = /^stock >= 75% of rate \(([\s\S]*)\)$/.exec(s))) {
    return 'لا يحتاج الصنف إلى استكمال؛ المخزون الحالي يغطي 75% أو أكثر من معدل البيع (' + translateRate(m[1]) + ')';
  }
  if ((m = /^stock covers the rate \(([\s\S]*)\)$/.exec(s))) {
    return 'المخزون الحالي يغطي معدل البيع (' + translateRate(m[1]) + ')';
  }
  if ((m = /^top up to (\d+) \(rate ([\s\S]*)\)$/.exec(s))) {
    return 'الكمية المستهدفة بالمخزون: ' + m[1] + ' وحدة، بناءً على معدل بيع ' + translateRate(m[2]);
  }
  return translateBase(s);
}
function translateReason(why) {
  if (why == null) return why;
  const s = String(why);
  if (!/[A-Za-z]/.test(s)) return s; // already Arabic / empty
  let tag = '';
  const tm = / \(group of (\d+) cards\)$/.exec(s);
  let body = s;
  if (tm) {
    const count = parseInt(tm[1], 10);
    const cardWord = count === 2 ? 'كارتين' : (count + ' كروت');
    tag = ' — الصنف ضمن مجموعة تضم ' + cardWord;
    body = s.slice(0, tm.index);
  }
  let m;
  if ((m = /^solution (RINGER|SODIUM CHLORIDE): ([\s\S]*)$/.exec(body))) {
    return 'محلول ' + m[1] + ': ' + translateW(m[2]) + tag;
  }
  if ((m = /^fixed item: (\d+) x (\d+) \(([\s\S]*)\)$/.exec(body))) {
    return 'صنف ثابت: ' + m[1] + ' × ' + m[2] + ' (' + translateW(m[3]) + ')' + tag;
  }
  if ((m = /^fixed item, branch does not need it \(([\s\S]*)\)$/.exec(body))) {
    return 'صنف ثابت، الفرع لا يحتاجه (' + translateW(m[1]) + ')' + tag;
  }
  if (body === 'blue item') return 'الصنف ضمن قائمة البوشينج' + tag;
  if (body === 'cancelled item') return 'الصنف ملغي ولا يدخل ضمن التوزيع' + tag;
  return translateW(body) + tag;
}

async function generate(result, opts) {
  const { O, R, P, bShown, cur, ml } = result, d = opts.now || new Date(), ds = [String(d.getDate()).padStart(2, '0'), String(d.getMonth() + 1).padStart(2, '0'), d.getFullYear()].join('.');
  const wb = new opts.ExcelJS.Workbook(), sp = split(result, opts);
  const fill = (c, hex) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + hex } } };
  const SEC = ['', 'C6E0B4', 'F8CBAD', 'B4C6E7', 'D9D9D9'], bd = { style: 'thin', color: { argb: 'FF000000' } }, BR = { top: bd, left: bd, bottom: bd, right: bd };
  const cnt = new Map(); sp.KP.forEach(i => { const k = nameKey(O[i].name); cnt.set(k, (cnt.get(k) || 0) + 1) });
  const dup = i => cnt.get(nameKey(O[i].name)) > 1 ? 1 : 0;
  const sheet = (name, idx) => { const ws = wb.addWorksheet(name, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 2 }] });
    const showReason = opts.reasonCols !== false;
    const nm = ml.length, NC = 10 + nm, DC = 11 + nm, L = n => String.fromCharCode(64 + n); const r1Len = showReason ? DC : 9 + nm; const r1 = Array(r1Len).fill(''); r1[2] = 'نواقص ' + bShown + ' ' + ds; r1[8] = 'المبيعات'; ws.addRow(r1);
    const hdr = ['فئة التصنيف', 'الكود', 'الاسم', 'المطلوب', 'السعر', 'الموجود', 'المتوسط', 'رصيد المخزن', ...ml.map(x => x.name), 'ملاحظات'];
    ws.addRow(showReason ? [...hdr, 'السبب', 'مكرر'] : hdr);
    if (nm > 1) ws.mergeCells(1, 9, 1, 8 + nm);
    const xlEscapeRegExp = s => s.replace(/[\\^$.*+?()[\]{}|-]/g, '\\$&');
    const xlPattern = criteria => { let p = ''; for (let i = 0; i < criteria.length; i++) { const ch = criteria[i]; if (ch === '~' && i + 1 < criteria.length) { p += xlEscapeRegExp(criteria[i + 1]); i++; } else if (ch === '*') { p += '.*'; } else if (ch === '?') { p += '.'; } else { p += xlEscapeRegExp(ch); } } return new RegExp('^' + p + '$', 'i'); };
    const countifRaw = name => { const re = xlPattern(String(name)); let c = 0; for (const j of idx) { if (re.test(String(O[j].name))) c++; } return c; };
    idx.forEach(i => { const o = O[i], base = [o.cat, o.code, o.name, P.out[i], o.price, o.ex, o.g === '' ? null : o.g, R[i].wh, ...ml.map(x => R[i].m[x.j]), ''], r = ws.addRow(showReason ? [...base, translateReason(P.why[i]), dup(i)] : base);
      const hex = o.s ? SEC[o.s] : (P.col[i] ? SEC[3] : ''); if (hex) for (let c = 2; c <= 4; c++) fill(r.getCell(c), hex); });
    for (let c = 1; c <= 5; c++) { const x = ws.getCell(2, c); fill(x, '002060'); x.font = { name: 'Calibri', size: 11, color: { argb: 'FFFFFFFF' } } }
    for (let c = 6; c <= 8 + nm; c++) { const x = ws.getCell(2, c); fill(x, '92D050'); x.font = { name: 'Calibri', size: 11 } }
    fill(ws.getCell(2, 9 + nm), '9BC2E6');
    ws.eachRow({ includeEmpty: false }, (row, rn) => { for (let c = 1; c <= (showReason ? NC : 9 + nm); c++) { const x = row.getCell(c); x.font = Object.assign({}, x.font || {}, { name: 'Calibri', size: 11, bold: false }); x.alignment = { horizontal: 'center', vertical: 'middle' }; if (rn >= 2) x.border = BR } });
    if (!showReason) {
      for (let pos = 0; pos < idx.length; pos++) {
        const i = idx[pos];
        const shouldHighlight = countifRaw(O[i].name) > 1 || dup(i) === 1;
        if (shouldHighlight) {
          const rr = 3 + pos;
          const nameCell = ws.getCell(rr, 3);
          fill(nameCell, 'FFC7CE');
          nameCell.font = Object.assign({}, nameCell.font || {}, { color: { argb: 'FF9C0006' } });
        }
      }
    }
    const widths = [18, 9, 46, 9, 9, 9, 9, 12, ...ml.map(() => 9), 14]; if (showReason) widths.push(40);
    widths.forEach((w, i) => ws.getColumn(i + 1).width = w);
    if (showReason) ws.getColumn(DC).hidden = true;
    const last = idx.length + 2; ws.autoFilter = 'A2:' + L(showReason ? NC : 9 + nm) + last;
    if (showReason) {
      for (let rr = 3; rr <= last; rr++) {
        const cell = ws.getCell(rr, NC);
        fill(cell, 'FFF2CC');
        cell.alignment = Object.assign({}, cell.alignment || {}, { readingOrder: 'rtl' });
      }
      if (idx.length) ws.addConditionalFormatting({ ref: 'C3:C' + last, rules: [{ type: 'expression', formulae: ['OR(COUNTIF($C$3:$C$' + last + ',C3)>1,$' + L(DC) + '3=1)'], style: { font: { color: { argb: 'FF9C0006' } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC7CE' } } } }] });
    }
  };
  sheet('ادوية', sp.drg); sheet('مخزن مستحضرات', sp.sev); sheet('Medical Cosmetics', sp.mc);
  const buffer = await wb.xlsx.writeBuffer();
  return { buffer, filename: `نواقص ${bShown} ${ds}.xlsx` };
}

module.exports = { generate, split, kept, translateReason, translateW, translateBase };