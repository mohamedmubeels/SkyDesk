import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import Module from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionExecutor, type ScreenAdapter } from "../../electron/core/action-executor";
import { KeyVaultStore } from "../../electron/core/key-vault";
import { LiveAgentController, type LiveAgentDeps } from "../../electron/core/live-agent";
import { McpPluginHost } from "../../electron/core/mcp-host";
import type { Win32Driver } from "../../electron/core/win32-driver";
import { closeUiaWorker } from "../../electron/core/win32-uia";
import type { AppSettings, BarStatusPayload, OverlayEvent } from "../../electron/shared/types";

function makeScreenAdapter(): ScreenAdapter {
  const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
  return {
    getPrimaryDisplayBounds: () => bounds,
    getDisplayBoundsForPoint: () => bounds,
    getDisplayBoundsForRect: () => bounds,
    dipToScreenPoint: (p) => p,
    screenToDipPoint: (p) => p,
    getCursorScreenPoint: () => ({ x: 400, y: 300 }),
  };
}

function makeMockDriver(events: string[]): Win32Driver {
  return {
    activeWindow: () => 101n,
    activeWindowInfo: () => ({
      hwnd: 101n,
      pid: 888888,
      title: "Mock Notepad",
      bounds: { x: 0, y: 0, width: 1200, height: 800 },
    }),
    focusWindow: () => true,
    virtualScreenBounds: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    cursorPos: () => ({ x: 400, y: 300 }),
    heldKey: () => 0,
    primaryDisplayIndex: () => 0,
    move: (pt) => {
      events.push(`move:${pt.x},${pt.y}`);
      return pt;
    },
    glideTo: async (pt) => {
      events.push(`glide:${pt.x},${pt.y}`);
      return pt;
    },
    click: async (pt, btn, count, _sig, opts) => {
      events.push(`click:${pt.x},${pt.y}:${btn}:${count}:skip=${Boolean(opts?.skipGlide)}`);
    },
    drag: async () => {
      events.push("drag");
    },
    scroll: (dy) => {
      events.push(`scroll:${dy}`);
    },
    typeText: async (text) => {
      events.push(`type:${text}`);
    },
    pressChord: (keys) => {
      events.push(`key:${keys}`);
    },
  };
}

function loadMockedWindowManager(overlayEvents: OverlayEvent[], shortcuts: Map<string, () => void>, onEmergencyAbort: () => void) {
  const moduleAny = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const origLoad = moduleAny._load;
  moduleAny._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "electron") {
      class StubWin {
        visible = false;
        wcListeners = new Map<string, Array<() => void>>();
        webContents = {
          mainFrame: {},
          isDestroyed: () => false,
          send: (_ch: string, payload: OverlayEvent) => {
            if (payload && typeof payload === "object" && "type" in payload) {
              overlayEvents.push(payload);
            }
          },
          on: (ev: string, fn: () => void) => {
            const list = this.wcListeners.get(ev) ?? [];
            list.push(fn);
            this.wcListeners.set(ev, list);
          },
          once: (ev: string, fn: () => void) => {
            const list = this.wcListeners.get(ev) ?? [];
            list.push(fn);
            this.wcListeners.set(ev, list);
            if (ev === "did-finish-load") queueMicrotask(fn);
          },
          setWindowOpenHandler: () => {},
        };
        isDestroyed = () => false;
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
        destroy = () => {};
        getBounds = () => ({ x: 0, y: 0, width: 1920, height: 1080 });
        setBounds = () => {};
        setIgnoreMouseEvents = () => {};
        setAlwaysOnTop = () => {};
        setVisibleOnAllWorkspaces = () => {};
        setContentProtection = () => {};
        loadFile = async () => {};
        on = () => {};
        once = () => {};
      }
      const disp = {
        id: 1,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
        size: { width: 1920, height: 1080 },
        scaleFactor: 1,
      };
      return {
        BrowserWindow: StubWin,
        Tray: class {
          setToolTip = () => {};
          setContextMenu = () => {};
          on = () => {};
          isDestroyed = () => false;
          destroy = () => {};
        },
        Menu: { buildFromTemplate: () => ({}) },
        nativeTheme: { themeSource: "light" },
        nativeImage: { createFromPath: () => ({ isEmpty: () => true }), createEmpty: () => ({}) },
        desktopCapturer: { getSources: async () => [] },
        screen: {
          getPrimaryDisplay: () => disp,
          getAllDisplays: () => [disp],
          getDisplayMatching: () => disp,
          getDisplayNearestPoint: () => disp,
          on: () => {},
          removeListener: () => {},
        },
        globalShortcut: {
          register: (accel: string, cb: () => void) => {
            shortcuts.set(accel, cb);
            return true;
          },
          unregister: (accel: string) => shortcuts.delete(accel),
          isRegistered: (accel: string) => shortcuts.has(accel),
        },
        session: {
          defaultSession: {
            setDisplayMediaRequestHandler: () => {},
            setPermissionCheckHandler: () => {},
            setPermissionRequestHandler: () => {},
          },
        },
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };

  const wmPath = require.resolve("../../electron/windows/window-manager");
  delete require.cache[wmPath];
  const { WindowManager } = require(wmPath) as typeof import("../../electron/windows/window-manager");
  const wm = new WindowManager({
    onShowBar: () => {},
    onToggleListening: () => {},
    onStopAction: () => {},
    onEmergencyAbort,
    onQuit: () => {},
  });
  return {
    wm,
    restore: () => {
      moduleAny._load = origLoad;
    },
  };
}

