'use strict';
/*
 * renderer.js — Modern SaaS dashboard UI (sandboxed).
 * Talks to main ONLY via the restricted window.api bridge. No Node access.
 * All actions (choose / calculate / save) and the classification/validation
 * behavior are unchanged; only presentation is new.
 */

const SLOTS = [
  { key: 'base', label: 'تقرير النواقص', req: true },
  { key: 'bs', label: 'رصيد الفرع', req: true },
  { key: 'wh', label: 'رصيد المخزن', req: true },
  { key: 'sales', label: 'مبيعات الشهر الحالي', req: true },
  { key: 'final', label: 'المبيعات النهائية', req: true },
  { key: 'purch', label: 'المشتريات', req: false },
  { key: 'cosm', label: 'المستحضرات', req: true },
  { key: 'push', label: 'قائمة البوشينج', req: true },
  { key: 'multi', label: 'الكروت المتعددة الأسعار', req: true },
  { key: 'items', label: 'تقرير الأصناف', req: true }
];

const CAT_COLORS = { medicines: 'var(--c-med)', cosmetics: 'var(--c-cos)', medCosmetics: 'var(--c-mc)' };

const VIEW_META = {
  dashboard: ['الرئيسية', 'نظرة عامة على حالة النواقص والطلبية'],
  schedules: ['جداول الفروع', 'اعرف دورة كل فرع'],
  prepare: ['تجهيز الطلبية', 'اختر ملفات الفرع ثم احسب النواقص'],
  results: ['النتائج', 'ملخص الطلبية وقيمتها المالية'],
  comparison: ['مقارنة الفروع', 'قارن نتائج فرعين حسبتهما'],
  shortage: ['إنشاء تقرير النواقص', 'قائمة مراجعة من ملف مبيعات واحد'],
  about: ['حول البرنامج', 'معلومات البرنامج وروابطه']
};

const $ = (id) => document.getElementById(id);
const nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt0 = (n) => nf0.format(Number(n) || 0);
const fmt2 = (n) => nf2.format(Number(n) || 0);
const egp = (n) => fmt2(n) + ' ج.م';

let selected = [];
let lastRun = null;
let busy = false;
let currentView = 'dashboard';
let activityLog = [];
let runHistory = [];
let resSort = { key: 'value', dir: 'desc' };
let resQuery = '';

// Shared Arabic-aware normalization (harakat/tatweel strip, letter unify).
function normalizeAr(s) {
  return (s || '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/* ---------- Toasts ---------- */
function toast(msg, type) {
  const host = $('toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + (type || 'info');
  const ico = type === 'success' ? '✓' : (type === 'error' || type === 'warning') ? '⚠' : 'ℹ';
  el.innerHTML = `<span class="t-ico">${ico}</span><span class="t-msg"></span>`;
  el.querySelector('.t-msg').textContent = msg;
  host.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 320); }, type === 'error' ? 6000 : 3600);
}

/* ---------- Navigation ---------- */
function navigate(view) {
  currentView = view;
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + view));
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.view === view));
  const meta = VIEW_META[view] || ['', ''];
  $('pageTitle').textContent = meta[0];
  $('pageSub').textContent = meta[1];
  const views = $('view-' + view);
  if (views) views.scrollTop = 0;
  const scroller = document.querySelector('.views');
  if (scroller) scroller.scrollTop = 0;
  if (view === 'comparison') renderComparison();
  if (view === 'shortage' && typeof window.initShortageReport === 'function') window.initShortageReport();
}
document.querySelectorAll('.nav-item').forEach((n) => n.addEventListener('click', () => navigate(n.dataset.view)));
document.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => navigate(b.dataset.goto)));

/* ---------- Helpers ---------- */
function bySlot() {
  const m = {};
  for (const f of selected) if (f.slot && !m[f.slot]) m[f.slot] = f;
  return m;
}
function completion() {
  const map = bySlot();
  const req = SLOTS.filter((s) => s.req);
  const present = req.filter((s) => map[s.key]).length;
  return { map, present, reqTotal: req.length, pct: req.length ? Math.round((present / req.length) * 100) : 0 };
}

/* ---------- Prepare: premium file workspace (2.9A/2.9B) ---------- */
// Per-category metadata: distinctive icon + refined tone + accurate Arabic info.
// Descriptions describe what each REAL app slot contains and how the engine
// uses it (verified against engine SPEC/classify) — no invented columns.
const CAT_META = {
  base: { tone: '#2f6bed', icon: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/>',
    use: 'تقرير نواقص الفرع: قائمة الأكواد والأسماء والأرصدة الأساسية — يُحدد الأصناف التي تُحسب نواقصها.', why: 'هو الأساس الذي تُقاس عليه بقية الملفات.' },
  bs: { tone: '#0ea5a4', icon: '<path d="M3 21h18"/><path d="M5 21V7l8-4v18"/><path d="M19 21V11l-6-4"/>',
    use: 'رصيد الفرع الحالي — يُطرح من الاحتياج لتحديد النقص الفعلي.', why: 'يمنع طلب أصناف متوفرة بالفعل بالفرع.' },
  wh: { tone: '#7c3aed', icon: '<path d="M3 21V8l9-5 9 5v13"/><path d="M3 21h18"/><rect x="9" y="13" width="6" height="8"/>',
    use: 'رصيد المخزن الرئيسي — يُضاف إلى المتاح لتقليل النقص.', why: 'يقلل الطلب الزائد ويستفيد من مخزون الجمعية.' },
  sales: { tone: '#0891b2', icon: '<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    use: 'مبيعات الشهر الحالي — مع مدة التعويض لحساب معدل الاستهلاك', why: 'تجعل حجم الطلب متناسبًا مع حركة البيع الفعلية.' },
  final: { tone: '#2563eb', icon: '<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
    use: 'المبيعات النهائية موزعة على الشهور', why: 'تعطي صورة أدق للطلب من شهر واحد.' },
  cosm: { tone: '#a21caf', icon: '<path d="M12 3l1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8z"/><path d="M18 15l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9z"/>',
    use: 'أصناف المستحضرات وأرصدة الفرع', why: 'تضمن توافر المستحضرات وتقلل المخزون الراكد.' },
  push: { tone: '#16a36a', icon: '<path d="M1 3h13v12H1z"/><path d="M14 7h4l3 3v5h-7"/><circle cx="5.5" cy="18" r="1.6"/><circle cx="17.5" cy="18" r="1.6"/>',
    use: 'الأصناف المقرر توريدها ضمن خطة البوشينج', why: 'توضح ما هو جاهز للتوريد وتقلل الخلط مع النواقص.' },
  multi: { tone: '#6366f1', icon: '<path d="M12 2l9 5-9 5-9-5z"/><path d="M3 12l9 5 9-5"/><path d="M3 17l9 5 9-5"/>',
    use: 'الأصناف التي تحمل أكثر من سعر داخل النظام', why: 'تضمن احتساب السعر الصحيح لكل صنف.' },
  items: { tone: '#64748b', icon: '<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h10"/>',
    use: 'بيانات تعريف الأصناف وتصنيفاتها', why: 'تساعد على ربط كل صنف بدلالته الصحيحة.' },
  purch: { tone: '#d97706', icon: '<path d="M6 2l2 4h10l2-4"/><path d="M4 6h16l-1.5 9h-13z"/><path d="M9 19a1 1 0 1 0 .01 0"/><path d="M17 19a1 1 0 1 0 .01 0"/>',
    use: 'المشتريات المعلقة أو الجارية على الفرع', why: 'ملف اختياري؛ لا يتعطل البرنامج عند عدم توفّره.' }
};

function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtSize(bytes) {
  if (bytes == null || !isFinite(bytes)) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(2) + ' MB';
}
function fileForSlot(key) { return selected.find((f) => f.slot === key); }
function slotLabelOf(key) { const s = SLOTS.find((x) => x.key === key); return s ? s.label : ''; }
function setSlotFile(key, file) {
  selected = selected.filter((f) => f.slot !== key);
  selected.push({ name: file.name, path: file.path, slot: key, slotLabel: slotLabelOf(key), size: (file.size != null ? file.size : null) });
}
function removeSlot(key) { selected = selected.filter((f) => f.slot !== key); }

function donutGradient(pct) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  return 'conic-gradient(var(--brand) 0 ' + p + '%, var(--line) ' + p + '% 100%)';
}

