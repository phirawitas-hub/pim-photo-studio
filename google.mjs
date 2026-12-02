import {bridgeCall,resetBridge,prepareBridge,bridgeAlive} from './bridge.mjs?v=20261126fastsync';
import {ANGLES,validatePhotos,chunkText,uid} from './core.mjs';
import * as db from './store.mjs?v=20261126fastsync';
import {requireValidImport,productScopeKey,normalizeInventoryStatus} from './import-check.mjs?v=20261126fastsync';
let config=null,online=false,title='',snapshotCache=null;
const RETRYABLE_LOCK_ACTIONS=new Set(['upload','revision','selectRevision','products','sourceMeta','finishImport','splitPendingStock','setJobClosed']);
export const hosted=()=>!!globalThis.google?.script?.run;
export const connected=()=>online&&(hosted()||bridgeAlive());
export function configure(c){config=c;}
export function warmup(){if(!hosted())prepareBridge().catch(()=>{});}
export function disconnect(){online=false;snapshotCache=null;resetBridge();}
function rpcOnce(action,payload={}){
 const request={sheetId:config?.sheetId||'',action,payload},timeoutMs=action==='snapshot'?45000:180000;
 if(!hosted())return bridgeCall(request,timeoutMs).catch(e=>{if(e.code==='CONNECTION')online=false;throw e;});
 return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Google ตอบกลับช้า ยังแสดงข้อมูลเดิม กรุณารีเฟรชอีกครั้ง')),timeoutMs);google.script.run.withSuccessHandler(value=>{clearTimeout(timer);resolve(value);}).withFailureHandler(e=>{clearTimeout(timer);reject(Error(e.message||String(e)));}).pimCall(request);});
}
async function rpc(action,payload={}){
 for(let attempt=0;;attempt++){
  try{
   return await rpcOnce(action,payload);
  }catch(e){
   const retryable=RETRYABLE_LOCK_ACTIONS.has(action)&&e?.code!=='CONNECTION'&&/มีงานบันทึกอยู่/.test(e?.message||'');
   if(!retryable||attempt>=2)throw e;
   const delay=900+attempt*1000+Math.floor(Math.random()*600);
   await new Promise(resolve=>typeof setTimeout==='function'?setTimeout(resolve,delay):resolve());
  }
 }
}
export async function connect(c,usePopup=false){configure(c);online=false;snapshotCache=null;if(usePopup&&!hosted())await prepareBridge(true);const r=await rpc('hello');title=r.title;config.sheetId=r.sheetId;await db.put('settings',config);online=true;}
export async function syncData(batchId,report=()=>{}){let offset=0;do{const r=await rpc('syncData',{batchId,offset});offset=r.next;report(r.next??r.total,r.total);}while(offset!==null);}
export async function checkConnection(){return title;}
export async function readTable(name){return rpc('read',{name});}
const encodedCache=typeof WeakMap==='function'?new WeakMap():null;
function canPreEncode(blob){
 if(!blob||typeof blob!=='object')return false;
 if(typeof FileReader==='function'&&typeof Blob==='function'&&blob instanceof Blob)return true;
 return typeof blob.arrayBuffer==='function';
}
function base64(blob){
 if(encodedCache&&blob&&typeof blob==='object'&&encodedCache.has(blob))return encodedCache.get(blob);
 const promise=(async()=>{
  if(typeof FileReader==='function'&&(typeof Blob!=='function'||blob instanceof Blob)){
   return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>{const res=String(reader.result||''),i=res.indexOf(',');resolve(i>=0?res.slice(i+1):'');};
    reader.onerror=()=>reject(Error('อ่านไฟล์ไม่สำเร็จ'));
    reader.readAsDataURL(blob);
   });
  }
  if(typeof blob?.arrayBuffer==='function'){
   const bytes=new Uint8Array(await blob.arrayBuffer());
   if(typeof Buffer==='function')return Buffer.from(bytes).toString('base64');
   let bin='';
   for(let i=0;i<bytes.length;i+=0x8000)bin+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
   return btoa(bin);
  }
  throw Error('อ่านไฟล์ไม่สำเร็จ');
 })();
 if(encodedCache&&blob&&typeof blob==='object'){
  encodedCache.set(blob,promise);
  promise.catch(()=>{if(encodedCache.get(blob)===promise)encodedCache.delete(blob);});
 }
 return promise;
}
async function upload(blob,p){
 const data=await base64(blob);
 const fileId=await rpc('upload',{...p,mime:blob.type||'application/octet-stream',base64:data});
 if(encodedCache&&blob&&typeof blob==='object')encodedCache.delete(blob);
 return fileId;
}
function assertSheet(record){if(record.sheetId&&record.sheetId!==config.sheetId)throw Error('ข้อมูลนี้เป็นของชีตอื่น กรุณาเลือกชีตเดิม');}
export async function syncImport(batch,products,onProgress=()=>{}){
 assertSheet(batch);
 const syncRows=()=>syncData(batch.id,(done,total)=>onProgress('บันทึกลงชีต '+done+'/'+total+' งาน',80+19*done/Math.max(1,total)));
 const imports=await readTable('PIM_Imports');
 if(imports.some(r=>r[0]===batch.id)){await syncRows();batch.synced=true;batch.sheetId=config.sheetId;await db.put('imports',batch);return;}
 onProgress('กำลังตรวจ Item code กับสต็อกล่าสุดก่อนนำเข้า',5);
 requireValidImport(products,await validateItems([...new Set(products.map(p=>p.code))]));
 onProgress('เก็บไฟล์ต้นฉบับใน Drive',15);
 batch.driveId=await upload(batch.file,{key:'import-'+batch.id,kind:'import',name:batch.name});await db.put('imports',batch);
 const source={properties:batch.workbook.properties,sheetProperties:batch.workbook.sheetProperties,names:batch.workbook.names,sheets:batch.workbook.sheets.map(s=>({name:s.name,range:s.range,merges:s.merges,cells:s.cells}))};
 const chunks=chunkText(JSON.stringify(source));
 for(let n=0;n<chunks.length;n++){
  onProgress('บันทึกข้อมูลต้นฉบับ ส่วน '+(n+1)+'/'+chunks.length,35+25*n/chunks.length);
  await rpc('sourceMeta',{batchId:batch.id,part:n+1,text:chunks[n]});
 }
 const records=products.map(p=>[p.id,p.code,p.name,p.purpose,batch.id,p.sourceSheet,p.sourceRow,p.createdAt,p.stockCompany||'',p.stockLocation||'',p.stockStatus||'',p.stockQty??'']);
 for(let start=0;start<records.length;start+=250){
  onProgress('บันทึกรายการสินค้า '+start+'/'+records.length,60+18*start/records.length);
  await rpc('products',{rows:records.slice(start,start+250)});
 }
 onProgress('กำลังยืนยันไฟล์นำเข้า',79);
 await rpc('finishImport',{row:[batch.id,batch.name,batch.createdAt,batch.driveId,batch.workbook.sheets.map(s=>s.name).join(' | '),products.length]});
 await syncRows();batch.synced=true;batch.sheetId=config.sheetId;await db.put('imports',batch);
}
function requireCompletePhotos(p){
 const missing=validatePhotos(p);
 if(missing.length)throw Error('กรุณาถ่ายรูปหรือระบุว่าไม่มีมุมนี้ · ยังขาด '+missing.join(', '));
}
export async function saveProduct(p,onProgress=()=>{}){
 requireCompletePhotos(p);assertSheet(p);if(!p.dirty&&p.baseRevision)return;
 if(!String(p.fields?.photographer||'').trim())throw Error('กรุณาระบุชื่อผู้ถ่าย');
 const batch=p.importId&&!p.importSynced?await db.get('imports',p.importId):null;
 if(batch){assertSheet(batch);if(!batch.synced)await syncImport(batch,(await db.all('products')).filter(x=>x.importId===batch.id),(msg,pct)=>onProgress(msg,pct/4));}
 const hasPending=ANGLES.some(a=>(p.photos?.[a.id]||[]).some(photo=>!photo.fileId));
 let history;
 if(hasPending&&!p.pendingRevision){
  const [resolvedHistory]=await Promise.all([
   itemHistory(p.code,p),
   uploadProductPhotos(p,(message,percent)=>onProgress(message,25+0.65*percent))
  ]);
  history=resolvedHistory;
 }else{
  history=await itemHistory(p.code,p);
 }
 const latest=history.at(-1);
 if(p.pendingRevision&&latest?.[0]===p.pendingRevision){await rpc('revision',{id:p.pendingRevision,productId:p.id});p.baseRevision=p.pendingRevision;p.itemHead=p.pendingRevision;p.revisionNumber=history.length;p.newRevision=false;p.pendingRevision=null;p.dirty=false;delete p.remoteUpdate;p.syncedAt=latest[2];p.sheetId=config.sheetId;await db.put('products',p);return;}
 if(!p.itemHead&&!p.baseRevision&&latest){p.itemHead=latest[0];await db.put('products',p);}
 if((latest?.[0]||null)!==(p.itemHead||p.baseRevision||null))throw Error('มีเวอร์ชันใหม่ในชีต กรุณาตรวจประวัติก่อนบันทึก');
 if(!hasPending||p.pendingRevision)await uploadProductPhotos(p,(message,percent)=>onProgress(message,25+0.65*percent));
 p.pendingRevision=p.pendingRevision||uid();await db.put('products',p);
 const photos=Object.fromEntries(ANGLES.map(a=>[a.id,(p.photos?.[a.id]||[]).map(x=>({id:x.id,fileId:x.fileId,name:x.name||'',size:x.size||0}))]));
 const snapCompany=String(p.stockCompany||'').trim().toUpperCase(),snapLocation=String(p.stockLocation||'').trim(),snapStatus=normalizeInventoryStatus(p.stockStatus||'');
 const snapQty=String(p.liveStockQty!==undefined&&p.liveStockQty!==''?p.liveStockQty:(p.stockQty??'')).trim();
 const meta={fields:p.fields||{},dimensions:p.dimensions||{},purpose:p.purpose||''};
 if(snapCompany||snapLocation||snapStatus)meta.stockSnapshot={company:snapCompany,location:snapLocation,status:snapStatus,qty:snapQty};
 requireCompletePhotos({photos,fields:meta.fields});
 onProgress('บันทึกเวอร์ชันลง Google Sheet',92);
 const r=await rpc('revision',{id:p.pendingRevision,productId:p.id,baseRevision:p.itemHead||p.baseRevision||null,meta,photos});
 p.baseRevision=r.id;p.itemHead=r.id;p.revisionNumber=r.number;p.newRevision=false;p.pendingRevision=null;p.dirty=false;delete p.remoteUpdate;p.sheetId=config.sheetId;p.syncedAt=r.at;if(r.stockSnapshot){p.stockSnapshot=r.stockSnapshot;p.stockQty=r.stockSnapshot.qty;}await db.put('products',p);
}
export async function itemHistory(code,scope){return rpc('itemHistory',scope?{code,productId:scope.id||'',stockCompany:scope.stockCompany||'',stockLocation:scope.stockLocation||'',stockStatus:scope.stockStatus||''}:{code});}
export const legacyStock=codes=>rpc('stock',{codes});
export async function stock(code){return rpc('stock',{code});}
export async function validateItems(codes){
 if(!codes.length||codes.length>5000)throw Error('นำเข้าได้ครั้งละไม่เกิน 5,000 Item code');
 return rpc('validateItems',{codes});
}
export async function selectRevision(p,revisionId){assertSheet(p);const r=await rpc('selectRevision',{productId:p.id,revisionId});const history=await itemHistory(p.code,p);applyRevision(p,r.revision,history);p.syncedAt=r.at;await db.put('products',p);return p;}
export function applyRevision(p,rev,history){const meta=rev?JSON.parse(rev[4]||'{}'):{};p.fields=meta.fields||{};p.dimensions=meta.dimensions||{};p.photos=rev?JSON.parse(rev[5]||'{}'):{};p.stockSnapshot=meta.stockSnapshot||null;if(p.stockSnapshot&&!p.stockCompany&&!p.stockLocation&&!p.stockStatus){p.stockCompany=p.stockSnapshot.company||'';p.stockLocation=p.stockSnapshot.location||'';p.stockStatus=normalizeInventoryStatus(p.stockSnapshot.status||'');p.stockQty=p.stockSnapshot.qty??'';}p.baseRevision=rev?.[0]||null;p.itemHead=history.at(-1)?.[0]||null;p.revisionNumber=rev?(meta.revisionNumber||history.findIndex(r=>r[0]===rev[0])+1):0;p.newRevision=false;p.pendingRevision=null;p.dirty=false;delete p.remoteUpdate;p.syncedAt=rev?.[2]||null;p.sheetId=config.sheetId;}
export async function loadProducts(fresh){
 const data=fresh||await snapshot();if(!['imports','products','revisions','selections'].every(k=>Array.isArray(data?.[k])))throw Error('ข้อมูลจากชีตไม่ครบ กรุณารีเฟรชอีกครั้ง');const completed=new Set(data.imports.map(r=>r[0])),rows=data.products.filter(r=>completed.has(r[4])),revisions=data.revisions,selections=data.selections;
 const closedIds=new Set((data.closedJobs||[]).map(row=>row[0]));
 const mapped=rows.map(r=>({id:r[0],closed:closedIds.has(r[0]),code:r[1],name:r[2],purpose:r[3],importId:r[4],sourceSheet:r[5],sourceRow:r[6],createdAt:r[7],stockCompany:String(r[8]||'').trim().toUpperCase(),stockLocation:String(r[9]||'').trim(),stockStatus:normalizeInventoryStatus(r[10]||''),stockQty:r[11]??''}));
 const scopeById=new Map(mapped.map(p=>[p.id,productScopeKey(p)])),historyByScope=new Map(),latest=new Map(),byId=new Map(),selected=new Map(selections.map(r=>[r[0],r]));
 for(const row of revisions){
  const scope=scopeById.get(row[1]);if(!scope)continue;
  if(!historyByScope.has(scope))historyByScope.set(scope,[]);
  historyByScope.get(scope).push(row);latest.set(row[1],row);byId.set(row[0],row);
 }
 return mapped.map(p=>{
  const scope=scopeById.get(p.id),history=historyByScope.get(scope)||[],selection=selected.get(p.id);
  const selectedRev=selection?byId.get(selection[1]):null;
  const validSelected=selectedRev&&scopeById.get(selectedRev[1])===scope?selectedRev:null;
  const ownLatest=latest.get(p.id);
  const validLatest=ownLatest&&scopeById.get(ownLatest[1])===scope?ownLatest:null;
  const revision=validSelected||validLatest||null;
  applyRevision(p,revision,history);
  p.syncedAt=(validSelected?selection[2]:null)||p.syncedAt;p.importSynced=true;return p;
 });
}
export async function photoBlob(fileId,thumbnail=false){
 const r=await rpc('photo',{fileId,thumbnail});
 if(!r)return null;
 return new Blob([Uint8Array.from(atob(r.base64),c=>c.charCodeAt(0))],{type:r.mime});
}
export const workspace=()=>rpc('workspace');
export const changeOption=(kind,value,operation)=>rpc('option',{kind,value,operation});

