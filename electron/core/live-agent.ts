import {
  Behavior,
  GoogleGenAI,
  Modality,
  ThinkingLevel,
  type FunctionDeclaration,
  type LiveServerMessage,
  type Session,
} from "@google/genai";
import OpenAI from "openai";
import { OpenAIRealtimeWS } from "openai/realtime/ws";
import type { AppSettings, BarStatusPayload, DesktopAction, ProviderId } from "../shared/types";
import type { KeyVaultStore } from "./key-vault";
import type { McpPluginHost } from "./mcp-host";
import { scrubSecrets } from "./policy";

export const DEFAULT_PROVIDER_MODELS: Record<ProviderId, string> = {
  "gemini-live": "gemini-3.8-live",
  "openai-realtime": "gpt-realtime-2.1",
  "openrouter-live": "google/gemini-2.5-flash",
  ollama: "qwen2.5vl",
  offline: "offline",
};

const MAX_AUDIO_CHUNK_B64_CHARS = 262_144;
const MAX_FRAME_DATA_URL_CHARS = 4_000_000;
const MIN_STREAM_FRAME_INTERVAL_MS = 1200;
const LIVE_FRAME_POLL_MS = 2600;
const MAX_AGENT_LOOP_STEPS = 8;
const HTTP_TURN_TIMEOUT_MS = 45_000;
const INSPECTED_DISPLAY_TTL_MS = 15_000;
const WS_READY_STATE_OPEN = 1;

const IMAGE_DATA_URL_RE = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]{1,4000000})$/i;

const SKYDESK_SYSTEM_PROMPT = [
  "You are SkyDesk, a fast, careful Windows desktop assistant controlling the user's computer smoothly like a human.",
  "Coordinates are normalized 0..1000 relative to the active display (top-left is 0,0; bottom-right is 1000,1000).",
  "Prefer desktop_find_target (UIAutomation + offline OCR grounding) or desktop_show_numbers + desktop_click_number when targeting labeled buttons, tabs, or menu items so clicks land with exact precision.",
  "Use desktop_highlight when pointing something out visually or in Teach Mode.",
  "Safety gates run automatically before password fields, risky hotkeys, destructive commands, or sensitive MCP file writes: never attempt to bypass safety prompts.",
  "Keep spoken and written responses concise and factual, and only claim actions succeeded after the tool call returns ok: true.",
].join(" ");

export interface ResolvedScreenTarget {
  x: number;
  y: number;
  physX?: number;
  physY?: number;
  displayBounds?: Electron.Rectangle;
  w?: number;
  h?: number;
  label: string;
}

export interface AgentNumberedControl {
  n: number;
  name: string;
  controlType: string;
  x: number;
  y: number;
}

export interface ActionExecutorBridge {
  isRunning(): boolean;
  executeBatch(
    actions: DesktopAction[],
    task: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; summary: string }>;
  bindExactPoint<T extends DesktopAction>(
    action: T,
    physX?: number,
    physY?: number,
    displayBounds?: Electron.Rectangle,
  ): T;
  bindDisplayBounds<T extends DesktopAction>(action: T, displayBounds?: Electron.Rectangle): T;
  getNumberedTargets(): ReadonlyArray<{
    control: { name: string };
    physX: number;
    physY: number;
    normX: number;
    normY: number;
    displayBounds: Electron.Rectangle;
  }>;
  clearNumberedTargets(): void;
  cancelAndWait(reason?: string, options?: { fromEmergency?: boolean }): Promise<void>;
}

export interface UnifiedToolDef {
  name: string;
  description: string;
  parametersJsonSchema: Record<string, unknown>;
}

export interface LiveAgentDeps {
  keyVault: Pick<KeyVaultStore, "loadSettings" | "getKey">;
  mcpHost: Pick<McpPluginHost, "listMcpTools" | "waitUntilReady">;
  executor: ActionExecutorBridge;
  windowManager: {
    sendBarRequestFrame(): void;
    sendBarAudio(pcmBase64: string): void;
  };
  onUpdateStatus: (patch: Partial<BarStatusPayload>) => void;
  resolveTarget: (query: string, signal?: AbortSignal) => Promise<ResolvedScreenTarget | null>;
  showNumberedControls: (
    taskLabel: string,
    signal?: AbortSignal,
  ) => Promise<{
    ok: boolean;
    summary: string;
    controls: AgentNumberedControl[];
    displayBounds?: Electron.Rectangle;
  }>;
  inspectActiveWindow: (
    signal?: AbortSignal,
  ) => Promise<{
    title: string;
    controls: AgentNumberedControl[];
    displayBounds?: Electron.Rectangle;
  }>;
  captureScreenFrame: (signal?: AbortSignal) => Promise<string | null>;
  isPauseBlocked?: () => boolean;
}

/** Coordinates OpenAI Realtime parallel tool calls and response.done ordering before triggering response.create. */
export class OpenAiToolTurnTracker {
  private pendingCounts = new Map<string, number>();
  private sawTools = new Set<string>();
  private doneSeen = new Set<string>();
  private aborted = new Set<string>();

  registerFunctionCall(responseId: string | undefined): void {
    if (!responseId) return;
    this.sawTools.add(responseId);
    this.pendingCounts.set(responseId, (this.pendingCounts.get(responseId) ?? 0) + 1);
  }

  markAborted(responseId: string | undefined): void {
    if (!responseId) return;
    this.aborted.add(responseId);
    this.cleanupIfTerminal(responseId);
  }

  markResponseDone(responseId: string | undefined): {
    shouldCreateResponse: boolean;
    hasPendingTools: boolean;
  } {
    if (!responseId) {
      return { shouldCreateResponse: false, hasPendingTools: false };
    }
    this.doneSeen.add(responseId);
    const hasTools = this.sawTools.has(responseId);
    const pending = this.pendingCounts.get(responseId) ?? 0;
    const ready = hasTools && pending <= 0 && !this.aborted.has(responseId);
    if (ready) {
      this.cleanup(responseId);
    } else if (!hasTools) {
      this.cleanup(responseId);
    }
    return { shouldCreateResponse: ready, hasPendingTools: hasTools };
  }

  completeFunctionCall(responseId: string | undefined): {
    shouldSendOutput: boolean;
    shouldCreateResponse: boolean;
  } {
    if (!responseId) {
      return { shouldSendOutput: true, shouldCreateResponse: true };
    }
    this.sawTools.add(responseId);
    const nextPending = Math.max(0, (this.pendingCounts.get(responseId) ?? 1) - 1);
    this.pendingCounts.set(responseId, nextPending);

    if (this.aborted.has(responseId)) {
      this.cleanupIfTerminal(responseId);
      return { shouldSendOutput: false, shouldCreateResponse: false };
    }

    const ready = this.doneSeen.has(responseId) && nextPending <= 0;
    if (ready) {
      this.cleanup(responseId);
    }
    return { shouldSendOutput: true, shouldCreateResponse: ready };
  }

  clear(): void {
    this.pendingCounts.clear();
    this.sawTools.clear();
    this.doneSeen.clear();
    this.aborted.clear();
  }

  private cleanupIfTerminal(responseId: string): void {
    if (this.doneSeen.has(responseId) && (this.pendingCounts.get(responseId) ?? 0) <= 0) {
      this.cleanup(responseId);
    }
  }

  private cleanup(responseId: string): void {
    this.pendingCounts.delete(responseId);
    this.sawTools.delete(responseId);
    this.doneSeen.delete(responseId);
    this.aborted.delete(responseId);
  }
}

export function resolveEffectiveModel(
  settings: Pick<AppSettings, "provider" | "model" | "ollamaModel">,
): string {
  const configured = settings.model.trim();
  switch (settings.provider) {
    case "gemini-live":
      return /^gemini-/i.test(configured) ? configured : DEFAULT_PROVIDER_MODELS["gemini-live"];
    case "openai-realtime":
      return /^(?:gpt-(?:realtime|4o)|o[0-9])/i.test(configured)
        ? configured
        : DEFAULT_PROVIDER_MODELS["openai-realtime"];
    case "openrouter-live":
      return configured.includes("/") ? configured : DEFAULT_PROVIDER_MODELS["openrouter-live"];
    case "ollama":
      return settings.ollamaModel.trim() || DEFAULT_PROVIDER_MODELS.ollama;
    case "offline":
      return "offline";
  }
}

export function extractImageDataUrl(
  dataUrl: string | null | undefined,
  options: { allowWebp?: boolean } = { allowWebp: true },
): { mimeType: string; base64: string } | null {
  if (typeof dataUrl !== "string" || dataUrl.length > MAX_FRAME_DATA_URL_CHARS) return null;
  const match = IMAGE_DATA_URL_RE.exec(dataUrl.trim());
  if (!match) return null;
  const mime = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
  if (options.allowWebp === false && mime === "image/webp") return null;
  return { mimeType: mime, base64: match[2] };
}