function dzHTML(s, f) {
  const meta = CAT_META[s.key] || {};
  const filled = !!f;
  const cls = 'dz ' + (s.req ? 'req' : 'opt') + (filled ? ' filled' : ' empty');
  const badge = '<span class="dz-badge ' + (s.req ? 'req' : 'opt') + '">' + (s.req ? 'مطلوب' : 'اختياري') + '</span>';
  const fileArea = filled
    ? '<div class="dz-fileinfo"><span class="xlsx-ico">XLS</span><span class="dz-fname" title="' + escHtml(f.name) + '">' + escHtml(f.name) + '</span>' + (f.size != null ? '<span class="dz-size">' + fmtSize(f.size) + '</span>' : '') + '</div>'
    : '<span class="dz-ph">اسحب ملف Excel هنا أو اضغط للاختيار</span>';
  const infoRows = [['الاستخدام', meta.use], ['الأهمية', meta.why]]
    .filter((r) => r[1])
    .map((r) => '<div class="dz-info-row"><span class="dz-info-k">' + r[0] + '</span><span class="dz-info-v">' + escHtml(r[1]) + '</span></div>')
    .join('');
  return '' +
    '<div class="' + cls + '" data-slot="' + s.key + '" tabindex="0" role="button" aria-label="' + escHtml(s.label) + '">' +
      '<div class="dz-accent"></div>' +
      '<div class="dz-icon" style="--tone:' + (meta.tone || 'var(--brand)') + '">' +
        '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + (meta.icon || '') + '</svg>' +
      '</div>' +
      '<div class="dz-body">' +
        '<div class="dz-head"><span class="dz-name">' + escHtml(s.label) + '</span>' + badge + '</div>' +
        '<div class="dz-file">' + fileArea + '</div>' +
        (infoRows ? '<div class="dz-info">' + infoRows + '</div>' : '') +
      '</div>' +
      '<div class="dz-actions">' +
        '<button class="btn ghost sm dz-browse" type="button">' + (filled ? 'استبدال' : 'اختيار') + '</button>' +
        (filled ? '<button class="btn ghost sm dz-remove" type="button">إزالة</button>' : '') +
      '</div>' +
    '</div>';
}

function renderWorkspace() {
  const { map } = completion();
  const host = $('slotGrid');
  if (!host) return;
  host.innerHTML = SLOTS.map((s) => dzHTML(s, map[s.key])).join('');
  const known = new Set(SLOTS.map((s) => s.key));
  const unk = selected.filter((f) => !known.has(f.slot));
  const unkEl = $('unk');
  if (unk.length) { unkEl.hidden = false; unkEl.textContent = '⚠ ملفات غير معروفة (لم يتم تصنيفها): ' + unk.map((f) => f.name).join('، '); }
  else unkEl.hidden = true;
}

function updateCompletion() {
  const c = completion();
  const remaining = c.reqTotal - c.present;
  const ps = $('prepSelected'); if (ps) ps.textContent = selected.length;
  const pr = $('prepRemaining'); if (pr) pr.textContent = remaining;
  const pp = $('prepPct'); if (pp) pp.textContent = c.pct + '%';
  const ring = $('prepRing'); if (ring) ring.style.background = donutGradient(c.pct);

  $('completeText').textContent = selected.length
    ? `تم اختيار ${selected.length} ملف — اكتملت ${c.present} من ${c.reqTotal} ملفات مطلوبة (${c.pct}%)`
    : 'لم يتم اختيار ملفات';
  $('completeFill').style.width = c.pct + '%';
  $('clearBtn').disabled = selected.length === 0 || busy;
  $('chooseBtn').disabled = busy;
  $('calcBtn').disabled = !(c.present === c.reqTotal) || busy;
  if (!busy && !lastRun) {
    setProcessing(selected.length ? 0 : -1, { pct: 0, label: selected.length ? 'الملفات جاهزة — اضغط احسب النواقص' : 'جاهز' });
  }
  renderWorkspace();
}

/* ---------- Financial category rows ---------- */
function catRows(fin) {
  const cats = [fin.categories.medicines, fin.categories.cosmetics, fin.categories.medCosmetics];
  const total = fin.overall.value || 0;
  return cats.map((c) => {
    const share = total > 0 ? (c.value / total) * 100 : 0;
    const color = CAT_COLORS[c.key] || 'var(--brand)';
    return `<div class="fin-cat">` +
      `<div><div class="fin-cat-name"><span class="swatch" style="background:${color}"></span>${c.label}</div></div>` +
      `<div class="fin-cat-bar"><div class="fin-cat-fill" style="width:${share}%;background:${color}"></div></div>` +
      `<div style="text-align:end"><div class="fin-cat-val">${egp(c.value)}</div>` +
      `<div class="fin-cat-sub">${fmt0(c.totalQty)} وحدة${c.missingPriceItems ? ' · ' + c.missingPriceItems + ' بدون سعر' : ''}</div></div>` +
      `</div>`;
  }).join('');
}

function missingNote(fin) {
  if (fin.overall.complete) return { show: false };
  return {
    show: true,
    html: `⚠ القيمة المالية غير مكتملة: ${fin.overall.missingPriceItems} صنف بدون سعر صالح/رقمي وتم استبعادها من الإجمالي.`
  };
}

/* ---------- Dashboard ---------- */
function catsOf(fin) {
  return [fin.categories.medicines, fin.categories.cosmetics, fin.categories.medCosmetics];
}

function renderValueDonut(cats, total) {
  const donut = $('valueDonut');
  const legend = $('valueLegend');
  const t = total || 0;
  $('valueDonutTotal').textContent = t > 0 ? fmt0(t) : '0';
  if (t <= 0) {
    donut.style.background = 'var(--surface-2)';
    legend.innerHTML = '<div class="legend-empty">لا توجد قيم مالية</div>';
    return;
  }
  let acc = 0;
  const stops = cats.map((c) => {
    const start = acc;
    acc += (c.value / t) * 360;
    return `${CAT_COLORS[c.key] || 'var(--brand)'} ${start}deg ${acc}deg`;
  });
  donut.style.background = `conic-gradient(${stops.join(',')})`;
  legend.innerHTML = cats.map((c) =>
    `<div class="legend-row"><span class="legend-name"><span class="swatch" style="background:${CAT_COLORS[c.key] || 'var(--brand)'}"></span>${c.label}</span>` +
    `<span class="legend-val">${((c.value / t) * 100).toFixed(1)}%</span></div>`
  ).join('');
}

function renderQtyBars(cats) {
  const host = $('qtyBars');
  const max = Math.max(1, ...cats.map((c) => c.totalQty));
  host.innerHTML = cats.map((c) => {
    const w = (c.totalQty / max) * 100;
    return `<div class="qty-row">` +
      `<div class="qty-head"><span class="qty-name"><span class="swatch" style="background:${CAT_COLORS[c.key] || 'var(--brand)'}"></span>${c.label}</span><span class="qty-val">${fmt0(c.totalQty)}</span></div>` +
      `<div class="qty-track"><div class="qty-fill" style="width:${w}%;background:${CAT_COLORS[c.key] || 'var(--brand)'}"></div></div>` +
      `</div>`;
  }).join('');
}

function renderCompleteness(c, fin) {
  const deg = c.pct * 3.6;
  $('compRing').style.background = `conic-gradient(var(--brand) ${deg}deg, var(--line) ${deg}deg)`;
  $('compPct').textContent = c.pct + '%';
  $('compLabel').textContent = c.pct === 100 ? 'الملفات مكتملة' : 'ملفات ناقصة';
  const parts = [`${c.present}/${c.reqTotal} ملف`];
  parts.push(fin.overall.complete ? 'لا أصناف بدون سعر' : fin.overall.missingPriceItems + ' صنف بدون سعر');
  $('compSub').textContent = parts.join(' · ');
}

