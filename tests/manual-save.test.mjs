import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {ANGLES,progress,validatePhotos,angleNotApplicable,esc} from '../core.mjs';
import {normalizeStudioSettings,STUDIO_MODE_VERSION} from '../studio-backdrop.mjs';

const appCode=await readFile(new URL('../app.mjs',import.meta.url),'utf8');

function makeCompletePhotos(withFileIds=false){
 const required=ANGLES.filter(a=>a.required);
 return Object.fromEntries(required.map((a,i)=>[a.id,[{id:'ph-'+i,name:a.id+'.jpg',size:120000,...(withFileIds?{fileId:'drv-'+i}:{})}]]));
}

function makeUploadFixture({products=[],current=null,connected=true,siblings=[]}={}){
 const rows=new Map(products.map(p=>[p.id,structuredClone(p)]));
 const events=[];
 const statusMessages=[];
 const toasts=[];
 const busyCalls=[];
 let uploadCalls=0,saveProductCalls=0,refreshCalls=0;
 const location={hash:current?'#product/'+current.id+'/gallery':'#products'};
 const ctx=vm.createContext({
  Map,Set,Promise,Object,Array,Number,String,Boolean,Math,Date,JSON,Error,
  setTimeout:fn=>fn,clearTimeout:()=>{},
  esc,progress,validatePhotos,angleNotApplicable,ANGLES,
  current,
  products:[...rows.values()],
  location,
  $:()=>null,
  document:{createElement:()=>({setAttribute(){},remove(){}}),body:{append(){}}},
  busy:(msg,pct)=>busyCalls.push({msg,pct}),
  toast:(msg,err)=>toasts.push({msg,err:!!err}),
  updateSyncStatus:()=>events.push('updateSyncStatus'),
  reloadLocal:async()=>{ctx.products=[...rows.values()];events.push('reloadLocal');},
  refreshCloudFresh:async()=>{refreshCalls++;events.push('refreshCloudFresh');},
  rememberCapture:job=>events.push(['rememberCapture',job?.id||null]),
  nextPendingSibling:p=>siblings.find(s=>s.id!==p.id)||null,
  stockLabel:p=>[p.stockCompany,p.stockLocation,p.stockStatus].filter(Boolean).join(' · '),
  refreshProductView:()=>events.push('refreshProductView'),
  missingCaptureAngles:job=>job&&!job.demo&&!job.closed?validatePhotos(job):[],
  missingAngleMessage:missing=>'ขาด '+missing.join(', '),
  currentPhotographer:()=>ctx.current?.fields?.photographer||'',
  assignPhotographer:(p,name)=>{p.fields??={};p.fields.photographer=name;},
  stamp:()=>'2026-12-02T00:00:00.000Z',
  saveDraft:async()=>{rows.set(ctx.current.id,structuredClone(ctx.current));events.push(['saveDraft',ctx.current.id]);},
  db:{
   get:async(_,id)=>rows.has(id)?structuredClone(rows.get(id)):null,
   all:async()=>[...rows.values()].map(p=>structuredClone(p)),
   put:async(_,val)=>{rows.set(val.id,structuredClone(val));}
  },
  cloud:{
   connected:()=>connected,
   uploadProductPhotos:async(prod,onProgress)=>{
    uploadCalls++;
    events.push(['uploadProductPhotos',prod.id]);
    const stored=rows.get(prod.id);
    for(const list of Object.values(prod.photos||{}))for(const ph of list){
     if(!ph.fileId)ph.fileId='drv-'+ph.id;
    }
    if(stored){
     for(const [angle,list] of Object.entries(prod.photos||{})){
      for(const ph of list){
       const target=(stored.photos?.[angle]||[]).find(x=>x.id===ph.id);
       if(target)target.fileId=ph.fileId;
      }
     }
    }
    onProgress?.('อัปโหลดรูป 7/7',100);
   },
   saveProduct:async(prod,onProgress)=>{
    saveProductCalls++;
    events.push(['cloud.saveProduct',prod.id]);
    prod.dirty=false;
    prod.baseRevision='rev-'+saveProductCalls;
    rows.set(prod.id,structuredClone(prod));
    onProgress?.('บันทึกเวอร์ชันลง Google Sheet',100);
   }
  }
 });

 const uploadSlice=appCode.slice(appCode.indexOf('const photoUploads=new Map()'),appCode.indexOf('function fmtDate('));
 const saveCloudSlice=appCode.slice(appCode.indexOf('async function saveCloud(){'),appCode.indexOf('function updateSyncStatus(){'));
 vm.runInContext(uploadSlice+'\n'+saveCloudSlice+'\nglobalThis.__photoUploads=photoUploads;',ctx);
 ctx.uploadStatus=(message,percent)=>statusMessages.push({message,percent});

 return {
  ctx,rows,events,statusMessages,toasts,busyCalls,location,
  get uploadCalls(){return uploadCalls;},
  get saveProductCalls(){return saveProductCalls;},
  get refreshCalls(){return refreshCalls;}
 };
}

