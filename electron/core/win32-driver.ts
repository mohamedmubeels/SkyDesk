import { setTimeout as delay } from "node:timers/promises";
import type { ActionSpeed } from "../shared/types";
import koffi from "koffi";
import { checkUserTakeover, type Point } from "./input-guard";
import { normalizeChord } from "./policy";

const KEY_CODES: Record<string, number> = {
  enter: 0x0d,
  tab: 0x09,
  space: 0x20,
  escape: 0x1b,
  backspace: 0x08,
  delete: 0x2e,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pagedown: 0x22,
  insert: 0x2d,
  ctrl: 0x11,
  shift: 0x10,
  alt: 0x12,
  meta: 0x5b,
  "-": 0xbd,
  "=": 0xbb,
  ",": 0xbc,
  ".": 0xbe,
  "/": 0xbf,
  ";": 0xba,
  "'": 0xde,
  "[": 0xdb,
  "]": 0xdd,
  "\\": 0xdc,
  "`": 0xc0,
};

for (let i = 0; i < 26; i += 1) KEY_CODES[String.fromCharCode(97 + i)] = 65 + i;
for (let i = 0; i < 10; i += 1) KEY_CODES[String(i)] = 48 + i;
for (let i = 1; i <= 12; i += 1) KEY_CODES[`f${i}`] = 0x70 + (i - 1);

const EXTENDED_KEYS = new Set([0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2d, 0x2e, 0x5b]);

const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;
const MOUSEEVENTF_MOVE = 0x0001;
const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_RIGHTDOWN = 0x0008;
const MOUSEEVENTF_RIGHTUP = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP = 0x0040;
const MOUSEEVENTF_WHEEL = 0x0800;
const MOUSEEVENTF_HWHEEL = 0x1000;
const MOUSEEVENTF_VIRTUALDESK = 0x4000;
const MOUSEEVENTF_ABSOLUTE = 0x8000;

export interface ActiveWindowInfo {
  hwnd: bigint;
  pid: number;
  title: string;
  bounds: { x: number; y: number; width: number; height: number } | null;
}

export interface VirtualScreenBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Win32Driver {
  activeWindow(): bigint;
  activeWindowInfo(): ActiveWindowInfo | null;
  focusWindow(hwnd: bigint | number): boolean;
  virtualScreenBounds(): VirtualScreenBounds;
  cursorPos(): Point;
  heldKey(vk: number): number;
  primaryDisplayIndex(): number | null;
  move(pt: Point): void;
  glideTo(
    target: Point,
    options?: {
      from?: Point;
      virtual?: boolean | "preview";
      durationMs?: number;
      speed?: ActionSpeed;
      signal?: AbortSignal;
      allowedMouseButtons?: readonly number[];
      onFrame?: (pt: Point) => void;
    },
  ): Promise<Point>;
  click(
    pt: Point,
    button?: "left" | "right" | "middle",
    count?: number,
    signal?: AbortSignal,
    options?: { skipGlide?: boolean; origin?: Point },
  ): Promise<void>;
  drag(from: Point, to: Point, signal?: AbortSignal, onFrame?: (pt: Point) => void, speed?: ActionSpeed): Promise<void>;
  scroll(dy: number, dx?: number): void;
  typeText(text: string, signal?: AbortSignal, speed?: ActionSpeed): Promise<void>;
  pressChord(chord: string): void;
}

export function glideDuration(distance: number, speed: ActionSpeed = "balanced"): number {
  const base = Math.min(210, Math.max(90, distance * 0.16));
  if (speed === "fast") return Math.round(base * 0.45);
  // Give the native pointer ring enough frames to follow short moves.
  return Math.round(speed === "deliberate" ? Math.max(300, base * 2) : Math.max(170, base));
}

// Keep per-character focus and takeover checks. Yield between small groups of plain
// characters, and after any key that can move focus to a different control.
export function typingCadence(speed: ActionSpeed = "balanced") {
  if (speed === "fast") return { group: 8, delay: 2 };
  if (speed === "deliberate") return { group: 1, delay: 25 };
  return { group: 3, delay: 6 };
}