test("E2E flow (a): show numbers -> click numbered target -> clear_annotations", async () => {
  const dir = mkdtempSync(join(tmpdir(), "skydesk-e2e-num-"));
  const driverEvents: string[] = [];
  const overlayEvents: OverlayEvent[] = [];
  const shortcuts = new Map<string, () => void>();
  const { wm, restore } = loadMockedWindowManager(overlayEvents, shortcuts, () => {});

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

    wm.createWindows(null, "CommandOrControl+Space", false);
    await new Promise((r) => setTimeout(r, 10));

    const kv = new KeyVaultStore(dir, {
      isEncryptionAvailable: () => true,
      encryptString: (v) => Buffer.from(v, "utf8"),
      decryptString: (b) => b.toString("utf8"),
    });
    const driver = makeMockDriver(driverEvents);
    const screenAdapter = makeScreenAdapter();
    const executor = new IsolatedActionExecutor({
      windowManager: wm,
      driver,
      keyVault: kv,
      mcpHost: { requiresApproval: () => false, callTool: async () => "ok" },
      onUpdateStatus: () => {},
      isMicActive: () => false,
      screenAdapter,
    });

    const agent = new LiveAgentController({
      keyVault: kv,
      mcpHost: { listMcpTools: () => [], waitUntilReady: async () => {} },
      executor,
      windowManager: wm,
      onUpdateStatus: () => {},
      resolveTarget: async () => null,
      inspectActiveWindow: async () => ({ title: "Mock Notepad", controls: [] }),
      captureScreenFrame: async () => null,
      showNumberedControls: async () => {
        const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
        executor.setNumberedTargets([
          {
            control: { id: "b1", role: "button", name: "Save", x: 580, y: 280, width: 80, height: 40 },
            physX: 620,
            physY: 300,
            normX: 323,
            normY: 278,
            displayBounds: bounds,
          },
        ]);
        const res = await executor.executeBatch([{ type: "numbers", points: [{ x: 323, y: 278 }] }], "show numbers");
        return { ok: res.ok, summary: res.summary, controls: [{ n: 1, name: "Save", controlType: "button", x: 323, y: 278 }] };
      },
    });

    const ac = new AbortController();
    Object.assign(agent, { currentUserTask: "Show numbers" });
    const numRes = await agent.dispatchToolCall("desktop_show_numbers", {}, new Map(), ac.signal);
    assert.equal(numRes.ok, true);
    assert.ok(overlayEvents.some((e) => e.type === "numbers"));

    const clickRes = await agent.dispatchToolCall("desktop_click_number", { number: 1 }, new Map(), ac.signal);
    assert.equal(clickRes.ok, true, String(clickRes.summary ?? ""));
    assert.ok(driverEvents.includes("click:620,300:left:1:skip=true"));

    const clearRes = await agent.dispatchToolCall("desktop_clear_overlay", {}, new Map(), ac.signal);
    assert.equal(clearRes.ok, true);
    assert.equal(executor.getNumberedTargets().length, 0);
    assert.ok(overlayEvents.some((e) => e.type === "clear"));

    agent.dispose();
    wm.dispose();
  } finally {
    moduleAny._load = origLoad;
    const execPath = require.resolve("../../electron/core/action-executor");
    delete require.cache[execPath];
    closeUiaWorker();
    restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("E2E flow (b): Always-On Wake standby ignores chatter and executes action after wake phrase 'Hi Nova, scroll down'", async () => {
  const dir = mkdtempSync(join(tmpdir(), "skydesk-e2e-wake-"));
  const driverEvents: string[] = [];
  const statusUpdates: Array<Partial<BarStatusPayload>> = [];
  let onMessageCb: ((msg: Record<string, unknown>) => void) | null = null;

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
              onMessageCb = callbacks.onmessage ?? null;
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

    const kv = new KeyVaultStore(dir, {
      isEncryptionAvailable: () => true,
      encryptString: (v) => Buffer.from(v, "utf8"),
      decryptString: (b) => b.toString("utf8"),
    });
    const settings: AppSettings = kv.saveSettings({
      provider: "gemini-live",
      assistantName: "Nova",
      wakeWord: "Nova",
      voiceMode: "wake",
    });

    const driver = makeMockDriver(driverEvents);
    const executor = new ActionExecutor({
      windowManager: {
        sendOverlayEvent: () => {},
        scheduleOverlayHide: () => {},
        clearOverlay: () => {},
        showBar: () => {},
        restoreBar: () => {},
        parkBarForCapture: () => false,
        getBarWindow: () => null,
        getLastExternalWindow: () => ({ hwnd: 101n }),
        releaseFocusToExternalWindow: () => true,
        releaseFocusWithDetails: () => ({ hasExternalFocus: true, changedFocus: false }),
        isDoubleEscapeArmed: () => false,
        armDoubleEscape: () => {},
        disarmDoubleEscape: () => {},
      },
      driver,
      keyVault: kv,
      mcpHost: { requiresApproval: () => false, callTool: async () => "ok" },
      onUpdateStatus: (p) => statusUpdates.push(p),
      isMicActive: () => true,
      screenAdapter: makeScreenAdapter(),
    });

    const deps: LiveAgentDeps = {
      keyVault: { loadSettings: () => settings, getKey: () => "AIzaFakeKey123456789012345" },
      mcpHost: { listMcpTools: () => [], waitUntilReady: async () => {} },
      executor,
      windowManager: { sendBarRequestFrame: () => {}, sendBarAudio: () => {} },
      onUpdateStatus: (p) => statusUpdates.push(p),
      resolveTarget: async () => null,
      showNumberedControls: async () => ({ ok: true, summary: "ok", controls: [] }),
      inspectActiveWindow: async () => ({ title: "", controls: [] }),
      captureScreenFrame: async () => null,
    };

    const agent = new MockedAgent(deps);
    try {
      await agent.startVoiceSession();
      assert.ok(onMessageCb);

      // 1) Standby must ignore background chatter without wake phrase.
      (onMessageCb as (m: Record<string, unknown>) => void)({
        serverContent: { inputTranscription: { text: "random background talk" }, turnComplete: true },
        toolCall: { functionCalls: [{ id: "t1", name: "desktop_scroll", args: { dy: 4 } }] },
      });
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(driverEvents.length, 0);

      // 2) Wake phrase unlocks the gate and runs the scroll action.
      (onMessageCb as (m: Record<string, unknown>) => void)({
        serverContent: { inputTranscription: { text: "Hi Nova, scroll down" } },
        toolCall: { functionCalls: [{ id: "t2", name: "desktop_scroll", args: { dy: 5 } }] },
      });
      for (let i = 0; i < 100 && !driverEvents.includes("scroll:5"); i += 1) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.ok(driverEvents.includes("scroll:5"), `Expected scroll:5, got ${driverEvents.join(",")}`);
      assert.ok(statusUpdates.some((p) => p.statusText?.includes("Nova awake")));

      // A typed correction must get a fresh abort signal on the same live socket.
      agent.interruptTurn();
      await agent.handleUserCommand("scroll up instead", new AbortController().signal);
      const emit = onMessageCb as (m: Record<string, unknown>) => void;
      emit({
        usageMetadata: { totalTokenCount: 210 },
        toolCall: { functionCalls: [{ id: "t3", name: "desktop_scroll", args: { dy: -3 } }] },
      });
      for (let i = 0; i < 100 && !driverEvents.includes("scroll:-3"); i++) {
        await new Promise(r => setTimeout(r, 10));
      }
      assert.ok(driverEvents.includes("scroll:-3"));
      assert.ok(statusUpdates.some(p => p.usage?.tokens === 210));
      agent.stopVoiceSession();
      await agent.startVoiceSession();
      (onMessageCb as (m: Record<string, unknown>) => void)({
        toolCall: { functionCalls: [{ id: "t4", name: "desktop_scroll", args: { dy: 11 } }] },
      });
      await new Promise(r => setTimeout(r, 30));
      assert.ok(!driverEvents.includes("scroll:11"), "A restarted standby must require a fresh wake phrase.");
    } finally {
      agent.dispose();
    }
  } finally {
    moduleAny._load = origLoad;
    const livePath = require.resolve("../../electron/core/live-agent");
    delete require.cache[livePath];
    rmSync(dir, { recursive: true, force: true });
  }
});

test("E2E flow (c): MCP write_file and dangerous chord approval gates (Cancel vs Allow)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "skydesk-e2e-mcp-"));
  const targetFile = join(dir, "approval-target.txt");
  const driverEvents: string[] = [];
  const statuses: BarStatusPayload[] = [];
  let currentApprovalId = "";

  const mcpHost = new McpPluginHost(join(process.cwd(), "plugins", "registry.json"));
  try {
    await mcpHost.initialize({ "mcp-filesystem": true }, [dir]);
    let fsPlugin = mcpHost.listPlugins({ "mcp-filesystem": true }).find((p) => p.id === "mcp-filesystem");
    if (!fsPlugin?.connected || fsPlugin.error) {
      await mcpHost.initialize({ "mcp-filesystem": true }, [dir]);
      fsPlugin = mcpHost.listPlugins({ "mcp-filesystem": true }).find((p) => p.id === "mcp-filesystem");
    }
    assert.equal(fsPlugin?.connected, true, fsPlugin?.error ?? "mcp-filesystem failed to connect");
    assert.equal(fsPlugin?.error, undefined, fsPlugin?.error);

    const kv = new KeyVaultStore(dir, {
      isEncryptionAvailable: () => true,
      encryptString: (v) => Buffer.from(v, "utf8"),
      decryptString: (b) => b.toString("utf8"),
    });
    const driver = makeMockDriver(driverEvents);
    const executor = new ActionExecutor({
      windowManager: {
        sendOverlayEvent: () => {},
        scheduleOverlayHide: () => {},
        clearOverlay: () => {},
        showBar: () => {},
        restoreBar: () => {},
        parkBarForCapture: () => false,
        getBarWindow: () => null,
        getLastExternalWindow: () => ({ hwnd: 101n }),
        releaseFocusToExternalWindow: () => true,
        releaseFocusWithDetails: () => ({ hasExternalFocus: true, changedFocus: false }),
        isDoubleEscapeArmed: () => false,
        armDoubleEscape: () => {},
        disarmDoubleEscape: () => {},
      },
      driver,
      keyVault: kv,
      mcpHost,
      onUpdateStatus: (patch) => {
        if (patch.approval) currentApprovalId = patch.approval.id;
        statuses.push(patch as BarStatusPayload);
      },
      isMicActive: () => false,
      screenAdapter: makeScreenAdapter(),
    });

    // 1) Cancel write_file approval -> file must NOT be created.
    const deniedRun = executor.executeBatch(
      [
        {
          type: "mcp_call",
          pluginId: "mcp-filesystem",
          tool: "write_file",
          args: { path: targetFile, content: "Should not exist" },
        },
      ],
      "Write target file",
    );
    for (let i = 0; i < 30 && !currentApprovalId; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(currentApprovalId);
    assert.equal(executor.resolveApproval(currentApprovalId, false), true);
    const deniedRes = await deniedRun;
    assert.equal(deniedRes.ok, false);
    assert.equal(existsSync(targetFile), false);

    // 2) Allow write_file approval -> file is written.
    currentApprovalId = "";
    const allowedRun = executor.executeBatch(
      [
        {
          type: "mcp_call",
          pluginId: "mcp-filesystem",
          tool: "write_file",
          args: { path: targetFile, content: "Approved MCP Content" },
        },
      ],
      "Write target file",
    );
    for (let i = 0; i < 30 && !currentApprovalId; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(currentApprovalId);
    assert.equal(executor.resolveApproval(currentApprovalId, true), true);
    const allowedRes = await allowedRun;
    assert.equal(allowedRes.ok, true, allowedRes.summary);
    assert.equal(readFileSync(targetFile, "utf8"), "Approved MCP Content");

    // 3) Dangerous chord (alt+f4) requires approval; cancel blocks pressChord.
    currentApprovalId = "";
    const chordRun = executor.executeBatch([{ type: "key", keys: "alt+f4" }], "Close app");
    for (let i = 0; i < 30 && !currentApprovalId; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(currentApprovalId);
    executor.resolveApproval(currentApprovalId, false);
    const chordRes = await chordRun;
    assert.equal(chordRes.ok, false);
    assert.equal(driverEvents.some((e) => e.startsWith("key:")), false);
  } finally {
    await mcpHost.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("E2E flow (d): Esc Esc / cancelAndWait emergency abort cleans overlay, restores bar, and resolves Ollama local turn", async () => {
  const dir = mkdtempSync(join(tmpdir(), "skydesk-e2e-abort-"));
  const overlayEvents: OverlayEvent[] = [];
  const shortcuts = new Map<string, () => void>();
  const driverEvents: string[] = [];
  let executorRef: ActionExecutor | null = null;
  let restoreCount = 0;

  const { wm, restore } = loadMockedWindowManager(overlayEvents, shortcuts, () => {
    void executorRef?.cancelAndWait("Emergency stop (Esc Esc)", { fromEmergency: true });
  });

  // Also test local Ollama HTTP mock end-to-end with ActionExecutor.
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}") as { messages?: Array<{ role: string }> };
      const hasToolMsg = (parsed.messages ?? []).some((m) => m.role === "tool");
      res.writeHead(200, { "content-type": "application/json" });
      if (!hasToolMsg) {
        res.end(
          JSON.stringify({
            message: {
              role: "assistant",
              content: "",
              tool_calls: [{ function: { name: "desktop_scroll", arguments: { dy: -3 } } }],
            },
          }),
        );
      } else {
        res.end(JSON.stringify({ message: { role: "assistant", content: "Scrolled up cleanly." } }));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  try {
    wm.createWindows(null, "CommandOrControl+Space", false);
    const kv = new KeyVaultStore(dir, {
      isEncryptionAvailable: () => true,
      encryptString: (v) => Buffer.from(v, "utf8"),
      decryptString: (b) => b.toString("utf8"),
    });
    writeFileSync(join(dir, "keep.txt"), "ok", "utf8");
    const settings = kv.saveSettings({ provider: "ollama", ollamaUrl: `http://127.0.0.1:${port}`, ollamaModel: "qwen2.5vl" });

    const origRestore = wm.restoreBar.bind(wm);
    wm.restoreBar = () => {
      restoreCount += 1;
      origRestore();
    };

    const executor = new ActionExecutor({
      windowManager: wm,
      driver: makeMockDriver(driverEvents),
      keyVault: kv,
      mcpHost: { requiresApproval: () => false, callTool: async () => "ok" },
      onUpdateStatus: () => {},
      isMicActive: () => false,
      screenAdapter: makeScreenAdapter(),
    });
    executorRef = executor;

    const agent = new LiveAgentController({
      keyVault: { loadSettings: () => settings, getKey: () => null },
      mcpHost: { listMcpTools: () => [], waitUntilReady: async () => {} },
      executor,
      windowManager: wm,
      onUpdateStatus: () => {},
      resolveTarget: async () => null,
      showNumberedControls: async () => ({ ok: true, summary: "ok", controls: [] }),
      inspectActiveWindow: async () => ({ title: "", controls: [] }),
      captureScreenFrame: async () => "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
    });

    await agent.handleUserCommand("scroll up", new AbortController().signal);
    assert.ok(driverEvents.includes("scroll:-3"));

    // Arm Esc Esc, start a long wait, trigger double-Escape -> clean abort + overlay clear + bar restore.
    wm.armDoubleEscape();
    const esc = shortcuts.get("Escape");
    assert.ok(esc);
    const longBatch = executor.executeBatch([{ type: "wait", ms: 5000 }], "Long wait");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(executor.isRunning(), true);
    esc();
    esc();
    const abortResult = await longBatch;
    assert.equal(abortResult.ok, false);
    assert.equal(executor.isRunning(), false);
    assert.ok(overlayEvents.some((e) => e.type === "clear"));
    assert.ok(restoreCount >= 1);

    agent.dispose();
    wm.dispose();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    restore();
    rmSync(dir, { recursive: true, force: true });
  }
});
