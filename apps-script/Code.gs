// PIM Photo Studio. Execute as owner; link-access deployment is a shared workspace.
// Built-in Apps Script services only; no API key, Client ID, or Advanced Services.
const PIM_SCHEMA = {
  PIM_ClosedJobs:['Product ID','Closed At'],
  PIM_Deletions:['Import ID','Deleted At','File Name','Plan JSON','Status'],
  PIM_Branding:['Key','Value'],
  PIM_Options:['Kind','Value','Active'],
  PIM_Products:['id','Item Code','Product Name','Purpose','Import ID','Source Sheet','Source Row','Created At','Stock Company','Stock Location','Inventory Status','Stock Qty'],
  PIM_Revisions:['id','Product ID','Updated At','Complete','Metadata JSON','Photos JSON'],
  PIM_Imports:['id','File Name','Created At','Drive File ID','Source Sheets','Products'],
  PIM_Source:['id','Part','Source Metadata JSON'],
  PIM_Selections:['Product ID','Revision ID','Saved At'],
  PIM_Files:['key','Drive File ID','Kind','Product ID','Angle','Size','MIME']
};
const PIM_ANGLES = ['top','under','left','right','inner','outer','delivery','components'];
const PIM_STATUS_MAP = {GOOD:'Good',DAMAGE:'Damage',INCOMPLETE:'Incomplete',DISPOSAL:'Disposal',QC:'QC',HOLD:'Hold',BORROW:'Borrow'};
function normStatus_(v){
  const s=String(v||'').normalize('NFKC').trim().replace(/\s+/g,' ');
  return s?(PIM_STATUS_MAP[s.toUpperCase()]||s):'';
}
function stockSlotKey_(company,location,status){
  return [String(company||'').trim().toUpperCase(),itemKey_(location),itemKey_(status)].join('|');
}
function productScopeKey_(product){
  return itemKey_(product?.[1])+'|'+stockSlotKey_(product?.[8],product?.[9],product?.[10]);
}
function uuid_(){
  return typeof Utilities!=='undefined'&&Utilities.getUuid?Utilities.getUuid():'pim-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10);
}
function doGet(e) {
  if(e && e.parameter.bridge==='1')return bridge_(e.parameter.channel);

  return HtmlService.createHtmlOutputFromFile('Index').setTitle('PIM Photo Studio')
    .addMetaTag('viewport','width=device-width, initial-scale=1');
}
// Only this RPC entrypoint is public. Deployment controls access; all callers share the fixed PIM workspace.
function pimCall(request) {
  // The public app may access only the owner's configured workspace. Never trust a client-supplied sheet ID.
  const sheetId=String(PropertiesService.getScriptProperties().getProperty('PIM_SHEET_ID')||'').trim();
  if(!/^[\w-]{15,}$/.test(sheetId))throw Error('ผู้ดูแลต้องตั้งค่า PIM_SHEET_ID ก่อนเปิดใช้งาน');
  if(!request || typeof request!=='object' || Array.isArray(request))throw Error('คำขอไม่ถูกต้อง');
  if(request.sheetId && request.sheetId!==sheetId)throw Error('แอปนี้ใช้งานได้เฉพาะชีต PIM ที่กำหนดไว้');
  request={...request,sheetId};
  const allowed=['hello','read','upload','sourceRows','sourceMeta','products','finishImport','revision','photo','syncData','stock','validateItems','selectRevision','itemHistory','workspace','option','snapshot','branding','deletePreview','deleteImport','splitPendingStock','updateJobLocations','setJobClosed'];
  if (!allowed.includes(request.action)) throw Error('ไม่รองรับคำสั่งนี้');
  const readOnly=['hello','read','stock','validateItems','itemHistory','photo','snapshot','workspace'].includes(request.action);
  const managedLock=request.action==='upload';
  const lock=(readOnly||managedLock)?null:LockService.getScriptLock();
  if (lock&&!lock.tryLock(30000)) throw Error('มีงานบันทึกอยู่ กรุณาลองใหม่');
  try {
    PIM_TABLE_CACHE={};
    const ss=SpreadsheetApp.openById(request.sheetId), p=request.payload || {};
    if (request.action==='hello') return {title:ss.getName(),sheetId:ss.getId()};
    if (request.action==='read') return table_(ss,p.name);
    if (request.action==='workspace') return workspace_(ss);
    if (request.action==='snapshot' && p.compact) return listSnapshot_(ss,p);
    if (request.action==='snapshot') return snapshot_(ss);
    if (request.action==='stock') return stock_(ss,p.code,Array.isArray(p.codes)?new Set(p.codes.map(itemKey_)):null);
    if (request.action==='validateItems') return validateItems_(ss,p.codes);
    if (request.action==='itemHistory') return itemHistory_(ss,p);
    if (request.action==='photo') return photo_(ss,p.fileId,p.thumbnail===true);
    if(request.action==='deletePreview')return deletePreview_(ss,p);
    if (request.action==='upload') return upload_(ss,p);
    ensureSchema_(ss);
    if(request.action!=='deleteImport')assertActiveImport_(ss,request.action,p);
    if(p.productId&&['revision','selectRevision'].includes(request.action)&&table_(ss,'PIM_ClosedJobs').some(r=>r[0]===p.productId))throw Error('งาน Location นี้ปิดแล้ว กรุณากลับรายการสินค้าแล้วรีเฟรช');
    switch(request.action) {
      case 'deleteImport':return deleteImport_(ss,p);
      case 'setJobClosed':return setJobClosed_(ss,p);
      case 'splitPendingStock': return splitPendingStock_(ss);
      case 'updateJobLocations': return updateJobLocations_(ss,p);
      case 'branding': return saveBranding_(ss,p);
      case 'option': return option_(ss,p);
      case 'selectRevision': return selectRevision_(ss,p);
      case 'syncData': return syncData_(ss,p);
      case 'upload': return upload_(ss,p);
      case 'sourceRows': return sourceRows_(ss,p);
      case 'sourceMeta':
        id_(p.batchId); if (!Number.isInteger(p.part)||p.part<1||typeof p.text!=='string'||p.text.length>40000) throw Error('ข้อมูลต้นฉบับไม่ถูกต้อง');
        if (!table_(ss,'PIM_Source').some(r=>r[0]===p.batchId&&Number(r[1])===p.part)) append_(ss,'PIM_Source',[[p.batchId,p.part,p.text]]);
        return true;
      case 'products': return products_(ss,p.rows);
      case 'finishImport':
        if (!Array.isArray(p.row)||p.row.length!==6) throw Error('ข้อมูลนำเข้าไม่ถูกต้อง');
        id_(p.row[0]);
        if (!table_(ss,'PIM_Files').some(r=>r[0]==='import-'+p.row[0]&&r[1]===p.row[3])) throw Error('ยังไม่ได้บันทึกไฟล์ต้นฉบับ');
        if (!table_(ss,'PIM_Imports').some(r=>r[0]===p.row[0])) append_(ss,'PIM_Imports',[p.row]);
        return true;
      case 'revision': return revision_(ss,p);
    }
  } finally { if(lock)lock.releaseLock();PIM_TABLE_CACHE={}; }
}
function id_(value) {
  if (typeof value!=='string'||!/^[-\w]{1,120}$/.test(value)) throw Error('รหัสไม่ถูกต้อง');
  return value;
}
function header_(sheet,name,allowMigrate) {
  const expected=PIM_SCHEMA[name];
  if (!expected) throw Error('ไม่รองรับตารางนี้');
  if (!sheet.getLastRow()) return;
  const lastCol=typeof sheet.getLastColumn==='function'?Math.max(1,sheet.getLastColumn()):expected.length;
  const current=sheet.getRange(1,1,1,Math.min(lastCol,expected.length)).getDisplayValues()[0];
  validateHeader_(sheet,name,current,allowMigrate);
}
function validateHeader_(sheet,name,current,allowMigrate){
  const expected=PIM_SCHEMA[name];
  while(current.length&&!current[current.length-1])current.pop();
  if (current.join('|')===expected.join('|')) return;
  if (name==='PIM_Products'&&current.join('|')===expected.slice(0,8).join('|')) {
    if (allowMigrate) {
      grow_(sheet,Math.max(sheet.getLastRow(),1),expected.length);
      sheet.getRange(1,9,1,expected.length-8).setValues([expected.slice(8)]);
      delete PIM_TABLE_CACHE[name];
    }
    return;
  }
  throw Error('โครงสร้างแท็บ '+name+' ต่างจากแอป กรุณาใช้ชีตใหม่');
}
function schema_(ss) {
  Object.keys(PIM_SCHEMA).forEach(name=>{
    const s=ss.getSheetByName(name)||ss.insertSheet(name);header_(s,name,true);
    if (!s.getLastRow()) {s.getRange(1,1,1,PIM_SCHEMA[name].length).setValues([PIM_SCHEMA[name]]);s.setFrozenRows(1);}
  });
}
let PIM_TABLE_CACHE={};
function table_(ss,name) {
  if(PIM_TABLE_CACHE[name])return PIM_TABLE_CACHE[name];
  if (!PIM_SCHEMA[name]) throw Error('ไม่รองรับตารางนี้');
  const s=ss.getSheetByName(name);if(!s)return [];
  const count=s.getLastRow();if(!count)return [];
  const expectedLen=PIM_SCHEMA[name].length;
  const cols=typeof s.getLastColumn==='function'?Math.min(Math.max(1,s.getLastColumn()),expectedLen):expectedLen;
  const values=s.getRange(1,1,count,cols).getDisplayValues();
  validateHeader_(s,name,values.shift(),false);
  const rows=values.filter(r=>r[0]);
  return PIM_TABLE_CACHE[name]=cols===expectedLen?rows:rows.map(r=>[...r,...Array(expectedLen-cols).fill('')]);
}
function raw_(v) {
  // Apostrophe prevents SpreadsheetApp from evaluating imported Excel formulas.
  // getDisplayValues returns the exact original displayed text.
  if(v===null||v===undefined)return '';
  if(v instanceof Date)return v;
  if(typeof v==='string')return v.length?'\''+v:'';
  if(typeof v==='number'||typeof v==='boolean')return v;
  throw Error('ข้อมูลเซลล์ต้องเป็นข้อความ ตัวเลข หรือค่าจริง/เท็จ');
}
function grow_(s,rows,cols) {
  if(rows>s.getMaxRows())s.insertRowsAfter(s.getMaxRows(),rows-s.getMaxRows());
  if(cols>s.getMaxColumns())s.insertColumnsAfter(s.getMaxColumns(),cols-s.getMaxColumns());
}
function append_(ss,name,rows) {
  if(!rows.length)return;
  delete PIM_TABLE_CACHE[name];
  const s=ss.getSheetByName(name),n=PIM_SCHEMA[name].length;
  if(rows.some(r=>r.length!==n))throw Error('จำนวนคอลัมน์ไม่ถูกต้อง');
  const lastRow=s.getLastRow();
  grow_(s,lastRow+rows.length,n);
  s.getRange(lastRow+1,1,rows.length,n).setValues(rows.map(r=>r.map(raw_)));
}
function scriptCache_() {
  try { return typeof CacheService!=='undefined'&&CacheService.getScriptCache?CacheService.getScriptCache():null; } catch { return null; }
}
function sheetId_(ss) {
  try { return ss&&typeof ss.getId==='function'?String(ss.getId()||''):''; } catch { return ''; }
}
function cacheKey_(prefix,text) {
  const raw=String(prefix||'')+String(text||'');
  try {
    if (typeof Utilities!=='undefined'&&Utilities.computeDigest&&Utilities.DigestAlgorithm?.MD5&&Utilities.base64EncodeWebSafe) {
      return String(prefix||'')+Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5,raw));
    }
  } catch {}
  return raw.replace(/[^\w:-]/g,'_').slice(0,180);
}
function cacheGetAll_(cache,keys) {
  const out={};
  if (!cache||!keys.length) return out;
  try {
    if (typeof cache.getAll==='function') {
      const res=cache.getAll(keys);
      return res&&typeof res==='object'?res:{};
    }
    for (const k of keys) {
      const v=cache.get(k);
      if (v!==null&&v!==undefined) out[k]=v;
    }
  } catch {}
  return out;
}
function cacheRemoveKeys_(cache,keys) {
  if (!cache||!keys.length) return;
  try {
    if (typeof cache.removeAll==='function') { cache.removeAll(keys); return; }
    for (const k of keys) {
      if (typeof cache.remove==='function') cache.remove(k);
      else cache.put(k,'',1);
    }
  } catch {}
}
function clearUploadStateCache_(ss,names) {
  const ssId=sheetId_(ss),cache=ssId?scriptCache_():null;
  if (!cache) return;
  const keys=[];
  for (const name of names) {
    if (name==='deletions') keys.push('pim-del-ids:'+ssId);
    if (name==='closed') keys.push('pim-closed-ids:'+ssId);
  }
  cacheRemoveKeys_(cache,keys);
}
function clearProductUploadCache_(ss,productIds) {
  const ssId=sheetId_(ss),cache=ssId?scriptCache_():null;
  if (!cache||!productIds||!productIds.length) return;
  const keys=[];
  for (const pid of new Set(productIds.filter(Boolean))) {
    keys.push(cacheKey_('pim-pmeta:'+ssId+':',pid),cacheKey_('pim-pdir:'+ssId+':',pid));
    for (const angle of PIM_ANGLES) keys.push(cacheKey_('pim-leaf:'+ssId+':',pid+':'+angle));
  }
  cacheRemoveKeys_(cache,keys);
}
function clearFileKeyCache_(ss,fileKeys) {
  const ssId=sheetId_(ss),cache=ssId?scriptCache_():null;
  if (!cache||!fileKeys||!fileKeys.length) return;
  cacheRemoveKeys_(cache,[...new Set(fileKeys.filter(Boolean))].map(k=>cacheKey_('pim-fkey:'+ssId+':',k)));
}
function cacheFileKey_(ss,key,row) {
  const ssId=sheetId_(ss),cache=ssId?scriptCache_():null;
  if (!cache||!key||!row) return;
  try { cache.put(cacheKey_('pim-fkey:'+ssId+':',key),JSON.stringify([row[0],row[1],row[2],row[3]||'',row[4]||'']),21600); } catch {}
}
function findSheetRowByColA_(ss,name,key) {
  if (!key) return null;
  if (PIM_TABLE_CACHE[name]) return PIM_TABLE_CACHE[name].find(r=>r[0]===key)||null;
  const s=ss&&typeof ss.getSheetByName==='function'?ss.getSheetByName(name):null;
  if (s&&typeof s.getLastRow==='function'&&typeof s.getRange==='function') {
    const lastRow=s.getLastRow();
    const colRange=s.getRange(lastRow<2?1:2,1,Math.max(1,lastRow-1),1);
    if (colRange&&typeof colRange.createTextFinder==='function') {
      if (lastRow<2) return null;
      const hit=colRange.createTextFinder(String(key)).matchEntireCell(true).matchCase(true).useRegularExpression(false).findNext();
      if (!hit) return null;
      const expectedLen=PIM_SCHEMA[name].length;
      const cols=typeof s.getLastColumn==='function'?Math.min(Math.max(1,s.getLastColumn()),expectedLen):expectedLen;
      const row=s.getRange(hit.getRow(),1,1,cols).getDisplayValues()[0];
      return cols===expectedLen?row:[...row,...Array(expectedLen-cols).fill('')];
    }
  }
  return table_(ss,name).find(r=>r[0]===key)||null;
}
function deletedImportIds_(ss,prefetched) {
  if (PIM_TABLE_CACHE.PIM_Deletions) return new Set(PIM_TABLE_CACHE.PIM_Deletions.map(r=>r[0]));
  const ssId=sheetId_(ss),cache=ssId?scriptCache_():null,key=ssId?'pim-del-ids:'+ssId:'';
  if (cache&&key) {
    try {
      const raw=prefetched?prefetched[key]:cache.get(key);
      if (raw) {
        const parsed=JSON.parse(raw);
        if (Array.isArray(parsed)) return new Set(parsed);
      }
    } catch {}
  }
  const ids=table_(ss,'PIM_Deletions').map(r=>r[0]);
  if (cache&&key) {
    try {
      const json=JSON.stringify(ids);
      if (json.length<90000) cache.put(key,json,60);
    } catch {}
  }
  return new Set(ids);
}
function closedJobIds_(ss,prefetched) {
  if (PIM_TABLE_CACHE.PIM_ClosedJobs) return new Set(PIM_TABLE_CACHE.PIM_ClosedJobs.map(r=>r[0]));
  const ssId=sheetId_(ss),cache=ssId?scriptCache_():null,key=ssId?'pim-closed-ids:'+ssId:'';
  if (cache&&key) {
    try {
      const raw=prefetched?prefetched[key]:cache.get(key);
      if (raw) {
        const parsed=JSON.parse(raw);
        if (Array.isArray(parsed)) return new Set(parsed);
      }
    } catch {}
  }
  const ids=table_(ss,'PIM_ClosedJobs').map(r=>r[0]);
  if (cache&&key) {
    try {
      const json=JSON.stringify(ids);
      if (json.length<90000) cache.put(key,json,60);
    } catch {}
  }
  return new Set(ids);
}
function productFolderName_(product,productId) {
  const scopeParts=[product[1],product[8],product[9],product[10]].map(v=>String(v||'').trim()).filter(Boolean);
  return (scopeParts.join(' - ')+' - '+productId).replace(/[\/\\\x00-\x1f]/g,'_').slice(0,180);
}
function productUploadMeta_(ss,productId,prefetched) {
  const ssId=sheetId_(ss),cache=ssId?scriptCache_():null,key=ssId?cacheKey_('pim-pmeta:'+ssId+':',productId):'';
  if (cache&&key) {
    try {
      const raw=prefetched?prefetched[key]:cache.get(key);
      if (raw) {
        const parsed=JSON.parse(raw);
        if (parsed&&typeof parsed.folderName==='string') return parsed;
      }
    } catch {}
  }
  const product=findSheetRowByColA_(ss,'PIM_Products',productId);
  if (!product) return null;
  const meta={importId:String(product[4]||''),folderName:productFolderName_(product,productId)};
  if (cache&&key) { try { cache.put(key,JSON.stringify(meta),600); } catch {} }
  return meta;
}
function cachedFileByKey_(ss,key,prefetched) {
  const ssId=sheetId_(ss),cache=ssId?scriptCache_():null,ckey=ssId?cacheKey_('pim-fkey:'+ssId+':',key):'';
  if (cache&&ckey) {
    try {
      const raw=prefetched?prefetched[ckey]:cache.get(ckey);
      if (raw) {
        const parsed=JSON.parse(raw);
        if (Array.isArray(parsed)&&parsed.length>=5&&parsed[0]===key) return parsed;
      }
    } catch {}
  }
  return null;
}
function ensureSchema_(ss,prefetched) {
  const ssId=sheetId_(ss),cache=ssId?scriptCache_():null,key=ssId?'pim-schema-v3:'+ssId:'';
  if (cache&&key) {
    try {
      const hit=prefetched?prefetched[key]:cache.get(key);
      if (hit==='ok'&&ss.getSheetByName('PIM_Products')&&ss.getSheetByName('PIM_ClosedJobs')) return;
    } catch {}
  }
  schema_(ss);
  if (cache&&key) { try { cache.put(key,'ok',600); } catch {} }
}
function root_(ss) {
  const props=PropertiesService.getUserProperties(),key='pim-root-'+ss.getId(),id=props.getProperty(key);
  if(id) {const f=DriveApp.getFolderById(id);if(!f.isTrashed())return f;}
  const f=DriveApp.createFolder('PIM Photo Studio - '+ss.getName());props.setProperty(key,f.getId());return f;
}
function folderWithMeta_(parent,name,useLock) {
  const cache=scriptCache_(),key=cache?cacheKey_('pim-dir:'+(typeof parent.getId==='function'?parent.getId():'')+':',name):'';
  if (cache&&key) {
    try {
      const cachedId=cache.get(key);
      if (cachedId) {
        const cached=DriveApp.getFolderById(cachedId);
        if (cached&&!cached.isTrashed()) return {folder:cached,created:false};
      }
    } catch {}
  }
  const found=parent.getFoldersByName(name);
  if (found.hasNext()) {
    const f=found.next();
    if (cache&&key&&typeof f.getId==='function') { try { cache.put(key,f.getId(),21600); } catch {} }
    return {folder:f,created:false};
  }
  let f,created=false;
  if (useLock&&typeof LockService!=='undefined'&&LockService.getScriptLock) {
    const lock=LockService.getScriptLock();
    if (!lock.tryLock(15000)) throw Error('มีงานบันทึกอยู่ กรุณาลองใหม่');
    try {
      const retry=parent.getFoldersByName(name);
      if (retry.hasNext()) f=retry.next();
      else { f=parent.createFolder(name); created=true; }
    } finally {
      lock.releaseLock();
    }
  } else {
    f=parent.createFolder(name);
    created=true;
  }
  if (cache&&key&&typeof f.getId==='function') { try { cache.put(key,f.getId(),21600); } catch {} }
  return {folder:f,created};
}
function folder_(parent,name,useLock) {
  return folderWithMeta_(parent,name,useLock).folder;
}
function resolveUploadFolder_(ss,p,pmeta,prefetched) {
  const ssId=sheetId_(ss),cache=ssId?scriptCache_():null;
  if (p.kind==='photo') {
    const pdirKey=ssId?cacheKey_('pim-pdir:'+ssId+':',p.productId):'';
    const leafKey=ssId?cacheKey_('pim-leaf:'+ssId+':',p.productId+':'+p.angle):'';
    if (cache&&leafKey) {
      try {
        const rawLeaf=prefetched?prefetched[leafKey]:cache.get(leafKey);
        if (rawLeaf) {
          const parsed=JSON.parse(rawLeaf);
          if (parsed&&parsed.id&&parsed.folderName===pmeta.folderName) {
            const cached=DriveApp.getFolderById(parsed.id);
            if (cached&&!cached.isTrashed()) return {folder:cached,created:false};
          }
        }
      } catch {}
    }
    let prodDir=null;
    if (cache&&pdirKey) {
      try {
        const rawDir=prefetched?prefetched[pdirKey]:cache.get(pdirKey);
        if (rawDir) {
          const parsed=JSON.parse(rawDir);
          if (parsed&&parsed.id&&parsed.folderName===pmeta.folderName) {
            const cached=DriveApp.getFolderById(parsed.id);
            if (cached&&!cached.isTrashed()) prodDir=cached;
          }
        }
      } catch {}
    }
    if (!prodDir) {
      prodDir=folder_(root_(ss),pmeta.folderName,true);
      if (cache&&pdirKey&&typeof prodDir.getId==='function') {
        try { cache.put(pdirKey,JSON.stringify({id:prodDir.getId(),folderName:pmeta.folderName}),21600); } catch {}
      }
    }
    const leaf=folderWithMeta_(prodDir,p.angle,true);
    if (cache&&leafKey&&typeof leaf.folder.getId==='function') {
      try { cache.put(leafKey,JSON.stringify({id:leaf.folder.getId(),folderName:pmeta.folderName}),21600); } catch {}
    }
    return leaf;
  }
  const importsKey=ssId?'pim-imports-dir:'+ssId:'';
  if (cache&&importsKey) {
    try {
      const cachedId=prefetched?prefetched[importsKey]:cache.get(importsKey);
      if (cachedId) {
        const cached=DriveApp.getFolderById(cachedId);
        if (cached&&!cached.isTrashed()) return {folder:cached,created:false};
      }
    } catch {}
  }
  const imports=folderWithMeta_(root_(ss),'Imports',true);
  if (cache&&importsKey&&typeof imports.folder.getId==='function') {
    try { cache.put(importsKey,imports.folder.getId(),21600); } catch {}
  }
  return imports;
}
function upload_(ss,p) {
  id_(p.key);
  if(!['photo','import'].includes(p.kind))throw Error('ชนิดไฟล์ไม่ถูกต้อง');
  const max=(p.kind==='photo'?20:25)*1024*1024;
  if(typeof p.base64!=='string'||p.base64.length>Math.ceil(max/3)*4||!/^[A-Za-z0-9+/]*={0,2}$/.test(p.base64))throw Error('ไฟล์ใหญ่เกินกำหนดหรือไม่ถูกต้อง');
  const bytes=Utilities.base64Decode(p.base64);if(!bytes.length||bytes.length>max)throw Error('ขนาดไฟล์ไม่ถูกต้อง');
  if(p.kind==='photo') {
    id_(p.productId);
    if(!PIM_ANGLES.includes(p.angle)||!['image/jpeg','image/png','image/webp'].includes(p.mime))throw Error('มุมภาพหรือชนิดรูปไม่ถูกต้อง');
    const b=bytes.slice(0,12).map(x=>x&255);
    const valid=p.mime==='image/jpeg'?b[0]===255&&b[1]===216:p.mime==='image/png'?b.slice(0,8).join(',')==='137,80,78,71,13,10,26,10':String.fromCharCode.apply(null,b.slice(0,4))==='RIFF'&&String.fromCharCode.apply(null,b.slice(8,12))==='WEBP';
    if(!valid)throw Error('เนื้อหาไฟล์ไม่ตรงกับชนิดรูป');
  } else {
    if(!/\.(xlsx|xls|csv)$/i.test(p.name||''))throw Error('รองรับไฟล์ Excel/CSV เท่านั้น');
  }
  const ssId=sheetId_(ss),cache=ssId?scriptCache_():null;
  const delKey=ssId?'pim-del-ids:'+ssId:'',closedKey=ssId?'pim-closed-ids:'+ssId:'';
  const fkeyKey=ssId?cacheKey_('pim-fkey:'+ssId+':',p.key):'';
  const schemaKey=ssId?'pim-schema-v3:'+ssId:'';
  const preKeys=cache?[delKey,fkeyKey,...(p.kind==='photo'?[closedKey,cacheKey_('pim-pmeta:'+ssId+':',p.productId),cacheKey_('pim-pdir:'+ssId+':',p.productId),cacheKey_('pim-leaf:'+ssId+':',p.productId+':'+p.angle)]:['pim-imports-dir:'+ssId])].filter(Boolean):[];
  const prefetched=cache?cacheGetAll_(cache,preKeys):null;
  const deleted=deletedImportIds_(ss,prefetched);
  let pmeta=null;
  if(p.kind==='photo') {
    pmeta=productUploadMeta_(ss,p.productId,prefetched);
    if(!pmeta)throw Error('ไม่พบสินค้าในชีต');
    if(deleted.size&&pmeta.importId&&deleted.has(pmeta.importId))throw Error('ไฟล์นำเข้านี้ถูกลบแล้ว กรุณารีเฟรชข้อมูล');
    if(closedJobIds_(ss,prefetched).has(p.productId))throw Error('งาน Location นี้ปิดแล้ว กรุณากลับรายการสินค้าแล้วรีเฟรช');
  } else {
    const importId=String(p.key||'').replace(/^import-/,'');
    if(deleted.size&&importId&&deleted.has(importId))throw Error('ไฟล์นำเข้านี้ถูกลบแล้ว กรุณารีเฟรชข้อมูล');
  }
  const quickPrev=cachedFileByKey_(ss,p.key,prefetched)||findSheetRowByColA_(ss,'PIM_Files',p.key);
  if(quickPrev) {
    if(quickPrev[2]!==p.kind||quickPrev[3]!==(p.productId||'')||quickPrev[4]!==(p.angle||''))throw Error('รหัสไฟล์ซ้ำ');
    cacheFileKey_(ss,p.key,quickPrev);
    return quickPrev[1];
  }
  const resolvedFolder=resolveUploadFolder_(ss,p,pmeta,prefetched);
  const parent=resolvedFolder.folder;
  const name=p.key+'__'+String(p.name||'file').replace(/[\/\\\x00-\x1f]/g,'_').slice(0,180);
  // Deterministic name also recovers an upload if the previous response was lost.
  let createdNew,file;
  if(resolvedFolder.created) {
    createdNew=true;
    file=parent.createFile(Utilities.newBlob(bytes,p.mime||'application/octet-stream',name));
  } else {
    const found=parent.getFilesByName(name);
    createdNew=!found.hasNext();
    file=createdNew?parent.createFile(Utilities.newBlob(bytes,p.mime||'application/octet-stream',name)):found.next();
  }
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(30000)){
    if(createdNew){try{file.setTrashed(true);}catch{}}
    throw Error('มีงานบันทึกอยู่ กรุณาลองใหม่');
  }
  try {
    PIM_TABLE_CACHE={};
    const postKeys=cache?[schemaKey,delKey,fkeyKey,...(p.productId?[closedKey]:[])].filter(Boolean):[];
    const postCache=cache?cacheGetAll_(cache,postKeys):null;
    ensureSchema_(ss,postCache);
    const freshDeleted=deletedImportIds_(ss,postCache);
    const importId=p.kind==='photo'?pmeta.importId:String(p.key||'').replace(/^import-/,'');
    if(freshDeleted.size&&importId&&freshDeleted.has(importId))throw Error('ไฟล์นำเข้านี้ถูกลบแล้ว กรุณารีเฟรชข้อมูล');
    if(p.productId&&closedJobIds_(ss,postCache).has(p.productId))throw Error('งาน Location นี้ปิดแล้ว กรุณากลับรายการสินค้าแล้วรีเฟรช');
    const previous=cachedFileByKey_(ss,p.key,postCache)||findSheetRowByColA_(ss,'PIM_Files',p.key);
    if(previous) {
      if(previous[2]!==p.kind||previous[3]!==(p.productId||'')||previous[4]!==(p.angle||''))throw Error('รหัสไฟล์ซ้ำ');
      if(createdNew&&file.getId()!==previous[1]){try{file.setTrashed(true);}catch{}}
      cacheFileKey_(ss,p.key,previous);
      return previous[1];
    }
    const row=[p.key,file.getId(),p.kind,p.productId||'',p.angle||'',bytes.length,p.mime||'application/octet-stream'];
    append_(ss,'PIM_Files',[row]);
    cacheFileKey_(ss,p.key,row);
    return file.getId();
  } catch(e) {
    if(createdNew){try{file.setTrashed(true);}catch{}}
    throw e;
  } finally {
    lock.releaseLock();
    PIM_TABLE_CACHE={};
  }
}
function sourceRows_(ss,p) { id_(p.batchId); return true; }
function products_(ss,rows) {
  if(!Array.isArray(rows)||rows.length>250)throw Error('จำนวนสินค้าเกินกำหนด');
  const existing=new Set(table_(ss,'PIM_Products').map(r=>r[0])),added=[];
  for(const r of rows) {
    if(!Array.isArray(r)||(r.length!==8&&r.length!==12))throw Error('ข้อมูลสินค้าไม่ถูกต้อง');
    id_(r[0]);id_(r[4]);
    if(!existing.has(r[0])){
      const normalized=r.length===12?[...r.slice(0,8),String(r[8]||'').trim().toUpperCase(),String(r[9]||'').trim(),normStatus_(r[10]),r[11]===undefined||r[11]===null?'':String(r[11]).trim()]:[...r,'','','',''];
      added.push(normalized);existing.add(r[0]);
    }
  }
  append_(ss,'PIM_Products',added);return true;
}
function exemptRequiredAngles_(photos,fields) {
 const marked=Array.isArray(fields?.notApplicableAngles)?fields.notApplicableAngles:[];
 return PIM_ANGLES.slice(0,7).filter(id=>!photos[id]?.length&&marked.includes(id));
}
function revision_(ss,p) {
  id_(p.id);id_(p.productId);
  const product=table_(ss,'PIM_Products').find(r=>r[0]===p.productId);
  if(!product||!table_(ss,'PIM_Imports').some(r=>r[0]===product[4]))throw Error('กรุณาบันทึกไฟล์นำเข้าให้เสร็จก่อน');
  const rows=productHistory_(ss,product),last=rows[rows.length-1];
  if(last&&last[0]===p.id){selectRevision_(ss,{productId:p.productId,revisionId:last[0]});return {id:last[0],at:last[2],number:rows.length};}
  if((last?last[0]:null)!==(p.baseRevision||null))throw Error('มีเวอร์ชันใหม่ในชีต กรุณาตรวจประวัติก่อนบันทึก');
  const files=table_(ss,'PIM_Files'),seen=new Set(),scope=productScopeKey_(product),same=new Set(table_(ss,'PIM_Products').filter(r=>productScopeKey_(r)===scope).map(r=>r[0]));
  const photos=p.photos||{};
  if(Object.keys(photos).some(k=>!PIM_ANGLES.includes(k)))throw Error('มุมภาพไม่ถูกต้อง');
  for(const angle of PIM_ANGLES) {
    const group=photos[angle]||[];if(!Array.isArray(group)||group.length>5)throw Error('มุมละไม่เกิน 5 รูป');
    for(const photo of group) {
      if(seen.has(photo.fileId)||!files.some(r=>r[1]===photo.fileId&&r[2]==='photo'&&same.has(r[3])&&r[4]===angle))throw Error('ไฟล์ภาพไม่ตรงกับสินค้าและมุม');
      seen.add(photo.fileId);
    }
  }
  if(!String(p.meta?.fields?.photographer||'').trim())throw Error('กรุณาระบุชื่อผู้ถ่าย');
  const exempt=exemptRequiredAngles_(photos,p.meta?.fields);
  const at=new Date().toISOString(),complete=PIM_ANGLES.slice(0,7).every(a=>photos[a]?.length||exempt.includes(a));
  const snapCompany=String(product[8]||p.meta?.stockSnapshot?.company||'').trim().toUpperCase();
  const snapLocation=String(product[9]||p.meta?.stockSnapshot?.location||'').trim();
  const snapStatus=normStatus_(product[10]||p.meta?.stockSnapshot?.status||'');
  const snapQty=String(p.meta?.stockSnapshot?.qty!==undefined&&p.meta?.stockSnapshot?.qty!==''?p.meta.stockSnapshot.qty:(product[11]??'')).trim();
  const metaObj={...p.meta,revisionNumber:rows.length+1};
  if(snapCompany||snapLocation||snapStatus)metaObj.stockSnapshot={company:snapCompany,location:snapLocation,status:snapStatus,qty:snapQty,capturedAt:at};
  const meta=JSON.stringify(metaObj),manifest=JSON.stringify(photos);if(meta.length>40000||manifest.length>40000)throw Error('รายละเอียดมีขนาดใหญ่เกินไป');
  append_(ss,'PIM_Revisions',[[p.id,p.productId,at,complete,meta,manifest]]);
  selectRevision_(ss,{productId:p.productId,revisionId:p.id});
  SpreadsheetApp.flush();return {id:p.id,at,number:rows.length+1,stockSnapshot:metaObj.stockSnapshot||null};
}
function photo_(ss,fileId,thumbnail) {
  const row=table_(ss,'PIM_Files').find(r=>r[1]===fileId&&r[2]==='photo');
  if(!row)throw Error('ไม่พบรูปของแอปนี้');
  const file=DriveApp.getFileById(fileId);
  const blob=thumbnail?file.getThumbnail():file.getBlob();
  if(!blob)return null;
  return {thumbnail:!!thumbnail,mime:blob.getContentType(),base64:Utilities.base64Encode(blob.getBytes())};
}

