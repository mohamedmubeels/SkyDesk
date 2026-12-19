import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { createOCREngine, layoutFlags, supportsFastBuild, type OCREngine, type TextItem } from "tesseract-wasm";

export interface OcrTarget {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  confidence: number;
}

const MAX_PIXELS = 8_500_000;
const DEFAULT_IDLE_UNLOAD_MS = 120_000;

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;

/** Convert BGRA bitmap bytes (Electron nativeImage) into RGBA Uint8ClampedArray for Tesseract. */
export function bgraToRgba(bgra: Uint8Array | Uint8ClampedArray): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(bgra.length);
  if (IS_LITTLE_ENDIAN && bgra.byteOffset % 4 === 0 && bgra.length % 4 === 0) {
    const src = new Uint32Array(bgra.buffer, bgra.byteOffset, bgra.byteLength >>> 2);
    const dst = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.byteLength >>> 2);
    for (let i = 0; i < src.length; i += 1) {
      const px = src[i];
      dst[i] = (px & 0xff00ff00) | ((px & 0x000000ff) << 16) | ((px >>> 16) & 0x000000ff);
    }
    return rgba;
  }
  for (let i = 0; i < bgra.length; i += 4) {
    rgba[i] = bgra[i + 2];
    rgba[i + 1] = bgra[i + 1];
    rgba[i + 2] = bgra[i];
    rgba[i + 3] = bgra[i + 3];
  }
  return rgba;
}

/** Apply high-contrast inverted thresholding for bright UI labels on dark surfaces. */
export function isolateBrightUiText(rgba: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length);
  const stride = width + 1;
  const sum = new Uint32Array(stride * (height + 1));
  const gray = new Uint8Array(width * height);

  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      const k = idx * 4;
      const luma = Math.round((rgba[k] * 3 + rgba[k + 1] * 6 + rgba[k + 2]) / 10);
      gray[idx] = luma;
      row += luma;
      sum[(y + 1) * stride + x + 1] = sum[y * stride + x + 1] + row;
    }
  }

  const radius = 14;
  for (let y = 0; y < height; y += 1) {
    const top = Math.max(0, y - radius);
    const bottom = Math.min(height, y + radius + 1);
    const a = top * stride;
    const b = bottom * stride;
    for (let x = 0; x < width; x += 1) {
      const left = Math.max(0, x - radius);
      const right = Math.min(width, x + radius + 1);
      const area = (right - left) * (bottom - top);
      const mean = (sum[b + right] - sum[b + left] - sum[a + right] + sum[a + left]) / area;
      const idx = y * width + x;
      const ink = gray[idx] > 192 && gray[idx] > mean + 32 && mean < 165;
      const val = ink ? 0 : 255;
      const k = idx * 4;
      out[k] = val;
      out[k + 1] = val;
      out[k + 2] = val;
      out[k + 3] = 255;
    }
  }
  return out;
}

export class LocalOcrEngine {
  private enginePromise: Promise<OCREngine> | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private destroyed = false;
  private activeReads = 0;
  private idleDrainWaiters: Array<() => void> = [];

  constructor(private readonly idleUnloadMs = DEFAULT_IDLE_UNLOAD_MS) {}

  private async loadEngine(): Promise<OCREngine> {
    const wasmName = supportsFastBuild() ? "tesseract-core.wasm" : "tesseract-core-fallback.wasm";
    const wasmPath = join(dirname(require.resolve("tesseract-wasm")), wasmName);
    const modelPath = require.resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz");

    const engine = await createOCREngine({ wasmBinary: readFileSync(wasmPath) });
    if (this.destroyed) {
      engine.destroy();
      throw new Error("OCR engine destroyed during startup.");
    }
    try {
      engine.loadModel(gunzipSync(readFileSync(modelPath)));
      engine.setVariable("tessedit_pageseg_mode", "11");
      return engine;
    } catch (err) {
      engine.destroy();
      throw err;
    }
  }

