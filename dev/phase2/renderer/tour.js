'use strict';
/*
 * tour.js — Splash screen + Arabic RTL onboarding tour.
 * Runs entirely in the sandboxed renderer. Uses localStorage to remember
 * whether the splash and tour were already shown (never repeats every launch).
 * Navigates via window.BalbaaApp (set by renderer.js).
 */
(function () {
  const KEY_SPLASH = 'balbaa.splash.seen';
  const KEY_TOUR = 'balbaa.tour.done';

  const $ = (id) => document.getElementById(id);

  function readFlag(k) {
    try { return localStorage.getItem(k) === '1'; } catch (e) { return false; }
  }
  function setFlag(k) {
    try { localStorage.setItem(k, '1'); } catch (e) { /* ignore */ }
  }

  /* ---------------- Splash ---------------- */
  const splash = $('splash');
  const splashStart = $('splashStartBtn');
  const splashSkip = $('splashSkipBtn');

  function hideSplash() {
    if (splash) splash.hidden = true;
  }

  if (splashStart) {
    splashStart.addEventListener('click', () => {
      setFlag(KEY_SPLASH);
      hideSplash();
      startTour();
    });
  }
  if (splashSkip) {
    splashSkip.addEventListener('click', () => {
      setFlag(KEY_SPLASH);
      setFlag(KEY_TOUR);
      hideSplash();
    });
  }

  /* ---------------- Tour steps ---------------- */
  // `view` navigates first; `sel` is the element to highlight (must exist).
  const STEPS = [
    { view: 'dashboard', sel: '#view-dashboard .qa-grid', title: 'لوحة التحكم', text: 'نظرة سريعة على حالة النواقص، القيمة الإجمالية، واكتمال الملفات.' },
    { view: 'dashboard', sel: '.sidebar .nav', title: 'شريط التنقل', text: 'تنقّل بين الرئيسية، جداول الفروع، تجهيز الطلبية، النتائج، مقارنة الفروع، وتقرير النواقص.' },
    { view: 'dashboard', sel: '[data-qa="new"]', title: 'طلب جديد', text: 'ابدأ طلبية جديدة بمسح الملفات والنتائج الحالية.' },
    { view: 'prepare', sel: '#chooseBtn', title: 'اختيار الملفات', text: 'اختر ملفات الفرع المطلوبة (تقرير النواقص، الأرصدة، المبيعات، ...).' },
    { view: 'prepare', sel: '#calcBtn', title: 'احتساب النواقص', text: 'اضبط الأيام والخيارات ثم اضغط احتساب. تظهر المراحل أثناء التنفيذ.' },
    { view: 'results', sel: '.nav-item[data-view="results"]', title: 'النتائج', text: 'راجع ملخص الأصناف والكميات والقيمة المالية، وابحث بين الفئات.' },
    { view: 'dashboard', sel: '[data-qa="download"]', title: 'تصدير Excel', text: 'احفظ النتيجة كملف Excel بنفس التنسيق المعتمد دون أي تغيير.' },
    { view: 'schedules', sel: '#prepGrid', title: 'جداول الفروع', text: 'اعرف أيام تجهيز ووصول كل فرع، مع بحث فوري بالأسماء.' },
    { view: 'comparison', sel: '#view-comparison .card', title: 'مقارنة الفروع', text: 'قارن نتائج فرعين على مستوى الفئات والأصناف.' },
    { view: 'shortage', sel: '#view-shortage .card', title: 'إنشاء تقرير النواقص', text: 'اختر ملف مبيعات لإنشاء قائمة مراجعة — مستقل عن تجهيز الطلبية.' }
  ];

  const root = $('tourRoot');
  const backdrop = $('tourBackdrop');
  const spotlight = $('tourSpotlight');
  const card = $('tourCard');
  const elTitle = $('tourTitle');
  const elText = $('tourText');
  const elDots = $('tourDots');
  const btnPrev = $('tourPrevBtn');
  const btnNext = $('tourNextBtn');
  const btnSkip = $('tourSkipBtn');
  const btnReplay = $('replayTourBtn');

  let idx = 0;
  let active = false;

  function renderDots() {
    if (!elDots) return;
    elDots.innerHTML = STEPS.map((_, i) =>
      '<span class="tour-dot' + (i === idx ? ' active' : '') + '"></span>'
    ).join('');
  }

  function place() {
    const step = STEPS[idx];
    let target = null;
    try { target = document.querySelector(step.sel); } catch (e) { target = null; }

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let rect = null;
    if (target) {
      const r = target.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < vh) rect = r;
    }

    if (spotlight) {
      if (rect) {
        const pad = 8;
        const left = Math.max(0, rect.left - pad);
        const top = Math.max(0, rect.top - pad);
        const width = Math.min(vw, rect.width + pad * 2);
        const height = Math.min(vh, rect.height + pad * 2);
        spotlight.style.display = 'block';
        spotlight.style.left = left + 'px';
        spotlight.style.top = top + 'px';
        spotlight.style.width = width + 'px';
        spotlight.style.height = height + 'px';
      } else {
        spotlight.style.display = 'none';
      }
    }

    if (card) {
      card.style.visibility = 'hidden';
      // Measure card after layout.
      const cw = card.offsetWidth || 340;
      const ch = card.offsetHeight || 180;
      let left, top;
      if (rect) {
        left = rect.left + rect.width / 2 - cw / 2;
        // Prefer below the target; otherwise above.
        if (rect.bottom + ch + 24 <= vh) top = rect.bottom + 14;
        else top = rect.top - ch - 14;
      } else {
        left = vw / 2 - cw / 2;
        top = vh / 2 - ch / 2;
      }
      left = Math.max(12, Math.min(left, vw - cw - 12));
      top = Math.max(12, Math.min(top, vh - ch - 12));
      card.style.left = left + 'px';
      card.style.top = top + 'px';
      card.style.visibility = 'visible';
    }
  }

  function showStep() {
    const step = STEPS[idx];
    if (step.view && window.BalbaaApp && window.BalbaaApp.getView() !== step.view) {
      window.BalbaaApp.navigate(step.view);
    }
    if (elTitle) elTitle.textContent = step.title;
    if (elText) elText.textContent = step.text;
    if (btnPrev) btnPrev.disabled = idx === 0;
    if (btnNext) btnNext.textContent = idx === STEPS.length - 1 ? 'إنهاء' : 'التالي';
    renderDots();
    // Allow the view transition to lay out before measuring.
    requestAnimationFrame(() => setTimeout(place, 30));
  }

  function startTour() {
    if (!root) return;
    if (window.__BALBAA_DISABLE_ONBOARDING__) return;
    idx = 0;
    active = true;
    root.hidden = false;
    showStep();
  }

  function endTour() {
    active = false;
    if (root) root.hidden = true;
    setFlag(KEY_TOUR);
  }

  if (btnNext) {
    btnNext.addEventListener('click', () => {
      if (idx >= STEPS.length - 1) { endTour(); return; }
      idx += 1;
      showStep();
    });
  }
  if (btnPrev) {
    btnPrev.addEventListener('click', () => {
      if (idx <= 0) return;
      idx -= 1;
      showStep();
    });
  }
  if (btnSkip) btnSkip.addEventListener('click', endTour);
  if (btnReplay) btnReplay.addEventListener('click', startTour);

  window.addEventListener('resize', () => { if (active) place(); });

  /* ---------------- Boot ---------------- */
  // Wait until the app + views are ready.
  function boot() {
    if (window.__BALBAA_DISABLE_ONBOARDING__) {
      if (splash) splash.hidden = true;
      if (root) root.hidden = true;
      return;
    }
    if (!readFlag(KEY_SPLASH)) {
      if (splash) splash.hidden = false;
      return; // user clicks Start (runs tour) or Skip
    }
    if (!readFlag(KEY_TOUR)) {
      setTimeout(startTour, 500);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();