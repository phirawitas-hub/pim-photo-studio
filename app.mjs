import {startAutoUpdate} from './auto-update.mjs';
import {reconcileProduct,hasLocalEdits,singleFlight} from './sync.mjs?v=20261126fastsync';
import {itemCodeKey,stockSlotKey,hasStockScope,stockLabel,normalizeInventoryStatus,reviewImportProducts,requireValidImport} from './import-check.mjs?v=20261120stockstatus';
import {selectImportSheet} from './importer.mjs?v=20261109simple';
import {openNativeCamera,cancelNativeCamera,isMobileCameraDevice} from './camera.mjs?v=20261109native';
import {requesterRanking} from './insights.mjs';
import {csvRows,encodeCSV,sourceWorkbooks,importDay,newestImports,productsByImportDate} from './export.mjs?v=20261120locations';
import {initTheme} from './theme.mjs?v=20261103clean';
initTheme();
import {SCRIPT_URL} from './deployment.mjs';
import {ANGLES,MAX_PHOTOS,uid,esc,progress,status,angleNotApplicable,validatePhotos,validatePhotoFile,mappedProducts,safeId} from './core.mjs?v=20261120jobclose';
import * as db from './store.mjs?v=20261126fastsync';
import * as cloud from './google.mjs?v=20261202manualsave';
import {openPhotoViewer} from './viewer.mjs?v=20261120studio';
import {optimizePhoto} from './photo-optimize.mjs?v=20261202manualsave';
import {normalizeStudioSettings,processStudioPhoto,preloadStudioModel,warmupStudioModel} from './studio-backdrop.mjs?v=20261202manualsave';
import {openStudioEditor,openBatchStudioPicker} from './studio-editor.mjs?v=20261202manualsave';
cloud.warmup();
const $=s=>document.querySelector(s),main=$('#main'),modal=$('#modal'),modalContent=$('#modal-content');
const paths={grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',camera:'M4 6h4l2-3h5l2 3h3v15H4z M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0',import:'M12 3v12 m-5-5 5 5 5-5 M4 15v6h16v-6',export:'M12 16V3 m-5 5 5-5 5 5 M4 15v6h16v-6',settings:'M9 3h6l1 4 4 1v7l-4 1-1 4H9l-1-4-4-1V8l4-1z M15 11.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0',menu:'M5 6h14 M5 12h10 M5 18h14',search:'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0 M15 15l6 6',check:'m5 12 4 4L19 6',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2',refresh:'M20 7a9 9 0 1 0 1 8 M20 3v5h-5',arrow:'M5 12h14 m-5-5 5 5-5 5',back:'M19 12H5 m5-5-5 5 5 5',image:'M3 3h18v18H3z m0 14 6-6 4 4 3-3 5 5 M15 7h.01',cloud:'M7 19H5a4 4 0 0 1-1-8 7 7 0 0 1 14-2 5 5 0 0 1 1 10h-2 M12 21V11 m-4 4 4-4 4 4',file:'M6 2h8l5 5v15H6z M14 2v6h5 M9 12h7 M9 16h7',close:'m6 6 12 12 M6 18 18 6',link:'m10 13 4-4 M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0 M13 7l1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0',info:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 11v6 M12 7v.01',box:'m12 3 9 5v9l-9 5-9-5V8z M3 8l9 5 9-5 M12 13v9 M7 5l10 6',wand:'m4 20 10-10 M11 7l6 6 M15 4v2 M19 8h2 M17 2l1 1 M6 4v3 M4.5 5.5h3'};
function icon(name){return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]||paths.box}"/></svg>`;}
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon));
let products=[],batches=[],settings={id:'config',scriptUrl:'',sheetId:''},filter='all',query='',batchFilter='',stockStatusFilter='',importFrom='',importTo='',page=1,current=null,section='gallery',importState=null,working=false;
let boardScope='today',renderedBoardDay='';
const boardLanes=[['waiting','รอถ่าย'],['progress','กำลังถ่าย'],['complete','ถ่ายครบแล้ว'],['closed','ปิดงานแล้ว']];
function pendingJob(p){const state=status(p);return !p.demo&&(state==='waiting'||state==='progress');}
function todayInBangkok(){return importDay({createdAt:new Date()});}
let rankingMetric='items';
let summaryFilter={file:'',requester:'',status:'',from:'',to:'',date:'import'};
const defaultLogo=new URL('./assets/pim-logo.webp?v=20261123pfocus',import.meta.url).href;
const brandCacheVersion='pfocus';
let brand={name:'PIM.',subtitle:'PHOTO STUDIO',logo:defaultLogo};
let workspace={options:[],data:[],stock:{rows:[]}},lastSync='',syncing=false,syncError='',syncResult=null,lastRefreshAttempt=0;
const objectUrls=new Map(),photoLoads=new Map();let reportUrls=[];
function toast(message,error=false){if(working&&error)operationFailed=true;const t=$('#toast');t.textContent=message;t.className='show'+(error?' error':'');clearTimeout(toast.timer);toast.timer=setTimeout(()=>t.className='',6500);}
let operationPercent=0,operationFailed=false,progressTimer;
const progressPanel=$('#busy');
progressPanel.setAttribute('role','status');
progressPanel.insertAdjacentHTML('beforeend','<strong id="busy-percent"></strong><progress id="busy-meter" aria-label="ความคืบหน้า" max="100" value="0"></progress>');
function placeProgress(){
 const parent=modal.open?modal:document.body;
 if(progressPanel.parentNode!==parent)parent.append(progressPanel);
}
modal.addEventListener('close',placeProgress);
function busy(message,percent){
 if(!message){progressPanel.hidden=true;return;}
 if(Number.isFinite(percent))operationPercent=Math.max(operationPercent,Math.min(99,Math.floor(percent)));
 placeProgress();progressPanel.hidden=false;
 $('#busy-label').textContent=message;
 $('#busy-percent').textContent=operationPercent+'%';
 $('#busy-meter').value=operationPercent;
 const report=$('#pdf-progress');
 if(report)report.textContent=message+' · '+operationPercent+'%';
}
async function run(fn){
 if(working)return toast('กำลังดำเนินการ กรุณารอสักครู่');
 clearTimeout(progressTimer);working=true;operationPercent=0;operationFailed=false;
 document.body.setAttribute('aria-busy','true');busy('กำลังดำเนินการ');
 try{
  const result=await fn();
  if(result===false||operationFailed)busy('');
  else{
   operationPercent=100;busy('เสร็จแล้ว');
   progressTimer=setTimeout(()=>busy(''),1600);
  }
 }catch(e){busy('');toast(e.message||String(e),true);}
 finally{working=false;document.body.removeAttribute('aria-busy');updateConnection();}
}
const photoUploads=new Map(),uploadAgain=new Set(),savingProducts=new Map();
function uploadStatus(message,percent){clearTimeout(uploadStatus.timer);let box=$('#upload-status');if(!box){box=document.createElement('div');box.id='upload-status';box.setAttribute('role','status');document.body.append(box);}box.innerHTML='<span>'+esc(message)+'</span>'+(Number.isFinite(percent)?'<b>'+percent+'%</b><progress max="100" value="'+percent+'" aria-label="อัปโหลดรูปตามจำนวนที่บันทึกสำเร็จ"></progress>':'');if(percent===100)uploadStatus.timer=setTimeout(()=>box.remove(),5000);}
function saveProductLocked(productId,onProgress=()=>{}){
 if(savingProducts.has(productId))return savingProducts.get(productId);
 const promise=(async()=>{
  const latest=await db.get('products',productId);
  if(!latest||latest.demo||(!latest.dirty&&latest.baseRevision))return latest;
  await cloud.saveProduct(latest,onProgress);
  if(current?.id===productId)Object.assign(current,latest);
  return latest;
 })();
 savingProducts.set(productId,promise);
 promise.finally(()=>{if(savingProducts.get(productId)===promise)savingProducts.delete(productId);});
 return promise;
}
function queuePhotoUpload(p){
 const id=typeof p==='string'?p:p?.id;if(!id)return Promise.resolve();
 if(photoUploads.has(id)){uploadAgain.add(id);return photoUploads.get(id);}
 const task=(async()=>{
  while(true){
   uploadAgain.delete(id);
   const latest=await db.get('products',id);
   if(!latest||latest.demo||latest.closed)break;
   const allPhotos=Object.values(latest.photos||{}).flat();
   if(!allPhotos.length)break;
   if(!cloud.connected()){uploadStatus('ยังไม่เชื่อม Google · เก็บรูปไว้ในเครื่อง รออัปโหลด');break;}
   const hadPending=allPhotos.some(ph=>!ph.fileId);
   await cloud.uploadProductPhotos(latest,(message,percent)=>uploadStatus(message,percent));
   if(current?.id===id){
    for(const list of Object.values(current.photos||{}))for(const ph of list){
     const uploaded=Object.values(latest.photos||{}).flat().find(x=>x.id===ph.id);
     if(uploaded?.fileId)ph.fileId=uploaded.fileId;
    }
   }
   if(uploadAgain.has(id))continue;
   const afterUpload=await db.get('products',id);
   if(afterUpload&&!afterUpload.demo&&!afterUpload.closed&&afterUpload.dirty&&progress(afterUpload).handled===7){
    uploadStatus('อัปโหลดรูปเข้า Drive ครบแล้ว · กด “บันทึกลง Google” เพื่อบันทึกงาน',100);
   }else if(hadPending){
    uploadStatus('อัปโหลดรูปเข้า Drive แล้ว · ถ่ายให้ครบแล้วกด “บันทึกลง Google”',100);
   }
   if(!uploadAgain.has(id))break;
  }
 })();
 photoUploads.set(id,task);
 task.catch(e=>{uploadStatus('อัปโหลดรูปไม่สำเร็จ · รูปยังอยู่ในเครื่อง');toast(e.message,true);updateSyncStatus();}).finally(()=>{if(photoUploads.get(id)===task)photoUploads.delete(id);});
 return task;
}
async function flushUnsavedDrafts(manual=false){
 if(!cloud.connected())return 0;
 const drafts=(await db.all('products')).filter(p=>!p.demo&&!p.closed&&p.dirty&&!p.remoteUpdate&&(progress(p).total>0||progress(p).waived>0));
 if(!drafts.length){if(manual)toast('ไม่มีฉบับร่างค้างอัปโหลด');return 0;}
 if(!manual){
  for(const d of drafts){
   const hasPending=Object.values(d.photos||{}).flat().some(ph=>!ph.fileId);
   if(hasPending&&!photoUploads.has(d.id))queuePhotoUpload(d);
  }
  return 0;
 }
 let synced=0,missingPhotographer=0;
 busy('กำลังอัปโหลดและบันทึกฉบับร่าง '+drafts.length+' งาน');
 for(const d of drafts){
  await queuePhotoUpload(d);
  const latest=await db.get('products',d.id);
  if(latest&&!latest.demo&&!latest.closed&&latest.dirty&&!latest.remoteUpdate&&progress(latest).handled===7){
   if(latest.fields?.photographer?.trim()){
    await saveProductLocked(d.id,(message,percent)=>{busy(message,percent);uploadStatus(message,percent);});
    synced++;
   }else missingPhotographer++;
  }
 }
 if(synced)uploadStatus('บันทึกฉบับร่างขึ้นชีต '+synced+' รายการแล้ว',100);
 await refreshCloudFresh(true);
 if(missingPhotographer)toast('มีงานครบ 7 มุมที่ยังไม่ได้ระบุชื่อผู้ถ่าย '+missingPhotographer+' รายการ กรุณาเปิดรายการเพื่อระบุผู้ถ่ายก่อนบันทึก',true);
 else toast('บันทึกฉบับร่างขึ้นชีต '+synced+' รายการแล้ว');
 return synced;
}