export function resamplePcm16Base64(
  pcm16Base64: string,
  fromRate: number,
  toRate: number,
): string {
  if (!pcm16Base64 || fromRate <= 0 || toRate <= 0 || fromRate === toRate) {
    return pcm16Base64;
  }
  const raw = Buffer.from(pcm16Base64, "base64");
  const usableBytes = raw.byteLength - (raw.byteLength % 2);
  if (usableBytes < 2) return "";

  const aligned = new Uint8Array(usableBytes);
  aligned.set(raw.subarray(0, usableBytes));
  const input = new Int16Array(aligned.buffer);
  const ratio = fromRate / toRate;
  const outCount = Math.max(1, Math.round(input.length / ratio));
  const out = new Int16Array(outCount);

  for (let i = 0; i < outCount; i += 1) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const next = Math.min(input.length - 1, idx + 1);
    const frac = srcPos - idx;
    const sample = input[idx] + (input[next] - input[idx]) * frac;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(sample)));
  }

  return Buffer.from(out.buffer, out.byteOffset, out.byteLength).toString("base64");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function clampNorm(value: unknown, fallback = 500): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1000, Math.round(num)));
}

function clampSpan(value: unknown, fallback: number): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(8, Math.min(1000, Math.round(num)));
}

function finiteString(value: unknown, maxLen = 1000): string {
  if (typeof value !== "string") return "";
  return value.slice(0, maxLen);
}

function sanitizeToolSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/^_+/, "") || "tool";
}

export function buildAgentToolCatalog(
  mcpHost: Pick<McpPluginHost, "listMcpTools">,
  enabledPlugins: Record<string, boolean> = {},
): {
  tools: UnifiedToolDef[];
  mcpMap: Map<string, { pluginId: string; toolName: string }>;
} {
  const tools: UnifiedToolDef[] = [
    {
      name: "desktop_find_target",
      description:
        "Locate an on-screen UI button, input, tab, or text label via Windows UIAutomation and offline OCR, and optionally click it with sub-pixel accuracy.",
      parametersJsonSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Visible button, menu, tab, or text label to locate." },
          click: { type: "boolean", description: "Whether to click the control after finding it (default true)." },
          button: { type: "string", enum: ["left", "double", "right"] },
        },
        required: ["query"],
      },
    },
    {
      name: "desktop_move",
      description: "Smoothly glide the SkyDesk virtual cursor to normalized coordinates (0..1000).",
      parametersJsonSchema: {
        type: "object",
        properties: {
          x: { type: "number", minimum: 0, maximum: 1000 },
          y: { type: "number", minimum: 0, maximum: 1000 },
          label: { type: "string" },
        },
        required: ["x", "y"],
      },
    },
    {
      name: "desktop_click",
      description: "Move smoothly to normalized screen coordinates (0..1000) and click.",
      parametersJsonSchema: {
        type: "object",
        properties: {
          x: { type: "number", minimum: 0, maximum: 1000 },
          y: { type: "number", minimum: 0, maximum: 1000 },
          button: { type: "string", enum: ["left", "double", "right"] },
          label: { type: "string", description: "Short description of what is being clicked." },
        },
        required: ["x", "y"],
      },
    },
    {
      name: "desktop_highlight",
      description: "Draw a Teach-Mode visual highlight box, floating label, or line over a screen region (0..1000).",
      parametersJsonSchema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["box", "label", "line"] },
          x: { type: "number", minimum: 0, maximum: 1000 },
          y: { type: "number", minimum: 0, maximum: 1000 },
          w: { type: "number" },
          h: { type: "number" },
          text: { type: "string" },
        },
        required: ["kind", "x", "y"],
      },
    },
    {
      name: "desktop_show_numbers",
      description: "Overlay numbered badges (1..24) on interactive controls in the active Windows app and return their names.",
      parametersJsonSchema: { type: "object", properties: {} },
    },
    {
      name: "desktop_click_number",
      description: "Click a numbered control (1..24) shown by desktop_show_numbers.",
      parametersJsonSchema: {
        type: "object",
        properties: {
          number: { type: "integer", minimum: 1, maximum: 24 },
        },
        required: ["number"],
      },
    },
    {
      name: "desktop_inspect_window",
      description: "Inspect the currently active Windows window title and interactive UIA controls without drawing numbers.",
      parametersJsonSchema: { type: "object", properties: {} },
    },
    {
      name: "desktop_drag",
      description: "Drag from normalized start (from_x, from_y) to end (to_x, to_y) in 0..1000 space.",
      parametersJsonSchema: {
        type: "object",
        properties: {
          from_x: { type: "number", minimum: 0, maximum: 1000 },
          from_y: { type: "number", minimum: 0, maximum: 1000 },
          to_x: { type: "number", minimum: 0, maximum: 1000 },
          to_y: { type: "number", minimum: 0, maximum: 1000 },
        },
        required: ["from_x", "from_y", "to_x", "to_y"],
      },
    },
    {
      name: "desktop_scroll",
      description: "Scroll in wheel notches (-25 to 25) at optional (x, y). Positive dy scrolls down (e.g. 5), negative dy scrolls up (e.g. -5).",
      parametersJsonSchema: {
        type: "object",
        properties: {
          dy: { type: "integer", minimum: -25, maximum: 25, description: "Scroll wheel notches (-25..25)." },
          x: { type: "number", minimum: 0, maximum: 1000 },
          y: { type: "number", minimum: 0, maximum: 1000 },
        },
        required: ["dy"],
      },
    },
    {
      name: "desktop_type",
      description: "Type text into the currently focused external control. Never types into password fields without approval.",
      parametersJsonSchema: {
        type: "object",
        properties: {
          text: { type: "string" },
          submit: { type: "boolean", description: "Press Enter after typing." },
        },
        required: ["text"],
      },
    },
    {
      name: "desktop_key",
      description: 'Press a single key or shortcut chord (e.g., "enter", "ctrl+l", "alt+tab").',
      parametersJsonSchema: {
        type: "object",
        properties: {
          keys: { type: "string" },
        },
        required: ["keys"],
      },
    },
    {
      name: "desktop_launch",
      description: 'Open an approved Windows app ("calculator", "notepad", "chrome", "edge", "explorer", "settings") or an https:// URL.',
      parametersJsonSchema: {
        type: "object",
        properties: {
          app: { type: "string" },
        },
        required: ["app"],
      },
    },
    {
      name: "desktop_clear_overlay",
      description: "Clear any active Teach-Mode highlights, numbers, or cursor overlays.",
      parametersJsonSchema: { type: "object", properties: {} },
    },
  ];

  const mcpMap = new Map<string, { pluginId: string; toolName: string }>();
  const usedNames = new Set(tools.map((t) => t.name));

  for (const mcpTool of mcpHost.listMcpTools()) {
    if (enabledPlugins[mcpTool.pluginId] === false) continue;
    const baseName = `mcp__${sanitizeToolSegment(mcpTool.pluginId)}__${sanitizeToolSegment(mcpTool.name)}`.slice(0, 60);
    let safeName = baseName;
    let suffix = 2;
    while (usedNames.has(safeName)) {
      safeName = `${baseName.slice(0, 56)}_${suffix}`;
      suffix += 1;
    }
    usedNames.add(safeName);
    mcpMap.set(safeName, { pluginId: mcpTool.pluginId, toolName: mcpTool.name });

    const schema = isPlainRecord(mcpTool.inputSchema)
      ? { type: "object", ...mcpTool.inputSchema }
      : { type: "object", properties: {} };

    tools.push({
      name: safeName,
      description: `[MCP ${mcpTool.pluginId}] ${mcpTool.description || mcpTool.name}`,
      parametersJsonSchema: schema,
    });
  }

  return { tools, mcpMap };
}

export function toGeminiFunctionDeclarations(
  tools: UnifiedToolDef[],
  nonBlocking = false,
): FunctionDeclaration[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    ...(nonBlocking ? { behavior: Behavior.NON_BLOCKING } : {}),
    parametersJsonSchema: tool.parametersJsonSchema,
  }));
}

export function toOpenAiChatTools(tools: UnifiedToolDef[]): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parametersJsonSchema,
    },
  }));
}

export function toOpenAiRealtimeTools(tools: UnifiedToolDef[]) {
  return tools.map((tool) => ({
    type: "function" as const,
    name: tool.name,
    description: tool.description,
    parameters: tool.parametersJsonSchema,
  }));
}

interface ActiveWsSession {
  kind: "gemini-live" | "openai-realtime";
  provider: ProviderId;
  model: string;
  keySignature: string;
  sendAudio: (pcm16Base64: string) => void;
  sendFrame: (dataUrl: string) => void;
  sendTextTurn: (text: string, frameDataUrl?: string | null) => void;
  close: () => void;
}

