import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {
 STUDIO_DEFAULTS,
 normalizeStudioSettings,
 studioFilename,
 measureAlphaBounds,
 computeStudioLayout,
 applyStudioLighting,
 cleanLightBackdropPixels,
 formatStudioProgress,
 extractAICutout,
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
    fillRect:(x,y,w,h)=>ops.push(['fillRect',ctx.fillStyle,x,y,w,h]),
    clearRect:(x,y,w,h)=>ops.push(['clearRect',x,y,w,h]),
    drawImage:(_,sx,sy,sw,sh,dx,dy,dw,dh)=>ops.push(['drawImage',sx,sy,sw,sh,dx,dy,dw,dh]),
    getImageData:()=>({data:rgba,width:canvas.width,height:canvas.height}),
    putImageData:img=>{rgba=new Uint8ClampedArray(img.data);},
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

test('normalizeStudioSettings applies defaults and sanitizes invalid entries',()=>{
 assert.deepEqual(normalizeStudioSettings(),STUDIO_DEFAULTS);
 assert.deepEqual(
  normalizeStudioSettings({mode:'bogus',output:'transparent',model:'isnet_fp16',autoCenter:0,shadow:false,studioLight:1}),
  {mode:'ask',output:'transparent',model:'isnet_fp16',autoCenter:false,shadow:false,studioLight:true}
 );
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
 // Corner background becomes pure white
 assert.deepEqual(Array.from(data.slice(0,4)),[255,255,255,255]);
 // Center product pixel stays dark
 const center=(4*w+4)*4;
 assert.deepEqual(Array.from(data.slice(center,center+3)),[35,35,35]);
});

test('composeStudioOutput renders white studio JPEG with shadow, transparent PNG without white fill, and rejects empty masks',async()=>{
 const w=20,h=20;
 const fg=new Uint8ClampedArray(w*h*4);
 for(let y=4;y<16;y++){
  for(let x=4;x<16;x++){
   const i=(y*w+x)*4;
   fg[i]=80;fg[i+1]=90;fg[i+2]=100;fg[i+3]=255;
  }
 }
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

test('extractAICutout downscales oversized photos before AI and reports Thai progress',async()=>{
 const w=20,h=20;
 const fg=new Uint8ClampedArray(w*h*4);
 for(let y=2;y<18;y++)for(let x=2;x<18;x++)fg[(y*w+x)*4+3]=255;
 const progressEvents=[];
 let aiInput=null;
 const doc=makeCanvasDoc(fg,w,h);
 const res=await processStudioPhoto({name:'CAMERA.JPG',size:5000000},{
  output:'studio-white',
  model:'isnet_quint8',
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

test('store.mjs exports replacePhoto and app.mjs preserves test boundaries',async()=>{
 const storeCode=await readFile(new URL('../store.mjs',import.meta.url),'utf8');
 assert.match(storeCode,/export async function replacePhoto\(/);
 const appCode=await readFile(new URL('../app.mjs',import.meta.url),'utf8');
 assert.ok(appCode.includes("import {normalizeStudioSettings,processStudioPhoto,preloadStudioModel} from './studio-backdrop.mjs"));
 assert.ok(appCode.indexOf('function currentPhotographer(')<appCode.indexOf('async function addPhotos('));
 assert.ok(appCode.indexOf('function openCamera(angle){')<appCode.indexOf('const fieldList='));
});
