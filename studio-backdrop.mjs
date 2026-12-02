import {optimizePhoto} from './photo-optimize.mjs';

export const STUDIO_DEFAULTS=Object.freeze({
 mode:'ask',
 output:'studio-white',
 model:'isnet_quint8',
 autoCenter:true,
 shadow:true,
 studioLight:false
});

const VALID_MODES=new Set(['ask','auto-white','off']);
const VALID_OUTPUTS=new Set(['studio-white','transparent','fast-white','original']);
const VALID_MODELS=new Set(['isnet_quint8','isnet_fp16']);
const CDN_URLS=[
 'https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm',
 'https://esm.sh/@imgly/background-removal@1.7.0'
];

let removerPromise=null;

export function normalizeStudioSettings(raw={}){
 const src=raw&&typeof raw==='object'?raw:{};
 return {
  mode:VALID_MODES.has(src.mode)?src.mode:STUDIO_DEFAULTS.mode,
  output:VALID_OUTPUTS.has(src.output)?src.output:STUDIO_DEFAULTS.output,
  model:VALID_MODELS.has(src.model)?src.model:STUDIO_DEFAULTS.model,
  autoCenter:src.autoCenter===undefined?STUDIO_DEFAULTS.autoCenter:Boolean(src.autoCenter),
  shadow:src.shadow===undefined?STUDIO_DEFAULTS.shadow:Boolean(src.shadow),
  studioLight:src.studioLight===undefined?STUDIO_DEFAULTS.studioLight:Boolean(src.studioLight)
 };
}

export function studioFilename(baseName='photo.jpg',output='studio-white'){
 const raw=String(baseName||'photo.jpg').trim()||'photo.jpg';
 if(output==='original')return raw;
 const stem=raw.replace(/\.(png|webp|jpeg|jpg|heic|heif)$/i,'').replace(/(?:-studio|-cutout)+$/i,'')||'photo';
 return output==='transparent'?stem+'-cutout.png':stem+'-studio.jpg';
}

export function measureAlphaBounds(data,width,height,alphaThreshold=20){
 const w=Math.max(0,Number(width)|0),h=Math.max(0,Number(height)|0);
 if(!data||!w||!h||data.length<w*h*4){
  return {minX:0,minY:0,maxX:0,maxY:0,boxWidth:0,boxHeight:0,foregroundPixels:0,coverage:0,empty:true};
 }
 let minX=w,minY=h,maxX=-1,maxY=-1,foregroundPixels=0;
 for(let y=0;y<h;y++){
  const rowOffset=y*w*4;
  for(let x=0;x<w;x++){
   const alpha=data[rowOffset+x*4+3];
   if(alpha>alphaThreshold){
    foregroundPixels++;
    if(x<minX)minX=x;
    if(x>maxX)maxX=x;
    if(y<minY)minY=y;
    if(y>maxY)maxY=y;
   }
  }
 }
 const total=w*h;
 const coverage=total?foregroundPixels/total:0;
 if(!foregroundPixels||coverage<0.004||maxX<minX||maxY<minY){
  return {minX:0,minY:0,maxX:0,maxY:0,boxWidth:0,boxHeight:0,foregroundPixels,coverage,empty:true};
 }
 return {
  minX,
  minY,
  maxX,
  maxY,
  boxWidth:maxX-minX+1,
  boxHeight:maxY-minY+1,
  foregroundPixels,
  coverage,
  empty:false
 };
}

