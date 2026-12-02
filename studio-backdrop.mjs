import {optimizePhoto} from './photo-optimize.mjs?v=20261202manualsave';

export const STUDIO_MODEL_VERSION=2;
export const STUDIO_MODE_VERSION=2;
export const STUDIO_DEFAULTS=Object.freeze({
 mode:'off',
 modeVersion:STUDIO_MODE_VERSION,
 output:'studio-white',
 model:'u2netp',
 modelVersion:STUDIO_MODEL_VERSION,
 autoCenter:true,
 shadow:true,
 studioLight:false
});

const VALID_MODES=new Set(['ask','auto-white','off']);
const VALID_OUTPUTS=new Set(['studio-white','transparent','fast-white','original']);
const VALID_MODELS=new Set(['u2netp','isnet_quint8','isnet_fp16']);
const IMGLY_CDN_URLS=[
 'https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm',
 'https://esm.sh/@imgly/background-removal@1.7.0'
];
const ORT_CDN_URL='https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/ort.webgpu.min.mjs';
const ORT_WASM_PATH='https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/';
const U2NETP_URLS=[
 'https://huggingface.co/skillsafe-ai/u2netp/resolve/main/u2netp.onnx',
 'https://huggingface.co/tomjackson2023/rembg/resolve/main/u2netp.onnx'
];
const U2NETP_SIZE=320;
const AI_CACHE_NAME='pim-studio-ai-v1';

let removerPromise=null;
let ortPromise=null;
let u2netpSessionPromise=null;
let webgpuSupportPromise=null;
const warmedModels=new Set();

