/**
 * Pixel ruler/grid overlay for observation screenshots.
 *
 * The model chooses click coordinates from the image it is shown. A raw screenshot carries no
 * coordinate frame, so a zero-context model has to guess pixel positions. This module decodes the
 * captured PNG in memory, paints a labelled pixel grid (origin top-left, labels are screenshot
 * pixels), and re-encodes the annotated copy. The original backend capture is never modified.
 *
 * No native image dependency: PNG 8-bit RGB/RGBA/gray/palette, zlib inflate/deflate, CRC32, a
 * built-in 5x7 digit font. Anything unsupported returns {ok:false} and the caller keeps the raw
 * image and reports that no grid was drawn.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([137,80,78,71,13,10,26,10]);
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n=0;n<256;n++){ let c=n; for(let k=0;k<8;k++) c = (c&1) ? 0xedb88320 ^ (c>>>1) : c>>>1; t[n]=c>>>0; } return t; })();
function crc32(buf){ let c=0xffffffff; for(let i=0;i<buf.length;i++) c=CRC_TABLE[(c^buf[i])&0xff]^(c>>>8); return (c^0xffffffff)>>>0; }
function chunk(type,data){ const out=Buffer.alloc(12+data.length); out.writeUInt32BE(data.length,0); out.write(type,4,'ascii'); data.copy(out,8); out.writeUInt32BE(crc32(out.subarray(4,8+data.length)),8+data.length); return out; }

/** Minimal PNG decoder: 8-bit, non-interlaced gray/RGB/indexed/gray-alpha/RGBA -> RGBA. */
export function decodePngToRgba(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33 || !buffer.subarray(0,8).equals(PNG_SIGNATURE)) throw Object.assign(new Error('Not a PNG image'), { code: 'png_invalid' });
  let off=8, ihdr=null, palette=null, trans=null; const idat=[];
  while(off+8<=buffer.length){
    const len=buffer.readUInt32BE(off); const type=buffer.toString('ascii',off+4,off+8); const data=buffer.subarray(off+8,off+8+len); off+=12+len;
    if(type==='IHDR') ihdr={width:data.readUInt32BE(0),height:data.readUInt32BE(4),depth:data[8],color:data[9],interlace:data[12]};
    else if(type==='PLTE') palette=Buffer.from(data);
    else if(type==='tRNS') trans=Buffer.from(data);
    else if(type==='IDAT') idat.push(data);
    else if(type==='IEND') break;
  }
  if(!ihdr) throw Object.assign(new Error('PNG missing IHDR'),{code:'png_invalid'});
  const {width,height,depth,color,interlace}=ihdr;
  if(depth!==8 || interlace!==0 || ![0,2,3,4,6].includes(color) || width<1 || height<1 || width*height>20_000_000) throw Object.assign(new Error('Unsupported PNG format'),{code:'png_unsupported'});
  const channels={0:1,2:3,3:1,4:2,6:4}[color]; const stride=width*channels;
  const inflated=inflateSync(Buffer.concat(idat)); const raw=Buffer.alloc(height*stride);
  for(let y=0;y<height;y++){
    const f=inflated[y*(stride+1)]; const srcRow=y*(stride+1)+1; const outRow=y*stride;
    if(f>4) throw Object.assign(new Error('PNG filter invalid'),{code:'png_invalid'});
    for(let x=0;x<stride;x++){
      const rawByte=inflated[srcRow+x];
      const a=x>=channels?raw[outRow+x-channels]:0;
      const b=y>0?raw[outRow-stride+x]:0;
      const c=(x>=channels&&y>0)?raw[outRow-stride+x-channels]:0;
      let pred=0;
      if(f===1) pred=a; else if(f===2) pred=b; else if(f===3) pred=(a+b)>>1;
      else if(f===4){ const p=a+b-c; const pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c); pred=pa<=pb&&pa<=pc?a:pb<=pc?b:c; }
      raw[outRow+x]=(rawByte+pred)&0xff;
    }
  }
  const rgba=Buffer.alloc(width*height*4);
  for(let i=0;i<width*height;i++){
    let r,g,b,a=255;
    if(color===0){ r=g=b=raw[i]; }
    else if(color===2){ r=raw[i*3]; g=raw[i*3+1]; b=raw[i*3+2]; }
    else if(color===3){ const idx=raw[i]; if(!palette||idx*3+2>=palette.length) throw Object.assign(new Error('PNG palette invalid'),{code:'png_invalid'}); r=palette[idx*3]; g=palette[idx*3+1]; b=palette[idx*3+2]; if(trans&&idx<trans.length)a=trans[idx]; }
    else if(color===4){ r=g=b=raw[i*2]; a=raw[i*2+1]; }
    else { r=raw[i*4]; g=raw[i*4+1]; b=raw[i*4+2]; a=raw[i*4+3]; }
    rgba[i*4]=r; rgba[i*4+1]=g; rgba[i*4+2]=b; rgba[i*4+3]=a;
  }
  return {width,height,rgba};
}

