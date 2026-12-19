export type Pcm16Input = Int16Array | ArrayBufferLike | ArrayBufferView;

function hash(n: number): number {
  const s = Math.sin(n * 127.1) * 43758.5453;
  return s - Math.floor(s);
}

function noise(x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash(i) * (1 - u) + hash(i + 1) * u;
}

/**
 * Generates multi-octave organic contour height in [0, 1].
 */
export function ridge(x: number, seed: number): number {
  let value = 0;
  let size = 0.56;
  let rate = 1;
  for (let octave = 0; octave < 4; octave += 1) {
    value += size * (1 - Math.abs(2 * noise(x * rate + seed + octave * 17) - 1));
    size *= 0.46;
    rate *= 2.07;
  }
  return value;
}

/**
 * Maps speech PCM16 loudness (roughly -52 dBFS to -16 dBFS) into [0, 1].
 */
export function computeRmsLoudness(int16Buffer: Pcm16Input): number {
  let samples: Int16Array;
  if (int16Buffer instanceof Int16Array) {
    samples = int16Buffer;
  } else if (ArrayBuffer.isView(int16Buffer)) {
    const count = Math.floor(int16Buffer.byteLength / Int16Array.BYTES_PER_ELEMENT);
    if (int16Buffer.byteOffset % Int16Array.BYTES_PER_ELEMENT === 0) {
      samples = new Int16Array(int16Buffer.buffer, int16Buffer.byteOffset, count);
    } else {
      const aligned = new Uint8Array(count * Int16Array.BYTES_PER_ELEMENT);
      aligned.set(
        new Uint8Array(int16Buffer.buffer, int16Buffer.byteOffset, aligned.byteLength),
      );
      samples = new Int16Array(aligned.buffer);
    }
  } else {
    samples = new Int16Array(int16Buffer);
  }

  if (samples.length === 0) return 0;

  let power = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    power += sample * sample;
  }

  const db = 10 * Math.log10(power / samples.length / 1_073_741_824 + 1e-9);
  return Math.max(0, Math.min(1, (db + 52) / 36));
}

interface WavePalette {
  lavender: string;
  champagne: string;
  rose: string;
  silver: string;
  ink: string;
  primary: string;
}

const DEFAULT_PALETTE: WavePalette = {
  lavender: "#c7bef0",
  champagne: "#e8d3bc",
  rose: "#e6cbd8",
  silver: "#cfd6e4",
  ink: "#4a5163",
  primary: "#181c24",
};

function readWavePalette(canvas: HTMLCanvasElement): WavePalette {
  const style = getComputedStyle(canvas);
  return {
    lavender: style.getPropertyValue("--color-mist-lavender").trim() || DEFAULT_PALETTE.lavender,
    champagne: style.getPropertyValue("--color-mist-champagne").trim() || DEFAULT_PALETTE.champagne,
    rose: style.getPropertyValue("--color-mist-rose").trim() || DEFAULT_PALETTE.rose,
    silver: style.getPropertyValue("--color-mist-silver").trim() || DEFAULT_PALETTE.silver,
    ink: style.getPropertyValue("--color-mist-ink").trim() || DEFAULT_PALETTE.ink,
    primary: style.getPropertyValue("--color-primary").trim() || DEFAULT_PALETTE.primary,
  };
}

interface RibbonSpec {
  freq: number;
  speed: number;
  phase: number;
  scale: number;
  alphaBase: number;
  alphaEnergy: number;
  seed: number;
}

const RIBBONS: readonly RibbonSpec[] = [
  { freq: 1.55, speed: 0.0024, phase: 0.0, scale: 1.0, alphaBase: 0.42, alphaEnergy: 0.40, seed: 3.1 },
  { freq: 2.15, speed: -0.0031, phase: 1.8, scale: 0.88, alphaBase: 0.44, alphaEnergy: 0.38, seed: 9.7 },
  { freq: 2.85, speed: 0.0038, phase: 3.6, scale: 0.72, alphaBase: 0.34, alphaEnergy: 0.36, seed: 17.3 },
];

// Pre-allocated scratch buffers for zero-allocation 60 fps ribbon rendering.
let ribbonTopX = new Float32Array(256);
let ribbonTopY = new Float32Array(256);
let ribbonBotX = new Float32Array(256);
let ribbonBotY = new Float32Array(256);

function ensureRibbonScratch(capacity: number): void {
  if (ribbonTopX.length >= capacity) return;
  let next = ribbonTopX.length;
  while (next < capacity) {
    next *= 2;
  }
  ribbonTopX = new Float32Array(next);
  ribbonTopY = new Float32Array(next);
  ribbonBotX = new Float32Array(next);
  ribbonBotY = new Float32Array(next);
}