function renderInsights(s, fin, cats, c, overallOk) {
  const items = [];
  const byVal = cats.slice().sort((a, b) => b.value - a.value);
  const byQty = cats.slice().sort((a, b) => b.totalQty - a.totalQty);
  if (fin.overall.value > 0) items.push({ type: 'value', txt: `الفئة الأعلى قيمة: <b>${byVal[0].label}</b> (${egp(byVal[0].value)})` });
  items.push({ type: 'qty', txt: `إجمالي الأصناف المطلوبة: <b>${fmt0(s.requiredItems)}</b>` });
  if (fin.overall.totalQty > 0) items.push({ type: 'qty', txt: `الفئة الأكبر كمية: <b>${byQty[0].label}</b> (${fmt0(byQty[0].totalQty)} وحدة)` });
  items.push(fin.overall.complete
    ? { type: 'ok', txt: 'جميع الأصناف المطلوبة لها أسعار صالحة' }
    : { type: 'warn', txt: `يوجد <b>${fin.overall.missingPriceItems}</b> صنف بدون سعر — لم يُحتسب في القيمة` });
  items.push(overallOk
    ? { type: 'ok', txt: 'اكتمال بيانات الطلب: <b>مكتمل</b>' }
    : { type: 'warn', txt: `اكتمال بيانات الطلب: <b>غير مكتمل</b> (ملفات ${c.pct}%)` });
  $('insightsList').innerHTML = items.map((it) =>
    `<div class="insight"><span class="insight-dot ${it.type}"></span><span class="insight-txt">${it.txt}</span></div>`
  ).join('');
}