/** Encode RGBA8 buffer as a non-interlaced PNG (filter 0 rows). */
export function encodeRgbaPng(width,height,rgba){
  const stride=width*4; const raw=Buffer.alloc(height*(stride+1));
  for(let y=0;y<height;y++){ raw[y*(stride+1)]=0; rgba.copy(raw,y*(stride+1)+1,y*stride,(y+1)*stride); }
  const ihdr=Buffer.alloc(13); ihdr.writeUInt32BE(width,0); ihdr.writeUInt32BE(height,4); ihdr[8]=8; ihdr[9]=6; ihdr[10]=0; ihdr[11]=0; ihdr[12]=0;
  return Buffer.concat([PNG_SIGNATURE,chunk('IHDR',ihdr),chunk('IDAT',deflateSync(raw,{level:6})),chunk('IEND',Buffer.alloc(0))]);
}

const FONT={
  '0':['01110','10001','10011','10101','11001','10001','01110'], '1':['00100','01100','00100','00100','00100','00100','01110'],
  '2':['01110','10001','00001','00010','00100','01000','11111'], '3':['11110','00001','00001','01110','00001','00001','11110'],
  '4':['00010','00110','01010','10010','11111','00010','00010'], '5':['11111','10000','11110','00001','00001','10001','01110'],
  '6':['00110','01000','10000','11110','10001','10001','01110'], '7':['11111','00001','00010','00100','01000','01000','01000'],
  '8':['01110','10001','10001','01110','10001','10001','01110'], '9':['01110','10001','10001','01111','00001','00010','01100'],
};

function chooseStep(dimension){
  const candidates=[25,50,100,200,250,500,1000];
  const desired=Math.max(4,Math.min(12,dimension/100));
  let best=candidates[0], score=Infinity;
  for(const s of candidates){ if(s>dimension) continue; const sc=Math.abs(dimension/s-desired); if(sc<score){score=sc;best=s;} }
  return best;
}

/** Deterministic grid plan shared by renderer and metadata. */
export function planPixelGrid(width,height){
  const stepX=chooseStep(width), stepY=chooseStep(height);
  const ticks=(size,step)=>{const a=[];for(let v=0;v<size;v+=step)a.push(v);return a;};
  return {step_x:stepX,step_y:stepY,x_ticks:ticks(width,stepX),y_ticks:ticks(height,stepY)};
}