function drawFluidRibbons(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  level: number,
  time: number,
  palette: WavePalette,
): void {
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }

  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const midY = height / 2;
  const maxAmp = Math.max(5, height * 0.46);
  const breathe = 0.26 + 0.09 * Math.sin(time / 560);
  const energy = Math.min(1, Math.max(breathe, level * 1.15));
  const step = width > 120 ? 3 : 2;
  const maxPoints = Math.floor(width / step) + 2;
  ensureRibbonScratch(maxPoints);
  const topX = ribbonTopX;
  const topY = ribbonTopY;
  const botX = ribbonBotX;
  const botY = ribbonBotY;

  // Soft resting axis hairline fading cleanly at both ends.
  const axisGrad = ctx.createLinearGradient(0, 0, width, 0);
  axisGrad.addColorStop(0, "rgba(17, 19, 24, 0)");
  axisGrad.addColorStop(0.25, "rgba(17, 19, 24, 0.11)");
  axisGrad.addColorStop(0.5, "rgba(17, 19, 24, 0.16)");
  axisGrad.addColorStop(0.75, "rgba(17, 19, 24, 0.11)");
  axisGrad.addColorStop(1, "rgba(17, 19, 24, 0)");
  ctx.strokeStyle = axisGrad;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, midY);
  ctx.lineTo(width, midY);
  ctx.stroke();

  // Symmetric pearlescent fluid ribbons (lavender / champagne / rose-quartz).
  for (let r = 0; r < RIBBONS.length; r += 1) {
    const spec = RIBBONS[r];
    const color = r === 0 ? palette.champagne : r === 1 ? palette.lavender : palette.rose;
    const alpha = spec.alphaBase + energy * spec.alphaEnergy;
    let pointCount = 0;

    for (let x = 0; x <= width; x += step) {
      const u = x / width;
      const win = Math.pow(Math.sin(Math.PI * u), 1.45);
      const wave =
        0.52 * Math.sin(u * Math.PI * 2 * spec.freq + time * spec.speed + spec.phase) +
        0.48 * (ridge(u * 3.1 + time * 0.00055 * (r % 2 === 0 ? 1 : -1), spec.seed) * 2 - 1);
      const amp = win * maxAmp * spec.scale * (0.22 + 0.78 * energy) * (0.48 + 0.52 * Math.abs(wave));
      topX[pointCount] = x;
      topY[pointCount] = midY - amp;
      botX[pointCount] = x;
      botY[pointCount] = midY + amp;
      pointCount += 1;
    }
    if (pointCount > 0 && topX[pointCount - 1] < width) {
      topX[pointCount] = width;
      topY[pointCount] = midY;
      botX[pointCount] = width;
      botY[pointCount] = midY;
      pointCount += 1;
    }

    ctx.beginPath();
    ctx.moveTo(0, midY);
    for (let i = 0; i < pointCount; i += 1) {
      ctx.lineTo(topX[i], topY[i]);
    }
    for (let i = pointCount - 1; i >= 0; i -= 1) {
      ctx.lineTo(botX[i], botY[i]);
    }
    ctx.closePath();
    ctx.globalAlpha = Math.min(0.68, alpha);
    ctx.fillStyle = color;
    ctx.fill();
  }

  // Crisp luminous graphite filament so the voice contour stays sharp on milky pearl glass.
  const lineGrad = ctx.createLinearGradient(0, 0, width, 0);
  lineGrad.addColorStop(0, "rgba(24, 28, 36, 0)");
  lineGrad.addColorStop(0.18, palette.ink);
  lineGrad.addColorStop(0.5, palette.primary);
  lineGrad.addColorStop(0.82, palette.ink);
  lineGrad.addColorStop(1, "rgba(24, 28, 36, 0)");

  ctx.globalAlpha = 0.72 + 0.24 * energy;
  ctx.strokeStyle = lineGrad;
  ctx.lineWidth = 1.65;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  for (let x = 0; x <= width; x += step) {
    const u = x / width;
    const win = Math.pow(Math.sin(Math.PI * u), 1.35);
    const yOffset =
      win *
      maxAmp *
      0.72 *
      energy *
      (0.62 * Math.sin(u * Math.PI * 2 * 2.4 + time * 0.0046) +
        0.38 * Math.sin(u * Math.PI * 2 * 4.1 - time * 0.0033));
    if (x === 0) ctx.moveTo(x, midY + yOffset);
    else ctx.lineTo(x, midY + yOffset);
  }
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawStaticLevelShape(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  level: number,
  palette: WavePalette,
): void {
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }

  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const barCount = Math.max(9, Math.min(23, Math.floor(width / 7)));
  const gap = 3;
  const barWidth = Math.max(2, (width - gap * (barCount - 1)) / barCount);
  const centerY = height / 2;

  for (let i = 0; i < barCount; i += 1) {
    const t = barCount === 1 ? 0.5 : i / (barCount - 1);
    const envelope = Math.sin(Math.PI * t);
    const ridgeWeight = 0.42 + 0.58 * ridge(t * 3.8, 11);
    const maxBarHeight = Math.max(4, height - 4);
    const barHeight = Math.max(
      3,
      Math.min(maxBarHeight, (3 + level * (height - 6) * ridgeWeight) * (0.38 + 0.62 * envelope)),
    );
    const x = i * (barWidth + gap);
    const y = centerY - barHeight / 2;

    ctx.globalAlpha = i % 2 === 0 ? 0.88 : 0.48;
    ctx.fillStyle = i % 2 === 0 ? palette.primary : palette.ink;
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(x, y, barWidth, barHeight, Math.min(2, barWidth / 2));
    } else {
      ctx.rect(x, y, barWidth, barHeight);
    }
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/**
 * Live acoustic waveform renderer for the SkyDesk command bar.
 * Draws center-axis pearlescent fluid ribbons normally, and calm graphite capsule bars under reduced motion.
 */