test('completing 7/7 angles and finishing Drive upload never auto-saves or navigates away',async()=>{
 const product={
  id:'p1',code:'SKU-001',name:'Helmet',dirty:true,closed:false,demo:false,
  fields:{photographer:'Staff A'},
  photos:makeCompletePhotos(false)
 };
 const sibling={id:'p2',code:'SKU-001',stockCompany:'VP',stockLocation:'B-01',stockStatus:'Good',photos:{}};
 const f=makeUploadFixture({products:[product,sibling],current:structuredClone(product),siblings:[sibling]});

 await f.ctx.queuePhotoUpload(f.ctx.current);

 // Photos were uploaded to Drive and fileIds synced back onto current.
 assert.equal(f.uploadCalls,1);
 assert.equal(f.ctx.current.photos.top[0].fileId,'drv-ph-0');
 // NEVER called saveProductLocked / cloud.saveProduct and NEVER navigated away!
 assert.equal(f.saveProductCalls,0);
 assert.equal(f.refreshCalls,0);
 assert.equal(f.location.hash,'#product/p1/gallery');
 assert.equal(f.rows.get('p1').dirty,true);
 // User receives explicit prompt to click Save.
 assert.ok(f.statusMessages.some(m=>m.message.includes('อัปโหลดรูปเข้า Drive ครบแล้ว')&&m.message.includes('บันทึกลง Google')&&m.percent===100));
});

test('background flushUnsavedDrafts(false) only uploads pending Drive photos and never saves or navigates',async()=>{
 const unuploaded={
  id:'p-pending',code:'SKU-10',dirty:true,closed:false,demo:false,
  fields:{photographer:'Staff A'},
  photos:makeCompletePhotos(false)
 };
 const alreadyUploaded={
  id:'p-uploaded',code:'SKU-20',dirty:true,closed:false,demo:false,
  fields:{photographer:'Staff A'},
  photos:makeCompletePhotos(true)
 };
 const f=makeUploadFixture({products:[unuploaded,alreadyUploaded],current:structuredClone(unuploaded)});

 const result=await f.ctx.flushUnsavedDrafts(false);
 // Wait for queued Drive upload task to finish.
 await f.ctx.__photoUploads.get('p-pending');

 assert.equal(result,0);
 assert.equal(f.uploadCalls,1); // Only p-pending needed Drive upload; p-uploaded skipped.
 assert.equal(f.saveProductCalls,0);
 assert.equal(f.refreshCalls,0);
 assert.equal(f.location.hash,'#product/p-pending/gallery');
 assert.equal(f.rows.get('p-pending').dirty,true);
 assert.equal(f.rows.get('p-uploaded').dirty,true);

 // Subsequent background autoSync sees all photos already have fileIds -> no-op!
 await f.ctx.flushUnsavedDrafts(false);
 assert.equal(f.uploadCalls,1);
 assert.equal(f.saveProductCalls,0);
});

test('manual flushUnsavedDrafts(true) explicitly saves ready 7/7 drafts and skips incomplete or missing-photographer drafts',async()=>{
 const ready={
  id:'p-ready',code:'SKU-1',dirty:true,closed:false,demo:false,
  fields:{photographer:'Staff A'},
  photos:makeCompletePhotos(true)
 };
 const noPhotographer={
  id:'p-nophoto',code:'SKU-2',dirty:true,closed:false,demo:false,
  fields:{photographer:''},
  photos:makeCompletePhotos(true)
 };
 const partial={
  id:'p-partial',code:'SKU-3',dirty:true,closed:false,demo:false,
  fields:{photographer:'Staff A'},
  photos:{top:[{id:'p-top',name:'top.jpg',size:1000}]}
 };
 const f=makeUploadFixture({products:[ready,noPhotographer,partial]});

 const synced=await f.ctx.flushUnsavedDrafts(true);
 assert.equal(synced,1);
 assert.equal(f.saveProductCalls,1);
 assert.equal(f.rows.get('p-ready').dirty,false);
 assert.equal(f.rows.get('p-nophoto').dirty,true);
 assert.equal(f.rows.get('p-partial').dirty,true);
 assert.equal(f.refreshCalls,1);
 assert.ok(f.toasts.some(t=>t.err&&t.msg.includes('ยังไม่ได้ระบุชื่อผู้ถ่าย 1 รายการ')));
});