export function computeStudioLayout(srcW,srcH,bounds,{autoCenter=true,maxEdge=1600,marginRatio=0.10}={}){
 const w=Math.max(1,Math.round(Number(srcW)||1));
 const h=Math.max(1,Math.round(Number(srcH)||1));
 const limit=Math.max(64,Math.round(Number(maxEdge)||1600));
 const margin=Math.min(0.3,Math.max(0,Number(marginRatio)||0));

 if(!autoCenter||!bounds||bounds.empty){
  const scale=Math.min(1,limit/Math.max(w,h));
  const canvasW=Math.max(1,Math.round(w*scale));
  const canvasH=Math.max(1,Math.round(h*scale));
  return {
   canvasW,
   canvasH,
   sx:0,
   sy:0,
   sw:w,
   sh:h,
   dx:0,
   dy:0,
   dw:canvasW,
   dh:canvasH,
   shadow:{
    cx:canvasW/2,
    cy:canvasH-Math.max(2,canvasH*0.04),
    rx:Math.max(12,canvasW*0.36),
    ry:Math.max(6,canvasH*0.035)
   }
  };
 }

 const sx=Math.max(0,Math.min(w-1,bounds.minX));
 const sy=Math.max(0,Math.min(h-1,bounds.minY));
 const sw=Math.max(1,Math.min(w-sx,bounds.boxWidth));
 const sh=Math.max(1,Math.min(h-sy,bounds.boxHeight));
 const innerRatio=Math.max(0.4,1-2*margin);
 const padW=sw/innerRatio;
 const padH=sh/innerRatio;

 // Gently constrain extreme aspect ratios while keeping natural subject proportions.
 const rawAspect=padW/padH;
 const aspect=Math.min(1.5,Math.max(0.67,rawAspect));
 let targetW=padW,targetH=padH;
 if(rawAspect<aspect)targetW=targetH*aspect;
 else if(rawAspect>aspect)targetH=targetW/aspect;

 const scale=Math.min(1,limit/Math.max(targetW,targetH));
 const canvasW=Math.max(1,Math.round(targetW*scale));
 const canvasH=Math.max(1,Math.round(targetH*scale));

 const availW=Math.max(1,canvasW*innerRatio);
 const availH=Math.max(1,canvasH*innerRatio);
 const fit=Math.min(availW/sw,availH/sh);
 const dw=Math.max(1,Math.round(sw*fit));
 const dh=Math.max(1,Math.round(sh*fit));
 const dx=Math.round((canvasW-dw)/2);
 const dy=Math.round((canvasH-dh)/2);

 return {
  canvasW,
  canvasH,
  sx,
  sy,
  sw,
  sh,
  dx,
  dy,
  dw,
  dh,
  shadow:{
   cx:dx+dw/2,
   cy:dy+dh-Math.max(2,dh*0.015),
   rx:Math.max(12,dw*0.36),
   ry:Math.max(6,Math.min(dh*0.055,canvasH*0.04))
  }
 };
}

export function applyStudioLighting(rgbaData,{brightness=1.06,contrast=1.05,alphaThreshold=8}={}){
 if(!rgbaData)return rgbaData;
 for(let i=0;i<rgbaData.length;i+=4){
  if(rgbaData[i+3]<=alphaThreshold)continue;
  for(let c=0;c<3;c++){
   const v=((rgbaData[i+c]-128)*contrast+128)*brightness;
   rgbaData[i+c]=v<=0?0:v>=255?255:Math.round(v);
  }
 }
 return rgbaData;
}

