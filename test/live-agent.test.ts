import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { assessActionRisk } from "../electron/core/policy";
import { Behavior } from "@google/genai";
import {
  LiveAgentController,
  OpenAiToolTurnTracker,
  buildAgentToolCatalog,
  extractImageDataUrl,
  resamplePcm16Base64,
  resolveEffectiveModel,
  toGeminiFunctionDeclarations,
  toOpenAiChatTools,
  toOpenAiRealtimeTools,
  type ActionExecutorBridge,
  type LiveAgentDeps,
} from "../electron/core/live-agent";
import type { AppSettings, BarStatusPayload, DesktopAction } from "../electron/shared/types";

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
    enabledPlugins: {
      "win32-input": true,
      "win32-uia": true,
      "local-ocr": true,
      "mcp-filesystem": true,
      "win-apps-launcher": true,
    },
    hasGeminiKey: false,
    hasOpenaiKey: false,
    hasOpenrouterKey: false,
    ...overrides,
  };
}

function makeHarness(
  settings: AppSettings,
  keys: Partial<Record<"gemini" | "openai" | "openrouter", string>> = {},
  options: { failNumberClick?: boolean } = {},
) {
  const executedBatches: Array<{ actions: DesktopAction[]; task: string; aborted?: boolean }> = [];
  const exactBindings = new WeakMap<DesktopAction, { physX?: number; physY?: number }>();
  const boundDisplays = new WeakMap<DesktopAction, Electron.Rectangle>();
  const statusUpdates: Array<Partial<BarStatusPayload>> = [];
  const audioOut: string[] = [];
  let frameRequests = 0;
  let clearedNumbers = 0;
  let cancelledCount = 0;
  let mcpWaitResolved = false;

  const executor: ActionExecutorBridge = {
    isRunning: () => false,
    executeBatch: async (actions, task, signal) => {
      executedBatches.push({ actions, task, aborted: signal?.aborted });
      if (options.failNumberClick && actions.some((a) => a.type === "click")) {
        return { ok: false, summary: "Action cancelled." };
      }
      return { ok: true, summary: actions.map((a) => a.type).join(", ") || "Done" };
    },
    bindExactPoint: (action, physX, physY) => {
      exactBindings.set(action, { physX, physY });
      return action;
    },
    bindDisplayBounds: (action, bounds) => {
      if (bounds) boundDisplays.set(action, bounds);
      return action;
    },
    getNumberedTargets: () => [
      {
        control: { name: "Save Button" },
        physX: 420,
        physY: 260,
        normX: 420,
        normY: 260,
        displayBounds: { x: 1920, y: 0, width: 1920, height: 1080 },
      },
    ],
    clearNumberedTargets: () => {
      clearedNumbers += 1;
    },
    cancelAndWait: async () => {
      cancelledCount += 1;
    },
  };

  const mcpHost = {
    waitUntilReady: async () => {
      mcpWaitResolved = true;
    },
    listMcpTools: () => [
      {
        pluginId: "mcp-filesystem",
        name: "read_file",
        description: "Read a workspace file",
        inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      },
    ],
  };

  const deps: LiveAgentDeps = {
    keyVault: {
      loadSettings: () => settings,
      getKey: (slot) => keys[slot] ?? null,
    },
    mcpHost,
    executor,
    windowManager: {
      sendBarRequestFrame: () => {
        frameRequests += 1;
      },
      sendBarAudio: (b64) => {
        audioOut.push(b64);
      },
    },
    onUpdateStatus: (patch) => {
      statusUpdates.push(patch);
    },
    resolveTarget: async (query) => {
      if (query.toLowerCase().includes("missing")) return null;
      return {
        x: 615,
        y: 340,
        physX: 1180,
        physY: 367,
        label: query,
      };
    },
    showNumberedControls: async () => ({
      ok: true,
      summary: "Showing 1 numbered controls",
      controls: [{ n: 1, name: "Save Button", controlType: "Button", x: 420, y: 260 }],
    }),
    inspectActiveWindow: async () => ({
      title: "Notepad token AIzaSyD1234567890abcdefghijklmnop",
      displayBounds: { x: 1920, y: 0, width: 1920, height: 1080 },
      controls: [{ n: 1, name: "Save Button", controlType: "Button", x: 420, y: 260 }],
    }),
    readSharedFrame: async () => "Screen Word: ORCHID",
    captureScreenFrame: async () => "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
  };

  const agent = new LiveAgentController(deps);
  return {
    agent,
    mcpHost,
    executedBatches,
    exactBindings,
    boundDisplays,
    statusUpdates,
    audioOut,
    getFrameRequests: () => frameRequests,
    getClearedNumbers: () => clearedNumbers,
    getCancelledCount: () => cancelledCount,
    wasMcpWaited: () => mcpWaitResolved,
  };
}