export class LiveAgentController {
  private sessionGen = 0;
  private activeSession: ActiveWsSession | null = null;
  private activeProvider: ProviderId | null = null;
  private activeKeySignature = "";
  private activeMicDesired = false;
  private connecting = false;
  private frameTimer: NodeJS.Timeout | null = null;
  private goAwayTimer: NodeJS.Timeout | null = null;
  private lastSentFrameAt = 0;
  private resumptionHandle: string | null = null;
  private autoResumedOnce = false;
  private liveTurnAbort: AbortController | null = null;
  private toolQueue: Promise<void> = Promise.resolve();
  private currentUserTask = "";
  private inspectedDisplayBounds: Electron.Rectangle | null = null;
  private inspectedAt = 0;
  private disposed = false;

  constructor(private readonly deps: LiveAgentDeps) {}

  isLiveSessionConnected(): boolean {
    return this.activeSession !== null;
  }

  getActiveProvider(): ProviderId | null {
    return this.activeProvider;
  }

  onBarAudioChunk(pcm16Base64: string): void {
    if (this.disposed || !this.activeSession) return;
    if (!pcm16Base64 || pcm16Base64.length > MAX_AUDIO_CHUNK_B64_CHARS) return;
    try {
      this.activeSession.sendAudio(pcm16Base64);
    } catch {
      // Ignore transient socket shutdown writes
    }
  }

  onBarScreenFrame(dataUrl: string): void {
    if (this.disposed || !this.activeSession) return;
    const now = Date.now();
    if (now - this.lastSentFrameAt < MIN_STREAM_FRAME_INTERVAL_MS) return;
    if (!extractImageDataUrl(dataUrl)) return;
    this.lastSentFrameAt = now;
    try {
      this.activeSession.sendFrame(dataUrl);
    } catch {
      // Ignore transient socket shutdown writes
    }
  }

  interruptAudioPlayback(): void {
    this.deps.windowManager.sendBarAudio("");
  }

  private clearFrameTimer(): void {
    if (this.frameTimer) {
      clearInterval(this.frameTimer);
      this.frameTimer = null;
    }
  }

  private clearGoAwayTimer(): void {
    if (this.goAwayTimer) {
      clearTimeout(this.goAwayTimer);
      this.goAwayTimer = null;
    }
  }

  private startFramePolling(): void {
    this.clearFrameTimer();
    this.frameTimer = setInterval(() => {
      if (this.disposed || !this.activeSession || !this.activeMicDesired) return;
      if (this.deps.isPauseBlocked?.()) return;
      this.deps.windowManager.sendBarRequestFrame();
    }, LIVE_FRAME_POLL_MS);
    this.frameTimer.unref?.();
  }

  private resetTurnAbort(): AbortController {
    if (this.liveTurnAbort && !this.liveTurnAbort.signal.aborted) {
      this.liveTurnAbort.abort(new Error("Interrupted."));
    }
    const next = new AbortController();
    this.liveTurnAbort = next;
    return next;
  }

  async startVoiceSession(options: { forceReconnect?: boolean } = {}): Promise<void> {
    if (this.disposed) return;

    const settingsSnapshot = this.deps.keyVault.loadSettings();
    const preliminaryKey =
      settingsSnapshot.provider === "gemini-live"
        ? this.deps.keyVault.getKey("gemini") ?? ""
        : settingsSnapshot.provider === "openai-realtime"
          ? this.deps.keyVault.getKey("openai") ?? ""
          : "";
    const preliminarySig = `${settingsSnapshot.provider}:${preliminaryKey.slice(0, 4)}:${preliminaryKey.length}:${resolveEffectiveModel(settingsSnapshot)}:${JSON.stringify(settingsSnapshot.enabledPlugins)}`;

    if (
      !options.forceReconnect &&
      this.activeMicDesired &&
      this.activeSession &&
      this.activeKeySignature === preliminarySig
    ) {
      this.startFramePolling();
      this.deps.windowManager.sendBarRequestFrame();
      return;
    }

    const waitGen = ++this.sessionGen;
    this.activeMicDesired = true;
    this.connecting = true;
    if (!options.forceReconnect) {
      this.autoResumedOnce = false;
    }

    await this.deps.mcpHost.waitUntilReady().catch(() => {});
    if (this.disposed || waitGen !== this.sessionGen || !this.activeMicDesired) {
      if (waitGen === this.sessionGen) {
        this.connecting = false;
      }
      return;
    }

    const settings = this.deps.keyVault.loadSettings();
    const provider = settings.provider;

    if (provider === "offline" || provider === "ollama" || provider === "openrouter-live") {
      this.closeSessionOnly();
      const hint =
        provider === "offline"
          ? "Listening (Offline) · Type or speak supported local commands"
          : provider === "ollama"
            ? "Listening (Ollama local) · Press Enter to send screen task"
            : "Listening (OpenRouter) · Enter text command to run with live vision";
      this.deps.onUpdateStatus({
        mode: this.deps.executor.isRunning() ? "working" : "listening",
        micActive: true,
        statusText: hint,
        reply: "",
      });
      this.deps.windowManager.sendBarRequestFrame();
      return;
    }

    const secretSlot = provider === "gemini-live" ? "gemini" : "openai";
    const apiKey = this.deps.keyVault.getKey(secretSlot);
    if (!apiKey) {
      this.closeSessionOnly();
      const label = provider === "gemini-live" ? "Gemini" : "OpenAI";
      this.deps.onUpdateStatus({
        mode: this.deps.executor.isRunning() ? "working" : "listening",
        micActive: true,
        statusText: `Local mic active · Add ${label} key in Settings for live voice`,
        reply: "",
      });
      return;
    }

    const keySig = `${provider}:${apiKey.slice(0, 4)}:${apiKey.length}:${resolveEffectiveModel(settings)}:${JSON.stringify(settings.enabledPlugins)}`;
    this.closeSessionOnly();
    if (!options.forceReconnect) {
      this.resumptionHandle = null;
    }

    if (provider === "gemini-live") {
      await this.connectGeminiLive(settings, apiKey, keySig);
    } else {
      await this.connectOpenAiRealtime(settings, apiKey, keySig);
    }
  }

  stopVoiceSession(options: { fromEmergency?: boolean; preserveStatus?: boolean } = {}): void {
    this.activeMicDesired = false;
    this.connecting = false;
    this.resumptionHandle = null;
    this.autoResumedOnce = false;
    this.currentUserTask = "";
    this.inspectedDisplayBounds = null;
    this.clearGoAwayTimer();
    this.clearFrameTimer();
    this.interruptAudioPlayback();

    const reason = options.fromEmergency ? "Stopped." : "Voice session stopped.";
    if (this.liveTurnAbort && !this.liveTurnAbort.signal.aborted) {
      this.liveTurnAbort.abort(new Error(reason));
    }
    this.liveTurnAbort = null;
    this.closeSessionOnly();
    void this.deps.executor
      .cancelAndWait(reason, { fromEmergency: Boolean(options.fromEmergency || options.preserveStatus) })
      .catch(() => {});
  }

  handleSettingsChanged(previous: AppSettings, updated: AppSettings): void {
    const providerChanged = previous.provider !== updated.provider;
    const modelChanged = previous.model !== updated.model;
    const ollamaChanged =
      previous.ollamaUrl !== updated.ollamaUrl || previous.ollamaModel !== updated.ollamaModel;
    const pluginsChanged =
      JSON.stringify(previous.enabledPlugins) !== JSON.stringify(updated.enabledPlugins);

    if (
      (this.activeMicDesired || this.activeSession || this.connecting) &&
      (providerChanged || modelChanged || ollamaChanged || pluginsChanged)
    ) {
      this.resumptionHandle = null;
      if (this.activeMicDesired) {
        void this.startVoiceSession({ forceReconnect: true }).catch((err) => {
          const msg = scrubSecrets(err instanceof Error ? err.message : String(err));
          this.deps.onUpdateStatus({
            mode: "error",
            micActive: false,
            screenSharing: false,
            statusText: msg,
            reply: msg,
          });
        });
      } else {
        this.closeSessionOnly();
      }
    }
  }

  handleKeyUpdated(provider: "gemini" | "openai" | "openrouter"): void {
    const settings = this.deps.keyVault.loadSettings();
    const matches =
      (settings.provider === "gemini-live" && provider === "gemini") ||
      (settings.provider === "openai-realtime" && provider === "openai") ||
      (settings.provider === "openrouter-live" && provider === "openrouter");
    if (matches && this.activeMicDesired) {
      this.resumptionHandle = null;
      void this.startVoiceSession({ forceReconnect: true }).catch(() => {});
    }
  }

