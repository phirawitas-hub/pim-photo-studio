import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {
 STUDIO_DEFAULTS,
 STUDIO_MODEL_VERSION,
 STUDIO_MODE_VERSION,
 normalizeStudioSettings,
 studioFilename,
 measureAlphaBounds,
 computeStudioLayout,
 applyStudioLighting,
 cleanLightBackdropPixels,
 prepareU2NetTensor,
 extractU2NetMask,
 guidedFilterAlpha,
 applyAlphaMaskToRgba,
 formatStudioProgress,
 fetchU2NetModelBytes,
 getU2NetSession,
 composeStudioOutput,
 processStudioPhoto
} from '../studio-backdrop.mjs';

function makeCanvasDoc(initialRgba,width,height){
 const created=[];
 return {
  created,
  createElement:()=>{
   let rgba=new Uint8ClampedArray(initialRgba||width*height*4);
   const ops=[];
   const ctx={
    fillStyle:'',
    imageSmoothingEnabled:true,
    imageSmoothingQuality:'high',
    fillRect:(x,y,w,h)=>ops.push(['fillRect',ctx.fillStyle,x,y,w,h]),
    clearRect:(x,y,w,h)=>ops.push(['clearRect',x,y,w,h]),
    drawImage:(_,sx,sy,sw,sh,dx,dy,dw,dh)=>ops.push(['drawImage',sx,sy,sw,sh,dx,dy,dw,dh]),
    getImageData:(_,__,gw,gh)=>{
     const need=(gw||canvas.width)*(gh||canvas.height)*4;
     if(rgba.length<need){
      const next=new Uint8ClampedArray(need);
      next.set(rgba);
      rgba=next;
     }
     return {data:rgba,width:gw||canvas.width,height:gh||canvas.height};
    },
    putImageData:img=>{rgba=new Uint8ClampedArray(img.data);ops.push(['putImageData',img.width,img.height]);},
    save:()=>ops.push(['save']),
    restore:()=>ops.push(['restore']),
    translate:(x,y)=>ops.push(['translate',x,y]),
    scale:(x,y)=>ops.push(['scale',x,y]),
    beginPath:()=>ops.push(['beginPath']),
    arc:(x,y,r)=>ops.push(['arc',x,y,r]),
    fill:()=>ops.push(['fill']),
    createRadialGradient:()=>({addColorStop:()=>{}})
   };
   const canvas={
    width:width||0,
    height:height||0,
    ops,
    getContext:()=>ctx,
    toBlob:(cb,mime,q)=>{
     ops.push(['toBlob',mime,q,canvas.width,canvas.height]);
     cb({size:12345,type:mime,quality:q});
    }
   };
   created.push(canvas);
   return canvas;
  }
 };
}

test('normalizeStudioSettings defaults to off + fast u2netp, migrates v1 mode/model, and keeps explicit v2 choices',()=>{
 assert.deepEqual(normalizeStudioSettings(),STUDIO_DEFAULTS);
 assert.equal(STUDIO_DEFAULTS.mode,'off');
 assert.equal(STUDIO_DEFAULTS.modeVersion,STUDIO_MODE_VERSION);
 assert.equal(STUDIO_MODE_VERSION,2);
 assert.equal(STUDIO_DEFAULTS.model,'u2netp');

 // Legacy v1 settings (no modelVersion/modeVersion) migrate slow ISNet -> u2netp AND ask -> off.
 const migratedV1=normalizeStudioSettings({mode:'ask',output:'studio-white',model:'isnet_quint8'});
 assert.equal(migratedV1.mode,'off');
 assert.equal(migratedV1.modeVersion,STUDIO_MODE_VERSION);
 assert.equal(migratedV1.model,'u2netp');
 assert.equal(migratedV1.modelVersion,STUDIO_MODEL_VERSION);

 // Devices that already had modelVersion:2 earlier today (mode:'ask' or 'auto-white' without modeVersion) reset to 'off'.
 const migratedAsk=normalizeStudioSettings({mode:'ask',output:'studio-white',model:'u2netp',modelVersion:2});
 assert.equal(migratedAsk.mode,'off');
 assert.equal(migratedAsk.modeVersion,STUDIO_MODE_VERSION);
 const migratedAuto=normalizeStudioSettings({mode:'auto-white',output:'studio-white',model:'u2netp',modelVersion:2});
 assert.equal(migratedAuto.mode,'off');
 assert.equal(migratedAuto.modeVersion,STUDIO_MODE_VERSION);

 // Explicit v2 mode choices ('ask', 'auto-white', 'off') and explicit v2 models are preserved.
 assert.deepEqual(
  normalizeStudioSettings({mode:'ask',modeVersion:2,output:'transparent',model:'isnet_quint8',modelVersion:2,autoCenter:0,shadow:false,studioLight:1}),
  {mode:'ask',modeVersion:2,output:'transparent',model:'isnet_quint8',modelVersion:2,autoCenter:false,shadow:false,studioLight:true}
 );
 assert.equal(normalizeStudioSettings({mode:'auto-white',modeVersion:2}).mode,'auto-white');
 assert.equal(normalizeStudioSettings({mode:'off',modeVersion:2}).mode,'off');

 // Invalid v2 mode falls back to default 'off'.
 assert.equal(normalizeStudioSettings({mode:'bogus',modeVersion:2}).mode,'off');
});