function nowTime() {
  const d = new Date();
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

/* ==================== Update 2 — Version & Update Checks ==================== */

const VERSION_HISTORY = [
  { version: '0.3.1', date: '16 ديسمبر 2026', notes: [
    'إصلاح نظام التحديث الداخلي واستقرار تشغيل البرنامج.',
    'إصلاح خطأ الإقلاع بسبب مكتبة السجلات المفقودة.',
    'إضافة مؤشر لتقدم تنزيل التحديث وعرض نسبة الإنجاز.',
    'عرض ملاحظات الإصدار بالعربية ورسائل أوضح عند انقطاع الإنترنت أو فشل التنزيل.',
    'تثبيت التحديث وإعادة تشغيل البرنامج عند الضغط على زر التثبيت مع الحفاظ على البيانات والإعدادات.',
    'التحديث التلقائي متاح لنسخة التثبيت (Setup) فقط، مع توضيح ذلك في النسخة المحمولة (Portable).'
  ] },
  { version: '0.3.0', date: 'ديسمبر 2026', notes: [
    'نظام تحديث داخلي حقيقي (In-App Update) باستخدام electron-updater.',
    'تنزيل وتثبيت التحديثات تلقائياً داخل البرنامج بدون متصفح خارجي.',
    'دعم كامل لكل من إصدار Setup (NSIS) وإصدار Portable.',
    'حفظ بيانات المستخدم وإعداداته أثناء التحديث.',
    'إضافة زر "تثبيت التحديث الآن" بعد اكتمال التنزيل.'
  ] },
  { version: '0.2.3', date: 'ديسمبر 2026', notes: [
    'إضافة إنشاء تقرير النواقص.',
    'فصل تقرير النواقص عن محرك تجهيز الطلبية.',
    'تحسين واجهة البرنامج وتجربة الاستخدام.',
    'إعادة تصميم صفحة حول البرنامج.'
  ] },
  { version: '0.2.2', date: '1 ديسمبر 2026', notes: [
    'تحديث جداول ومواعيد الفروع.',
    'تحسين قراءة ملفات البيانات ومطابقة أسماء الأصناف.',
    'إضافة التحكم في نسبة التغطية من 1% إلى 100%.',
    'تحسين تصدير Excel وتجربة تجهيز الطلبيات.'
  ] },
  { version: '0.2.1', date: '25 نوفمبر 2026', notes: [
    'تبسيط التحقق من وجود تحديث جديد وتنزيله من داخل البرنامج، برسائل واضحة بالعربية.'
  ] },
  { version: '0.2.0', date: '25 نوفمبر 2026', notes: [
    'إضافة التحقق من التحديثات من داخل البرنامج وإضافة سجل الإصدارات.'
  ] },
  { version: '0.1.0', date: '24 نوفمبر 2026', notes: [
    'أول إصدار — حساب وإدارة نواقص الفروع، وتصدير Excel، وجداول الفروع ومقارنة النتائج، وجولة تعريفية بالبرنامج.'
  ] }
];

function cmpSemver(a, b) {
  const ta = String(a || '0.0.0').split('.').map(Number);
  const tb = String(b || '0.0.0').split('.').map(Number);
  const n = Math.max(ta.length, tb.length);
  for (let i = 0; i < n; i++) {
    const x = ta[i] || 0;
    const y = tb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function escHtmlAttr(s) { return String(s == null ? '' : s).replace(/"/g, '&quot;'); }

function renderVersionHistory() {
  const host = $('verList');
  if (!host) return;
  host.innerHTML = VERSION_HISTORY.map((v) => {
    const items = (Array.isArray(v.notes) ? v.notes : [v.notes])
      .map((n) => '<li>' + escHtml(n) + '</li>').join('');
    return '<div class="ver-item">' +
      '<div class="ver-item-head"><span class="ver-num">' + escHtml(v.version) + '</span><span class="ver-date">' + escHtml(v.date) + '</span></div>' +
      '<ul class="ver-notes">' + items + '</ul>' +
      '</div>';
  }).join('');
}

let updateState = { checking: false, result: null, downloaded: false, downloading: false, progress: 0 };

function setProgressUI(visible, pct) {
  const wrap = $('updateProgressWrap');
  const bar = $('updateProgressBar');
  const txt = $('updateProgressText');
  if (!wrap || !bar || !txt) return;
  wrap.hidden = !visible;
  if (visible) {
    const v = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    bar.style.width = v + '%';
    txt.textContent = v + '%';
  }
}

function setStatusMessage(status, text, color, isLong) {
  if (!status) return;
  status.textContent = text;
  status.style.color = color;
  status.classList.toggle('is-long', !!isLong);
}

function setUpdateUI(state) {
  const btn = $('checkUpdateBtn');
  const downloadBtn = $('downloadUpdateBtn');
  const installBtn = $('installUpdateBtn');
  const status = $('updateStatus');
  const label = $('checkUpdateLabel');
  const notesHost = $('updateNotes');
  if (!btn || !status || !label) return;
  if (state.checking) {
    btn.disabled = true;
    label.textContent = 'جارٍ التحقق...';
    setStatusMessage(status, '—', 'var(--muted)', false);
    downloadBtn.hidden = true;
    installBtn.hidden = true;
    setProgressUI(false, 0);
    if (notesHost) { notesHost.hidden = true; notesHost.innerHTML = ''; }
    return;
  }
  btn.disabled = false;
  label.textContent = 'التحقق من وجود تحديث جديد';
  const r = state.result;
  if (!r || !r.ok) {
    const msg = (r && (r.arabicMessage || r.message)) || 'تعذر الاتصال بالإنترنت. حاول مرة أخرى';
    setStatusMessage(status, msg, 'var(--warn)', true);
    downloadBtn.hidden = true;
    installBtn.hidden = true;
    setProgressUI(false, 0);
    if (notesHost) { notesHost.hidden = true; notesHost.innerHTML = ''; }
    return;
  }
  if (r.portable && r.supported === false) {
    setStatusMessage(status, r.message || 'النسخة المحمولة (Portable) لا تدعم التحديث التلقائي. التحديث التلقائي متاح فقط لنسخة التثبيت (Setup).', 'var(--muted)', true);
    downloadBtn.hidden = true;
    installBtn.hidden = true;
    setProgressUI(false, 0);
    if (notesHost) { notesHost.hidden = true; notesHost.innerHTML = ''; }
    return;
  }
  if (r.updateAvailable) {
    setStatusMessage(status, 'يوجد تحديث جديد متاح: الإصدار ' + r.latestVersion, 'var(--warn)', false);
    downloadBtn.hidden = false;
    downloadBtn.disabled = false;
    downloadBtn.querySelector('span:last-child').textContent = 'تنزيل التحديث';
    installBtn.hidden = true;
    if (notesHost) renderNotes(r.notes);
  } else if (r.upToDate) {
    setStatusMessage(status, 'أنت تستخدم أحدث إصدار (' + r.currentVersion + ')', 'var(--ok)', false);
    downloadBtn.hidden = true;
    installBtn.hidden = true;
    setProgressUI(false, 0);
    if (notesHost) { notesHost.hidden = true; notesHost.innerHTML = ''; }
  } else {
    setStatusMessage(status, 'أنت تستخدم أحدث إصدار (' + r.currentVersion + ')', 'var(--brand)', false);
    downloadBtn.hidden = true;
    installBtn.hidden = true;
    setProgressUI(false, 0);
    if (notesHost) { notesHost.hidden = true; notesHost.innerHTML = ''; }
  }
  // If update was downloaded, show install button
  if (state.downloaded) {
    downloadBtn.hidden = true;
    installBtn.hidden = false;
    installBtn.disabled = false;
    installBtn.querySelector('span:last-child').textContent = 'تثبيت التحديث الآن';
    setProgressUI(true, 100);
    setStatusMessage(status, 'تم تنزيل التحديث بنجاح — جاهز للتثبيت', 'var(--brand)', false);
  }
}

function renderNotes(notes) {
  const host = $('updateNotes');
  if (!host) return;
  if (!notes || !notes.length) {
    host.hidden = true;
    host.innerHTML = '';
    return;
  }
  host.hidden = false;
  host.innerHTML = '<ul style="margin:8px 0 0 0;padding-inline-start:20px;font-size:12px;color:var(--muted);line-height:1.5">' +
    notes.map((n) => '<li>' + escHtml(n) + '</li>').join('') +
    '</ul>';
}

async function checkForUpdates() {
  if (updateState.checking) return;
  updateState.checking = true;
  updateState.downloaded = false;
  updateState.downloading = false;
  updateState.progress = 0;
  setProgressUI(false, 0);
  setUpdateUI(updateState);
  try {
    const res = await window.api.checkUpdate();
    updateState.result = res;
  } catch (e) {
    updateState.result = { ok: false, error: e && e.message ? e.message : String(e) };
  } finally {
    updateState.checking = false;
    setUpdateUI(updateState);
  }
}

async function downloadUpdate() {
  const downloadBtn = $('downloadUpdateBtn');
  const status = $('updateStatus');
  if (updateState.downloading) return;
  updateState.downloading = true;
  updateState.progress = 0;
  downloadBtn.disabled = true;
  downloadBtn.querySelector('span:last-child').textContent = 'جارٍ التنزيل...';
  setProgressUI(true, 0);
  setStatusMessage(status, 'جارٍ تنزيل التحديث... 0%', 'var(--muted)', false);
  try {
    const res = await window.api.downloadUpdate();
    updateState.downloading = false;
    if (res && res.ok) {
      updateState.downloaded = true;
      updateState.progress = 100;
      setUpdateUI(updateState);
    } else {
      setProgressUI(false, 0);
      const msg = (res && (res.arabicMessage || res.message)) || 'خطأ غير معروف';
      setStatusMessage(status, 'فشل تنزيل التحديث: ' + msg, 'var(--warn)', true);
      downloadBtn.disabled = false;
      downloadBtn.querySelector('span:last-child').textContent = 'إعادة المحاولة';
    }
  } catch (e) {
    updateState.downloading = false;
    setProgressUI(false, 0);
    setStatusMessage(status, 'فشل تنزيل التحديث: ' + (e && e.message ? e.message : String(e)), 'var(--warn)', true);
    downloadBtn.disabled = false;
    downloadBtn.querySelector('span:last-child').textContent = 'إعادة المحاولة';
  }
}

async function installUpdate() {
  const installBtn = $('installUpdateBtn');
  const status = $('updateStatus');
  if (!installBtn) return;
  installBtn.disabled = true;
  installBtn.querySelector('span:last-child').textContent = 'جارٍ التثبيت...';
  setStatusMessage(status, 'جارٍ تثبيت التحديث وإعادة تشغيل البرنامج...', 'var(--muted)', false);
  try {
    const res = await window.api.installUpdate();
    if (res && res.ok) {
      setStatusMessage(status, 'سيتم تثبيت التحديث الآن وإعادة تشغيل البرنامج...', 'var(--ok)', false);
    } else {
      const msg = (res && (res.arabicMessage || res.message)) || 'خطأ غير معروف';
      setStatusMessage(status, 'فشل التثبيت: ' + msg, 'var(--warn)', true);
      installBtn.disabled = false;
      installBtn.querySelector('span:last-child').textContent = 'تثبيت التحديث الآن';
    }
  } catch (e) {
    setStatusMessage(status, 'فشل التثبيت: ' + (e && e.message ? e.message : String(e)), 'var(--warn)', true);
    installBtn.disabled = false;
    installBtn.querySelector('span:last-child').textContent = 'تثبيت التحديث الآن';
  }
}

if (window.api && typeof window.api.onUpdateProgress === 'function') {
  window.api.onUpdateProgress((p) => {
    if (!updateState.downloading) return;
    const pct = Math.max(0, Math.min(100, Math.round(Number(p && p.percent) || 0)));
    updateState.progress = pct;
    setProgressUI(true, pct);
    setStatusMessage($('updateStatus'), 'جارٍ تنزيل التحديث... ' + pct + '%', 'var(--muted)', false);
  });
}

function renderActivity() {
  const host = $('activityList');
  if (!host) return;
  if (!activityLog.length) {
    host.innerHTML = '<div class="activity-empty">لا توجد عمليات بعد. ستظهر هنا نتائج حساباتك وتصديرك.</div>';
    return;
  }
  host.innerHTML = activityLog.slice().reverse().map((a) =>
    `<div class="activity-row">` +
    `<span class="act-time">${a.time}</span>` +
    `<span class="act-branch">${a.branch}</span>` +
    `<span class="act-badge ${a.status === 'فشل' ? 'bad' : 'ok'}">${a.status}</span>` +
    `<span class="act-items">${fmt0(a.items)} صنف</span>` +
    `<span class="act-export ${a.export === 'تم التصدير' ? 'done' : ''}">${a.export}</span>` +
    `</div>`
  ).join('');
}

function logActivity(entry) {
  activityLog.push(entry);
  if (activityLog.length > 30) activityLog.shift();
  renderActivity();
}

function renderDashboard() {
  const has = !!lastRun;
  $('dashEmpty').hidden = has;
  $('dashContent').hidden = !has;
  $('branchChip').hidden = !has;
  renderActivity();
  if (!has) return;

  const s = lastRun.stats;
  const fin = s.financial;
  $('branchChipText').textContent = s.branch;
  flashSkeleton($('dashContent'), 220);

  const cats = catsOf(fin);
  const activeCats = cats.filter((c) => c.totalQty > 0 || c.value > 0 || c.missingPriceItems > 0);

  $('sumTotal').textContent = fmt0(s.totalItems);
  $('sumReq').textContent = fmt0(s.requiredItems);
  $('sumReqFoot').textContent = 'من ' + fmt0(s.totalItems) + ' صنف';
  $('sumQty').textContent = fmt0(fin.overall.totalQty);
  $('sumValue').textContent = fmt2(fin.overall.value);
  $('sumCats').textContent = fmt0(activeCats.length);
  $('sumCatsFoot').textContent = 'من ' + cats.length + ' فئات';

  const c = completion();
  const finOk = fin.overall.complete;
  const overallOk = finOk && c.pct === 100;
  const st = $('sumComplete');
  st.textContent = overallOk ? 'مكتمل' : 'غير مكتمل';
  st.className = 'kpi-num kpi-status ' + (overallOk ? 'st-ok' : 'st-warn');
  $('sumCompleteFoot').textContent = `ملفات ${c.pct}% · ${finOk ? 'أسعار كاملة' : (fin.overall.missingPriceItems + ' بدون سعر')}`;

  renderValueDonut(cats, fin.overall.value);
  renderQtyBars(cats);
  renderCompleteness(c, fin);
  renderInsights(s, fin, cats, c, overallOk);

  $('finTotalValue').textContent = egp(fin.overall.value);
  const badge = $('finBadge');
  if (finOk) { badge.className = 'badge badge-ok'; badge.textContent = 'مكتمل'; }
  else { badge.className = 'badge badge-warn'; badge.textContent = 'غير مكتمل'; }
  const mn = missingNote(fin);
  const fm = $('finMissing');
  fm.hidden = !mn.show;
  if (mn.show) fm.innerHTML = `<span>${mn.html}</span>`;
  $('finCats').innerHTML = catRows(fin);
}

/* ---------- Results ---------- */
function renderResults() {
  const has = !!lastRun;
  $('resEmpty').hidden = has;
  $('resContent').hidden = !has;
  $('navResultBadge').hidden = !has;
  if (!has) return;

  const s = lastRun.stats;
  const fin = s.financial;
  $('navResultBadge').textContent = fmt0(s.requiredItems);
  $('resBranch').textContent = 'الفرع: ' + s.branch;
  $('resFile').textContent = 'الملف: ' + lastRun.filename;
  $('resTotal').textContent = fmt0(s.totalItems);
  $('resReq').textContent = fmt0(s.requiredItems);
  $('resQty').textContent = fmt0(fin.overall.totalQty);
  $('resValue').textContent = egp(fin.overall.value);
  $('resCats').innerHTML = catRows(fin);

  const mn = missingNote(fin);
  const rm = $('resMissing');
  rm.hidden = !mn.show;
  if (mn.show) rm.textContent = mn.html;

  const notes = [];
  if (s.warn && s.warn.length) notes.push('الفرع ملوش الشهور دي في ملف النهائي: ' + s.warn.join('، '));
  if (s.unrecognized && s.unrecognized.length) notes.push('ملفات غير معروفة: ' + s.unrecognized.join('، '));
  if (s.fxAdd) notes.push('أصناف ثابتة مضافة من الملف: ' + s.fxAdd);
  const rw = $('resWarn');
  rw.hidden = notes.length === 0;
  if (notes.length) rw.textContent = '⚠ ' + notes.join(' — ');
  renderResultsExplorer();
}

function sortInd(key) {
  return resSort.key === key ? (resSort.dir === 'asc' ? '▲' : '▼') : '↕';
}

function renderResultsExplorer() {
  if (!lastRun) return;
  const fin = lastRun.stats.financial;
  const total = fin.overall.value || 0;
  const cats = catsOf(fin).map((c) => ({ ...c, share: total > 0 ? (c.value / total) * 100 : 0 }));
  const nq = normalizeAr(resQuery);
  let rows = cats.filter((c) => !nq || normalizeAr(c.label).indexOf(nq) !== -1);
  const dir = resSort.dir === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    if (resSort.key === 'label') return String(a.label).localeCompare(String(b.label), 'ar') * dir;
    return (a[resSort.key] - b[resSort.key]) * dir;
  });

  $('resCounter').textContent = `${rows.length} من ${cats.length} فئة`;
  const wrap = $('resTableWrap');
  flashSkeleton(wrap, 160);
  if (!rows.length) {
    wrap.innerHTML = '<div class="res-empty">لا توجد فئات مطابقة لبحثك.</div>';
    return;
  }
  wrap.innerHTML =
    `<table class="res-table"><thead><tr>` +
    `<th class="sortable" data-sort="label">الفئة <span class="sort-ind">${sortInd('label')}</span></th>` +
    `<th class="sortable" data-sort="totalQty">الكمية <span class="sort-ind">${sortInd('totalQty')}</span></th>` +
    `<th class="sortable" data-sort="value">القيمة <span class="sort-ind">${sortInd('value')}</span></th>` +
    `<th>الحصة</th>` +
    `</tr></thead><tbody>` +
    rows.map((c) =>
      `<tr>` +
      `<td class="rt-name"><span class="swatch" style="background:${CAT_COLORS[c.key] || 'var(--brand)'}"></span>${c.label}</td>` +
      `<td>${fmt0(c.totalQty)}</td>` +
      `<td>${egp(c.value)}</td>` +
      `<td><div class="rt-share"><div class="rt-share-fill" style="width:${Math.max(2, c.share)}%;background:${CAT_COLORS[c.key] || 'var(--brand)'}"></div><span class="rt-share-val">${c.share.toFixed(1)}%</span></div></td>` +
      `</tr>`
    ).join('') +
    `</tbody></table>`;
}

/* ---------- Branch comparison (session aggregates only) ---------- */
// Each run stores ONLY aggregate stats that already live in the renderer.
// Per-item rows are never requested from the main process.
function recordRun(res) {
  const fin = res.stats.financial;
  const cats = catsOf(fin);
  runHistory.push({
    branch: res.stats.branch,
    requiredItems: res.stats.requiredItems,
    totalItems: res.stats.totalItems,
    totalQty: fin.overall.totalQty,
    value: fin.overall.value,
    complete: fin.overall.complete,
    missingPriceItems: fin.overall.missingPriceItems || 0,
    cats: cats.map((c) => ({ key: c.key, label: c.label, totalQty: c.totalQty, value: c.value })),
    time: nowTime(),
    file: res.filename
  });
  if (runHistory.length > 12) runHistory.shift();
  renderComparison();
}

function flashSkeleton(el, ms) {
  if (!el) return;
  el.classList.add('is-loading');
  clearTimeout(el._sk);
  el._sk = setTimeout(() => el.classList.remove('is-loading'), ms || 200);
}

function cmpCol(r, tag) {
  return '' +
    '<div class="cmp-col-head"><span class="cmp-tag">' + tag + '</span><h3>' + r.branch + '</h3>' +
    '<span class="muted">' + r.time + (r.file ? ' · ' + r.file : '') + '</span></div>' +
    '<div class="cmp-kpi-grid">' +
    '<div class="cmp-kpi"><span class="cmp-kpi-val">' + fmt0(r.requiredItems) + '</span><span class="cmp-kpi-lab">أصناف مطلوبة</span></div>' +
    '<div class="cmp-kpi"><span class="cmp-kpi-val">' + fmt0(r.totalItems) + '</span><span class="cmp-kpi-lab">إجمالي الأصناف</span></div>' +
    '<div class="cmp-kpi"><span class="cmp-kpi-val">' + fmt0(r.totalQty) + '</span><span class="cmp-kpi-lab">إجمالي الكمية</span></div>' +
    '<div class="cmp-kpi"><span class="cmp-kpi-val">' + egp(r.value) + '</span><span class="cmp-kpi-lab">القيمة</span></div>' +
    '<div class="cmp-kpi"><span class="cmp-kpi-val">' + (r.complete ? 'مكتمل' : fmt0(r.missingPriceItems) + ' بدون سعر') + '</span><span class="cmp-kpi-lab">حالة الأسعار</span></div>' +
    '</div>';
}

function paintComparison(A, B) {
  $('cmpColA').innerHTML = cmpCol(A, 'الفرع أ');
  $('cmpColB').innerHTML = cmpCol(B, 'الفرع ب');

  const map = {};
  const ensure = (k, label) => (map[k] = map[k] || { key: k, label: label, a: 0, b: 0 });
  A.cats.forEach((c) => ensure(c.key, c.label));
  B.cats.forEach((c) => ensure(c.key, c.label));
  A.cats.forEach((c) => { map[c.key].a = c.value; });
  B.cats.forEach((c) => { map[c.key].b = c.value; });

  const rows = Object.keys(map).map((k) => map[k]);
  const maxV = Math.max(1, ...rows.map((r) => Math.max(r.a, r.b)));

  $('cmpCats').innerHTML = rows.map((r) => {
    const delta = r.b - r.a;
    const dCls = delta > 0 ? 'up' : (delta < 0 ? 'down' : 'eq');
    const dTxt = (delta > 0 ? '+' : '') + fmt2(delta);
    const col = CAT_COLORS[r.key] || 'var(--brand)';
    return '<div class="cmp-cat-row">' +
      '<span class="cmp-cat-name"><span class="swatch" style="background:' + col + '"></span>' + r.label + '</span>' +
      '<div class="cmp-bars">' +
      '<div class="cmp-bar-line"><span class="cmp-bar-tag">أ</span><div class="cmp-bar"><div class="cmp-bar-fill" style="width:' + Math.max(2, (r.a / maxV) * 100) + '%;background:' + col + '"></div></div><span class="cmp-bar-val">' + egp(r.a) + '</span></div>' +
      '<div class="cmp-bar-line"><span class="cmp-bar-tag">ب</span><div class="cmp-bar"><div class="cmp-bar-fill alt" style="width:' + Math.max(2, (r.b / maxV) * 100) + '%;background:' + col + '"></div></div><span class="cmp-bar-val">' + egp(r.b) + '</span></div>' +
      '</div>' +
      '<span class="cmp-delta ' + dCls + '">' + dTxt + ' ج.م</span>' +
      '</div>';
  }).join('');

  $('cmpItems').innerHTML = '<div class="cmp-items-note">تعذّر عرض مقارنة الأصناف المفردة — بيانات الأصناف الخام لا تُرسَل إلى الواجهة (عزل العمليات). استخدم مقارنة الفئات أعلاه.</div>';
  $('cmpItemHint').textContent = '';
}

function renderComparison() {
  const aSel = $('cmpA');
  const bSel = $('cmpB');
  if (!aSel || !bSel) return;
  const hasData = runHistory.length >= 1;
  $('cmpEmpty').hidden = hasData;
  $('cmpContent').hidden = !hasData;
  $('cmpNotice').hidden = false;
  $('cmpNotice').innerHTML = '<span class="cmp-notice-ico">⚠</span><span>مقارنة الأصناف المفردة غير متاحة (لا تُرسَل صفوف الأصناف إلى الواجهة). المقارنة أدناه على مستوى الفئات الإجمالية فقط.</span>';
  if (!hasData) { aSel.innerHTML = ''; bSel.innerHTML = ''; return; }

  const opts = runHistory.map((r, i) =>
    '<option value="' + i + '">#' + (i + 1) + ' · ' + r.branch + ' · ' + r.time + '</option>'
  ).join('');
  const prevA = aSel.value;
  const prevB = bSel.value;
  aSel.innerHTML = opts;
  bSel.innerHTML = opts;
  aSel.value = (prevA !== '' && Number(prevA) < runHistory.length) ? prevA : '0';
  bSel.value = (prevB !== '' && Number(prevB) < runHistory.length) ? prevB : String(runHistory.length - 1);

  const A = runHistory[Number(aSel.value)];
  const B = runHistory[Number(bSel.value)];

  flashSkeleton($('cmpContent'), 180);
  paintComparison(A, B);
}

['cmpA', 'cmpB'].forEach((id) => {
  const el = $(id);
  if (el) el.addEventListener('change', () => {
    const A = runHistory[Number($('cmpA').value)];
    const B = runHistory[Number($('cmpB').value)];
    flashSkeleton($('cmpContent'), 150);
    if (A && B) paintComparison(A, B);
  });
});

/* ---------- Actions: selection ---------- */
const KNOWN_SLOTS = new Set(SLOTS.map((s) => s.key));

// Select All: add/replace each chosen file under its detected category,
// WITHOUT touching categories the user already filled.
$('chooseBtn').addEventListener('click', async () => {
  try {
    const files = await window.api.chooseInputs();
    if (files && files.length) {
      let assigned = 0;
      for (const f of files) {
        if (f.slot && KNOWN_SLOTS.has(f.slot)) { setSlotFile(f.slot, f); assigned++; }
        else { selected = selected.filter((x) => x.path !== f.path); selected.push({ name: f.name, path: f.path, slot: f.slot || '' }); }
      }
      invalidateResults();
      updateCompletion();
      toast(assigned ? ('تم إسناد ' + assigned + ' ملف إلى فئاته') : 'لم يتم التعرّف على أي فئة', assigned ? 'info' : 'warning');
    }
  } catch (e) { toast('خطأ: ' + e.message, 'error'); }
});

$('clearBtn').addEventListener('click', () => {
  selected = [];
  invalidateResults();
  updateCompletion();
  setProgress(0, 'جاهز');
  toast('تم مسح كل الملفات', 'info');
});

// Pick a single file for ONE category (browse button or clicking the zone).
// Other categories are never affected.
async function chooseForSlot(key) {
  try {
    const files = await window.api.chooseInputs();
    if (files && files.length) {
      setSlotFile(key, files[0]);
      invalidateResults();
      updateCompletion();
      toast('تم إسناد الملف إلى: ' + slotLabelOf(key), 'success');
    }
  } catch (e) { toast('خطأ: ' + e.message, 'error'); }
}

// Resolve an absolute path for a dropped File (Electron >=32 uses webUtils).
function resolveDroppedPath(file) {
  // Test seam only (never set in production): lets automated tests inject a
  // path for synthetic drop events, which carry no real filesystem path.
  try {
    if (typeof window.__BALBAA_TEST_PATH__ === 'function') {
      const tp = window.__BALBAA_TEST_PATH__(file);
      if (tp) return tp;
    }
  } catch (e) { /* ignore */ }
  try {
    if (window.electron && window.electron.webUtils && window.electron.webUtils.getPathForFile) {
      const p = window.electron.webUtils.getPathForFile(file);
      if (p) return p;
    }
  } catch (e) { /* ignore */ }
  if (file && file.path) return file.path;
  return '';
}

// Drop a file onto its category zone. Validates the extension, then assigns it
// to THIS slot only — the filename never decides the category.
function handleDroppedFile(key, file) {
  const name = (file && file.name) || '';
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (['xlsx', 'xls', 'xlsm'].indexOf(ext) === -1) {
    toast('صيغة غير مدعومة — اختر ملف ‎.xlsx أو .xls أو .xlsm', 'error');
    return false;
  }
  const path = resolveDroppedPath(file);
  if (!path) { toast('تعذّر تحديد مسار الملف — استخدم زر الاختيار', 'error'); return false; }
  setSlotFile(key, { name, path, size: file.size });
  invalidateResults();
  updateCompletion();
  toast('تمت إضافة الملف إلى: ' + slotLabelOf(key), 'success');
  return true;
}

// Delegated drop-zone interactions (survive every re-render of the grid).
(function wireWorkspace() {
  const grid = $('slotGrid');
  if (!grid) return;
  grid.addEventListener('click', (e) => {
    const dz = e.target.closest('.dz');
    if (!dz) return;
    const key = dz.getAttribute('data-slot');
    if (e.target.closest('.dz-remove')) { removeSlot(key); invalidateResults(); updateCompletion(); toast('تمت إزالة الملف', 'info'); return; }
    if (e.target.closest('.dz-browse')) { chooseForSlot(key); return; }
    if (!e.target.closest('.dz-actions')) chooseForSlot(key);
  });
  grid.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const dz = e.target.closest('.dz');
    if (!dz) return;
    e.preventDefault();
    chooseForSlot(dz.getAttribute('data-slot'));
  });
  grid.addEventListener('dragover', (e) => {
    const dz = e.target.closest('.dz');
    if (!dz) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    dz.classList.add('dragover');
  });
  grid.addEventListener('dragleave', (e) => {
    const dz = e.target.closest('.dz');
    if (dz && !dz.contains(e.relatedTarget)) dz.classList.remove('dragover');
  });
  grid.addEventListener('drop', (e) => {
    const dz = e.target.closest('.dz');
    if (!dz) return;
    e.preventDefault();
    dz.classList.remove('dragover');
    dz.classList.add('drop-anim');
    setTimeout(() => dz.classList.remove('drop-anim'), 450);
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) {
      const ok = handleDroppedFile(dz.getAttribute('data-slot'), file);
      if (!ok) { dz.classList.add('drop-error'); setTimeout(() => dz.classList.remove('drop-error'), 700); }
    } else {
      toast('لم يتم العثور على ملف صالح', 'error');
      dz.classList.add('drop-error');
      setTimeout(() => dz.classList.remove('drop-error'), 700);
    }
  });
})();