// Data is the human-readable working table. PIM_* retain revision/audit records.
const DATA_BASE=['วันที่','ชื่อผู้ขอ','แผนก','ลำดับที่','รหัสสินค้า','ชื่อสินค้า','วัตถุประสงค์','Full View (ภาพรวมของสินค้า)','Front View (ด้านหน้า)','Side View (ด้านข้างซ้าย-ขวา)','Back View (ด้านหลัง)','Special Picture'];
const DATA_ANGLE_NAMES=['Top view','Under view','Left side','Right side','Physical Product (Inner)','Original Package (Outer)','Delivery Package','All Component'];
const DATA_FIELDS={photographer:'ชื่อผู้ถ่าย',company:'Company',brand:'Brand',group:'Item Group',size:'Size',color:'Color',style:'Style',po:'Purchase Order (PO NO.)',lot:'Ref. Lot No.',uom:'UOM',remark:'Remark'};
function normData_(v){return String(v||'').toLowerCase().replace(/[\s_\-().:*]/g,'');}
function dataKey_(v){
 const s=normData_(v);
 if(/itemcode|รหัสสินค้า|^sku$/.test(s))return 'รหัสสินค้า';
 if(/productname|ชื่อสินค้า|^description$/.test(s))return 'ชื่อสินค้า';
 if(/purpose|วัตถุประสงค์/.test(s))return 'วัตถุประสงค์';
 if(/ลำดับที่|^no$/.test(s))return 'ลำดับที่';
 if(/ชื่อผู้ขอ|^requester$/.test(s))return 'ชื่อผู้ขอ';
 if(/แผนก|department/.test(s))return 'แผนก';
 if(/^(date|วันที่|requestdate)$/.test(s))return 'วันที่';
 for(const h of DATA_BASE.slice(7))if(s.startsWith(normData_(h).split('(')[0])||s.startsWith(normData_(h.split(' (')[0])))return h;
 return String(v||'').trim();
}
function sourceData_(ss,product,cache){
 const batchId=product[4];
 if(!cache[batchId]) {
  const parts=table_(ss,'PIM_Source').filter(r=>r[0]===batchId).sort((a,b)=>Number(a[1])-Number(b[1]));
  cache[batchId]=parts.length?JSON.parse(parts.map(r=>r[2]).join('')):{sheets:[]};
 }
 const sheet=(cache[batchId].sheets||[]).find(s=>s.name===product[5]);if(!sheet)return {};
 const rows={};for(const c of sheet.cells||[]){const m=c.address.match(/^([A-Z]+)(\d+)$/);if(!m)continue;let col=0;for(const ch of m[1])col=col*26+ch.charCodeAt(0)-64;if(!rows[m[2]])rows[m[2]]={};rows[m[2]][col]=c;}
 const text=c=>String(c?.formatted??c?.value??'');
 const source=rows[product[6]]||{},out={};
 let header={};for(const n of Object.keys(rows).map(Number).sort((a,b)=>a-b)){if(n>=Number(product[6]))break;if(Object.values(rows[n]).some(c=>dataKey_(text(c))==='รหัสสินค้า'))header=rows[n];}
 for(const [col,c] of Object.entries(header)){const h=dataKey_(text(c));if(h)out[h]=text(source[col]);}
 // Keep unlabeled values in additional columns instead of dropping them.
 for(const [col,c] of Object.entries(source)){if(!header[col]&&text(c))out['ต้นฉบับ คอลัมน์ '+col]=text(c);}
 for(const n of Object.keys(rows))for(const [col,c] of Object.entries(rows[n])){
  const label=text(c),key=dataKey_(label),row=rows[n];
  if(Number(n)<Number(product[6])&&['วันที่','ชื่อผู้ขอ','แผนก'].includes(key)){
   const next=Object.keys(row).map(Number).sort((a,b)=>a-b).find(k=>k>Number(col)&&text(row[k]).trim());
   const value=next?row[next]:null;if(value){out[key]=text(value);if(key==='วันที่'&&value.type==='n'&&Number(value.value)>20000&&Number(value.value)<100000)out[key]=new Date(Math.round((Number(value.value)-25569)*86400000)).toISOString().slice(0,10);}
  }
  const checked=/^(P|✓|✔|TRUE|1)$/i.test(text(row[Number(col)-1]).trim());
  if(Number(n)>Number(product[6])&&/^(Full View|Front View|Side View|Back View)/i.test(label))out[dataKey_(label)]=checked?'✓':'';
  if(Number(n)>Number(product[6])&&checked&&/Focus Area|In-Use|Close-Up/i.test(label))out['Special Picture']=(out['Special Picture']?out['Special Picture']+'\n':'')+label;
 }
 return out;
}
function dataHeaders_(s,extra){
 let headers=s.getLastRow()?s.getRange(1,1,1,Math.max(1,s.getLastColumn())).getDisplayValues()[0]:[];const oldLength=headers.length;
 const required=[...DATA_BASE,...extra,'PIM Product ID','Import ID','ไฟล์นำเข้า','ลิงก์ไฟล์ต้นฉบับ','แท็บต้นฉบับ','แถวต้นฉบับ','Stock Company','Stock Location','Inventory Status','On Hand Qty','เวลาบันทึกสถานะสต็อก','สถานะถ่ายภาพ','จำนวนรูป','มุมบังคับครบ','อัปเดตล่าสุด','วันที่เวลาบันทึก','วันที่เวลานำเข้าระบบ','Revision','Revision ID',...Object.values(DATA_FIELDS)];
 for(const group of ['Physical Product','Original Package (Inner)','Original Package (Outer)','Delivery Package'])for(const field of ['Width (cm)','Length (cm)','Height (cm)','Net Weight (kg)','Gross Weight (kg)'])required.push(group+' · '+field);
 for(const name of DATA_ANGLE_NAMES)for(let i=1;i<=5;i++)required.push(name+' '+i);
 const keys=new Set(headers.filter(Boolean).map(h=>normData_(dataKey_(h))));
 for(const h of required){const k=normData_(dataKey_(h));if(!keys.has(k)){headers.push(h);keys.add(k);}}
 grow_(s,Math.max(s.getLastRow(),2),headers.length);
 if(headers.length!==oldLength)s.getRange(1,1,1,headers.length).setValues([headers.map(raw_)]).setFontWeight('bold').setBackground('#e8f0fe').setFontColor('#1c1c1e').setWrap(true);
 s.setFrozenRows(1);return headers;
}
function writeData_(ss,product,revision,cache){
 const imported=table_(ss,'PIM_Imports').find(r=>r[0]===product[4]);if(!imported)return;
 const original=sourceData_(ss,product,cache||{}),s=ss.getSheetByName('Data')||ss.insertSheet('Data');
 const headers=dataHeaders_(s,Object.keys(original)),index={};headers.forEach((h,i)=>{if(h)index[normData_(dataKey_(h))]=i;});
 const idCol=index[normData_('PIM Product ID')];
 const ids=s.getLastRow()>1?s.getRange(2,idCol+1,s.getLastRow()-1,1).getDisplayValues().map(r=>r[0]):[];
 const found=ids.indexOf(product[0]),row=found<0?Math.max(2,s.getLastRow()+1):found+2;
 const values=found<0?Array(headers.length).fill(''):s.getRange(row,1,1,headers.length).getValues()[0];
 const changes={};
 if(found<0||!values[index[normData_('วันที่เวลานำเข้าระบบ')]])changes['วันที่เวลานำเข้าระบบ']=imported[2]||product[7]||'';
 const selected=table_(ss,'PIM_Selections').filter(r=>r[0]===product[0]).pop();
 changes['วันที่เวลาบันทึก']=selected?.[2]||values[index[normData_('วันที่เวลาบันทึก')]]||new Date().toISOString();
 for(const [h,v] of Object.entries(original)){const col=index[normData_(dataKey_(h))];if(found<0||values[col]==='')changes[h]=v;}
 const revMeta=revision?JSON.parse(revision[4]||'{}'):null,revSnap=revMeta?.stockSnapshot||null;
 Object.assign(changes,{'PIM Product ID':product[0],'Import ID':product[4],'รหัสสินค้า':product[1],'ชื่อสินค้า':product[2],'วัตถุประสงค์':product[3],'ไฟล์นำเข้า':imported[1],'ลิงก์ไฟล์ต้นฉบับ':'https://drive.google.com/file/d/'+imported[3]+'/view','แท็บต้นฉบับ':product[5],'แถวต้นฉบับ':product[6],'Stock Company':revSnap?.company||product[8]||'','Stock Location':revSnap?.location||product[9]||'','Inventory Status':normStatus_(revSnap?.status||product[10]||''),'On Hand Qty':revSnap?.qty!==undefined&&revSnap?.qty!==''?revSnap.qty:(product[11]??''),'เวลาบันทึกสถานะสต็อก':revSnap?.capturedAt||''});
 const closedRow=table_(ss,'PIM_ClosedJobs').find(r=>r[0]===product[0]);
 const isClosed=Boolean(closedRow);
 if(revision){
  const meta=revMeta||{},photos=JSON.parse(revision[5]||'{}');const exempt=exemptRequiredAngles_(photos,meta.fields);let total=0,required=0;
  PIM_ANGLES.forEach((key,n)=>{const list=photos[key]||[];total+=list.length;if(n<7&&list.length)required++;for(let i=0;i<5;i++)changes[DATA_ANGLE_NAMES[n]+' '+(i+1)]=list[i]?'https://drive.google.com/file/d/'+list[i].fileId+'/view':'';});
  const photoStatus=isClosed?'ปิดงานแล้ว':required+exempt.length===7?(exempt.length?'ครบทุกมุมที่ใช้':'ถ่ายครบแล้ว'):total||exempt.length?'กำลังดำเนินการ':'รอถ่ายรูป';
  Object.assign(changes,{'วัตถุประสงค์':revision[1]===product[0]?(meta.purpose??product[3]):product[3],'สถานะถ่ายภาพ':photoStatus,'จำนวนรูป':total,'มุมบังคับครบ':(required+exempt.length)+'/7'+(exempt.length?' (ยกเว้น '+exempt.length+' มุม)':''),'อัปเดตล่าสุด':isClosed?(closedRow[1]||revision[2]):revision[2],'Revision ID':revision[0],'Revision':meta.revisionNumber||productHistory_(ss,product).findIndex(r=>r[0]===revision[0])+1});
  for(const [key,name] of Object.entries(DATA_FIELDS))changes[name]=meta.fields?.[key]??'';
  ['physical','inner','outer','delivery'].forEach((key,i)=>['width','length','height','net','gross'].forEach((f,j)=>{changes[['Physical Product','Original Package (Inner)','Original Package (Outer)','Delivery Package'][i]+' · '+['Width (cm)','Length (cm)','Height (cm)','Net Weight (kg)','Gross Weight (kg)'][j]]=meta.dimensions?.[key]?.[f]??'';}));
 }else{
  Object.assign(changes,{'สถานะถ่ายภาพ':isClosed?'ปิดงานแล้ว':'รอถ่ายรูป','จำนวนรูป':0,'มุมบังคับครบ':'0/7'});
  if(isClosed&&closedRow[1])changes['อัปเดตล่าสุด']=closedRow[1];
  else if(found>=0&&values[index[normData_('สถานะถ่ายภาพ')]]==='ปิดงานแล้ว')changes['อัปเดตล่าสุด']='';
 }
 grow_(s,row,headers.length);
 // Write only owned cells; preserve any formulas/custom columns outside the app.
 const entries=Object.entries(changes).map(([h,v])=>[index[normData_(dataKey_(h))],v]).filter(([c])=>c!==undefined).sort((a,b)=>a[0]-b[0]);
 const groups=[];for(const entry of entries){const last=groups[groups.length-1];if(last&&last[last.length-1][0]+1===entry[0])last.push(entry);else groups.push([entry]);}
 for(const group of groups)s.getRange(row,group[0][0]+1,1,group.length).setValues([group.map(e=>raw_(e[1]))]);
 // Store native date cells so sorting/filtering works; display Bangkok wall time.
 ss.setSpreadsheetTimeZone('Asia/Bangkok');
 for(const h of ['วันที่เวลาบันทึก','วันที่เวลานำเข้าระบบ','อัปเดตล่าสุด','เวลาบันทึกสถานะสต็อก']){
  const col=index[normData_(h)];if(col===undefined)continue;
  const value=changes[h]!==undefined?changes[h]:values[col];
  const date=value instanceof Date?value:new Date(value);
  if(value&&!isNaN(date.getTime()))s.getRange(row,col+1).setValue(date).setNumberFormat('dd/MM/yyyy HH:mm:ss');
 }
 const dateCol=index[normData_('วันที่')],requestDate=changes['วันที่']!==undefined?changes['วันที่']:values[dateCol];
 if(dateCol!==undefined&&(requestDate instanceof Date||/^\d{4}-\d{2}-\d{2}$/.test(String(requestDate))))s.getRange(row,dateCol+1).setValue(new Date(requestDate)).setNumberFormat('dd/MM/yyyy');
 const linkGroups=[];for(const [col,v] of entries){if(typeof v!=='string'||!/^https:\/\/drive\.google\.com\/file\/d\/[-\w]+\/view$/.test(v))continue;const last=linkGroups.at(-1);if(last&&last.at(-1)[0]+1===col)last.push([col,v]);else linkGroups.push([[col,v]]);}
 for(const group of linkGroups)s.getRange(row,group[0][0]+1,1,group.length).setRichTextValues([group.map(([,v])=>SpreadsheetApp.newRichTextValue().setText(v).setLinkUrl(v).build())]);
 return row;
}
function syncData_(ss,p){
 const all=table_(ss,'PIM_Products'),done=new Set(table_(ss,'PIM_Imports').map(r=>r[0])),closedIds=new Set(table_(ss,'PIM_ClosedJobs').map(r=>r[0]));
 const products=all.filter(r=>done.has(r[4])&&(!p.batchId||r[4]===p.batchId));
 const offset=Number(p.offset)||0;if(offset<0||!Number.isInteger(offset))throw Error('ช่วงข้อมูลไม่ถูกต้อง');
 const revisions=table_(ss,'PIM_Revisions'),map=new Map();for(const r of revisions)map.set(r[1],r);
 const cache={},chunk=products.slice(offset,offset+50);for(const product of chunk){
  const isClosed=closedIds.has(product[0]);
  let selection=table_(ss,'PIM_Selections').filter(r=>r[0]===product[0]).pop();
  let rev=selection?revisions.find(r=>r[0]===selection[1]):map.get(product[0]);
  if(!isClosed&&!selection&&!rev)rev=productHistory_(ss,product).filter(r=>Object.values(JSON.parse(r[5]||'{}')).some(a=>a.length)).pop();
  if(!isClosed&&!selection&&rev){append_(ss,'PIM_Selections',[[product[0],rev[0],new Date().toISOString()]]);}
  writeData_(ss,product,rev||null,cache);
 }
 return {count:chunk.length,next:offset+chunk.length<products.length?offset+chunk.length:null,total:products.length};
}