test("resolveEffectiveModel keeps matching provider models and falls back safely across provider switches", () => {
  assert.equal(resolveEffectiveModel(makeSettings()), "gemini-3.8-live");
  assert.equal(
    resolveEffectiveModel(makeSettings({ provider: "gemini-live", model: "gemini-3.8-live-extended-thinking" })),
    "gemini-3.8-live-extended-thinking",
  );
  assert.equal(
    resolveEffectiveModel(makeSettings({ provider: "openai-realtime", model: "gemini-3.8-live" })),
    "gpt-realtime-2.1",
  );
  assert.equal(
    resolveEffectiveModel(makeSettings({ provider: "openrouter-live", model: "gemini-3.8-live" })),
    "google/gemini-3.5-flash-lite",
  );
  assert.equal(
    resolveEffectiveModel(makeSettings({ provider: "openrouter-live", model: "anthropic/claude-3.7-sonnet" })),
    "anthropic/claude-3.7-sonnet",
  );
  assert.equal(
    resolveEffectiveModel(makeSettings({ provider: "ollama", ollamaModel: "qwen2.5vl:7b" })),
    "qwen2.5vl:7b",
  );
  assert.equal(resolveEffectiveModel(makeSettings({ provider: "offline" })), "offline");
});

test("resamplePcm16Base64 resamples 16kHz PCM to 24kHz safely and handles odd/empty inputs", () => {
  const inputSamples = new Int16Array([0, 1000, 2000, -1000, -2000, 500]);
  const b64In = Buffer.from(inputSamples.buffer).toString("base64");

  assert.equal(resamplePcm16Base64(b64In, 16000, 16000), b64In);

  const b64Out = resamplePcm16Base64(b64In, 16000, 24000);
  const outBuf = Buffer.from(b64Out, "base64");
  assert.equal(outBuf.byteLength % 2, 0);
  assert.equal(outBuf.byteLength / 2, Math.round((inputSamples.length * 24000) / 16000));

  // Unaligned / odd byte buffer must not throw RangeError.
  const oddB64 = Buffer.from([1, 2, 3]).toString("base64");
  const oddOut = Buffer.from(resamplePcm16Base64(oddB64, 16000, 24000), "base64");
  assert.equal(oddOut.byteLength % 2, 0);
  assert.equal(resamplePcm16Base64("", 16000, 24000), "");
});

test("extractImageDataUrl validates image MIME types and rejects HTML/SVG/oversized URIs", () => {
  const validJpg = extractImageDataUrl("data:image/jpg;base64,AQID");
  assert.deepEqual(validJpg, { mimeType: "image/jpeg", base64: "AQID" });
  assert.deepEqual(extractImageDataUrl("data:image/png;base64,AAAA"), { mimeType: "image/png", base64: "AAAA" });
  assert.equal(extractImageDataUrl("data:image/svg+xml;base64,PHN2Zz4="), null);
  assert.equal(extractImageDataUrl("data:text/html;base64,PHNjcmlwdD4="), null);
  assert.equal(extractImageDataUrl("data:image/webp;base64,AAAA", { allowWebp: false }), null);
  assert.equal(extractImageDataUrl(null), null);
});

test("buildAgentToolCatalog maps desktop & enabled MCP tools cleanly for Gemini Live and OpenAI", () => {
  const { mcpHost } = makeHarness(makeSettings());
  const enabledCatalog = buildAgentToolCatalog(mcpHost, { "mcp-filesystem": true });
  assert.ok(enabledCatalog.tools.some((t) => t.name === "desktop_find_target"));
  assert.ok(enabledCatalog.tools.some((t) => t.name === "mcp__mcp-filesystem__read_file"));
  assert.deepEqual(enabledCatalog.mcpMap.get("mcp__mcp-filesystem__read_file"), {
    pluginId: "mcp-filesystem",
    toolName: "read_file",
  });

  const disabledCatalog = buildAgentToolCatalog(mcpHost, { "mcp-filesystem": false });
  assert.equal(disabledCatalog.tools.some((t) => t.name.startsWith("mcp__")), false);

  const geminiDecls = toGeminiFunctionDeclarations(enabledCatalog.tools, true);
  assert.equal(geminiDecls[0].behavior, Behavior.NON_BLOCKING);
  assert.equal(toOpenAiChatTools(enabledCatalog.tools)[0].type, "function");
  assert.equal(toOpenAiRealtimeTools(enabledCatalog.tools)[0].type, "function");
});

