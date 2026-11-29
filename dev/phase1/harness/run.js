'use strict';
/*
 * Phase 1 harness — drives the EXTRACTED engine + output modules to reproduce
 * the Golden Output. Uses the Phase 0 regression setup as the reference model
 * (same inputs, same run date) WITHOUT modifying Phase 0.
 *
 * Flow: classify inputs -> engine.readAoa -> engine.validate -> engine.setInputs
 *       -> engine.build() -> output.generate() -> out/generated.xlsx
 * The clock is frozen to the original run date (22 Nov 2026).
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const PHASE0_MODULES = path.join(ROOT, 'dev', 'phase2', 'node_modules');
const XLSX = require(path.join(PHASE0_MODULES, 'xlsx'));        // 0.18.5
const ExcelJS = require(path.join(PHASE0_MODULES, 'exceljs'));  // 4.4.0

const engine = require(path.join(__dirname, '..', 'engine', 'engine.js'));
const output = require(path.join(__dirname, '..', 'engine', 'output.js'));

const INPUT_DIR = path.join(ROOT, 'test_data', 'input', 'Sedi Bishr 22-11-2026');
const OUT_DIR = path.join(__dirname, '..', 'out');

// Freeze the clock to the original run date (local time), like Phase 0.
const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(2026, 10, 22, 12, 0, 0, 0); else super(...a); }
  static now() { return new RealDate(2026, 10, 22, 12, 0, 0, 0).getTime(); }
}

// Default form values copied verbatim from index.html markup.
const OPTIONS = {
  days: 30,          // $('days').value
  partial: true,     // $('pc').checked
  cs: true,          // $('cs').checked (add cosmetics)
  only: true,        // $('only').checked (display only; not used by engine build)
  cats: '',          // $('cats').value
  xcats: 'كاشير, مستورد, toxic, xxx', // $('xcats').value
  mcx: 'Medical Cosmetics',           // $('mcx').value
  mcats: 'مستلزمات أطفال, مستحضرات تجميل, صبغات, مستلزمات طبيه, حفاضات وورقيات, مبيدات + منظفات, برفان' // $('mcats').value
};

async function main() {
  engine.configure({ XLSX });

  // Read + classify + validate each input file into AOA (mirrors setSlot).
  const names = fs.readdirSync(INPUT_DIR).filter((f) => f.toLowerCase().endsWith('.xlsx'));
  const filesMap = {}, dataMap = {};
  for (const nm of names) {
    const k = engine.classify(nm);
    if (!k) continue;
    const buf = fs.readFileSync(path.join(INPUT_DIR, nm));
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const fileObj = { name: nm, arrayBuffer: async () => ab };
    const a = await engine.readAoa(fileObj);
    const err = engine.validate(k, a);
    if (err) throw new Error(`validation failed for ${nm}: ${err}`);
    filesMap[k] = fileObj;
    dataMap[k] = a;
  }

  engine.setInputs({ files: filesMap, data: dataMap, fixFile: null });
  engine.setOptions({ days: OPTIONS.days, partial: OPTIONS.partial, cs: OPTIONS.cs });

  // Freeze Date for calcNeed's partial-month fraction + build's current month.
  global.Date = FakeDate;
  let result;
  try {
    result = await engine.build();
  } finally {
    global.Date = RealDate;
  }

  const { O, P, cnt, fxAdd, warn } = result;
  console.log(`الفرع: ${result.bShown} - ` +
    (fxAdd ? `أصناف ثابتة مضافة من الملف: ${fxAdd} - ` : '') +
    `تم: ${O.length} صنف (تقرير ${cnt[0]}، مشتريات ${cnt[1]}، مستحضرات ${cnt[2]}، بوشينج ${cnt[3]}، كروت ${cnt[4]}) - المطلوب لـ ${P.out.filter((x) => x > 0).length} صنف` +
    (warn.length ? ` - الفرع ملوش الشهور دي: ${warn.join('، ')}` : ''));

  const out = await output.generate(result, { ...OPTIONS, ExcelJS, now: new RealDate(2026, 10, 22, 12, 0, 0, 0) });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outPath = path.join(OUT_DIR, 'generated.xlsx');
  fs.writeFileSync(outPath, Buffer.from(out.buffer));
  console.log('Generated workbook:', outPath, '(' + out.buffer.length + ' bytes)');
  console.log('Suggested filename:', out.filename);
}

main().catch((e) => { console.error('PIPELINE FAILED:', (e && e.stack) || e); process.exit(1); });