function itemKey_(v){return String(v||'').normalize('NFKC').trim().replace(/\s+/g,' ').toUpperCase();}
function productHistory_(ss,product){
 const scope=productScopeKey_(product);
 const ids=new Set(table_(ss,'PIM_Products').filter(r=>productScopeKey_(r)===scope).map(r=>r[0]));
 return table_(ss,'PIM_Revisions').filter(r=>ids.has(r[1]));
}
function itemHistory_(ss,query){
 const products=table_(ss,'PIM_Products');
 if(query&&typeof query==='object'){
  if(query.productId){const found=products.find(r=>r[0]===query.productId);if(found)return productHistory_(ss,found);}
  if(query.stockCompany||query.stockLocation||query.stockStatus){
   const scope=itemKey_(query.code)+'|'+stockSlotKey_(query.stockCompany,query.stockLocation,query.stockStatus);
   const ids=new Set(products.filter(r=>productScopeKey_(r)===scope).map(r=>r[0]));
   return table_(ss,'PIM_Revisions').filter(r=>ids.has(r[1]));
  }
  query=query.code;
 }
 const ids=new Set(products.filter(r=>itemKey_(r[1])===itemKey_(query)).map(r=>r[0]));
 return table_(ss,'PIM_Revisions').filter(r=>ids.has(r[1]));
}
function selectRevision_(ss,p){
 id_(p.productId);id_(p.revisionId);
 const product=table_(ss,'PIM_Products').find(r=>r[0]===p.productId);
 if(!product||!table_(ss,'PIM_Imports').some(r=>r[0]===product[4]))throw Error('ไม่พบงานนำเข้าที่บันทึกเสร็จ');
 const revision=productHistory_(ss,product).find(r=>r[0]===p.revisionId);
 if(!revision)throw Error('Revision ไม่ตรงกับ Item Code หรือสถานะนี้');
 const previous=table_(ss,'PIM_Selections').filter(r=>r[0]===p.productId).pop();
 const at=previous?.[1]===p.revisionId?previous[2]:new Date().toISOString();
 if(previous?.[1]!==p.revisionId){append_(ss,'PIM_Selections',[[p.productId,p.revisionId,at]]);if(typeof SpreadsheetApp!=='undefined'&&typeof SpreadsheetApp.flush==='function')SpreadsheetApp.flush();}
 writeData_(ss,product,revision,{});return {revision,at};
}
function stock_(ss,code,codes){
 const matches=[],warnings=[],key=itemKey_(code),combined=ss.getSheetByName('Stock_VPT_VSP');
 const sources=combined?[{name:'Stock_VPT_VSP',sheet:combined}]:['VP','VSP'].map(company=>({name:'Stock_'+company,company,sheet:ss.getSheetByName('Stock_'+company)}));
 for(const source of sources){
  const {name,sheet:s}=source;if(!s){warnings.push('ไม่พบ '+name);continue;}if(!s.getLastRow())continue;
  const data=s.getDataRange().getDisplayValues(),header=data.findIndex(r=>r.some(h=>/^(itemcode|รหัสสินค้า)$/.test(normData_(h))));
  if(header<0){warnings.push(name+' ไม่มีหัวข้อ Item Code หรือข้อมูลยังโหลดไม่เสร็จ');continue;}
  const h=data[header].map(normData_),cols={company:h.findIndex(x=>/^(company|บริษัท)$/.test(x)),code:h.findIndex(x=>/^(itemcode|รหัสสินค้า)$/.test(x)),location:h.findIndex(x=>x==='location'),status:h.findIndex(x=>x==='inventorystatus'),categories:h.findIndex(x=>/^categor(y|ies)$/.test(x)),qty:h.findIndex(x=>x.includes('onhandqty'))};
  const required=['code','location','status','qty',...(!source.company?['company']:[])];
  if(required.some(k=>cols[k]<0)){warnings.push(name+' หัวคอลัมน์ไม่ครบ: '+required.filter(k=>cols[k]<0).join(', '));continue;}
  let missingCompany=0;
  for(let i=header+1;i<data.length;i++){
   const r=data[i];if(!r[cols.code]||(key&&itemKey_(r[cols.code])!==key)||(codes&&!codes.has(itemKey_(r[cols.code]))))continue;
   const company=source.company||String(r[cols.company]||'').trim().toUpperCase();if(!company){missingCompany++;continue;}
   matches.push({company,code:r[cols.code],location:String(r[cols.location]||'').trim(),status:normStatus_(r[cols.status]||''),categories:cols.categories<0?'':r[cols.categories]||'',qty:r[cols.qty]??''});
  }
  if(missingCompany)warnings.push(name+' มี '+missingCompany+' แถวที่ไม่ได้ระบุ Company');
 }
 return {rows:matches,warnings,checkedAt:new Date().toISOString()};
}
function stockSlots_(rows){
 const seen=new Set(),out=[];
 for(const r of rows){
  const company=String(r.company||'').trim().toUpperCase(),location=String(r.location||'').trim(),status=normStatus_(r.status||'');
  const qty=r.qty===undefined||r.qty===null?'':String(r.qty).trim(),slotKey=stockSlotKey_(company,location,status);
  if(seen.has(slotKey))continue;seen.add(slotKey);
  out.push({company,location,status,qty,slotKey});
 }
 return out;
}
function validateItems_(ss,codes){
 if(!Array.isArray(codes)||!codes.length||codes.length>5000||codes.some(c=>typeof c!=='string'||!c.trim()||c.length>250))throw Error('ส่ง Item code ที่ต้องการตรวจสอบไม่เกิน 5,000 รายการ');
 const stock=stock_(ss,''),byCode=new Map();
 for(const row of stock.rows){const key=itemKey_(row.code);if(!byCode.has(key))byCode.set(key,[]);byCode.get(key).push(row);}
 const readable=stock.rows.length>0&&!stock.warnings.length;
 const warnings=[...stock.warnings];if(!stock.rows.length)warnings.push('ยังไม่มีข้อมูลสต็อกที่อ่านได้ กรุณาตรวจชีต Stock_VPT_VSP');
 return {readable,warnings,checkedAt:stock.checkedAt,items:[...new Set(codes)].map(code=>{const rows=byCode.get(itemKey_(code))||[];const slots=stockSlots_(rows);return {code,found:readable?rows.length>0:null,locations:[...new Set(rows.filter(r=>String(r.location).trim()).map(r=>r.company+' · '+r.location))],stocks:slots.map(s=>({company:s.company,location:s.location,status:s.status,qty:s.qty}))};})};
}
function splitPendingStock_(ss){
 const stock=stock_(ss,'');
 if(!stock.rows.length||stock.warnings.length)throw Error('ยังอ่านข้อมูลสต็อกไม่สำเร็จ จึงยังไม่แตกงานอัตโนมัติ');
 const byCode=new Map();
 for(const row of stock.rows){const key=itemKey_(row.code);if(!byCode.has(key))byCode.set(key,[]);byCode.get(key).push(row);}
 const prodSheet=ss.getSheetByName('PIM_Products');
 if(!prodSheet||prodSheet.getLastRow()<2)return {split:0,created:0,updated:0};
 const doneImports=new Set(table_(ss,'PIM_Imports').map(r=>r[0]));
 const lockedIds=new Set([...table_(ss,'PIM_ClosedJobs').map(r=>r[0]),...table_(ss,'PIM_Revisions').map(r=>r[1]),...table_(ss,'PIM_Selections').map(r=>r[0]),...table_(ss,'PIM_Files').filter(r=>r[2]==='photo').map(r=>r[3])]);
 const cols=typeof prodSheet.getLastColumn==='function'?Math.min(Math.max(1,prodSheet.getLastColumn()),PIM_SCHEMA.PIM_Products.length):PIM_SCHEMA.PIM_Products.length;
 const rawRows=prodSheet.getRange(2,1,prodSheet.getLastRow()-1,cols).getDisplayValues().map(r=>cols===PIM_SCHEMA.PIM_Products.length?r:[...r,...Array(PIM_SCHEMA.PIM_Products.length-cols).fill('')]);
 const existingSlots=new Map();
 for(const r of rawRows){
  if(!r[0]||(!r[8]&&!r[9]&&!r[10]))continue;
  const key=r[4]+'|'+itemKey_(r[1]);if(!existingSlots.has(key))existingSlots.set(key,new Set());
  existingSlots.get(key).add(stockSlotKey_(r[8],r[9],r[10]));
 }
 const added=[],touched=[],affectedBatches=new Set();let split=0;
 grow_(prodSheet,prodSheet.getLastRow(),PIM_SCHEMA.PIM_Products.length);
 for(let i=0;i<rawRows.length;i++){
  const r=rawRows[i];
  if(!r[0]||!doneImports.has(r[4])||r[8]||r[9]||r[10]||lockedIds.has(r[0]))continue;
  const slots=stockSlots_(byCode.get(itemKey_(r[1]))||[]);
  if(!slots.length)continue;
  const batchCode=r[4]+'|'+itemKey_(r[1]);
  if(!existingSlots.has(batchCode))existingSlots.set(batchCode,new Set());
  const used=existingSlots.get(batchCode);
  const remaining=slots.filter(s=>!used.has(s.slotKey));
  if(!remaining.length)continue;
  const first=remaining[0];
  prodSheet.getRange(i+2,9,1,4).setValues([[raw_(first.company),raw_(first.location),raw_(first.status),raw_(first.qty)]]);
  used.add(first.slotKey);
  const updatedRow=[...r.slice(0,8),first.company,first.location,first.status,first.qty];
  touched.push(updatedRow);affectedBatches.add(r[4]);split++;
  for(const slot of remaining.slice(1)){
   const sibling=[uuid_(),r[1],r[2],r[3],r[4],r[5],r[6],r[7],slot.company,slot.location,slot.status,slot.qty];
   added.push(sibling);touched.push(sibling);used.add(slot.slotKey);
  }
 }
 if(added.length)append_(ss,'PIM_Products',added);
 delete PIM_TABLE_CACHE.PIM_Products;
 clearProductUploadCache_(ss,touched.map(r=>r[0]));
 if(affectedBatches.size){
  const allProducts=table_(ss,'PIM_Products');
  const impSheet=ss.getSheetByName('PIM_Imports');
  if(impSheet&&impSheet.getLastRow()>1){
   const impRows=impSheet.getRange(2,1,impSheet.getLastRow()-1,PIM_SCHEMA.PIM_Imports.length).getDisplayValues();
   impRows.forEach((imp,idx)=>{
    if(!affectedBatches.has(imp[0]))return;
    const count=allProducts.filter(p=>p[4]===imp[0]).length;
    impSheet.getRange(idx+2,6).setValue(count);
   });
   delete PIM_TABLE_CACHE.PIM_Imports;
  }
  const cache={};
  for(const prod of touched)writeData_(ss,prod,null,cache);
  SpreadsheetApp.flush();
 }
 return {split,created:added.length,updated:touched.length};
}
function splitPendingStockNow(){
 return pimCall({action:'splitPendingStock'});
}
function syncAllDataNow(){
 let offset=0,total=0;
 do{
  const r=pimCall({action:'syncData',payload:{offset}});
  total=r.total;offset=r.next;
 }while(offset!==null);
 return {synced:total};
}
function setJobClosed_(ss,p){
 const id=id_(p.productId);
 const job=table_(ss,'PIM_Products').find(r=>r[0]===id);
 if(!job||job[4]!==p.importId||stockSlotKey_(job[8],job[9],job[10])!==p.slotKey)throw Error('งานหรือ Location เปลี่ยนแล้ว กรุณารีเฟรชรายการ');
 if(typeof p.closed!=='boolean')throw Error('สถานะงานไม่ถูกต้อง');
 const existing=table_(ss,'PIM_ClosedJobs').find(r=>r[0]===id);
 if(p.closed&&!existing)append_(ss,'PIM_ClosedJobs',[[id,new Date().toISOString()]]);
 if(!p.closed&&existing)removeRows_(ss,'PIM_ClosedJobs',r=>r[0]===id);
 clearUploadStateCache_(ss,['closed']);
 const revisions=table_(ss,'PIM_Revisions');
 const selection=table_(ss,'PIM_Selections').filter(r=>r[0]===id).pop();
 const rev=(selection?revisions.find(r=>r[0]===selection[1]):revisions.filter(r=>r[1]===id).pop())||null;
 writeData_(ss,job,rev,{});
 if(typeof SpreadsheetApp!=='undefined'&&typeof SpreadsheetApp.flush==='function')SpreadsheetApp.flush();
 return {productId:id,closed:p.closed};
}
function updateJobLocations_(ss,p){
 id_(p.importId);
 const codeKey=itemKey_(p.code);
 if(!codeKey)throw Error('ระบุ Item Code ไม่ถูกต้อง');
 if(!Array.isArray(p.slots)||!p.slots.length||p.slots.length>100)throw Error('กรุณาเลือกอย่างน้อย 1 Location (สูงสุด 100 รายการ)');
 if(!table_(ss,'PIM_Imports').some(r=>r[0]===p.importId))throw Error('ไม่พบงานนำเข้าที่บันทึกเสร็จ');
 const prodSheet=ss.getSheetByName('PIM_Products');
 if(!prodSheet||prodSheet.getLastRow()<2)throw Error('ไม่พบรายการสินค้าในชีต');
 const expectedLen=PIM_SCHEMA.PIM_Products.length;
 const cols=typeof prodSheet.getLastColumn==='function'?Math.min(Math.max(1,prodSheet.getLastColumn()),expectedLen):expectedLen;
 const rawRows=prodSheet.getRange(2,1,prodSheet.getLastRow()-1,cols).getDisplayValues().map(r=>cols===expectedLen?r:[...r,...Array(expectedLen-cols).fill('')]);
 const existing=[];
 for(let i=0;i<rawRows.length;i++){
  const r=rawRows[i];
  if(r[0]&&r[4]===p.importId&&itemKey_(r[1])===codeKey)existing.push({sheetRow:i+2,row:r,id:r[0],slotKey:stockSlotKey_(r[8],r[9],r[10])});
 }
 if(!existing.length)throw Error('ไม่พบสินค้านี้ในงานนำเข้า');
 const desired=stockSlots_(p.slots);
 if(!desired.length)throw Error('กรุณาเลือกอย่างน้อย 1 Location');
 const desiredMap=new Map(desired.map(s=>[s.slotKey,s]));
 const lockedIds=new Set([...table_(ss,'PIM_ClosedJobs').map(r=>r[0]),...table_(ss,'PIM_Revisions').map(r=>r[1]),...table_(ss,'PIM_Selections').map(r=>r[0]),...table_(ss,'PIM_Files').filter(r=>r[2]==='photo').map(r=>r[3])]);
 const kept=[],removable=[],satisfied=new Set();
 for(const item of existing){
  const isLocked=lockedIds.has(item.id);
  if(desiredMap.has(item.slotKey)&&!satisfied.has(item.slotKey)){kept.push(item);satisfied.add(item.slotKey);}
  else if(isLocked){
   // Keep legacy/photographed rows intact and reject removing photographed scoped slots.
   if(item.row[8]||item.row[9]||item.row[10])throw Error('ไม่สามารถเอา Location ที่ถ่ายรูปหรือมีประวัติแล้วออกได้');
   kept.push(item);
  }else removable.push(item);
 }
 const toAdd=desired.filter(s=>!satisfied.has(s.slotKey));
 const touched=[],addedRows=[],addedIds=[];
 grow_(prodSheet,prodSheet.getLastRow(),expectedLen);
 // Swap unphotographed jobs in-place first so changing mind to another location updates the existing row cleanly.
 const swapCount=Math.min(removable.length,toAdd.length);
 for(let i=0;i<swapCount;i++){
  const item=removable[i],slot=toAdd[i];
  prodSheet.getRange(item.sheetRow,9,1,4).setValues([[raw_(slot.company),raw_(slot.location),raw_(slot.status),raw_(slot.qty)]]);
  touched.push([...item.row.slice(0,8),slot.company,slot.location,slot.status,slot.qty]);
 }
 const template=existing[0].row;
 for(const slot of toAdd.slice(swapCount)){
  const id=uuid_(),newRow=[id,template[1],template[2],template[3],template[4],template[5],template[6],template[7],slot.company,slot.location,slot.status,slot.qty];
  addedRows.push(newRow);addedIds.push(id);touched.push(newRow);
 }
 const toRemove=removable.slice(swapCount),removedIds=new Set(toRemove.map(x=>x.id));
 if(addedRows.length)append_(ss,'PIM_Products',addedRows);
 if(removedIds.size){
  removeRows_(ss,'PIM_Products',r=>removedIds.has(r[0]));
  const data=ss.getSheetByName('Data');
  if(data&&data.getLastRow()>1){
   const h=data.getRange(1,1,1,data.getLastColumn()).getDisplayValues()[0],idCol=h.indexOf('PIM Product ID');
   if(idCol>=0)removeRows_(ss,'Data',r=>removedIds.has(r[idCol]));
  }
 }
 delete PIM_TABLE_CACHE.PIM_Products;
 clearProductUploadCache_(ss,[...touched.map(r=>r[0]),...removedIds]);
 const allProducts=table_(ss,'PIM_Products');
 const impSheet=ss.getSheetByName('PIM_Imports');
 if(impSheet&&impSheet.getLastRow()>1){
  const impRows=impSheet.getRange(2,1,impSheet.getLastRow()-1,PIM_SCHEMA.PIM_Imports.length).getDisplayValues();
  impRows.forEach((imp,idx)=>{if(imp[0]===p.importId)impSheet.getRange(idx+2,6).setValue(allProducts.filter(r=>r[4]===p.importId).length);});
  delete PIM_TABLE_CACHE.PIM_Imports;
 }
 const cache={};
 for(const prod of touched)writeData_(ss,prod,null,cache);
 SpreadsheetApp.flush();
 const activeProductId=(kept[0]?.id)||(touched[0]?.[0])||'';
 return {kept:kept.length,updated:swapCount,added:addedIds,removed:[...removedIds],activeProductId};
}
// The bridge contains no account UI. Only the authorized GitHub origin can invoke
// it, and responses are sent exclusively to that origin. Google sign-in/access
// restrictions still apply to this deployment. There is no anonymous endpoint.
function bridge_(channel){
 if(!/^[a-f0-9]{64}$/.test(channel||''))throw Error('Invalid channel');
 const origin='https://phirawitas-hub.github.io';
 const html='<!doctype html><meta charset="utf-8"><title>PIM Google connection</title><style>body{font:16px system-ui;padding:32px;line-height:1.8;color:#183e46}h2{color:#007aff}</style><h2>เชื่อมต่อ PIM Photo Studio</h2><p>กลับไปใช้งานที่แท็บ GitHub ได้เลย<br>เปิดหน้าต่างนี้ไว้ระหว่างบันทึกข้อมูล</p><script>'+ 
 'const channel='+JSON.stringify(channel)+',origin='+JSON.stringify(origin)+',client=window.top.opener||window.top;'+
 'window.addEventListener("message",e=>{if(e.origin!==origin||e.source!==client||e.data?.channel!==channel||e.data?.type!=="pim-request")return;const id=e.data.id;if(typeof id!=="string")return;google.script.run.withSuccessHandler(value=>client.postMessage({type:"pim-response",channel,id,value},origin)).withFailureHandler(error=>client.postMessage({type:"pim-response",channel,id,error:error.message||String(error)},origin)).pimCall(e.data.request);});'+
 'const announce=()=>client.postMessage({type:"pim-ready",channel},origin);announce();setInterval(announce,3000);<'+ '/script>';
 return HtmlService.createHtmlOutput(html).setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function listData_(ss){
 const sheet=ss.getSheetByName('Data'),count=sheet?sheet.getLastRow()-1:0;
 if(count<=0)return [];
 const headers=sheet.getRange(1,1,1,sheet.getLastColumn()).getDisplayValues()[0];
 const fields={id:'PIM Product ID',requester:'ชื่อผู้ขอ',requestDate:'วันที่',code:'รหัสสินค้า'};
 const columns=Object.entries(fields).map(([field,name])=>({field,col:headers.indexOf(name)})).filter(c=>c.col>=0).sort((a,b)=>a.col-b.col);
 const result=Array.from({length:count},()=>({id:'',requester:'',requestDate:'',code:''}));
 // Group neighbouring columns in one Sheets call. Skip the wide photo columns.
 while(columns.length){
  const group=[columns.shift()],first=group[0].col;
  while(columns.length&&columns[0].col-group[group.length-1].col<=4)group.push(columns.shift());
  const values=sheet.getRange(2,first+1,count,group[group.length-1].col-first+1).getDisplayValues();
  values.forEach((row,i)=>group.forEach(c=>result[i][c.field]=row[c.col-first]));
 }
 return result;
}
function workspace_(ss,listStock){
 const deletions=table_(ss,'PIM_Deletions').map(r=>({id:r[0],name:r[2],status:r[4]}));
 const deleted=new Set(deletions.map(d=>d.id));
 return {branding:branding_(ss),options:table_(ss,'PIM_Options').filter(r=>r[2]==='yes'),deletions,
  imports:table_(ss,'PIM_Imports').filter(r=>!deleted.has(r[0])),stock:listStock||stock_(ss,''),data:listData_(ss),at:new Date().toISOString()};
}
function snapshot_(ss){
 const importsRaw=table_(ss,'PIM_Imports'),productsRaw=table_(ss,'PIM_Products'),closedJobs=table_(ss,'PIM_ClosedJobs'),selections=table_(ss,'PIM_Selections'),revisions=table_(ss,'PIM_Revisions'),deletionsRaw=table_(ss,'PIM_Deletions');
 const deleted=new Set(deletionsRaw.map(r=>r[0]));
 return Object.assign(workspace_(ss),{closedJobs,products:productsRaw.filter(r=>!deleted.has(r[4])),revisions,selections,imports:importsRaw.filter(r=>!deleted.has(r[0]))});
}
function listSnapshot_(ss,request){
 // Read tables in reverse write order so concurrent saves or deletions cannot produce a torn snapshot.
 const importsRaw=table_(ss,'PIM_Imports'),productsRaw=table_(ss,'PIM_Products'),closedJobs=table_(ss,'PIM_ClosedJobs'),selections=table_(ss,'PIM_Selections'),revisions=table_(ss,'PIM_Revisions'),deletionsRaw=table_(ss,'PIM_Deletions');
 const deleted=new Set(deletionsRaw.map(r=>r[0]));
 const products=productsRaw.filter(r=>!deleted.has(r[4]));
 const response=workspace_(ss,{rows:[],warnings:[]});
 const batches=new Set(response.imports.map(r=>r[0]));
 const legacy=new Set(products.filter(r=>batches.has(r[4])&&!r[8]&&!r[9]&&!r[10]).map(r=>itemKey_(r[1])));
 response.legacyCodes=[...legacy];
 const latest=new Map(),selected=new Map(selections.map(r=>[r[0],r[1]]));
 revisions.forEach(r=>latest.set(r[1],r[0]));
 const needed=new Set(Array.isArray(request.bases)?request.bases:[]);
 products.forEach(r=>needed.add(selected.get(r[0])||latest.get(r[0])));
 // Keep short history entries for revision numbering and optimistic concurrency.
 Object.assign(response,{products,selections,closedJobs,
  revisions:revisions.map(r=>needed.has(r[0])?r:r.slice(0,3))});
 const at=response.at;delete response.at;
 const tags={},parts={};
 for(const [key,value] of Object.entries(response)){
  tags[key]=Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,JSON.stringify(value),Utilities.Charset.UTF_8));
  if(tags[key]!==request.tags?.[key])parts[key]=value;
 }
 return {parts,tags,at};
}
function option_(ss,p){
 if(!['photographer','remark'].includes(p.kind)||!['add','remove'].includes(p.operation))throw Error('ตัวเลือกไม่ถูกต้อง');
 const value=String(p.value||'').trim();if(!value||value.length>500)throw Error('ระบุข้อความไม่เกิน 500 ตัวอักษร');
 const rows=table_(ss,'PIM_Options'),i=rows.findIndex(r=>r[0]===p.kind&&r[1]===value),active=p.operation==='add'?'yes':'no';
 if(i<0)append_(ss,'PIM_Options',[[p.kind,value,active]]);else ss.getSheetByName('PIM_Options').getRange(i+2,3).setValue(active);
 delete PIM_TABLE_CACHE.PIM_Options;return table_(ss,'PIM_Options').filter(r=>r[2]==='yes');
}

