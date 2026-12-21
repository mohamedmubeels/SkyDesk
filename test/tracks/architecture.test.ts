import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import Module from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionCancelledError, ActionExecutor, type ScreenAdapter } from "../../electron/core/action-executor";
import { KeyVaultStore, sanitizeBarPosition } from "../../electron/core/key-vault";
import {
  LiveAgentController,
  formatAgentError,
  formatLiveCloseError,
  resolveEffectiveModel,
  testProviderApiKey,
  type ActionExecutorBridge,
  type LiveAgentDeps,
} from "../../electron/core/live-agent";
import { IPC_CHANNELS } from "../../electron/shared/ipc";
import type { AppSettings, BarStatusPayload } from "../../electron/shared/types";

interface MockWin {
  id: string;
  bounds: { x: number; y: number; width: number; height: number };
  visible: boolean;
  destroyed: boolean;
  wcDestroyed: boolean;
  contentProtectedCalls: boolean[];
  sent: Array<{ channel: string; args: unknown[] }>;
  listeners: Map<string, Array<(...args: unknown[]) => void>>;
  wcListeners: Map<string, Array<(...args: unknown[]) => void>>;
  webContents: {
    mainFrame: object;
    isDestroyed: () => boolean;
    send: (channel: string, ...args: unknown[]) => void;
    on: (ev: string, fn: (...args: unknown[]) => void) => void;
    once: (ev: string, fn: (...args: unknown[]) => void) => void;
    setWindowOpenHandler: (fn: unknown) => void;
  };
  isDestroyed: () => boolean;
  isVisible: () => boolean;
  isFocused: () => boolean;
  show: () => void;
  showInactive: () => void;
  hide: () => void;
  focus: () => void;
  blur: () => void;
  destroy: () => void;
  getBounds: () => { x: number; y: number; width: number; height: number };
  setBounds: (b: { x: number; y: number; width: number; height: number }) => void;
  setIgnoreMouseEvents: (ignore: boolean) => void;
  setAlwaysOnTop: (flag: boolean, level?: string) => void;
  setVisibleOnAllWorkspaces: (flag: boolean, opts?: unknown) => void;
  setContentProtection: (enabled: boolean) => void;
  loadFile: (p: string) => Promise<void>;
  loadURL: (u: string) => Promise<void>;
  on: (ev: string, fn: (...args: unknown[]) => void) => void;
  once: (ev: string, fn: (...args: unknown[]) => void) => void;
}