  private scheduleUnload(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.idleUnloadMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      void this.unloadEngine();
    }, this.idleUnloadMs);
    this.idleTimer.unref?.();
  }

  private async waitForActiveReads(): Promise<void> {
    if (this.activeReads <= 0) return;
    await new Promise<void>((resolve) => {
      this.idleDrainWaiters.push(resolve);
    });
  }

  private async unloadEngine(force = false): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (!force && this.activeReads > 0) {
      // Defer idle unload until in-flight OCR operations finish.
      if (!this.destroyed) {
        this.scheduleUnload();
      }
      return;
    }
    if (force) {
      await this.waitForActiveReads();
    }
    const p = this.enginePromise;
    this.enginePromise = null;
    if (!p) return;
    try {
      const eng = await p;
      eng.destroy();
    } catch {
      // Ignore
    }
  }

  private getEngine(): Promise<OCREngine> {
    if (this.destroyed) {
      return Promise.reject(new Error("OCR engine has been destroyed."));
    }
    if (!this.enginePromise) {
      this.enginePromise = this.loadEngine().catch((err) => {
        this.enginePromise = null;
        throw err;
      });
    }
    return this.enginePromise;
  }

  async readWords(
    pixels: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number,
    options: { isBgra?: boolean; brightTextOnDark?: boolean } = {},
  ): Promise<TextItem[]> {
    if (
      this.destroyed ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width <= 0 ||
      height <= 0 ||
      width * height > MAX_PIXELS
    ) {
      return [];
    }
    const expectedLen = width * height * 4;
    if (pixels.length !== expectedLen) {
      throw new RangeError(`Expected ${expectedLen} RGBA/BGRA bytes for ${width}x${height}, received ${pixels.length}.`);
    }

    const rgba = options.isBgra
      ? bgraToRgba(pixels)
      : pixels instanceof Uint8ClampedArray && pixels.byteOffset === 0 && pixels.byteLength === pixels.buffer.byteLength
        ? pixels
        : new Uint8ClampedArray(pixels);
    const input = options.brightTextOnDark ? isolateBrightUiText(rgba, width, height) : rgba;

    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    this.activeReads += 1;
    let engine: OCREngine | null = null;
    try {
      if (this.destroyed) return [];
      engine = await this.getEngine();
      if (this.destroyed) return [];
      engine.loadImage({ data: input, width, height } as unknown as ImageData);
      return engine.getTextBoxes("word");
    } finally {
      if (engine) {
        try {
          engine.clearImage();
        } catch {
          // Ignore cleanup failures
        }
      }
      this.activeReads = Math.max(0, this.activeReads - 1);
      if (this.activeReads === 0 && this.idleDrainWaiters.length > 0) {
        const waiters = this.idleDrainWaiters.splice(0, this.idleDrainWaiters.length);
        for (const notify of waiters) notify();
      }
      if (!this.destroyed) {
        this.scheduleUnload();
      }
    }
  }

  async findLabelNormalized(
    pixels: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number,
    query: string,
    options: { isBgra?: boolean; brightTextOnDark?: boolean } = {},
  ): Promise<OcrTarget | null> {
    const words = await this.readWords(pixels, width, height, options);
    return matchTextLabel(words, query, width, height);
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
    await this.unloadEngine(true);
  }
}

export function matchTextLabel(
  words: TextItem[],
  query: string,
  width: number,
  height: number,
): OcrTarget | null {
  if (width <= 0 || height <= 0) return null;
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const full = clean(query).replace(/^(?:the )/, "");
  const rawCandidates = [full, full.replace(/ (?:button|tab|link)$/, "")].filter((s) => s.length >= 2);
  const candidates = Array.from(new Set(rawCandidates)).sort((a, b) => b.length - a.length);
  if (candidates.length === 0) return null;

  const matches: OcrTarget[] = [];
  let line: Array<TextItem & { cleanText: string }> = [];

  const pushMatchRange = (startIdx: number, endIdx: number, text: string): boolean => {
    const count = endIdx - startIdx + 1;
    if (count <= 0) return false;
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    let confSum = 0;
    for (let k = startIdx; k <= endIdx; k += 1) {
      const item = line[k];
      if (item.confidence < 0.72) return false;
      if (item.rect.left < left) left = item.rect.left;
      if (item.rect.right > right) right = item.rect.right;
      if (item.rect.top < top) top = item.rect.top;
      if (item.rect.bottom > bottom) bottom = item.rect.bottom;
      confSum += item.confidence;
    }
    matches.push({
      text,
      x: Math.round((500 * (left + right)) / width),
      y: Math.round((500 * (top + bottom)) / height),
      width: Math.round((1000 * (right - left)) / width),
      height: Math.round((1000 * (bottom - top)) / height),
      confidence: confSum / count,
    });
    return true;
  };

  const flushLine = () => {
    if (line.length === 0) return;
    const whole = line.map((item) => item.cleanText).join(" ");
    if (candidates.includes(whole)) {
      pushMatchRange(0, line.length - 1, whole);
    } else {
      // Match longest candidates first and skip word spans already claimed on this line
      // so "Save button" doesn't collide with its own substring "Save".
      const claimedSpans: Array<{ start: number; end: number }> = [];
      for (const candidate of candidates) {
        const tokens = candidate.split(" ").filter(Boolean);
        if (tokens.length === 0 || tokens.length > line.length) continue;
        for (let i = 0; i <= line.length - tokens.length; i += 1) {
          const end = i + tokens.length - 1;
          let overlaps = false;
          for (let s = 0; s < claimedSpans.length; s += 1) {
            const span = claimedSpans[s];
            if (!(end < span.start || i > span.end)) {
              overlaps = true;
              break;
            }
          }
          if (overlaps) continue;
          let allMatch = true;
          for (let k = 0; k < tokens.length; k += 1) {
            if (line[i + k].cleanText !== tokens[k]) {
              allMatch = false;
              break;
            }
          }
          if (allMatch && pushMatchRange(i, end, candidate)) {
            claimedSpans.push({ start: i, end });
          }
        }
      }
    }
    line = [];
  };

  for (const w of words) {
    const cleanText = clean(w.text);
    if (cleanText) line.push({ ...w, cleanText });
    if (w.flags & layoutFlags.EndOfLine) flushLine();
  }
  flushLine();

  return matches.length === 1 ? matches[0] : null;
}