function fmtDate(v){return v?new Date(v).toLocaleString('en-GB',{timeZone:'Asia/Bangkok',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):'—';}
function size(n){return n>=1048576?(n/1048576).toFixed(1)+' MB':Math.round(n/1024)+' KB';}
function stamp(){return new Date().toISOString();}
function updateConnection(){const ok=cloud.connected();$('#connection-label').textContent=ok?'บันทึกลง Google ได้':(autoConnecting?'กำลังเชื่อมต่อ Google':'Google ยังไม่เชื่อมต่อ');$('#connect-top').classList.toggle('online',ok);const badge=$('#google-state');if(badge){badge.textContent=ok?'เชื่อมต่อแล้ว':(autoConnecting?'กำลังเชื่อมต่อ':'รอเชื่อมต่ออัตโนมัติ');badge.className='badge '+(ok?'complete':'neutral');}const recovery=$('#google-recovery');if(recovery)recovery.hidden=ok;}
function title(eyebrow,heading,sub,actions=''){return `<div class="page-heading"><div><h1>${heading}</h1><p class="subtext">${sub}</p></div><div class="actions">${actions}</div></div>`;}
function badge(p){const s=status(p);if(s==='closed')return '<span class="badge closed-job">ปิดงานแล้ว</span>';if(s==='complete'&&p.dirty&&!p.demo)return '<span class="completion-status unsynced"><span class="completion-status-icon">'+icon('clock')+'</span><span><b>ครบ 7 มุม · รอบันทึก</b><small>ยังไม่ส่งขึ้นชีต</small></span></span>';if(s==='complete')return '<span class="completion-status"><span class="completion-status-icon">'+icon('check')+'</span><span><b>'+ (progress(p).waived?'ดำเนินการครบแล้ว':'ถ่ายครบแล้ว')+'</b><small>7 / 7 มุมครบถ้วน</small></span></span>';return '<span class="badge '+s+'">'+({waiting:'รอถ่ายรูป',progress:'กำลังดำเนินการ'}[s])+'</span>';}
function stockStatusClass(v){const s=normalizeInventoryStatus(v).toUpperCase();return ({GOOD:'good',DAMAGE:'damage',INCOMPLETE:'incomplete',DISPOSAL:'disposal',QC:'qc',HOLD:'hold',BORROW:'borrow'})[s]||'neutral';}
function stockStatusBadge(v){const label=normalizeInventoryStatus(v);return label?'<span class="inv-status inv-'+stockStatusClass(label)+'">'+esc(label)+'</span>':'';}
function stockStatusOptions(){const order=['Good','Damage','Incomplete','Disposal','QC','Hold','Borrow'];const found=[...new Set(products.map(p=>normalizeInventoryStatus(p.stockStatus)).filter(Boolean))];return found.sort((a,b)=>{const ia=order.indexOf(a),ib=order.indexOf(b);return (ia<0?99:ia)-(ib<0?99:ib)||a.localeCompare(b);});}
function siblingProducts(p){return p&&p.importId?products.filter(x=>x.importId===p.importId&&itemCodeKey(x.code)===itemCodeKey(p.code)):[];}
function nextPendingSibling(p){const sibs=siblingProducts(p);if(sibs.length<2)return null;const i=sibs.findIndex(x=>x.id===p.id);const ordered=[...sibs.slice(i+1),...sibs.slice(0,Math.max(0,i))];return ordered.find(x=>x.id!==p.id&&!x.closed&&status(x)!=='complete')||null;}
function closeModal(){modal.close();stopCamera();importState=null;}
function openModal(content){stopCamera();modalContent.innerHTML=content;if(!modal.open)modal.showModal();placeProgress();modal.scrollTop=0;modalContent.scrollTop=0;modalContent.querySelector('[data-close]')?.addEventListener('click',closeModal);}
function modalHeader(text){return `<div class="modal-head"><h2>${text}</h2><button class="close-modal" data-close aria-label="ปิด">${icon('close')}</button></div>`;}
function stopCamera(){cancelNativeCamera();}
modal.addEventListener('close',stopCamera);window.addEventListener('pagehide',stopCamera);
async function signIn(usePopup=true){cloud.disconnect();busy('กำลังเชื่อมต่อ Google');await cloud.connect(settings,usePopup);await refreshCloud(true);const name=await cloud.checkConnection();toast('เชื่อมต่อชีต '+name+' แล้ว');updateConnection();if(location.hash==='#settings')renderSettings();}
async function reloadLocal(){products=await db.all('products');batches=newestImports(await db.all('imports'));}
function missingCaptureAngles(job){
 return job&&!job.demo&&!job.closed?validatePhotos(job):[];
}
function missingAngleMessage(missing){
 return 'กรุณาถ่ายรูปหรือระบุว่าไม่มีมุมนี้ · ยังขาด '+missing.join(', ');
}
function rememberCapture(job){
 try {
  if(missingCaptureAngles(job).length)sessionStorage.setItem('pim-unfinished-capture',job.id);
  else sessionStorage.removeItem('pim-unfinished-capture');
 }catch{}
}
function restoredCapture(){
 try{return products.find(p=>p.id===sessionStorage.getItem('pim-unfinished-capture'));}catch{return null;}
}
document.addEventListener('click',event=>{
 const link=event.target.closest?.('a[href^="#"]');
 if(!link||!current)return;
 const [routeName,id]=link.hash.slice(1).split('/');
 if(routeName==='product'&&id===current.id)return;
 const missing=missingCaptureAngles(current);
 if(missing.length){event.preventDefault();toast(missingAngleMessage(missing),true);}
},true);
window.addEventListener('beforeunload',event=>{
 if(!missingCaptureAngles(current).length)return;
 event.preventDefault();event.returnValue='';
});
async function route(){
 cancelNativeCamera();const prevId=current?.id||null;await reloadLocal();
 let r=location.hash.slice(1).split('/');
 const active=current||restoredCapture(),missing=missingCaptureAngles(active);
 if(missing.length&&(r[0]!=='product'||r[1]!==active.id)){
  r=['product',active.id,'gallery'];
  history.replaceState(history.state,'','#'+r.join('/'));
  toast(missingAngleMessage(missing),true);
 }
 const leftProduct=!!prevId&&r[0]!=='product';
 document.body.dataset.page=r[0]||'products';if(r[0]!=='product')current=null;document.querySelectorAll('[data-nav]').forEach(a=>a.classList.toggle('active',a.dataset.nav===(r[0]==='product'?'products':r[0]||'products')));document.querySelectorAll('.nav-group').forEach(g=>{if(g.querySelector('a.active'))g.open=true;});if(r[0]==='product'){current=current?.id===r[1]?current:products.find(p=>p.id===r[1]);section=r[2]||'gallery';if(!current){rememberCapture(null);location.hash='products';toast('ไม่พบสินค้า',true);return;}renderDetail();}else if(r[0]==='summary')renderSummary();else if(r[0]==='imports')renderImports();else if(r[0]==='settings')renderSettings();else renderProducts();updatePageHeading();updateConnection();
 if(leftProduct&&cloud.connected()&&!syncing)refreshCloud(true).catch(()=>{});
}
window.addEventListener('hashchange',()=>route().catch(e=>toast(e.message,true)));
function renderProducts(){
 const invStatuses=stockStatusOptions();
 main.innerHTML=`<section class="queue-pane board-pane"><header class="queue-title"><div><h1>บอร์ดงานถ่าย</h1><p id="board-date"></p></div><div class="queue-title-actions"><details class="queue-menu"><summary aria-label="เมนูนำเข้าและส่งออก">ไฟล์</summary><div class="queue-commands"><button class="primary" id="import">${icon('import')}นำเข้าไฟล์</button><button id="export-pdf">${icon('file')}ส่งออก PDF</button><button id="export-excel">Excel</button><button id="export">CSV</button></div></details><button class="small" id="refresh" aria-label="รีเฟรชจากชีต">${icon('refresh')} รีเฟรช</button></div></header>
 <div class="board-scopes" role="group" aria-label="ช่วงเวลาของงานถ่าย"><div class="board-segment"><button data-scope="today">วันนี้</button><button data-scope="all">ทุกวัน</button></div><button data-scope="backlog" class="board-backlog">${icon('clock')} งานค้างทุกวัน <b id="backlog-count"></b></button></div><div class="queue-tools"><label class="search">${icon('search')}<input id="search" aria-label="ค้นหาสินค้า" placeholder="ค้นหารหัสสินค้า ชื่อ หรือ Location" value="${esc(query)}"></label><button id="filters-toggle" aria-controls="queue-filters" aria-expanded="false">ตัวกรอง</button></div>
 <div id="queue-filters" class="toolbar product-filters" hidden><label class="field">สถานะงานถ่าย<select id="job-status-filter"><option value="all">ทุกสถานะงาน</option>${boardLanes.map(([id,label])=>`<option value="${id}" ${id===filter?'selected':''}>${label}</option>`).join('')}</select></label><label class="field">ไฟล์นำเข้า<select id="batch-filter" aria-label="กรองไฟล์นำเข้า"><option value="">ไฟล์นำเข้าทั้งหมด</option>${batches.map(b=>`<option value="${b.id}" ${batchFilter===b.id?'selected':''}>${esc(b.name)}</option>`).join('')}</select></label><label class="field">Inventory Status<select id="stock-status-filter" aria-label="กรองสถานะสินค้า"><option value="">ทุกสถานะสินค้า</option>${invStatuses.map(v=>`<option value="${esc(v)}" ${stockStatusFilter===v?'selected':''}>${esc(v)}</option>`).join('')}</select></label><label class="field">วันที่อัปโหลด · จาก<input type="date" id="import-from" aria-label="วันที่อัปโหลดเริ่มต้น" value="${esc(importFrom)}" max="${esc(importTo)}"></label><label class="field">ถึงวันที่<input type="date" id="import-to" aria-label="วันที่อัปโหลดสิ้นสุด" value="${esc(importTo)}" min="${esc(importFrom)}"></label><button id="reset-product-filters" class="filter-reset">ล้างตัวกรอง</button><button id="delete-filter-batch" class="danger" ${batchFilter?'':'disabled'}>ลบไฟล์นี้</button></div><p id="filter-summary" class="filter-summary"></p><div id="table-area"></div><div id="sync-status" class="sync-status" role="status" aria-live="polite"></div></section>`;
 const advanced=$('#queue-filters'),toggle=$('#filters-toggle');
 function showFilters(show){advanced.hidden=!show;toggle.setAttribute('aria-expanded',String(show));}
 showFilters(Boolean(filter!=='all'||batchFilter||stockStatusFilter||importFrom||importTo));
 toggle.onclick=()=>showFilters(advanced.hidden);
 $('#delete-filter-batch').onclick=()=>openDeleteImport(batchFilter);$('#reset-product-filters').onclick=()=>{query='';batchFilter='';stockStatusFilter='';importFrom='';importTo='';filter='all';page=1;renderProducts();};$('#import').onclick=openImport;$('#export').onclick=()=>run(()=>exportCSV());$('#export-excel').onclick=()=>run(()=>exportCSV('xlsx'));$('#export-pdf').onclick=()=>openReportPicker();$('#refresh').onclick=()=>run(()=>refreshCloud(false,busy));
 main.querySelector('.queue-commands').addEventListener('click',()=>main.querySelector('.queue-menu').open=false);
 $('#search').oninput=e=>{query=e.target.value;page=1;renderTable();};
 $('#batch-filter').onchange=e=>{batchFilter=e.target.value;if(batchFilter&&boardScope==='today')boardScope='all';page=1;$('#delete-filter-batch').disabled=!batchFilter;renderTable();};
 $('#stock-status-filter').onchange=e=>{stockStatusFilter=e.target.value;page=1;renderTable();};
 for(const [id,isFrom] of [['import-from',true],['import-to',false]])$('#'+id).onchange=e=>{const value=e.target.value;if(value&&boardScope==='today')boardScope='all';if(isFrom)importFrom=value;else importTo=value;$('#import-from').max=importTo;$('#import-to').min=importFrom;page=1;renderTable();};
 $('#job-status-filter').onchange=e=>{filter=e.target.value;page=1;renderTable();};
 main.querySelectorAll('[data-scope]').forEach(b=>b.onclick=()=>{
  boardScope=b.dataset.scope;filter='all';query='';batchFilter='';stockStatusFilter='';importFrom='';importTo='';page=1;
  renderProducts();main.querySelector('[data-scope="'+boardScope+'"]').focus({preventScroll:true});
 });
 renderTable();updateSyncStatus();
}
function filteredProducts(today=todayInBangkok()){
 const from=boardScope==='today'?today:importFrom,to=boardScope==='today'?today:importTo;
 const batchDays=new Map((from||to?batches:[]).map(b=>[b.id,importDay(b)]));
 function matchesDate(p){
  if(!from&&!to)return true;
  const day=batchDays.get(p.importId)||importDay(p);
  return day&&(!from||day>=from)&&(!to||day<=to);
 }
 return products.filter(p=>!p.demo&&(boardScope!=='backlog'||pendingJob(p))&&
  (filter==='all'||status(p)===filter)&&(!batchFilter||p.importId===batchFilter)&&
  (!stockStatusFilter||normalizeInventoryStatus(p.stockStatus)===stockStatusFilter)&&
  (!query||[p.code,p.name,p.stockCompany,p.stockLocation,p.stockStatus].join(' ').toLowerCase().includes(query.toLowerCase()))&&
  matchesDate(p));
}
function jobCloseButton(p){
 if(current?.id===p?.id&&missingCaptureAngles(p).length)return '';
 if(!p||p.demo||!p.importSynced||status(p)==='complete')return '';
 return '<button type="button" class="small job-close" data-job-close="'+esc(p.id)+'">'+(p.closed?'เปิดงานอีกครั้ง':'ปิดงาน')+'</button>';
}
function bindJobClose(container){
 container.querySelectorAll('[data-job-close]').forEach(button=>button.onclick=event=>{
  event.stopPropagation();
  const p=products.find(job=>job.id===button.dataset.jobClose);
  if(!p)return;
  const closed=!p.closed,action=closed?'ปิดงาน':'เปิดงานอีกครั้ง';
  openModal(modalHeader(action+'เฉพาะ Location นี้')+'<div class="modal-body"><b>'+esc(p.code)+'</b><p>'+esc(stockLabel(p)||p.name)+'</p><p>'+ (closed?'ชุดนี้จะออกจากคิวถ่ายรูป รูปที่มีอยู่ยังเปิดดูได้':'ชุดนี้จะกลับเข้าคิวตามจำนวนมุมที่ถ่ายไว้')+'</p></div><div class="modal-footer"><button id="cancel-job-close">ยกเลิก</button><button class="primary" id="confirm-job-close">'+action+'</button></div>');
  $('#cancel-job-close').onclick=closeModal;
  $('#confirm-job-close').onclick=()=>run(async()=>{
   if(syncing)await pullCloud();
   if(!cloud.connected())await cloud.connect(settings);
   busy('กำลังบันทึกสถานะของ Location',25);
   await cloud.setJobClosed({productId:p.id,importId:p.importId,slotKey:stockSlotKey(p.stockCompany,p.stockLocation,p.stockStatus),closed});
   busy('บันทึกสถานะแล้ว · กำลังปรับรายการ',75);
   const saved=await db.get('products',p.id);
   if(saved)await db.put('products',{...saved,closed});
   if(current?.id===p.id)current.closed=closed;
   closeModal();await refreshCloudFresh(true).catch(()=>{});await reloadLocal();
   if(current)renderDetail();else renderProducts();
   toast((closed?'ปิดงานแล้ว':'เปิดงานอีกครั้งแล้ว')+' · '+(p.stockLocation||p.code));
  });
 });
}
function coverPhoto(product){return product.photos?.top?.[0]||ANGLES.map(a=>product.photos?.[a.id]?.[0]).find(Boolean);}
function queueActions(p){
 const n=progress(p);
 return `<div class="queue-actions">${n.total?`<button data-view="${esc(p.id)}">${icon('image')}ดูรูป</button><button data-product-pdf="${esc(p.id)}">${icon('file')}ดาวน์โหลด PDF</button>`:''}<button class="primary" data-open="${esc(p.id)}">${icon('camera')}${p.closed?'รายละเอียด':n.total?'จัดการรูป':'เริ่มถ่าย'}</button>${jobCloseButton(p)}</div>`;
}
function boardCard(p){
 const n=progress(p),id=esc(p.id);
 const cover=coverPhoto(p)?`<img data-list-product="${id}" alt="" loading="lazy">`:'';
 const marks=ANGLES.filter(a=>a.required).map(a=>`<i class="${p.photos?.[a.id]?.length?'taken':angleNotApplicable(p,a.id)?'waived':''}"></i>`).join('');
 return `<article class="board-card" data-job="${id}"><a class="board-card-link" href="#product/${id}">
 <div class="board-card-title"><span class="board-photo list-photo">${icon('camera')}${cover}</span><div><strong>${esc(p.code)}</strong><div>${esc(p.name)}</div></div></div>
 ${listMetadata(p)}<div class="board-progress"><span aria-hidden="true">${marks}</span><small>${n.handled}/7 มุม${n.waived?' · ยกเว้น '+n.waived+' มุม':''} · ${n.total} รูป</small></div></a>
 ${p.dirty?'<small class="draft-indicator">ฉบับร่างในเครื่อง · ยังไม่บันทึก</small>':''}
 ${p.remoteUpdate?`<div class="sync-conflict">ชีตมีข้อมูลชุดใหม่${status(p.remoteUpdate)==='complete'?' (ครบ 7/7)':''}<span class="sync-conflict-actions"><button type="button" data-cloud-view="${id}">ดูรูปจากชีต</button><button type="button" class="primary" data-cloud-accept="${id}">ใช้ข้อมูลจากชีต</button></span></div>`:''}${queueActions(p)}</article>`;
}
function renderTable(){
 const today=todayInBangkok(),match=filteredProducts(today);
 renderedBoardDay=today;
 $('#board-date').textContent=new Intl.DateTimeFormat('th-TH',{timeZone:'Asia/Bangkok',dateStyle:'full'}).format(new Date());
 $('#backlog-count').textContent=products.filter(pendingJob).length+' งาน';
 main.querySelectorAll('[data-scope]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.scope===boardScope)));
 const groups={waiting:[],progress:[],complete:[],closed:[]};
 for(const p of match)groups[status(p)].push(p);
 const hasFilters=Boolean(query||stockStatusFilter||batchFilter||importFrom||importTo||filter!=='all');
 const scopeLabel={today:'นำเข้าวันนี้',all:'งานทุกวัน',backlog:'งานค้างทุกวัน'}[boardScope];
 $('#filter-summary').textContent=scopeLabel+' · '+match.length+' งาน'+(hasFilters?' ตามตัวกรอง':'');
 const limit=6*page,area=$('#table-area'),closedOpen=area.querySelector('.board-closed')?.open||filter==='closed';
 function laneCards(rows){return rows.slice(0,limit).map(boardCard).join('')||'<p class="board-lane-empty">ไม่มีงาน</p>';}
 const lanes=boardLanes.filter(([id])=>id!=='closed'&&(filter==='all'||id===filter)&&(boardScope!=='backlog'||id!=='complete'));
 const closed=groups.closed;
 area.innerHTML=(match.length?`<div class="status-board">${lanes.map(([id,label])=>`<section class="board-lane" data-lane="${id}"><h2><i></i>${label}<span>${groups[id].length}</span></h2><div class="board-cards">${laneCards(groups[id])}</div></section>`).join('')}</div>
 ${closed.length?`<details class="board-closed" ${closedOpen?'open':''}><summary>ปิดงานแล้ว · ${closed.length} งาน</summary><div class="board-cards">${laneCards(closed)}</div></details>`:''}
 ${Object.values(groups).some(rows=>rows.length>limit)?'<button id="board-more">แสดงงานเพิ่มเติม</button>':''}`:
 `<div class="empty board-empty">${icon('camera')}<h3>${hasFilters?'ไม่พบงานตามตัวกรอง':boardScope==='today'?'วันนี้ยังไม่มีงานนำเข้า':boardScope==='backlog'?'ไม่มีงานค้าง':'ยังไม่มีงานถ่าย'}</h3>
 <button id="empty-import">${icon('import')}นำเข้าไฟล์</button>${!products.length?'<button class="ghost" id="demo">ทดลองถ่ายด้วยข้อมูลสมมติ</button>':''}</div>`);
 $('#board-more')?.addEventListener('click',()=>{page++;renderTable();});
 $('#empty-import')?.addEventListener('click',openImport);$('#demo')?.addEventListener('click',()=>run(addDemo));
 function bindActions(container){
  container.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>location.hash='product/'+b.dataset.open);
 container.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{const p=products.find(x=>x.id===b.dataset.view);if(p)openPhotoViewer(p,{modal,openModal,modalHeader,photoUrl,thumbnailUrl});});
 container.querySelectorAll('[data-cloud-view]').forEach(b=>b.onclick=()=>{const p=products.find(x=>x.id===b.dataset.cloudView)?.remoteUpdate;if(p)openPhotoViewer(p,{modal,openModal,modalHeader,photoUrl,thumbnailUrl});});
 container.querySelectorAll('[data-cloud-accept]').forEach(b=>b.onclick=()=>run(()=>acceptCloudVersion(b.dataset.cloudAccept)));
 container.querySelectorAll('[data-product-pdf]').forEach(b=>b.onclick=()=>{if(working)return toast('กำลังสร้างไฟล์ กรุณารอสักครู่');const p=products.find(x=>x.id===b.dataset.productPdf);if(p){openReportPicker([p]);$('#make-pdf').click();}});
 bindJobClose(container);
 }
 bindActions(main);hydrateListPhotos();
}
async function addDemo(){let p=products.find(p=>p.demo);if(!p){p={id:uid(),code:'DEMO-001',name:'สินค้าตัวอย่างสำหรับทดลองถ่ายรูป',purpose:'ข้อมูลสมมติ • ทดลองใช้งาน',demo:true,createdAt:stamp(),photos:{},fields:{},dimensions:{},dirty:true};await db.put('products',p);}location.hash='product/'+p.id;}
async function acceptCloudVersion(productId){
 const local=await db.get('products',productId);
 if(!local?.remoteUpdate)return;
 const accepted={...local.remoteUpdate,importSynced:true};
 delete accepted.remoteUpdate;
 await db.put('products',accepted);
 await reloadLocal();
 if(current?.id===productId){current=products.find(x=>x.id===productId)||accepted;rememberCapture(current);renderDetail();}
 else refreshProductView();
 toast('อัปเดตเป็นข้อมูลล่าสุดจากชีตแล้ว');
}
function renderDetail(){
 rememberCapture(current);
 const p=current,n=progress(p),sibs=siblingProducts(p),sibIndex=sibs.findIndex(x=>x.id===p.id)+1,snap=p.stockSnapshot||null;
 const stCompany=snap?.company||p.stockCompany||'',stLocation=snap?.location||p.stockLocation||'',stStatus=normalizeInventoryStatus(snap?.status||p.stockStatus||''),stQty=snap?.qty!==undefined&&snap?.qty!==''?snap.qty:(p.stockQty??'');
 const scoped=Boolean(stCompany||stLocation||stStatus);
 const scopeBar=scoped?`<div class="detail-stock-scope">${stockStatusBadge(stStatus)}<span class="scope-loc">${esc([stCompany,stLocation].filter(Boolean).join(' · ')||'ไม่ระบุ Location')}</span>${stQty!==''&&stQty!==undefined?`<span class="scope-qty">Qty ${esc(stQty)}</span>`:''}${sibs.length>1?`<span class="scope-count">ชุดที่ ${sibIndex} / ${sibs.length}</span>`:''}${snap?.capturedAt?`<span class="scope-count">บันทึกสถานะเมื่อ ${esc(fmtDate(snap.capturedAt))}</span>`:''}</div>`:'';
 const conflictBanner=p.remoteUpdate?`<div class="detail-conflict-banner"><div><b>เครื่องอื่นบันทึกข้อมูลชุดใหม่ลงชีตแล้ว</b><small>${status(p.remoteUpdate)==='complete'?'ในชีตดำเนินการครบ 7/7 มุมแล้ว · กด “ใช้ข้อมูลจากชีต” เพื่อซิงก์ให้ตรงกัน':'มี Revision ใหม่ในชีต · ตรวจสอบหรือเลือกใช้ข้อมูลจากชีตได้'}</small></div><div class="actions"><button type="button" class="small" id="detail-cloud-view">ดูรูปจากชีต</button><button type="button" class="small primary" id="detail-cloud-accept">ใช้ข้อมูลจากชีต</button></div></div>`:'';
 const infoRows=[['Item Code',p.code],['Description',p.name],...(scoped?[['Stock Company',stCompany||'—'],['Stock Location',stLocation||'—'],['Inventory Status',stStatus||'—'],[snap?.capturedAt?'On Hand Qty (ณ เวลาถ่าย)':'On Hand Qty (ณ วันนำเข้า)',stQty!==''&&stQty!==undefined?stQty:'—'],...(snap?.capturedAt?[['บันทึกสถานะสต็อกเมื่อ',fmtDate(snap.capturedAt)]]:[])]:[]),['Purpose of request',p.purpose||'—'],['ไฟล์ต้นฉบับ',batches.find(b=>b.id===p.importId)?.name||'—'],['แท็บ / แถวต้นฉบับ',p.sourceSheet?p.sourceSheet+' / '+p.sourceRow:'—'],['ชื่อผู้ถ่าย',p.fields?.photographer||'ยังไม่ระบุ'],['Revision ที่แสดง / Export',p.newRevision?'ฉบับร่างใหม่':p.revisionNumber||'ยังไม่บันทึก'],['บันทึกลงชีตล่าสุด',fmtDate(p.syncedAt)]];
 main.innerHTML=`<div class="detail-top"><button class="icon-button" id="back" aria-label="กลับรายการสินค้า">${icon('back')}</button><div><div class="breadcrumb"><a href="#products">รายการสินค้า</a> / รายละเอียดสินค้า</div><h1>${esc(p.code)}</h1>${scopeBar}<p class="subtext">${esc(p.name)}</p></div><div class="actions">${badge(p)}<button id="product-pdf" ${n.total?'':'disabled'}>${icon('file')}PDF</button></div></div>${conflictBanner}${p.demo?'<div class="notice">ข้อมูลสมมติสำหรับทดลองหน้าถ่ายรูป • จะไม่ส่งสินค้าตัวอย่างนี้ขึ้น Google</div>':''}<details class="panel detail-disclosure"><summary class="panel-head"><h2>ข้อมูลสินค้า</h2><span class="badge neutral">${p.baseRevision?'มีเวอร์ชันในชีต':'ฉบับร่าง'}</span></summary><div class="panel-body detail-grid"><div class="details">${infoRows.map(([k,v])=>`<dl><dt>${k}</dt><dd>${k==='Inventory Status'&&v!=='—'?stockStatusBadge(v):esc(v)}</dd></dl>`).join('')}</div><div class="overall"><h3>ความคืบหน้าการถ่ายรูป</h3><b>${n.required}<small> / 7 มุมบังคับ</small></b><div class="progress-track"><i style="width:${n.handled/7*100}%"></i></div><small>${n.waived?'ยกเว้น '+n.waived+' มุม · ':''}${n.total} รูปทั้งหมด · สูงสุดมุมละ 5 รูป</small></div></div></details><details class="panel detail-disclosure"><summary>Location และสต็อก</summary><div class="panel-body"><div id="stock-summary">กำลังตรวจสต็อก…</div></div></details><div class="section-tabs">${[['gallery','ภาพถ่ายสินค้า'],['details','ขนาดและข้อมูลเพิ่มเติม'],['history','ประวัติการบันทึก']].map(([id,label])=>`<button data-section="${id}" class="${section===id?'active':''}">${label}</button>`).join('')}</div><div id="detail-content"></div>`;
 loadStock(p);
 $('#detail-cloud-view')?.addEventListener('click',()=>{if(p.remoteUpdate)openPhotoViewer(p.remoteUpdate,{modal,openModal,modalHeader,photoUrl,thumbnailUrl});});
 $('#detail-cloud-accept')?.addEventListener('click',()=>run(()=>acceptCloudVersion(p.id)));
 $('#product-pdf').onclick=()=>run(async()=>{await saveDraft();openReportPicker([current]);});$('#back').onclick=()=>location.hash='products';main.querySelectorAll('[data-section]').forEach(b=>b.onclick=()=>location.hash='product/'+p.id+'/'+b.dataset.section);if(p.closed){$('#detail-content').innerHTML='<section class="panel modal-body">'+badge(p)+' · ยกเว้นการถ่ายรูป '+jobCloseButton(p)+'</section>';bindJobClose($('#detail-content'));return;}if(section==='details')renderFields();else if(section==='history')renderHistory();else renderGallery();renderSaveBar();
}
function renderGallery(){
 const galleryJob=current,prefs=studioPrefs();
 const nextAngle=ANGLES.find(a=>a.required&&!current.photos?.[a.id]?.length&&!angleNotApplicable(current,a.id));
 $('#detail-content').innerHTML=`<section class="panel"><div class="panel-head"><div><h2>ภาพถ่ายสินค้า</h2>${nextAngle&&isMobileCameraDevice()?`<button class="primary next-camera" data-camera="${nextAngle.id}">${icon('camera')}ถ่ายมุมถัดไป · ${nextAngle.thai}</button>`:''}</div><small><span class="required">*</span> มุมบังคับ · ถ่ายอย่างน้อย 1 รูป หรือระบุว่าไม่มีมุมนี้</small></div><div class="panel-body"><div class="studio-mode-bar"><div class="studio-mode-info">${icon('wand')}<div><b>ตัดพื้นหลัง / ฉากขาวสตูดิโอ</b><small>เริ่มต้นเป็นปิด (ต้นฉบับ) · เลือกเปิดหน้าแต่งหลังถ่ายหรือฉากขาวอัตโนมัติได้เอง</small></div></div><div class="studio-mode-segment" role="group" aria-label="โหมดฉากขาวหลังถ่าย">${[['off','ปิด (ต้นฉบับ)'],['ask','หลังถ่ายเปิดหน้าแต่ง'],['auto-white','ฉากขาวอัตโนมัติ']].map(([id,label])=>`<button type="button" data-studio-mode="${id}" aria-pressed="${prefs.mode===id}">${label}</button>`).join('')}</div></div><div class="gallery">${[...ANGLES].sort((a,b)=>Number(!!current.photos?.[a.id]?.length)-Number(!!current.photos?.[b.id]?.length)).map(a=>{const photos=current.photos?.[a.id]||[],waived=angleNotApplicable(current,a.id);return `<article class="angle-card ${photos.length?'done':''}"><div class="angle-heading"><div><b>${a.name}${a.required?'<span class="required">*</span>':''}</b><div style="font-size:10px;color:#91a0ad;margin-top:4px">${a.thai}</div></div><small>${photos.length} / 5 รูป</small></div><div class="photo-strip">${photos.length?photos.map((ph,idx)=>`<div class="photo-tile">${icon('image')}<img data-photo="${ph.id}" data-fileid="${ph.fileId||''}" data-angle="${a.id}" data-name="${esc(ph.name||'')}" alt="${esc(a.name)} รูปที่ ${idx+1}"><button type="button" class="studio-edit-photo" data-studio-edit="${ph.id}" data-angle="${a.id}" title="ตัดพื้นหลัง / ทำฉากขาวสตูดิโอ" aria-label="ตัดพื้นหลัง / ทำฉากขาวสตูดิโอ · ${esc(a.name)} รูปที่ ${idx+1}">${icon('wand')}</button><button class="remove-photo" data-remove="${ph.id}" data-angle="${a.id}" aria-label="ลบ ${esc(a.name)} รูปที่ ${idx+1}">×</button><span class="slot">${idx+1} · ${size(ph.size||0)}</span></div>`).join(''):`<div class="photo-empty">${icon('image')}<span>${waived?'ระบุแล้ว · ไม่มีมุมนี้สำหรับสินค้า':'ยังไม่มีภาพ'+esc(a.thai)+'<br>ถ่ายรูปหรือเลือกภาพจากคลัง'}</span></div>`}</div><div class="angle-actions"><button data-camera="${a.id}" ${waived||photos.length>=MAX_PHOTOS||!isMobileCameraDevice()?'disabled':''}>${icon('camera')}ถ่ายรูป</button><button type="button" data-library="${a.id}" aria-label="เลือกจากคลังรูปภาพ · ${esc(a.name)}" ${waived||photos.length>=MAX_PHOTOS?'disabled':''}>${icon('image')}เลือกจากคลังรูปภาพ</button><input type="file" id="library-${a.id}" accept="image/jpeg,image/png,image/webp" multiple hidden>${!photos.length?`<button type="button" class="angle-waiver" data-waiver="${a.id}" aria-pressed="${waived}">${waived?'กลับมาถ่ายมุมนี้':'ไม่มีมุมนี้สำหรับสินค้า'}</button>`:''}</div></article>`;}).join('')}</div><div class="bottom-bar"><small>JPG, PNG, WebP · สูงสุด 20 MB ต่อรูป<br>เพิ่มรูปแล้วอัปโหลดเข้า Drive อัตโนมัติ · กด “บันทึกลง Google” เมื่อถ่ายครบ</small><div class="actions"><span>${isMobileCameraDevice()?'ใช้กล้องโทรศัพท์หรือ iPad':'เปิดหน้านี้บนโทรศัพท์หรือ iPad เพื่อถ่ายรูป'}</span></div></div></div></section>`;
 main.querySelectorAll('[data-studio-mode]').forEach(btn=>btn.onclick=()=>{
  saveStudioPrefs({mode:btn.dataset.studioMode}).then(()=>{if(current===galleryJob)renderDetail();}).catch(e=>toast(e.message,true));
 });
 main.querySelectorAll('[data-camera]').forEach(b=>b.onclick=()=>openCamera(b.dataset.camera));
 main.querySelectorAll('[data-waiver]').forEach(button=>button.onclick=()=>run(async()=>{
  const angle=button.dataset.waiver;
  if(current!==galleryJob||galleryJob.closed||galleryJob.photos?.[angle]?.length)return;
  const updated=await db.setAngleWaiver(galleryJob.id,angle,!angleNotApplicable(galleryJob,angle));
  Object.assign(galleryJob,updated);
  if(current===galleryJob)renderDetail();
 }));
 main.querySelectorAll('[data-library]').forEach(button=>{
  const angle=button.dataset.library,input=$('#library-'+angle);
  button.onclick=()=>{if(!working)input.click();};
  input.onchange=()=>{
   const files=Array.from(input.files);input.value='';
   if(!files.length||current!==galleryJob||galleryJob.closed)return;
   run(()=>addPhotos(angle,files));
  };
 });
 main.querySelectorAll('[data-studio-edit]').forEach(b=>b.onclick=()=>openExistingPhotoStudio(b.dataset.angle,b.dataset.studioEdit));
 main.querySelectorAll('[data-remove]').forEach(b=>b.onclick=()=>confirmRemove(b.dataset.angle,b.dataset.remove));
 hydrateImages();
 if(prefs.mode!=='off'&&prefs.model==='u2netp'&&navigator.onLine!==false){
  setTimeout(()=>warmupStudioModel('u2netp'),600);
 }
}
async function photoUrl(photo){
 if(objectUrls.has(photo.id))return objectUrls.get(photo.id);
 if(photoLoads.has(photo.id))return photoLoads.get(photo.id);
 const loading=(async()=>{const blob=await readPhotoBlob(photo);
 if(!blob)return null;const url=URL.createObjectURL(blob);objectUrls.set(photo.id,url);return url;
 })();photoLoads.set(photo.id,loading);try{return await loading;}finally{photoLoads.delete(photo.id);}
}
async function readPhotoBlob(photo){
 const asset=await db.get('assets',photo.id);let blob=asset?.blob;
 if(!blob&&photo.fileId&&cloud.connected()){blob=await cloud.photoBlob(photo.fileId);try{await db.put('assets',{id:photo.id,blob,fileId:photo.fileId,cachedAt:stamp()});}catch{/* Viewing still works if device storage is full. */}}
 return blob;
}
// A thumbnail is a display derivative. The original remains in the photo asset slot for PDF and zoom.
const thumbnailLoads=new Map(),thumbnailMemory=new Map(),thumbnailQueue=[];
let thumbnailActive=0,thumbnailObserver;
function pumpThumbnails(){
 while(thumbnailActive<3&&thumbnailQueue.length){
  const job=thumbnailQueue.shift();
  if(!job.needed()){job.resolve(null);continue;}
  thumbnailActive++;
  Promise.resolve().then(job.load).then(job.resolve,job.reject).finally(()=>{thumbnailActive--;pumpThumbnails();});
 }
}
async function localThumbnail(blob){
 const image=new Image(),original=URL.createObjectURL(blob);
 try{
  image.src=original;await image.decode();
  const scale=Math.min(1,256/Math.max(image.width,image.height)),canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
  canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
  return canvas.toDataURL('image/webp',0.82);
 }finally{URL.revokeObjectURL(original);}
}
function thumbnailUrl(photo,needed=()=>true){
 const key='thumb256:'+(photo.fileId||photo.id);
 if(thumbnailMemory.has(key))return Promise.resolve(thumbnailMemory.get(key));
 const existing=thumbnailLoads.get(key);if(existing){existing.users.push(needed);return existing.promise;}
 const users=[needed];
 async function load(){
  let url=(await db.get('assets',key))?.url;
  if(!url){
   let blob=(await db.get('assets',photo.id))?.blob;
   if(!blob&&photo.fileId&&cloud.connected())blob=await cloud.photoBlob(photo.fileId,true);
   if(!blob)return null;
   url=await localThumbnail(blob);
   try{await db.put('assets',{id:key,url});}catch{/* Still display when storage is full. */}
  }
  if(thumbnailMemory.size>=96)thumbnailMemory.delete(thumbnailMemory.keys().next().value);
  thumbnailMemory.set(key,url);return url;
 }
 const promise=new Promise((resolve,reject)=>{thumbnailQueue.push({load,resolve,reject,needed:()=>users.some(fn=>fn())});pumpThumbnails();}).finally(()=>thumbnailLoads.delete(key));
 thumbnailLoads.set(key,{promise,users});return promise;
}
function scheduleThumbnails(images,lookup){
 thumbnailObserver?.disconnect();
 const load=async img=>{
  const photo=lookup(img);if(!photo||!img.isConnected)return;
  try{
   const url=await thumbnailUrl(photo,()=>img.isConnected);
   if(!img.isConnected)return;
   if(url){img.src=url;return;}
  }catch{/* Show the placeholder and keep the original accessible. */}
  if(img.isConnected){img.title='ภาพย่อยังไม่พร้อม · เปิดดูรูปต้นฉบับได้';img.dispatchEvent(new Event('error'));}
 };
 if(!('IntersectionObserver' in window)){images.forEach(load);return;}
 const observer=new IntersectionObserver(entries=>{
  for(const entry of entries)if(entry.isIntersecting){observer.unobserve(entry.target);load(entry.target);}
 },{rootMargin:'120px'});
 thumbnailObserver=observer;images.forEach(img=>observer.observe(img));
}
function hydrateImages(){
 const images=main.querySelectorAll('img[data-photo]'),lookup=img=>({id:img.dataset.photo,fileId:img.dataset.fileid,angle:img.dataset.angle,name:img.dataset.name});
 trackPhotoProgress($('#detail-content'),images);scheduleThumbnails(images,lookup);
 for(const img of images)img.onclick=()=>run(async()=>{
  const photo=lookup(img),url=await photoUrl(photo);if(!img.isConnected)return;
  if(!url)return toast('เชื่อมต่อ Google เพื่อโหลดภาพ');
  openModal(modalHeader('ภาพถ่ายสินค้า')+`<div class="modal-body"><img class="lightbox" src="${url}" alt="ภาพถ่ายสินค้า"></div>`+(current&&!current.closed&&photo.angle?`<div class="modal-footer"><small>ปรับพื้นหลังเป็นฉากขาวสตูดิโอหรือโปร่งใสได้</small><button type="button" class="primary" id="lightbox-studio">${icon('wand')}ตัดพื้นหลัง / ทำฉากขาวสตูดิโอ</button></div>`:''));
  $('#lightbox-studio')?.addEventListener('click',()=>{closeModal();openExistingPhotoStudio(photo.angle,photo.id);});
 });
}
function studioPrefs(){return normalizeStudioSettings(settings?.studio);}
async function saveStudioPrefs(patch){
 const currentPrefs=studioPrefs();
 settings.studio=normalizeStudioSettings({...currentPrefs,...patch,modeVersion:currentPrefs.modeVersion,modelVersion:currentPrefs.modelVersion});
 await db.put('settings',settings);
 return settings.studio;
}
async function commitPreparedPhotos(job,angle,prepared){
 if(current!==job||job.closed)return;
 const assets=prepared.map(item=>({id:uid(),blob:item.blob,name:item.name}));
 const updated=await db.appendPhotos(job.id,angle,assets,currentPhotographer(job));
 Object.assign(job,updated);
 if(current===job){
  renderDetail();
  toast('เพิ่ม '+prepared.length+' รูปแล้ว · เริ่มอัปโหลดเข้า Drive');
 }
 if(!job.demo)queuePhotoUpload(job);
}
async function replaceExistingPhoto(job,angle,oldPhotoId,item){
 if(current!==job||job.closed)return;
 const newAsset={id:uid(),blob:item.blob,name:item.name};
 const updated=await db.replacePhoto(job.id,angle,oldPhotoId,newAsset,currentPhotographer(job));
 const oldUrl=objectUrls.get(oldPhotoId);
 if(oldUrl){URL.revokeObjectURL(oldUrl);objectUrls.delete(oldPhotoId);}
 thumbnailMemory.delete('thumb256:'+oldPhotoId);
 Object.assign(job,updated);
 if(current===job){
  renderDetail();
  toast('อัปเดตรูปฉากขาวสตูดิโอแล้ว · เริ่มอัปโหลดเข้า Drive');
 }
 if(!job.demo)queuePhotoUpload(job);
}
function openExistingPhotoStudio(angle,photoId){
 const job=current;
 if(!job||job.closed)return;
 const photo=(job.photos?.[angle]||[]).find(x=>x.id===photoId);
 if(!photo)return;
 const angleInfo=ANGLES.find(a=>a.id===angle);
 const angleLabel=angleInfo?angleInfo.name+' · '+angleInfo.thai:angle;
 run(async()=>{
  busy('กำลังโหลดภาพต้นฉบับ',25);
  const blob=await readPhotoBlob(photo);
  if(!blob)throw Error('กรุณาเชื่อมต่อ Google เพื่อโหลดภาพต้นฉบับก่อนแต่ง');
  const file=new File([blob],photo.name||'photo.jpg',{type:blob.type||'image/jpeg'});
  queueMicrotask(()=>{
   if(current!==job||job.closed)return;
   openStudioEditor({
    file,
    angleLabel,
    existingPhoto:true,
    studioSettings:studioPrefs(),
    modal,
    openModal,
    closeModal,
    modalHeader,
    onSettingsChange:patch=>saveStudioPrefs(patch).catch(()=>{}),
    onSave:result=>run(async()=>{
     if(result.output==='original')return;
     await replaceExistingPhoto(job,angle,photoId,result);
    })
   });
  });
  return false;
 });
}
function openStudioFlow(job,angle,files,{fromCamera=false}={}){
 if(!files.length||current!==job||job.closed)return;
 const angleInfo=ANGLES.find(a=>a.id===angle);
 const angleLabel=angleInfo?angleInfo.name+' · '+angleInfo.thai:angle;
 if(files.length===1){
  openStudioEditor({
   file:files[0],
   angleLabel,
   fromCamera,
   studioSettings:studioPrefs(),
   modal,
   openModal,
   closeModal,
   modalHeader,
   onSettingsChange:patch=>saveStudioPrefs(patch).catch(()=>{}),
   onRetake:fromCamera?()=>openCamera(angle):null,
   onSave:result=>run(async()=>{
    const item=result.output==='original'?await optimizePhoto(result.blob):result;
    await commitPreparedPhotos(job,angle,[item]);
   })
  });
  return;
 }
 openBatchStudioPicker({
  files,
  angleLabel,
  studioSettings:studioPrefs(),
  modal,
  openModal,
  closeModal,
  modalHeader,
  onChoose:choice=>{
   if(choice==='original'){run(()=>addPhotos(angle,files,{skipStudio:true}));return;}
   saveStudioPrefs({output:choice}).catch(()=>{});
   run(async()=>{
    const prefs={...studioPrefs(),output:choice};
    const prepared=[];
    for(let i=0;i<files.length;i++){
     const base=Math.floor(i/files.length*90);
     busy('กำลังทำฉากขาว '+(i+1)+'/'+files.length,base);
     try{
      prepared.push(await processStudioPhoto(files[i],{...prefs,onProgress:p=>busy(p.label+' ('+(i+1)+'/'+files.length+')',base+Math.round((p.percent||0)*0.9/files.length))}));
     }catch(err){
      toast('รูปที่ '+(i+1)+' ตัดพื้นหลังไม่สำเร็จ ใช้ภาพปกติแทน: '+(err?.message||''),true);
      prepared.push(await optimizePhoto(files[i]));
     }
    }
    await commitPreparedPhotos(job,angle,prepared);
   });
  }
 });
}