function invalidateResults() {
  lastRun = null;
  renderDashboard();
  renderResults();
}

function setProgress(pct, label) {
  $('progBar').style.width = Math.max(0, Math.min(100, pct)) + '%';
  if (label != null) $('progLabel').textContent = label;
}

// Real-staged processing. `pct` is shown only when it reflects real progress
// (file reading); otherwise the bar is indeterminate (no fake percentage).
function setProcessing(activeStep, opts) {
  opts = opts || {};
  document.querySelectorAll('#stepper .step').forEach((el) => {
    const i = Number(el.dataset.step);
    el.classList.remove('done', 'active');
    if (opts.done) { el.classList.add('done'); return; }
    if (i < activeStep) el.classList.add('done');
    else if (i === activeStep) el.classList.add('active');
  });
  const bar = $('progBar');
  const track = bar.parentElement;
  if (opts.indeterminate) {
    if (track) track.classList.add('indeterminate');
    bar.style.width = '40%';
    if (opts.label != null) $('progLabel').textContent = opts.label;
  } else {
    if (track) track.classList.remove('indeterminate');
    setProgress(typeof opts.pct === 'number' ? opts.pct : 0, opts.label);
  }
}

$('calcBtn').addEventListener('click', async () => {
  if (busy) return;
  if (completion().present !== completion().reqTotal) { toast('اختر كل الملفات المطلوبة أولاً', 'error'); return; }
  busy = true;
  $('calcBtn').classList.add('loading');
  $('calcBtn').querySelector('.btn-label').textContent = 'جارٍ الحساب...';
  updateCompletion();
  setProcessing(1, { indeterminate: true, label: 'جارٍ التحقق من الملفات...' });

  const options = { days: Number($('days').value) || 30, partial: $('pc').checked, cs: $('cs').checked, reasonCols: $('reasonCols')?.checked !== false, coveragePct: Number($('coveragePct').value) || 75 };
  // Send the user-assigned category (slot) with each file so the pipeline uses
  // it instead of the filename. Files with no slot fall back to classification.
  const files = selected.filter((f) => f.path).map((f) => ({ path: f.path, slot: f.slot || undefined }));

  try {
    const res = await window.api.run({ files, options });
    lastRun = res;
    recordRun(res);
    setProcessing(4, { done: true });
    setProgress(100, 'اكتملت العملية بنجاح');
    renderDashboard();
    renderResults();
    logActivity({ time: nowTime(), branch: res.stats.branch, status: 'مكتمل', items: res.stats.requiredItems, export: 'لم يتم التصدير' });
    navigate('results');
    toast('تم حساب النواقص بنجاح', 'success');
  } catch (e) {
    setProcessing(-1, { pct: 0, label: 'فشل الحساب' });
    toast('خطأ: ' + (e && e.message ? e.message : e), 'error');
    logActivity({ time: nowTime(), branch: '—', status: 'فشل', items: 0, export: '—' });
  } finally {
    busy = false;
    $('calcBtn').classList.remove('loading');
    $('calcBtn').querySelector('.btn-label').textContent = 'احسب النواقص';
    updateCompletion();
  }
});

