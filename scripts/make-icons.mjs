import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crcBuf = Buffer.concat([tag, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcBuf), 0);
  return Buffer.concat([len, tag, data, crc]);
}

function makeSkyOrbPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  // A folded white pointer in a blue glass tile. Supersample small shell sizes.
  const samples = size < 64 ? 5 : 2;
  const sat = x => Math.max(0, Math.min(1, x));
  const mix = (a,b,t) => a.map((v,i) => v + (b[i]-v)*sat(t));
  const vertices = [[-.56,-.62],[.63,-.04],[.15,.10],[-.07,.61]];
  function pointer(x,y) {
    let inside=false, distance=2;
    for(let i=0;i<4;i++){
      const [a,b]=vertices[i], [c,d]=vertices[(i+1)%4], dx=c-a,dy=d-b;
      const t=sat(((x-a)*dx+(y-b)*dy)/(dx*dx+dy*dy));
      distance=Math.min(distance,Math.hypot(x-a-dx*t,y-b-dy*t));
      if ((b>y)!==(d>y) && x<a+dx*(y-b)/dy) inside=!inside;
    }
    return (inside?-distance:distance)-.044;
  }
  for(let y=0;y<size;y++) for(let x=0;x<size;x++){
    const px=y*(1+size*4)+1+4*x;
    const rgb=[0,0,0];
    let count=0;
    for(let sy=0;sy<samples;sy++) for(let sx=0;sx<samples;sx++){
      const u=((x+(sx+.5)/samples)/size-.5)*2.09;
      const v=((y+(sy+.5)/samples)/size-.5)*2.09;
      const r=(u**4+v**4)**.25;
      if(r>1) continue;
      const glow=(a,b,w)=>Math.exp(-((u-a)**2+(v-b)**2)/w);
      let col=mix([55,155,255],[25,32,172],.48+.54*v-.16*u);
      col=mix(col,[89,248,255],.95*glow(.62,-.76,.45));
      col=mix(col,[133,95,255],.95*glow(-.65,.75,.42));
      col=mix(col,[0,13,91],.58*sat((r-.83)*6));
      col=mix(col,[209,248,255],(.42-.32*v)*Math.exp(-(((r-.966)/.023)**2)));
      col=mix(col,[255,255,255],.24*glow(-.3,-.92,.43));
      const edge=pointer(u,v);
      col=mix(col,[7,18,95],.6*sat(.5-pointer(u,v-.07)*6));
      if(edge<0){
        const fold=sat((v-u+.05)*28);
        col=mix([255,255,255],mix([213,239,255],[122,187,255],v+.47),fold);
        col=mix(col,[255,255,255],sat(1+edge*28));
      }
      count++;
      for(let k=0;k<3;k++)rgb[k]+=col[k];
    }
    if(count) for(let k=0;k<3;k++)raw[px+k]=Math.round(rgb[k]/count);
    raw[px+3]=Math.round(255*count/(samples*samples));
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = deflateSync(raw, { level: 9 });

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const sizes = [16, 20, 24, 32, 40, 48, 64, 256];
const images = sizes.map(makeSkyOrbPng);
const directory = Buffer.alloc(6 + sizes.length * 16);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(sizes.length, 4);
let offset = directory.length;
sizes.forEach((size,i) => {
  const pos = 6 + 16*i;
  directory[pos] = directory[pos+1] = size % 256;
  directory.writeUInt16LE(1,pos+4);
  directory.writeUInt16LE(32,pos+6);
  directory.writeUInt32LE(images[i].length,pos+8);
  directory.writeUInt32LE(offset,pos+12);
  offset += images[i].length;
});
const outDir = resolve(process.cwd(), "build");
mkdirSync(outDir, { recursive: true });
writeFileSync(resolve("public", "sky-orb.png"), images.at(-1));
writeFileSync(resolve(outDir, "icon.png"), images.at(-1));
writeFileSync(resolve(outDir, "tray.png"), images[sizes.indexOf(32)]);
writeFileSync(resolve(outDir, "icon.ico"), Buffer.concat([directory, ...images]));