  private closeSessionOnly(): void {
    this.sessionGen += 1;
    this.connecting = false;
    this.clearGoAwayTimer();
    this.clearFrameTimer();
    if (this.activeSession) {
      try {
        this.activeSession.close();
      } catch {
        // Ignore close errors
      }
      this.activeSession = null;
    }
    this.activeProvider = null;
    this.activeKeySignature = "";
  }

  private enqueueToolCall(fn: () => Promise<void>): void {
    this.toolQueue = this.toolQueue.then(fn, fn);
  }

  private getTaskPrefix(stepLabel: string): string {
    return this.currentUserTask ? `${this.currentUserTask} · ${stepLabel}` : stepLabel;
  }

  private activeDisplayBoundsForNormalized(): Electron.Rectangle | undefined {
    if (this.inspectedDisplayBounds && Date.now() - this.inspectedAt < INSPECTED_DISPLAY_TTL_MS) {
      return this.inspectedDisplayBounds;
    }
    return undefined;
  }

  private async connectGeminiLive(
    settings: AppSettings,
    apiKey: string,
    keySig: string,
  ): Promise<void> {
    const myGen = ++this.sessionGen;
    this.connecting = true;
    const model = resolveEffectiveModel(settings);
    const catalog = buildAgentToolCatalog(this.deps.mcpHost, settings.enabledPlugins);
    const functionDeclarations = toGeminiFunctionDeclarations(catalog.tools, true);

    const isExtendedThinking = /extended-thinking/i.test(model);
    let sessionRef: Session | null = null;
    let transcriptReplyBuf = "";
    let userTranscriptBuf = "";
    let currentTurnAbort = this.resetTurnAbort();

    this.deps.onUpdateStatus({
      mode: "listening",
      micActive: true,
      statusText: `Connecting ${model}…`,
    });

    try {
      const ai = new GoogleGenAI({ apiKey });

      const session = await ai.live.connect({
        model,
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: { parts: [{ text: SKYDESK_SYSTEM_PROMPT }] },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          contextWindowCompression: { slidingWindow: {} },
          sessionResumption: this.resumptionHandle ? { handle: this.resumptionHandle } : {},
          ...(isExtendedThinking
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          tools: [{ functionDeclarations }],
        },
        callbacks: {
          onopen: () => {
            if (myGen !== this.sessionGen || this.disposed) return;
            this.deps.onUpdateStatus({
              mode: "listening",
              micActive: true,
              statusText: "Gemini Live connected · Listening",
            });
          },
          onmessage: (msg: LiveServerMessage) => {
            if (myGen !== this.sessionGen || this.disposed) return;

            if (msg.sessionResumptionUpdate?.resumable && msg.sessionResumptionUpdate.newHandle) {
              this.resumptionHandle = msg.sessionResumptionUpdate.newHandle;
            }

            if (msg.goAway && this.activeMicDesired && this.resumptionHandle && !this.autoResumedOnce) {
              this.autoResumedOnce = true;
              this.clearGoAwayTimer();
              this.goAwayTimer = setTimeout(() => {
                this.goAwayTimer = null;
                if (this.activeMicDesired && !this.disposed && myGen === this.sessionGen) {
                  void this.startVoiceSession({ forceReconnect: true }).catch(() => {});
                }
              }, 150);
              this.goAwayTimer.unref?.();
            }

            if (msg.toolCallCancellation?.ids && msg.toolCallCancellation.ids.length > 0) {
              currentTurnAbort = this.resetTurnAbort();
              void this.deps.executor
                .cancelAndWait("Tool call cancelled by server.", { fromEmergency: true })
                .catch(() => {});
            }

            const sc = msg.serverContent;
            if (sc) {
              if (sc.interrupted) {
                this.interruptAudioPlayback();
                transcriptReplyBuf = "";
                currentTurnAbort = this.resetTurnAbort();
                void this.deps.executor
                  .cancelAndWait("Interrupted.", { fromEmergency: true })
                  .catch(() => {});
              }
              if (sc.inputTranscription?.text) {
                userTranscriptBuf += sc.inputTranscription.text;
                const cleanTranscript = scrubSecrets(userTranscriptBuf.trim().slice(-240));
                this.currentUserTask = cleanTranscript;
                this.deps.onUpdateStatus({ transcript: cleanTranscript });
              }
              if (sc.outputTranscription?.text) {
                transcriptReplyBuf += sc.outputTranscription.text;
                this.deps.onUpdateStatus({ reply: scrubSecrets(transcriptReplyBuf.trim()) });
              }
              if (sc.modelTurn?.parts) {
                for (const part of sc.modelTurn.parts) {
                  if (part.inlineData?.data && part.inlineData.mimeType?.startsWith("audio/")) {
                    this.deps.windowManager.sendBarAudio(part.inlineData.data);
                  }
                  if (part.text) {
                    transcriptReplyBuf += part.text;
                    this.deps.onUpdateStatus({ reply: scrubSecrets(transcriptReplyBuf.trim()) });
                  }
                }
              }
              if (sc.turnComplete) {
                userTranscriptBuf = "";
                transcriptReplyBuf = "";
                this.currentUserTask = "";
                if (!this.deps.executor.isRunning() && this.activeMicDesired) {
                  this.deps.onUpdateStatus({
                    mode: "listening",
                    statusText: "Gemini Live · Listening",
                  });
                }
              }
            }

            if (msg.toolCall?.functionCalls && msg.toolCall.functionCalls.length > 0) {
              const calls = msg.toolCall.functionCalls;
              const turnSignal = currentTurnAbort.signal;
              this.enqueueToolCall(async () => {
                if (myGen !== this.sessionGen || this.disposed || turnSignal.aborted) return;
                const functionResponses: Array<{
                  id?: string;
                  name?: string;
                  response: Record<string, unknown>;
                }> = [];

                for (const call of calls) {
                  if (myGen !== this.sessionGen || turnSignal.aborted) break;
                  const result = await this.dispatchToolCall(
                    call.name || "",
                    isPlainRecord(call.args) ? call.args : {},
                    catalog.mcpMap,
                    turnSignal,
                  );
                  if (turnSignal.aborted) break;
                  functionResponses.push({
                    id: call.id,
                    name: call.name,
                    response: result,
                  });
                }

                if (
                  myGen === this.sessionGen &&
                  !turnSignal.aborted &&
                  sessionRef &&
                  functionResponses.length > 0
                ) {
                  try {
                    sessionRef.sendToolResponse({ functionResponses });
                  } catch {
                    // Ignore closed session response
                  }
                }
              });
            }
          },
          onerror: (err: ErrorEvent | Error) => {
            if (myGen !== this.sessionGen || this.disposed) return;
            const raw =
              err instanceof Error ? err.message : (err as ErrorEvent)?.message || "Live stream error.";
            const msg = scrubSecrets(raw);
            this.stopVoiceSession({ preserveStatus: true });
            this.deps.onUpdateStatus({
              mode: "error",
              micActive: false,
              screenSharing: false,
              statusText: msg,
              reply: msg,
            });
          },
          onclose: () => {
            if (myGen !== this.sessionGen || this.disposed) return;
            const canResume =
              this.activeMicDesired && Boolean(this.resumptionHandle) && !this.autoResumedOnce;
            this.activeSession = null;
            this.activeProvider = null;
            this.activeKeySignature = "";
            this.connecting = false;
            this.currentUserTask = "";
            this.clearFrameTimer();
            if (canResume) {
              this.autoResumedOnce = true;
              void this.connectGeminiLive(settings, apiKey, keySig).catch(() => {});
            } else if (this.activeMicDesired) {
              this.activeMicDesired = false;
              this.deps.onUpdateStatus({
                mode: "idle",
                micActive: false,
                screenSharing: false,
                statusText: "Live session closed",
              });
            }
          },
        },
      });

      if (myGen !== this.sessionGen || this.disposed || !this.activeMicDesired) {
        try {
          session.close();
        } catch {
          // Ignore stale connect
        }
        return;
      }

      sessionRef = session;
      this.connecting = false;
      this.activeProvider = "gemini-live";
      this.activeKeySignature = keySig;
      this.activeSession = {
        kind: "gemini-live",
        provider: "gemini-live",
        model,
        keySignature: keySig,
        sendAudio: (b64) => {
          session.sendRealtimeInput({
            audio: { data: b64, mimeType: "audio/pcm;rate=16000" },
          });
        },
        sendFrame: (dataUrl) => {
          const parsed = extractImageDataUrl(dataUrl);
          if (!parsed) return;
          session.sendRealtimeInput({
            video: { data: parsed.base64, mimeType: parsed.mimeType },
          });
        },
        sendTextTurn: (text, frameDataUrl) => {
          this.currentUserTask = scrubSecrets(text.slice(0, 240));
          const parsed = extractImageDataUrl(frameDataUrl);
          if (parsed) {
            session.sendRealtimeInput({
              video: { data: parsed.base64, mimeType: parsed.mimeType },
            });
          }
          session.sendClientContent({
            turns: [{ role: "user", parts: [{ text }] }],
            turnComplete: true,
          });
        },
        close: () => {
          try {
            session.sendRealtimeInput({ audioStreamEnd: true });
          } catch {
            // Ignore
          }
          session.close();
        },
      };

      this.startFramePolling();
      void this.deps
        .captureScreenFrame(currentTurnAbort.signal)
        .then((frame) => {
          if (frame && myGen === this.sessionGen && this.activeSession) {
            this.onBarScreenFrame(frame);
          }
        })
        .catch(() => {});
    } catch (err) {
      if (myGen !== this.sessionGen) return;
      this.connecting = false;
      const safeMsg = scrubSecrets(err instanceof Error ? err.message : String(err));
      this.activeMicDesired = false;
      this.deps.onUpdateStatus({
        mode: "error",
        micActive: false,
        screenSharing: false,
        statusText: safeMsg,
        reply: safeMsg,
      });
    }
  }