test('studioFilename strips prior extensions/suffixes and picks expected extension',()=>{
 assert.equal(studioFilename('IMG_001.HEIC','studio-white'),'IMG_001-studio.jpg');
 assert.equal(studioFilename('IMG_001-studio.jpg','transparent'),'IMG_001-cutout.png');
 assert.equal(studioFilename('IMG_001-cutout.png','fast-white'),'IMG_001-studio.jpg');
 assert.equal(studioFilename('photo.webp','original'),'photo.webp');
});

test('measureAlphaBounds detects offset subject and flags empty or tiny masks',()=>{
 const w=20,h=20;
 const data=new Uint8ClampedArray(w*h*4);
 for(let y=4;y<=11;y++){
  for(let x=6;x<=15;x++){
   data[(y*w+x)*4+3]=255;
  }
 }
 const bounds=measureAlphaBounds(data,w,h);
 assert.equal(bounds.empty,false);
 assert.equal(bounds.minX,6);
 assert.equal(bounds.maxX,15);
 assert.equal(bounds.minY,4);
 assert.equal(bounds.maxY,11);
 assert.equal(bounds.boxWidth,10);
 assert.equal(bounds.boxHeight,8);

 const empty=measureAlphaBounds(new Uint8ClampedArray(w*h*4),w,h);
 assert.equal(empty.empty,true);

 const tiny=new Uint8ClampedArray(100*100*4);
 tiny[3]=255;
 assert.equal(measureAlphaBounds(tiny,100,100).empty,true);
});

test('computeStudioLayout centers and pads subject when autoCenter is enabled and preserves full frame when disabled',()=>{
 const bounds={minX:200,minY:100,maxX:799,maxY:699,boxWidth:600,boxHeight:600,empty:false};
 const centered=computeStudioLayout(1000,1000,bounds,{autoCenter:true,maxEdge:1600,marginRatio:0.1});
 assert.equal(centered.sx,200);
 assert.equal(centered.sy,100);
 assert.equal(centered.sw,600);
 assert.equal(centered.sh,600);
 assert.equal(centered.dx,Math.round((centered.canvasW-centered.dw)/2));
 assert.equal(centered.dy,Math.round((centered.canvasH-centered.dh)/2));
 assert.ok(centered.shadow.rx>0&&centered.shadow.ry>0);

 const uncentered=computeStudioLayout(2000,1000,bounds,{autoCenter:false,maxEdge:1600});
 assert.equal(uncentered.canvasW,1600);
 assert.equal(uncentered.canvasH,800);
 assert.equal(uncentered.sx,0);
 assert.equal(uncentered.dx,0);
});

test('applyStudioLighting lifts foreground RGB and ignores transparent pixels',()=>{
 const data=new Uint8ClampedArray([
  100,100,100,0,
  160,160,160,255
 ]);
 applyStudioLighting(data,{brightness:1.1,contrast:1.1});
 assert.deepEqual(Array.from(data.slice(0,4)),[100,100,100,0]);
 assert.ok(data[4]>160&&data[5]>160&&data[6]>160);
});

