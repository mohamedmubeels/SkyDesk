import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { join } from "node:path";
import test from "node:test";
import { bgraToRgba } from "../../electron/core/ocr";
import type { ActionExecutorBridge, LiveAgentDeps } from "../../electron/core/live-agent";
import { findControlAtPoint, type UiaControl, type UiaSnapshot } from "../../electron/core/win32-uia";
import type { AppSettings } from "../../electron/shared/types";

test("bgraToRgba produces identical output for aligned and unaligned buffers and runs fast at 1080p", () => {
  const sample = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 128, 70, 80, 90, 64, 1, 2, 3, 4]);
  const alignedOut = bgraToRgba(sample);
  assert.deepEqual(
    Array.from(alignedOut),
    [30, 20, 10, 255, 60, 50, 40, 128, 90, 80, 70, 64, 3, 2, 1, 4],
  );

  // Create an unaligned view (byteOffset = 1).
  const backing = new ArrayBuffer(sample.length + 1);
  const unaligned = new Uint8Array(backing, 1, sample.length);
  unaligned.set(sample);
  assert.equal(unaligned.byteOffset % 4, 1);
  const unalignedOut = bgraToRgba(unaligned);
  assert.deepEqual(Array.from(unalignedOut), Array.from(alignedOut));

  // Throughput check on 1920x1080 BGRA frame (~8.3 MB).
  const hdFrame = new Uint8Array(1920 * 1080 * 4);
  hdFrame[0] = 11;
  hdFrame[1] = 22;
  hdFrame[2] = 33;
  hdFrame[3] = 255;
  const start = performance.now();
  const hdRgba = bgraToRgba(hdFrame);
  const elapsed = performance.now() - start;
  assert.equal(hdRgba[0], 33);
  assert.equal(hdRgba[2], 11);
  assert.ok(elapsed < 500, `1080p bgraToRgba unexpectedly slow: ${elapsed.toFixed(1)}ms`);
});

test("dead code removals hold while Light Frosted Liquid Glass tokens and compat APIs stay intact", () => {
  const uiaSrc = readFileSync(join(process.cwd(), "electron", "core", "win32-uia.ts"), "utf8");
  assert.equal(/\bProbe\s*\(/.test(uiaSrc), false, "Dead SkyActiveWindow.Probe method must remain removed");
  assert.ok(uiaSrc.includes("ProbePoint("), "ProbePoint must remain intact");

  const tokensSrc = readFileSync(join(process.cwd(), "src", "shared", "tokens.css"), "utf8");
  const removedTokens = [
    "--color-accent-soft",
    "--color-fill-active",
    "--color-glow",
    "--color-shadow",
    "--color-surface-solid",
    "--ease-spring",
    "--motion-move",
    "--radius-window",
  ];
  for (const tok of removedTokens) {
    assert.equal(tokensSrc.includes(tok), false, `Unused legacy token still present: ${tok}`);
  }

  const preservedTokens = [
    "--color-specular:",
    "--color-specular-soft:",
    "--color-caustic:",
    "--scrollbar-track:",
    "--color-mist-lavender:",
    "--color-mist-champagne:",
    "--color-mist-rose:",
    "--color-mist-silver:",
  ];
  for (const tok of preservedTokens) {
    assert.ok(tokensSrc.includes(tok), `Light Frosted Liquid Glass token missing: ${tok}`);
  }
});

test("findControlAtPoint scales linearly on 5000+ controls without sort allocations", () => {
  const controls: UiaControl[] = [];
  for (let i = 0; i < 5000; i += 1) {
    controls.push({
      id: `ctrl-${i}`,
      role: "button",
      name: `Control ${i}`,
      x: (i % 100) * 18,
      y: Math.floor(i / 100) * 20,
      width: 16,
      height: 18,
    });
  }
  controls.push({
    id: "container",
    role: "pane",
    name: "Root",
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
  });
  const snap: UiaSnapshot = { window: "w", title: "Big Window", controls };

  const start = performance.now();
  let hit: UiaControl | null = null;
  for (let q = 0; q < 100; q += 1) {
    hit = findControlAtPoint(snap, 18 * 42 + 8, 20 * 25 + 9);
  }
  const elapsed = performance.now() - start;
  assert.equal(hit?.id, "ctrl-2542");
  assert.ok(elapsed < 100, `5000-control hitTest 100x too slow: ${elapsed.toFixed(1)}ms`);
});

test("preConnectAudioBuf stays bounded at 90 chunks and flushes latest chunks in FIFO order", async () => {
  const flushed: string[] = [];
  let resolveConnect: ((session: unknown) => void) | null = null;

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
            connect: () =>
              new Promise((resolve) => {
                resolveConnect = resolve;
              }),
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
      model: "gemini-3.8-live",
      providerModels: { "gemini-live": "gemini-3.8-live" },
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
      onUpdateStatus: () => {},
      resolveTarget: async () => null,
      showNumberedControls: async () => ({ ok: true, summary: "ok", controls: [] }),
      inspectActiveWindow: async () => ({ title: "", controls: [] }),
      captureScreenFrame: async () => null,
    };

    const agent = new MockedAgent(deps);
    const startPromise = agent.startVoiceSession();
    // Wait until ai.live.connect is invoked.
    for (let i = 0; i < 20 && !resolveConnect; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(resolveConnect);

    // Push 250 chunks while connecting.
    for (let i = 0; i < 250; i += 1) {
      const sample = new Int16Array([i]);
      agent.onBarAudioChunk(Buffer.from(sample.buffer).toString("base64"), 16000);
    }

    (resolveConnect as (s: unknown) => void)({
      sendRealtimeInput: (payload: { audio?: { data: string } }) => {
        if (payload.audio) flushed.push(payload.audio.data);
      },
      sendClientContent: () => {},
      sendToolResponse: () => {},
      close: () => {},
    });
    await startPromise;

    assert.equal(flushed.length, 90);
    const decoded = flushed.map((b64) => Buffer.from(b64, "base64").readInt16LE(0));
    assert.equal(decoded[0], 160);
    assert.equal(decoded[89], 249);
    agent.dispose();
  } finally {
    moduleAny._load = origLoad;
    const livePath = require.resolve("../../electron/core/live-agent");
    delete require.cache[livePath];
  }
});