  private async connectOpenAiRealtime(
    settings: AppSettings,
    apiKey: string,
    keySig: string,
  ): Promise<void> {
    const myGen = ++this.sessionGen;
    this.connecting = true;
    const model = resolveEffectiveModel(settings);
    const catalog = buildAgentToolCatalog(this.deps.mcpHost, settings.enabledPlugins);
    const realtimeTools = toOpenAiRealtimeTools(catalog.tools);
    let currentTurnAbort = this.resetTurnAbort();

    this.deps.onUpdateStatus({
      mode: "listening",
      micActive: true,
      statusText: `Connecting ${model}…`,
    });

    let rt: OpenAIRealtimeWS | null = null;
    try {
      const client = new OpenAI({ apiKey });
      rt = new OpenAIRealtimeWS({ model }, client);
      const sock = rt.socket;
      const turnTracker = new OpenAiToolTurnTracker();
      let replyBuf = "";
      let activeResponseId: string | undefined;
      let closedHandled = false;
      let handshakeSettled = false;

      const handleDisconnect = () => {
        if (closedHandled) return;
        closedHandled = true;
        turnTracker.clear();
        if (myGen !== this.sessionGen || this.disposed) return;
        this.activeSession = null;
        this.activeProvider = null;
        this.activeKeySignature = "";
        this.connecting = false;
        this.currentUserTask = "";
        this.clearFrameTimer();
        if (this.activeMicDesired) {
          this.activeMicDesired = false;
          this.deps.onUpdateStatus({
            mode: "idle",
            micActive: false,
            screenSharing: false,
            statusText: "Realtime session closed",
          });
        }
      };

      // Attach permanent error listener before handshake settles so there is zero gap around session.update.
      let rejectHandshake: ((reason: Error) => void) | null = null;
      rt.on("error", (err) => {
        const msg = scrubSecrets(err.message || "OpenAI Realtime error.");
        if (!handshakeSettled) {
          rejectHandshake?.(new Error(msg));
          return;
        }
        if (myGen !== this.sessionGen || this.disposed) return;
        this.stopVoiceSession({ preserveStatus: true });
        this.deps.onUpdateStatus({
          mode: "error",
          micActive: false,
          screenSharing: false,
          statusText: msg,
          reply: msg,
        });
      });

      await new Promise<void>((resolve, reject) => {
        rejectHandshake = (err) => {
          if (handshakeSettled) return;
          handshakeSettled = true;
          cleanup();
          reject(err);
        };
        const cleanup = () => {
          sock.off("open", onOpen);
          sock.off("close", onEarlyClose);
          currentTurnAbort.signal.removeEventListener("abort", onAbort);
          rejectHandshake = null;
        };
        const onOpen = () => {
          if (handshakeSettled) return;
          handshakeSettled = true;
          cleanup();
          resolve();
        };
        const onEarlyClose = () => {
          rejectHandshake?.(new Error("OpenAI Realtime WebSocket closed before connecting."));
        };
        const onAbort = () => {
          rejectHandshake?.(new Error("Connection cancelled."));
        };
        if (sock.readyState === WS_READY_STATE_OPEN) {
          onOpen();
          return;
        }
        sock.once("open", onOpen);
        sock.once("close", onEarlyClose);
        currentTurnAbort.signal.addEventListener("abort", onAbort, { once: true });
      });

      if (myGen !== this.sessionGen || this.disposed || !this.activeMicDesired) {
        try {
          rt.close();
        } catch {
          // Ignore
        }
        return;
      }

      rt.on("close", handleDisconnect);
      sock.once("close", handleDisconnect);

      rt.send({
        type: "session.update",
        session: {
          type: "realtime",
          instructions: SKYDESK_SYSTEM_PROMPT,
          output_modalities: ["audio"],
          audio: {
            input: {
              format: { type: "audio/pcm", rate: 24000 },
              transcription: { model: "gpt-4o-mini-transcribe" },
              turn_detection: { type: "semantic_vad" },
            },
            output: {
              format: { type: "audio/pcm", rate: 24000 },
            },
          },
          tools: realtimeTools,
          tool_choice: "auto",
        },
      });

      this.deps.onUpdateStatus({
        mode: "listening",
        micActive: true,
        statusText: "OpenAI Realtime connected · Listening",
      });

      rt.on("input_audio_buffer.speech_started", () => {
        if (myGen !== this.sessionGen || this.disposed) return;
        this.interruptAudioPlayback();
        replyBuf = "";
        if (activeResponseId) {
          turnTracker.markAborted(activeResponseId);
        }
        currentTurnAbort = this.resetTurnAbort();
        void this.deps.executor
          .cancelAndWait("Interrupted.", { fromEmergency: true })
          .catch(() => {});
      });

      rt.on("conversation.item.input_audio_transcription.completed", (ev) => {
        if (myGen !== this.sessionGen || this.disposed) return;
        if (ev.transcript?.trim()) {
          const clean = scrubSecrets(ev.transcript.trim().slice(-240));
          this.currentUserTask = clean;
          this.deps.onUpdateStatus({ transcript: clean });
        }
      });

      rt.on("response.output_audio_transcript.delta", (ev) => {
        if (myGen !== this.sessionGen || this.disposed) return;
        if (ev.delta) {
          replyBuf += ev.delta;
          this.deps.onUpdateStatus({ reply: scrubSecrets(replyBuf.trim()) });
        }
      });

      rt.on("response.output_audio.delta", (ev) => {
        if (myGen !== this.sessionGen || this.disposed) return;
        if (ev.delta) {
          this.deps.windowManager.sendBarAudio(ev.delta);
        }
      });

      rt.on("response.output_item.added", (ev) => {
        if (myGen !== this.sessionGen || this.disposed) return;
        if (ev.response_id) {
          activeResponseId = ev.response_id;
        }
        if (ev.item?.type === "function_call") {
          turnTracker.registerFunctionCall(ev.response_id);
        }
      });

      rt.on("response.done", (ev) => {
        if (myGen !== this.sessionGen || this.disposed) return;
        replyBuf = "";
        const respId = ev.response?.id;
        if (respId === activeResponseId) {
          activeResponseId = undefined;
        }
        const { shouldCreateResponse, hasPendingTools } = turnTracker.markResponseDone(respId);
        if (
          shouldCreateResponse &&
          rt &&
          rt.socket.readyState === WS_READY_STATE_OPEN &&
          !currentTurnAbort.signal.aborted
        ) {
          rt.send({ type: "response.create" });
          return;
        }
        if (!hasPendingTools) {
          this.currentUserTask = "";
          if (!this.deps.executor.isRunning() && this.activeMicDesired) {
            this.deps.onUpdateStatus({ mode: "listening", statusText: "OpenAI Realtime · Listening" });
          }
        }
      });

      rt.on("response.function_call_arguments.done", (ev) => {
        if (myGen !== this.sessionGen || this.disposed) return;
        const turnSignal = currentTurnAbort.signal;
        this.enqueueToolCall(async () => {
          const respId = ev.response_id;
          let result: Record<string, unknown> = { ok: false, summary: "Cancelled." };

          if (myGen === this.sessionGen && !this.disposed && !turnSignal.aborted) {
            let parsedArgs: Record<string, unknown> = {};
            try {
              const raw = JSON.parse(ev.arguments || "{}");
              if (isPlainRecord(raw)) parsedArgs = raw;
            } catch {
              // Handled inside dispatchToolCall
            }
            result = await this.dispatchToolCall(ev.name, parsedArgs, catalog.mcpMap, turnSignal);
          }

          if (turnSignal.aborted) {
            turnTracker.markAborted(respId);
          }
          const { shouldSendOutput, shouldCreateResponse } = turnTracker.completeFunctionCall(respId);

          if (
            !shouldSendOutput ||
            myGen !== this.sessionGen ||
            this.disposed ||
            !rt ||
            rt.socket.readyState !== WS_READY_STATE_OPEN
          ) {
            return;
          }
          try {
            rt.send({
              type: "conversation.item.create",
              item: {
                type: "function_call_output",
                call_id: ev.call_id,
                output: JSON.stringify(result),
              },
            });
            if (shouldCreateResponse) {
              rt.send({ type: "response.create" });
            }
          } catch {
            // Ignore closed socket
          }
        });
      });

      const liveRt = rt;
      this.connecting = false;
      this.activeProvider = "openai-realtime";
      this.activeKeySignature = keySig;
      this.activeSession = {
        kind: "openai-realtime",
        provider: "openai-realtime",
        model,
        keySignature: keySig,
        sendAudio: (pcm16Base64) => {
          if (liveRt.socket.readyState !== WS_READY_STATE_OPEN) return;
          const upsampled = resamplePcm16Base64(pcm16Base64, 16000, 24000);
          if (upsampled) {
            liveRt.send({ type: "input_audio_buffer.append", audio: upsampled });
          }
        },
        sendFrame: (dataUrl) => {
          if (liveRt.socket.readyState !== WS_READY_STATE_OPEN) return;
          if (!extractImageDataUrl(dataUrl, { allowWebp: false })) return;
          liveRt.send({
            type: "conversation.item.create",
            item: {
              type: "message",
              role: "user",
              content: [{ type: "input_image", image_url: dataUrl, detail: "low" }],
            },
          });
        },
        sendTextTurn: (text, frameDataUrl) => {
          if (liveRt.socket.readyState !== WS_READY_STATE_OPEN) return;
          this.currentUserTask = scrubSecrets(text.slice(0, 240));
          const content: Array<
            | { type: "input_image"; image_url: string; detail: "high" | "low" | "auto" }
            | { type: "input_text"; text: string }
          > = [];
          if (extractImageDataUrl(frameDataUrl, { allowWebp: false })) {
            content.push({ type: "input_image", image_url: frameDataUrl!, detail: "high" });
          }
          content.push({ type: "input_text", text });
          liveRt.send({
            type: "conversation.item.create",
            item: { type: "message", role: "user", content },
          });
          liveRt.send({ type: "response.create" });
        },
        close: () => {
          try {
            liveRt.close();
          } catch {
            // Ignore
          }
        },
      };

      this.startFramePolling();
      void this.deps
        .captureScreenFrame(currentTurnAbort.signal)
        .then((frame) => {
          if (frame && myGen === this.sessionGen && this.activeSession) {
            this.onBarScreenFrame(frame);
          }
        })
        .catch(() => {});
    } catch (err) {
      if (rt) {
        try {
          rt.close();
        } catch {
          // Ignore
        }
      }
      if (myGen !== this.sessionGen) return;
      this.connecting = false;
      const msg = scrubSecrets(err instanceof Error ? err.message : String(err));
      this.activeMicDesired = false;
      this.deps.onUpdateStatus({
        mode: "error",
        micActive: false,
        screenSharing: false,
        statusText: msg,
        reply: msg,
      });
    }
  }