export function normalizeStudioSettings(raw={}){
 const src=raw&&typeof raw==='object'?raw:{};
 const prevVersion=Number(src.modelVersion)||0;
 const prevModeVersion=Number(src.modeVersion)||0;
 let model=VALID_MODELS.has(src.model)?src.model:STUDIO_DEFAULTS.model;
 // Automatically migrate v1 default (slow CPU ISNet) to fast u2netp.
 if(prevVersion<STUDIO_MODEL_VERSION&&model==='isnet_quint8'){
  model='u2netp';
 }
 // Reset pre-v2 persisted mode (previously defaulted to 'ask') to 'off' on all devices
 // so every device starts in original mode until the user explicitly selects another mode.
 const mode=prevModeVersion<STUDIO_MODE_VERSION
  ?STUDIO_DEFAULTS.mode
  :(VALID_MODES.has(src.mode)?src.mode:STUDIO_DEFAULTS.mode);
 return {
  mode,
  modeVersion:STUDIO_MODE_VERSION,
  output:VALID_OUTPUTS.has(src.output)?src.output:STUDIO_DEFAULTS.output,
  model,
  modelVersion:STUDIO_MODEL_VERSION,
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

export function prepareU2NetTensor(rgba,size=U2NETP_SIZE){
 const area=size*size;
 const out=new Float32Array(area*3);
 const meanR=0.485,meanG=0.456,meanB=0.406;
 const invStdR=1/0.229,invStdG=1/0.224,invStdB=1/0.225;
 const inv255=1/255;
 for(let i=0;i<area;i++){
  const o=i*4;
  out[i]=(rgba[o]*inv255-meanR)*invStdR;
  out[area+i]=(rgba[o+1]*inv255-meanG)*invStdG;
  out[area*2+i]=(rgba[o+2]*inv255-meanB)*invStdB;
 }
 return out;
}

export function extractU2NetMask(rawPrediction,length=U2NETP_SIZE*U2NETP_SIZE){
 const n=Math.min(length,rawPrediction?.length||0);
 const out=new Uint8ClampedArray(n);
 if(!n)return out;
 let min=Infinity,max=-Infinity;
 for(let i=0;i<n;i++){
  const v=rawPrediction[i];
  if(v<min)min=v;
  if(v>max)max=v;
 }
 const span=max-min;
 if(!(span>1e-4))return out;
 const lo=0.08,hi=0.92,invBand=1/(hi-lo);
 for(let i=0;i<n;i++){
  const norm=(rawPrediction[i]-min)/span;
  if(norm<=lo)out[i]=0;
  else if(norm>=hi)out[i]=255;
  else out[i]=Math.round((norm-lo)*invBand*255);
 }
 return out;
}

export function boxMean2D(src,width,height,radius,tmpBuf){
 const n=width*height;
 const r=Math.max(1,radius|0);
 const tmp=tmpBuf&&tmpBuf.length>=n?tmpBuf:new Float32Array(n);
 const dst=new Float32Array(n);
 const prefix=new Float64Array(Math.max(width,height)+1);

 for(let y=0;y<height;y++){
  const row=y*width;
  prefix[0]=0;
  for(let x=0;x<width;x++)prefix[x+1]=prefix[x]+src[row+x];
  for(let x=0;x<width;x++){
   const l=x-r<0?0:x-r;
   const ri=x+r>=width?width-1:x+r;
   tmp[row+x]=(prefix[ri+1]-prefix[l])/(ri-l+1);
  }
 }

 for(let x=0;x<width;x++){
  prefix[0]=0;
  for(let y=0;y<height;y++)prefix[y+1]=prefix[y]+tmp[y*width+x];
  for(let y=0;y<height;y++){
   const t=y-r<0?0:y-r;
   const b=y+r>=height?height-1:y+r;
   dst[y*width+x]=(prefix[b+1]-prefix[t])/(b-t+1);
  }
 }
 return dst;
}

function bilinearSample(grid,gw,gh,fx,fy){
 const x0=Math.max(0,Math.min(gw-1,Math.floor(fx)));
 const y0=Math.max(0,Math.min(gh-1,Math.floor(fy)));
 const x1=Math.min(gw-1,x0+1);
 const y1=Math.min(gh-1,y0+1);
 const tx=Math.max(0,Math.min(1,fx-x0));
 const ty=Math.max(0,Math.min(1,fy-y0));
 const r0=y0*gw,r1=y1*gw;
 const v0=grid[r0+x0]*(1-tx)+grid[r0+x1]*tx;
 const v1=grid[r1+x0]*(1-tx)+grid[r1+x1]*tx;
 return v0*(1-ty)+v1*ty;
}

export function guidedFilterAlpha(rgba,width,height,alphaBytes,{radius=5,eps=0.0025}={}){
 const w=Math.max(0,width|0),h=Math.max(0,height|0);
 const total=w*h;
 if(!rgba||!alphaBytes||!total||rgba.length<total*4||alphaBytes.length<total){
  return alphaBytes||new Uint8ClampedArray(0);
 }
 if(w<4||h<4)return new Uint8ClampedArray(alphaBytes);

 // Fast Guided Filter: subsample when frame exceeds ~400k px, then apply linear model at full res.
 const longest=Math.max(w,h);
 const sub=total>400000?Math.max(2,Math.ceil(longest/640)):1;
 const sw=Math.max(2,Math.round(w/sub));
 const sh=Math.max(2,Math.round(h/sub));
 const sTotal=sw*sh;
 const sr=Math.max(1,Math.round(radius/sub));

 const subI=new Float32Array(sTotal);
 const subP=new Float32Array(sTotal);
 const inv255=1/255;

 if(sub===1){
  for(let i=0;i<total;i++){
   const o=i*4;
   subI[i]=(0.299*rgba[o]+0.587*rgba[o+1]+0.114*rgba[o+2])*inv255;
   subP[i]=alphaBytes[i]*inv255;
  }
 }else{
  const sxScale=w/sw,syScale=h/sh;
  for(let sy=0;sy<sh;sy++){
   const y=Math.min(h-1,Math.floor((sy+0.5)*syScale));
   for(let sx=0;sx<sw;sx++){
    const x=Math.min(w-1,Math.floor((sx+0.5)*sxScale));
    const idx=y*w+x,o=idx*4,si=sy*sw+sx;
    subI[si]=(0.299*rgba[o]+0.587*rgba[o+1]+0.114*rgba[o+2])*inv255;
    subP[si]=alphaBytes[idx]*inv255;
   }
  }
 }

 const tmp=new Float32Array(sTotal);
 const meanI=boxMean2D(subI,sw,sh,sr,tmp);
 const meanP=boxMean2D(subP,sw,sh,sr,tmp);
 const ii=new Float32Array(sTotal);
 const ip=new Float32Array(sTotal);
 for(let i=0;i<sTotal;i++){
  ii[i]=subI[i]*subI[i];
  ip[i]=subI[i]*subP[i];
 }
 const corrI=boxMean2D(ii,sw,sh,sr,tmp);
 const corrIP=boxMean2D(ip,sw,sh,sr,tmp);

 const a=new Float32Array(sTotal);
 const b=new Float32Array(sTotal);
 for(let i=0;i<sTotal;i++){
  const varI=Math.max(0,corrI[i]-meanI[i]*meanI[i]);
  const covIP=corrIP[i]-meanI[i]*meanP[i];
  a[i]=covIP/(varI+eps);
  b[i]=meanP[i]-a[i]*meanI[i];
 }
 const meanA=boxMean2D(a,sw,sh,sr,tmp);
 const meanB=boxMean2D(b,sw,sh,sr,tmp);

 const out=new Uint8ClampedArray(total);
 const lo=0.08,hi=0.92,invBand=1/(hi-lo);
 if(sub===1){
  for(let i=0;i<total;i++){
   const q=meanA[i]*subI[i]+meanB[i];
   if(q<=lo)out[i]=0;
   else if(q>=hi)out[i]=255;
   else out[i]=Math.round((q-lo)*invBand*255);
  }
 }else{
  const rx=(sw-1)/Math.max(1,w-1),ry=(sh-1)/Math.max(1,h-1);
  for(let y=0;y<h;y++){
   const fy=y*ry,rowOff=y*w;
   for(let x=0;x<w;x++){
    const idx=rowOff+x,o=idx*4;
    const I=(0.299*rgba[o]+0.587*rgba[o+1]+0.114*rgba[o+2])*inv255;
    const fx=x*rx;
    const ma=bilinearSample(meanA,sw,sh,fx,fy);
    const mb=bilinearSample(meanB,sw,sh,fx,fy);
    const q=ma*I+mb;
    if(q<=lo)out[idx]=0;
    else if(q>=hi)out[idx]=255;
    else out[idx]=Math.round((q-lo)*invBand*255);
   }
  }
 }
 return out;
}

export function applyAlphaMaskToRgba(rgba,alphaBytes){
 if(!rgba||!alphaBytes)return rgba;
 const pixels=Math.min(alphaBytes.length,Math.floor(rgba.length/4));
 for(let i=0;i<pixels;i++){
  rgba[i*4+3]=alphaBytes[i];
 }
 return rgba;
}

export function formatStudioProgress(key='',current=0,total=0){
 const ratio=total>0?Math.max(0,Math.min(1,current/total)):0;
 const percent=Math.round(ratio*100);
 if(String(key).startsWith('fetch:')){
  return {label:'กำลังดาวน์โหลดโมเดล AI (ครั้งแรกครั้งเดียว)',percent};
 }
 return {label:'กำลังตัดพื้นหลังด้วย AI',percent};
}

export async function detectWebGPU(nav=globalThis.navigator){
 if(nav===globalThis.navigator&&webgpuSupportPromise)return webgpuSupportPromise;
 const check=async()=>{
  try{
   if(!nav?.gpu?.requestAdapter)return false;
   const adapter=await nav.gpu.requestAdapter();
   return !!adapter;
  }catch{
   return false;
  }
 };
 if(nav===globalThis.navigator){
  webgpuSupportPromise=check();
  return webgpuSupportPromise;
 }
 return check();
}

export async function loadOnnxRuntime({importFn=u=>import(u),url=ORT_CDN_URL}={}){
 const isDefault=url===ORT_CDN_URL&&importFn.toString()==='u=>import(u)';
 if(isDefault&&ortPromise)return ortPromise;
 const load=async()=>{
  const mod=await importFn(url);
  const ort=mod?.InferenceSession?mod:mod?.default;
  if(!ort?.InferenceSession||!ort?.Tensor)throw Error('โหลด ONNX Runtime ไม่สำเร็จ');
  if(ort.env?.wasm){
   ort.env.wasm.wasmPaths=ORT_WASM_PATH;
   ort.env.wasm.numThreads=globalThis.crossOriginIsolated?Math.min(4,globalThis.navigator?.hardwareConcurrency||2):1;
   ort.env.wasm.proxy=false;
  }
  return ort;
 };
 if(isDefault){
  ortPromise=load().catch(e=>{ortPromise=null;throw e;});
  return ortPromise;
 }
 return load();
}

export async function fetchU2NetModelBytes({onProgress,fetchFn=globalThis.fetch,cachesObj=globalThis.caches,urls=U2NETP_URLS}={}){
 const cacheKey=urls[0];
 let cache=null;
 try{
  if(cachesObj?.open){
   cache=await cachesObj.open(AI_CACHE_NAME);
   const hit=await cache.match(cacheKey);
   if(hit){
    onProgress?.({label:'กำลังเปิดโมเดล AI จากแคชในเครื่อง',percent:55});
    return new Uint8Array(await hit.arrayBuffer());
   }
  }
 }catch{/* CacheStorage may be blocked in private browsing; continue with network fetch. */}

 let lastError;
 for(const url of urls){
  try{
   onProgress?.({label:'กำลังดาวน์โหลดโมเดล AI เร็วพิเศษ (~4.6 MB)',percent:10});
   const response=await fetchFn(url);
   if(!response?.ok)throw Error('HTTP '+(response?.status||'error'));
   const total=Number(response.headers?.get?.('content-length'))||4574861;
   let bytes;
   if(response.body?.getReader){
    const reader=response.body.getReader();
    const chunks=[];
    let received=0;
    while(true){
     const {done,value}=await reader.read();
     if(done)break;
     chunks.push(value);
     received+=value.byteLength;
     const pct=Math.min(85,10+Math.round((received/Math.max(1,total))*75));
     onProgress?.({label:'กำลังดาวน์โหลดโมเดล AI เร็วพิเศษ (~4.6 MB)',percent:pct});
    }
    bytes=new Uint8Array(received);
    let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
   }else{
    bytes=new Uint8Array(await response.arrayBuffer());
   }
   try{
    if(cache&&typeof Response==='function'){
     await cache.put(cacheKey,new Response(bytes,{headers:{'content-type':'application/octet-stream'}}));
    }
   }catch{/* Ignore cache quota errors. */}
   return bytes;
  }catch(e){
   lastError=e;
  }
 }
 throw Error('ดาวน์โหลดโมเดล AI เร็วพิเศษไม่สำเร็จ (ตรวจสอบอินเทอร์เน็ต): '+(lastError?.message||''));
}

export async function getU2NetSession({onProgress,loadOrtFn=loadOnnxRuntime,fetchModelFn=fetchU2NetModelBytes,detectWebGPUFn=detectWebGPU}={}){
 const isDefault=loadOrtFn===loadOnnxRuntime&&fetchModelFn===fetchU2NetModelBytes&&detectWebGPUFn===detectWebGPU;
 if(isDefault&&u2netpSessionPromise)return u2netpSessionPromise;
 const init=async()=>{
  const [ort,modelBytes,hasGpu]=await Promise.all([
   loadOrtFn(),
   fetchModelFn({onProgress}),
   detectWebGPUFn()
  ]);
  onProgress?.({label:'กำลังเตรียมเอนจิน AI',percent:88});
  if(hasGpu){
   try{
    const session=await ort.InferenceSession.create(modelBytes,{
     executionProviders:['webgpu','wasm'],
     graphOptimizationLevel:'all'
    });
    return {ort,session,provider:'webgpu'};
   }catch{/* Fall back to WASM when GPU shader compilation fails on device. */}
  }
  const session=await ort.InferenceSession.create(modelBytes,{
   executionProviders:['wasm'],
   graphOptimizationLevel:'all'
  });
  return {ort,session,provider:'wasm'};
 };
 if(isDefault){
  u2netpSessionPromise=init().catch(e=>{u2netpSessionPromise=null;throw e;});
  return u2netpSessionPromise;
 }
 return init();
}

export async function loadBackgroundRemover({importFn=u=>import(u),urls=IMGLY_CDN_URLS}={}){
 const isDefault=urls===IMGLY_CDN_URLS&&importFn.toString()==='u=>import(u)';
 if(isDefault&&removerPromise)return removerPromise;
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
 if(isDefault){
  removerPromise=load().catch(e=>{removerPromise=null;throw e;});
  return removerPromise;
 }
 return load();
}

export async function preloadStudioModel({model='u2netp',onProgress,loadFn=loadBackgroundRemover,getU2NetSessionFn=getU2NetSession}={}){
 if(model==='u2netp'){
  await getU2NetSessionFn({onProgress});
  onProgress?.({label:'พร้อมใช้งาน',percent:100});
  return;
 }
 const mod=await loadFn();
 if(typeof mod.preload!=='function')return;
 const device=(await detectWebGPU())?'gpu':'cpu';
 try{
  await mod.preload({
   model,
   device,
   progress:(key,current,total)=>onProgress?.(formatStudioProgress(key,current,total))
  });
 }catch(e){
  if(device==='gpu'){
   await mod.preload({
    model,
    device:'cpu',
    progress:(key,current,total)=>onProgress?.(formatStudioProgress(key,current,total))
   });
   return;
  }
  throw e;
 }
}

export function warmupStudioModel(model='u2netp'){
 if(warmedModels.has(model))return;
 warmedModels.add(model);
 preloadStudioModel({model}).catch(()=>{warmedModels.delete(model);});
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

function makeImageData(data,width,height){
 if(typeof ImageData==='function')return new ImageData(data,width,height);
 return {data,width,height};
}

function upscaleMaskCanvas(mask320,targetW,targetH,documentObj){
 const small=documentObj.createElement('canvas');
 small.width=U2NETP_SIZE;small.height=U2NETP_SIZE;
 const large=documentObj.createElement('canvas');
 large.width=targetW;large.height=targetH;
 try{
  const sCtx=small.getContext('2d');
  const rgba320=new Uint8ClampedArray(U2NETP_SIZE*U2NETP_SIZE*4);
  for(let i=0;i<mask320.length;i++){
   const v=mask320[i],o=i*4;
   rgba320[o]=v;rgba320[o+1]=v;rgba320[o+2]=v;rgba320[o+3]=255;
  }
  sCtx.putImageData(makeImageData(rgba320,U2NETP_SIZE,U2NETP_SIZE),0,0);
  const lCtx=large.getContext('2d');
  lCtx.imageSmoothingEnabled=true;
  if('imageSmoothingQuality' in lCtx)lCtx.imageSmoothingQuality='high';
  lCtx.drawImage(small,0,0,targetW,targetH);
  const upRgba=lCtx.getImageData(0,0,targetW,targetH).data;
  const out=new Uint8ClampedArray(targetW*targetH);
  for(let i=0;i<out.length;i++)out[i]=upRgba[i*4];
  return out;
 }finally{
  small.width=1;small.height=1;
  large.width=1;large.height=1;
 }
}

async function extractU2NetCutout(file,{maxEdge=1600,onProgress,getU2NetSessionFn=getU2NetSession,createImageBitmapFn=globalThis.createImageBitmap,documentObj=globalThis.document}={}){
 const started=Date.now();
 onProgress?.({label:'กำลังเตรียมภาพ',percent:6});
 let bmp;
 try{
  bmp=await createImageBitmapFn(file);
 }catch{
  throw Error('อ่านรูปไม่ได้ กรุณาเลือกไฟล์ JPG, PNG หรือ WebP ที่สมบูรณ์');
 }
 const origW=Math.max(1,Number(bmp?.width)||0),origH=Math.max(1,Number(bmp?.height)||0);
 const scale=Math.min(1,maxEdge/Math.max(origW,origH));
 const srcW=Math.max(1,Math.round(origW*scale)),srcH=Math.max(1,Math.round(origH*scale));

 const srcCanvas=documentObj.createElement('canvas');
 srcCanvas.width=srcW;srcCanvas.height=srcH;
 const smallCanvas=documentObj.createElement('canvas');
 smallCanvas.width=U2NETP_SIZE;smallCanvas.height=U2NETP_SIZE;

 let rgba,rgba320;
 try{
  const sCtx=srcCanvas.getContext('2d');
  sCtx.fillStyle='#ffffff';
  sCtx.fillRect(0,0,srcW,srcH);
  sCtx.drawImage(bmp,0,0,srcW,srcH);
  rgba=new Uint8ClampedArray(sCtx.getImageData(0,0,srcW,srcH).data);

  const mCtx=smallCanvas.getContext('2d');
  mCtx.imageSmoothingEnabled=true;
  if('imageSmoothingQuality' in mCtx)mCtx.imageSmoothingQuality='high';
  mCtx.drawImage(srcCanvas,0,0,U2NETP_SIZE,U2NETP_SIZE);
  rgba320=mCtx.getImageData(0,0,U2NETP_SIZE,U2NETP_SIZE).data;
 }finally{
  srcCanvas.width=1;srcCanvas.height=1;
  smallCanvas.width=1;smallCanvas.height=1;
  bmp?.close?.();
 }

 const {ort,session,provider}=await getU2NetSessionFn({onProgress});
 onProgress?.({label:'กำลังตัดพื้นหลังด้วย AI',percent:90});
 const inputData=prepareU2NetTensor(rgba320,U2NETP_SIZE);
 const inputName=session.inputNames?.[0]||'input.1';
 const outputName=session.outputNames?.[0]||'1959';
 const inputTensor=new ort.Tensor('float32',inputData,[1,3,U2NETP_SIZE,U2NETP_SIZE]);
 let outputs;
 try{
  outputs=await session.run({[inputName]:inputTensor});
  const pred=outputs?.[outputName]||outputs?.[Object.keys(outputs||{})[0]];
  if(!pred?.data)throw Error('ไม่ได้รับผลลัพธ์จากโมเดล AI');
  const mask320=extractU2NetMask(pred.data,U2NETP_SIZE*U2NETP_SIZE);
  onProgress?.({label:'กำลังเก็บขอบภาพให้คมชัด',percent:96});
  const coarseAlpha=upscaleMaskCanvas(mask320,srcW,srcH,documentObj);
  const refinedAlpha=guidedFilterAlpha(rgba,srcW,srcH,coarseAlpha,{radius:6,eps:0.0025});
  applyAlphaMaskToRgba(rgba,refinedAlpha);
  return {
   cutoutData:{data:rgba,width:srcW,height:srcH},
   width:srcW,
   height:srcH,
   engine:'u2netp',
   provider,
   durationMs:Date.now()-started
  };
 }finally{
  inputTensor?.dispose?.();
  if(outputs){
   for(const tensor of Object.values(outputs))tensor?.dispose?.();
  }
 }
}

export async function extractAICutout(file,{model='u2netp',maxEdge=1600,onProgress,removeBackgroundFn,getU2NetSessionFn=getU2NetSession,createImageBitmapFn=globalThis.createImageBitmap,documentObj=globalThis.document}={}){
 if(model==='u2netp'&&!removeBackgroundFn){
  return extractU2NetCutout(file,{maxEdge,onProgress,getU2NetSessionFn,createImageBitmapFn,documentObj});
 }
 const started=Date.now();
 onProgress?.({label:'กำลังเตรียมภาพก่อนตัดพื้นหลัง',percent:5});
 const prepared=await downscaleForAI(file,{maxEdge,createImageBitmapFn,documentObj});
 const removeBg=removeBackgroundFn||(await loadBackgroundRemover()).removeBackground;
 const canGpu=!removeBackgroundFn&&(await detectWebGPU());
 const runImgly=device=>removeBg(prepared.blob,{
  model:model==='u2netp'?'isnet_quint8':model,
  device,
  output:{format:'image/png',quality:0.92},
  progress:(key,current,total)=>onProgress?.(formatStudioProgress(key,current,total))
 });
 let cutoutBlob,provider=canGpu?'gpu':'cpu';
 try{
  cutoutBlob=await runImgly(provider);
 }catch(e){
  if(provider==='gpu'){
   provider='cpu';
   cutoutBlob=await runImgly('cpu');
  }else throw e;
 }
 if(!cutoutBlob||!cutoutBlob.size)throw Error('ตัดพื้นหลังไม่สำเร็จ กรุณาลองอีกครั้ง');
 let bmp;
 try{
  bmp=await createImageBitmapFn(cutoutBlob);
  return {
   cutoutBlob,
   width:Number(bmp?.width)||0,
   height:Number(bmp?.height)||0,
   engine:model,
   provider,
   durationMs:Date.now()-started
  };
 }finally{
  bmp?.close?.();
 }
}

export async function composeStudioOutput(cutout,{output='studio-white',autoCenter=true,shadow=true,studioLight=false,maxEdge=1600,quality=0.90,baseName='photo.jpg',createImageBitmapFn=globalThis.createImageBitmap,documentObj=globalThis.document}={}){
 const isMemoryCutout=Boolean(cutout&&cutout.data&&cutout.width&&cutout.height);
 let bmp=null,srcW,srcH;
 if(isMemoryCutout){
  srcW=Math.max(1,Number(cutout.width)|0);
  srcH=Math.max(1,Number(cutout.height)|0);
 }else{
  try{
   bmp=await createImageBitmapFn(cutout);
  }catch{
   throw Error('อ่านภาพที่ตัดพื้นหลังแล้วไม่สำเร็จ');
  }
  srcW=Math.max(1,Number(bmp?.width)||0);
  srcH=Math.max(1,Number(bmp?.height)||0);
 }

 const srcCanvas=documentObj.createElement('canvas');
 srcCanvas.width=srcW;srcCanvas.height=srcH;
 const outCanvas=documentObj.createElement('canvas');
 try{
  const srcCtx=srcCanvas.getContext('2d');
  let pixels;
  if(isMemoryCutout){
   // Clone pixel data so toggling lighting never mutates the cached cutout.
   pixels=new Uint8ClampedArray(cutout.data);
   const bounds=measureAlphaBounds(pixels,srcW,srcH);
   if(bounds.empty){
    throw Error('AI ตรวจจับตัวสินค้าไม่ชัดเจน กรุณาลองใช้ภาพต้นฉบับหรือปรับฉากขาวเร็ว');
   }
   if(studioLight)applyStudioLighting(pixels);
   srcCtx.putImageData(makeImageData(pixels,srcW,srcH),0,0);
   var detectedBounds=bounds;
  }else{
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
   var detectedBounds=bounds;
  }

  const layout=computeStudioLayout(srcW,srcH,detectedBounds,{autoCenter,maxEdge});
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
 const extracted=await extractAICutout(file,{
  model:options.model||prefs.model,
  maxEdge:options.maxEdge||1600,
  onProgress:options.onProgress,
  removeBackgroundFn:options.removeBackgroundFn,
  getU2NetSessionFn:options.getU2NetSessionFn,
  createImageBitmapFn:options.createImageBitmapFn,
  documentObj:options.documentObj
 });
 return composeStudioOutput(extracted.cutoutData||extracted.cutoutBlob,{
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