function currentPhotographer(p=current){return String(settings.photographer??p?.fields?.photographer??'').trim();}
function assignPhotographer(p,name){p.fields??={};if(p.fields.photographer!==name){p.fields.photographer=name;p.dirty=true;p.pendingRevision=null;}}
async function changePhotographer(p,value){const name=String(value||'').trim();settings.photographer=name;assignPhotographer(p,name);await db.put('settings',settings);p.updatedAt=stamp();await db.put('products',p);}
async function saveDraft(){current.updatedAt=stamp();await db.put('products',current);}

async function addPhotos(angle,files,{fromCamera=false,skipStudio=false}={}){
 const job=current;
 if(!files.length||!job||job.closed||angleNotApplicable(job,angle))return;
 const remaining=MAX_PHOTOS-(job.photos?.[angle]?.length||0);
 if(files.length>remaining)throw Error('มุมนี้เหลือ '+remaining+' ช่อง กรุณาเลือกไม่เกินจำนวนที่เหลือ');
 for(const file of files)validatePhotoFile(file);
 const prefs=studioPrefs();
 if(!skipStudio&&prefs.mode==='ask'){
  queueMicrotask(()=>openStudioFlow(job,angle,files,{fromCamera}));
  return false;
 }
 const prepared=[];
 if(!skipStudio&&prefs.mode==='auto-white'){
  for(let i=0;i<files.length;i++){
   const base=Math.floor(i/files.length*90);
   busy('กำลังทำฉากขาว '+(i+1)+'/'+files.length,base);
   try{
    prepared.push(await processStudioPhoto(files[i],{...prefs,output:'studio-white',onProgress:p=>busy(p.label+' ('+(i+1)+'/'+files.length+')',base+Math.round((p.percent||0)*0.9/files.length))}));
   }catch(err){
    toast('ตัดพื้นหลังอัตโนมัติไม่สำเร็จ ใช้ภาพปกติแทน: '+(err?.message||''),true);
    prepared.push(await optimizePhoto(files[i]));
   }
  }
 }else{
  for(const file of files)prepared.push(await optimizePhoto(file));
 }
 await commitPreparedPhotos(job,angle,prepared);
}
function confirmRemove(angle,id){openModal(modalHeader('นำรูปออกจากมุมนี้')+`<div class="modal-body"><p>รูปจะถูกนำออกจากฉบับร่างนี้ รูปที่เคยบันทึกใน Drive ยังอยู่ในประวัติเดิม</p></div><div class="modal-footer"><button id="cancel-remove">ยกเลิก</button><button class="danger" id="confirm-remove">นำรูปออก</button></div>`);$('#cancel-remove').onclick=closeModal;$('#confirm-remove').onclick=()=>run(async()=>{current.photos[angle]=current.photos[angle].filter(p=>p.id!==id);current.dirty=true;current.pendingRevision=null;await saveDraft();closeModal();renderDetail();});}
function openCamera(angle){
 if(working)return toast('กำลังบันทึก กรุณารอสักครู่');
 const productId=current.id;
 try{openNativeCamera({onPhoto:file=>{if(current?.id!==productId)return toast('กรุณาเปิดสินค้าเดิมแล้วถ่ายรูปใหม่',true);run(()=>addPhotos(angle,[file],{fromCamera:true}));}});}catch(e){toast(e.message,true);}
}