function blend(buf,width,height,x,y,r,g,b,alpha=255){
  if(x<0||y<0||x>=width||y>=height) return; const i=(y*width+x)*4; const a=alpha/255; const da=buf[i+3]/255;
  const outA=a+da*(1-a); if(outA<=0)return;
  buf[i]=Math.round((r*a+buf[i]*da*(1-a))/outA); buf[i+1]=Math.round((g*a+buf[i+1]*da*(1-a))/outA); buf[i+2]=Math.round((b*a+buf[i+2]*da*(1-a))/outA); buf[i+3]=Math.round(outA*255);
}
function fillRect(buf,w,h,x0,y0,ww,hh,r,g,b,alpha){ for(let y=y0;y<y0+hh;y++) for(let x=x0;x<x0+ww;x++) blend(buf,w,h,x,y,r,g,b,alpha); }
function textWidth(text,scale=2){ return text.length*6*scale - scale; }
function drawText(buf,w,h,text,x,y,scale,r,g,b){
  let cx=x;
  for(const ch of String(text)){ const glyph=FONT[ch]||FONT['?']||FONT['0']; for(let gy=0;gy<7;gy++) for(let gx=0;gx<5;gx++) if(glyph[gy][gx]==='1') fillRect(buf,w,h,cx+gx*scale,y+gy*scale,scale,scale,r,g,b,255); cx+=6*scale; }
}
function drawLine(buf,w,h,x0,y0,x1,y1,r,g,b,alpha){
  // Only horizontal/vertical lines are needed.
  if(x0===x1){ for(let y=Math.min(y0,y1);y<=Math.max(y0,y1);y++) blend(buf,w,h,x0,y,r,g,b,alpha); }
  else if(y0===y1){ for(let x=Math.min(x0,x1);x<=Math.max(x0,x1);x++) blend(buf,w,h,x,y0,r,g,b,alpha); }
}

/**
 * Paint the pixel grid on a decoded RGBA buffer in place. Cyan full lines mark multiples of the
 * adaptive tick step; short edge ticks mark half-steps; white-on-dark labels name each line.
 */
export function drawPixelGrid(image,{lineAlpha=145,minorAlpha=110,labelBg=205}={}){
  const {width,height,rgba}=image; const plan=planPixelGrid(width,height); const s=2, boxH=7*s+4;
  // Minor half-step ticks on the top and left edges only (do not clutter the content).
  for(const tx of plan.x_ticks){ const half=tx+Math.round(plan.step_x/2); if(half>=width) continue; const len=6; for(let y=0;y<len;y++) blend(rgba,width,height,half,y,255,255,0,minorAlpha); }
  for(const ty of plan.y_ticks){ const half=ty+Math.round(plan.step_y/2); if(half>=height) continue; const len=6; for(let x=0;x<len;x++) blend(rgba,width,height,x,half,255,255,0,minorAlpha); }
  // Full cyan grid lines and a 1px outer frame.
  for(const tx of plan.x_ticks) drawLine(rgba,width,height,tx,0,tx,height-1,0,235,255,lineAlpha);
  for(const ty of plan.y_ticks) drawLine(rgba,width,height,0,ty,width-1,ty,0,235,255,lineAlpha);
  drawLine(rgba,width,height,width-1,0,width-1,height-1,0,235,255,lineAlpha);
  drawLine(rgba,width,height,0,height-1,width-1,height-1,0,235,255,lineAlpha);
  // X labels along the top; Y labels along the left (skip 0 because the X label already marks origin).
  for(const tx of plan.x_ticks){
    const text=String(tx); const tw=textWidth(text,s); const bw=tw+4; const bx=Math.max(1,Math.min(width-bw-1,tx+2)); const by=2;
    fillRect(rgba,width,height,bx,by,bw,boxH,0,0,0,labelBg); drawText(rgba,width,height,text,bx+2,by+2,s,255,255,255);
  }
  for(const ty of plan.y_ticks){
    if(ty===0) continue; const text=String(ty); const tw=textWidth(text,s); const bw=tw+4; const bx=2; const by=Math.max(1,Math.min(height-boxH-1,ty+2));
    fillRect(rgba,width,height,bx,by,bw,boxH,0,0,0,labelBg); drawText(rgba,width,height,text,bx+2,by+2,s,255,255,0);
  }
  return plan;
}

/** Annotate a PNG buffer into a new RGBA PNG buffer plus grid metadata. Optional crop first
 *  (used to cut a captured outer window down to its click-addressable client area). */