$('saveBtn').addEventListener('click', async () => {
  if (!lastRun) return;
  $('saveBtn').disabled = true;
  try {
    const res = await window.api.save();
    if (res && res.canceled) { toast('تم إلغاء الحفظ', 'info'); return; }
    if (res && res.ok) {
      toast('تم حفظ الملف بنجاح', 'success');
      const last = activityLog[activityLog.length - 1];
      if (last && last.export === 'لم يتم التصدير') { last.export = 'تم التصدير'; renderActivity(); }
      else logActivity({ time: nowTime(), branch: lastRun.stats.branch, status: 'تصدير', items: lastRun.stats.requiredItems, export: 'تم التصدير' });
    }
  } catch (e) { toast('خطأ أثناء الحفظ: ' + e.message, 'error'); }
  finally { $('saveBtn').disabled = false; }
});

/* ---------- Quick actions ---------- */
function handleQuick(act) {
  if (act === 'new') {
    selected = [];
    invalidateResults();
    updateCompletion();
    navigate('prepare');
    toast('تم بدء طلب جديد', 'info');
  } else if (act === 'choose') {
    navigate('prepare');
    $('chooseBtn').click();
  } else if (act === 'results') {
    if (lastRun) navigate('results');
    else { navigate('prepare'); toast('لا توجد نتائج بعد — اختر الملفات ثم احسب', 'warning'); }
  } else if (act === 'download') {
    if (lastRun) $('saveBtn').click();
    else toast('لا يوجد ملف لتنزيله بعد', 'warning');
  } else if (act === 'schedules') {
    navigate('schedules');
  }
}
document.querySelectorAll('[data-qa]').forEach((b) => b.addEventListener('click', () => handleQuick(b.dataset.qa)));

