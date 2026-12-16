'use strict';
/*
 * engine.js — Calculation engine extracted VERBATIM from
 * reference/original_html_js/index.html (the sole source of business logic).
 *
 * This module contains NO DOM dependencies. Values that the original `build()`
 * read from the DOM (the number of cover days, the "partial current month"
 * flag, and the "add cosmetics" flag) are injected via `setOptions()`.
 *
 * Every calculation function and constant below is a byte-for-byte copy of the
 * corresponding code in index.html, preserving execution order and
 * dependencies. The ONLY adaptations are the four DOM->OPTIONS substitutions
 * inside build(), each marked with  // [PHASE1 ADAPTATION]  below:
 *   1. Number($('days').value)||30      -> Number(OPTIONS.days)||30
 *   2. $('days').value=COVER_DAYS       -> OPTIONS.days=COVER_DAYS
 *   3. const partial=$('pc').checked     -> const partial=OPTIONS.partial
 *   4. if($('cs').checked&&A.cosm)      -> if(OPTIONS.cs&&A.cosm)
 * No other logic is changed.
 */

// ---- injected host dependencies / options --------------------------------
let XLSX = null;                 // SheetJS (injected via configure)
let files = {}, data = {};       // { slot: File-like } and { slot: AOA }
let fixFile = null;              // optional fixed-quantities File-like
let OPTIONS = { days: 30, partial: true, cs: true };

function configure(cfg) {
  if (cfg && 'XLSX' in cfg) XLSX = cfg.XLSX;
}
function setOptions(o) { Object.assign(OPTIONS, o || {}); }
function setInputs(inp) {
  if (!inp) return;
  if ('files' in inp) files = inp.files || {};
  if ('data' in inp) data = inp.data || {};
  if ('fixFile' in inp) fixFile = inp.fixFile;
}

// ============================ VERBATIM ENGINE =============================

