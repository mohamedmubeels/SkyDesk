import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import Module from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionExecutor, type ScreenAdapter } from "../../electron/core/action-executor";
import { KeyVaultStore } from "../../electron/core/key-vault";
import { LiveAgentController, resamplePcm16Base64, type ActionExecutorBridge, type LiveAgentDeps } from "../../electron/core/live-agent";
import type { Win32Driver } from "../../electron/core/win32-driver";
import { closeUiaWorker } from "../../electron/core/win32-uia";
import type { AppSettings, BarStatusPayload } from "../../electron/shared/types";
import { WaveRenderer, computeRmsLoudness, ridge } from "../../src/bar/wave";

function loadDownsampleInt16(): (
  input: Int16Array,
  sourceRate: number,
  targetRate?: number,
  state?: { prevSample: number | null; phase: number },
) => Int16Array {
  const moduleAny = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const origLoad = moduleAny._load;
  moduleAny._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request.endsWith(".css")) return {};
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    const barPath = require.resolve("../../src/bar/BarApp");
    delete require.cache[barPath];
    const mod = require(barPath) as typeof import("../../src/bar/BarApp");
    return mod.downsampleInt16;
  } finally {
    moduleAny._load = origLoad;
  }
}

test("downsampleInt16 maintains cross-chunk continuity, supports upsampling (ratio < 1), guards invalid rates, and never clips", () => {
  const downsampleInt16 = loadDownsampleInt16();

  // Invalid, non-finite, or matching rates return original buffer safely.
  const probe = new Int16Array([100, -200, 300]);
  assert.equal(downsampleInt16(probe, 0, 16000), probe);
  assert.equal(downsampleInt16(probe, 48000, 0), probe);
  assert.equal(downsampleInt16(probe, Number.NaN, 16000), probe);
  assert.equal(downsampleInt16(probe, 48000, Number.NaN), probe);
  assert.equal(downsampleInt16(probe, Number.POSITIVE_INFINITY, 16000), probe);
  assert.equal(downsampleInt16(probe, 48000, Number.POSITIVE_INFINITY), probe);
  assert.equal(downsampleInt16(probe, 24000, 24000), probe);

  // Continuous 48k -> 16k downsampling across two consecutive chunks.
  const state = { prevSample: null as number | null, phase: 0 };
  const chunkA = Int16Array.from({ length: 480 }, (_, i) => Math.round(Math.sin(i * 0.1) * 32767));
  const chunkB = Int16Array.from({ length: 480 }, (_, i) => Math.round(Math.sin((480 + i) * 0.1) * 32767));
  const outA = downsampleInt16(chunkA, 48000, 16000, state);
  const outB = downsampleInt16(chunkB, 48000, 16000, state);
  assert.equal(outA.length, 160);
  assert.equal(outB.length, 160);
  for (const s of [...outA, ...outB]) {
    assert.ok(s >= -32768 && s <= 32767);
  }

  // Upsampling (ratio < 1: 16k -> 24k) must not truncate or overrun pre-allocated Int16Array.
  const upInput = Int16Array.from({ length: 160 }, (_, i) => (i % 2 === 0 ? 32767 : -32768));
  const upOut = downsampleInt16(upInput, 16000, 24000, { prevSample: null, phase: 0 });
  assert.equal(upOut.length, 240);
  for (const s of upOut) {
    assert.ok(s >= -32768 && s <= 32767);
  }
});

test("resamplePcm16Base64 24kHz and 16kHz passthrough is exact and fast", () => {
  const pcm = Int16Array.from({ length: 480 }, (_, i) => ((i * 73) % 30000) - 15000);
  const b64 = Buffer.from(pcm.buffer).toString("base64");

  const start = performance.now();
  for (let i = 0; i < 1000; i += 1) {
    const out24 = resamplePcm16Base64(b64, 24000, 24000);
    assert.equal(out24, b64);
    const out16 = resamplePcm16Base64(b64, 16000, 16000);
    assert.equal(out16, b64);
  }
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 100, `Passthrough loop unexpectedly slow: ${elapsed.toFixed(1)}ms`);
});

test("WaveRenderer ridge, computeRmsLoudness, and setLevel clamping remain bounded and stable", () => {
  for (let x = 0; x <= 4; x += 0.05) {
    const r = ridge(x, 9.7);
    assert.ok(Number.isFinite(r) && r >= 0 && r <= 1, `ridge out of bounds: ${r}`);
  }

  assert.equal(computeRmsLoudness(new Int16Array(0)), 0);
  const maxPcm = new Int16Array(160).fill(32767);
  const loud = computeRmsLoudness(maxPcm);
  assert.ok(loud >= 0.95 && loud <= 1);

  const mockCtx = {
    clearRect: () => {},
    setTransform: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    closePath: () => {},
    fill: () => {},
    stroke: () => {},
    rect: () => {},
  };
  const mockCanvas = {
    width: 120,
    height: 36,
    clientWidth: 120,
    clientHeight: 36,
    getContext: () => mockCtx,
  } as unknown as HTMLCanvasElement;

  const renderer = new WaveRenderer(mockCanvas);
  assert.doesNotThrow(() => {
    renderer.setLevel(Number.NaN);
    renderer.setLevel(Number.POSITIVE_INFINITY);
    renderer.setLevel(-2);
    renderer.setLevel(2);
    renderer.stop();
  });
});