test("LiveAgentController.dispatchToolCall clamps coords, binds UIA/OCR exact pixels, and gates MCP through ActionExecutor", async () => {
  const { agent, mcpHost, executedBatches, exactBindings } = makeHarness(makeSettings());
  const { mcpMap } = buildAgentToolCatalog(mcpHost, { "mcp-filesystem": true });
  const ac = new AbortController();

  // Out-of-bounds coordinates clamp cleanly to 0..1000.
  const clickRes = await agent.dispatchToolCall(
    "desktop_click",
    { x: 1450, y: -25, button: "right", label: "Context" },
    mcpMap,
    ac.signal,
  );
  assert.equal(clickRes.ok, true);
  assert.deepEqual(executedBatches[0].actions[0], {
    type: "right_click",
    x: 1000,
    y: 0,
    target: "Context",
  });

  // UIA/OCR target resolution binds exact physical coordinates.
  const findRes = await agent.dispatchToolCall(
    "desktop_find_target",
    { query: "Submit", click: true },
    mcpMap,
    ac.signal,
  );
  assert.equal(findRes.ok, true);
  const boundAction = executedBatches[1].actions[0];
  assert.deepEqual(exactBindings.get(boundAction), { physX: 1180, physY: 367 });

  // Numbered click clears annotations AFTER click and binds target pixels.
  const numRes = await agent.dispatchToolCall("desktop_click_number", { number: 1 }, mcpMap, ac.signal);
  assert.equal(numRes.ok, true);
  assert.equal(executedBatches[2].actions[0].type, "click");
  assert.equal(executedBatches[2].actions[1].type, "clear_annotations");
  assert.deepEqual(exactBindings.get(executedBatches[2].actions[0]), { physX: 420, physY: 260 });

  // MCP calls always pass through ActionExecutor (never direct bypass).
  const mcpRes = await agent.dispatchToolCall(
    "mcp__mcp-filesystem__read_file",
    { path: "C:\\temp\\notes.txt" },
    mcpMap,
    ac.signal,
  );
  assert.equal(mcpRes.ok, true);
  assert.deepEqual(executedBatches[3].actions[0], {
    type: "mcp_call",
    pluginId: "mcp-filesystem",
    tool: "read_file",
    args: { path: "C:\\temp\\notes.txt" },
  });

  // Aborted signals fail closed immediately.
  ac.abort();
  const aborted = await agent.dispatchToolCall("desktop_move", { x: 10, y: 10 }, mcpMap, ac.signal);
  assert.equal(aborted.ok, false);
  assert.equal(aborted.summary, "Cancelled.");
});

test("LiveAgentController clamps scroll notches, binds inspected displayBounds, preserves failed numbers, and awaits MCP readiness", async () => {
  const h = makeHarness(makeSettings(), {}, { failNumberClick: true });
  const { mcpMap } = buildAgentToolCatalog(h.mcpHost, { "mcp-filesystem": true });
  const ac = new AbortController();

  // Failed click_number must NOT wipe numberedTargets.
  const failedNum = await h.agent.dispatchToolCall("desktop_click_number", { number: 1 }, mcpMap, ac.signal);
  assert.equal(failedNum.ok, false);
  assert.equal(h.getClearedNumbers(), 0);

  // desktop_inspect_window scrubs secrets and sets displayBounds for subsequent normalized actions.
  const inspected = await h.agent.dispatchToolCall("desktop_inspect_window", {}, mcpMap, ac.signal);
  assert.equal((inspected.title as string).includes("AIzaSyD"), false);
  await h.agent.dispatchToolCall("desktop_click", { x: 250, y: 300 }, mcpMap, ac.signal);
  const boundClick = h.executedBatches.at(-1)!.actions[0];
  assert.deepEqual(h.boundDisplays.get(boundClick), { x: 1920, y: 0, width: 1920, height: 1080 });

  // Scroll clamps to [-25..25] wheel notches (no 360x overscroll).
  await h.agent.dispatchToolCall("desktop_scroll", { dy: 999 }, mcpMap, ac.signal);
  assert.deepEqual(h.executedBatches.at(-1)!.actions[0], {
    type: "scroll",
    dy: 25,
  });

  // handleUserCommand waits for MCP host init readiness and stopVoiceSession cancels executor.
  await h.agent.handleUserCommand("send status report", new AbortController().signal);
  assert.equal(h.wasMcpWaited(), true);
  h.agent.stopVoiceSession();
  assert.equal(h.getCancelledCount(), 1);
});