  async handleUserCommand(text: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    await this.deps.mcpHost.waitUntilReady().catch(() => {});
    signal.throwIfAborted();

    this.currentUserTask = scrubSecrets(text.slice(0, 240));
    this.inspectedDisplayBounds = null;
    const settings = this.deps.keyVault.loadSettings();

    if (settings.provider === "offline") {
      this.deps.onUpdateStatus({
        mode: "done",
        transcript: text,
        reply:
          'Offline mode handles local commands: "open calculator", "open notepad", "open settings", "highlight center", "scroll down", "show numbers", "find <text>", "type <text>", "press <keys>", or "clear".',
        statusText: "Ready",
      });
      return;
    }

    if (
      this.activeSession &&
      this.activeSession.provider === settings.provider &&
      this.activeMicDesired
    ) {
      this.deps.onUpdateStatus({
        mode: "working",
        transcript: text,
        reply: "",
        statusText: "Thinking…",
      });
      const frame = await this.deps.captureScreenFrame(signal).catch(() => null);
      signal.throwIfAborted();
      this.activeSession.sendTextTurn(text, frame);
      return;
    }

    if (settings.provider === "gemini-live") {
      const apiKey = this.deps.keyVault.getKey("gemini");
      if (!apiKey) {
        this.reportMissingKey("gemini-live", "Gemini", text);
        return;
      }
      await this.runGeminiGenerateLoop(text, settings, apiKey, signal);
      return;
    }

    if (settings.provider === "openai-realtime") {
      const apiKey = this.deps.keyVault.getKey("openai");
      if (!apiKey) {
        this.reportMissingKey("openai-realtime", "OpenAI", text);
        return;
      }
      await this.runOpenAiCompatibleLoop(
        text,
        settings,
        new OpenAI({ apiKey, timeout: HTTP_TURN_TIMEOUT_MS }),
        /realtime/i.test(resolveEffectiveModel(settings)) ? "gpt-4o" : resolveEffectiveModel(settings),
        signal,
      );
      return;
    }

    if (settings.provider === "openrouter-live") {
      const apiKey = this.deps.keyVault.getKey("openrouter");
      if (!apiKey) {
        this.reportMissingKey("openrouter-live", "OpenRouter", text);
        return;
      }
      await this.runOpenAiCompatibleLoop(
        text,
        settings,
        new OpenAI({
          apiKey,
          baseURL: "https://openrouter.ai/api/v1",
          timeout: HTTP_TURN_TIMEOUT_MS,
          defaultHeaders: {
            "HTTP-Referer": "https://github.com/mohamedmubeels/SkyDesk",
            "X-Title": "SkyDesk",
          },
        }),
        resolveEffectiveModel(settings),
        signal,
      );
      return;
    }

    if (settings.provider === "ollama") {
      await this.runOllamaLoop(text, settings, signal);
    }
  }

  private reportMissingKey(provider: ProviderId, label: string, transcript: string): void {
    this.deps.onUpdateStatus({
      mode: "done",
      transcript,
      reply: `No API key saved for ${provider}. Open Settings (gear icon) and save your ${label} API key, or try a local command like "open calculator", "highlight center", "scroll down", or "clear".`,
      statusText: `Missing ${label} API key`,
    });
  }

  private async runGeminiGenerateLoop(
    userText: string,
    settings: AppSettings,
    apiKey: string,
    signal: AbortSignal,
  ): Promise<void> {
    const ai = new GoogleGenAI({ apiKey });
    const catalog = buildAgentToolCatalog(this.deps.mcpHost, settings.enabledPlugins);
    const decls = toGeminiFunctionDeclarations(catalog.tools, false);
    const loopModel =
      resolveEffectiveModel(settings) === "gemini-3.8-live"
        ? "gemini-2.5-flash"
        : resolveEffectiveModel(settings);

    this.deps.onUpdateStatus({
      mode: "working",
      transcript: userText,
      reply: "",
      statusText: "Inspecting screen…",
    });

    const firstFrame = await this.deps.captureScreenFrame(signal).catch(() => null);
    signal.throwIfAborted();
    const firstImg = extractImageDataUrl(firstFrame);
    const userParts: Array<
      | { text: string }
      | { inlineData: { mimeType: string; data: string } }
    > = [{ text: userText }];
    if (firstImg) {
      userParts.push({ inlineData: { mimeType: firstImg.mimeType, data: firstImg.base64 } });
    }

    const contents: Array<Record<string, unknown>> = [{ role: "user", parts: userParts }];
    let lastSummary = "";

    for (let step = 0; step < MAX_AGENT_LOOP_STEPS; step += 1) {
      signal.throwIfAborted();
      this.deps.onUpdateStatus({ statusText: step === 0 ? "Thinking…" : `Step ${step + 1}…` });

      const turnSignal = AbortSignal.any([signal, AbortSignal.timeout(HTTP_TURN_TIMEOUT_MS)]);
      const resp = await ai.models.generateContent({
        model: loopModel,
        contents: contents as never,
        config: {
          systemInstruction: SKYDESK_SYSTEM_PROMPT,
          tools: [{ functionDeclarations: decls }],
          abortSignal: turnSignal,
        },
      });
      signal.throwIfAborted();

      const candidateContent = resp.candidates?.[0]?.content;
      if (candidateContent) {
        contents.push(candidateContent as unknown as Record<string, unknown>);
      }

      const calls = resp.functionCalls ?? [];
      if (calls.length === 0) {
        const finalText = scrubSecrets((resp.text || lastSummary || "Done.").trim());
        this.deps.onUpdateStatus({
          mode: "done",
          transcript: userText,
          reply: finalText,
          statusText: "Done",
        });
        return;
      }

      const responseParts: Array<Record<string, unknown>> = [];
      for (const call of calls) {
        signal.throwIfAborted();
        const result = await this.dispatchToolCall(
          call.name || "",
          isPlainRecord(call.args) ? call.args : {},
          catalog.mcpMap,
          signal,
        );
        lastSummary = typeof result.summary === "string" ? result.summary : lastSummary;
        responseParts.push({
          functionResponse: {
            name: call.name,
            response: result,
          },
        });
      }

      const nextFrame = await this.deps.captureScreenFrame(signal).catch(() => null);
      signal.throwIfAborted();
      const nextImg = extractImageDataUrl(nextFrame);
      if (nextImg) {
        responseParts.push({
          inlineData: { mimeType: nextImg.mimeType, data: nextImg.base64 },
        });
      }

      contents.push({ role: "user", parts: responseParts });
    }

    signal.throwIfAborted();
    const doneText = scrubSecrets(lastSummary || "Reached maximum action steps for this command.");
    this.deps.onUpdateStatus({
      mode: "done",
      transcript: userText,
      reply: doneText,
      statusText: "Done",
    });
  }