function cleanupLegacyImportTabs_(ss){
 const id='43b2b8cd-22a6-45fa-97be-e8bb1f4d3d42';
 if(!table_(ss,'PIM_Imports').some(r=>r[0]===id)||!table_(ss,'PIM_Source').some(r=>r[0]===id))return;
 ['IMP_43b2b8cd22a645fa97bee8bb1f4d3d42_1','IMP_43b2b8cd22a645fa97bee8bb1f4d3d42_2'].forEach(name=>{const s=ss.getSheetByName(name);if(s)ss.deleteSheet(s);});
}

function branding_(ss){
 const rows=table_(ss,'PIM_Branding'),get=k=>rows.find(r=>r[0]===k)?.[1]||'';
 return {name:get('name')||'PIM.',subtitle:get('subtitle')||'PHOTO STUDIO',logo:rows.filter(r=>/^logo\d+$/.test(r[0])).sort((a,b)=>Number(a[0].slice(4))-Number(b[0].slice(4))).map(r=>r[1]).join('')};
}
function saveBranding_(ss,p){
 const name=String(p.name||'').trim(),subtitle=String(p.subtitle||'').trim(),logo=String(p.logo||'');
 if(!name||name.length>60||subtitle.length>80)throw Error('ชื่อไม่เกิน 60 ตัวอักษร และคำอธิบายไม่เกิน 80 ตัวอักษร');
 if(logo&&(logo.length>180000||!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(logo)))throw Error('ไฟล์โลโก้ไม่ถูกต้องหรือใหญ่เกินไป');
 const rows=[['name',name],['subtitle',subtitle]];for(let i=0;i<logo.length;i+=30000)rows.push(['logo'+i/30000,logo.slice(i,i+30000)]);
 const s=ss.getSheetByName('PIM_Branding'),old=s.getLastRow()-1;grow_(s,rows.length+1,2);
 s.getRange(2,1,rows.length,2).setValues(rows.map(r=>r.map(raw_)));if(old>rows.length)s.getRange(rows.length+2,1,old-rows.length,2).clearContent();
 delete PIM_TABLE_CACHE.PIM_Branding;return branding_(ss);
}