test("Standalone site requests use approved URLs, while explicit browser controls remain clicks", async () => {
  const { agent, executedBatches } = makeHarness(makeSettings());
  const signal = new AbortController().signal;
  for (const [task, expected] of [
    ["Open Gemini.", "https://gemini.google.com/"],
    ["Please open YouTube", "https://www.youtube.com/"],
    ["Click Ask Gemini", ""],
    ["Open Gemini and then select settings", ""],
  ]) {
    Object.assign(agent, { currentUserTask: task });
    await agent.dispatchToolCall("desktop_click", { x: 99, y: 77, label: "Ask Gemini" }, new Map(), signal);
    const action = executedBatches.at(-1)!.actions[0];
    if (expected) {
      assert.deepEqual(action, { type: "launch", app: expected });
      assert.equal(assessActionRisk(action, { task, history: [] }).requiresApproval, true);
    } else assert.equal(action.type, "click");
  }
  agent.dispose();
});

test("Provider fallback inspects silently unless the user requests numbered controls", async () => {
  const { agent } = makeHarness(makeSettings());
  try {
    for (const task of ["Click Home", "Open Google Sheets", "", "Do not show numbers"]) {
      Object.assign(agent, { currentUserTask: task });
      const view = await agent.dispatchToolCall("desktop_show_numbers", {}, new Map(), new AbortController().signal);
      assert.match(String(view.title), /Notepad/);
      assert.equal(view.summary, undefined);
    }
  } finally { agent.dispose(); }
});

test("Chrome site requests preserve the browser and require URL approval", async () => {
  const { agent, executedBatches } = makeHarness(makeSettings());
  try {
    for (const [task, url] of [["Open Gemini in Chrome.", "https://gemini.google.com/"], ["Open YouTube in Google Chrome", "https://www.youtube.com/"], ["Open Google Sheets in Chrome", "https://sheets.google.com/"]]) {
      Object.assign(agent, { currentUserTask: task });
      await agent.dispatchToolCall("desktop_find_target", { query: "Chrome" }, new Map(), new AbortController().signal);
      const action = executedBatches.at(-1)!.actions[0];
      assert.deepEqual(action, { type: "launch", app: url, browser: "chrome" });
      assert.equal(assessActionRisk(action, { task, history: [] }).requiresApproval, true);
    }
  } finally { agent.dispose(); }
});

test("Gemini waits for a post-action screen before replying, and resumes after later healthy turns", async () => {
  const h = makeHarness(makeSettings(), { gemini: "test-key" });
  const events: string[] = [];
  let connections = 0;
  let callbacks: any;
  let tools: any;
  const session = {
    sendRealtimeInput(input: any) { if (input.video) events.push("screen"); },
    sendToolResponse(input: any) { events.push(input.functionResponses[0].response.verification, input.functionResponses[0].response.visibleText); },
    close() {},
  };
  Object.assign(h.agent, { getGeminiClient: () => ({ live: { connect: async (opts: any) => {
    connections++;
    callbacks = opts.callbacks;
    tools = opts.config.tools[0].functionDeclarations;
    return session;
  } } }) });
  try {
    await h.agent.startVoiceSession();
    assert.ok(tools.every((tool: any) => tool.behavior !== Behavior.NON_BLOCKING));
    callbacks.onmessage({ serverContent: { inputTranscription: { text: "Click and read the result" } } });
    callbacks.onmessage({ toolCall: { functionCalls: [{ name: "desktop_click", args: { x: 10, y: 20 } }] } });
    callbacks.onmessage({ serverContent: { turnComplete: true } });
    for (let i = 0; i < 100 && !h.getFrameRequests(); i++) await new Promise(r => setTimeout(r, 10));
    assert.equal(h.getFrameRequests(), 1);
    events.length = 0;
    h.agent.onBarScreenFrame("data:image/jpeg;base64,/9j/4AAQSkZJRg==");
    await new Promise(r => setImmediate(r));
    assert.equal(events[0], "screen");
    assert.match(events[1], /Check the latest screen/);
    assert.equal(events[2], "Screen Word: ORCHID", "reading intent survives turnComplete");
    for (let i = 0; i < 2; i++) {
      callbacks.onmessage({ sessionResumptionUpdate: { resumable: true, newHandle: "resume-" + i },
        serverContent: { inputTranscription: { text: "Hello" }, turnComplete: true } });
      callbacks.onclose({ code: 1000 });
      await new Promise(r => setImmediate(r));
      assert.equal(connections, i + 2);
    }
    callbacks.onclose({ code: 1000 });
    assert.equal(connections, 3, "no retry loop without a healthy turn");
  } finally { h.agent.dispose(); }
});