export function annotatePngBuffer(input,{lineAlpha=145,minorAlpha=110,labelBg=205,crop=null}={}){
  const source=decodePngToRgba(input); let image=source; let cropInfo=null;
  if(crop && typeof crop==='object'){
    const left=Math.trunc(Number(crop.left||0)), top=Math.trunc(Number(crop.top||0)), cw=Math.trunc(Number(crop.width||0)), ch=Math.trunc(Number(crop.height||0));
    if(left>=0 && top>=0 && cw>0 && ch>0 && left+cw<=source.width && top+ch<=source.height && (left||top||cw!==source.width||ch!==source.height)){
      const rgba=Buffer.alloc(cw*ch*4);
      for(let y=0;y<ch;y++) source.rgba.copy(rgba,y*cw*4,((top+y)*source.width+left)*4,((top+y)*source.width+left+cw)*4);
      image={width:cw,height:ch,rgba}; cropInfo={left,top,width:cw,height:ch};
    }
  }
  const plan=drawPixelGrid(image,{lineAlpha,minorAlpha,labelBg}); const png=encodeRgbaPng(image.width,image.height,image.rgba);
  return {ok:true,png,width:image.width,height:image.height,source_width:source.width,source_height:source.height,crop:cropInfo,plan};
}

/**
 * File-level helper used by the fast CU readSurface path. Writes the annotated copy into a
 * directory the visual adapter may read (normally the same capture directory as the raw shot).
 */
export async function annotateScreenshotFile(inputPath,{outputDir=null,outputPath=null,...style}={}){
  if(typeof inputPath!=='string'||!inputPath) return {ok:false,code:'grid_no_image',error:'No screenshot path to annotate.'};
  let raw; try{ raw=await fs.readFile(inputPath); }catch(error){ return {ok:false,code:'grid_source_unavailable',error:String(error?.message||error)}; }
  if(raw.length>24*1024*1024) return {ok:false,code:'grid_source_too_large',error:'Screenshot exceeds the 24 MiB annotation bound.'};
  if(!raw.subarray(0,8).equals(PNG_SIGNATURE)) return {ok:false,code:'grid_unsupported_format',error:'Pixel grid currently annotates PNG captures only.'};
  let annotated; try{ annotated=annotatePngBuffer(raw,style); }catch(error){ return {ok:false,code:error?.code||'grid_failed',error:String(error?.message||error)}; }
  const targetDir=outputDir||path.dirname(inputPath); const target=outputPath||path.join(targetDir,'grid-'+randomUUID()+'.png');
  try{ await fs.writeFile(target,annotated.png); }catch(error){ return {ok:false,code:'grid_write_failed',error:String(error?.message||error)}; }
  const meta={...gridMetadata(annotated.width,annotated.height,annotated.plan,{source:path.basename(inputPath),annotated:true}), ...(annotated.crop?{source_image_width:annotated.source_width,source_image_height:annotated.source_height,client_crop:annotated.crop}:{})};
  return {ok:true,path:target,width:annotated.width,height:annotated.height,sourceWidth:annotated.source_width,sourceHeight:annotated.source_height,crop:annotated.crop,bytes:annotated.png.length,metadata:meta};
}

/** Text metadata returned beside the annotated image; also embedded into the visual adapter text. */
export function gridMetadata(width,height,plan=planPixelGrid(width,height),{source=null,annotated=true,reason=null}={}){
  return {
    annotated:annotated===true,
    coordinate_space:'screenshot pixels, origin top-left (x right, y down)',
    image_width:width, image_height:height,
    origin:[0,0], max_click_point:[Math.max(0,width-1),Math.max(0,height-1)],
    tick_step_x:plan.step_x, tick_step_y:plan.step_y,
    x_ticks:plan.x_ticks, y_ticks:plan.y_ticks,
    lines:{x:'cyan vertical lines at x_ticks; white numbers at top (X)',y:'cyan horizontal lines at y_ticks; yellow numbers at left (Y)',ticks:'short yellow marks at half-steps'},
    ...(source?{source}:{}), ...(reason?{reason}:{}),
  };
}