/* ---------- Results explorer events ---------- */
$('resSearch').addEventListener('input', (e) => { resQuery = e.target.value; renderResultsExplorer(); });
$('resClearBtn').addEventListener('click', () => {
  resQuery = '';
  resSort = { key: 'value', dir: 'desc' };
  $('resSearch').value = '';
  renderResultsExplorer();
});
$('resTableWrap').addEventListener('click', (e) => {
  const th = e.target.closest('th[data-sort]');
  if (!th) return;
  const key = th.getAttribute('data-sort');
  if (resSort.key === key) resSort.dir = resSort.dir === 'asc' ? 'desc' : 'asc';
  else { resSort.key = key; resSort.dir = key === 'label' ? 'asc' : 'desc'; }
  renderResultsExplorer();
});

window.api.onProgress((p) => {
  if (p.stage === 'reading') {
    const pct = Math.round((p.index / Math.max(1, p.total)) * 100);
    setProcessing(1, { pct, label: `قراءة وتحقق: ${p.name} (${p.index}/${p.total})` });
  } else if (p.stage === 'calculating') setProcessing(2, { indeterminate: true, label: 'معالجة البيانات...' });
  else if (p.stage === 'writing') setProcessing(3, { indeterminate: true, label: 'تجهيز النتائج وملف Excel...' });
});

/* ---------- Init ---------- */
window.api.appInfo().then((info) => {
  $('ver').textContent = 'الإصدار ' + info.version;
  $('aboutVer').textContent = info.version;
  if (info.portable) {
    const status = $('updateStatus');
    const btn = $('checkUpdateBtn');
    if (btn) { btn.disabled = true; btn.title = 'التحديث التلقائي غير متاح للنسخة المحمولة'; }
    setStatusMessage(status, 'النسخة المحمولة (Portable): التحديث التلقائي متاح فقط لنسخة التثبيت (Setup).', 'var(--muted)', true);
  }
  renderVersionHistory();
}).catch(() => { renderVersionHistory(); });

// Coverage percentage slider - restore from localStorage
(function initCoveragePct() {
  const el = $('coveragePct');
  const valEl = $('coveragePctValue');
  if (!el || !valEl) return;
  let saved = 75;
  try { const s = localStorage.getItem("balbaa_coveragePct"); if (s !== null) { const n = Number(s); if (isFinite(n) && n >= 1 && n <= 100) saved = Math.round(n); } } catch (_) {}
  el.value = saved;
  valEl.textContent = saved + "%";
  el.addEventListener("input", () => {
    const v = Math.round(Number(el.value));
    valEl.textContent = v + "%";
    try { localStorage.setItem("balbaa_coveragePct", String(v)); } catch (_) {}
  });
})();


$('checkUpdateBtn').addEventListener('click', checkForUpdates);
$('downloadUpdateBtn').addEventListener('click', downloadUpdate);
$('installUpdateBtn').addEventListener('click', installUpdate);

updateCompletion();
renderDashboard();
renderResults();
navigate('dashboard');