const fieldList=[['company','Company'],['brand','Brand'],['group','Item Group'],['size','Size'],['color','Color'],['style','Style'],['po','Purchase Order (PO NO.)'],['lot','Ref. Lot No.'],['uom','UOM']];
function renderFields(){
 const fields=current.fields||{},dims=current.dimensions||{};
 $('#detail-content').innerHTML=`<section class="panel"><div class="panel-head"><h2>ข้อมูลเพิ่มเติม</h2><small>บันทึกฉบับร่างเมื่อแก้ไขเสร็จ</small></div><div class="panel-body"><div class="grid3">${fieldList.map(([k,label])=>`<label class="field">${label}<input data-field="${k}" value="${esc(fields[k])}" placeholder="—"></label>`).join('')}</div><div style="margin-top:18px"><label class="field">Remark${choiceControl('remark',fields.remark||'')}</label></div></div></section><section class="panel"><div class="panel-head"><h2>Dimension & Weight</h2><small>หน่วย cm / kg</small></div><div class="panel-body table-wrap"><table class="dimension-table"><thead><tr><th>ประเภท</th>${['Width (cm)','Length (cm)','Height (cm)','Net Weight (kg)','Gross Weight (kg)'].map(v=>`<th>${v}</th>`).join('')}</tr></thead><tbody>${[['physical','Physical Product'],['inner','Original Package (Inner)'],['outer','Original Package (Outer)'],['delivery','Delivery Package']].map(([k,label])=>`<tr><td>${label}</td>${['width','length','height','net','gross'].map(n=>`<td><input type="number" min="0" step="any" data-dim="${k}.${n}" aria-label="${label} ${n}" value="${esc(dims[k]?.[n])}" placeholder="—"></td>`).join('')}</tr>`).join('')}</tbody></table></div></section>`;
 bindChoices();
 main.querySelectorAll('[data-field]').forEach(input=>input.onchange=async()=>{try{current.fields??={};current.fields[input.dataset.field]=input.value;current.dirty=true;current.pendingRevision=null;await saveDraft();}catch(e){toast(e.message,true);}});
 main.querySelectorAll('[data-dim]').forEach(input=>input.onchange=async()=>{try{if(!input.checkValidity()){input.reportValidity();return;}const [k,n]=input.dataset.dim.split('.');current.dimensions??={};current.dimensions[k]??={};current.dimensions[k][n]=input.value===''?'':Number(input.value);current.dirty=true;current.pendingRevision=null;await saveDraft();}catch(e){toast(e.message,true);}});
}
function renderHistory(){
 const scopeTitle=hasStockScope(current)?' · '+stockLabel(current):'';
 $('#detail-content').innerHTML='<section class="panel"><div class="panel-head"><h2>Revision · '+esc(current.code+scopeTitle)+'</h2><button id="new-revision">ถ่ายใหม่เป็น Revision ถัดไป</button></div><div class="panel-body" id="history-content"><p class="help">กำลังโหลดประวัติของชุดสินค้านี้…</p></div></section>';
 $('#new-revision').onclick=()=>run(async()=>{
  if(!cloud.connected())throw Error('เชื่อม Google ก่อนเริ่ม Revision ใหม่');
  if(current.dirty&&(progress(current).total||progress(current).waived))return toast('บันทึกฉบับร่างลง Google ก่อนเริ่ม Revision ใหม่',true);
  const history=await cloud.itemHistory(current.code,current);current.itemHead=history.at(-1)?.[0]||null;current.photos={};if(current.fields)delete current.fields.notApplicableAngles;current.newRevision=true;current.revisionNumber=history.length+1;current.fields={...current.fields,photographer:currentPhotographer()};current.pendingRevision=null;current.dirty=true;await saveDraft();location.hash='product/'+current.id+'/gallery';
 });
 const p=current; (async()=>{try{
  if(!cloud.connected())throw Error('เชื่อม Google เพื่อเลือก Revision ที่เคยถ่ายไว้');
  const rows=await cloud.itemHistory(p.code,p);if(current!==p||!$('#history-content'))return;
  $('#history-content').innerHTML=rows.length?rows.map((r,i)=>{const meta=JSON.parse(r[4]||'{}'),photos=JSON.parse(r[5]||'{}'),chosen=p.baseRevision===r[0]&&!p.newRevision,snap=meta.stockSnapshot,incomplete=validatePhotos({photos,fields:meta.fields}).length>0;return '<div class="revision-item"><div><b>Revision '+(meta.revisionNumber||i+1)+' '+(snap?.status?stockStatusBadge(snap.status):'')+'</b>'+(snap?'<p class="revision-stock-snap">'+esc([snap.company,snap.location].filter(Boolean).join(' · ')+(snap.qty!==undefined&&snap.qty!==''?' · Qty '+snap.qty:''))+'</p>':'')+'<p>'+esc(meta.fields?.photographer||'ไม่ได้ระบุผู้ถ่าย')+' · '+fmtDate(r[2])+'</p><small>'+Object.values(photos).reduce((n,a)=>n+a.length,0)+' รูป'+(r[1]!==p.id?' · จากงานนำเข้าอื่น':'')+'</small></div><button data-use-revision="'+esc(r[0])+'" '+(chosen||incomplete?'disabled':'')+'>'+ (chosen?'กำลังแสดง / Export':incomplete?'ชุดนี้ยังถ่ายไม่ครบ':'ใช้ชุดนี้แสดง / Export')+'</button></div>';}).reverse().join(''):'<p class="subtext">ยังไม่มี Revision ของชุดสินค้านี้</p>';
  main.querySelectorAll('[data-use-revision]').forEach(b=>b.onclick=()=>{
   const select=()=>run(async()=>{busy('กำลังเลือก Revision');await cloud.selectRevision(current,b.dataset.useRevision);closeModal();renderDetail();toast('Data และ PDF จะใช้ Revision ที่เลือก');});
   if(current.dirty){openModal(modalHeader('เปลี่ยนชุดรูปที่แสดง')+'<div class="modal-body"><p>มีฉบับร่างที่ยังไม่บันทึก การเลือกชุดเดิมจะแทนที่ฉบับร่างของรายการนี้ รูปที่เคยบันทึกใน Drive ยังอยู่</p><button id="confirm-select">เลือก Revision นี้</button></div>');$('#confirm-select').onclick=select;}else select();
  });
 }catch(e){if(current===p&&$('#history-content'))$('#history-content').textContent=e.message;}})();
}
async function loadStock(p){
 const target=$('#stock-summary');if(!target)return;
 const sibs=siblingProducts(p);
 const renderSiblingChips=(list,heading)=>list.length?`<div class="stock-siblings-extra"><small>${esc(heading)}</small><div class="sibling-chips">${list.map(s=>{const st=status(s),n=progress(s),active=s.id===p.id;return `<button type="button" class="sibling-chip ${active?'active':''}" data-switch-job="${s.id}" ${active?'disabled':''}>${stockStatusBadge(s.stockStatus)}<span>${esc([s.stockCompany,s.stockLocation].filter(Boolean).join(' · ')||s.code)}</span><small>${s.closed?'ปิดงานแล้ว':st==='complete'?'ครบแล้ว 7/7':n.handled+'/7 มุม'}</small></button>`;}).join('')}</div></div>`:'';
 if(!cloud.connected()){target.innerHTML=(sibs.length>1?renderSiblingChips(sibs,'ชุดถ่ายของรหัสนี้ ('+sibs.length+' ชุด · คลิกเพื่อสลับ)'):'')+'<p class="help">เชื่อม Google เพื่อดูสต็อก VP / VSP ล่าสุดและแก้ไข Location</p>';target.querySelectorAll('[data-switch-job]').forEach(el=>el.onclick=()=>location.hash='product/'+el.dataset.switchJob);return;}
 try{
  const result=await cloud.stock(p.code);if(!target.isConnected||current!==p)return;
  const bySlot=new Map(sibs.filter(hasStockScope).map(s=>[stockSlotKey(s.stockCompany,s.stockLocation,s.stockStatus),s]));
  const activeSlotKey=hasStockScope(p)?stockSlotKey(p.stockCompany,p.stockLocation,p.stockStatus):'';
  const liveActive=activeSlotKey?result.rows.find(r=>stockSlotKey(r.company,r.location,r.status)===activeSlotKey):null;
  if(liveActive&&liveActive.qty!==undefined&&liveActive.qty!=='')p.liveStockQty=String(liveActive.qty).trim();
  const matchedIds=new Set();
  const canEdit=!p.demo&&!!p.importId&&result.rows.length>0&&!missingCaptureAngles(p).length;
  const closedSibs=sibs.filter(s=>s.closed).length;
  const doneSibs=sibs.filter(s=>status(s)==='complete').length;
  const rowsHtml=result.rows.map((r,idx)=>{
   const slot=stockSlotKey(r.company,r.location,r.status),job=bySlot.get(slot);
   if(job)matchedIds.add(job.id);
   const active=job&&job.id===p.id,n=job?progress(job):null,st=job?status(job):'';
   const jobCell=job?.closed?badge(job):active?`<span class="badge neutral">กำลังถ่ายชุดนี้</span> <small>${n.handled}/7 มุม</small>`:job?`<span class="badge ${st}">${st==='complete'?'ครบแล้ว':'รอ/กำลังถ่าย'} ${n.handled}/7</span> <button type="button" class="small" data-switch-job="${job.id}">เปิดชุดนี้</button>`:canEdit?`<button type="button" class="small" data-add-stock-idx="${idx}">+ เพิ่มชุดถ่าย</button>`:'<span class="subtext">ไม่ได้เลือกถ่าย</span>';
   return `<tr class="${active?'stock-row-active':job?'stock-row-link':''}" ${job&&!active?'data-switch-job="'+job.id+'" tabindex="0"':''}><td><b>${esc(r.company)}</b></td><td>${esc(r.location)}</td><td>${stockStatusBadge(r.status)||esc(r.status)}</td><td>${esc(r.categories)}</td><td>${esc(r.qty)}</td><td>${jobCell} ${jobCloseButton(job)}</td></tr>`;
  }).join('');
  const extraSibs=sibs.filter(s=>hasStockScope(s)&&!matchedIds.has(s.id));
  target.innerHTML='<div class="divider"></div><div class="stock-head"><div><h3>Stock · Location แยกตามบริษัท</h3><p class="help">อ่านจากชีตล่าสุด '+fmtDate(result.checkedAt)+' · แสดงแยกบริษัท Location และสถานะ'+(sibs.length>1?' · คลิกแถวเพื่อสลับชุดถ่ายได้ทันที':'')+'</p></div><div class="stock-head-actions">'+(sibs.length>1?'<span class="badge '+(doneSibs===sibs.length-closedSibs?'complete':'neutral')+'">ถ่ายแล้ว '+doneSibs+' / '+(sibs.length-closedSibs)+' ชุด'+(closedSibs?' · ปิดงาน '+closedSibs+' ชุด':'')+'</span>':'')+(canEdit?'<button type="button" class="small" id="edit-stock-locations">แก้ไข / เลือก Location ที่จะถ่าย</button>':'')+'</div></div>'+result.warnings.map(w=>'<p class="notice">'+esc(w)+'</p>').join('')+(result.rows.length?'<div class="table-wrap"><table class="stock-table"><thead><tr><th>บริษัท</th><th>Location</th><th>Inventory Status</th><th>Categories</th><th>On Hand Qty</th><th>งานถ่ายภาพ</th></tr></thead><tbody>'+rowsHtml+'</tbody></table></div>':'<p class="subtext">ไม่พบ Item Code นี้ในข้อมูลสต็อกที่อ่านได้</p>')+renderSiblingChips(extraSibs,'ชุดถ่ายอื่นในงานนำเข้านี้ (Location/สถานะเดิมก่อนเปลี่ยนแปลง)');
  target.querySelectorAll('[data-switch-job]').forEach(el=>{
   el.onclick=e=>{if(e.target.closest('button')&&el.tagName==='TR')return;location.hash='product/'+el.dataset.switchJob;};
   if(el.tagName==='TR')el.onkeydown=e=>{if(e.target!==el)return;if(e.key==='Enter'||e.key===' '){e.preventDefault();location.hash='product/'+el.dataset.switchJob;}};
  });
  bindJobClose(target);
  $('#edit-stock-locations')?.addEventListener('click',()=>openEditLocations(p,result.rows));
  target.querySelectorAll('[data-add-stock-idx]').forEach(btn=>btn.onclick=()=>run(async()=>{
   const add=result.rows[Number(btn.dataset.addStockIdx)];if(!add)return;
   const currentSlots=sibs.filter(hasStockScope).map(s=>({company:s.stockCompany,location:s.stockLocation,status:s.stockStatus,qty:s.stockQty??''}));
   currentSlots.push({company:add.company,location:add.location,status:add.status,qty:add.qty??''});
   await applyJobLocations(p,currentSlots,stockSlotKey(add.company,add.location,add.status));
  }));
 }catch(e){if(target.isConnected)target.textContent=e.message;}
}
async function applyJobLocations(p,slots,focusSlotKey=''){
 const missing=missingCaptureAngles(p);if(missing.length)throw Error(missingAngleMessage(missing));
 if(!cloud.connected())throw Error('กรุณาเชื่อมต่อ Google ก่อนแก้ไข Location');
 busy('กำลังอัปเดต Location ที่จะถ่ายในชีต',0);
 const res=await cloud.updateJobLocations({importId:p.importId,code:p.code,slots});
 busy('บันทึก Location แล้ว · กำลังอัปเดตรายการ',65);
 for(const id of res.removed||[])await db.remove('products',id);
 closeModal();
 await refreshCloudFresh(true);
 await reloadLocal();
 const sibs=siblingProducts(p);
 const target=(focusSlotKey&&sibs.find(s=>stockSlotKey(s.stockCompany,s.stockLocation,s.stockStatus)===focusSlotKey))||sibs.find(s=>s.id===p.id)||sibs.find(s=>s.id===res.activeProductId)||sibs[0];
 if(target){current=target;location.hash='product/'+target.id;renderDetail();}else location.hash='products';
 toast('อัปเดต Location ที่จะถ่ายแล้ว ('+sibs.length+' ชุด)');
}
function openEditLocations(p,liveRows=[]){
 const sibs=siblingProducts(p);
 const bySlot=new Map();
 const entries=[];
 for(const r of liveRows){
  const company=String(r.company||'').trim().toUpperCase(),location=String(r.location||'').trim(),invStatus=normalizeInventoryStatus(r.status||''),qty=r.qty!==undefined&&r.qty!==null?String(r.qty).trim():'';
  const key=stockSlotKey(company,location,invStatus);
  if(bySlot.has(key))continue;
  const job=sibs.find(s=>hasStockScope(s)&&stockSlotKey(s.stockCompany,s.stockLocation,s.stockStatus)===key)||null;
  const locked=Boolean(job&&(job.closed||job.baseRevision||progress(job).total>0||progress(job).waived>0));
  const entry={key,company,location,status:invStatus,qty,job,checked:!!job,locked,live:true};
  bySlot.set(key,entry);entries.push(entry);
 }
 for(const s of sibs.filter(hasStockScope)){
  const key=stockSlotKey(s.stockCompany,s.stockLocation,s.stockStatus);
  if(bySlot.has(key))continue;
  const locked=Boolean(s.closed||s.baseRevision||progress(s).total>0||progress(s).waived>0);
  const entry={key,company:s.stockCompany,location:s.stockLocation,status:normalizeInventoryStatus(s.stockStatus),qty:s.stockQty??'',job:s,checked:true,locked,live:false};
  bySlot.set(key,entry);entries.push(entry);
 }
 if(!entries.length)return toast('ไม่พบข้อมูล Location ในสต็อกสำหรับรหัสนี้',true);
 const renderBody=()=>{
  const chosen=entries.filter(e=>e.checked);
  openModal(modalHeader('แก้ไข / เลือก Location ที่จะถ่าย · '+esc(p.code))+'<div class="modal-body"><p class="subtext">'+esc(p.name)+'</p><div class="actions import-slot-toolbar"><button type="button" class="small" id="loc-pick-all">เลือกทั้งหมด ('+entries.length+')</button><button type="button" class="small" id="loc-pick-reset">ล้างแถวที่ยังไม่ถ่าย</button></div><div class="location-picker-list">'+entries.map((e,i)=>'<label class="location-choice '+(e.checked?'selected':'')+' '+(e.locked?'locked':'')+'"><input type="checkbox" data-loc-idx="'+i+'" '+(e.checked?'checked':'')+' '+(e.locked?'disabled':'')+'><div><div class="location-choice-top"><b>'+esc([e.company,e.location].filter(Boolean).join(' · ')||'ไม่ระบุ Location')+'</b>'+stockStatusBadge(e.status)+(e.qty!==''?'<small class="scope-qty">Qty '+esc(e.qty)+'</small>':'')+'</div><small>'+(e.locked?'ถ่ายรูปหรือมีประวัติแล้ว (ล็อกไว้เพื่อไม่ให้รูปหาย)':e.job?'อยู่ในคิวถ่าย (รอถ่าย · เอาออกหรือสลับได้)':'ยังไม่ได้เลือกถ่าย · ติ๊กเพื่อเพิ่มหรือเปลี่ยนมาถ่ายโลนี้')+(e.live?'':' · สถานะ/Location เดิม (ไม่อยู่ในสต็อกล่าสุด)')+'</small></div></label>').join('')+'</div><p class="help">ถ้าเปลี่ยนใจจาก Location ที่ยังไม่ถ่ายไปโลอื่น ให้ติ๊กเอาโลเดิมออกแล้วติ๊กโลใหม่ ระบบจะอัปเดตให้ทั้งแอปและชีต Data ทันที</p></div><div class="modal-footer"><small>เลือก '+chosen.length+' / '+entries.length+' Location</small><div class="actions"><button type="button" id="loc-cancel">ยกเลิก</button><button type="button" class="primary" id="loc-save" '+(chosen.length?'':'disabled')+'>บันทึก '+chosen.length+' Location</button></div></div>');
  $('#loc-cancel').onclick=closeModal;
  $('#loc-pick-all').onclick=()=>{entries.forEach(e=>e.checked=true);renderBody();};
  $('#loc-pick-reset').onclick=()=>{entries.forEach(e=>{if(!e.locked)e.checked=false;});renderBody();};
  modalContent.querySelectorAll('[data-loc-idx]').forEach(cb=>cb.onchange=()=>{entries[Number(cb.dataset.locIdx)].checked=cb.checked;renderBody();});
  $('#loc-save').onclick=()=>run(async()=>{
   const selected=entries.filter(e=>e.checked).map(e=>({company:e.company,location:e.location,status:e.status,qty:e.qty}));
   if(!selected.length)throw Error('กรุณาเลือกอย่างน้อย 1 Location');
   await applyJobLocations(p,selected);
  });
 };
 renderBody();
}
async function saveCloud(){
 const missing=missingCaptureAngles(current);
 if(missing.length)throw Error(missingAngleMessage(missing));
 if(current.demo)throw Error('ข้อมูลสมมติใช้ทดลองในเครื่องเท่านั้น กรุณานำเข้าสินค้าจริงเพื่อบันทึก');
 if(!cloud.connected())throw Error('กรุณาเชื่อมต่อ Google ในหน้าตั้งค่าก่อน');
 if(current.dirty||!current.baseRevision)assignPhotographer(current,currentPhotographer());
 if(!current.fields?.photographer?.trim()){await saveDraft();throw Error('กรุณาระบุชื่อผู้ถ่ายก่อนบันทึก');}
 const p=current;
 await photoUploads.get(p.id)?.catch(()=>{});
 const stored=await db.get('products',p.id);
 if(stored){
  const byPhotoId=new Map(Object.values(stored.photos||{}).flat().filter(x=>x?.fileId).map(x=>[x.id,x.fileId]));
  for(const list of Object.values(p.photos||{}))for(const ph of list){
   if(!ph.fileId&&byPhotoId.has(ph.id))ph.fileId=byPhotoId.get(ph.id);
  }
 }
 if(current===p)await saveDraft();
 else{p.updatedAt=stamp();await db.put('products',p);}
 await saveProductLocked(p.id,(message,percent)=>{busy(message,percent);uploadStatus(message,percent);});
 uploadStatus('บันทึกลง Google สำเร็จ',100);
 if(current===p)rememberCapture(current);
 await reloadLocal();
 await refreshCloudFresh(true).catch(()=>{});
 await reloadLocal();
 if(current?.id!==p.id)return;
 const next=nextPendingSibling(p);
 if(next){location.hash='product/'+next.id;toast('อัปโหลดและบันทึกสำเร็จ 100% · ไปชุดถัดไป: '+(stockLabel(next)||next.code));}
 else{location.hash='products';toast('อัปโหลดและบันทึกสำเร็จ 100%');}
}
function updateSyncStatus(){
 const button=$('#refresh');if(button){button.disabled=syncing;button.innerHTML=icon('refresh')+(syncing?'กำลังดึงข้อมูลล่าสุด…':'รีเฟรชจากชีต');}
 const box=$('#sync-status');if(!box)return;
 box.classList.toggle('sync-error',!!syncError);
 const unsynced=products.filter(p=>p.dirty&&!p.demo);
 const readyDrafts=unsynced.filter(p=>!p.closed&&progress(p).handled===7&&p.fields?.photographer?.trim()&&!p.remoteUpdate);
 const draftNote=unsynced.length?'<span>มีฉบับร่างในเครื่อง '+unsynced.length+' รายการ (เครื่องอื่นยังไม่เห็นจนกว่าจะบันทึกลงชีต)'+(syncResult?.conflicts?' · '+syncResult.conflicts+' รายการมีข้อมูลใหม่จากชีต':'')+'</span>'+(readyDrafts.length?'<div class="sync-status-actions"><button type="button" class="small primary" id="sync-pending-drafts">บันทึกงานที่ครบขึ้นชีต ('+readyDrafts.length+')</button></div>':''):syncResult?.conflicts?'<span>'+syncResult.conflicts+' รายการมีข้อมูลใหม่จากชีต เปิด “ดูรูปจากชีต” หรือกด “ใช้ข้อมูลจากชีต” ได้</span>':'';
 box.innerHTML=(syncing?'<b>'+esc(pullCloud.message||'กำลังอ่านชีต')+' · '+(pullCloud.percent||0)+'%</b>':syncError?'<b>รีเฟรชไม่สำเร็จ · ยังแสดงข้อมูลครั้งก่อน</b><span>'+esc(syncError)+'</span>':'<b>'+(lastSync?'ซิงก์สำเร็จล่าสุด '+fmtDate(lastSync):'กำลังรอข้อมูลจากชีต')+'</b><span>ตรวจอัปเดตทุก 30 วินาที และเมื่อกลับเข้าแอป'+(syncResult?' · ดึงจากชีต '+syncResult.total+' รายการ':'')+'</span>')+draftNote;
 $('#sync-pending-drafts')?.addEventListener('click',()=>run(()=>flushUnsavedDrafts(true)));
}
function refreshProductView(){
 if(!$('#table-area'))return;
 const select=$('#batch-filter');if(select&&document.activeElement!==select){select.innerHTML='<option value="">ไฟล์นำเข้าทั้งหมด</option>'+batches.map(b=>'<option value="'+esc(b.id)+'">'+esc(b.name)+'</option>').join('');if(!batches.some(b=>b.id===batchFilter))batchFilter='';select.value=batchFilter;$('#delete-filter-batch').disabled=!batchFilter;}
 const statusSelect=$('#stock-status-filter');if(statusSelect&&document.activeElement!==statusSelect){const inv=stockStatusOptions();statusSelect.innerHTML='<option value="">ทุกสถานะสินค้า</option>'+inv.map(v=>'<option value="'+esc(v)+'">'+esc(v)+'</option>').join('');if(stockStatusFilter&&!inv.includes(stockStatusFilter))stockStatusFilter='';statusSelect.value=stockStatusFilter;}
 renderTable();updateSyncStatus();
}
const pullCloud=singleFlight(async()=>{
 setSyncProgress(0,'กำลังเชื่อมต่อ Google');
 syncing=true;syncError='';lastRefreshAttempt=Date.now();updateSyncStatus();
 try{
  if(!cloud.connected())await cloud.connect(settings);
  await reloadLocal();
  // Refresh is read-only: a failed pending import must not block the team's updates.
  setSyncProgress(15,'กำลังอ่านชีต');
  const bases=products.filter(p=>p.dirty&&p.baseRevision).map(p=>p.baseRevision);
  let fresh=await cloud.snapshot(bases);
  setSyncProgress(55,'กำลังเทียบรายการสินค้า');
  let rows=await cloud.loadProducts(fresh);
  await reloadLocal();
  // New clients can display jobs before the separate live stock read for legacy rows.
  const needsLiveStock=!!fresh.legacyCodes?.length;
  const legacyKey=needsLiveStock?[...fresh.legacyCodes].sort().join(','):'';
  const hasUnsplitLegacy=needsLiveStock&&rows.some(r=>!r.closed&&!r.stockCompany&&!r.stockLocation&&!r.stockStatus&&!r.baseRevision&&!Object.values(r.photos||{}).some(a=>a.length));
  const fetchLegacyStock=needsLiveStock&&(hasUnsplitLegacy||workspace.stock?.legacyKey!==legacyKey||!workspace.stock?.checkedAt);
  if(needsLiveStock)fresh.stock=workspace.stock||{rows:[]};
  if(!needsLiveStock&&await splitPending(rows,fresh.stock)){
   fresh=await cloud.snapshot(bases);rows=await cloud.loadProducts(fresh);
  }
  async function commitRows(){
   for(const entry of fresh.deletions||[])if(batches.some(b=>b.id===entry.id)||products.some(p=>p.importId===entry.id)){if(typeof db.deleteBatch==='function')await db.deleteBatch(entry.id);if(current?.importId===entry.id){current=null;location.hash='imports';toast('งานนี้ถูกลบจากชีตแล้ว');}}
   const completedImportIds=new Set((fresh.imports||[]).map(r=>r[0]));
   if(typeof db.remove==='function'){
    for(const oldBatch of batches)if(oldBatch.synced&&!completedImportIds.has(oldBatch.id))await db.remove('imports',oldBatch.id);
   }
   for(const r of fresh.imports){const old=batches.find(b=>b.id===r[0]);if(old?.synced&&old.name===r[1]&&old.createdAt===r[2]&&old.driveId===r[3]&&old.count===Number(r[5]))continue;await db.put('imports',{...old,id:r[0],name:r[1],createdAt:r[2],driveId:r[3],count:Number(r[5]),synced:true,workbook:old?.workbook||{sheets:[]}});}
   setSyncProgress(80,'กำลังบันทึกข้อมูลล่าสุดในเครื่อง');
   const preserveId=current&&(current.dirty||(typeof photoUploads!=='undefined'&&photoUploads.has(current.id)))?current.id:null;
   const canDelete=local=>!local.demo&&(local.importSynced||completedImportIds.has(local.importId))&&(typeof hasLocalEdits==='function'?!hasLocalEdits(local,{purpose:local.purpose},fresh.revisions):!local.dirty);
   const updated=await db.mergeCloudProducts(rows,(local,remote)=>reconcileProduct(local,remote,fresh.revisions),preserveId,canDelete);
   await db.put('settings',{id:'workspace-cache',options:fresh.options,data:fresh.data,stock:fresh.stock,at:fresh.at});
   if(fresh.branding&&(!fresh.partsChanged||fresh.partsChanged.includes('branding'))){await db.put('settings',{id:'branding',...fresh.branding,cacheVersion:typeof brandCacheVersion!=='undefined'?brandCacheVersion:''});brand=fresh.branding;applyBranding();}
   workspace=fresh;lastSync=fresh.at;await reloadLocal();
   syncResult={total:rows.length,updated,drafts:products.filter(p=>p.dirty).length,conflicts:products.filter(p=>p.remoteUpdate).length};
   if(current&&!modal.open){
    const freshCurrent=products.find(p=>p.id===current.id);
    if(!freshCurrent){current=null;if(typeof rememberCapture==='function')rememberCapture(null);location.hash='products';toast('รายการนี้ถูกลบหรือเปลี่ยน Location จากเครื่องอื่นแล้ว');}
    else if(JSON.stringify(freshCurrent)!==JSON.stringify(current)){current=freshCurrent;if(typeof renderDetail==='function')renderDetail();}
   }else if(!current&&!modal.open&&(updated||!fresh.partsChanged||fresh.partsChanged.length)){
    if($('#table-area'))refreshProductView();else if(!['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName))await route();
   }
  }
  await commitRows();
  if(fetchLegacyStock){
   setSyncProgress(90,'แสดงรายการแล้ว · กำลังตรวจ Location จากสต็อก');
   const stock={...(await cloud.legacyStock(fresh.legacyCodes)),legacyKey};
   if(await splitPending(rows,stock)){
    fresh=await cloud.snapshot(bases);rows=await cloud.loadProducts(fresh);
    fresh.stock=stock;await commitRows();
   }else{
    const stockChanged=JSON.stringify(fresh.stock?.rows)!==JSON.stringify(stock.rows)||JSON.stringify(fresh.stock?.warnings)!==JSON.stringify(stock.warnings);
    fresh.stock=stock;workspace=fresh;
    await db.put('settings',{id:'workspace-cache',options:fresh.options,data:fresh.data,stock,at:fresh.at});
    if(!current&&!modal.open&&$('#table-area')&&stockChanged)refreshProductView();
   }
  }
  return syncResult;
 }catch(e){syncError=e.message||String(e);throw e;}
 finally{syncing=false;updateSyncStatus();updateConnection();}
});
async function splitPending(rows,stock){
 if(pullCloud.skipSplit||typeof cloud.splitPendingStock!=='function'||!stock?.rows?.length||stock.warnings?.length)return false;
   const norm=v=>String(v||'').normalize('NFKC').trim().replace(/\s+/g,' ').toUpperCase();
   const stockCodes=new Set(stock.rows.map(s=>norm(s.code)));
   const hasPendingUnsplit=rows.some(r=>{
    if(r.closed||r.stockCompany||r.stockLocation||r.stockStatus||r.baseRevision||Object.values(r.photos||{}).some(a=>a.length))return false;
    const local=products.find(x=>x.id===r.id);
    if(local?.dirty&&Object.values(local.photos||{}).some(a=>a.length))return false;
    return stockCodes.has(norm(r.code));
   });
 if(!hasPendingUnsplit)return false;
 try{await cloud.splitPendingStock();return true;}
 catch(error){if(/ไม่รองรับคำสั่งนี้/.test(error.message||'')){pullCloud.skipSplit=true;return false;}throw error;}
}
function setSyncProgress(percent,message){
 pullCloud.percent=percent;pullCloud.message=message;
 for(const listener of pullCloud.listeners||[])listener(message,percent);
 updateSyncStatus();
}
async function refreshCloud(silent=false,onProgress){
 if(!silent&&!syncing)cloud.clearSnapshotCache?.();
 const listeners=pullCloud.listeners??=new Set();
 if(onProgress){listeners.add(onProgress);onProgress(syncing?pullCloud.message:'กำลังอ่านข้อมูลจากชีต',syncing?pullCloud.percent:0);}
 let result;
 try{result=await pullCloud();}finally{listeners.delete(onProgress);}
 if(!silent)toast('รีเฟรชสำเร็จ · ดึงจากชีต '+result.total+' รายการ'+(result.drafts?' · เก็บฉบับร่างในเครื่อง '+result.drafts+' รายการ':'')+(batchFilter||(typeof stockStatusFilter!=='undefined'&&stockStatusFilter)||query||importFrom||importTo||filter!=='all'?' · มีตัวกรองเปิดอยู่':''));
 return result;
}
async function refreshCloudFresh(silent=true){
 if(syncing)await pullCloud().catch(()=>{});
 cloud.clearSnapshotCache?.();
 return refreshCloud(silent);
}
function openImport(){importState=null;openModal(modalHeader('Import File')+`<div class="modal-body"><p class="subtext" style="margin-bottom:20px">นำเข้าแบบฟอร์มขอรูปถ่ายสินค้า แล้วตรวจรายการก่อนเริ่มงาน</p><label class="dropzone" id="dropzone" tabindex="0">${icon('import')}<strong>เลือกไฟล์ หรือลากไฟล์มาวางที่นี่</strong><small>Excel (.xlsx, .xls) หรือ CSV · สูงสุด 25 MB</small><input type="file" id="import-file" accept=".xlsx,.xls,.csv" hidden></label><div class="sync-note" style="margin-top:18px">${icon('info')}<span>ข้อมูลทุกแท็บจะถูกเก็บพร้อมไฟล์ต้นฉบับเมื่อบันทึกลง Google ระบบจะอ่านแบบฟอร์มและตรวจรายการสินค้าให้อัตโนมัติ</span></div></div>`);
 const input=$('#import-file'),zone=$('#dropzone');input.onchange=()=>input.files[0]&&run(()=>parseImport(input.files[0]));
 zone.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();input.click();}};zone.ondragover=e=>{e.preventDefault();zone.classList.add('over');};zone.ondragleave=()=>zone.classList.remove('over');zone.ondrop=e=>{e.preventDefault();zone.classList.remove('over');if(e.dataTransfer.files.length!==1)return toast('เลือกครั้งละ 1 ไฟล์',true);run(()=>parseImport(e.dataTransfer.files[0]));};
}
async function parseImport(file){
 if(!/\.(xlsx|xls|csv)$/i.test(file.name))throw Error('รองรับเฉพาะ Excel หรือ CSV');if(file.size>25*1024*1024)throw Error('ไฟล์ต้องไม่เกิน 25 MB');busy('กำลังอ่านไฟล์ '+file.name);
 const buffer=await file.arrayBuffer();busy('อ่านไฟล์แล้ว · กำลังแยกข้อมูลในแท็บ',25);const workbook=await new Promise((resolve,reject)=>{const workerUrl=URL.createObjectURL(new Blob(['importScripts('+JSON.stringify(new URL('./vendor/xlsx.full.min.js',import.meta.url).href)+'); self.onmessage=async e=>{try{const {inspectWorkbook}=await import('+JSON.stringify(new URL('./importer.mjs',import.meta.url).href)+');self.postMessage({ok:true,result:inspectWorkbook(XLSX,e.data)});}catch(err){self.postMessage({ok:false,error:err.message});}};'],{type:'text/javascript'}));const worker=new Worker(workerUrl);URL.revokeObjectURL(workerUrl);const timer=setTimeout(()=>{worker.terminate();reject(Error('ไฟล์ใช้เวลาอ่านนานเกินไป กรุณาลดขนาดแล้วลองใหม่'));},120000);worker.onmessage=e=>{clearTimeout(timer);worker.terminate();e.data.ok?resolve(e.data.result):reject(Error(e.data.error));};worker.onerror=e=>{clearTimeout(timer);worker.terminate();reject(Error(e.message||'อ่านไฟล์ไม่สำเร็จ'));};worker.postMessage(buffer,[buffer]);});
 if(!workbook.sheets.length)throw Error('ไฟล์ไม่มีแท็บข้อมูล');
 busy('อ่านตารางแล้ว · กำลังตรวจไฟล์ซ้ำ',75);
 const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()))).map(v=>v.toString(16).padStart(2,'0')).join('');
 if(batches.some(b=>b.fingerprint===fingerprint))throw Error('ไฟล์นี้เคยนำเข้าแล้ว กรุณาเปิดรายการเดิมในประวัติการนำเข้า');
 importState={file,workbook,fingerprint,...selectImportSheet(workbook)};busy('ตรวจไฟล์แล้ว · กำลังตรวจรหัสกับชีต',85);const state=importState;await renderMapping();return state.codeCheck?.readable===true;
}
function renderMapping(){
 const state=importState;
 openModal(modalHeader('ตรวจสอบข้อมูลก่อนนำเข้า')+`<div class="modal-body import-review">
  <div class="file-summary">${icon('file')}<div><b>${esc(state.file.name)}</b><small>${size(state.file.size)} · ${state.workbook.sheets.length} แท็บ</small></div><button id="replace-import-file" type="button">เปลี่ยนไฟล์</button></div>
  <div class="import-validation"><div id="import-code-check" class="import-code-check" aria-live="polite"></div><button id="recheck-import-codes" type="button">ตรวจรหัสอีกครั้ง</button></div>
  <div id="mapping-preview"></div></div>
  <div class="modal-footer"><small id="import-summary" role="status"></small><button id="confirm-import" class="primary">${icon('import')}นำเข้ารายการ</button></div>`);
 $('#confirm-import').onclick=()=>run(commitImport);$('#recheck-import-codes').onclick=()=>run(async()=>{state.checkSignature='';state.excludedSlots=new Set();busy('กำลังตรวจรหัสและ Location');await mappingPreview();return state.codeCheck?.readable===true;});$('#replace-import-file').onclick=openImport;return mappingPreview();
}
function renderImportJobs(jobs,excluded){
 const groups=new Map(),statuses=new Map();
 for(const job of jobs){
  const key=itemCodeKey(job.code);
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(job);
  const status=normalizeInventoryStatus(job.stockStatus);
  if(status)statuses.set(status,(statuses.get(status)||0)+1);
 }
 const preview=$('#mapping-preview');
 function jobRow(job){
  const location=[job.stockCompany,job.stockLocation].filter(Boolean).join(' · ')||'ยังไม่มี Location';
  return `<label class="import-job">
   <input type="checkbox" data-slot-key="${esc(job.stockKey)}" aria-label="${esc([job.code,location,job.stockStatus].filter(Boolean).join(' · '))}" ${excluded.has(job.stockKey)?'':'checked'}>
   <span class="job-location">${esc(location)}</span>
   <span class="job-status">${stockStatusBadge(job.stockStatus)||'—'}</span>
   <span class="job-qty"><span>Qty</span> ${esc(job.stockQty||'—')}</span>
  </label>`;
 }
 preview.innerHTML=`<div class="job-toolbar"><label class="job-master"><input id="import-select-all" type="checkbox">เลือกทั้งหมด</label>
  <label class="job-presets">เลือกตามสถานะ<select id="import-pick-status"><option value="">เลือกสถานะ…</option>${[...statuses].map(([s,n])=>`<option value="${esc(s)}">เฉพาะ ${esc(s)} (${n})</option>`).join('')}</select></label>
  <button type="button" id="import-pick-none">ล้างการเลือก</button></div>
  ${[...groups.values()].map(group=>{
   const first=group[0];
   return `<section class="import-item-group"><div class="job-heading">
    <div class="job-product"><strong class="job-code">${esc(first.code)}</strong><span>${esc(first.name)}</span></div>
    <small>แถว ${esc(first.sourceRow)} · <span data-group-count></span></small></div>
    ${group.map(jobRow).join('')}</section>`;
  }).join('')}`;
 const master=preview.querySelector('#import-select-all');
 const preset=preview.querySelector('#import-pick-status');
 const clear=preview.querySelector('#import-pick-none');
 const sections=[...preview.querySelectorAll('.import-item-group')].map(section=>({
  count:section.querySelector('[data-group-count]'),boxes:[...section.querySelectorAll('[data-slot-key]')]
 }));
 function updateCounts(){
  let selected=0,items=0;
  for(const {count,boxes} of sections){
   const n=boxes.reduce((sum,box)=>sum+Number(box.checked),0);
   count.textContent='เลือก '+n+'/'+boxes.length;
   selected+=n;
   if(n)items++;
  }
  master.checked=selected===jobs.length;
  master.indeterminate=selected>0&&selected<jobs.length;
  clear.disabled=!selected;
  $('#import-summary').textContent='เลือก '+selected+' / '+jobs.length+' งานถ่าย · '+items+' / '+groups.size+' Item';
  const confirm=$('#confirm-import');
  confirm.disabled=!selected;
  confirm.innerHTML=icon('import')+'นำเข้า '+selected+' งานถ่าย';
 }
 function selectWhere(matches){
  for(const {boxes} of sections)for(const box of boxes){
   box.checked=matches(box.dataset.slotKey);
   if(box.checked)excluded.delete(box.dataset.slotKey);else excluded.add(box.dataset.slotKey);
  }
  updateCounts();
 }
 master.onchange=()=>selectWhere(()=>master.checked);
 clear.onclick=()=>selectWhere(()=>false);
 preset.onchange=()=>{
  if(!preset.value)return;
  const keys=new Set(jobs.filter(job=>normalizeInventoryStatus(job.stockStatus)===preset.value).map(job=>job.stockKey));
  selectWhere(key=>keys.has(key));
  preset.value='';
 };
 preview.onchange=event=>{
  const box=event.target;
  if(!box.matches('[data-slot-key]'))return;
  if(box.checked)excluded.delete(box.dataset.slotKey);else excluded.add(box.dataset.slotKey);
  updateCounts();
 };
 updateCounts();
}
function mappingPreview(){
 const state=importState;if(!state)return;
 const result=mappedProducts(state.workbook.sheets[state.index].rows,state.map);state.result=result;
 state.excludedSlots??=new Set();
 const signature=JSON.stringify(result.products.map(p=>p.code));
 const mapped=result.products.length>0&&state.map.code!==state.map.name;
 if(!mapped){state.checkSignature=signature;state.codeCheck=null;state.checkError='';state.checking=false;state.checkRequest=(state.checkRequest||0)+1;}
 if(mapped&&state.checkSignature!==signature){state.checkSignature=signature;state.codeCheck=null;state.checkError='';state.checking=true;state.excludedSlots=new Set();state.checkPromise=checkImportCodes(state,signature);}
 const review=reviewImportProducts(result.products,state.codeCheck);
 const box=$('#import-code-check');box.className='import-code-check '+(state.checking?'checking':review.valid?'passed':'failed');
 box.innerHTML=state.checking?'<b>กำลังตรวจ Item code และ Location · รอผลจากชีต</b><p>ตรวจจากชีตสต็อกล่าสุดและแตกงานตามสถานะก่อนนำเข้า</p>':!mapped?'<b>ไม่พบรายการสินค้า กรุณาตรวจไฟล์แล้วเลือกใหม่</b>':!review.readable?'<b>ยังตรวจสอบ Item code ไม่สำเร็จ</b><p>'+esc(state.checkError||review.warnings.join(' · ')||review.message)+'</p>':review.missing.length?'<b>กรุณาตรวจสอบ Item code · ไม่พบ '+review.missing.length+' รายการ</b><p>แก้รหัสในไฟล์ให้ตรงกับรหัสเต็มในสต็อก รวมตัวอักษรหรือรหัสสีท้าย Item code แล้วเลือกไฟล์ใหม่</p>':'<b>ตรวจสอบเสร็จ 100% · พบ Item code ครบ '+result.products.length+' รายการ · '+review.expanded.length+' งานถ่าย</b><p>'+(review.noLocation.length?'พบรหัสแต่ยังไม่มี Location '+review.noLocation.length+' รายการ · ตรวจข้อมูลตำแหน่งในชีตสต็อก':'พร้อมนำเข้า · แยกตาม Company · Location · Inventory Status จากสต็อกล่าสุด')+'</p>';
 if(review.valid&&review.expanded.length){
  renderImportJobs(review.expanded,state.excludedSlots);
 }else{
  $('#mapping-preview').innerHTML='<div class="preview-table import-stock-preview"><table><thead><tr><th>แถว</th><th>ITEM CODE</th><th>ชื่อสินค้า</th><th>ผลตรวจ / Location</th></tr></thead><tbody>'+review.items.map(p=>'<tr class="'+(p.status==='missing'?'import-code-missing':'')+'"><td>'+p.sourceRow+'</td><td class="code">'+esc(p.code)+'</td><td>'+esc(p.name)+'</td><td>'+(state.checking?'กำลังตรวจสอบ…':p.status==='missing'?'<strong class="import-code-error">กรุณาตรวจสอบ Item code</strong><small>ไม่พบรหัสนี้ในสต็อก</small>':p.status==='found'?(p.locations?.length?p.locations.map(value=>'<span class="stock-location">'+esc(value)+'</span>').join(''):'<span class="import-location-empty">พบ Item code · ยังไม่มี Location</span>'):'รอตรวจสอบ')+'</td></tr>').join('')+'</tbody></table></div>';
  $('#import-summary').textContent='รายการ '+result.products.length+' · รหัสซ้ำในไฟล์ '+result.duplicates+' · ข้ามแถวไม่ครบ '+result.skipped;
  $('#confirm-import').innerHTML=icon('import')+'นำเข้ารายการ';
 }
 if(!mapped||state.checking||!review.valid)$('#confirm-import').disabled=true;
 $('#recheck-import-codes').disabled=!mapped||state.checking;return state.checkPromise;
}
async function checkImportCodes(state,signature){
 const request=state.checkRequest=(state.checkRequest||0)+1;
 try{
  if(!cloud.connected()){await cloud.connect(settings);updateConnection();}
  const check=await cloud.validateItems(state.result.products.map(p=>p.code));
  if(importState!==state||state.checkSignature!==signature||state.checkRequest!==request)return;
  state.codeCheck=check;
 }catch(e){if(importState!==state||state.checkSignature!==signature||state.checkRequest!==request)return;state.checkError=e.message;}
 if(importState===state&&state.checkSignature===signature&&state.checkRequest===request){state.checking=false;mappingPreview();}
}
async function commitImport(){
 const s=importState;if(!s?.result.products.length||s.map.code===s.map.name)throw Error('กรุณาตรวจรายการสินค้าก่อนนำเข้า');
 busy('กำลังตรวจ Item code กับสต็อกล่าสุดก่อนนำเข้า');
 const check=await cloud.validateItems(s.result.products.map(p=>p.code));
 if(importState!==s)return;s.codeCheck=check;s.checking=false;mappingPreview();
 const review=requireValidImport(s.result.products,check);
 const expanded=review.expanded?.length?review.expanded:s.result.products;
 const chosen=expanded.filter(p=>!s.excludedSlots?.has(p.stockKey));
 if(!chosen.length)throw Error('กรุณาเลือกอย่างน้อย 1 งานถ่ายก่อนนำเข้า');
 const id=uid(),now=stamp(),batch={id,name:s.file.name,file:s.file,createdAt:now,fingerprint:s.fingerprint,workbook:s.workbook,count:chosen.length,synced:false};
 const added=chosen.map(p=>({...p,id:uid(),createdAt:now,importId:id,sourceSheet:s.workbook.sheets[s.index].name,stockCompany:p.stockCompany||'',stockLocation:p.stockLocation||'',stockStatus:p.stockStatus||'',stockQty:p.stockQty??'',photos:{},fields:{photographer:settings.photographer||''},dimensions:{},dirty:true}));
 busy('ตรวจรหัสแล้ว · กำลังบันทึกรายการในเครื่อง',15);await db.commitImport(batch,added);closeModal();await reloadLocal();filter='all';query='';stockStatusFilter='';batchFilter=id;boardScope='today';importFrom='';importTo='';page=1;location.hash='products';renderProducts();toast('นำเข้า '+added.length+' งานถ่ายแล้ว');
 if(cloud.connected()){await cloud.syncImport(batch,added,(msg,pct)=>busy(msg,20+0.7*pct));busy('กำลังตรวจรายการที่บันทึกในชีต',92);const remote=await cloud.loadProducts();for(const p of remote.filter(x=>x.importId===id))await db.put('products',p);toast('บันทึกลง Data แล้ว · แยกงานตาม Company · Location · สถานะ');await reloadLocal();renderProducts();}
}
function renderImports(){
 const pending=(workspace.deletions||[]).filter(b=>b.status==='pending');
 main.innerHTML=title('','ไฟล์นำเข้า','เรียงตามวันที่นำเข้าล่าสุด',`<button class="primary" id="import">${icon('import')}นำเข้าไฟล์</button>`)+`<section class="panel"><div class="panel-head"><h2>ประวัติการนำเข้า</h2><small>${batches.length} ไฟล์</small></div><div class="panel-body">${batches.length?batches.map(b=>`<div class="import-list-item"><div class="stat-icon">${icon('file')}</div><div><h3>${esc(b.name)}</h3><p>${fmtDate(b.createdAt)} · ${b.count} สินค้า · ${b.workbook?.sheets?.length||'—'} แท็บ</p><div class="actions" style="margin-top:8px"><button class="small" data-batch="${b.id}">ดูรายการ</button>${b.synced?`<a class="text-link" style="margin:0" target="_blank" rel="noopener" href="https://drive.google.com/file/d/${encodeURIComponent(b.driveId)}/view">ไฟล์ต้นฉบับใน Drive ↗</a>`:`<button class="small" data-sync-import="${b.id}">${icon('cloud')}บันทึกลง Google</button>`}<button class="danger small" data-delete-batch="${b.id}">ลบทั้งไฟล์</button></div></div><span class="badge ${b.synced?'complete':'waiting'}">${b.synced?'บันทึกแล้ว':'อยู่ในเครื่อง'}</span></div>`).join(''):'<div class="empty"><div class="empty-illustration">'+icon('file')+'</div><h3>ยังไม่มีไฟล์นำเข้า</h3><p>ไฟล์ที่นำเข้าจะปรากฏที่นี่ พร้อมสถานะการบันทึก</p></div>'}</div></section><div class="sync-note">${icon('info')}<span>รายการสินค้าลง Data ตามหัวข้อเดิม พร้อมข้อมูลเพิ่มเติมและลิงก์รูป Drive • ข้อมูลทุกเซลล์และทุกแท็บยังมีสำรองใน PIM_Source และไฟล์ Excel ต้นฉบับใน Drive</span></div>`;
 if(pending.length)main.insertAdjacentHTML('beforeend','<section class="panel"><div class="panel-head"><h2>งานที่ยังลบไม่ครบ</h2></div><div class="panel-body">'+pending.map(b=>'<div class="import-list-item"><div><h3>'+esc(b.name)+'</h3><p>การลบครั้งก่อนยังไม่เสร็จ กดทำต่อเพื่อลบข้อมูลที่เหลือ</p></div><button class="danger" data-delete-batch="'+esc(b.id)+'">ทำการลบต่อ</button></div>').join('')+'</div></section>');
 main.querySelectorAll('[data-delete-batch]').forEach(b=>b.onclick=()=>openDeleteImport(b.dataset.deleteBatch));$('#import').onclick=openImport;main.querySelectorAll('[data-batch]').forEach(b=>b.onclick=()=>{batchFilter=b.dataset.batch;boardScope='all';filter='all';query='';stockStatusFilter='';importFrom='';importTo='';page=1;location.hash='products';});
 main.querySelectorAll('[data-sync-import]').forEach(b=>b.onclick=()=>run(async()=>{if(!cloud.connected())throw Error('กรุณาเชื่อมต่อ Google ก่อน');const batch=batches.find(x=>x.id===b.dataset.syncImport);await cloud.syncImport(batch,products.filter(x=>x.importId===batch.id),busy);await refreshCloudFresh(true);renderImports();toast('บันทึกไฟล์ต้นฉบับและข้อมูลทุกแท็บสำเร็จ');}));
}
function studioSettingsPanel(){
 const prefs=studioPrefs();
 return '<section class="panel"><div class="panel-head"><h2>สตูดิโอตัดพื้นหลัง / ฉากขาว</h2><span class="badge neutral">บันทึกในเครื่องนี้</span></div><div class="panel-body"><div class="grid2"><label class="field">การทำงานหลังถ่าย / เลือกรูป<select id="studio-pref-mode"><option value="off" '+(prefs.mode==='off'?'selected':'')+'>ปิด (ต้นฉบับ · ค่าเริ่มต้น — กดแต่งทีหลังได้)</option><option value="ask" '+(prefs.mode==='ask'?'selected':'')+'>เปิดหน้าแต่งให้เลือกทุกครั้ง</option><option value="auto-white" '+(prefs.mode==='auto-white'?'selected':'')+'>ทำฉากขาวสตูดิโอ (AI) อัตโนมัติทันที</option></select></label><label class="field">รูปแบบผลลัพธ์เริ่มต้น<select id="studio-pref-output"><option value="studio-white" '+(prefs.output==='studio-white'?'selected':'')+'>ฉากขาวสตูดิโอ (AI)</option><option value="transparent" '+(prefs.output==='transparent'?'selected':'')+'>ตัดพื้นหลังโปร่งใส (PNG)</option><option value="fast-white" '+(prefs.output==='fast-white'?'selected':'')+'>ฉากขาวเร็ว (ออฟไลน์)</option></select></label></div><div class="grid2" style="margin-top:14px"><label class="field">คุณภาพโมเดล AI<select id="studio-pref-model"><option value="u2netp" '+(prefs.model==='u2netp'?'selected':'')+'>เร็วพิเศษ · ~4.6 MB (แนะนำ · ต่ำกว่า 1 วิ)</option><option value="isnet_quint8" '+(prefs.model==='isnet_quint8'?'selected':'')+'>ละเอียดสูง · ~40 MB (ISNet + WebGPU)</option><option value="isnet_fp16" '+(prefs.model==='isnet_fp16'?'selected':'')+'>ละเอียดสูงสุด · ~80 MB (ISNet FP16)</option></select></label><div class="studio-pref-checks"><label class="studio-toggle"><input type="checkbox" id="studio-pref-center" '+(prefs.autoCenter?'checked':'')+'><span>จัดสินค้ากึ่งกลางอัตโนมัติ</span></label><label class="studio-toggle"><input type="checkbox" id="studio-pref-shadow" '+(prefs.shadow?'checked':'')+'><span>เงาพื้นสตูดิโอ</span></label><label class="studio-toggle"><input type="checkbox" id="studio-pref-light" '+(prefs.studioLight?'checked':'')+'><span>ปรับแสงสว่างสตูดิโอ</span></label></div></div><p class="help">AI ทำงานบนอุปกรณ์โดยตรง ไม่ส่งภาพไปเซิร์ฟเวอร์ภายนอก · ดาวน์โหลดโมเดลครั้งแรกครั้งเดียวแล้วเบราว์เซอร์จะเก็บไว้ในเครื่อง</p><div class="actions"><button type="button" id="preload-studio-ai">'+(icon('wand'))+'ดาวน์โหลดโมเดล AI ล่วงหน้า</button></div></div></section>';
}
function renderSettings(){
 main.innerHTML=title('WORKSPACE SETTINGS','การตั้งค่า','ข้อมูลสินค้าใน Google Sheets · รูปภาพใน Google Drive')+brandingPanel()+studioSettingsPanel()+'<section class="panel"><div class="panel-head"><h2>Google Workspace</h2><span id="google-state" class="badge '+(cloud.connected()?'complete':'neutral')+'">'+(cloud.connected()?'เชื่อมต่อแล้ว':'ยังไม่เชื่อมต่อ')+'</span></div><div class="panel-body"><p>พื้นที่ทำงานส่วนกลาง · ทุกเครื่องที่มีลิงก์ใช้ชีตและรูปชุดเดียวกัน</p><p class="help">ทุกคนที่มีลิงก์สามารถดู เพิ่ม แก้ไข และลบข้อมูลได้ โดยไม่ต้องแจ้งอีเมลล่วงหน้า ฉบับร่างที่ยังไม่บันทึกจะอยู่เฉพาะเครื่องนี้</p><div id="google-recovery" class="actions" '+(cloud.connected()?'hidden':'')+'><button id="connect-popup" class="primary">เชื่อมต่อ Google</button><a class="text-link" href="'+esc(SCRIPT_URL)+'" target="_blank" rel="noopener">เปิดบริการข้อมูลส่วนกลาง</a></div><p class="help">แอปจะเชื่อมต่ออัตโนมัติ หากเบราว์เซอร์บล็อกการเชื่อมต่อ ให้กด “เชื่อมต่อ Google” · เปิดหน้าต่าง Google นี้ค้างไว้ระหว่างใช้งาน (ย่อได้) · หากหน้าต่างไม่เปิด ให้อนุญาตป๊อปอัปสำหรับเว็บนี้ แล้วกดอีกครั้ง หลังเชื่อมครั้งแรก ระบบจะจำการเชื่อมต่อในแท็บนี้และเชื่อมกลับเองหลังรีโหลดหรืออินเทอร์เน็ตกลับมา หากปิดหน้าต่างบริการข้อมูล อาจต้องกดเชื่อมใหม่</p><div class="divider"></div><div class="actions" style="margin-top:16px"><button id="sync-data-sheet">ซิงก์สถานะลงชีต Data</button><button id="backup-drafts">ส่งออกฉบับร่างทั้งหมด</button><button id="restore-drafts">นำเข้าฉบับร่าง</button><button id="paste-drafts">วางข้อมูลฉบับร่าง</button><input id="draft-file" type="file" accept=".json" hidden></div></div></section>';
 for(const panel of main.querySelectorAll('section.panel')){
  const heading=panel.querySelector('.panel-head h2');if(!heading)continue;
  const group=document.createElement('details'),summary=document.createElement('summary');
  group.className='settings-group';summary.textContent=heading.textContent;
  group.open=!!panel.querySelector('#connect-popup');
  panel.before(group);group.append(summary,panel);heading.hidden=true;
 }
 bindBranding();
 const saveStudioField=()=>saveStudioPrefs({
  mode:$('#studio-pref-mode').value,
  output:$('#studio-pref-output').value,
  model:$('#studio-pref-model').value,
  autoCenter:$('#studio-pref-center').checked,
  shadow:$('#studio-pref-shadow').checked,
  studioLight:$('#studio-pref-light').checked
 }).then(()=>toast('บันทึกการตั้งค่าสตูดิโอแล้ว')).catch(e=>toast(e.message,true));
 ['#studio-pref-mode','#studio-pref-output','#studio-pref-model','#studio-pref-center','#studio-pref-shadow','#studio-pref-light'].forEach(sel=>$(sel)?.addEventListener('change',saveStudioField));
 $('#preload-studio-ai')?.addEventListener('click',()=>run(async()=>{
  const model=$('#studio-pref-model')?.value||studioPrefs().model;
  busy('กำลังดาวน์โหลดโมเดล AI ตัดพื้นหลัง',5);
  await preloadStudioModel({model,onProgress:p=>busy(p.label,p.percent)});
  toast('ดาวน์โหลดโมเดล AI พร้อมใช้งานแล้ว');
 }));
 $('#connect-popup').onclick=()=>run(()=>signIn(true));
 $('#sync-data-sheet').onclick=()=>run(async()=>{if(!cloud.connected())await cloud.connect(settings);await cloud.syncData('',(done,total)=>busy('กำลังซิงก์ชีต Data '+done+'/'+total+' งาน',10+85*done/Math.max(1,total)));toast('ซิงก์สถานะลงชีต Data ครบทุกงานแล้ว');});
 $('#backup-drafts').onclick=()=>run(async()=>{busy('กำลังส่งออกฉบับร่าง');const {exportDrafts}=await import('./transfer.mjs?v=20261120progress');await exportDrafts(busy);});
 $('#restore-drafts').onclick=()=>$('#draft-file').click();
 $('#paste-drafts').onclick=()=>{openModal(modalHeader('วางข้อมูลฉบับร่าง')+'<div class="modal-body"><p class="help">วางเนื้อหาไฟล์ JSON ที่ส่งออกจาก PIM Photo Studio ข้อมูลนี้อาจมีรูปและข้อมูลสินค้า</p><label class="field">ข้อมูลฉบับร่าง<textarea id="draft-json" rows="10" placeholder="วาง JSON ที่นี่"></textarea></label><button class="primary" id="import-json">นำเข้าข้อมูล</button></div>');$('#import-json').onclick=()=>run(async()=>{const {restoreDrafts}=await import('./transfer.mjs?v=20261120progress');const count=await restoreDrafts(new Blob([$('#draft-json').value]),busy);closeModal();await reloadLocal();renderSettings();toast('นำเข้าฉบับร่าง '+count+' รายการแล้ว');});};
 $('#draft-file').onchange=()=>run(async()=>{const file=$('#draft-file').files[0];if(!file)return;busy('กำลังนำเข้าฉบับร่าง');const {restoreDrafts}=await import('./transfer.mjs?v=20261120progress');const count=await restoreDrafts(file,busy);await reloadLocal();toast('นำเข้าฉบับร่าง '+count+' รายการแล้ว');});
}
function validScriptUrl(v){return /^https:\/\/script\.google\.com\/macros\/s\/[-\w]+\/exec$/.test(v||'');}
async function saveSettings(notify=true){
 if(!cloud.hosted()) {const url=$('#script-url').value.trim();if(!validScriptUrl(url))throw Error('ใช้ลิงก์ https://script.google.com/macros/s/.../exec');settings.scriptUrl=url;}
 else {const sheetId=safeId($('#sheet-id').value);if(settings.sheetId&&settings.sheetId!==sheetId&&products.some(p=>!p.demo))throw Error('มีข้อมูลของชีตเดิมอยู่ กรุณาใช้เบราว์เซอร์แยกสำหรับชีตใหม่');if(settings.sheetId!==sheetId)cloud.disconnect();settings.sheetId=sheetId;}
 delete settings.clientId;await db.put('settings',settings);cloud.configure(settings);updateConnection();if(notify)toast('บันทึกการตั้งค่าแล้ว');
}
async function exportCSV(format='csv'){
 const isExcel=format==='xlsx',label=isExcel?'Excel':'CSV';busy('กำลังรวบรวมข้อมูล '+label+' และลิงก์รูป');
 let sources=new Map();
 if(cloud.connected()){await refreshCloud(true);busy('อ่านรายการแล้ว · กำลังอ่านข้อมูลไฟล์ต้นฉบับ',35);sources=sourceWorkbooks(await cloud.readTable('PIM_Source'));}
 const list=filteredProducts();if(!list.length)throw Error('ไม่มีรายการในตัวกรองที่เลือก');
 busy('กำลังจัดคอลัมน์ '+label,60);await new Promise(r=>setTimeout(r,20));
 const rows=csvRows(list,batches,workspace,sources);let blob;
 busy('กำลังสร้างไฟล์ '+label,80);await new Promise(r=>setTimeout(r,20));
 if(isExcel){await import('./vendor/xlsx.full.min.js');const {createExcelWorkbook}=await import('./excel-export.mjs?v=20261120stockstatus');const XLSX=globalThis.XLSX;if(!XLSX)throw Error('โหลดระบบ Excel ไม่สำเร็จ');const workbook=createExcelWorkbook(XLSX,rows);blob=new Blob([XLSX.write(workbook,{bookType:'xlsx',type:'array',compression:true})],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});}
 else blob=new Blob([encodeCSV(rows)],{type:'text/csv;charset=utf-8'});
 const url=URL.createObjectURL(blob),filename='PIM-Photo-Report-'+new Date().toISOString().slice(0,10)+'.'+format;reportUrls.push(url);
 openModal(modalHeader(label+' พร้อมดาวน์โหลด')+'<div class="modal-body"><p>'+list.length+' รายการ · '+rows[0].length+' คอลัมน์ · ตามตัวกรองรายการสินค้า</p><p class="help">'+(isExcel?'แท็บ “รูปภาพ” เรียง 1 Item ต่อแถว และรูปแต่ละมุมเป็นคอลัมน์แนวนอน · คลิก “เปิดรูปใน Drive” เพื่อเปิดผ่านเบราว์เซอร์ · แท็บ “ข้อมูลทั้งหมด” เก็บรายละเอียดครบ':'CSV เก็บ URL เป็นข้อความ หากต้องการคลิกเปิดรูปใน Excel ให้เลือก “Excel · เปิดรูปได้”')+'</p><p class="help">ใช้รูปจาก Revision ที่กำลังแสดง รูปฉบับร่างที่ยังไม่บันทึกลง Google จะไม่มีลิงก์ Drive</p><a id="'+(isExcel?'excel-download':'csv-download')+'" class="primary pdf-download" href="'+esc(url)+'" download="'+esc(filename)+'">ดาวน์โหลด '+label+'</a></div>');
 toast('เตรียม '+label+' '+list.length+' รายการแล้ว'+(cloud.connected()?'':' · ใช้ข้อมูลที่มีในเครื่อง'));
}

