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
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const radius = size * 0.44;

  for (let y = 0; y < size; y += 1) {
    const rowOff = y * (1 + size * 4);
    raw[rowOff] = 0;
    for (let x = 0; x < size; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      const px = rowOff + 1 + x * 4;
      const u = dx / radius, v = dy / radius;
      const theta = Math.atan2(v, u);
      const contour = 0.984 + 0.041 * Math.cos(7 * theta + 0.85);
      const d = Math.hypot(u, v) / contour;
      if (d > 1 + 1 / radius) continue;
      const sat = n => Math.min(1, Math.max(0, n));
      const mix = (a,b,t) => a.map((n,i) => n + (b[i] - n) * sat(t));
      const light = (x,y,w,h) => Math.exp(-(((u - x) / w) ** 2 + ((v - y) / h) ** 2));
      const rim = Math.exp(-(((d - 0.96) / 0.037) ** 2));
      let rgb = mix([63, 129, 245], [188, 232, 255], 0.44 - v * 0.52 + u * 0.20);
      rgb = mix(rgb, [57, 105, 233], light(-0.12, 0.42, 0.46, 0.44));
      rgb = mix(rgb, [157, 234, 255], light(0.57, 0.15, 0.47, 0.5));
      rgb = mix(rgb, [226, 232, 255], Math.pow(d, 4) * 0.81);
      rgb = mix(rgb, [255, 255, 255], 0.6 * rim + 0.7 * light(-0.3, -0.76, 0.25, 0.105));
      rgb = mix(rgb, [127, 160, 212], sat((d - 0.97) * 21));

      // A rounded, inset pointer. Signed distance to each edge keeps the
      // silhouette crisp at both notification-area and installer sizes.
      const pointer = (x,y) => {
        const points = [[-0.29,-0.32],[0.34,-0.09],[0.02,0.03],[-0.12,0.34]];
        let min = Infinity, inside = false;
        for (let i = 0; i < points.length; i++) {
          const [ax,ay] = points[i], [bx,by] = points[(i + 1) % points.length];
          const ex = bx - ax, ey = by - ay;
          const t = sat(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey));
          min = Math.min(min, Math.hypot(x - ax - t * ex, y - ay - t * ey));
          if ((ay > y) !== (by > y) && x < ax + ex * (y - ay) / ey) inside = !inside;
        }
        return (inside ? -min : min) - 0.09;
      };
      const edge = pointer(u, v);
      rgb = mix(rgb, [25, 61, 137], 0.45 * sat(0.5 - pointer(u, v - 0.05) * 5));
      const ink = mix([20, 35, 64], [57, 82, 116], 0.4 - v - u * 0.4);
      rgb = mix(rgb, ink, sat(0.5 - edge * radius));
      for (let i = 0; i < 3; i++) raw[px + i] = Math.round(rgb[i]);
      raw[px + 3] = Math.round(255 * sat(0.5 + (1 - d) * radius));
    }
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

function makeIcoFromPng(pngBuf, size) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // ICO
  header.writeUInt16LE(1, 4); // 1 image

  const entry = Buffer.alloc(16);
  entry[0] = size >= 256 ? 0 : size;
  entry[1] = size >= 256 ? 0 : size;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(pngBuf.length, 8);
  entry.writeUInt32LE(6 + 16, 12);
  return Buffer.concat([header, entry, pngBuf]);
}

const outDir = resolve(process.cwd(), "build");
mkdirSync(outDir, { recursive: true });
const png256 = makeSkyOrbPng(256);
const pngTray = makeSkyOrbPng(32);
writeFileSync(resolve(process.cwd(), "public", "sky-orb.png"), png256);
writeFileSync(resolve(outDir, "icon.png"), png256);
writeFileSync(resolve(outDir, "tray.png"), pngTray);
writeFileSync(resolve(outDir, "icon.ico"), makeIcoFromPng(png256, 256));
console.log("Generated build/icon.png, build/tray.png, and build/icon.ico");