/* ==================== Phase 2.7 — Branch Schedules ==================== */
(function initSchedules() {
  const S = window.BALBAA_SCHEDULES;
  if (!S) return;

  const AR_DAY = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

  // Independent branch -> [weekday names] maps for each dataset.
  function buildMap(dataset, days) {
    const m = {};
    for (const d of days) for (const b of dataset[d]) (m[b] = m[b] || []).push(d);
    return m;
  }
  const prepMap = buildMap(S.prep, S.prepDays);
  const arrMap = buildMap(S.arrival, S.arrivalDays);
  const allBranches = Array.from(new Set(Object.keys(prepMap).concat(Object.keys(arrMap))))
    .sort((a, b) => a.localeCompare(b, 'ar'));

  let selectedBranch = null;
  let tableMode = false;

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Arabic-aware normalization for forgiving search.
  function normalizeAr(s) {
    return (s || '')
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // harakat + tatweel
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  // ---- Date math (REAL local system date; no hardcoded example dates) ----
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dayIdx = (names) => (names || []).map((n) => S.dayIndex[n]).filter((x) => x != null);
  // Nearest occurrence on/after base (today counts if it matches).
  function nextOccurrence(base, idxs) {
    const d = startOfDay(base);
    for (let i = 0; i < 7; i++) {
      if (idxs.indexOf(d.getDay()) !== -1) return new Date(d);
      d.setDate(d.getDate() + 1);
    }
    return null;
  }
  // First occurrence STRICTLY AFTER base.
  function firstAfter(base, idxs) {
    const d = startOfDay(base);
    for (let i = 1; i <= 14; i++) {
      const t = new Date(d);
      t.setDate(d.getDate() + i);
      if (idxs.indexOf(t.getDay()) !== -1) return t;
    }
    return null;
  }
  function fmtDate(d) {
    if (!d) return '—';
    const ymd = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    return AR_DAY[d.getDay()] + ' · ' + ymd;
  }

  // ---- Render (two independent datasets, never merged) ----
  function dayCards(dataset, days) {
    return days.map((day) => {
      const items = dataset[day] || [];
      const chips = items.map((b) =>
        '<button type="button" class="branch-chip' + (b === selectedBranch ? ' active' : '') + '" data-branch="' + esc(b) + '">' + esc(b) + '</button>'
      ).join('');
      const sel = selectedBranch && items.indexOf(selectedBranch) !== -1;
      return '<div class="day-card' + (sel ? ' has-selection' : '') + '">' +
        '<div class="day-card-head"><span class="day-name">' + day + '</span><span class="day-count">' + items.length + ' فرع</span></div>' +
        '<div class="chip-row">' + chips + '</div></div>';
    }).join('');
  }
  function dayTable(dataset, days) {
    const rows = days.map((day) => {
      const items = dataset[day] || [];
      const chips = items.map((b) =>
        '<button type="button" class="tchip' + (b === selectedBranch ? ' active' : '') + '" data-branch="' + esc(b) + '">' + esc(b) + '</button>'
      ).join('');
      return '<tr' + (selectedBranch && items.indexOf(selectedBranch) !== -1 ? ' class="row-selected"' : '') + '><td class="day-cell">' + day + '</td><td class="count-cell">' + items.length + '</td><td>' + chips + '</td></tr>';
    }).join('');
    return '<table class="sched-table"><thead><tr><th>اليوم</th><th>عدد الفروع</th><th>الفروع</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }
  function renderSchedules() {
    const prepHost = $('prepGrid');
    const arrHost = $('arrGrid');
    if (tableMode) {
      prepHost.innerHTML = dayTable(S.prep, S.prepDays);
      arrHost.innerHTML = dayTable(S.arrival, S.arrivalDays);
    } else {
      prepHost.innerHTML = dayCards(S.prep, S.prepDays);
      arrHost.innerHTML = dayCards(S.arrival, S.arrivalDays);
    }
  }

  // ---- Detail panel ----
  function renderDetail() {
    const empty = $('schedDetailEmpty');
    const missing = $('schedDetailMissing');
    const body = $('schedDetailBody');
    const detail = $('schedDetail');
    if (!selectedBranch) {
      empty.hidden = false; missing.hidden = true; body.hidden = true;
      detail.classList.remove('has-branch');
      return;
    }
    const prepDays = prepMap[selectedBranch];
    const arrDays = arrMap[selectedBranch];
    if (!prepDays && !arrDays) {
      empty.hidden = true; missing.hidden = false; body.hidden = true;
      $('schedMissingTitle').textContent = selectedBranch;
      detail.classList.add('has-branch');
      return;
    }
    empty.hidden = true; missing.hidden = true; body.hidden = false;
    detail.classList.add('has-branch');
    $('detailName').textContent = selectedBranch;

    $('detailPrep').innerHTML = prepDays
      ? prepDays.map((d) => '<span class="dchip">' + d + '</span>').join('')
      : '<span class="dchip none">لا يوجد</span>';
    $('detailArr').innerHTML = arrDays
      ? arrDays.map((d) => '<span class="dchip">' + d + '</span>').join('')
      : '<span class="dchip none">لا يوجد</span>';

    const today = new Date();
    let nextPrepTxt = '—';
    let nextArrTxt = '—';
    if (prepDays) {
      const np = nextOccurrence(today, dayIdx(prepDays));
      nextPrepTxt = fmtDate(np);
      if (arrDays) {
        const na = np ? firstAfter(np, dayIdx(arrDays)) : null;
        nextArrTxt = na ? fmtDate(na) : '—';
      } else {
        nextArrTxt = 'لا يوجد جدول وصول';
      }
    } else {
      nextPrepTxt = 'لا يوجد جدول تجهيز';
    }
    $('detailNextPrep').textContent = nextPrepTxt;
    $('detailNextArr').textContent = nextArrTxt;
  }

  // ---- Search (immediate, Arabic partial matching) ----
  function renderSearchResults() {
    const input = $('schedSearch');
    const host = $('schedResults');
    const q = normalizeAr(input.value);
    if (!q) { host.hidden = true; host.innerHTML = ''; return; }
    const matches = allBranches.filter((b) => normalizeAr(b).indexOf(q) !== -1);
    host.hidden = false;
    if (!matches.length) { host.innerHTML = '<div class="sr-empty">لا نتائج مطابقة</div>'; return; }
    host.innerHTML = matches.slice(0, 40).map((b) => {
      const tags = [];
      if (prepMap[b]) tags.push('<span class="sr-mini prep">ت</span>');
      if (arrMap[b]) tags.push('<span class="sr-mini arr">و</span>');
      return '<button type="button" class="sr-item" data-branch="' + esc(b) + '">' + esc(b) +
        '<span class="sr-tag">' + tags.join('') + '</span></button>';
    }).join('');
  }

  function selectBranch(b) {
    selectedBranch = b;
    renderSchedules();
    renderDetail();
  }

  // ---- Events ----
  $('prepGrid').addEventListener('click', (e) => {
    const t = e.target.closest('[data-branch]');
    if (t) selectBranch(t.getAttribute('data-branch'));
  });
  $('arrGrid').addEventListener('click', (e) => {
    const t = e.target.closest('[data-branch]');
    if (t) selectBranch(t.getAttribute('data-branch'));
  });
  $('schedResults').addEventListener('click', (e) => {
    const t = e.target.closest('[data-branch]');
    if (!t) return;
    const b = t.getAttribute('data-branch');
    $('schedSearch').value = b;
    $('schedResults').hidden = true;
    selectBranch(b);
  });
  $('schedSearch').addEventListener('input', renderSearchResults);
  $('schedViewBtn').addEventListener('click', () => {
    tableMode = !tableMode;
    $('schedViewBtn').textContent = tableMode ? 'عرض بطاقات' : 'عرض جدولي';
    renderSchedules();
  });

  // ---- Summary ----
  $('schedTotal').textContent = allBranches.length;
  $('schedPrepDays').textContent = S.prepDays.length;
  $('schedArrDays').textContent = S.arrivalDays.length;

  renderSchedules();
  renderDetail();
})();

// Public handle for the onboarding tour + automated tests.
window.BalbaaApp = {
  navigate: (v) => navigate(v),
  getView: () => currentView,
  getRuns: () => runHistory.slice(),
  renderComparison: () => renderComparison(),
  // Phase 2.9 test/selection hooks (category is always explicit, never the filename).
  selectFile: (slot, file) => { setSlotFile(slot, file); invalidateResults(); updateCompletion(); return true; },
  removeSlot: (slot) => { removeSlot(slot); invalidateResults(); updateCompletion(); },
  clearAll: () => { selected = []; invalidateResults(); updateCompletion(); },
  getSlots: () => SLOTS.map((s) => { const f = fileForSlot(s.key); return { key: s.key, label: s.label, req: s.req, name: f ? f.name : '', path: f ? f.path : '' }; }),
  getSelected: () => selected.map((f) => ({ slot: f.slot, name: f.name, path: f.path }))
};