window.addEventListener('unhandledrejection',e=>{toast(e.reason?.message||'เกิดข้อผิดพลาด กรุณาลองใหม่',true);});
let autoConnecting=false,appReady=false,lastAutoAttempt=0;
async function autoSync(){
 if(!document.hidden&&$('#table-area')&&renderedBoardDay!==todayInBangkok())renderTable();
 if(!appReady||autoConnecting||working||photoUploads.size||document.hidden)return;
 if(cloud.connected()&&Date.now()-lastRefreshAttempt<15000)return;
 if(modal.open&&cloud.connected())return;
 const reconnect=!cloud.connected();if(reconnect&&Date.now()-lastAutoAttempt<15000)return;
 autoConnecting=true;lastAutoAttempt=Date.now();updateConnection();
 try{if(reconnect){await cloud.connect(settings);window.dispatchEvent(new Event('pim-cloud-connected'));}updateConnection();if(!modal.open){await refreshCloud(true);flushUnsavedDrafts(false).catch(()=>{});}}catch(e){syncError=e.message||String(e);updateSyncStatus();}finally{autoConnecting=false;updateConnection();}
}


function clearReport(){for(const url of reportUrls)URL.revokeObjectURL(url);reportUrls=[];}
modal.addEventListener('close',clearReport);
function openReportPicker(only){
 const eligible=productsByImportDate((only||products).filter(p=>progress(p).total>0),batches);

 openModal(modalHeader('ส่งออก PDF')+'<div class="modal-body report-wizard"><ol class="report-steps"><li class="active">1 เลือกรายการ</li><li>2 สร้างไฟล์</li><li>3 ดาวน์โหลด</li></ol><p class="subtext">1 งานถ่าย (รหัส + Location + สถานะ) = 1 PDF · ชื่อไฟล์ระบุรหัส สถานะ และวันที่</p><label class="field report-file-label">ไฟล์นำเข้า<select id="report-batch"><option value="">ทุกไฟล์นำเข้า</option>'+batches.map(b=>'<option value="'+b.id+'">'+esc(b.name)+'</option>').join('')+'</select></label><div class="report-selection-bar"><label><input id="report-select-all" type="checkbox"> เลือกรายการทั้งหมด</label><b id="report-count"></b></div><p id="report-empty" class="notice" hidden>ไฟล์นี้ยังไม่มีรายการที่มีรูป กรุณาถ่ายรูปก่อนส่งออก PDF</p><div class="report-options">'+eligible.map(p=>'<label class="report-choice"><input type="checkbox" data-report-id="'+p.id+'" checked><span><b>'+esc(p.code)+'</b> '+(stockStatusBadge(p.stockStatus))+(hasStockScope(p)?'<small class="report-stock-scope">'+esc([p.stockCompany,p.stockLocation].filter(Boolean).join(' · '))+'</small>':'')+'<span class="report-product-name">'+esc(p.name)+'</span><small>'+esc(batches.find(b=>b.id===p.importId)?.name||'ไม่มีไฟล์นำเข้า')+'</small><small>'+progress(p).total+' รูป · Revision '+(p.revisionNumber||'ฉบับร่าง')+' · '+progress(p).required+'/7 มุมบังคับ'+(p.dirty||!p.syncedAt?' · ฉบับร่าง':'')+'</small></span></label>').join('')+'</div><div class="report-create-bar"><p class="help" id="report-selection-help">เลือกงานถ่ายที่ต้องการส่งออก</p><button id="make-pdf" class="primary">'+icon('file')+'สร้าง PDF</button></div></div>');
 const inputs=()=>[...modal.querySelectorAll('[data-report-id]')],visible=()=>inputs().filter(input=>!input.closest('label').hidden);
 const updateCount=()=>{const list=visible(),selected=list.filter(input=>input.checked).length;$('#report-count').textContent=selected+' / '+list.length+' รายการ';$('#report-select-all').checked=!!list.length&&selected===list.length;$('#report-select-all').indeterminate=selected>0&&selected<list.length;$('#report-select-all').disabled=!list.length;$('#make-pdf').disabled=!selected;$('#make-pdf').innerHTML=icon('file')+'สร้าง '+selected+' ไฟล์ PDF';$('#report-selection-help').textContent='จะได้ PDF แยก '+selected+' ไฟล์';};
 const updateReport=()=>{const batch=$('#report-batch').value;inputs().forEach(input=>{const p=eligible.find(p=>p.id===input.dataset.reportId),show=!batch||p.importId===batch;input.closest('label').hidden=!show;input.checked=show;});$('#report-empty').hidden=visible().length>0;updateCount();};
 $('#report-batch').onchange=updateReport;$('#report-select-all').onchange=e=>{visible().forEach(input=>input.checked=e.target.checked);updateCount();};inputs().forEach(input=>input.onchange=updateCount);updateReport();
 $('#make-pdf').onclick=()=>run(async()=>{
  const ids=[...modal.querySelectorAll('[data-report-id]:checked')].map(x=>x.dataset.reportId),chosen=eligible.filter(p=>(!$('#report-batch').value||p.importId===$('#report-batch').value)&&ids.includes(p.id));if(!chosen.length)throw Error('เลือกอย่างน้อย 1 รายการ');
  modal.querySelectorAll('.report-steps li').forEach((step,i)=>{step.classList.toggle('active',i===1);if(i===0)step.textContent='✓ เลือกรายการ';});$('#make-pdf').disabled=true;$('#make-pdf').insertAdjacentHTML('beforebegin','<div id="pdf-progress" role="status" aria-live="polite"></div>');clearReport();const results=[],usedNames=new Set();let failure='';
  try{const {createPhotoReport}=await import('./pdf.mjs?v=20261120progress');
   for(const [i,p] of chosen.entries()){
    const label='PDF '+(i+1)+'/'+chosen.length+' · '+p.code;
    busy(label,100*i/chosen.length);
    const urls=new Map();
    async function reportPhotoUrl(photo){
     if(objectUrls.has(photo.id))return objectUrls.get(photo.id);
     if(urls.has(photo.id))return urls.get(photo.id);
     const blob=await readPhotoBlob(photo);
     if(!blob)return null;
     const url=URL.createObjectURL(blob);urls.set(photo.id,url);return url;
    }
    let report;
    try{report=await createPhotoReport([p],reportPhotoUrl,(message,percent)=>busy(label+' · '+message,(i+percent/100)/chosen.length*100));}finally{for(const u of urls.values())URL.revokeObjectURL(u);}
    const url=URL.createObjectURL(report.blob);reportUrls.push(url);let filename=report.filename;if(usedNames.has(filename))filename=filename.replace('.pdf','-'+p.id.slice(0,8)+'.pdf');usedNames.add(filename);
    const previews=chosen.length===1?report.pages.map(page=>{const u=URL.createObjectURL(page);reportUrls.push(u);return u;}):[];
    results.push({code:p.code,name:p.name,scope:stockLabel(p),stockStatus:p.stockStatus||'',url,filename,pages:report.pages.length,bytes:report.blob.size,previews});
   }
  }catch(e){failure=e.message||String(e);operationFailed=true;}
  if(!results.length){$('#pdf-progress')?.remove();if($('#make-pdf'))$('#make-pdf').disabled=false;throw Error(failure||'สร้าง PDF ไม่สำเร็จ');}
  openModal(modalHeader('ดาวน์โหลด PDF')+'<div class="modal-body report-wizard"><ol class="report-steps"><li>✓ เลือกรายการ</li><li>✓ สร้างไฟล์</li><li class="active">3 ดาวน์โหลด</li></ol><div class="report-ready-summary"><div><b>'+results.length+' ไฟล์ PDF พร้อมดาวน์โหลด</b><p>'+ (failure?'สร้างสำเร็จ '+results.length+'/'+chosen.length+' รายการ · '+Math.floor(results.length/chosen.length*100)+'%':'สร้างครบ 100% · แยกไฟล์ตามชุดถ่ายแล้ว')+'</p></div><span class="badge complete">พร้อม</span></div><p class="help">กดดาวน์โหลดทีละไฟล์ · ไฟล์จะบันทึกตามการตั้งค่าเบราว์เซอร์</p>'+(failure?'<p class="notice error">'+esc(failure)+' · เลือกรายการที่เหลือเพื่อลองอีกครั้ง</p>':'')+results.map((r,i)=>'<section class="pdf-result"><div><small>PDF '+(i+1)+' / '+results.length+'</small><h3>'+esc(r.code)+' '+stockStatusBadge(r.stockStatus)+'</h3>'+(r.scope?'<small class="report-stock-scope">'+esc(r.scope)+'</small>':'')+'<p>'+esc(r.name)+'</p><small>'+esc(batches.find(b=>b.id===chosen[i].importId)?.name||'ไม่มีไฟล์นำเข้า')+'</small><p class="pdf-filename">'+esc(r.filename)+'</p><small>'+r.pages+' หน้า · '+size(r.bytes)+'</small><p class="pdf-download-status" id="pdf-status-'+i+'">พร้อมดาวน์โหลด</p></div><a class="pdf-download" data-download-index="'+i+'" aria-label="ดาวน์โหลด PDF '+esc(r.code)+'" href="'+r.url+'" download="'+esc(r.filename)+'">'+icon('export')+'ดาวน์โหลด</a></section>'+ (r.previews.length?'<details class="report-preview"><summary>ดูตัวอย่างเอกสาร</summary><div class="pdf-preview">'+r.previews.map((u,i)=>'<img src="'+u+'" loading="lazy" alt="ตัวอย่างหน้า '+(i+1)+'">').join('')+'</div></details>':'')).join('')+'<div class="report-create-bar"><button id="report-again">เลือกรายการใหม่</button><button class="primary" id="report-done">เสร็จสิ้น</button></div></div>');
  modal.querySelectorAll('[data-download-index]').forEach(link=>link.addEventListener('click',()=>{$('#pdf-status-'+link.dataset.downloadIndex).textContent='ส่งคำขอดาวน์โหลดแล้ว · กดซ้ำเพื่อดาวน์โหลดอีกครั้ง';}));$('#report-again').onclick=()=>openReportPicker(only);$('#report-done').onclick=closeModal;


 });
}