// Deletion is resumable: journal first, preserve shared revisions, trash owned
// files, then remove rows. A tombstone prevents offline clients restoring jobs.
function assertActiveImport_(ss,action,p){
 const deleted=deletedImportIds_(ss);if(!deleted.size)return;
 const ids=[p.batchId,p.importId];if(action==='finishImport')ids.push(p.row?.[0]);if(action==='products')for(const r of p.rows||[])ids.push(r[4]);
 if(action==='upload'&&p.kind==='import')ids.push(String(p.key||'').replace(/^import-/,''));
 if(p.productId)ids.push(productUploadMeta_(ss,p.productId)?.importId);
 if(ids.some(id=>deleted.has(id)))throw Error('ไฟล์นำเข้านี้ถูกลบแล้ว กรุณารีเฟรชข้อมูล');
}
function deletionPlan_(ss,batchId,batchName){
 id_(batchId);const prior=table_(ss,'PIM_Deletions').find(r=>r[0]===batchId);
 if(prior)return prior[4]==='complete'?{batchId,name:prior[2],complete:true}:JSON.parse(prior[3]);
 const batch=table_(ss,'PIM_Imports').find(r=>r[0]===batchId)||[batchId,String(batchName||'').trim()];if(!batch[1]||batch[1].length>1000)throw Error('ระบุชื่อไฟล์นำเข้าให้ถูกต้อง');
 const products=table_(ss,'PIM_Products'),owned=products.filter(r=>r[4]===batchId),ids=new Set(owned.map(r=>r[0])),others=products.filter(r=>!ids.has(r[0]));
 const revisions=table_(ss,'PIM_Revisions'),selected=table_(ss,'PIM_Selections'),revisionMoves=[],fileMoves=[];
 for(const rev of revisions.filter(r=>ids.has(r[1]))){
  const consumers=selected.filter(r=>r[1]===rev[0]&&!ids.has(r[0])),target=others.find(r=>consumers.some(c=>c[0]===r[0]));
  if(target)revisionMoves.push({id:rev[0],owner:target[0]});
 }
 const kept=revisions.filter(r=>!ids.has(r[1])||revisionMoves.some(m=>m.id===r[0])),used=new Map();
 for(const rev of kept){const owner=revisionMoves.find(m=>m.id===rev[0])?.owner||rev[1];for(const list of Object.values(JSON.parse(rev[5]||'{}')))for(const ph of list)used.set(ph.fileId,owner);}
 const candidates=table_(ss,'PIM_Files').filter(r=>ids.has(r[3])||r[0]==='import-'+batchId),trash=[];
 for(const file of candidates){if(used.has(file[1]))fileMoves.push({id:file[1],owner:used.get(file[1])});else trash.push(file[1]);}
 if(batch[3]&&!used.has(batch[3]))trash.push(batch[3]);
 return {batchId,name:batch[1],productIds:[...ids],revisionMoves,fileMoves,trash:[...new Set(trash)],revisionIds:revisions.filter(r=>ids.has(r[1])&&!revisionMoves.some(m=>m.id===r[0])).map(r=>r[0])};
}
function deletePreview_(ss,p){const plan=deletionPlan_(ss,p.batchId,p.batchName);return {batchId:plan.batchId,name:plan.name,complete:!!plan.complete,products:plan.productIds?.length||0,files:plan.trash?.length||0,shared:plan.fileMoves?.length||0};}
function removeRows_(ss,name,predicate){
 const s=ss.getSheetByName(name);if(!s||s.getLastRow()<2)return;
 const rows=s.getRange(2,1,s.getLastRow()-1,s.getLastColumn()).getDisplayValues(),groups=[];
 rows.forEach((r,i)=>{if(!predicate(r))return;const n=i+2,last=groups.at(-1);if(last&&last.start+last.count===n)last.count++;else groups.push({start:n,count:1});});
 groups.reverse().forEach(g=>s.deleteRows(g.start,g.count));delete PIM_TABLE_CACHE[name];
}
function moveOwner_(ss,name,keyCol,id,ownerCol,owner){
 const s=ss.getSheetByName(name);if(!s||s.getLastRow()<2)return;const rows=s.getRange(2,1,s.getLastRow()-1,s.getLastColumn()).getDisplayValues(),i=rows.findIndex(r=>r[keyCol]===id);
 if(i>=0)s.getRange(i+2,ownerCol+1).setValue(raw_(owner));delete PIM_TABLE_CACHE[name];
}
function deleteImport_(ss,p){
 const plan=deletionPlan_(ss,p.batchId,p.batchName);if(p.confirmName!==plan.name)throw Error('กรอกชื่อไฟล์ให้ตรงก่อนยืนยันการลบ');if(plan.complete)return {deleted:true,batchId:p.batchId};
 const dataCheck=ss.getSheetByName('Data');if(dataCheck&&dataCheck.getLastRow()){const headers=dataCheck.getRange(1,1,1,dataCheck.getLastColumn()).getDisplayValues()[0];if(!headers.includes('PIM Product ID')&&!headers.includes('Import ID'))throw Error('Data ไม่มีคอลัมน์ระบุงาน จึงยังไม่ลบข้อมูล');}
 if(JSON.stringify(plan).length>45000)throw Error('งานนี้มีไฟล์มากเกินขนาดที่ลบในครั้งเดียวได้ กรุณาติดต่อผู้ดูแล');
 if(!table_(ss,'PIM_Deletions').some(r=>r[0]===p.batchId))append_(ss,'PIM_Deletions',[[p.batchId,new Date().toISOString(),plan.name,JSON.stringify(plan),'pending']]);
 clearUploadStateCache_(ss,['deletions']);
 const affectedFileIds=new Set([...plan.trash,...plan.fileMoves.map(m=>m.id)]);
 const affectedFileKeys=affectedFileIds.size?table_(ss,'PIM_Files').filter(r=>affectedFileIds.has(r[1])).map(r=>r[0]):[];
 for(const m of plan.revisionMoves)moveOwner_(ss,'PIM_Revisions',0,m.id,1,m.owner);
 for(const m of plan.fileMoves)moveOwner_(ss,'PIM_Files',1,m.id,3,m.owner);
 if(plan.fileMoves.length)clearFileKeyCache_(ss,affectedFileKeys);
 const cursor=plan.trashCursor||0;
 const limit=Number.isInteger(p.fileLimit)?Math.max(1,Math.min(20,p.fileLimit)):plan.trash.length;
 const end=Math.min(plan.trash.length,cursor+limit);
 for(const fileId of plan.trash.slice(cursor,end)){const file=DriveApp.getFileById(fileId);if(!file.isTrashed())file.setTrashed(true);}
 if(end<plan.trash.length){
  plan.trashCursor=end;
  const journalRow=table_(ss,'PIM_Deletions').findIndex(r=>r[0]===p.batchId)+2;
  ss.getSheetByName('PIM_Deletions').getRange(journalRow,4).setValues([[JSON.stringify(plan)]]);
  SpreadsheetApp.flush();return {deleted:false,processed:end,total:plan.trash.length};
 }
 const ids=new Set(plan.productIds),revs=new Set(plan.revisionIds),files=new Set(plan.trash);
 const data=ss.getSheetByName('Data');if(data&&data.getLastRow()){const h=data.getRange(1,1,1,data.getLastColumn()).getDisplayValues()[0],id=h.indexOf('PIM Product ID'),batch=h.indexOf('Import ID');if(id<0&&batch<0)throw Error('Data ไม่มีคอลัมน์ระบุงาน จึงยังไม่ลบข้อมูล');removeRows_(ss,'Data',r=>ids.has(r[id])||r[batch]===p.batchId);}
 removeRows_(ss,'PIM_ClosedJobs',r=>ids.has(r[0]));removeRows_(ss,'PIM_Selections',r=>ids.has(r[0]));removeRows_(ss,'PIM_Revisions',r=>revs.has(r[0]));removeRows_(ss,'PIM_Files',r=>files.has(r[1]));removeRows_(ss,'PIM_Source',r=>r[0]===p.batchId);removeRows_(ss,'PIM_Products',r=>ids.has(r[0]));removeRows_(ss,'PIM_Imports',r=>r[0]===p.batchId);
 const journal=ss.getSheetByName('PIM_Deletions'),i=table_(ss,'PIM_Deletions').findIndex(r=>r[0]===p.batchId);journal.getRange(i+2,4,1,2).setValues([['{}','complete']]);delete PIM_TABLE_CACHE.PIM_Deletions;
 clearUploadStateCache_(ss,['deletions','closed']);
 clearProductUploadCache_(ss,plan.productIds);
 clearFileKeyCache_(ss,affectedFileKeys);
 SpreadsheetApp.flush();return {deleted:true,batchId:p.batchId,files:plan.trash.length,shared:plan.fileMoves.length};
}