export function cleanLightBackdropPixels(rgbaData,width,height,{tolerance=46,feather=28}={}){
 const w=Math.max(0,Number(width)|0),h=Math.max(0,Number(height)|0);
 if(!rgbaData||!w||!h||rgbaData.length<w*h*4)return rgbaData;

 const borderSamples=[];
 for(let x=0;x<w;x++){
  borderSamples.push(x*4,((h-1)*w+x)*4);
 }
 for(let y=1;y<h-1;y++){
  borderSamples.push((y*w)*4,(y*w+w-1)*4);
 }

 const rs=[],gs=[],bs=[];
 for(const idx of borderSamples){
  if(rgbaData[idx+3]<10)continue;
  rs.push(rgbaData[idx]);
  gs.push(rgbaData[idx+1]);
  bs.push(rgbaData[idx+2]);
 }
 if(!rs.length)return rgbaData;

 const median=arr=>{const s=[...arr].sort((a,b)=>a-b);return s[Math.floor(s.length/2)];};
 const refR=median(rs),refG=median(gs),refB=median(bs);
 const maxDist=tolerance+Math.max(1,feather);
 const maxDistSq=maxDist*maxDist;

 const visited=new Uint8Array(w*h);
 const dists=new Float32Array(w*h);
 const queue=new Int32Array(w*h);
 let head=0,tail=0;

 function trySeed(pixelIndex){
  if(visited[pixelIndex])return;
  const i=pixelIndex*4;
  const dr=rgbaData[i]-refR,dg=rgbaData[i+1]-refG,db=rgbaData[i+2]-refB;
  const dSq=dr*dr+dg*dg+db*db;
  if(dSq<=maxDistSq){
   visited[pixelIndex]=1;
   dists[pixelIndex]=Math.sqrt(dSq);
   queue[tail++]=pixelIndex;
  }
 }

 for(let x=0;x<w;x++){
  trySeed(x);
  trySeed((h-1)*w+x);
 }
 for(let y=1;y<h-1;y++){
  trySeed(y*w);
  trySeed(y*w+w-1);
 }

 while(head<tail){
  const cur=queue[head++];
  const cx=cur%w,cy=(cur-cx)/w;
  if(cx>0)trySeed(cur-1);
  if(cx+1<w)trySeed(cur+1);
  if(cy>0)trySeed(cur-w);
  if(cy+1<h)trySeed(cur+w);
 }

 for(let p=0;p<w*h;p++){
  if(!visited[p])continue;
  const d=dists[p],i=p*4;
  const blend=d<=tolerance?1:Math.max(0,1-(d-tolerance)/Math.max(1,feather));
  rgbaData[i]=Math.round(rgbaData[i]+(255-rgbaData[i])*blend);
  rgbaData[i+1]=Math.round(rgbaData[i+1]+(255-rgbaData[i+1])*blend);
  rgbaData[i+2]=Math.round(rgbaData[i+2]+(255-rgbaData[i+2])*blend);
  rgbaData[i+3]=255;
 }
 return rgbaData;
}

export function formatStudioProgress(key='',current=0,total=0){
 const ratio=total>0?Math.max(0,Math.min(1,current/total)):0;
 const percent=Math.round(ratio*100);
 if(String(key).startsWith('fetch:')){
  return {label:'กำลังดาวน์โหลดโมเดล AI (ครั้งแรกครั้งเดียว)',percent};
 }
 return {label:'กำลังตัดพื้นหลังด้วย AI',percent};
}

export async function loadBackgroundRemover({importFn=u=>import(u),urls=CDN_URLS}={}){
 if(!removerPromise||importFn!==loadBackgroundRemover._defaultImport){
  const load=async()=>{
   let lastError;
   for(const url of urls){
    try{
     const mod=await importFn(url);
     if(typeof mod?.removeBackground==='function')return mod;
     if(typeof mod?.default==='function')return {...mod,removeBackground:mod.default};
     throw Error('ไม่พบฟังก์ชันตัดพื้นหลังในโมดูล AI');
    }catch(e){
     lastError=e;
    }
   }
   throw Error('โหลดเครื่องมือตัดพื้นหลัง AI ไม่สำเร็จ (ตรวจสอบอินเทอร์เน็ต): '+(lastError?.message||''));
  };
  if(urls===CDN_URLS&&importFn.toString()==='u=>import(u)'){
   removerPromise=load().catch(e=>{removerPromise=null;throw e;});
   return removerPromise;
  }
  return load();
 }
 return removerPromise;
}
loadBackgroundRemover._defaultImport=u=>import(u);

export async function preloadStudioModel({model='isnet_quint8',onProgress,loadFn=loadBackgroundRemover}={}){
 const mod=await loadFn();
 if(typeof mod.preload!=='function')return;
 await mod.preload({
  model,
  device:'cpu',
  progress:(key,current,total)=>onProgress?.(formatStudioProgress(key,current,total))
 });
}