function choiceControl(kind,value){const values=[...new Set([...workspace.options.filter(r=>r[0]===kind).map(r=>r[1]),...(value?[value]:[])])];return '<span class="choice-control"><select id="'+kind+'" '+(kind==='remark'?'data-field="remark"':'')+'><option value="">เลือก'+(kind==='remark'?' Remark':'ชื่อผู้ถ่าย')+'</option>'+values.map(v=>'<option '+(v===value?'selected':'')+' value="'+esc(v)+'">'+esc(v)+'</option>').join('')+'</select><button type="button" data-option-add="'+kind+'" aria-label="เพิ่ม '+kind+'">+</button><button type="button" data-option-remove="'+kind+'" aria-label="ลบตัวเลือก '+kind+'">−</button></span>';}
function bindChoices(){main.querySelectorAll('[data-option-add],[data-option-remove]').forEach(b=>b.onclick=()=>{const kind=b.dataset.optionAdd||b.dataset.optionRemove,remove=!!b.dataset.optionRemove,value=$('#'+kind).value;if(remove&&!value)return;openModal(modalHeader(remove?'ลบตัวเลือกจากรายการร่วม':'เพิ่มตัวเลือกสำหรับทุกเครื่อง')+'<div class="modal-body"><p>ตัวเลือกนี้ใช้ร่วมกันทุกเครื่อง การลบไม่เปลี่ยนข้อมูลที่เคยบันทึก</p><input id="option-value" maxlength="500" value="'+esc(remove?value:'')+'" '+(remove?'readonly':'')+'><button id="option-save" class="primary">'+(remove?'ลบตัวเลือก':'บันทึก')+'</button></div>');$('#option-save').onclick=()=>run(async()=>{if(!cloud.connected())throw Error('เชื่อมต่อ Google ก่อน');workspace.options=await cloud.changeOption(kind,$('#option-value').value,remove?'remove':'add');await saveDraft();closeModal();renderDetail();});});}
function listMetadata(p){
 if(hasStockScope(p)){
  const loc=[p.stockCompany,p.stockLocation].filter(Boolean).join(' · ');
  const qty=p.stockQty!==''&&p.stockQty!==undefined?'<small class="stock-qty">Qty '+esc(p.stockQty)+'</small>':'';
  return '<div class="product-locations product-stock-target">'+(stockStatusBadge(p.stockStatus))+(loc?'<span class="stock-location">'+esc(loc)+'</span>':'<span class="import-location-empty">ยังไม่มี Location</span>')+qty+'</div>';
 }
 const stock=workspace.stock.rows.filter(r=>itemCodeKey(r.code)===itemCodeKey(p.code)),locations=[...new Set(stock.filter(r=>String(r.location||'').trim()).map(r=>r.company+' · '+r.location))];
 return '<div class="product-locations">'+(locations.length?locations.map(v=>'<span class="stock-location">'+esc(v)+'</span>').join(''):stock.length?'<span class="import-location-empty">พบ Item code · ยังไม่มี Location</span>':!workspace.stock.checkedAt||!workspace.stock.rows.length||workspace.stock.warnings?.length?'<span>ยังตรวจ Location ไม่สำเร็จ</span>':'<strong class="import-code-error">กรุณาตรวจสอบ Item code</strong>')+'</div>';
}