test('cleanLightBackdropPixels whitens border-connected light background without touching dark central product',()=>{
 const w=9,h=9;
 const data=new Uint8ClampedArray(w*h*4);
 for(let y=0;y<h;y++){
  for(let x=0;x<w;x++){
   const i=(y*w+x)*4;
   const isProduct=x>=3&&x<=5&&y>=3&&y<=5;
   const v=isProduct?35:218;
   data[i]=v;data[i+1]=v;data[i+2]=v;data[i+3]=255;
  }
 }
 cleanLightBackdropPixels(data,w,h,{tolerance:30,feather:20});
 assert.deepEqual(Array.from(data.slice(0,4)),[255,255,255,255]);
 const center=(4*w+4)*4;
 assert.deepEqual(Array.from(data.slice(center,center+3)),[35,35,35]);
});

test('prepareU2NetTensor normalizes RGB into NCHW float32 tensor and extractU2NetMask cleans haze',()=>{
 const rgba=new Uint8ClampedArray([
  255,0,0,255,
  0,255,0,255,
  0,0,255,255,
  0,0,0,255
 ]);
 const tensor=prepareU2NetTensor(rgba,2);
 assert.equal(tensor.length,12);
 assert.ok(Math.abs(tensor[0]-(1-0.485)/0.229)<1e-4);
 assert.ok(Math.abs(tensor[5]-(1-0.456)/0.224)<1e-4);
 assert.ok(Math.abs(tensor[10]-(1-0.406)/0.225)<1e-4);

 const mask=extractU2NetMask(new Float32Array([0.0,0.05,0.5,0.95,1.0]),5);
 assert.deepEqual(Array.from(mask),[0,0,128,255,255]);

 const flat=extractU2NetMask(new Float32Array([0.5,0.5,0.5,0.5]),4);
 assert.deepEqual(Array.from(flat),[0,0,0,0]);
});

test('guidedFilterAlpha sharpens soft mask along high-contrast product edge and applyAlphaMaskToRgba writes alpha only',()=>{
 const w=16,h=16;
 const rgba=new Uint8ClampedArray(w*h*4);
 const coarse=new Uint8ClampedArray(w*h);
 for(let y=0;y<h;y++){
  for(let x=0;x<w;x++){
   const idx=y*w+x,o=idx*4;
   const isObj=x>=8;
   const c=isObj?30:235;
   rgba[o]=c;rgba[o+1]=c;rgba[o+2]=c;rgba[o+3]=255;
   coarse[idx]=x<6?0:x>9?255:128;
  }
 }
 const refined=guidedFilterAlpha(rgba,w,h,coarse,{radius:3,eps:0.001});
 assert.equal(refined[8*w+2],0);
 assert.equal(refined[8*w+13],255);
 // Boundary pixel on background side (x=7) drops below object side (x=8)
 assert.ok(refined[8*w+7]<refined[8*w+8]);

 applyAlphaMaskToRgba(rgba,refined);
 assert.equal(rgba[(8*w+2)*4],235);
 assert.equal(rgba[(8*w+2)*4+3],0);
 assert.equal(rgba[(8*w+13)*4+3],255);
});

test('fetchU2NetModelBytes caches in CacheStorage and getU2NetSession falls back from WebGPU to WASM',async()=>{
 const store=new Map();
 const cachesObj={
  open:async()=>({
   match:async k=>store.get(k)||null,
   put:async(k,v)=>store.set(k,v)
  })
 };
 let fetchCalls=0;
 const fetchFn=async()=>{
  fetchCalls++;
  return {
   ok:true,
   headers:{get:()=>'4'},
   arrayBuffer:async()=>new Uint8Array([1,2,3,4]).buffer
  };
 };
 const first=await fetchU2NetModelBytes({fetchFn,cachesObj,urls:['https://example.test/u2netp.onnx']});
 assert.deepEqual(Array.from(first),[1,2,3,4]);
 assert.equal(fetchCalls,1);

 const second=await fetchU2NetModelBytes({fetchFn,cachesObj,urls:['https://example.test/u2netp.onnx']});
 assert.deepEqual(Array.from(second),[1,2,3,4]);
 assert.equal(fetchCalls,1);

 const attempts=[];
 const res=await getU2NetSession({
  detectWebGPUFn:async()=>true,
  fetchModelFn:async()=>new Uint8Array([9]),
  loadOrtFn:async()=>({
   InferenceSession:{
    create:async(_,opts)=>{
     attempts.push(opts.executionProviders);
     if(opts.executionProviders.includes('webgpu'))throw Error('gpu shader unsupported');
     return {inputNames:['input.1'],outputNames:['1959']};
    }
   }
  })
 });
 assert.deepEqual(attempts,[['webgpu','wasm'],['wasm']]);
 assert.equal(res.provider,'wasm');
});