export async function downscaleForAI(file,{maxEdge=1600,createImageBitmapFn=globalThis.createImageBitmap,documentObj=globalThis.document}={}){
 if(!documentObj?.createElement){
  return optimizePhoto(file,{maxEdge,quality:0.92,skipBytes:0,createImageBitmapFn,documentObj});
 }
 let bmp;
 try{
  bmp=await createImageBitmapFn(file);
 }catch{
  throw Error('อ่านรูปไม่ได้ กรุณาเลือกไฟล์ JPG, PNG หรือ WebP ที่สมบูรณ์');
 }
 const w=Number(bmp?.width)||0,h=Number(bmp?.height)||0,longest=Math.max(w,h);
 if(longest<=maxEdge){
  bmp?.close?.();
  return {blob:file,name:file?.name||'photo.jpg',size:file?.size||0,optimized:false};
 }
 const scale=Math.min(1,maxEdge/Math.max(1,longest));
 const tw=Math.max(1,Math.round(w*scale)),th=Math.max(1,Math.round(h*scale));
 const canvas=documentObj.createElement('canvas');
 canvas.width=tw;canvas.height=th;
 try{
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#ffffff';
  ctx.fillRect(0,0,tw,th);
  ctx.drawImage(bmp,0,0,tw,th);
  const out=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.92));
  if(out&&out.size>0)return {blob:out,name:file?.name||'photo.jpg',size:out.size,optimized:true};
  return {blob:file,name:file?.name||'photo.jpg',size:file?.size||0,optimized:false};
 }finally{
  canvas.width=1;canvas.height=1;
  bmp?.close?.();
 }
}

export async function extractAICutout(file,{model='isnet_quint8',maxEdge=1600,onProgress,removeBackgroundFn,createImageBitmapFn=globalThis.createImageBitmap,documentObj=globalThis.document}={}){
 onProgress?.({label:'กำลังเตรียมภาพก่อนตัดพื้นหลัง',percent:5});
 const prepared=await downscaleForAI(file,{maxEdge,createImageBitmapFn,documentObj});
 const removeBg=removeBackgroundFn||(await loadBackgroundRemover()).removeBackground;
 const cutoutBlob=await removeBg(prepared.blob,{
  model,
  device:'cpu',
  output:{format:'image/png',quality:0.92},
  progress:(key,current,total)=>onProgress?.(formatStudioProgress(key,current,total))
 });
 if(!cutoutBlob||!cutoutBlob.size)throw Error('ตัดพื้นหลังไม่สำเร็จ กรุณาลองอีกครั้ง');
 let bmp;
 try{
  bmp=await createImageBitmapFn(cutoutBlob);
  return {cutoutBlob,width:Number(bmp?.width)||0,height:Number(bmp?.height)||0};
 }finally{
  bmp?.close?.();
 }
}

export async function composeStudioOutput(cutoutBlob,{output='studio-white',autoCenter=true,shadow=true,studioLight=false,maxEdge=1600,quality=0.90,baseName='photo.jpg',createImageBitmapFn=globalThis.createImageBitmap,documentObj=globalThis.document}={}){
 let bmp;
 try{
  bmp=await createImageBitmapFn(cutoutBlob);
 }catch{
  throw Error('อ่านภาพที่ตัดพื้นหลังแล้วไม่สำเร็จ');
 }
 const srcW=Math.max(1,Number(bmp?.width)||0),srcH=Math.max(1,Number(bmp?.height)||0);
 const srcCanvas=documentObj.createElement('canvas');
 srcCanvas.width=srcW;srcCanvas.height=srcH;
 const outCanvas=documentObj.createElement('canvas');
 try{
  const srcCtx=srcCanvas.getContext('2d');
  srcCtx.drawImage(bmp,0,0,srcW,srcH);
  const imgData=srcCtx.getImageData(0,0,srcW,srcH);
  const bounds=measureAlphaBounds(imgData.data,srcW,srcH);
  if(bounds.empty){
   throw Error('AI ตรวจจับตัวสินค้าไม่ชัดเจน กรุณาลองใช้ภาพต้นฉบับหรือปรับฉากขาวเร็ว');
  }
  if(studioLight){
   applyStudioLighting(imgData.data);
   srcCtx.putImageData(imgData,0,0);
  }

  const layout=computeStudioLayout(srcW,srcH,bounds,{autoCenter,maxEdge});
  outCanvas.width=layout.canvasW;
  outCanvas.height=layout.canvasH;
  const outCtx=outCanvas.getContext('2d');

  if(output==='studio-white'){
   outCtx.fillStyle='#ffffff';
   outCtx.fillRect(0,0,layout.canvasW,layout.canvasH);
   if(shadow){
    const {cx,cy,rx,ry}=layout.shadow;
    outCtx.save();
    outCtx.translate(cx,cy);
    outCtx.scale(1,ry/Math.max(1,rx));
    const grad=outCtx.createRadialGradient(0,0,0,0,0,rx);
    grad.addColorStop(0,'rgba(15, 23, 42, 0.16)');
    grad.addColorStop(0.55,'rgba(15, 23, 42, 0.06)');
    grad.addColorStop(1,'rgba(15, 23, 42, 0)');
    outCtx.fillStyle=grad;
    outCtx.beginPath();
    outCtx.arc(0,0,rx,0,Math.PI*2);
    outCtx.fill();
    outCtx.restore();
   }
  }else{
   outCtx.clearRect(0,0,layout.canvasW,layout.canvasH);
  }

  outCtx.drawImage(srcCanvas,layout.sx,layout.sy,layout.sw,layout.sh,layout.dx,layout.dy,layout.dw,layout.dh);
  const mime=output==='transparent'?'image/png':'image/jpeg';
  const blob=await new Promise(resolve=>outCanvas.toBlob(resolve,mime,output==='transparent'?undefined:quality));
  if(!blob||!blob.size)throw Error('สร้างไฟล์ภาพสตูดิโอไม่สำเร็จ');
  return {
   blob,
   name:studioFilename(baseName,output),
   size:blob.size,
   output,
   width:layout.canvasW,
   height:layout.canvasH
  };
 }finally{
  srcCanvas.width=1;srcCanvas.height=1;
  outCanvas.width=1;outCanvas.height=1;
  bmp?.close?.();
 }
}