  private async runOpenAiCompatibleLoop(
    userText: string,
    settings: AppSettings,
    client: OpenAI,
    model: string,
    signal: AbortSignal,
  ): Promise<void> {
    const catalog = buildAgentToolCatalog(this.deps.mcpHost, settings.enabledPlugins);
    const openAiTools = toOpenAiChatTools(catalog.tools);

    this.deps.onUpdateStatus({
      mode: "working",
      transcript: userText,
      reply: "",
      statusText: "Inspecting screen…",
    });

    const firstFrame = await this.deps.captureScreenFrame(signal).catch(() => null);
    signal.throwIfAborted();
    const userContent: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
      { type: "text", text: userText },
    ];
    if (extractImageDataUrl(firstFrame)) {
      userContent.push({ type: "image_url", image_url: { url: firstFrame!, detail: "high" } });
    }

    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: "system", content: SKYDESK_SYSTEM_PROMPT },
      { role: "user", content: userContent },
    ];

    let lastSummary = "";
    for (let step = 0; step < MAX_AGENT_LOOP_STEPS; step += 1) {
      signal.throwIfAborted();
      this.deps.onUpdateStatus({ statusText: step === 0 ? `Thinking (${model})…` : `Step ${step + 1}…` });

      const completion = await client.chat.completions.create(
        {
          model,
          messages,
          tools: openAiTools,
          tool_choice: "auto",
        },
        { signal },
      );
      signal.throwIfAborted();

      const msg = completion.choices[0]?.message;
      if (!msg) break;
      messages.push(msg);

      const toolCalls = msg.tool_calls ?? [];
      if (toolCalls.length === 0) {
        const finalReply = scrubSecrets((msg.content || lastSummary || "Done.").trim());
        this.deps.onUpdateStatus({
          mode: "done",
          transcript: userText,
          reply: finalReply,
          statusText: "Done",
        });
        return;
      }

      for (const tc of toolCalls) {
        signal.throwIfAborted();
        if (tc.type !== "function") continue;
        let parsedArgs: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(tc.function.arguments || "{}");
          if (isPlainRecord(parsed)) parsedArgs = parsed;
        } catch {
          // Handled cleanly inside dispatchToolCall
        }
        const res = await this.dispatchToolCall(tc.function.name, parsedArgs, catalog.mcpMap, signal);
        lastSummary = typeof res.summary === "string" ? res.summary : lastSummary;
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify(res),
        });
      }

      const nextFrame = await this.deps.captureScreenFrame(signal).catch(() => null);
      signal.throwIfAborted();
      if (extractImageDataUrl(nextFrame)) {
        messages.push({
          role: "user",
          content: [
            { type: "text", text: "Updated desktop screen after actions:" },
            { type: "image_url", image_url: { url: nextFrame!, detail: "high" } },
          ],
        });
      }
    }

    signal.throwIfAborted();
    const doneText = scrubSecrets(lastSummary || "Reached maximum action steps for this command.");
    this.deps.onUpdateStatus({
      mode: "done",
      transcript: userText,
      reply: doneText,
      statusText: "Done",
    });
  }

  private async runOllamaLoop(
    userText: string,
    settings: AppSettings,
    signal: AbortSignal,
  ): Promise<void> {
    const model = resolveEffectiveModel(settings);
    const catalog = buildAgentToolCatalog(this.deps.mcpHost, settings.enabledPlugins);
    const ollamaTools = toOpenAiChatTools(catalog.tools);

    this.deps.onUpdateStatus({
      mode: "working",
      transcript: userText,
      reply: "",
      statusText: `Connecting Ollama (${model})…`,
    });

    const firstFrame = await this.deps.captureScreenFrame(signal).catch(() => null);
    signal.throwIfAborted();
    const firstImg = extractImageDataUrl(firstFrame);

    const messages: Array<Record<string, unknown>> = [
      { role: "system", content: SKYDESK_SYSTEM_PROMPT },
      {
        role: "user",
        content: userText,
        ...(firstImg ? { images: [firstImg.base64] } : {}),
      },
    ];

    let lastSummary = "";
    const endpoint = `${settings.ollamaUrl.replace(/\/+$/, "")}/api/chat`;

    for (let step = 0; step < MAX_AGENT_LOOP_STEPS; step += 1) {
      signal.throwIfAborted();
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages,
          tools: ollamaTools,
          stream: false,
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(HTTP_TURN_TIMEOUT_MS)]),
      });
      if (!resp.ok) {
        throw new Error(
          `Ollama returned HTTP ${resp.status}. Make sure Ollama is running and "${model}" is pulled.`,
        );
      }
      const data = (await resp.json()) as {
        message?: {
          role?: string;
          content?: string;
          tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }>;
        };
      };
      const assistantMsg = data.message;
      if (!assistantMsg) break;
      messages.push({
        role: "assistant",
        content: assistantMsg.content ?? "",
        tool_calls: assistantMsg.tool_calls,
      });

      const calls = assistantMsg.tool_calls ?? [];
      if (calls.length === 0) {
        const reply = scrubSecrets((assistantMsg.content || lastSummary || "Done.").trim());
        this.deps.onUpdateStatus({
          mode: "done",
          transcript: userText,
          reply,
          statusText: "Done",
        });
        return;
      }

      for (const tc of calls) {
        signal.throwIfAborted();
        const fnName = tc.function?.name || "";
        const rawArgs = tc.function?.arguments;
        let parsedArgs: Record<string, unknown> = {};
        if (isPlainRecord(rawArgs)) {
          parsedArgs = rawArgs;
        } else if (typeof rawArgs === "string") {
          try {
            const p = JSON.parse(rawArgs);
            if (isPlainRecord(p)) parsedArgs = p;
          } catch {
            // Invalid args
          }
        }
        const res = await this.dispatchToolCall(fnName, parsedArgs, catalog.mcpMap, signal);
        lastSummary = typeof res.summary === "string" ? res.summary : lastSummary;
        messages.push({ role: "tool", content: JSON.stringify(res) });
      }

      const nextFrame = await this.deps.captureScreenFrame(signal).catch(() => null);
      signal.throwIfAborted();
      const nextImg = extractImageDataUrl(nextFrame);
      if (nextImg) {
        messages.push({
          role: "user",
          content: "Updated screen frame after action:",
          images: [nextImg.base64],
        });
      }
    }

    signal.throwIfAborted();
    const doneText = scrubSecrets(lastSummary || "Done.");
    this.deps.onUpdateStatus({
      mode: "done",
      transcript: userText,
      reply: doneText,
      statusText: "Done",
    });
  }

  async dispatchToolCall(
    name: string,
    args: Record<string, unknown>,
    mcpMap: Map<string, { pluginId: string; toolName: string }>,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (signal.aborted) {
      return { ok: false, summary: "Cancelled." };
    }

    try {
      const mcpTarget = mcpMap.get(name);
      if (mcpTarget) {
        const res = await this.deps.executor.executeBatch(
          [
            {
              type: "mcp_call",
              pluginId: mcpTarget.pluginId,
              tool: mcpTarget.toolName,
              args,
            },
          ],
          this.getTaskPrefix(`MCP: ${mcpTarget.pluginId}.${mcpTarget.toolName}`),
          signal,
        );
        return { ok: res.ok, summary: scrubSecrets(res.summary) };
      }

      const activeBounds = this.activeDisplayBoundsForNormalized();

      switch (name) {
        case "desktop_find_target": {
          const query = finiteString(args.query, 240).trim();
          if (!query) return { ok: false, summary: "Missing query string." };
          const shouldClick = args.click !== false;
          const button = finiteString(args.button, 16);
          const found = await this.deps.resolveTarget(query, signal);
          if (!found) {
            return { ok: false, summary: scrubSecrets(`Target "${query}" not found via UIA or OCR.`) };
          }
          const safeLabel = scrubSecrets(found.label);
          const actionType: "click" | "double_click" | "right_click" =
            button === "double" ? "double_click" : button === "right" ? "right_click" : "click";
          if (!shouldClick) {
            const moveAction = this.deps.executor.bindExactPoint(
              { type: "move", x: found.x, y: found.y, label: safeLabel },
              found.physX,
              found.physY,
              found.displayBounds,
            );
            const res = await this.deps.executor.executeBatch(
              [moveAction],
              this.getTaskPrefix(`Locate ${query}`),
              signal,
            );
            return {
              ok: res.ok,
              summary: scrubSecrets(res.summary),
              found: { x: found.x, y: found.y, label: safeLabel },
            };
          }
          const clickAction = this.deps.executor.bindExactPoint(
            { type: actionType, x: found.x, y: found.y, target: safeLabel },
            found.physX,
            found.physY,
            found.displayBounds,
          );
          const res = await this.deps.executor.executeBatch(
            [clickAction],
            this.getTaskPrefix(`Click ${safeLabel}`),
            signal,
          );
          return {
            ok: res.ok,
            summary: scrubSecrets(res.summary),
            found: { x: found.x, y: found.y, label: safeLabel },
          };
        }

        case "desktop_move": {
          const action = this.deps.executor.bindDisplayBounds(
            {
              type: "move",
              x: clampNorm(args.x),
              y: clampNorm(args.y),
              label: scrubSecrets(finiteString(args.label, 120)) || undefined,
            },
            activeBounds,
          );
          const res = await this.deps.executor.executeBatch(
            [action],
            this.getTaskPrefix(`Move (${action.x}, ${action.y})`),
            signal,
          );
          return { ok: res.ok, summary: scrubSecrets(res.summary) };
        }

        case "desktop_click": {
          const button = finiteString(args.button, 16);
          const actionType: "click" | "double_click" | "right_click" =
            button === "double" ? "double_click" : button === "right" ? "right_click" : "click";
          const targetLabel = scrubSecrets(finiteString(args.label, 120)) || undefined;
          const action = this.deps.executor.bindDisplayBounds(
            {
              type: actionType,
              x: clampNorm(args.x),
              y: clampNorm(args.y),
              target: targetLabel,
            },
            activeBounds,
          );
          const res = await this.deps.executor.executeBatch(
            [action],
            this.getTaskPrefix(targetLabel || `Click (${action.x}, ${action.y})`),
            signal,
          );
          return { ok: res.ok, summary: scrubSecrets(res.summary) };
        }

        case "desktop_highlight": {
          const rawKind = finiteString(args.kind, 16);
          const kind: "box" | "label" | "line" =
            rawKind === "label" ? "label" : rawKind === "line" ? "line" : "box";
          const textLabel = scrubSecrets(finiteString(args.text, 160)) || undefined;
          const action = this.deps.executor.bindDisplayBounds(
            {
              type: "annotate",
              kind,
              x: clampNorm(args.x),
              y: clampNorm(args.y),
              w: args.w !== undefined ? clampSpan(args.w, 160) : undefined,
              h: args.h !== undefined ? clampSpan(args.h, 90) : undefined,
              text: textLabel,
            },
            activeBounds,
          );
          const res = await this.deps.executor.executeBatch(
            [action],
            this.getTaskPrefix(textLabel || "Highlight"),
            signal,
          );
          return { ok: res.ok, summary: scrubSecrets(res.summary) };
        }

        case "desktop_show_numbers": {
          const shown = await this.deps.showNumberedControls(
            this.getTaskPrefix("Show numbers"),
            signal,
          );
          if (shown.displayBounds) {
            this.inspectedDisplayBounds = shown.displayBounds;
            this.inspectedAt = Date.now();
          }
          return {
            ok: shown.ok,
            summary: scrubSecrets(shown.summary),
            controls: shown.controls.map((c) => ({
              ...c,
              name: scrubSecrets(c.name),
            })),
          };
        }

        case "desktop_click_number": {
          const num = Math.round(Number(args.number));
          const targets = this.deps.executor.getNumberedTargets();
          const target = Number.isInteger(num) && num >= 1 ? targets[num - 1] : undefined;
          if (!target) {
            return {
              ok: false,
              summary: `Control #${args.number} is out of range (1..${targets.length}).`,
            };
          }
          const safeTarget = scrubSecrets(target.control.name || `#${num}`);
          const clickAction = this.deps.executor.bindExactPoint(
            {
              type: "click",
              x: target.normX,
              y: target.normY,
              target: safeTarget,
            },
            target.physX,
            target.physY,
            target.displayBounds,
          );
          const res = await this.deps.executor.executeBatch(
            [clickAction, { type: "clear_annotations" }],
            this.getTaskPrefix(`Click #${num} ${safeTarget}`),
            signal,
          );
          if (res.ok) {
            this.deps.executor.clearNumberedTargets();
          }
          return { ok: res.ok, summary: scrubSecrets(res.summary) };
        }

        case "desktop_inspect_window": {
          const snap = await this.deps.inspectActiveWindow(signal);
          if (snap.displayBounds) {
            this.inspectedDisplayBounds = snap.displayBounds;
            this.inspectedAt = Date.now();
          }
          return {
            ok: true,
            title: scrubSecrets(snap.title),
            controls: snap.controls.map((c) => ({
              ...c,
              name: scrubSecrets(c.name),
            })),
          };
        }

        case "desktop_drag": {
          const action = this.deps.executor.bindDisplayBounds(
            {
              type: "drag",
              from_x: clampNorm(args.from_x),
              from_y: clampNorm(args.from_y),
              to_x: clampNorm(args.to_x),
              to_y: clampNorm(args.to_y),
            },
            activeBounds,
          );
          const res = await this.deps.executor.executeBatch(
            [action],
            this.getTaskPrefix("Drag"),
            signal,
          );
          return { ok: res.ok, summary: scrubSecrets(res.summary) };
        }

        case "desktop_scroll": {
          const rawDy = Number(args.dy);
          const dy = Number.isFinite(rawDy)
            ? Math.max(-25, Math.min(25, Math.round(rawDy)))
            : 5;
          const action = this.deps.executor.bindDisplayBounds(
            {
              type: "scroll",
              dy,
              ...(args.x !== undefined && args.y !== undefined
                ? { x: clampNorm(args.x), y: clampNorm(args.y) }
                : {}),
            },
            activeBounds,
          );
          const res = await this.deps.executor.executeBatch(
            [action],
            this.getTaskPrefix(dy >= 0 ? "Scroll down" : "Scroll up"),
            signal,
          );
          return { ok: res.ok, summary: scrubSecrets(res.summary) };
        }

        case "desktop_type": {
          const text = finiteString(args.text, 4000);
          if (!text) return { ok: false, summary: "Missing text to type." };
          const submit = args.submit === true;
          const res = await this.deps.executor.executeBatch(
            [{ type: "type", text, submit }],
            this.getTaskPrefix("Type text"),
            signal,
          );
          return { ok: res.ok, summary: scrubSecrets(res.summary) };
        }

        case "desktop_key": {
          const keys = finiteString(args.keys, 120).trim();
          if (!keys) return { ok: false, summary: "Missing key chord." };
          const res = await this.deps.executor.executeBatch(
            [{ type: "key", keys }],
            this.getTaskPrefix(`Press ${keys}`),
            signal,
          );
          return { ok: res.ok, summary: scrubSecrets(res.summary) };
        }

        case "desktop_launch": {
          const app = finiteString(args.app, 512).trim();
          if (!app) return { ok: false, summary: "Missing app or URL." };
          const res = await this.deps.executor.executeBatch(
            [{ type: "launch", app }],
            this.getTaskPrefix(`Launch ${app}`),
            signal,
          );
          return { ok: res.ok, summary: scrubSecrets(res.summary) };
        }

        case "desktop_clear_overlay": {
          this.inspectedDisplayBounds = null;
          const res = await this.deps.executor.executeBatch(
            [{ type: "clear_annotations" }],
            this.getTaskPrefix("Clear overlay"),
            signal,
          );
          return { ok: res.ok, summary: scrubSecrets(res.summary) };
        }

        default:
          return { ok: false, summary: `Unknown tool "${name}".` };
      }
    } catch (err) {
      return {
        ok: false,
        summary: scrubSecrets(err instanceof Error ? err.message : String(err)),
      };
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopVoiceSession({ fromEmergency: true });
  }
}