export function clearSnapshotCache(){snapshotCache=null;}
export async function snapshot(bases=[]){
 const sheet=config?.sheetId,previous=snapshotCache?.sheet===sheet?snapshotCache:null;
 const result=await rpc('snapshot',{compact:true,bases,tags:previous?.tags||{}});
 if(!result.parts)return result;
 const values={...previous?.values,...result.parts};
 snapshotCache={sheet,values,tags:result.tags};
 return {...values,partsChanged:Object.keys(result.parts),at:result.at};
}
export const splitPendingStock=()=>rpc('splitPendingStock');
export const setJobClosed=payload=>rpc('setJobClosed',payload);
export const updateJobLocations=payload=>rpc('updateJobLocations',payload);
export const saveBranding=brand=>rpc('branding',brand);

export const deletePreview=(batchId,batchName)=>rpc('deletePreview',{batchId,batchName});
export async function deleteImport(batchId,confirmName,onProgress=()=>{}){
 let result;
 do{
  result=await rpc('deleteImport',{batchId,batchName:confirmName,confirmName,fileLimit:8});
  if(result.deleted)return result;
  if(!Number.isInteger(result.processed)||!result.total)throw Error('ไม่ได้รับผลการลบไฟล์จาก Google กรุณาลองอีกครั้ง');
  onProgress('ย้ายไฟล์ไปถังขยะ '+result.processed+'/'+result.total+' ไฟล์',85*result.processed/result.total);
 }while(!result.deleted);
}