test('explicit saveCloud() saves to Google Sheets and navigates only when user clicks Save',async()=>{
 const product={
  id:'p1',code:'SKU-001',name:'Helmet',dirty:true,closed:false,demo:false,
  fields:{photographer:'Staff A'},
  photos:makeCompletePhotos(true)
 };
 const sibling={id:'p2',code:'SKU-001',stockCompany:'VP',stockLocation:'B-01',stockStatus:'Good',photos:{}};
 const f=makeUploadFixture({products:[product,sibling],current:structuredClone(product),siblings:[sibling]});

 await f.ctx.saveCloud();
 assert.equal(f.saveProductCalls,1);
 assert.equal(f.rows.get('p1').dirty,false);
 assert.equal(f.location.hash,'product/p2');

 // Without siblings, navigates back to products board.
 const solo={
  id:'p3',code:'SKU-003',name:'Gloves',dirty:true,closed:false,demo:false,
  fields:{photographer:'Staff A'},
  photos:makeCompletePhotos(true)
 };
 const f2=makeUploadFixture({products:[solo],current:structuredClone(solo)});
 await f2.ctx.saveCloud();
 assert.equal(f2.saveProductCalls,1);
 assert.equal(f2.location.hash,'products');
});

test('saveCloud handles navigation away (current=null or switched product) and merges confirmed fileIds after partial upload failure',async()=>{
 // Case 1: User navigates Back (current -> null) while in-flight upload fails partway after confirming first 2 photos in DB.
 const p1={
  id:'p1',code:'SKU-001',name:'Helmet',dirty:true,closed:false,demo:false,
  fields:{photographer:'Staff A'},
  photos:makeCompletePhotos(false)
 };
 const fNull=makeUploadFixture({products:[p1],current:structuredClone(p1)});
 let savedSnapshot=null;
 const origSave=fNull.ctx.cloud.saveProduct;
 fNull.ctx.cloud.saveProduct=async(prod,onProgress)=>{
  savedSnapshot=structuredClone(prod);
  return origSave(prod,onProgress);
 };
 let rejectUpload;
 fNull.ctx.__photoUploads.set('p1',new Promise((_,rej)=>{rejectUpload=rej;}));

 const savePromise1=fNull.ctx.saveCloud();
 // Simulate markPhotoUploaded persisting fileIds for ph-0 and ph-1 before upload rejects on ph-2.
 const dbRec=fNull.rows.get('p1');
 dbRec.photos.top[0].fileId='drv-partial-0';
 dbRec.photos.under[0].fileId='drv-partial-1';
 // User clicks Back before upload settles.
 fNull.ctx.current=null;
 fNull.location.hash='#products';
 rejectUpload(Error('temporary network hiccup'));

 await savePromise1;
 assert.equal(fNull.saveProductCalls,1);
 assert.equal(savedSnapshot.photos.top[0].fileId,'drv-partial-0');
 assert.equal(savedSnapshot.photos.under[0].fileId,'drv-partial-1');
 assert.equal(fNull.rows.get('p1').dirty,false);
 assert.ok(!fNull.events.some(e=>Array.isArray(e)&&e[0]==='saveDraft'));
 assert.equal(fNull.location.hash,'#products');

 // Case 2: User switches to another product (p-other) during in-flight upload await -> never overwrites p-other!
 const p2={
  id:'p2',code:'SKU-002',name:'Jacket',dirty:true,closed:false,demo:false,
  fields:{photographer:'Staff A'},
  photos:makeCompletePhotos(false)
 };
 const pOther={
  id:'p-other',code:'SKU-999',name:'Boots',dirty:false,closed:false,demo:false,
  fields:{photographer:'Original Owner'},
  photos:{},
  updatedAt:'2026-12-01T00:00:00.000Z'
 };
 const fSwitch=makeUploadFixture({products:[p2,pOther],current:structuredClone(p2)});
 let resolveUpload;
 fSwitch.ctx.__photoUploads.set('p2',new Promise(res=>{resolveUpload=res;}));

 const savePromise2=fSwitch.ctx.saveCloud();
 fSwitch.rows.get('p2').photos.top[0].fileId='drv-p2-0';
 fSwitch.ctx.current=structuredClone(pOther);
 fSwitch.location.hash='#product/p-other/gallery';
 resolveUpload();

 await savePromise2;
 assert.equal(fSwitch.saveProductCalls,1);
 assert.equal(fSwitch.rows.get('p2').dirty,false);
 assert.equal(fSwitch.rows.get('p2').photos.top[0].fileId,'drv-p2-0');
 // p-other was never written by saveDraft and navigation stayed on p-other.
 assert.equal(fSwitch.rows.get('p-other').updatedAt,'2026-12-01T00:00:00.000Z');
 assert.ok(!fSwitch.events.some(e=>Array.isArray(e)&&e[0]==='saveDraft'));
 assert.equal(fSwitch.location.hash,'#product/p-other/gallery');
});

