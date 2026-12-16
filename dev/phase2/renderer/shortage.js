'use strict';
/*
 * shortage.js — Renderer UI for the standalone shortage report feature.
 * File reading, analysis and Excel generation all happen in the main
 * process (shortage:build / shortage:save); this script only collects
 * the user-chosen paths through the webUtils bridge and renders results.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => (n == null || n === '') ? '—' : Number(n).toLocaleString('en-US');

  const state = {
    bound: false,
    salesPath: null,
    balancePath: null,
    purchasesPath: null,
    built: false
  };

  function showError(msg) {
    const b = $('shrError');
    if (!b) return;
    b.textContent = msg;
    b.hidden = false;
  }
  function clearError() {
    const b = $('shrError');
    if (b) { b.hidden = true; b.textContent = ''; }
  }
  function toastSafe(msg, type) {
    if (typeof window.toast === 'function') window.toast(msg, type);
  }

  function filePathOf(file) {
    if (window.electron && window.electron.webUtils && typeof window.electron.webUtils.getPathForFile === 'function') {
      return window.electron.webUtils.getPathForFile(file) || '';
    }
    return '';
  }

  function onFileChosen(inputId, labelId, key) {
    const input = $(inputId);
    const f = input && input.files && input.files[0];
    const lbl = $(labelId);
    if (!f) return;
    const p = filePathOf(f);
    if (!p) {
      showError('تعذر تحديد مسار الملف المختار. اختر الملف مرة أخرى.');
      return;
    }
    state[key] = p;
    clearError();
    if (lbl) {
      lbl.textContent = f.name + '  (' + Math.round(f.size / 1024) + ' KB)';
      lbl.classList.remove('empty');
    }
    if (key === 'purchasesPath') $('shrClearPurchBtn').hidden = false;
    $('shrBuildBtn').disabled = !(state.salesPath && state.balancePath);
    invalidateBuild();
  }

  function invalidateBuild() {
    state.built = false;
    $('shrSaveBtn').disabled = true;
    const rc = $('shrResultCard');
    if (rc) rc.hidden = true;
    $('shrStatus').textContent = '';
  }

  function statCells(pairs) {
    return pairs.map(function (c) {
      return '<div class="shr-stat"><div class="shr-stat-k">' + c[0] + '</div><div class="shr-stat-v">' + c[1] + '</div></div>';
    }).join('');
  }

  function renderSummary(meta) {
    const cells = [
      ['صفوف البيانات (حركات)', fmt(meta.movements)],
      ['أصناف بعد التجميع', fmt(meta.itemCount)],
      ['الفروع', (meta.branches || []).join('، ') || '—'],
      ['فترة الحساب', fmt(meta.periodMonths) + ' شهور']
    ];
    $('shrSummaryGrid').innerHTML = statCells(cells);
    const notes = [];
    if (meta.requiredMissing && meta.requiredMissing.length) {
      notes.push('<div class="shr-error">أعمدة أساسية مفقودة في ملف المبيعات: ' + meta.requiredMissing.join('، ') + ' — لن يعمل الحساب بشكل صحيح.</div>');
    }
    if (meta.ambiguousBalanceCount) {
      const codes = (meta.ambiguousBalanceCodes || []).map(function (c) { return c.code; }).join('، ');
      notes.push('<div class="shr-warn">يوجد ' + fmt(meta.ambiguousBalanceCount) + ' صنف له أكثر من سجل رصيد بكميات مختلفة في ملف الرصيد، فلم يُدرج في التقرير حتى تتم مراجعته. الأكواد: ' + (codes || '—') + '</div>');
    }
    $('shrSummaryNotes').innerHTML = notes.join('');
    $('shrSummaryCard').hidden = false;
  }

  function renderResult(res) {
    const meta = res.meta;
    const cells = [
      ['صفوف البيانات (حركات)', fmt(meta.movements)],
      ['أصناف بعد التجميع', fmt(meta.itemCount)],
      ['الفروع', (meta.branches || []).join('، ') || '—'],
      ['فترة الحساب', fmt(meta.periodMonths) + ' شهور']
    ];
    $('shrResultGrid').innerHTML = statCells(cells);

    const aoa = res.previewAoa || [];
    const header = aoa[0] || [];
    $('shrPreviewHead').innerHTML = header.map(function (h) { return '<th>' + h + '</th>'; }).join('');
    const body = aoa.slice(1);
    $('shrPreviewBody').innerHTML = body.map(function (row) {
      return '<tr>' + row.map(function (v, i) {
        const cls = (i >= 2 && i <= 5) ? ' class="shr-num"' : '';
        const txt = (v === '' || v == null) ? '—' : String(v);
        return '<td' + cls + '>' + txt + '</td>';
      }).join('') + '</tr>';
    }).join('');

    const shown = body.length;
    $('shrPreviewNote').innerHTML = (res.totalRows > shown
      ? 'يتم عرض أول ' + fmt(shown) + ' صف من ' + fmt(res.totalRows)
      : 'عرض الكل: ' + fmt(res.totalRows) + ' صف');

    $('shrResultCard').hidden = false;
  }

  async function onBuild() {
    clearError();
    if (!state.salesPath) { showError('اختر ملف المبيعات أولًا.'); return; }
    if (!state.balancePath) { showError('اختر ملف رصيد الفرع أولًا — إنه مطلوب لإعداد التقرير.'); return; }
    const periodMonths = Number($('shrPeriod').value);
    if (!Number.isFinite(periodMonths) || !(periodMonths > 0) || periodMonths > 60) {
      showError('عدد شهور الفترة غير صالح (يجب أن يكون أكبر من صفر وألا يتجاوز 60).');
      return;
    }
    const btn = $('shrBuildBtn');
    btn.disabled = true;
    $('shrStatus').textContent = 'جارٍ إنشاء التقرير…';
    try {
      const res = await window.api.shortageBuild({
        salesPath: state.salesPath,
        balancePath: state.balancePath,
        purchasesPath: state.purchasesPath || null,
        periodMonths: periodMonths
      });
      state.built = true;
      $('shrSaveBtn').disabled = res.totalRows === 0;
      $('shrStatus').textContent = 'تم إنشاء التقرير: ' + fmt(res.totalRows) + ' صنف. الاسم المقترح للحفظ: ' + res.filename;
      renderSummary(res.meta);
      renderResult(res);
      toastSafe('تم إنشاء تقرير النواقص', 'success');
    } catch (err) {
      showError('تعذر إنشاء التقرير: ' + (err && err.message ? err.message : err));
      $('shrStatus').textContent = '';
    } finally {
      btn.disabled = !(state.salesPath && state.balancePath);
    }
  }

  async function onSave() {
    clearError();
    if (!state.built) { showError('أنشئ التقرير أولًا.'); return; }
    try {
      const res = await window.api.shortageSave();
      if (res && res.ok) {
        $('shrStatus').textContent = 'تم حفظ التقرير: ' + res.path;
        toastSafe('تم حفظ تقرير النواقص', 'success');
      } else if (res && res.canceled) {
        $('shrStatus').textContent = 'تم إلغاء الحفظ.';
      }
    } catch (err) {
      showError('تعذر حفظ التقرير: ' + (err && err.message ? err.message : err));
    }
  }

  function initShortageReport() {
    if (state.bound) return;
    state.bound = true;

    $('shrPickSalesBtn').addEventListener('click', function () { $('shrSalesInput').click(); });
    $('shrPickBalanceBtn').addEventListener('click', function () { $('shrBalanceInput').click(); });
    $('shrPickPurchBtn').addEventListener('click', function () { $('shrPurchInput').click(); });
    $('shrSalesInput').addEventListener('change', function () { onFileChosen('shrSalesInput', 'shrSalesName', 'salesPath'); });
    $('shrBalanceInput').addEventListener('change', function () { onFileChosen('shrBalanceInput', 'shrBalanceName', 'balancePath'); });
    $('shrPurchInput').addEventListener('change', function () { onFileChosen('shrPurchInput', 'shrPurchName', 'purchasesPath'); });
    $('shrClearPurchBtn').addEventListener('click', function () {
      state.purchasesPath = null;
      $('shrPurchInput').value = '';
      const lbl = $('shrPurchName');
      lbl.textContent = 'بدون ملف مشتريات: ستظل أعمدة «آخر شراء» فارغة';
      lbl.classList.add('empty');
      $('shrClearPurchBtn').hidden = true;
      invalidateBuild();
    });
    $('shrPeriod').addEventListener('input', invalidateBuild);
    $('shrBuildBtn').addEventListener('click', onBuild);
    $('shrSaveBtn').addEventListener('click', onSave);
  }

  window.initShortageReport = initShortageReport;
})();