export async function uploadProductPhotos(p,onProgress=()=>{},concurrency=5){
 assertSheet(p);
 const slots=ANGLES.flatMap(a=>(p.photos?.[a.id]||[]).map(photo=>({a,photo}))),total=slots.length;
 let done=slots.filter(x=>x.photo.fileId).length;
 const pending=slots.filter(x=>!x.photo.fileId);
 if(!pending.length){onProgress('อัปโหลดรูป '+done+'/'+total,total?Math.floor(done/total*100):100);return;}
 if(p.importId&&!p.importSynced){
  const batch=await db.get('imports',p.importId);
  if(batch&&!batch.synced)await syncImport(batch,(await db.all('products')).filter(x=>x.importId===batch.id),message=>onProgress(message,0));
 }
 onProgress('อัปโหลดรูป '+done+'/'+total,total?Math.floor(done/total*100):100);
 const workers=Math.min(Math.max(1,concurrency),pending.length);
 // Prefetch pending assets from IndexedDB concurrently and pre-encode a bounded lookahead window.
 const assetLoads=pending.map(({photo})=>Promise.resolve().then(()=>db.get('assets',photo.id)).then(asset=>({ok:true,asset}),error=>({ok:false,error})));
 let preEncodedTo=0;
 function schedulePreEncode(upTo){
  const end=Math.min(pending.length,upTo);
  while(preEncodedTo<end){
   const idx=preEncodedTo++;
   assetLoads[idx].then(res=>{if(res.ok&&!res.asset?.fileId&&canPreEncode(res.asset?.blob))base64(res.asset.blob).catch(()=>{});});
  }
 }
 schedulePreEncode(workers+2);
 let cursor=0,firstError=null;
 async function runWorker(){
  while(!firstError){
   const idx=cursor++;if(idx>=pending.length)return;
   schedulePreEncode(idx+workers+2);
   const {a,photo}=pending[idx];
   try{
    const loaded=await assetLoads[idx];
    if(!loaded.ok)throw loaded.error;
    const asset=loaded.asset;
    if(!asset?.blob&&!asset?.fileId)throw Error('ไม่พบไฟล์รูปต้นฉบับ กรุณาเลือกรูปใหม่');
    photo.fileId=asset.fileId||await upload(asset.blob,{key:'photo-'+photo.id,kind:'photo',productId:p.id,angle:a.id,name:photo.name||p.code+'.jpg'});
    // Preserve fields and photos edited while the upload was in flight.
    const writes=[db.markPhotoUploaded(p.id,photo.id,photo.fileId)];
    if(asset.fileId!==photo.fileId)writes.push(db.put('assets',{...asset,fileId:photo.fileId}));
    await Promise.all(writes);
    done++;onProgress('อัปโหลดรูป '+done+'/'+total,Math.floor(done/total*100));
   }catch(e){
    if(!firstError)firstError=e;
    return;
   }
  }
 }
 await Promise.all(Array.from({length:workers},()=>runWorker()));
 if(firstError)throw firstError;
}