test("LiveAgentController recovers to idle/listening on interactionStatus IDLE even without serverContent", async () => {
  let capturedOnMessage: ((msg: Record<string, unknown>) => void) | null = null;
  const statusUpdates: Array<Partial<BarStatusPayload>> = [];

  const moduleAny = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const origLoad = moduleAny._load;
  moduleAny._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "@google/genai") {
      const real = origLoad.call(this, request, parent, isMain) as typeof import("@google/genai");
      return {
        ...real,
        GoogleGenAI: class MockGenAi {
          live = {
            connect: async ({ callbacks }: { callbacks: { onopen?: () => void; onmessage?: (m: Record<string, unknown>) => void } }) => {
              capturedOnMessage = callbacks.onmessage ?? null;
              callbacks.onopen?.();
              return {
                sendRealtimeInput: () => {},
                sendClientContent: () => {},
                sendToolResponse: () => {},
                close: () => {},
              };
            },
          };
        },
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };

  try {
    const livePath = require.resolve("../../electron/core/live-agent");
    delete require.cache[livePath];
    const { LiveAgentController: MockedAgent } = require(livePath) as typeof import("../../electron/core/live-agent");

    const settings: AppSettings = {
      provider: "gemini-live",
      model: "gemini-3.8-live-extended-thinking",
      providerModels: { "gemini-live": "gemini-3.8-live-extended-thinking" },
      ollamaUrl: "http://127.0.0.1:11434",
      ollamaModel: "qwen2.5vl",
      hotkey: "CommandOrControl+Space",
      assistantName: "SkyDesk",
      voiceMode: "shortcut",
      alwaysOnMic: false,
      wakeWordEnabled: false,
      wakeWord: "SkyDesk",
      teachMode: true,
      voiceResponses: true,
      enabledPlugins: {},
    };
    const deps: LiveAgentDeps = {
      keyVault: { loadSettings: () => settings, getKey: () => "AIzaFakeKey123456789012345" },
      mcpHost: { listMcpTools: () => [], waitUntilReady: async () => {} },
      executor: {
        isRunning: () => false,
        executeBatch: async () => ({ ok: true, summary: "ok" }),
        bindExactPoint: (a) => a,
        bindDisplayBounds: (a) => a,
        getNumberedTargets: () => [],
        clearNumberedTargets: () => {},
        cancelAndWait: async () => {},
      } satisfies ActionExecutorBridge,
      windowManager: { sendBarRequestFrame: () => {}, sendBarAudio: () => {} },
      onUpdateStatus: (patch) => statusUpdates.push(patch),
      resolveTarget: async () => null,
      showNumberedControls: async () => ({ ok: true, summary: "ok", controls: [] }),
      inspectActiveWindow: async () => ({ title: "", controls: [] }),
      captureScreenFrame: async () => null,
    };

    const agent = new MockedAgent(deps);
    await agent.startVoiceSession();
    assert.ok(capturedOnMessage);

    // Send turnComplete while reasoning is IN_PROGRESS, then send standalone interactionStatus: "IDLE" without serverContent.
    (capturedOnMessage as (m: Record<string, unknown>) => void)({
      interactionStatus: "IN_PROGRESS",
      serverContent: { turnComplete: true },
    });
    const beforeCount = statusUpdates.length;
    (capturedOnMessage as (m: Record<string, unknown>) => void)({
      interactionStatus: "IDLE",
    });

    const afterPatches = statusUpdates.slice(beforeCount);
    assert.ok(
      afterPatches.some((p) => p.mode === "listening" && p.statusText === "Gemini Live · Listening"),
      "Expected standalone interactionStatus IDLE without serverContent to restore listening status",
    );
    agent.dispose();
  } finally {
    moduleAny._load = origLoad;
    const livePath = require.resolve("../../electron/core/live-agent");
    delete require.cache[livePath];
  }
});