function summaryRows(){return products.filter(p=>!p.demo).map(p=>{const d=workspace.data.find(d=>d.id===p.id),raw=d?.requestDate||'',m=raw.match(/^(\d{2})\/(\d{2})\/(\d{4})/),day=summaryFilter.date==='request'?(m?m[3]+'-'+m[2]+'-'+m[1]:raw.slice(0,10)):new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(p.createdAt));return {...p,requester:d?.requester||'ไม่ระบุ',day};}).filter(p=>(!summaryFilter.file||p.importId===summaryFilter.file)&&(!summaryFilter.requester||p.requester===summaryFilter.requester)&&(!summaryFilter.status||status(p)===summaryFilter.status)&&(!summaryFilter.from||p.day>=summaryFilter.from)&&(!summaryFilter.to||p.day<=summaryFilter.to));}
function renderSummary(){
 const rows=summaryRows(),days=new Map(),people=new Map(),counts={waiting:0,progress:0,complete:0,closed:0};for(const p of rows){if(/^\d{4}-\d{2}-\d{2}$/.test(p.day))days.set(p.day,(days.get(p.day)||0)+1);people.set(p.requester,(people.get(p.requester)||0)+1);counts[status(p)]++;}
 const daily=[...days].sort((a,b)=>a[0].localeCompare(b[0])),ranking=requesterRanking(rows,rankingMetric),max=Math.max(1,...daily.map(x=>x[1])),top=Math.max(1,...ranking.map(x=>x[rankingMetric])),requiredJobs=rows.length-counts.closed,done=requiredJobs?Math.round(counts.complete/requiredJobs*100):0;
 const options=(items,value)=>'<option value="">ทั้งหมด</option>'+items.map(([id,label])=>'<option value="'+esc(id)+'" '+(id===value?'selected':'')+'>'+esc(label)+'</option>').join('');
 main.innerHTML=title('','สรุปงานถ่าย','นับงานเป็นรายการสินค้าในแต่ละไฟล์นำเข้า · อัปเดต '+fmtDate(lastSync))+`<details class="summary-options" ${(summaryFilter.file||summaryFilter.requester||summaryFilter.status||summaryFilter.from||summaryFilter.to||summaryFilter.date==='request')?'open':''}><summary>กรองข้อมูลสรุป</summary>`+'<section class="panel insight-filters"><label class="field">นับตามวันที่<select data-summary="date"><option value="import" '+(summaryFilter.date==='import'?'selected':'')+'>วันที่นำเข้าระบบ</option><option value="request" '+(summaryFilter.date==='request'?'selected':'')+'>วันที่ขอรูป</option></select></label><label class="field">ตั้งแต่<input type="date" data-summary="from" value="'+summaryFilter.from+'"></label><label class="field">ถึง<input type="date" data-summary="to" value="'+summaryFilter.to+'"></label><label class="field">ไฟล์นำเข้า<select data-summary="file">'+options(batches.map(b=>[b.id,b.name]),summaryFilter.file)+'</select></label><label class="field">ผู้ขอรูป<select data-summary="requester">'+options([...new Set(workspace.data.map(d=>d.requester||'ไม่ระบุ'))].sort().map(v=>[v,v]),summaryFilter.requester)+'</select></label><label class="field">สถานะ<select data-summary="status">'+options([['waiting','รอถ่าย'],['progress','กำลังถ่าย'],['complete','ครบแล้ว'],['closed','ปิดงานแล้ว']],summaryFilter.status)+'</select></label><button id="reset-summary">ล้างตัวกรอง</button></section></details><div class="insight-metrics">'+[['งานทั้งหมด',rows.length,'blue'],['ภาพทั้งหมด',rows.reduce((n,p)=>n+progress(p).total,0),'purple'],['ถ่ายครบแล้ว',counts.complete,'green'],['ผู้ขอรูป',people.size,'orange']].map(([label,n,c])=>'<article class="panel metric '+c+'"><small>'+label+'</small><strong>'+n+'</strong></article>').join('')+'</div><div class="insight-grid"><section class="panel chart-panel"><h2>งานในแต่ละวัน</h2><p class="help">จำนวนรายการสินค้า · '+(summaryFilter.date==='import'?'วันที่นำเข้าระบบ':'วันที่ขอรูป')+'</p><div class="daily-chart" role="img" aria-label="กราฟจำนวนงานรายวัน">'+(daily.length?daily.map(([day,n])=>'<div class="day-column" title="'+day+' : '+n+' งาน"><b>'+n+'</b><div class="bar-track"><i style="height:'+Math.max(3,n/max*100)+'%"></i></div><span>'+day.slice(8)+'/'+day.slice(5,7)+'<small>'+day.slice(0,4)+'</small></span></div>').join(''):'<p class="empty-chart">ไม่มีงานในช่วงที่เลือก</p>')+'</div><div class="chart-foot"><span>วันที่มีงาน <b>'+daily.length+' วัน</b></span><span>สูงสุดต่อวัน <b>'+(daily.length?max:0)+' งาน</b></span></div></section><section class="panel chart-panel"><h2>ใครขอรูปมากที่สุด</h2><p class="help">ไฟล์นับจากไฟล์นำเข้าที่ไม่ซ้ำ · Item นับรายการสินค้าในไฟล์</p><label class="ranking-sort">เรียงอันดับตาม<select id="ranking-metric"><option value="items" '+(rankingMetric==='items'?'selected':'')+'>จำนวน Item</option><option value="files" '+(rankingMetric==='files'?'selected':'')+'>จำนวนไฟล์</option></select></label><div class="ranking-chart">'+(ranking.length?ranking.map((r,i)=>'<div class="rank-row"><div><span>'+String(i+1).padStart(2,'0')+' · '+esc(r.name)+'</span></div><div class="rank-counts"><span><b>'+r.files+'</b> ไฟล์</span><span><b>'+r.items+'</b> Item</span></div><div class="rank-track" aria-label="'+esc(r.name)+' '+r.files+' ไฟล์ '+r.items+' Item"><i style="width:'+r[rankingMetric]/top*100+'%"></i></div></div>').join(''):'<p class="empty-chart">ไม่มีข้อมูลตามตัวกรอง</p>')+'</div></section><section class="panel chart-panel status-panel"><div><h2>ความคืบหน้าของงาน</h2><p class="help">รวมฉบับร่างในเครื่องนี้ด้วย</p><div class="status-legend">'+[['waiting','รอถ่าย'],['progress','กำลังถ่าย'],['complete','ครบแล้ว'],['closed','ปิดงานแล้ว']].map(([s,label])=>'<p><span>'+label+'</span><b>'+counts[s]+'</b></p>').join('')+'</div></div><div class="completion-ring" style="--done:'+done+'%"><div><strong>'+done+'%</strong><span>ถ่ายครบแล้ว</span></div></div></section></div>';
 main.querySelectorAll('[data-summary]').forEach(el=>el.onchange=()=>{summaryFilter[el.dataset.summary]=el.value;renderSummary();});$('#reset-summary').onclick=()=>{summaryFilter={file:'',requester:'',status:'',from:'',to:'',date:'import'};renderSummary();};
 $('#ranking-metric').onchange=e=>{rankingMetric=e.target.value;renderSummary();};
}