test('waiver click in renderGallery does not trigger upload/auto-save, warmupStudioModel stays off in default mode, and saveStudioPrefs persists v2 mode choices',async()=>{
 const gallerySlice=appCode.slice(appCode.indexOf('function renderGallery(){'),appCode.indexOf('async function photoUrl('));
 const waiverBlock=gallerySlice.slice(gallerySlice.indexOf("main.querySelectorAll('[data-waiver]')"),gallerySlice.indexOf("main.querySelectorAll('[data-library]')"));
 assert.ok(!waiverBlock.includes('queuePhotoUpload'),'waiver click must not trigger queuePhotoUpload');
 assert.ok(!waiverBlock.includes('saveProductLocked'),'waiver click must not call saveProductLocked');
 assert.ok(!waiverBlock.includes('saveCloud'),'waiver click must not call saveCloud');
 assert.ok(!waiverBlock.includes('location.hash'),'waiver click must not navigate');

 // Execute renderGallery with legacy v1 settings ({mode:'ask', modelVersion:2}) -> migrates to 'off' and NEVER calls warmupStudioModel.
 const warmups=[];
 const timeouts=[];
 const savedSettings=[];
 const detailEl={innerHTML:''};
 const mainEl={querySelectorAll:()=>[]};
 const ctx=vm.createContext({
  ANGLES,MAX_PHOTOS:5,esc,angleNotApplicable,normalizeStudioSettings,
  size:n=>n+' B',icon:()=>'',isMobileCameraDevice:()=>false,hydrateImages:()=>{},
  navigator:{onLine:true},
  setTimeout:(fn,ms)=>{timeouts.push({fn,ms});fn();},
  warmupStudioModel:m=>warmups.push(m),
  main:mainEl,
  $:s=>s==='#detail-content'?detailEl:null,
  settings:{id:'config',studio:{mode:'ask',output:'studio-white',model:'u2netp',modelVersion:2}},
  current:{id:'p1',code:'SKU-1',photos:{},fields:{}},
  db:{put:async(_,v)=>savedSettings.push(structuredClone(v))},
  toast:()=>{},renderDetail:()=>{}
 });
 const studioPrefsSlice=appCode.slice(appCode.indexOf('function studioPrefs(){'),appCode.indexOf('async function commitPreparedPhotos('));
 vm.runInContext(gallerySlice+'\n'+studioPrefsSlice,ctx);

 ctx.renderGallery();
 assert.equal(ctx.studioPrefs().mode,'off');
 assert.equal(warmups.length,0,'warmupStudioModel must NOT run when mode is off');

 // Once the user explicitly chooses 'ask' via saveStudioPrefs, modeVersion:2 is stamped and sticks!
 await ctx.saveStudioPrefs({mode:'ask'});
 assert.equal(savedSettings.at(-1).studio.mode,'ask');
 assert.equal(savedSettings.at(-1).studio.modeVersion,STUDIO_MODE_VERSION);
 assert.equal(ctx.studioPrefs().mode,'ask');

 ctx.renderGallery();
 assert.deepEqual(warmups,['u2netp']);
});