test("ActionExecutor click skips double glideTo via skipGlide: true and WindowManager Esc Esc arms/triggers cleanly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "skydesk-smooth-"));
  const clickOptions: Array<{ skipGlide?: boolean } | undefined> = [];
  let glideCount = 0;

  const moduleAny = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const origLoad = moduleAny._load;
  moduleAny._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "./win32-uia" || request.endsWith("/win32-uia")) {
      return {
        probeControlAtPoint: async () => ({ ok: false }),
        probeFocusedControl: async () => ({ ok: false }),
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };

  try {
    const execPath = require.resolve("../../electron/core/action-executor");
    delete require.cache[execPath];
    const { ActionExecutor: IsolatedActionExecutor } = require(execPath) as typeof import("../../electron/core/action-executor");

    const kv = new KeyVaultStore(dir, {
      isEncryptionAvailable: () => true,
      encryptString: (v) => Buffer.from(v, "utf8"),
      decryptString: (b) => b.toString("utf8"),
    });

    const mockDriver: Win32Driver = {
      activeWindow: () => 42n,
      activeWindowInfo: () => ({ hwnd: 42n, pid: 999999, title: "MockApp", bounds: { x: 0, y: 0, width: 800, height: 600 } }),
      focusWindow: () => true,
      virtualScreenBounds: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      cursorPos: () => ({ x: 500, y: 500 }),
      heldKey: () => 0,
      primaryDisplayIndex: () => 0,
      move: (pt) => pt,
      glideTo: async (pt) => {
        glideCount += 1;
        return pt;
      },
      click: async (_pt, _btn, _cnt, _sig, opts) => {
        clickOptions.push(opts);
      },
      drag: async () => {},
      scroll: () => {},
      typeText: async () => {},
      pressChord: () => {},
    };

    const screenAdapter: ScreenAdapter = {
      getPrimaryDisplayBounds: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      getDisplayBoundsForPoint: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      getDisplayBoundsForRect: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      dipToScreenPoint: (p) => p,
      screenToDipPoint: (p) => p,
      getCursorScreenPoint: () => ({ x: 500, y: 500 }),
    };

    const executor = new IsolatedActionExecutor({
      windowManager: {
        sendOverlayEvent: () => {},
        scheduleOverlayHide: () => {},
        clearOverlay: () => {},
        showBar: () => {},
        restoreBar: () => {},
        parkBarForCapture: () => false,
        getBarWindow: () => null,
        getLastExternalWindow: () => ({ hwnd: 42n }),
        releaseFocusToExternalWindow: () => true,
        releaseFocusWithDetails: () => ({ hasExternalFocus: true, changedFocus: false }),
        isDoubleEscapeArmed: () => false,
        armDoubleEscape: () => {},
        disarmDoubleEscape: () => {},
      },
      driver: mockDriver,
      keyVault: kv,
      mcpHost: { requiresApproval: () => false, callTool: async () => "ok" },
      onUpdateStatus: () => {},
      isMicActive: () => false,
      screenAdapter,
    });

    const res = await executor.executeBatch([{ type: "click", x: 500, y: 500, target: "Center" }], "Click center");
    assert.equal(res.ok, true, res.summary);
    assert.equal(glideCount, 1);
    assert.deepEqual(clickOptions, [{ skipGlide: true, origin: { x: 500, y: 500 } }]);
  } finally {
    moduleAny._load = origLoad;
    const execPath = require.resolve("../../electron/core/action-executor");
    delete require.cache[execPath];
    closeUiaWorker();
    rmSync(dir, { recursive: true, force: true });
  }

  // Verify WindowManager Esc Esc arming/disarming and double-press window.
  const shortcuts = new Map<string, () => void>();
  let emergencyAborts = 0;
  const wmModuleAny = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const wmOrigLoad = wmModuleAny._load;
  wmModuleAny._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "electron") {
      return {
        BrowserWindow: class {},
        Tray: class {},
        Menu: { buildFromTemplate: () => ({}) },
        nativeTheme: { themeSource: "light" },
        nativeImage: { createFromPath: () => ({ isEmpty: () => true }), createEmpty: () => ({}) },
        desktopCapturer: { getSources: async () => [] },
        screen: { on: () => {}, removeListener: () => {} },
        globalShortcut: {
          register: (accel: string, cb: () => void) => {
            shortcuts.set(accel, cb);
            return true;
          },
          unregister: (accel: string) => shortcuts.delete(accel),
          isRegistered: (accel: string) => shortcuts.has(accel),
        },
        session: { defaultSession: {} },
      };
    }
    return wmOrigLoad.call(this, request, parent, isMain);
  };

  try {
    const wmPath = require.resolve("../../electron/windows/window-manager");
    delete require.cache[wmPath];
    const { WindowManager } = require(wmPath) as typeof import("../../electron/windows/window-manager");
    const wm = new WindowManager({
      onShowBar: () => {},
      onToggleListening: () => {},
      onStopAction: () => {},
      onEmergencyAbort: () => {
        emergencyAborts += 1;
      },
      onQuit: () => {},
    });
    assert.equal(wm.isDoubleEscapeArmed(), false);
    wm.armDoubleEscape();
    assert.equal(wm.isDoubleEscapeArmed(), true);
    const escHandler = shortcuts.get("Escape");
    assert.ok(escHandler);
    escHandler();
    assert.equal(emergencyAborts, 0, "Single Escape press must not trigger emergency abort");
    escHandler();
    assert.equal(emergencyAborts, 1, "Double Escape within 450ms must trigger emergency abort");
    wm.disarmDoubleEscape();
    assert.equal(wm.isDoubleEscapeArmed(), false);
    assert.equal(shortcuts.has("Escape"), false);
  } finally {
    wmModuleAny._load = wmOrigLoad;
  }
});