function createElectronMock() {
  const createdWindows: MockWin[] = [];
  const registeredShortcuts = new Map<string, () => void>();
  let displayMediaHandler: unknown = null;
  let permissionCheckHandler: unknown = null;
  let permissionRequestHandler: unknown = null;

  class MockBrowserWindow {
    id: string;
    bounds: { x: number; y: number; width: number; height: number };
    visible = false;
    destroyed = false;
    wcDestroyed = false;
    contentProtectedCalls: boolean[] = [];
    sent: Array<{ channel: string; args: unknown[] }> = [];
    listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    wcListeners = new Map<string, Array<(...args: unknown[]) => void>>();
    webContents: MockWin["webContents"];

    constructor(opts: { focusable?: boolean; x?: number; y?: number; width?: number; height?: number }) {
      this.id = opts.focusable === false ? "overlay" : "bar";
      this.bounds = {
        x: opts.x ?? 0,
        y: opts.y ?? 0,
        width: opts.width ?? 400,
        height: opts.height ?? 100,
      };
      this.webContents = {
        mainFrame: {},
        isDestroyed: () => this.wcDestroyed,
        send: (channel, ...args) => {
          this.sent.push({ channel, args });
        },
        on: (ev, fn) => {
          const list = this.wcListeners.get(ev) ?? [];
          list.push(fn);
          this.wcListeners.set(ev, list);
        },
        once: (ev, fn) => {
          const list = this.wcListeners.get(ev) ?? [];
          list.push(fn);
          this.wcListeners.set(ev, list);
        },
        setWindowOpenHandler: () => {},
      };
      createdWindows.push(this);
    }

    isDestroyed = () => this.destroyed;
    isVisible = () => this.visible;
    isFocused = () => false;
    show = () => {
      this.visible = true;
    };
    showInactive = () => {
      this.visible = true;
    };
    hide = () => {
      this.visible = false;
    };
    focus = () => {};
    blur = () => {};
    destroy = () => {
      this.destroyed = true;
      this.wcDestroyed = true;
    };
    getBounds = () => ({ ...this.bounds });
    setBounds = (b: { x: number; y: number; width: number; height: number }) => {
      this.bounds = { ...b };
    };
    setIgnoreMouseEvents = () => {};
    setAlwaysOnTop = () => {};
    setVisibleOnAllWorkspaces = () => {};
    setContentProtection = (enabled: boolean) => {
      this.contentProtectedCalls.push(enabled);
    };
    loadFile = async () => {};
    loadURL = async () => {};
    on = (ev: string, fn: (...args: unknown[]) => void) => {
      const list = this.listeners.get(ev) ?? [];
      list.push(fn);
      this.listeners.set(ev, list);
    };
    once = (ev: string, fn: (...args: unknown[]) => void) => {
      this.on(ev, fn);
    };
  }

  class MockTray {
    destroyed = false;
    setToolTip = () => {};
    setContextMenu = () => {};
    on = () => {};
    isDestroyed = () => this.destroyed;
    destroy = () => {
      this.destroyed = true;
    };
  }

  const primaryDisplay = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    size: { width: 1920, height: 1080 },
    scaleFactor: 1,
  };

  const electronStub = {
    BrowserWindow: MockBrowserWindow,
    Tray: MockTray,
    Menu: { buildFromTemplate: () => ({}) },
    nativeTheme: { themeSource: "light" },
    nativeImage: {
      createFromPath: () => ({ isEmpty: () => true, resize: () => ({}) }),
      createEmpty: () => ({}),
    },
    desktopCapturer: { getSources: async () => [] },
    screen: {
      getPrimaryDisplay: () => primaryDisplay,
      getAllDisplays: () => [primaryDisplay],
      getDisplayMatching: () => primaryDisplay,
      getDisplayNearestPoint: () => primaryDisplay,
      dipToScreenPoint: (p: { x: number; y: number }) => p,
      screenToDipPoint: (p: { x: number; y: number }) => p,
      getCursorScreenPoint: () => ({ x: 500, y: 500 }),
      on: () => {},
      removeListener: () => {},
    },
    globalShortcut: {
      register: (accel: string, cb: () => void) => {
        registeredShortcuts.set(accel, cb);
        return true;
      },
      unregister: (accel: string) => {
        registeredShortcuts.delete(accel);
      },
      isRegistered: (accel: string) => registeredShortcuts.has(accel),
    },
    session: {
      defaultSession: {
        setDisplayMediaRequestHandler: (fn: unknown) => {
          displayMediaHandler = fn;
        },
        setPermissionCheckHandler: (fn: unknown) => {
          permissionCheckHandler = fn;
        },
        setPermissionRequestHandler: (fn: unknown) => {
          permissionRequestHandler = fn;
        },
      },
    },
  };

  return {
    electronStub,
    createdWindows,
    registeredShortcuts,
    getHandlers: () => ({ displayMediaHandler, permissionCheckHandler, permissionRequestHandler }),
  };
}

function makeScreenAdapter(): ScreenAdapter {
  const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
  return {
    getPrimaryDisplayBounds: () => bounds,
    getDisplayBoundsForPoint: () => bounds,
    getDisplayBoundsForRect: () => bounds,
    dipToScreenPoint: (p) => p,
    screenToDipPoint: (p) => p,
    getCursorScreenPoint: () => ({ x: 100, y: 100 }),
  };
}

function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    provider: "gemini-live",
    model: "gemini-3.8-live",
    providerModels: {
      "gemini-live": "gemini-3.8-live",
      "openai-realtime": "gpt-realtime-2.1",
      "openrouter-live": "google/gemini-3.5-flash-lite",
      ollama: "qwen2.5vl",
      offline: "offline",
    },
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
    hideFromCapture: false,
    enabledPlugins: {
      "win32-input": true,
      "win32-uia": true,
      "local-ocr": true,
      "mcp-filesystem": true,
      "win-apps-launcher": true,
    },
    ...overrides,
  };
}