/** Minimum-jerk trajectory s(t) = 10t^3 - 15t^4 + 6t^5 for smooth human-like motion. */
export function minimumJerk(t: number): number {
  if (!Number.isFinite(t)) return 0;
  const c = Math.max(0, Math.min(1, t));
  return c * c * c * (10 + c * (-15 + 6 * c));
}

let structsRegistered = false;
function ensureWin32Structs(): void {
  if (structsRegistered) return;
  koffi.struct("POINT", { x: "int32_t", y: "int32_t" });
  koffi.struct("RECT", {
    left: "int32_t",
    top: "int32_t",
    right: "int32_t",
    bottom: "int32_t",
  });
  structsRegistered = true;
}

export function createWin32Driver(): Win32Driver {
  if (process.platform !== "win32") {
    throw new Error("Win32Driver is supported only on Windows.");
  }
  if (process.arch !== "x64") {
    throw new Error(`Win32Driver x64 INPUT struct requires x64 Windows (found ${process.arch}).`);
  }

  ensureWin32Structs();
  const user32 = koffi.load("user32.dll");

  // Set process and thread Per-Monitor DPI Awareness v2 when supported.
  let setThreadDpi: ((ctx: number) => number) | null = null;
  try {
    const setProcessDpi = user32.func("int SetProcessDpiAwarenessContext(intptr_t)");
    setProcessDpi(-4);
    setThreadDpi = user32.func("int SetThreadDpiAwarenessContext(intptr_t)");
    setThreadDpi(-4);
  } catch {
    setThreadDpi = null;
  }

  const setCursorPos = user32.func("int SetCursorPos(int, int)");
  const getCursorPos = user32.func("int GetCursorPos(_Out_ POINT *)");
  const sendInput = user32.func("uint32_t SendInput(uint32_t, const void *, int)");
  const getForegroundWindow = user32.func("uintptr_t GetForegroundWindow()");
  const setForegroundWindow = user32.func("int SetForegroundWindow(uintptr_t)");
  const getWindowTextW = user32.func("int GetWindowTextW(uintptr_t, uint16_t *, int)");
  const getWindowThreadProcessId = user32.func("uint32_t GetWindowThreadProcessId(uintptr_t, _Out_ uint32_t *)");
  const getWindowRect = user32.func("int GetWindowRect(uintptr_t, _Out_ RECT *)");
  const getAsyncKeyState = user32.func("int16_t GetAsyncKeyState(int)");
  const getSystemMetrics = user32.func("int GetSystemMetrics(int)");
  const enumDisplayDevicesW = user32.func(
    "int EnumDisplayDevicesW(const void *, uint32_t, void *, uint32_t)",
  );

  function ensureThreadDpi(): void {
    try {
      setThreadDpi?.(-4);
    } catch {
      // Ignore on unsupported hosts
    }
  }

  function virtualScreenBounds(): VirtualScreenBounds {
    ensureThreadDpi();
    return {
      x: getSystemMetrics(76),
      y: getSystemMetrics(77),
      width: Math.max(1, getSystemMetrics(78)),
      height: Math.max(1, getSystemMetrics(79)),
    };
  }

  function cursorPos(): Point {
    ensureThreadDpi();
    const pt = { x: 0, y: 0 };
    getCursorPos(pt);
    return { x: pt.x, y: pt.y };
  }

  const mouseInputBuf = Buffer.alloc(40);
  const keyInputBuf = Buffer.alloc(40);

  function sendMouseInput(flags: number, dx = 0, dy = 0, mouseData = 0): void {
    // x64 Windows INPUT struct = 40 bytes:
    // type(0..3), dx(8..11), dy(12..15), mouseData(16..19), dwFlags(20..23)
    mouseInputBuf.fill(0);
    mouseInputBuf.writeUInt32LE(INPUT_MOUSE, 0);
    mouseInputBuf.writeInt32LE(dx, 8);
    mouseInputBuf.writeInt32LE(dy, 12);
    mouseInputBuf.writeUInt32LE(mouseData >>> 0, 16);
    mouseInputBuf.writeUInt32LE(flags >>> 0, 20);
    if (!sendInput(1, mouseInputBuf, 40)) {
      throw new Error("Windows blocked mouse input to the active window.");
    }
  }

  function sendKeyEvent(code: number, down: boolean, unicode = false): void {
    keyInputBuf.fill(0);
    keyInputBuf.writeUInt32LE(INPUT_KEYBOARD, 0);
    keyInputBuf.writeUInt16LE(code, unicode ? 10 : 8);
    const flags = (unicode ? 0x0004 : EXTENDED_KEYS.has(code) ? 0x0001 : 0) | (down ? 0 : 0x0002);
    keyInputBuf.writeUInt32LE(flags, 12);
    if (!sendInput(1, keyInputBuf, 40)) {
      throw new Error("Windows blocked keyboard input to the active window.");
    }
  }

  function move(pt: Point, cachedBounds?: VirtualScreenBounds): Point {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      throw new Error("Pointer coordinates must be finite numbers.");
    }
    ensureThreadDpi();
    const rx = Math.round(pt.x);
    const ry = Math.round(pt.y);
    const v = cachedBounds ?? virtualScreenBounds();
    const absX = Math.max(0, Math.min(65535, Math.round(((rx - v.x) * 65535) / Math.max(1, v.width - 1))));
    const absY = Math.max(0, Math.min(65535, Math.round(((ry - v.y) * 65535) / Math.max(1, v.height - 1))));
    try {
      sendMouseInput(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, absX, absY);
    } catch {
      if (!setCursorPos(rx, ry)) {
        throw new Error("Windows could not move the pointer.");
      }
      return cursorPos();
    }
    const landed = cursorPos();
    if (landed.x !== rx || landed.y !== ry) {
      setCursorPos(rx, ry);
      return cursorPos();
    }
    return landed;
  }

  function assertNoTakeover(
    expected?: Point,
    signal?: AbortSignal,
    allowedMouseButtons: readonly number[] = [],
  ): void {
    signal?.throwIfAborted();
    const actual = expected ? cursorPos() : undefined;
    const reason = checkUserTakeover(getAsyncKeyState, expected, actual, { allowedMouseButtons });
    if (reason) throw new Error(reason);
  }

  let lastPointer: { point: Point; time: number } | undefined;

  function restorePointer(origin: Point, target: Point): void {
    // A user's movement, even a small one, takes precedence over restoration.
    const actual = cursorPos();
    if (actual.x === target.x && actual.y === target.y && !checkUserTakeover(getAsyncKeyState)) {
      move(origin);
    }
  }

  async function glideTo(
    target: Point,
    options: {
      from?: Point;
      virtual?: boolean | "preview";
      durationMs?: number;
      speed?: ActionSpeed;
      signal?: AbortSignal;
      allowedMouseButtons?: readonly number[];
      onFrame?: (pt: Point) => void;
    } = {},
  ): Promise<Point> {
    if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) {
      throw new Error("Pointer target coordinates must be finite numbers.");
    }
    const rx = Math.round(target.x);
    const ry = Math.round(target.y);
    // Pure previews never inject input. Stop still cancels every frame.
    if (options.virtual === "preview") options.signal?.throwIfAborted();
    else assertNoTakeover(undefined, options.signal, options.allowedMouseButtons);
    const physical = cursorPos();
    const previous = options.virtual && lastPointer && performance.now() - lastPointer.time < 900
      ? lastPointer.point : physical;
    const start = options.from ?? previous;
    const sample = (pt: Point) => {
      if (!options.virtual) return move(pt, bounds);
      lastPointer = { point: pt, time: performance.now() };
      return pt;
    };
    const dist = Math.hypot(rx - start.x, ry - start.y);
    const bounds = virtualScreenBounds();
    if (dist < 2) {
      const landed = sample({ x: rx, y: ry });
      options.onFrame?.(landed);
      return landed;
    }
    const duration = options.durationMs ?? (options.virtual && options.speed !== "fast"
      ? Math.min(560, (230 + dist * 0.12) * (options.speed === "deliberate" ? 1.45 : 1))
      : glideDuration(dist, options.speed));
    const steps = Math.max(3, Math.min(36, Math.round(duration / 12)));
    const started = performance.now();
    let expected = start;

    for (let i = 1; i <= steps; i += 1) {
      if (options.virtual === "preview") options.signal?.throwIfAborted();
      else assertNoTakeover(options.virtual ? physical : i > 1 ? expected : undefined, options.signal, options.allowedMouseButtons);
      // Skip overdue samples when Windows timers or a busy renderer run late.
      if (duration > 0) i = Math.min(steps, Math.max(i, Math.floor((performance.now() - started) * steps / duration) + 1));
      const t = minimumJerk(i / steps);
      const next: Point = {
        x: Math.round(start.x + (rx - start.x) * t),
        y: Math.round(start.y + (ry - start.y) * t),
      };
      expected = sample(next);
      options.onFrame?.(expected);
      if (i < steps) {
        await delay(Math.max(1, Math.round(started + i * duration / steps - performance.now())), undefined, {
          signal: options.signal,
        });
      }
    }
    return expected;
  }

  function activeWindowInfo(): ActiveWindowInfo | null {
    ensureThreadDpi();
    const hwnd = BigInt(getForegroundWindow());
    if (hwnd === 0n) return null;
    const pidOut = [0];
    getWindowThreadProcessId(hwnd, pidOut);
    const titleBuf = new Uint16Array(256);
    const len = getWindowTextW(hwnd, titleBuf, titleBuf.length);
    const title = len > 0 ? Buffer.from(titleBuf.buffer, 0, len * 2).toString("utf16le") : "";
    const rect = { left: 0, top: 0, right: 0, bottom: 0 };
    const hasRect = Boolean(getWindowRect(hwnd, rect));
    return {
      hwnd,
      pid: pidOut[0] ?? 0,
      title,
      bounds: hasRect
        ? {
            x: rect.left,
            y: rect.top,
            width: Math.max(0, rect.right - rect.left),
            height: Math.max(0, rect.bottom - rect.top),
          }
        : null,
    };
  }

  return {
    activeWindow: () => BigInt(getForegroundWindow()),
    activeWindowInfo,
    focusWindow: (hwnd: bigint | number) => Boolean(setForegroundWindow(hwnd)),
    virtualScreenBounds,
    cursorPos,
    heldKey: (vk: number) => getAsyncKeyState(vk),
    primaryDisplayIndex(): number | null {
      const attachedPrimary: number[] = [];
      let attachedIndex = 0;
      const info = Buffer.alloc(840);
      for (let i = 0; i < 64; i += 1) {
        info.fill(0);
        info.writeUInt32LE(info.length, 0);
        if (!enumDisplayDevicesW(null, i, info, 0)) break;
        const stateFlags = info.readUInt32LE(324);
        if ((stateFlags & 1) === 0) continue;
        if ((stateFlags & 4) !== 0) attachedPrimary.push(attachedIndex);
        attachedIndex += 1;
      }
      return attachedPrimary.length === 1 ? attachedPrimary[0] : null;
    },
    move,
    glideTo,
    async click(pt, button = "left", count = 1, signal, options) {
      const origin = options?.origin;
      if (origin) assertNoTakeover(origin, signal);
      const landed = origin ? move(pt) : options?.skipGlide ? pt : await glideTo(pt, { signal });
      const downFlag =
        button === "right"
          ? MOUSEEVENTF_RIGHTDOWN
          : button === "middle"
            ? MOUSEEVENTF_MIDDLEDOWN
            : MOUSEEVENTF_LEFTDOWN;
      const upFlag =
        button === "right"
          ? MOUSEEVENTF_RIGHTUP
          : button === "middle"
            ? MOUSEEVENTF_MIDDLEUP
            : MOUSEEVENTF_LEFTUP;
      try {
        for (let i = 0; i < count; i += 1) {
          assertNoTakeover(landed, signal);
          let isDown = false;
          try {
            sendMouseInput(downFlag);
            isDown = true;
            await delay(20, undefined, { signal });
          } finally {
            if (isDown) sendMouseInput(upFlag);
          }
          if (i < count - 1) await delay(60, undefined, { signal });
        }
      } finally {
        if (origin) restorePointer(origin, landed);
      }
    },
    async drag(from, to, signal, onFrame, speed) {
      const origin = cursorPos();
      await glideTo(from, { signal, onFrame, speed, virtual: true });
      assertNoTakeover(origin, signal);
      const landed = move(from);
      assertNoTakeover(landed, signal);
      let isDown = false;
      try {
        sendMouseInput(MOUSEEVENTF_LEFTDOWN);
        isDown = true;
        await delay(35, undefined, { signal });
        lastPointer = undefined;
        await glideTo(to, {
          from: landed,
          durationMs: speed === "fast" ? 150 : speed === "deliberate" ? 520 : 300,
          signal,
          allowedMouseButtons: [1],
          onFrame,
        });
      } finally {
        if (isDown) sendMouseInput(MOUSEEVENTF_LEFTUP);
        restorePointer(origin, to);
      }
    },
    scroll(dy: number, dx = 0) {
      if (Number.isFinite(dy) && dy !== 0) {
        const clampedY = Math.max(-100, Math.min(100, Math.round(dy)));
        sendMouseInput(MOUSEEVENTF_WHEEL, 0, 0, -clampedY * 120);
      }
      if (Number.isFinite(dx) && dx !== 0) {
        const clampedX = Math.max(-100, Math.min(100, Math.round(dx)));
        sendMouseInput(MOUSEEVENTF_HWHEEL, 0, 0, clampedX * 120);
      }
    },
    async typeText(text: string, signal?: AbortSignal, speed?: ActionSpeed) {
      const cadence = typingCadence(speed);
      let sent = 0;
      const targetWin = BigInt(getForegroundWindow());
      for (let i = 0; i < text.length; i += 1) {
        assertNoTakeover(undefined, signal);
        if (BigInt(getForegroundWindow()) !== targetWin) {
          throw new Error("Paused · Foreground window changed");
        }
        const ch = text[i];
        if (ch === "\r" || ch === "\n") {
          if (ch === "\r" && text[i + 1] === "\n") i += 1;
          sendKeyEvent(0x0d, true, false);
          try {
            // noop
          } finally {
            sendKeyEvent(0x0d, false, false);
          }
        } else if (ch === "\t") {
          sendKeyEvent(0x09, true, false);
          try {
            // noop
          } finally {
            sendKeyEvent(0x09, false, false);
          }
        } else {
          const code = text.charCodeAt(i);
          const isHighSurrogate = code >= 0xd800 && code <= 0xdbff && i + 1 < text.length;
          sendKeyEvent(code, true, true);
          sendKeyEvent(code, false, true);
          if (isHighSurrogate) {
            const low = text.charCodeAt(i + 1);
            if (low >= 0xdc00 && low <= 0xdfff) {
              i += 1;
              sendKeyEvent(low, true, true);
              sendKeyEvent(low, false, true);
            }
          }
        }
        sent++;
        if (sent >= cadence.group || /[\r\n\t]/.test(ch)) {
          sent = 0;
          await delay(cadence.delay, undefined, { signal });
        }
      }
    },
    pressChord(chord: string) {
      const parts = normalizeChord(chord).split("+").filter(Boolean);
      if (parts.length === 0 || parts.length > 5) {
        throw new Error(`Unsupported key chord: ${chord}`);
      }
      const codes = parts.map((part) => {
        const vk = Object.hasOwn(KEY_CODES, part) ? KEY_CODES[part] : 0;
        if (!vk) throw new Error(`Unsupported key in chord: ${part}`);
        return vk;
      });
      const held: number[] = [];
      try {
        for (const vk of codes) {
          sendKeyEvent(vk, true, false);
          held.unshift(vk);
        }
      } finally {
        for (const vk of held) {
          try {
            sendKeyEvent(vk, false, false);
          } catch {
            // Best-effort release of remaining held modifiers
          }
        }
      }
    },
  };
}
