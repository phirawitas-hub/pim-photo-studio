import {esc} from './core.mjs';
import {
 normalizeStudioSettings,
 extractAICutout,
 composeStudioOutput,
 processFastWhiteBackdrop,
 studioFilename
} from './studio-backdrop.mjs?v=20261202manualsave';

function formatBytes(n){
 return n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(1)+' MB';
}

function formatDuration(ms){
 if(!Number.isFinite(ms)||ms<=0)return '';
 return ms<1000?ms+' ms':(ms/1000).toFixed(1)+' วิ';
}

const MODE_OPTIONS=[
 ['studio-white','ฉากขาวสตูดิโอ (AI)'],
 ['transparent','ตัดพื้นหลังโปร่งใส (PNG)'],
 ['fast-white','ฉากขาวเร็ว (ออฟไลน์)'],
 ['original','ภาพต้นฉบับ']
];

export function openStudioEditor({
 file,
 angleLabel='',
 fromCamera=false,
 existingPhoto=false,
 studioSettings,
 modal,
 openModal,
 closeModal,
 modalHeader,
 onSave,
 onRetake,
 onSettingsChange
}){
 const prefs=normalizeStudioSettings(studioSettings);
 let activeOutput=prefs.output;
 let autoCenter=prefs.autoCenter;
 let shadow=prefs.shadow;
 let studioLight=prefs.studioLight;
 let activeModel=prefs.model;

 let closed=false;
 let renderSeq=0;
 let compareOriginal=false;
 const cutoutPromises=new Map();
 const cachedCutouts=new Map();
 let currentResult=null;

 const originalUrl=URL.createObjectURL(file);
 let previewUrl='';
 const urlsToRevoke=new Set([originalUrl]);

 const heading=(existingPhoto?'แต่งฉากขาวสตูดิโอ · ':'ปรับพื้นหลังหลังถ่าย · ')+esc(angleLabel||'รูปภาพ');
 openModal(
  modalHeader(heading)+
  '<div class="modal-body studio-editor">'+
   '<div class="studio-stage" id="studio-stage">'+
    '<img id="studio-preview" alt="ตัวอย่างภาพสตูดิโอ">'+
    '<button type="button" class="small studio-compare" id="studio-compare" hidden>ดูต้นฉบับ</button>'+
    '<div class="studio-progress" id="studio-progress" hidden>'+
     '<span class="spinner"></span>'+
     '<div class="studio-progress-text"><b id="studio-progress-label">กำลังเตรียมภาพ…</b><small id="studio-progress-pct">0%</small></div>'+
     '<progress id="studio-progress-bar" max="100" value="0"></progress>'+
    '</div>'+
   '</div>'+
   '<div class="notice error" id="studio-notice" hidden></div>'+
   '<div class="studio-modes" role="radiogroup" aria-label="รูปแบบพื้นหลัง">'+
    MODE_OPTIONS.map(([id,label])=>'<button type="button" role="radio" data-studio-output="'+id+'" aria-checked="'+(id===activeOutput)+'">'+esc(label)+'</button>').join('')+
   '</div>'+
   '<div class="studio-options" id="studio-options">'+
    '<label class="studio-toggle" id="studio-center-wrap"><input type="checkbox" id="studio-center" '+(autoCenter?'checked':'')+'><span>จัดกึ่งกลางอัตโนมัติ</span></label>'+
    '<label class="studio-toggle" id="studio-shadow-wrap"><input type="checkbox" id="studio-shadow" '+(shadow?'checked':'')+'><span>เงาพื้นสตูดิโอ</span></label>'+
    '<label class="studio-toggle" id="studio-light-wrap"><input type="checkbox" id="studio-light" '+(studioLight?'checked':'')+'><span>ปรับแสงสว่างสตูดิโอ</span></label>'+
    '<button type="button" class="small ghost studio-hd-btn" id="studio-hd-toggle"></button>'+
   '</div>'+
  '</div>'+
  '<div class="modal-footer">'+
   '<small id="studio-meta">กำลังเตรียมตัวอย่าง…</small>'+
   '<div class="actions">'+
    '<button type="button" id="studio-cancel">ยกเลิก</button>'+
    (fromCamera&&onRetake?'<button type="button" id="studio-retake">ถ่ายใหม่</button>':'')+
    '<button type="button" class="primary" id="studio-apply" disabled>'+(existingPhoto?'บันทึกรูปแทนที่เดิม':'ใช้รูปนี้')+'</button>'+
   '</div>'+
  '</div>'
 );
 modal.classList.add('studio-editor-modal');

 const q=s=>modal.querySelector(s);
 const stage=q('#studio-stage');
 const previewImg=q('#studio-preview');
 const compareBtn=q('#studio-compare');
 const progressBox=q('#studio-progress');
 const progressLabel=q('#studio-progress-label');
 const progressPct=q('#studio-progress-pct');
 const progressBar=q('#studio-progress-bar');
 const noticeBox=q('#studio-notice');
 const optionsRow=q('#studio-options');
 const centerWrap=q('#studio-center-wrap');
 const shadowWrap=q('#studio-shadow-wrap');
 const hdToggleBtn=q('#studio-hd-toggle');
 const centerCheck=q('#studio-center');
 const shadowCheck=q('#studio-shadow');
 const lightCheck=q('#studio-light');
 const metaEl=q('#studio-meta');
 const applyBtn=q('#studio-apply');

 function persistPrefs(){
  onSettingsChange?.({
   output:activeOutput==='original'?prefs.output:activeOutput,
   autoCenter,
   shadow,
   studioLight
  });
 }

 function setProgress(label,percent){
  if(closed)return;
  progressBox.hidden=false;
  progressLabel.textContent=label||'กำลังประมวลผล…';
  const pct=Math.max(0,Math.min(100,Math.round(percent||0)));
  progressPct.textContent=pct+'%';
  progressBar.value=pct;
 }

 function hideProgress(){
  progressBox.hidden=true;
 }

 function setNotice(message){
  if(!message){noticeBox.hidden=true;noticeBox.textContent='';return;}
  noticeBox.hidden=false;
  noticeBox.textContent=message;
 }

 function syncControls(){
  modal.querySelectorAll('[data-studio-output]').forEach(btn=>{
   const selected=btn.dataset.studioOutput===activeOutput;
   btn.classList.toggle('active',selected);
   btn.setAttribute('aria-checked',String(selected));
  });
  const isOriginal=activeOutput==='original';
  const isFastWhite=activeOutput==='fast-white';
  const isTransparent=activeOutput==='transparent';
  const isAiMode=activeOutput==='studio-white'||isTransparent;
  optionsRow.hidden=isOriginal;
  centerWrap.hidden=isOriginal||isFastWhite;
  shadowWrap.hidden=activeOutput!=='studio-white';
  hdToggleBtn.hidden=!isAiMode;
  hdToggleBtn.textContent=activeModel==='u2netp'?'ตัดขอบละเอียดขึ้น (ISNet)':'กลับใช้โหมดเร็ว (u2netp)';
  stage.classList.toggle('checkerboard',isTransparent&&!compareOriginal);
  compareBtn.hidden=isOriginal||!previewUrl;
  compareBtn.textContent=compareOriginal?'ดูภาพที่แต่ง':'ดูต้นฉบับ';
  compareBtn.classList.toggle('active',compareOriginal);
 }

 function setPreviewUrl(blob){
  if(previewUrl){
   URL.revokeObjectURL(previewUrl);
   urlsToRevoke.delete(previewUrl);
  }
  previewUrl=URL.createObjectURL(blob);
  urlsToRevoke.add(previewUrl);
  previewImg.src=compareOriginal?originalUrl:previewUrl;
 }

 function ensureAICutout(modelName){
  if(cachedCutouts.has(modelName))return Promise.resolve(cachedCutouts.get(modelName));
  if(!cutoutPromises.has(modelName)){
   const p=extractAICutout(file,{
    model:modelName,
    onProgress:({label,percent})=>{
     if(!closed&&activeModel===modelName&&(activeOutput==='studio-white'||activeOutput==='transparent')){
      setProgress(label,percent);
     }
    }
   }).then(res=>{
    cachedCutouts.set(modelName,res);
    return res;
   }).catch(err=>{
    cutoutPromises.delete(modelName);
    throw err;
   });
   cutoutPromises.set(modelName,p);
  }
  return cutoutPromises.get(modelName);
 }

 async function updatePreview(){
  const ticket=++renderSeq;
  currentResult=null;
  applyBtn.disabled=true;
  setNotice('');
  syncControls();

  if(activeOutput==='original'){
   hideProgress();
   previewUrl='';
   previewImg.src=originalUrl;
   compareOriginal=false;
   syncControls();
   currentResult={blob:file,name:file?.name||'photo.jpg',size:file?.size||0,output:'original'};
   metaEl.textContent='ภาพต้นฉบับ · '+formatBytes(file?.size||0);
   applyBtn.disabled=false;
   return;
  }

  const started=Date.now();
  try{
   let res,engineTag='';
   if(activeOutput==='fast-white'){
    setProgress('กำลังปรับฉากขาวเร็ว…',45);
    res=await processFastWhiteBackdrop(file,{studioLight});
    engineTag='ออฟไลน์';
   }else{
    const modelToUse=activeModel;
    const hadCache=cachedCutouts.has(modelToUse);
    if(!hadCache)setProgress(modelToUse==='u2netp'?'กำลังตัดพื้นหลังด้วย AI เร็วพิเศษ…':'กำลังตัดพื้นหลังละเอียดสูง (ISNet)…',8);
    const extracted=await ensureAICutout(modelToUse);
    if(closed||ticket!==renderSeq)return;
    res=await composeStudioOutput(extracted.cutoutData||extracted.cutoutBlob,{
     output:activeOutput,
     autoCenter,
     shadow,
     studioLight,
     baseName:file?.name||'photo.jpg'
    });
    const gpuTag=extracted.provider==='webgpu'||extracted.provider==='gpu'?' GPU':'';
    engineTag=(modelToUse==='u2netp'?'AI เร็ว':'ISNet')+gpuTag;
   }
   if(closed||ticket!==renderSeq)return;
   hideProgress();
   currentResult=res;
   setPreviewUrl(res.blob);
   syncControls();
   const formatLabel=res.output==='transparent'?'PNG โปร่งใส':'JPEG ฉากขาว';
   const elapsed=formatDuration(Date.now()-started);
   metaEl.textContent=formatLabel+' · '+res.width+'×'+res.height+' px · '+formatBytes(res.size)+(elapsed?' · '+elapsed:'')+(engineTag?' ('+engineTag+')':'');
   applyBtn.disabled=false;
  }catch(err){
   if(closed||ticket!==renderSeq)return;
   hideProgress();
   previewImg.src=originalUrl;
   metaEl.textContent='ยังประมวลผลไม่สำเร็จ · เลือกฉากขาวเร็วหรือภาพต้นฉบับได้';
   setNotice((err?.message||'ตัดพื้นหลังด้วย AI ไม่สำเร็จ')+' — สามารถสลับไปใช้ “ฉากขาวเร็ว (ออฟไลน์)” หรือ “ภาพต้นฉบับ” ได้ทันที');
  }
 }

 modal.querySelectorAll('[data-studio-output]').forEach(btn=>{
  btn.onclick=()=>{
   activeOutput=btn.dataset.studioOutput;
   compareOriginal=false;
   persistPrefs();
   updatePreview();
  };
 });

 centerCheck.onchange=()=>{autoCenter=centerCheck.checked;persistPrefs();updatePreview();};
 shadowCheck.onchange=()=>{shadow=shadowCheck.checked;persistPrefs();updatePreview();};
 lightCheck.onchange=()=>{studioLight=lightCheck.checked;persistPrefs();updatePreview();};
 hdToggleBtn.onclick=()=>{
  activeModel=activeModel==='u2netp'?'isnet_quint8':'u2netp';
  updatePreview();
 };

 compareBtn.onclick=()=>{
  if(!previewUrl)return;
  compareOriginal=!compareOriginal;
  previewImg.src=compareOriginal?originalUrl:previewUrl;
  syncControls();
 };

 q('#studio-cancel').onclick=closeModal;

 const retakeBtn=q('#studio-retake');
 if(retakeBtn){
  retakeBtn.onclick=()=>{
   closeModal();
   onRetake?.();
  };
 }

 applyBtn.onclick=()=>{
  if(!currentResult)return;
  const chosen=currentResult;
  closeModal();
  onSave?.({
   ...chosen,
   name:chosen.name||studioFilename(file?.name,chosen.output)
  });
 };

 modal.addEventListener('close',()=>{
  closed=true;
  renderSeq++;
  modal.classList.remove('studio-editor-modal');
  for(const u of urlsToRevoke)URL.revokeObjectURL(u);
  urlsToRevoke.clear();
 },{once:true});

 previewImg.src=originalUrl;
 updatePreview();
}