test("IPC channel constants and preload SkyDeskBarApi contract stay synchronized", () => {
  const ipcSrc = readFileSync(join(process.cwd(), "electron", "shared", "ipc.ts"), "utf8");
  const preloadSrc = readFileSync(join(process.cwd(), "electron", "preload.ts"), "utf8");

  assert.match(ipcSrc, /sendAudioChunk\(pcm16Base64:\s*string,\s*sampleRate\?:\s*number\):\s*void;/);
  assert.match(
    preloadSrc,
    /sendAudioChunk:\s*\(pcm16Base64,\s*sampleRate\)\s*=>\s*ipcRenderer\.send\(IPC_CHANNELS\.BAR_AUDIO_CHUNK,\s*pcm16Base64,\s*sampleRate\)/,
  );
  for (const [key, channel] of Object.entries(IPC_CHANNELS)) {
    assert.ok(preloadSrc.includes(`${key}: "${channel}"`), `preload missing ${key}: ${channel}`);
  }
});

test("WindowManager clearOverlay purges queued events, guards destroyed webContents, and leaves contentProtection off by default", () => {
  const mock = createElectronMock();
  const moduleAny = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const origLoad = moduleAny._load;
  moduleAny._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "electron") return mock.electronStub;
    return origLoad.call(this, request, parent, isMain);
  };

  try {
    const wmModPath = require.resolve("../../electron/windows/window-manager");
    delete require.cache[wmModPath];
    const { WindowManager } = require(wmModPath) as typeof import("../../electron/windows/window-manager");

    const wm = new WindowManager({
      onShowBar: () => {},
      onToggleListening: () => {},
      onStopAction: () => {},
      onEmergencyAbort: () => {},
      onQuit: () => {},
    });

    wm.createWindows(null, "CommandOrControl+Space", false);
    const overlay = mock.createdWindows.find(win => win.id === "overlay")!;
    const bar = mock.createdWindows.find(win => win.id === "bar")!;
    assert.ok(overlay && bar);
    assert.deepEqual(overlay.contentProtectedCalls, []);
    assert.deepEqual(bar.contentProtectedCalls, []);
    assert.equal(wm.isContentProtected(), false);

    // Queue an overlay event before did-finish-load, then call clearOverlay().
    wm.sendOverlayEvent({ type: "mark", action: "box", x: 500, y: 500, w: 100, h: 80, text: "Stale" });
    assert.equal(overlay.isVisible(), true);
    wm.clearOverlay();
    assert.equal(overlay.isVisible(), false);

    // Fire did-finish-load: stale queued event must NOT replay.
    overlay.sent.length = 0;
    for (const fn of overlay.wcListeners.get("did-finish-load") ?? []) fn();
    assert.equal(
      overlay.sent.some((m) => m.args.some((a) => JSON.stringify(a).includes("Stale"))),
      false,
    );

    // Destroyed webContents must not crash clearOverlay.
    overlay.wcDestroyed = true;
    assert.doesNotThrow(() => wm.clearOverlay());

    // Opt-in setContentProtection(true/false) propagates cleanly.
    wm.setContentProtection(true);
    assert.equal(wm.isContentProtected(), true);
    assert.deepEqual(bar.contentProtectedCalls, [true]);
    wm.setContentProtection(false);
    assert.equal(wm.isContentProtected(), false);
    assert.deepEqual(bar.contentProtectedCalls, [true, false]);

    wm.dispose();
  } finally {
    moduleAny._load = origLoad;
  }
});

