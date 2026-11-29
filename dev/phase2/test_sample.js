const XLSX = require('xlsx');
const fs = require('fs');
const path = require('path');

const dir = path.join('test_data', 'input', 'Sedi Bishr 22-11-2026');

const files = {
  base: 'نواقص سيدي بشر 21.11.2026.xlsx',
  bs: 'رصيد سيدي بشر.xlsx',
  wh: 'رصيد المخزن.xlsx',
  sales: 'مبيعات.xlsx',
  final: 'نهائي بيع فروع المجموعه من يونيو 2026 حتى أكتوبر 2026 لعمل النواقص.xlsx',
  purch: 'مشتريات.xlsx',
  items: 'تقرير الاصناف.xlsx',
  cosm: 'مخزن مستحضرات.xlsx',
  push: 'pushing list 12.11.2026.xlsx',
  multi: 'أصناف لها أكثر من كارته بأسعار مختلفه 19.11.2026.xlsx'
};

function showSample(slot, filename, maxRows = 5) {
  const fullPath = path.join(dir, filename);
  if (!fs.existsSync(fullPath)) {
    console.log(`--- ${slot.toUpperCase()}: ${filename} ---`);
    console.log('الملف غير موجود');
    console.log('');
    return;
  }
  const wb = XLSX.readFile(fullPath, { type: 'file', cellText: false, cellHTML: false, cellFormula: false });
  const sheetNames = wb.SheetNames;
  const firstSheet = wb.Sheets[sheetNames[0]];
  const json = XLSX.utils.sheet_to_json(firstSheet, { header: 1, defval: '', blankrows: true, raw: true });
  
  console.log(`--- ${slot.toUpperCase()}: ${filename} ---`);
  console.log(`الأوراق: ${sheetNames.join(', ')}`);
  console.log(`الأبعاد: ${firstSheet['!ref'] || 'غير محدد'}`);
  console.log(`عدد الصفوف: ${json.length}`);
  console.log('');
  
  // Show header row
  if (json.length > 0) {
    console.log('الهيدر (الصف الأول):');
    json[0].forEach((v, i) => {
      if (v !== '' && v != null) {
        console.log(`  ${String.fromCharCode(65+i)}=${String(v).substring(0,40)}`);
      }
    });
    console.log('');
  }
  
  // Show first few data rows (masked)
  console.log('عينة من الصفوف الأولى (البيانات مضغوطة):');
  const shown = Math.min(maxRows, json.length - 1);
  for (let i = 1; i <= shown; i++) {
    const row = json[i] || [];
    const cells = [];
    row.forEach((v, j) => {
      if (v !== '' && v != null) {
        const str = String(v);
        cells.push(`${String.fromCharCode(65+j)}=${str.substring(0,25)}`);
      }
    });
    if (cells.length > 0) {
      console.log(`  الصف ${i+1}: ${cells.join(' | ')}`);
    }
  }
  console.log('');
}

for (const [slot, filename] of Object.entries(files)) {
  showSample(slot, filename, 3);
}
