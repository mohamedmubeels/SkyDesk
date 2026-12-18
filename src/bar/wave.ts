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
 * Generates multi-octave mountain-ridge height in [0, 1].
 */
export function ridge(x: number, seed: number): number {
  let value = 0;
  let size = 0.56;
  let rate = 1;
  for (let octave = 0; octave < 6; octave += 1) {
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

  // 2 ** 30 = 1_073_741_824 represents full-scale PCM16 power (32768^2).
  const db = 10 * Math.log10(power / samples.length / 1_073_741_824 + 1e-9);
  return Math.max(0, Math.min(1, (db + 52) / 36));
}

interface WaveLayer {
  token: string;
  fallbackColor: string;
  alpha: number;
  pace: number;
  stretch: number;
}

const WAVE_LAYERS: readonly WaveLayer[] = [
  { token: "--color-ice", fallbackColor: "#66d7ff", alpha: 0.34, pace: 1.7, stretch: 1.12 },
  { token: "--color-sky", fallbackColor: "#2c92ff", alpha: 0.24, pace: 1.3, stretch: 0.98 },
  { token: "--color-text", fallbackColor: "#ffffff", alpha: 0.95, pace: 1.0, stretch: 0.85 },
];

interface WavePalette {
  ice: string;
  sky: string;
  text: string;
}

const DEFAULT_PALETTE: WavePalette = {
  ice: "#66d7ff",
  sky: "#2c92ff",
  text: "#ffffff",
};

function readWavePalette(canvas: HTMLCanvasElement): WavePalette {
  const style = getComputedStyle(canvas);
  return {
    ice: style.getPropertyValue("--color-ice").trim() || DEFAULT_PALETTE.ice,
    sky: style.getPropertyValue("--color-sky").trim() || DEFAULT_PALETTE.sky,
    text: style.getPropertyValue("--color-text").trim() || DEFAULT_PALETTE.text,
  };
}

function drawMountainWave(
  canvas: HTMLCanvasElement,
  level: number,
  time: number,
  palette: WavePalette,
): void {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;

  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }

  const context = canvas.getContext("2d");
  if (!context) return;

  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);

  const colorMap: Record<string, string> = {
    "--color-ice": palette.ice,
    "--color-sky": palette.sky,
    "--color-text": palette.text,
  };

  const base = height - 1.5;
  for (const layer of WAVE_LAYERS) {
    const color = colorMap[layer.token] || layer.fallbackColor;
    context.beginPath();
    context.moveTo(0, base);
    for (let x = 0; x <= width; x += 2) {
      const edge = Math.sin((Math.PI * x) / width);
      const peak = ridge((x / width) * 4.5 + time / (900 * layer.pace), 5 + layer.pace * 9);
      const y = base - edge * (2 + peak * (4 + level * 19) * (height / 26)) * layer.stretch;
      context.lineTo(x, y);
    }
    context.lineTo(width, base);
    context.closePath();
    context.globalAlpha = layer.alpha;
    context.fillStyle = color;
    context.fill();
  }
  context.globalAlpha = 1;
}

function drawStaticLevelShape(
  canvas: HTMLCanvasElement,
  level: number,
  palette: WavePalette,
): void {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;

  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }

  const context = canvas.getContext("2d");
  if (!context) return;

  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);

  // Under prefers-reduced-motion: render symmetric static level bars in place without traveling waves.
  const barCount = Math.max(7, Math.min(15, Math.floor(width / 7)));
  const gap = 3;
  const barWidth = Math.max(2, (width - gap * (barCount - 1)) / barCount);
  const centerY = height / 2;

  for (let i = 0; i < barCount; i += 1) {
    const t = barCount === 1 ? 0.5 : i / (barCount - 1);
    const envelope = Math.sin(Math.PI * t);
    const ridgeWeight = 0.45 + 0.55 * ridge(t * 3.8, 11);
    const maxBarHeight = Math.max(4, height - 4);
    const barHeight = Math.max(3, Math.min(maxBarHeight, (3 + level * (height - 6) * ridgeWeight) * (0.4 + 0.6 * envelope)));
    const x = i * (barWidth + gap);
    const y = centerY - barHeight / 2;

    context.globalAlpha = i % 2 === 0 ? 0.92 : 0.55;
    context.fillStyle = i % 2 === 0 ? palette.text : palette.ice;
    context.beginPath();
    if (typeof context.roundRect === "function") {
      context.roundRect(x, y, barWidth, barHeight, Math.min(2, barWidth / 2));
    } else {
      context.rect(x, y, barWidth, barHeight);
    }
    context.fill();
  }
  context.globalAlpha = 1;
}

/**
 * Live acoustic waveform renderer for the SkyDesk command bar.
 * Renders layered mountain-ridge waves normally, and static level bars under reduced motion.
 */
export class WaveRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly reducedMotionQuery: MediaQueryList | null;
  private frameId: number | null = null;
  private palette: WavePalette = DEFAULT_PALETTE;
  private level = 0;
  private target = 0;
  private running = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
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

  setLevel(level: number): void {
    const clamped = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
    this.target = clamped;
    if (this.running && this.isReducedMotion()) {
      this.level = clamped;
      drawStaticLevelShape(this.canvas, this.level, this.palette);
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.palette = readWavePalette(this.canvas);

    if (this.isReducedMotion()) {
      this.level = this.target;
      drawStaticLevelShape(this.canvas, this.level, this.palette);
    }

    const step = (time: number) => {
      if (!this.running) return;
      if (this.isReducedMotion()) {
        this.level = this.target;
        drawStaticLevelShape(this.canvas, this.level, this.palette);
        this.frameId = null;
        return;
      }
      this.level += (this.target - this.level) * 0.22;
      drawMountainWave(this.canvas, this.level, time, this.palette);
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
    this.reducedMotionQuery?.removeEventListener("change", this.handleMotionChange);
    this.level = 0;
    this.target = 0;

    const context = this.canvas.getContext("2d");
    if (context) {
      context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  private isReducedMotion(): boolean {
    return Boolean(this.reducedMotionQuery?.matches);
  }

  private readonly handleMotionChange = (): void => {
    if (!this.running) return;
    this.palette = readWavePalette(this.canvas);
    if (this.isReducedMotion()) {
      if (this.frameId !== null) {
        cancelAnimationFrame(this.frameId);
        this.frameId = null;
      }
      this.level = this.target;
      drawStaticLevelShape(this.canvas, this.level, this.palette);
    } else if (this.frameId === null) {
      const step = (time: number) => {
        if (!this.running || this.isReducedMotion()) {
          this.frameId = null;
          return;
        }
        this.level += (this.target - this.level) * 0.22;
        drawMountainWave(this.canvas, this.level, time, this.palette);
        this.frameId = requestAnimationFrame(step);
      };
      this.frameId = requestAnimationFrame(step);
    }
  };
}