test('composeStudioOutput supports both in-memory cutoutData (immutable) and Blob cutout',async()=>{
 const w=20,h=20;
 const fg=new Uint8ClampedArray(w*h*4);
 for(let y=4;y<16;y++){
  for(let x=4;x<16;x++){
   const i=(y*w+x)*4;
   fg[i]=80;fg[i+1]=90;fg[i+2]=100;fg[i+3]=255;
  }
 }
 // In-memory cutoutData never calls createImageBitmap and does not mutate caller pixels.
 const docMem=makeCanvasDoc(null,w,h);
 const memRes=await composeStudioOutput({data:fg,width:w,height:h},{
  output:'studio-white',
  shadow:true,
  studioLight:true,
  baseName:'FAST.jpg',
  createImageBitmapFn:async()=>{throw Error('should not decode');},
  documentObj:docMem
 });
 assert.equal(memRes.name,'FAST-studio.jpg');
 assert.equal(memRes.blob.type,'image/jpeg');
 assert.equal(fg[(5*w+5)*4],80);

 // Blob path remains backwards-compatible.
 let closed=0;
 const doc1=makeCanvasDoc(fg,w,h);
 const whiteRes=await composeStudioOutput({size:100},{
  output:'studio-white',
  shadow:true,
  baseName:'SKU-1.png',
  createImageBitmapFn:async()=>({width:w,height:h,close(){closed++;}}),
  documentObj:doc1
 });
 assert.equal(whiteRes.name,'SKU-1-studio.jpg');
 assert.equal(whiteRes.blob.type,'image/jpeg');
 assert.equal(closed,1);
 const outOps1=doc1.created[1].ops;
 assert.ok(outOps1.some(op=>op[0]==='fillRect'&&op[1]==='#ffffff'));
 assert.ok(outOps1.some(op=>op[0]==='arc'));

 const doc2=makeCanvasDoc(fg,w,h);
 const pngRes=await composeStudioOutput({size:100},{
  output:'transparent',
  baseName:'SKU-1.jpg',
  createImageBitmapFn:async()=>({width:w,height:h,close(){}}),
  documentObj:doc2
 });
 assert.equal(pngRes.name,'SKU-1-cutout.png');
 assert.equal(pngRes.blob.type,'image/png');
 const outOps2=doc2.created[1].ops;
 assert.ok(outOps2.some(op=>op[0]==='clearRect'));
 assert.ok(!outOps2.some(op=>op[0]==='fillRect'));

 const emptyDoc=makeCanvasDoc(new Uint8ClampedArray(w*h*4),w,h);
 await assert.rejects(
  composeStudioOutput({size:100},{
   createImageBitmapFn:async()=>({width:w,height:h,close(){}}),
   documentObj:emptyDoc
  }),
  /ตรวจจับตัวสินค้าไม่ชัดเจน/
 );
});