test("ActionExecutor preserves long mcp_call output up to 8192 chars while capping statusText at 160 chars and cleans up on abort", async () => {
  const dir = mkdtempSync(join(tmpdir(), "skydesk-arch-exec-"));
  try {
    const kv = new KeyVaultStore(dir, {
      isEncryptionAvailable: () => true,
      encryptString: (v) => Buffer.from(v, "utf8"),
      decryptString: (b) => b.toString("utf8"),
    });
    const statusPatches: Array<Partial<BarStatusPayload>> = [];
    let clearOverlayCount = 0;
    let restoreBarCount = 0;

    const executor = new ActionExecutor({
      windowManager: {
        sendOverlayEvent: () => {},
        scheduleOverlayHide: () => {},
        clearOverlay: () => {
          clearOverlayCount += 1;
        },
        showBar: () => {},
        restoreBar: () => {
          restoreBarCount += 1;
        },
        parkBarForCapture: () => false,
        getBarWindow: () => null,
        getLastExternalWindow: () => null,
        releaseFocusToExternalWindow: () => true,
        releaseFocusWithDetails: () => ({ hasExternalFocus: true, changedFocus: false }),
        isDoubleEscapeArmed: () => false,
        armDoubleEscape: () => {},
        disarmDoubleEscape: () => {},
      },
      driver: null,
      keyVault: kv,
      mcpHost: {
        requiresApproval: () => false,
        callTool: async () => "A".repeat(1200) + " AIzaSyFakeSecret1234567890123456 " + "B".repeat(9000),
      },
      onUpdateStatus: (patch) => statusPatches.push(patch),
      isMicActive: () => false,
      screenAdapter: makeScreenAdapter(),
    });

    const res = await executor.executeBatch(
      [{ type: "mcp_call", pluginId: "mcp-filesystem", tool: "read_file", args: { path: "note.txt" } }],
      "Read file",
    );
    assert.equal(res.ok, true);
    assert.equal(res.summary.length, 8192);
    assert.equal(res.summary.includes("AIzaSy"), false);
    const donePatch = statusPatches.find((p) => p.mode === "done");
    assert.ok(donePatch);
    assert.equal(donePatch.reply?.length, 8192);
    assert.ok((donePatch.statusText?.length ?? 0) <= 160);

    // Verify abort cancels pending approval cleanly and resets isRunning().
    const approvalExecutor = new ActionExecutor({
      windowManager: {
        sendOverlayEvent: () => {},
        scheduleOverlayHide: () => {},
        clearOverlay: () => {
          clearOverlayCount += 1;
        },
        showBar: () => {},
        restoreBar: () => {
          restoreBarCount += 1;
        },
        parkBarForCapture: () => false,
        getBarWindow: () => null,
        getLastExternalWindow: () => null,
        releaseFocusToExternalWindow: () => true,
        releaseFocusWithDetails: () => ({ hasExternalFocus: true, changedFocus: false }),
        isDoubleEscapeArmed: () => false,
        armDoubleEscape: () => {},
        disarmDoubleEscape: () => {},
      },
      driver: null,
      keyVault: kv,
      mcpHost: {
        requiresApproval: () => true,
        callTool: async () => "should not run",
      },
      onUpdateStatus: (patch) => statusPatches.push(patch),
      isMicActive: () => false,
      screenAdapter: makeScreenAdapter(),
    });

    const pending = approvalExecutor.executeBatch(
      [{ type: "mcp_call", pluginId: "mcp-filesystem", tool: "write_file", args: { path: "x.txt", content: "hi" } }],
      "Write file",
    );
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(approvalExecutor.isRunning(), true);
    await approvalExecutor.cancelAndWait("Aborted by test.");
    const abortRes = await pending;
    assert.equal(abortRes.ok, false);
    assert.equal(approvalExecutor.isRunning(), false);
    assert.ok(clearOverlayCount >= 1);
    assert.ok(restoreBarCount >= 1);
    assert.ok(ActionCancelledError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("LiveAgentController propagates sampleRate for OpenAI Realtime 24kHz passthrough and Gemini Live 16kHz normalization", async () => {
  const sentGeminiAudio: Array<{ data: string; mimeType: string }> = [];
  const sentOpenAiEvents: Array<Record<string, unknown>> = [];

  const moduleAny = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const origLoad = moduleAny._load;

  moduleAny._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "@google/genai") {
      const real = origLoad.call(this, request, parent, isMain) as typeof import("@google/genai");
      return {
        ...real,
        GoogleGenAI: class MockGoogleGenAI {
          live = {
            connect: async ({ callbacks }: { callbacks: { onopen?: () => void } }) => {
              callbacks.onopen?.();
              return {
                sendRealtimeInput: (payload: { audio?: { data: string; mimeType: string } }) => {
                  if (payload.audio) sentGeminiAudio.push(payload.audio);
                },
                sendClientContent: () => {},
                sendToolResponse: () => {},
                close: () => {},
              };
            },
          };
        },
      };
    }
    if (request === "openai/realtime/ws") {
      return {
        OpenAIRealtimeWS: class MockOpenAIRealtimeWS {
          private listeners = new Map<string, Array<(ev: unknown) => void>>();
          socket = {
            readyState: 1,
            once: (ev: string, fn: (arg?: unknown) => void) => {
              if (ev === "open") queueMicrotask(() => fn());
            },
            removeListener: () => {},
            off: () => {},
          };
          on(ev: string, fn: (ev: unknown) => void) {
            const list = this.listeners.get(ev) ?? [];
            list.push(fn);
            this.listeners.set(ev, list);
          }
          send(payload: Record<string, unknown>) {
            sentOpenAiEvents.push(payload);
            if (payload.type === "session.update") {
              queueMicrotask(() => {
                for (const fn of this.listeners.get("session.updated") ?? []) {
                  fn({ type: "session.updated" });
                }
              });
            }
          }
          close() {}
        },
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };

  try {
    const liveModPath = require.resolve("../../electron/core/live-agent");
    delete require.cache[liveModPath];
    const { LiveAgentController: MockedLiveAgentController } = require(liveModPath) as typeof import("../../electron/core/live-agent");

    const pcm24 = Int16Array.from({ length: 24 }, (_, i) => (i - 12) * 500);
    const b64_24 = Buffer.from(pcm24.buffer).toString("base64");

    const makeDeps = (settings: AppSettings, keys: Partial<Record<"gemini" | "openai", string>>): LiveAgentDeps => ({
      keyVault: { loadSettings: () => settings, getKey: (k) => keys[k as "gemini" | "openai"] ?? null },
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
      onUpdateStatus: () => {},
      resolveTarget: async () => null,
      showNumberedControls: async () => ({ ok: true, summary: "ok", controls: [] }),
      inspectActiveWindow: async () => ({ title: "", controls: [] }),
      captureScreenFrame: async () => null,
    });

    // 1) OpenAI Realtime: 24000 Hz audio must pass through byte-for-byte without resampling.
    const openaiAgent = new MockedLiveAgentController(
      makeDeps(makeSettings({ provider: "openai-realtime", model: "gpt-realtime-2.1" }), { openai: "sk-test-openai-key" }),
    );
    const openAiStart = openaiAgent.startVoiceSession();
    // Queue a pre-connect chunk at 24000 Hz while connecting!
    openaiAgent.onBarAudioChunk(b64_24, 24000);
    await openAiStart;
    openaiAgent.onBarAudioChunk(b64_24, 24000);

    const appended = sentOpenAiEvents.filter((e) => e.type === "input_audio_buffer.append");
    assert.equal(appended.length, 2);
    assert.equal(appended[0].audio, b64_24);
    assert.equal(appended[1].audio, b64_24);
    openaiAgent.dispose();

    // 2) Gemini Live: 24000 Hz input is downsampled to 16000 Hz; 16000 Hz input passes through verbatim.
    const geminiAgent = new MockedLiveAgentController(
      makeDeps(makeSettings({ provider: "gemini-live", model: "gemini-3.8-live" }), { gemini: "AIzaFakeKey123456789012345" }),
    );
    await geminiAgent.startVoiceSession();
    geminiAgent.onBarAudioChunk(b64_24, 24000);
    geminiAgent.onBarAudioChunk(b64_24, 16000);
    assert.equal(sentGeminiAudio.length, 2);
    assert.equal(sentGeminiAudio[0].mimeType, "audio/pcm;rate=16000");
    assert.notEqual(sentGeminiAudio[0].data, b64_24);
    assert.equal(Buffer.from(sentGeminiAudio[0].data, "base64").length, 16 * 2);
    assert.equal(sentGeminiAudio[1].data, b64_24);
    geminiAgent.dispose();
  } finally {
    moduleAny._load = origLoad;
    const liveModPath = require.resolve("../../electron/core/live-agent");
    delete require.cache[liveModPath];
  }
});

test("Follow-up #1: testProviderApiKey supports multi-page nextPageToken lookup and Gemini Live pins v1beta + ThinkingLevel.LOW", async () => {
  let pagesFetched = 0;
  const res = await testProviderApiKey(
    "gemini",
    "AIzaFakeMultiPageKey1234567890",
    "gemini-3.8-live",
    (async (url: string | URL | Request) => {
      pagesFetched += 1;
      const u = String(url);
      if (!u.includes("pageToken=")) {
        return new Response(
          JSON.stringify({ models: [{ name: "models/a" }], nextPageToken: "tok-2" }),
          { status: 200 },
        );
      }
      if (u.includes("pageToken=tok-2")) {
        return new Response(
          JSON.stringify({ models: [{ name: "models/b" }], nextPageToken: "tok-3" }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          models: [{ name: "models/gemini-3.8-live", supportedGenerationMethods: ["bidiGenerateContent"] }],
        }),
        { status: 200 },
      );
    }) as typeof fetch,
  );
  assert.equal(res.ok, true);
  assert.equal(pagesFetched, 3);

  const liveSrc = readFileSync(join(process.cwd(), "electron", "core", "live-agent.ts"), "utf8");
  assert.ok(liveSrc.includes('apiVersion: "v1beta"'));
  assert.ok(liveSrc.includes("ThinkingLevel.LOW"));
  assert.equal(liveSrc.includes("ThinkingLevel.MINIMAL"), false);
});

test("Follow-up #2: formatLiveCloseError and formatAgentError surface clear offline/DNS messages without raw code 1006", () => {
  const closeDns = formatLiveCloseError(
    "Gemini Live",
    1006,
    "getaddrinfo ENOTFOUND generativelanguage.googleapis.com",
    "gemini-3.8-live",
  );
  assert.match(closeDns, /offline/i);
  assert.match(closeDns, /DNS lookup failed/i);
  assert.ok(closeDns.includes("generativelanguage.googleapis.com"));
  assert.equal(closeDns.includes("code 1006"), false);

  const agentDns = formatAgentError(
    new Error("getaddrinfo ENOTFOUND generativelanguage.googleapis.com"),
    "Gemini",
  );
  assert.match(agentDns, /Gemini offline: DNS lookup failed for generativelanguage\.googleapis\.com/i);

  const agentRefused = formatAgentError(new Error("connect ECONNREFUSED 127.0.0.1:11434"), "Ollama");
  assert.match(agentRefused, /Ollama network error: Could not connect \(ECONNREFUSED\)/i);

  const fetchErr = Object.assign(new TypeError("fetch failed"), {
    cause: { code: "ENOTFOUND", hostname: "api.openai.com" },
  });
  const agentFetchCause = formatAgentError(fetchErr, "OpenAI");
  assert.match(agentFetchCause, /OpenAI offline: DNS lookup failed for api\.openai\.com/i);

  const nodeFetchCause = formatAgentError(
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("getaddrinfo ENOTFOUND generativelanguage.googleapis.com"), {
        code: "ENOTFOUND",
      }),
    }),
    "Gemini",
  );
  assert.ok(nodeFetchCause.includes("generativelanguage.googleapis.com"));
  assert.equal(nodeFetchCause.includes("for getaddrinfo"), false);
});

test("Follow-up #3: formatAgentError strips raw JSON, KeyVaultStore migrates retired gemini-2.5-flash, and runGeminiGenerateLoop uses gemini-3.5-flash-lite", async () => {
  const rawJsonErr =
    'ApiError: {"error":{"code":404,"message":"This model models/gemini-2.5-flash is no longer available with key AIzaSySecretKey123456789012345","status":"NOT_FOUND"}}';
  const cleanedErr = formatAgentError(rawJsonErr, "Gemini");
  assert.equal(cleanedErr.includes("{"), false);
  assert.equal(cleanedErr.includes("}"), false);
  assert.equal(cleanedErr.includes("AIzaSy"), false);
  assert.match(cleanedErr, /Gemini HTTP 404 \(NOT_FOUND\)/);
  assert.match(cleanedErr, /no longer available/);

  const dir = mkdtempSync(join(tmpdir(), "skydesk-migrate-"));
  const modelsUsed: string[] = [];
  const moduleAny = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const origLoad = moduleAny._load;

  moduleAny._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "@google/genai") {
      const real = origLoad.call(this, request, parent, isMain) as typeof import("@google/genai");
      return {
        ...real,
        GoogleGenAI: class MockGenerateClient {
          models = {
            generateContent: async (req: { model: string }) => {
              modelsUsed.push(req.model);
              return { text: "Done via 3.5 flash lite.", functionCalls: [], candidates: [] };
            },
          };
        },
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };

  try {
    writeFileSync(
      join(dir, "skydesk-settings.json"),
      JSON.stringify({
        provider: "openrouter-live",
        model: "google/gemini-2.5-flash",
        providerModels: {
          "gemini-live": "gemini-2.5-flash",
          "openrouter-live": "google/gemini-2.5-flash",
        },
      }),
      "utf8",
    );
    const kv = new KeyVaultStore(dir, {
      isEncryptionAvailable: () => true,
      encryptString: (v) => Buffer.from(v, "utf8"),
      decryptString: (b) => b.toString("utf8"),
    });
    const migrated = kv.loadSettings();
    assert.equal(migrated.model, "google/gemini-3.5-flash-lite");
    assert.equal(migrated.providerModels["gemini-live"], "gemini-3.5-flash-lite");
    assert.equal(migrated.providerModels["openrouter-live"], "google/gemini-3.5-flash-lite");

    assert.equal(
      resolveEffectiveModel({ provider: "openrouter-live", model: "gemini-3.8-live", ollamaModel: "qwen2.5vl" }),
      "google/gemini-3.5-flash-lite",
    );

    const liveModPath = require.resolve("../../electron/core/live-agent");
    delete require.cache[liveModPath];
    const { LiveAgentController: MockedAgent } = require(liveModPath) as typeof import("../../electron/core/live-agent");
    const statuses: Array<Partial<BarStatusPayload>> = [];
    const agent = new MockedAgent({
      keyVault: {
        loadSettings: () => makeSettings({ provider: "gemini-live", model: "gemini-3.8-live" }),
        getKey: () => "AIzaFakeKey123456789012345",
      },
      mcpHost: { listMcpTools: () => [], waitUntilReady: async () => {} },
      executor: {
        isRunning: () => false,
        executeBatch: async () => ({ ok: true, summary: "ok" }),
        bindExactPoint: (a) => a,
        bindDisplayBounds: (a) => a,
        getNumberedTargets: () => [],
        clearNumberedTargets: () => {},
        cancelAndWait: async () => {},
      },
      windowManager: { sendBarRequestFrame: () => {}, sendBarAudio: () => {} },
      onUpdateStatus: (p) => statuses.push(p),
      resolveTarget: async () => null,
      showNumberedControls: async () => ({ ok: true, summary: "ok", controls: [] }),
      inspectActiveWindow: async () => ({ title: "", controls: [] }),
      captureScreenFrame: async () => null,
    });
    await agent.handleUserCommand("summarize screen", new AbortController().signal);
    assert.deepEqual(modelsUsed, ["gemini-3.5-flash-lite"]);
    assert.ok(statuses.some((s) => s.mode === "done" && s.reply === "Done via 3.5 flash lite."));
    agent.dispose();
  } finally {
    moduleAny._load = origLoad;
    const liveModPath = require.resolve("../../electron/core/live-agent");
    delete require.cache[liveModPath];
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sanitizeBarPosition and KeyVaultStore persist valid multi-monitor coordinates safely", () => {
  assert.deepEqual(sanitizeBarPosition({ x: -420.4, y: 120.7 }), { x: -420, y: 121 });
  assert.equal(sanitizeBarPosition(null), null);
  assert.equal(sanitizeBarPosition(undefined), undefined);
  assert.equal(sanitizeBarPosition({ x: Number.NaN, y: 10 }), undefined);
  assert.equal(sanitizeBarPosition({ x: 99999, y: 10 }), undefined);
  assert.equal(sanitizeBarPosition([10, 20]), undefined);

  const dir = mkdtempSync(join(tmpdir(), "skydesk-barpos-"));
  try {
    const vault = new KeyVaultStore(dir, {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.alloc(0),
      decryptString: () => "",
    });
    assert.equal(vault.loadSettings().barPosition, null);
    vault.saveSettings({ barPosition: { x: -250, y: 80 } });
    assert.deepEqual(vault.loadSettings().barPosition, { x: -250, y: 80 });
    vault.saveSettings({ barPosition: null });
    assert.equal(vault.loadSettings().barPosition, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("A stale focused bar cannot redirect a live action to the previous window", () => {
  const mock = createElectronMock();
  const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
  const original = loader._load;
  const wmPath = require.resolve("../../electron/windows/window-manager");
  const cached = require.cache[wmPath];
  try {
    loader._load = (id, ...args) => id === "electron" ? mock.electronStub : original.call(Module, id, ...args);
    delete require.cache[wmPath];
    const { WindowManager } = require(wmPath) as typeof import("../../electron/windows/window-manager");
    const wm = new WindowManager({
      onShowBar() {}, onToggleListening() {}, onStopAction() {}, onEmergencyAbort() {}, onQuit() {},
    });
    let current = { hwnd: 11n, pid: process.pid + 1, title: "Previous", bounds: null };
    const driver = {
      activeWindow: () => current.hwnd,
      activeWindowInfo: () => current,
      focusWindow: () => assert.fail("Should not switch windows"),
    } as unknown as import("../../electron/core/win32-driver").Win32Driver;
    try {
      wm.createWindows(driver);
      const bar = mock.createdWindows.find(w => w.id === "bar")!;
      assert.equal(wm.getLastExternalWindow()?.hwnd, 11n);
      bar.isFocused = () => true;
      bar.blur = () => assert.fail("Should not blur the current window");
      current = { ...current, hwnd: 22n, title: "Actual target" };
      assert.deepEqual(wm.releaseFocusWithDetails(driver), { hasExternalFocus: true, changedFocus: false });
      assert.equal(wm.getLastExternalWindow()?.hwnd, 22n);
    } finally {
      wm.dispose();
    }
  } finally {
    loader._load = original;
    if (cached) require.cache[wmPath] = cached;
    else delete require.cache[wmPath];
  }
});

test("WindowManager supports smooth drag, clamping, resetBarPosition, and expand signal", () => {
  const mock = createElectronMock();
  let cursor = { x: 500, y: 100 };
  mock.electronStub.screen.getCursorScreenPoint = () => cursor;
  const moduleAny = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const origLoad = moduleAny._load;
  moduleAny._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "electron") return mock.electronStub;
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    const wmPath = require.resolve("../../electron/windows/window-manager");
    delete require.cache[wmPath];
    const { WindowManager, BAR_DEFAULT_WIDTH } = require(wmPath) as typeof import("../../electron/windows/window-manager");
    const wm = new WindowManager({
      onShowBar: () => {},
      onToggleListening: () => {},
      onStopAction: () => {},
      onEmergencyAbort: () => {},
      onQuit: () => {},
    });
    wm.createWindows(null, "CommandOrControl+Space", false, { x: 100, y: 40 });
    const barWin = mock.createdWindows.find(win => win.id === "bar")!;
    assert.equal(barWin.bounds.x, 100);
    assert.equal(barWin.bounds.y, 40);

    // Drag right +150, down +200
    wm.beginBarDrag();
    cursor = { x: 650, y: 300 };
    wm.updateBarDrag();
    const saved = wm.endBarDrag();
    assert.deepEqual(saved, { x: 250, y: 240 });
    assert.equal(barWin.bounds.x, 250);
    assert.equal(barWin.bounds.y, 240);

    // Clamping near edge
    wm.beginBarDrag();
    cursor = { x: 5000, y: 5000 };
    wm.updateBarDrag();
    wm.endBarDrag();
    assert.equal(barWin.bounds.x, 1920 - BAR_DEFAULT_WIDTH);
    assert.equal(barWin.bounds.y, 1040 - barWin.bounds.height);

    // Reset position returns to primary top center
    wm.resetBarPosition();
    assert.equal(barWin.bounds.x, Math.round((1920 - BAR_DEFAULT_WIDTH) / 2));
    assert.equal(barWin.bounds.y, 0);

    // Expand signal pushes BAR_EXPAND to bar webContents
    wm.sendBarExpand();
    assert.ok(barWin.sent.some((msg) => msg.channel === IPC_CHANNELS.BAR_EXPAND));
    wm.dispose();
  } finally {
    moduleAny._load = origLoad;
  }
});

test("Bar CSS avoids -webkit-app-region: drag on orb and new power/move IPCs are main-frame guarded", () => {
  const barCss = readFileSync(join(process.cwd(), "src", "bar", "bar.css"), "utf8");
  const orbBlock = barCss.match(/\.orb-handle\s*\{[^}]*\}/)?.[0] ?? "";
  assert.ok(orbBlock.length > 0);
  assert.doesNotMatch(orbBlock, /-webkit-app-region:\s*drag/);

  const mainSrc = readFileSync(join(process.cwd(), "electron", "main.ts"), "utf8");
  for (const ch of ["BAR_MOVE", "BAR_RESET_POSITION", "BAR_HIDE", "BAR_QUIT"]) {
    const idx = mainSrc.indexOf(`IPC_CHANNELS.${ch}`);
    assert.ok(idx > 0, `main.ts missing handler for ${ch}`);
    const slice = mainSrc.slice(idx, idx + 220);
    assert.match(slice, /isFromBarMainFrame\(event\)/, `${ch} handler must guard sender`);
  }
});