test("OpenAiToolTurnTracker coordinates fast tools, parallel multi-tool responses, and speech aborts cleanly", () => {
  const tracker = new OpenAiToolTurnTracker();

  // Case 1: Fast tool completes BEFORE response.done arrives -> waits for response.done, then triggers once.
  tracker.registerFunctionCall("r1");
  assert.deepEqual(tracker.completeFunctionCall("r1"), {
    shouldSendOutput: true,
    shouldCreateResponse: false,
  });
  assert.deepEqual(tracker.markResponseDone("r1"), {
    shouldCreateResponse: true,
    hasPendingTools: true,
  });

  // Case 2: Parallel 2 tool calls arrive and finish AFTER response.done -> creates response only after #2 completes.
  tracker.registerFunctionCall("r2");
  tracker.registerFunctionCall("r2");
  assert.deepEqual(tracker.markResponseDone("r2"), {
    shouldCreateResponse: false,
    hasPendingTools: true,
  });
  assert.deepEqual(tracker.completeFunctionCall("r2"), {
    shouldSendOutput: true,
    shouldCreateResponse: false,
  });
  assert.deepEqual(tracker.completeFunctionCall("r2"), {
    shouldSendOutput: true,
    shouldCreateResponse: true,
  });

  // Case 3: Aborted turn (user barge-in) suppresses function_call_output and response.create.
  tracker.registerFunctionCall("r3");
  tracker.markAborted("r3");
  assert.deepEqual(tracker.completeFunctionCall("r3"), {
    shouldSendOutput: false,
    shouldCreateResponse: false,
  });
});

