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
      const dist = Math.hypot(dx, dy);
      const px = rowOff + 1 + x * 4;

      if (dist > radius + 1) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const edgeAlpha = dist <= radius - 1 ? 1 : Math.max(0, Math.min(1, radius + 1 - dist));
      const nx = (x - cx) / radius;
      const ny = (y - cy) / radius;
      const glow = Math.max(0, 1 - Math.hypot(nx + 0.28, ny + 0.32) * 0.9);
      const innerRing = Math.abs(dist - radius * 0.46) < size * 0.055 ? 0.85 : 0;

      // Sky-blue to deep indigo orb with bright inner ring
      const r = Math.min(255, Math.round(30 + glow * 85 + innerRing * 140));
      const g = Math.min(255, Math.round(105 + glow * 115 + innerRing * 115));
      const b = Math.min(255, Math.round(230 + glow * 25 + innerRing * 25));

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = Math.round(edgeAlpha * 255);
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
writeFileSync(resolve(outDir, "icon.png"), png256);
writeFileSync(resolve(outDir, "tray.png"), pngTray);
writeFileSync(resolve(outDir, "icon.ico"), makeIcoFromPng(png256, 256));
console.log("Generated build/icon.png, build/tray.png, and build/icon.ico");