export class WaveRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly reducedMotionQuery: MediaQueryList | null;
  private resizeObserver: ResizeObserver | null = null;
  private frameId: number | null = null;
  private palette: WavePalette = DEFAULT_PALETTE;
  private viewW = 0;
  private viewH = 0;
  private level = 0;
  private target = 0;
  private running = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.reducedMotionQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
  }

  static computeRmsLoudness(int16Buffer: Pcm16Input): number {
    return computeRmsLoudness(int16Buffer);
  }

  computeRmsLoudness(int16Buffer: Pcm16Input): number {
    return computeRmsLoudness(int16Buffer);
  }

  private measure(): void {
    this.viewW = this.canvas.clientWidth;
    this.viewH = this.canvas.clientHeight;
  }

  setLevel(level: number): void {
    const clamped = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
    this.target = clamped;
    if (this.running && this.isReducedMotion() && this.ctx) {
      this.level = clamped;
      this.measure();
      if (this.viewW > 0 && this.viewH > 0) {
        drawStaticLevelShape(this.canvas, this.ctx, this.viewW, this.viewH, this.level, this.palette);
      }
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.palette = readWavePalette(this.canvas);
    this.measure();

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.measure();
        if (this.isReducedMotion() && this.ctx && this.viewW > 0 && this.viewH > 0) {
          drawStaticLevelShape(this.canvas, this.ctx, this.viewW, this.viewH, this.level, this.palette);
        }
      });
      this.resizeObserver.observe(this.canvas);
    }

    if (this.isReducedMotion()) {
      this.level = this.target;
      if (this.ctx && this.viewW > 0 && this.viewH > 0) {
        drawStaticLevelShape(this.canvas, this.ctx, this.viewW, this.viewH, this.level, this.palette);
      }
    }

    const step = (time: number) => {
      if (!this.running) return;
      if (this.isReducedMotion()) {
        this.level = this.target;
        if (this.ctx && this.viewW > 0 && this.viewH > 0) {
          drawStaticLevelShape(this.canvas, this.ctx, this.viewW, this.viewH, this.level, this.palette);
        }
        this.frameId = null;
        return;
      }
      // Fast attack, silky decay so voice energy responds crisply without jitter.
      const rate = this.target > this.level ? 0.38 : 0.11;
      this.level += (this.target - this.level) * rate;
      if (this.ctx && this.viewW > 0 && this.viewH > 0) {
        drawFluidRibbons(this.canvas, this.ctx, this.viewW, this.viewH, this.level, time, this.palette);
      } else {
        this.measure();
      }
      this.frameId = requestAnimationFrame(step);
    };

    if (!this.isReducedMotion()) {
      this.frameId = requestAnimationFrame(step);
    }

    this.reducedMotionQuery?.addEventListener("change", this.handleMotionChange);
  }

  stop(): void {
    this.running = false;
    if (this.frameId !== null) {
      cancelAnimationFrame(this.frameId);
      this.frameId = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.reducedMotionQuery?.removeEventListener("change", this.handleMotionChange);
    this.level = 0;
    this.target = 0;

    if (this.ctx) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  private isReducedMotion(): boolean {
    return Boolean(this.reducedMotionQuery?.matches);
  }

  private readonly handleMotionChange = (): void => {
    if (!this.running) return;
    this.palette = readWavePalette(this.canvas);
    this.measure();
    if (this.isReducedMotion()) {
      if (this.frameId !== null) {
        cancelAnimationFrame(this.frameId);
        this.frameId = null;
      }
      this.level = this.target;
      if (this.ctx && this.viewW > 0 && this.viewH > 0) {
        drawStaticLevelShape(this.canvas, this.ctx, this.viewW, this.viewH, this.level, this.palette);
      }
    } else if (this.frameId === null) {
      const step = (time: number) => {
        if (!this.running || this.isReducedMotion()) {
          this.frameId = null;
          return;
        }
        const rate = this.target > this.level ? 0.38 : 0.11;
        this.level += (this.target - this.level) * rate;
        if (this.ctx && this.viewW > 0 && this.viewH > 0) {
          drawFluidRibbons(this.canvas, this.ctx, this.viewW, this.viewH, this.level, time, this.palette);
        }
        this.frameId = requestAnimationFrame(step);
      };
      this.frameId = requestAnimationFrame(step);
    }
  };
}