startAutoUpdate(
 ()=>appReady&&!current&&!working&&!syncing&&!autoConnecting&&!modal.open&&!photoUploads.size&&
  !['product','settings'].includes(location.hash.slice(1).split('/')[0])&&
  !['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName),
 ()=>toast('มีเวอร์ชันใหม่ · แอปจะอัปเดตเมื่อกลับหน้ารายการและงานที่กำลังทำเสร็จแล้ว')
);
setInterval(autoSync,30000);
window.addEventListener('focus',()=>autoSync());
setInterval(()=>{if(appReady)updateConnection();},5000);
window.addEventListener('online',()=>{lastAutoAttempt=0;autoSync();});
window.addEventListener('pim-google-ready',()=>{lastAutoAttempt=0;autoSync();});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)autoSync();});

function trackPhotoProgress(container,images){
 if(!container||!images.length)return;
 const indicator=document.createElement('small');
 indicator.className='photo-load-status';indicator.setAttribute('role','status');container.prepend(indicator);
 let loaded=0,failed=0;
 const show=()=>{
  indicator.textContent='โหลดภาพ '+loaded+'/'+images.length+' · '+Math.floor(100*loaded/images.length)+'%'+(failed?' · โหลดไม่ได้ '+failed+' รูป':'');
  if(loaded===images.length)setTimeout(()=>indicator.remove(),1600);
 };
 for(const img of images){
  img.addEventListener('load',()=>{loaded++;show();},{once:true});
  img.addEventListener('error',()=>{failed++;show();},{once:true});
 }
 show();
}
async function hydrateListPhotos(){
 const table=$('#table-area');
 const images=[...table.querySelectorAll('[data-list-product]')];
 trackPhotoProgress(table,images);
 const byId=new Map(products.map(p=>[p.id,p]));
 scheduleThumbnails(images,img=>coverPhoto(byId.get(img.dataset.listProduct)));
}

function renderSaveBar(){
 const missing=missingCaptureAngles(current);
 const snapScope=hasStockScope(current)?'<span class="save-dock-scope">บันทึกคู่กับ: '+stockStatusBadge(current.stockStatus)+' '+esc([current.stockCompany,current.stockLocation].filter(Boolean).join(' · '))+'</span>':'';
 main.insertAdjacentHTML('beforeend','<div class="save-dock"><div class="dock-info"><b>ฉบับร่างบันทึกอัตโนมัติ</b>'+snapScope+'<small>จำชื่อผู้ถ่ายในเครื่องนี้จนกว่าจะเปลี่ยนเอง · เก็บ Location และสถานะ ณ เวลาบันทึก</small></div><label class="field dock-photographer">ชื่อผู้ถ่าย *'+choiceControl('photographer',currentPhotographer())+'</label><button class="primary" id="save-cloud">'+icon('cloud')+'บันทึกลง Google</button></div>');
 const p=current;$('#photographer').onchange=event=>changePhotographer(p,event.target.value).catch(e=>toast(e.message,true));
 const save=$('#save-cloud');
 if(missing.length){
  save.disabled=true;
  save.textContent='ดำเนินการแล้ว '+progress(p).handled+'/7 มุม';
  save.setAttribute('aria-describedby','missing-angles');
  const hint=document.createElement('p');hint.id='missing-angles';hint.className='notice';hint.textContent=missingAngleMessage(missing);
  main.querySelector('.section-tabs').before(hint);
 }
 bindChoices();save.onclick=()=>run(saveCloud);
}

function updatePageHeading(){const page=location.hash.slice(1).split('/')[0];const title=({products:'รายการสินค้า',summary:'ภาพรวมงานถ่ายรูป',imports:'ประวัติการนำเข้า',settings:'การตั้งค่า',product:'รายละเอียดสินค้า'})[page]||'รายการสินค้า';const heading=document.querySelector('.topbar-label b');if(heading){heading.textContent=title;heading.setAttribute('aria-current','page');}document.title=title+' · '+brand.name;}
function applyBranding(){
 const el=document.querySelector('.brand');if(!el)return;
 el.innerHTML='<span class="brand-icon">'+(brand.logo?'<img src="'+esc(brand.logo)+'" alt="โลโก้">':icon('box'))+'</span><span><strong>'+esc(brand.name)+'</strong><small>'+esc(brand.subtitle)+'</small></span>';
 updatePageHeading();
}
function brandingPanel(){return '<section class="panel"><div class="panel-head"><h2>ชื่อและโลโก้ของพื้นที่ทำงาน</h2><span class="badge neutral">ใช้ร่วมกันทุกเครื่อง</span></div><div class="panel-body branding-editor"><div class="brand-preview">'+(brand.logo?'<img id="brand-preview" src="'+esc(brand.logo)+'" alt="โลโก้ปัจจุบัน">':'<img id="brand-preview" hidden alt="ตัวอย่างโลโก้">')+'<label class="upload-brand">เลือกโลโก้<input id="brand-file" type="file" accept="image/png,image/jpeg,image/webp"></label><button id="brand-default" class="small">ใช้โลโก้ PIM ชุดใหม่</button><button id="brand-remove" class="ghost small">นำโลโก้ออก</button></div><div><label class="field">ชื่อแอป / ทีม<input id="brand-name" maxlength="60" value="'+esc(brand.name)+'"></label><label class="field">คำอธิบายใต้ชื่อ<input id="brand-subtitle" maxlength="80" value="'+esc(brand.subtitle)+'"></label><p class="help">PNG, JPG, WebP · โลโก้จะปรับขนาดให้เหมาะกับหน้าจอ การเปลี่ยนแปลงจะปรากฏทุกเครื่องเมื่อซิงก์</p><button class="primary" id="brand-save">บันทึกชื่อและโลโก้</button></div></div></section>';}
function bindBranding(){
 let logo=brand.logo;async function previewLogo(f){if(!['image/png','image/jpeg','image/webp'].includes(f.type)||f.size>5*1024*1024)throw Error('เลือก PNG, JPG หรือ WebP ไม่เกิน 5 MB');const bitmap=await createImageBitmap(f),ratio=Math.min(1,320/Math.max(bitmap.width,bitmap.height)),canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*ratio));canvas.height=Math.max(1,Math.round(bitmap.height*ratio));canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();logo=canvas.toDataURL('image/webp',.9);if(logo.length>180000)throw Error('โลโก้มีขนาดใหญ่เกินไป');$('#brand-preview').src=logo;$('#brand-preview').hidden=false;}
 $('#brand-file').onchange=()=>run(async()=>{const f=$('#brand-file').files[0];if(f)await previewLogo(f);});
 $('#brand-default').onclick=()=>run(async()=>{const response=await fetch(new URL('./assets/pim-logo.webp?v=20261123pfocus',import.meta.url));if(!response.ok)throw Error('โหลดโลโก้ไม่สำเร็จ');await previewLogo(await response.blob());});
 $('#brand-remove').onclick=()=>{logo='';$('#brand-preview').hidden=true;};
 $('#brand-save').onclick=()=>run(async()=>{if(!cloud.connected())throw Error('เชื่อม Google ก่อนบันทึกการตั้งค่าร่วม');busy('กำลังบันทึกชื่อและโลโก้');brand=await cloud.saveBranding({name:$('#brand-name').value,subtitle:$('#brand-subtitle').value,logo});await db.put('settings',{id:'branding',...brand,cacheVersion:brandCacheVersion});applyBranding();toast('บันทึกแล้ว ทุกเครื่องจะเห็นเมื่อซิงก์');});
}

async function openDeleteImport(batchId){
 const batch=batches.find(b=>b.id===batchId)||(workspace.deletions||[]).find(b=>b.id===batchId);if(!batch)return;
 if(!cloud.connected())return toast('เชื่อม Google ก่อนลบทั้งไฟล์ เพื่อให้ลบข้อมูลครบทุกที่',true);
 openModal(modalHeader('ลบไฟล์นำเข้าและข้อมูลทั้งหมด')+'<div class="modal-body"><p>กำลังตรวจรายการสินค้าและไฟล์ที่เกี่ยวข้อง…</p></div>');
 try{const preview=await cloud.deletePreview(batchId,batch.name);preview.products=Math.max(preview.products,products.filter(p=>p.importId===batchId).length);if(!modal.open)return;
 openModal(modalHeader('ลบไฟล์นำเข้าและข้อมูลทั้งหมด')+'<div class="modal-body"><p><b>'+esc(batch.name)+'</b></p><div class="notice">ลบสินค้า '+preview.products+' รายการออกจากแอปและชีต รวมประวัติ Revision และข้อมูลต้นฉบับของไฟล์นี้<br>ย้ายไฟล์ใน Drive '+preview.files+' ไฟล์ไปถังขยะ'+(preview.shared?'<br>คงรูปที่งานอื่นยังใช้อยู่ '+preview.shared+' ไฟล์ เพื่อไม่ให้งานอื่นเสียหาย':'')+'</div><p class="help">การเปลี่ยนแปลงมีผลทุกเครื่องเมื่อซิงก์ ข้อมูลในชีตใช้ประวัติเวอร์ชันเพื่อกู้คืน ส่วนไฟล์ Drive อยู่ในถังขยะ</p><label class="field">พิมพ์ชื่อไฟล์ด้านบนเพื่อยืนยัน<input id="delete-confirm-name" autocomplete="off"></label><div class="actions" style="margin-top:20px"><button id="cancel-batch-delete">ยกเลิก</button><button id="confirm-batch-delete" class="danger" disabled>ยืนยันลบทั้งไฟล์</button></div><p id="delete-error" role="alert"></p></div>');
 $('#cancel-batch-delete').onclick=closeModal;$('#delete-confirm-name').oninput=()=>$('#confirm-batch-delete').disabled=$('#delete-confirm-name').value!==batch.name;
 $('#confirm-batch-delete').onclick=()=>run(async()=>{const button=$('#confirm-batch-delete');button.disabled=true;try{busy('กำลังลบข้อมูลจากชีตและย้ายไฟล์ Drive ไปถังขยะ');await cloud.deleteImport(batchId,$('#delete-confirm-name').value,busy);busy('ลบจาก Google แล้ว · กำลังลบข้อมูลในเครื่อง',90);await db.deleteBatch(batchId);busy('กำลังตรวจรายการหลังลบ',95);for(const url of objectUrls.values())URL.revokeObjectURL(url);objectUrls.clear();thumbnailMemory.clear();batchFilter='';page=1;closeModal();await reloadLocal();await refreshCloud(true);location.hash='imports';await route();toast('ลบไฟล์นำเข้าและข้อมูลที่เกี่ยวข้องแล้ว');}catch(e){if($('#delete-error'))$('#delete-error').textContent='ยังลบไม่ครบ: '+e.message+' กรุณาลองยืนยันอีกครั้งเพื่อทำต่อ';button.disabled=false;throw e;}});
 }catch(e){closeModal();toast(e.message,true);}
}

await (async()=>{settings=await db.get('settings','config')||settings;const cachedBrand=await db.get('settings','branding');if(cachedBrand)brand={...cachedBrand,logo:cachedBrand.cacheVersion===brandCacheVersion?cachedBrand.logo:defaultLogo};workspace=await db.get('settings','workspace-cache')||workspace;lastSync=workspace.at||'';applyBranding();cloud.configure(settings);await route();appReady=true;await autoSync();})();