export function openBatchStudioPicker({
 files,
 angleLabel='',
 studioSettings,
 modal,
 openModal,
 closeModal,
 modalHeader,
 onChoose
}){
 const prefs=normalizeStudioSettings(studioSettings);
 const count=files.length;
 const choices=[
  ['studio-white','ทำฉากขาวสตูดิโอ (AI) ทั้งหมด '+count+' รูป','ตัดพื้นหลังและวางบนฉากขาว '+ (prefs.shadow?'พร้อมเงา':'')+' ให้ทุกภาพ'],
  ['transparent','ตัดพื้นหลังโปร่งใส (PNG) ทั้งหมด '+count+' รูป','ลบพื้นหลังออกเป็นไฟล์ PNG พื้นหลังโปร่งใส'],
  ['fast-white','ปรับฉากขาวเร็ว (ออฟไลน์) ทั้งหมด '+count+' รูป','เหมาะกับภาพที่ถ่ายบนฉากสีอ่อนและต้องการความเร็ว'],
  ['original','ใช้ภาพต้นฉบับทั้งหมด '+count+' รูป','ย่อขนาดตามปกติโดยไม่ตัดพื้นหลัง']
 ];
 openModal(
  modalHeader('ปรับพื้นหลัง '+count+' รูป · '+esc(angleLabel))+
  '<div class="modal-body">'+
   '<p class="help">เลือกวิธีจัดการพื้นหลังสำหรับรูปที่เลือกทั้ง '+count+' รูป หรือตั้งค่าเริ่มต้นได้ในหน้าตั้งค่า</p>'+
   '<div class="studio-batch-choices">'+
    choices.map(([id,title,desc])=>'<button type="button" class="studio-batch-btn '+(id===prefs.output?'primary':'')+'" data-batch-studio="'+id+'"><strong>'+esc(title)+'</strong><small>'+esc(desc)+'</small></button>').join('')+
   '</div>'+
  '</div>'+
  '<div class="modal-footer"><small>เลือก 1 รูปจากคลังเพื่อปรับแต่งทีละภาพพร้อมดูตัวอย่าง</small><button type="button" id="studio-batch-cancel">ยกเลิก</button></div>'
 );
 modal.querySelector('#studio-batch-cancel').onclick=closeModal;
 modal.querySelectorAll('[data-batch-studio]').forEach(btn=>{
  btn.onclick=()=>{
   const choice=btn.dataset.batchStudio;
   closeModal();
   onChoose?.(choice);
  };
 });
}