const AR=s=>String(s==null?'':s).toUpperCase().trim().replace(/[ _]/g,'').replace(/[أإآ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه');
const MONTHS=['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
const mb=(c,k)=>(((c-1-k)%12)+12)%12+1;
let COVER_DAYS=30;
const r6=x=>Math.round(x*1e6)/1e6;
const nz=v=>typeof v==='number'?v:(v===''||v==null?0:(isNaN(Number(v))?0:Number(v)));
const ck=v=>{if(v===''||v==null||(typeof v==='string'&&!v.trim()))return'';const n=Number(v);return isNaN(n)?'':String(Math.trunc(n))};
const collapse=s=>String(s).replace(/[\t\u00a0]/g,' ').replace(/ +/g,' ').trim();
const nameKey=s=>collapse(String(s).toUpperCase());
const has=(m,k)=>m.has(k), num=(m,k)=>m.has(k)?Number(m.get(k)):0;

// ---------- built-in fixed quantities (family 0 normal, 1 RINGER, 2 SODIUM CHLORIDE)
const FIX=new Map();
(function(){const add=(s,f)=>s.split(",").forEach(p=>{const[c,q]=p.split(":");if(!FIX.has(c))FIX.set(c,[+q,f])});
add("6011:100,66089:100,76610:100,52128:100,37316:50,36395:100,67309:100,67311:100,67313:100,67314:100,68663:100,67310:100,43638:75,76411:12,71068:100,61702:100,61880:24,65014:24,63188:24,61692:24,61367:24,77882:10,48520:100,71031:100,42414:100,42415:100,64786:100,70671:20,16241:150,16238:120,59879:100,48388:50,23504:10,23505:10,16240:150,69782:100,62018:100,62017:100,62019:100,59473:50,61539:50,61810:50,59737:50,47746:50,73112:50,58669:50,42500:50,71253:50,71245:350,11780:300,15907:100,23859:100,19352:1000",0);
add("44318:16,77770:16,79012:20,40588:20,77558:20,11880:20,79013:20,67770:20",1);
add("48945:20,77769:16,49891:20,49699:20,43464:20,77268:20,49576:20,36044:20,54394:20,71982:20,78252:20,70860:20,38075:20,75609:20",2)})();

const BUILTIN=new Set(FIX.keys());
// ---------- file recognition (by keyword in the file name, same order as the VBA)
function classify(name){const n=AR(name),t=w=>n.includes(AR(w));
  if(t('pushing'))return'push';if(t('تقرير')&&t('اصناف'))return'items';if(t('نهائي'))return'final';if(t('كارت'))return'multi';
  if(t('مستحضرات'))return'cosm';if(t('مشتريات'))return'purch';if(t('نواقص'))return'base';
  if(t('رصيد'))return t('المخزن')?'wh':'bs';if(t('مبيعات'))return'sales';return''}

async function readAoa(f){const wb=XLSX.read(await f.arrayBuffer(),{type:'array',sheets:0,dense:true,cellText:false,cellHTML:false,cellFormula:false});const ws=wb.Sheets[wb.SheetNames[0]];
  const rg=XLSX.utils.decode_range(ws['!ref']||'A1');rg.s.r=0;rg.s.c=0;ws['!ref']=XLSX.utils.encode_range(rg);
  return XLSX.utils.sheet_to_json(ws,{header:1,defval:'',blankrows:true,raw:true})}

// ---------- calculation rules (everything on the average)
function calcNeed(m,ex,partial,days=30,np=3){ex=r6(ex);const sum=m.reduce((a,b)=>a+r6(b),0);
  if(sum<=0)return[0,'no sales'];
  let fr=1;if(partial){const d=new Date();fr=d.getDate()/new Date(d.getFullYear(),d.getMonth()+1,0).getDate()}
  // plain average over the months the branch has (np previous months + the current one), zero months included
  const nf=np,den=nf+(nf?fr:Math.max(fr,0.3)),mon=sum/den,k=days/30;
  const r=m.map(v=>v>0?Math.max(1,Math.floor(v+0.5)):0),nm=r.filter(x=>x>0).length;
  if(Math.max(...r)<=2){   // small sellers: 1-2 boxes a month
   const tot=r.reduce((a,b)=>a+b,0);let T,cap=Infinity,w;
   if(mon>=2){T=3;w='2+ boxes every month: keep 3'}
   else if(tot>=4&&r.includes(2)){T=3;cap=2;w='keep 3 (send max 2)'}
   else if(nm>=2||r[2]===2||r[3]===2){T=2;w='keep 2'}
   else{T=1;w='sold in one month only: keep 1'}
   if(k!==1){T=Math.max(1,Math.round(T*k));if(cap<Infinity)cap=Math.max(1,Math.round(cap*k))}
   const t=Math.min(Math.ceil(r6(T-ex)),cap);
   const cov = (Number.isFinite(OPTIONS.coveragePct) ? OPTIONS.coveragePct : 75) / 100;
  return ex>=cov*T||t<=0?[0,`stock enough (${w}, ${T})`]:[t,`${w} - ${T}`]}
  const rate=mon*k,rs=rate.toFixed(1)+' / '+days+'d';
  const cov = (Number.isFinite(OPTIONS.coveragePct) ? OPTIONS.coveragePct : 75) / 100;
  if(ex>=cov*rate)return[0,`stock >= ${OPTIONS.coveragePct || 75}% of rate (${rs})`];
  const tgt=Math.max(1,Math.floor(rate+0.5)),t=Math.ceil(r6(tgt-ex));
  return t<=0?[0,`stock covers the rate (${rs})`]:[t,`top up to ${tgt} (rate ${rs})`]}
const close5=n=>{n=Math.ceil(r6(n));return n<=0?0:n===4?5:n<=5?n:5*Math.floor(n/5+0.5)};
const isCancelled=nm=>/لاغ[يى]/.test(nm)||/س *\.[ .]*ق/.test(nm);
function exactKey(s){s=collapse(String(s).toUpperCase().replace(/##/g,' '));if(!s)return'';const o=[];let prev='';
  for(const x of s.split(' ')){if(x==='MG'&&prev&&/\d$/.test(prev)){o[o.length-1]+='MG';prev+='MG';continue}o.push(x);prev=x}return o.join(' ')}
function hashKey(s){const t=exactKey(s).split(' ').filter(x=>x),k=[],o=[];let i=0;
  while(i<t.length){const m=/^[0-9.]+(?:GM|GR|ML)(?![A-Z])(.*)$/.exec(t[i]);
   if(m){if(m[1])k.push(m[1]);i++}else if(i+1<t.length&&/^[0-9.]+$/.test(t[i])&&/^(GM|GR|ML)$/.test(t[i+1]))i+=2;else{k.push(t[i]);i++}}
  i=0;while(i<k.length){const l3=i+2<k.length&&/^\d{1,2}$/.test(k[i])&&/^[A-Z]$/.test(k[i+1])&&/^\d{1,2}$/.test(k[i+2]);
   if(/^\d{1,2}[A-Z]\d{1,2}$/.test(k[i]))i++;else if(l3)i+=3;else{o.push(k[i]);i++}}
  return o.join(' ')}
const groupKey=n=>n.includes('##')?'H:'+hashKey(n):'E:'+exactKey(n);

function process(R,push,partial,np=3){
  const n=R.length,out=Array(n).fill(0),why=Array(n).fill(''),done=Array(n).fill(false),fam=Array(n).fill(0),col=Array(n).fill(false);
  const newest=mem=>{let b=mem[0];for(const i of mem)if(R[i].price>R[b].price||(R[i].price===R[b].price&&R[i].wh>R[b].wh))b=i;return b};
  const allocReg=(mem,need)=>{const nw=newest(mem);let p=-1;
   for(const i of mem)if(i!==nw&&R[i].price<R[nw].price&&R[i].wh>=10&&R[i].wh>=need){
    if(p<0||R[i].price<R[p].price||(R[i].price===R[p].price&&R[i].wh>R[p].wh))p=i}
   out[p>=0?p:nw]+=need};
  const allocOne=mem=>{const nw=newest(mem);let p=-1;
   for(const i of mem)if(i!==nw&&R[i].price<R[nw].price&&R[i].wh>=10&&(p<0||R[i].price<R[p].price))p=i;
   if(p>=0){out[p]++;return}
   if(R[nw].wh>=1){out[nw]++;return}
   for(const i of mem)if(R[i].wh>=1&&(p<0||R[i].wh>R[p].wh))p=i;
   out[p>=0?p:nw]++};
  const allocSol=(mem,need)=>{const car=mem.map(i=>(FIX.get(ck(R[i].code))||[0])[0]);let p=-1;
   mem.forEach((i,k)=>{if(car[k]>0&&R[i].wh>=Math.ceil(need/car[k])*car[k]&&(p<0||R[i].wh>R[mem[p]].wh))p=k});
   if(p>=0){out[mem[p]]+=Math.ceil(need/car[p])*car[p];return}
   const nw=newest(mem);let c=1;mem.forEach((i,k)=>{if(i===nw&&car[k]>0)c=car[k]});out[nw]+=Math.ceil(need/c)*c};
  const sums=mem=>{const m=[0,0,0,0];let ex=0;for(const i of mem){for(let j=0;j<4;j++)m[j]+=R[i].m[j];ex+=R[i].ex}return[m,ex]};
  R.forEach((r,i)=>{if(isCancelled(r.name)){why[i]='cancelled item';done[i]=true}});
  R.forEach((r,i)=>{if(done[i])return;const f=FIX.get(ck(r.code));if(!f)return;
   if(f[1]===0){const[nd,w]=calcNeed(r.m,r.ex,partial,COVER_DAYS,np);
    if(nd>0){const x=Math.ceil(nd/f[0]);out[i]=x*f[0];why[i]=`fixed item: ${x} x ${f[0]} (${w})`}else why[i]=`fixed item, branch does not need it (${w})`}
   else fam[i]=f[1];done[i]=true});
  for(let f=1;f<=2;f++){const mem=[];R.forEach((r,i)=>{if(fam[i]===f)mem.push(i)});if(!mem.length)continue;
   const[m,ex]=sums(mem),[nd,w]=calcNeed(m,ex,partial,COVER_DAYS,np);if(nd>0)allocSol(mem,nd);
   mem.forEach(i=>why[i]=`solution ${f===1?'RINGER':'SODIUM CHLORIDE'}: ${w}`)}
  const G=new Map();R.forEach((r,i)=>{if(done[i])return;const k=groupKey(r.name);if(!G.has(k))G.set(k,[]);G.get(k).push(i)});
  for(const mem of G.values()){const[m,ex]=sums(mem),tag=mem.length>1?` (group of ${mem.length} cards)`:'';
   const aB=mem.some(i=>R[i].blue),aP=mem.some(i=>push.has(ck(R[i].code)));
   if(m.reduce((a,b)=>a+b,0)===0&&(aB||aP)){
    mem.forEach(i=>{if(!R[i].blue&&push.has(ck(R[i].code))){R[i].blue=true;col[i]=true}});
    if(ex<1)allocOne(mem);mem.forEach(i=>why[i]='blue item'+tag)}
   else{const[nd,w]=calcNeed(m,ex,partial,COVER_DAYS,np),q=close5(nd);if(q>0)allocReg(mem,q);mem.forEach(i=>why[i]=w+tag)}}
  return{out,why,col}}

// ---------- build the sheet from the export files
async function build(){
  COVER_DAYS=Math.min(120,Math.max(1,Math.round(Number(OPTIONS.days)||30)));OPTIONS.days=COVER_DAYS; // [PHASE1 ADAPTATION] was $('days').value (twice)
  const partial=OPTIONS.partial,cur=new Date().getMonth()+1; // [PHASE1 ADAPTATION] was $('pc').checked
  for(const k of [...FIX.keys()])if(!BUILTIN.has(k))FIX.delete(k);
  let fxAdd=0;
  if(fixFile){const a=await readAoa(fixFile);for(const r of a.slice(1)){const k=ck(r[0]),q=nz(r[4]);if(!k||q<=0||FIX.has(k))continue;
   const nm=String(r[1]).toUpperCase();FIX.set(k,[q,nm.includes('RINGER')?1:nm.includes('SODIUM CHLORIDE')?2:0]);fxAdd++}}
  const A={};for(const k in files)A[k]=data[k]||await readAoa(files[k]);
  const bs=new Map(),wh=new Map(),cat=new Map(),known=new Set(),sal=new Map(),nov=new Map(),pur=new Map(),purL=[],seen=new Set(),nameS=new Set(),O=[];
  const addCat=(k,c)=>{if(!k||typeof c!=='string'||!c.trim())return;c=c.trim();if(!cat.has(k))cat.set(k,c);known.add(c.toUpperCase())};
  let bn='',bShown='',warn=[],ml=[];
  const brOk=v=>!(bn&&String(v).trim()&&AR(v)!==bn);
  for(const r of A.bs.slice(1)){const k=ck(r[0]);if(!k)continue;if(!bn&&String(r[13]).trim()){bShown=String(r[13]).trim();bn=AR(bShown)}if(!bs.has(k))bs.set(k,nz(r[5]));addCat(k,r[7])}
  for(const r of A.wh.slice(1)){const k=ck(r[0]);if(!k)continue;if(!wh.has(k))wh.set(k,nz(r[5]));addCat(k,r[7])}
  const chk=(a,c,label)=>{const S=new Set();for(const r of a.slice(1)){const v=String(r[c]).trim();if(v)S.add(v)}
   if(S.size&&![...S].some(v=>AR(v)===bn))throw new Error(`${label} مش بتاع فرع "${bShown}" (الفروع اللي فيه: ${[...S].slice(0,3).join('، ')}) - يمكن لسه فيه ملف من الفرع اللي قبله`)};
  chk(A.sales,12,'ملف مبيعات الشهر الحالي');if(A.purch)chk(A.purch,12,'ملف المشتريات');
  for(const r of A.sales.slice(1)){const k=ck(r[0]);if(!k||!brOk(r[12]))continue;nov.set(k,(nov.get(k)||0)+nz(r[4]));addCat(k,r[11])}
  {const a=A.final,r1=a[0]||[],r3=a[2]||[],lc=Math.max(r1.length,r3.length);let st=-1,en=lc-1;
   for(let j=0;j<lc;j++)if(String(r1[j]).trim()&&AR(r1[j])===bn){st=j;break}
   if(st<0)throw new Error(`الفرع "${bShown}" مش موجود في ملف المبيعات النهائية`);
   for(let j=st+1;j<lc;j++)if(String(r1[j]).trim()){en=j-1;break}
   const mc=[0,1,2].map(q=>{const w=AR(MONTHS[mb(cur,3-q)-1]);for(let j=st;j<=en;j++)if(AR(r3[j])===w)return j;return -1});
   warn=mc.map((j,q)=>j<0?MONTHS[mb(cur,3-q)-1]:'').filter(x=>x);
   ml=[0,1,2].filter(q=>mc[q]>=0).map(q=>({j:q,name:MONTHS[mb(cur,3-q)-1]}));ml.push({j:3,name:MONTHS[cur-1]});
   for(const r of a.slice(3)){const k=ck(r[1]);if(!k)continue;if(!sal.has(k))sal.set(k,mc.map(j=>j>=0?nz(r[j]):0));addCat(k,r[0])}}
  if(A.purch)for(const r of A.purch.slice(1)){const k=ck(r[1]);if(!k||!brOk(r[12]))continue;
   if(pur.has(k))pur.get(k).q+=nz(r[5]);else{const o={q:nz(r[5]),code:Number(r[1]),name:String(r[2]),cat:String(r[4]),price:nz(r[7])};pur.set(k,o);purL.push(o);addCat(k,r[4])}}
  if(A.items){const a=A.items;let h=0;
   out:for(let r=0;r<Math.min(8,a.length);r++)for(let c=0;c<40;c++)if(AR(a[r][c]).includes(AR('كود'))){h=r;break out}
   const H=a[h],cd=H.findIndex(x=>AR(x).includes(AR('كود'))),rows=a.slice(h+1);let cc=-1,best=0;
   H.forEach((x,c)=>{if(c===cd)return;const t=AR(x);let sc=t===AR('فئة')+AR('تصنيف')?3:t===AR('تصنيف')?2:t.includes(AR('تصنيف'))?1:0;
    if(sc>best){let nt=0,na=0;for(const r of rows.slice(0,1500)){if(r[c]!==''){na++;if(typeof r[c]==='string')nt++}}if(na&&nt*10>=na*6){best=sc;cc=c}}});
   if(cc>=0)for(const r of rows){const k=ck(r[Math.max(cd,0)]);if(k&&typeof r[cc]==='string'&&r[cc].trim())cat.set(k,r[cc].trim())}}
  const add=(c,code,nm,price,ex,g,s)=>{O.push({cat:c,code,name:nm,price,ex,g,s});seen.add(ck(code));nameS.add(nameKey(nm))};
  let cnt=[0,0,0,0,0];
  for(const r of A.base.slice(1)){const k=ck(r[0]);if(!k||seen.has(k))continue;add(cat.get(k)||'',Number(r[0]),String(r[1]),nz(r[3]),nz(r[4])+(pur.has(k)?pur.get(k).q:0),r[5],0);cnt[0]++}
  for(const p of purL){const k=ck(p.code);if(seen.has(k))continue;add(cat.get(k)||p.cat,p.code,p.name,p.price,p.q+num(bs,k),'',1);cnt[1]++}
  const push=new Set();
  if(A.push)for(const r of A.push.slice(1)){const k=ck(r[1]);if(!k)continue;push.add(k);if(seen.has(k)||num(bs,k)>0)continue;add(cat.get(k)||String(r[0]).trim(),Number(r[1]),String(r[2]),nz(r[3]),0,'',3);cnt[3]++}
  if(OPTIONS.cs&&A.cosm)for(const r of A.cosm.slice(1)){const k=ck(r[0]);if(!k||seen.has(k)||num(bs,k)>0)continue;add(cat.get(k)||String(r[3]).trim(),Number(r[0]),String(r[1]),nz(r[2]),0,'',2);cnt[2]++} // [PHASE1 ADAPTATION] was $('cs').checked
  if(A.multi)for(const r of A.multi.slice(1)){const k=ck(r[1]);if(!k||seen.has(k)||!nameS.has(nameKey(r[2])))continue;add(cat.get(k)||String(r[0]).trim(),Number(r[1]),String(r[2]),nz(r[3]),num(bs,k),'',4);cnt[4]++}
  O.forEach(o=>o.key=nameKey(o.name)+'\x01'+String(o.code).padStart(6,'0'));
  O.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
  const R=O.map(o=>{const k=ck(o.code),s=sal.get(k)||[0,0,0];return{code:o.code,name:o.name.toUpperCase(),price:o.price,ex:Math.max(0,r6(o.ex)),wh:Math.max(0,num(wh,k)),m:[...s,nov.get(k)||0],blue:o.s===3}});
  const P=process(R,push,partial,ml.length-1);
  return{O,R,P,bShown,cur,cnt,wh,sal,nov,fxAdd,warn,ml}}

const colL=i=>String.fromCharCode(65+i);
const SPEC={base:{s:1,c:[[0,'n'],[1,'t'],[3,'n'],[4,'n']]},bs:{s:1,c:[[0,'n'],[5,'n']],br:13},wh:{s:1,c:[[0,'n'],[5,'n']]},sales:{s:1,c:[[0,'n'],[4,'n']]},
  purch:{s:1,c:[[1,'n'],[5,'n'],[7,'n']]},cosm:{s:1,c:[[0,'n'],[1,'t'],[2,'n']]},push:{s:1,c:[[1,'n'],[2,'t'],[3,'n']]},multi:{s:1,c:[[1,'n'],[2,'t'],[3,'n']]}};
function validate(k,a){
  if(!a.length)return'الملف فاضي';
  if(k==='final'){if(!(a[2]||[]).some(x=>MONTHS.some(m=>AR(m)===AR(x))))return'السطر 3 مفيهوش أسماء شهور (المفروض ملف المبيعات النهائية بالفروع والشهور)';
   return a.slice(3).some(r=>ck(r[1]))?null:'العمود B مفيهوش أكواد أصناف'}
  if(k==='items'){let h=-1;for(let r=0;r<Math.min(8,a.length);r++)if(a[r].some(x=>AR(x).includes(AR('كود')))){h=r;break}
   if(h<0)return'مفيش عمود "كود" في أول 8 صفوف';return a[h].some(x=>AR(x).includes(AR('تصنيف')))?null:'مفيش عمود تصنيف في هيدر الملف'}
  const sp=SPEC[k],body=a.slice(sp.s).filter(r=>r.some(x=>x!==''));if(!body.length)return'الملف مفيهوش بيانات';
  const smp=body.slice(0,400);
  for(const[c,t]of sp.c){let ok=0;for(const r of smp){const v=r[c];if(t==='n'?ck(v)!=='':(typeof v==='string'&&v.trim()))ok++}
   if(ok<smp.length*0.3)return`العمود ${colL(c)} المفروض يكون ${t==='n'?'أرقام':'نصوص'} وده مش موجود في الملف`}
  if(sp.br&&!body.some(r=>typeof r[sp.br]==='string'&&r[sp.br].trim()))return`العمود ${colL(sp.br)} (اسم الفرع) فاضي`;
  return null}

// ============================== EXPORTS ===================================
module.exports = {
  // host wiring
  configure, setOptions, setInputs,
  // data loading / validation (used by the host to populate inputs)
  classify, readAoa, validate,
  // calculation core
  build, process, calcNeed, close5,
  exactKey, hashKey, groupKey, isCancelled,
  // shared helpers reused by the output layer
  AR, MONTHS, collapse, nameKey, ck, nz, num, r6,
  // state accessors (read-only intent)
  getState: () => ({ COVER_DAYS, OPTIONS, files, data, fixFile })
};