test('processStudioPhoto runs fast u2netp session pipeline and supports ISNet fallback',async()=>{
 // Fast u2netp pipeline test with mocked ONNX session
 const w=20,h=20;
 const srcRgba=new Uint8ClampedArray(w*h*4);
 for(let y=0;y<h;y++){
  for(let x=0;x<w;x++){
   const i=(y*w+x)*4;
   const fg=x>=4&&x<16&&y>=4&&y<16;
   const c=fg?40:230;
   srcRgba[i]=c;srcRgba[i+1]=c;srcRgba[i+2]=c;srcRgba[i+3]=255;
  }
 }
 let disposed=0;
 const maskPred=new Float32Array(320*320);
 for(let y=64;y<256;y++)for(let x=64;x<256;x++)maskPred[y*320+x]=1.0;

 // Custom doc returning foreground mask on upscale canvas
 const baseDoc=makeCanvasDoc(srcRgba,w,h);
 let canvasIdx=0;
 const smartDoc={
  createElement:()=>{
   const idx=canvasIdx++;
   const c=baseDoc.createElement();
   if(idx===3){
    // large mask canvas: return solid center alpha matching srcRgba
    const origGet=c.getContext;
    c.getContext=()=>{
     const ctx=origGet();
     ctx.getImageData=()=>{
      const maskRgba=new Uint8ClampedArray(w*h*4);
      for(let y=4;y<16;y++)for(let x=4;x<16;x++){
       const i=(y*w+x)*4;
       maskRgba[i]=255;maskRgba[i+1]=255;maskRgba[i+2]=255;maskRgba[i+3]=255;
      }
      return {data:maskRgba,width:w,height:h};
     };
     return ctx;
    };
   }
   return c;
  }
 };

 const fastRes=await processStudioPhoto({name:'PRODUCT.JPG',size:500000},{
  model:'u2netp',
  output:'studio-white',
  getU2NetSessionFn:async()=>({
   provider:'webgpu',
   ort:{Tensor:class{constructor(t,d,s){this.type=t;this.data=d;this.dims=s;}dispose(){disposed++;}}},
   session:{
    inputNames:['input.1'],
    outputNames:['1959'],
    run:async()=>({'1959':{data:maskPred,dispose(){disposed++;}}})
   }
  }),
  createImageBitmapFn:async()=>({width:w,height:h,close(){}}),
  documentObj:smartDoc
 });
 assert.equal(fastRes.name,'PRODUCT-studio.jpg');
 assert.equal(fastRes.blob.type,'image/jpeg');
 assert.equal(disposed,2);

 // ISNet injected remover path
 const fg=new Uint8ClampedArray(w*h*4);
 for(let y=2;y<18;y++)for(let x=2;x<18;x++)fg[(y*w+x)*4+3]=255;
 const progressEvents=[];
 let aiInput=null;
 const doc=makeCanvasDoc(fg,w,h);
 const res=await processStudioPhoto({name:'CAMERA.JPG',size:5000000},{
  output:'studio-white',
  model:'isnet_quint8',
  modelVersion:2,
  maxEdge:1600,
  onProgress:p=>progressEvents.push(p),
  removeBackgroundFn:async(blob,cfg)=>{
   aiInput=blob;
   cfg.progress('fetch:model',5,10);
   cfg.progress('compute:inference',10,10);
   return {size:4567,type:'image/png'};
  },
  createImageBitmapFn:async b=>b===aiInput||b.size===4567?{width:w,height:h,close(){}}:{width:4000,height:3000,close(){}},
  documentObj:doc
 });
 assert.equal(aiInput.type,'image/jpeg');
 assert.equal(res.name,'CAMERA-studio.jpg');
 assert.ok(progressEvents.some(e=>e.label.includes('ดาวน์โหลดโมเดล AI')&&e.percent===50));
 assert.ok(progressEvents.some(e=>e.label.includes('ตัดพื้นหลังด้วย AI')&&e.percent===100));
 assert.equal(formatStudioProgress('fetch:wasm',1,4).percent,25);
});

test('store.mjs exports replacePhoto and app.mjs preserves test boundaries and skips warmup in off mode',async()=>{
 const storeCode=await readFile(new URL('../store.mjs',import.meta.url),'utf8');
 assert.match(storeCode,/export async function replacePhoto\(/);
 const appCode=await readFile(new URL('../app.mjs',import.meta.url),'utf8');
 assert.ok(appCode.includes("import {normalizeStudioSettings,processStudioPhoto,preloadStudioModel,warmupStudioModel} from './studio-backdrop.mjs"));
 assert.ok(appCode.indexOf('function currentPhotographer(')<appCode.indexOf('async function addPhotos('));
 assert.ok(appCode.indexOf('function openCamera(angle){')<appCode.indexOf('const fieldList='));
 const gallerySlice=appCode.slice(appCode.indexOf('function renderGallery(){'),appCode.indexOf('async function photoUrl('));
 assert.match(gallerySlice,/if\(prefs\.mode!=='off'&&prefs\.model==='u2netp'/);
});