export async function processFastWhiteBackdrop(file,{studioLight=false,maxEdge=1600,quality=0.90,createImageBitmapFn=globalThis.createImageBitmap,documentObj=globalThis.document}={}){
 let bmp;
 try{
  bmp=await createImageBitmapFn(file);
 }catch{
  throw Error('อ่านรูปไม่ได้ กรุณาเลือกไฟล์ JPG, PNG หรือ WebP ที่สมบูรณ์');
 }
 const w=Math.max(1,Number(bmp?.width)||0),h=Math.max(1,Number(bmp?.height)||0);
 const scale=Math.min(1,maxEdge/Math.max(w,h));
 const tw=Math.max(1,Math.round(w*scale)),th=Math.max(1,Math.round(h*scale));
 const canvas=documentObj.createElement('canvas');
 canvas.width=tw;canvas.height=th;
 try{
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#ffffff';
  ctx.fillRect(0,0,tw,th);
  ctx.drawImage(bmp,0,0,tw,th);
  const imgData=ctx.getImageData(0,0,tw,th);
  cleanLightBackdropPixels(imgData.data,tw,th);
  if(studioLight)applyStudioLighting(imgData.data,{brightness:1.05,contrast:1.04});
  ctx.putImageData(imgData,0,0);
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
  if(!blob||!blob.size)throw Error('ปรับฉากขาวเร็วไม่สำเร็จ');
  return {
   blob,
   name:studioFilename(file?.name||'photo.jpg','fast-white'),
   size:blob.size,
   output:'fast-white',
   width:tw,
   height:th
  };
 }finally{
  canvas.width=1;canvas.height=1;
  bmp?.close?.();
 }
}

export async function processStudioPhoto(file,options={}){
 const prefs=normalizeStudioSettings(options);
 const output=options.output||prefs.output;
 if(output==='original'){
  const optimized=await optimizePhoto(file,{createImageBitmapFn:options.createImageBitmapFn,documentObj:options.documentObj});
  return {...optimized,output:'original'};
 }
 if(output==='fast-white'){
  return processFastWhiteBackdrop(file,options);
 }
 const {cutoutBlob}=await extractAICutout(file,{
  model:prefs.model,
  maxEdge:options.maxEdge||1600,
  onProgress:options.onProgress,
  removeBackgroundFn:options.removeBackgroundFn,
  createImageBitmapFn:options.createImageBitmapFn,
  documentObj:options.documentObj
 });
 return composeStudioOutput(cutoutBlob,{
  output,
  autoCenter:prefs.autoCenter,
  shadow:prefs.shadow,
  studioLight:prefs.studioLight,
  maxEdge:options.maxEdge||1600,
  quality:options.quality||0.90,
  baseName:file?.name||'photo.jpg',
  createImageBitmapFn:options.createImageBitmapFn,
  documentObj:options.documentObj
 });
}