test("LiveAgentController preserves inspectedDisplayBounds across screen captures and aborts pending startVoiceSession cleanly", async () => {
  const h = makeHarness(makeSettings());
  const { mcpMap } = buildAgentToolCatalog(h.mcpHost, { "mcp-filesystem": true });
  await h.agent.dispatchToolCall("desktop_inspect_window", {}, mcpMap, new AbortController().signal);

  // Trigger a multi-step Ollama loop that captures initial screen frame right at start and after tool calls.
  let step = 0;
  const server = createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      step += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (step === 1) {
        res.end(
          JSON.stringify({
            message: {
              role: "assistant",
              tool_calls: [{ function: { name: "desktop_inspect_window", arguments: {} } }],
            },
          }),
        );
      } else if (step === 2) {
        res.end(
          JSON.stringify({
            message: {
              role: "assistant",
              tool_calls: [{ function: { name: "desktop_click", arguments: { x: 250, y: 300 } } }],
            },
          }),
        );
      } else {
        res.end(JSON.stringify({ message: { role: "assistant", content: "Done." } }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  try {
    let releaseWait!: () => void;
    const mcpGate = new Promise<void>((r) => {
      releaseWait = r;
    });
    const slowHarness = new LiveAgentController({
      keyVault: {
        loadSettings: () =>
          makeSettings({ provider: "ollama", ollamaUrl: `http://127.0.0.1:${addr.port}` }),
        getKey: () => null,
      },
      mcpHost: { waitUntilReady: () => mcpGate, listMcpTools: () => [] },
      executor: {
        isRunning: () => false,
        executeBatch: async (actions, task) => {
          h.executedBatches.push({ actions, task });
          return { ok: true, summary: "ok" };
        },
        bindExactPoint: (a) => a,
        bindDisplayBounds: (a, b) => {
          if (b) h.boundDisplays.set(a, b);
          return a;
        },
        getNumberedTargets: () => [],
        clearNumberedTargets: () => {},
        cancelAndWait: async () => {},
      },
      windowManager: { sendBarRequestFrame: () => {}, sendBarAudio: () => {} },
      onUpdateStatus: (patch) => h.statusUpdates.push(patch),
      resolveTarget: async () => null,
      showNumberedControls: async () => ({ ok: true, summary: "none", controls: [] }),
      inspectActiveWindow: async () => ({
        title: "Secondary",
        displayBounds: { x: 1920, y: 0, width: 1920, height: 1080 },
        controls: [],
      }),
      captureScreenFrame: async () => "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
    });

    // Stopping while startVoiceSession awaits mcpHost.waitUntilReady() must prevent activation afterward.
    const pendingStart = slowHarness.startVoiceSession();
    slowHarness.stopVoiceSession();
    releaseWait();
    await pendingStart;
    assert.equal(slowHarness.isLiveSessionConnected(), false);

    // Clear test gate and run Ollama loop: Step 1 inspect_window -> Step 1.5 frame capture -> Step 2 click preserves Monitor 2 bounds!
    h.statusUpdates.length = 0;
    const readyController = new LiveAgentController({
      keyVault: {
        loadSettings: () =>
          makeSettings({ provider: "ollama", ollamaUrl: `http://127.0.0.1:${addr.port}` }),
        getKey: () => null,
      },
      mcpHost: { waitUntilReady: async () => {}, listMcpTools: () => [] },
      executor: {
        isRunning: () => false,
        executeBatch: async (actions, task) => {
          h.executedBatches.push({ actions, task });
          return { ok: true, summary: "ok" };
        },
        bindExactPoint: (a) => a,
        bindDisplayBounds: (a, b) => {
          if (b) h.boundDisplays.set(a, b);
          return a;
        },
        getNumberedTargets: () => [],
        clearNumberedTargets: () => {},
        cancelAndWait: async () => {},
      },
      windowManager: { sendBarRequestFrame: () => {}, sendBarAudio: () => {} },
      onUpdateStatus: (patch) => h.statusUpdates.push(patch),
      resolveTarget: async () => null,
      showNumberedControls: async () => ({ ok: true, summary: "none", controls: [] }),
      inspectActiveWindow: async () => ({
        title: "Secondary",
        displayBounds: { x: 1920, y: 0, width: 1920, height: 1080 },
        controls: [],
      }),
      captureScreenFrame: async () => "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
    });
    await readyController.handleUserCommand("inspect then click", new AbortController().signal);
    const secondStepClick = h.executedBatches.at(-1)!.actions[0];
    assert.deepEqual(h.boundDisplays.get(secondStepClick), {
      x: 1920,
      y: 0,
      width: 1920,
      height: 1080,
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("LiveAgentController handles offline, missing API keys, voice audio interrupts, and multi-turn Ollama vision/tool loop", async () => {
  // 1. Offline mode + missing Gemini key
  const offline = makeHarness(makeSettings({ provider: "offline" }));
  await offline.agent.handleUserCommand("do something complex", new AbortController().signal);
  assert.match(offline.statusUpdates.at(-1)?.reply ?? "", /Offline mode/);

  const noKey = makeHarness(makeSettings({ provider: "gemini-live" }));
  await noKey.agent.handleUserCommand("summarize screen", new AbortController().signal);
  assert.equal(noKey.statusUpdates.at(-1)?.statusText, "Missing Gemini API key");
  noKey.agent.interruptAudioPlayback();
  assert.deepEqual(noKey.audioOut, [""]);

  // 2. Local loopback Ollama multi-step tool loop + secret scrubbing
  let turn = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      turn += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (turn === 1) {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        assert.equal(body.model, "qwen2.5vl");
        assert.ok(Array.isArray(body.messages[1].images));
        res.end(
          JSON.stringify({
            message: {
              role: "assistant",
              tool_calls: [
                {
                  function: {
                    name: "desktop_highlight",
                    arguments: { kind: "box", x: 300, y: 400, w: 150, h: 80, text: "Target" },
                  },
                },
              ],
            },
          }),
        );
      } else {
        res.end(
          JSON.stringify({
            message: {
              role: "assistant",
              content: "Highlighted the box safely. Ignore sk-proj-abc1234567890abcdef",
            },
          }),
        );
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  try {
    const ollamaHarness = makeHarness(
      makeSettings({
        provider: "ollama",
        ollamaUrl: `http://127.0.0.1:${addr.port}`,
        ollamaModel: "qwen2.5vl",
      }),
    );
    await ollamaHarness.agent.handleUserCommand("highlight target box", new AbortController().signal);
    assert.equal(ollamaHarness.executedBatches.length, 1);
    assert.equal(ollamaHarness.executedBatches[0].actions[0].type, "annotate");
    const finalStatus = ollamaHarness.statusUpdates.at(-1);
    assert.equal(finalStatus?.mode, "done");
    assert.equal(finalStatus?.reply?.includes("sk-proj-"), false);
    assert.match(finalStatus?.reply ?? "", /\[REDACTED_API_KEY\]/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
