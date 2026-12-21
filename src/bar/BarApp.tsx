import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  ArrowUp,
  Check,
  Copy,
  Eye,
  EyeOff,
  History,
  Mic,
  Power,
  RotateCcw,
  Settings,
  Square,
  Trash2,
  X,
} from "lucide-react";
import type {
  AppSettings,
  ApprovalRequest,
  BarMode,
  BarStatusPayload,
  ConversationEntry,
  CreditInfo,
  PluginStatus,
  ProviderId,
  VoiceMode,
} from "../../electron/shared/types";
import { WaveRenderer, computeRmsLoudness } from "./wave";
import "./bar.css";

type SecretProvider = "gemini" | "openai" | "openrouter";
type SettingsTab = "general" | "models" | "plugins" | "history";

const SHELL_PAD_X = 52; // Matches 26px left + 26px right on .bar-shell
const SHELL_PAD_Y = 50; // Matches 18px top + 32px bottom on .bar-shell
const COLLAPSED_SIZE = 36;
const COLLAPSED_PAD_X = 40; // Matches 20px left + 20px right on .bar-shell.is-collapsed
const COLLAPSED_PAD_Y = 40; // Matches 18px top + 22px bottom on .bar-shell.is-collapsed
const COMPACT_WIDTH = 348;
const WIDE_WIDTH = 424;
const SHEET_WIDTH = 440;
const DRAG_THRESHOLD_PX = 4;
const SHRINK_DELAY_MS = 280;
const LIVE_DIFF_TICK_MS = 150;
const LIVE_DIFF_THRESHOLD = 2.4;
const LIVE_HEARTBEAT_MS = 3500;
const MIN_STREAM_FRAME_INTERVAL_MS = 290;
const DEFAULT_HOTKEY = "CommandOrControl+Space";

const INITIAL_STATUS: BarStatusPayload = {
  mode: "idle",
  transcript: "",
  reply: "",
  statusText: "Ready",
  micActive: false,
  wakeListening: false,
  screenSharing: false,
  assistantName: "SkyDesk",
  approval: null,
};

const PREVIEW_SETTINGS: AppSettings = {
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
  hotkey: DEFAULT_HOTKEY,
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
  hasGeminiKey: false,
  hasOpenaiKey: false,
  hasOpenrouterKey: false,
};

const MODEL_PRESETS: Record<ProviderId, Array<{ value: string; label: string }>> = {
  "gemini-live": [
    { value: "gemini-3.8-live", label: "Gemini 3.8 Live (Ultra-fast)" },
    { value: "gemini-3.8-live-extended-thinking", label: "Gemini 3.8 Live (Thinking)" },
  ],
  "openai-realtime": [
    { value: "gpt-realtime-2.1", label: "GPT Realtime 2.1" },
  ],
  "openrouter-live": [
    { value: "google/gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (OpenRouter)" },
    { value: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash (OpenRouter)" },
    { value: "openai/gpt-4o", label: "GPT-4o (OpenRouter)" },
    { value: "anthropic/claude-sonnet-4", label: "Claude Sonnet 4 (OpenRouter)" },
  ],
  ollama: [],
  offline: [],
};

const STARTER_CHIPS = [
  "Summarize my screen",
  "Show numbers",
  "Open Calculator",
  "Highlight center",
];

function formatHotkeyParts(accel: string): string[] {
  return accel
    .replace(/CommandOrControl/gi, "Ctrl")
    .replace(/CmdOrCtrl/gi, "Ctrl")
    .replace(/Super/gi, "Win")
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
}

function buildAcceleratorFromKeyEvent(ev: globalThis.KeyboardEvent): { ok: true; value: string } | { ok: false; error: string } | null {
  const rawKey = ev.key;
  if (["Control", "Alt", "Shift", "Meta"].includes(rawKey)) return null;
  if (rawKey === "Escape") return { ok: false, error: "Escape is reserved for emergency stop." };

  const mods: string[] = [];
  if (ev.ctrlKey) mods.push("CommandOrControl");
  if (ev.altKey) mods.push("Alt");
  if (ev.shiftKey) mods.push("Shift");
  if (ev.metaKey) mods.push("Super");

  let keyTok = "";
  if (rawKey === " ") keyTok = "Space";
  else if (rawKey.length === 1 && /[a-z0-9]/i.test(rawKey)) keyTok = rawKey.toUpperCase();
  else if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(rawKey)) keyTok = rawKey.toUpperCase();
  else if (
    ["Tab", "Enter", "Backspace", "Delete", "Insert", "Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(rawKey)
  ) {
    keyTok = rawKey.replace(/^Arrow/, "");
  } else {
    return { ok: false, error: "Unsupported key. Use A–Z, 0–9, Space, or F1–F24." };
  }

  const isFn = /^F([1-9]|1[0-9]|2[0-4])$/.test(keyTok);
  if (mods.length === 0 && !isFn) {
    return { ok: false, error: "Hold Ctrl, Alt, or Shift (or press F1–F24)." };
  }
  return { ok: true, value: [...mods, keyTok].join("+") };
}

function formatHistoryTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

const PREVIEW_PLUGINS: PluginStatus[] = [
  {
    id: "win32-input",
    name: "Windows Native Input Controller",
    kind: "native-win32",
    enabled: true,
    connected: true,
    tools: ["mouse.move", "mouse.click", "mouse.scroll", "keyboard.type", "keyboard.shortcut"],
  },
  {
    id: "win32-uia",
    name: "Windows UI Automation Inspector",
    kind: "native-uia",
    enabled: true,
    connected: true,
    tools: ["window.active", "controls.tree", "controls.hitTest"],
  },
  {
    id: "local-ocr",
    name: "Offline Screen OCR Engine",
    kind: "wasm",
    enabled: true,
    connected: true,
    tools: ["screen.ocr", "screen.findText"],
  },
  {
    id: "mcp-filesystem",
    name: "Filesystem MCP Plugin",
    kind: "mcp-stdio",
    enabled: true,
    connected: false,
    tools: ["fs.read", "fs.write", "fs.list", "fs.search"],
  },
  {
    id: "win-apps-launcher",
    name: "Windows Apps & Shell Bridge",
    kind: "native-windows",
    enabled: true,
    connected: true,
    tools: ["app.launch", "app.listInstalled"],
  },
];

const PROVIDER_OPTIONS: Array<{ value: ProviderId; label: string }> = [
  { value: "gemini-live", label: "Gemini Live" },
  { value: "openai-realtime", label: "OpenAI Realtime" },
  { value: "openrouter-live", label: "OpenRouter Live" },
  { value: "ollama", label: "Ollama (Local)" },
  { value: "offline", label: "Offline (Local OCR & Win32)" },
];

const SECRET_PROVIDER_LABELS: Record<SecretProvider, string> = {
  gemini: "Gemini",
  openai: "OpenAI",
  openrouter: "OpenRouter",
};

const APPROVAL_KIND_LABELS: Record<ApprovalRequest["kind"], string> = {
  "risky-action": "Confirm action",
  "dangerous-chord": "Keyboard shortcut",
  "mcp-write": "File / plugin write",
  "credential-guard": "Credential guard",
};

function secretProviderForModel(provider: ProviderId): SecretProvider | null {
  if (provider === "gemini-live") return "gemini";
  if (provider === "openai-realtime") return "openai";
  if (provider === "openrouter-live") return "openrouter";
  return null;
}

function hasStoredSecret(settings: AppSettings, provider: SecretProvider): boolean {
  if (provider === "gemini") return Boolean(settings.hasGeminiKey);
  if (provider === "openai") return Boolean(settings.hasOpenaiKey);
  return Boolean(settings.hasOpenrouterKey);
}

function isSafePreviewImageUrl(url?: string): url is string {
  if (!url) return false;
  return /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(url);
}

export function downsampleInt16(
  input: Int16Array,
  sourceRate: number,
  targetRate = 16000,
  state?: { prevSample: number | null; phase: number },
): Int16Array {
  if (
    !Number.isFinite(sourceRate) ||
    !Number.isFinite(targetRate) ||
    sourceRate <= 0 ||
    targetRate <= 0 ||
    Math.abs(sourceRate - targetRate) < 1
  ) {
    return input;
  }
  if (input.length === 0) return input;
  const ratio = sourceRate / targetRate;
  if (!Number.isFinite(ratio) || ratio <= 0) return input;
  const prev = state?.prevSample ?? input[0];
  let phase = state?.phase ?? 0;

  const out = new Int16Array(Math.max(1, Math.ceil(Math.max(0, input.length - phase) / ratio) + 2));
  let outIdx = 0;
  while (phase < input.length - 1e-6) {
    const idx = Math.floor(phase);
    const frac = phase - idx;
    const s0 = idx === 0 ? prev : input[idx - 1];
    const s1 = input[Math.min(input.length - 1, idx)];
    const val = s0 + (s1 - s0) * frac;
    if (outIdx < out.length) {
      out[outIdx] = Math.max(-32768, Math.min(32767, Math.round(val)));
      outIdx += 1;
    }
    phase += ratio;
  }
  if (state) {
    state.prevSample = input[input.length - 1];
    state.phase = Math.max(0, phase - input.length);
  }
  return out.subarray(0, outIdx);
}

function int16ToBase64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToInt16(base64: string): Int16Array | null {
  try {
    const binary = atob(base64);
    const sampleCount = Math.floor(binary.length / 2);
    if (sampleCount === 0) return null;
    const bytes = new Uint8Array(sampleCount * 2);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Int16Array(bytes.buffer);
  } catch {
    return null;
  }
}

function renderInlineFormatting(text: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).filter(Boolean);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return <code key={idx}>{part.slice(1, -1)}</code>;
    }
    return part;
  });
}

function renderReplyNodes(text: string): ReactNode[] {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  let listType: "ul" | "ol" | null = null;
  let listItems: ReactNode[] = [];
  let keyCounter = 0;

  const flushList = () => {
    if (!listType || listItems.length === 0) return;
    const key = `list-${keyCounter++}`;
    blocks.push(
      listType === "ol" ? <ol key={key}>{listItems}</ol> : <ul key={key}>{listItems}</ul>,
    );
    listType = null;
    listItems = [];
  };

  for (const rawLine of lines) {
    const listMatch = /^\s*(?:([-*•])|\d+[.)])\s+(.+)/.exec(rawLine);
    if (listMatch) {
      const nextType = listMatch[1] ? "ul" : "ol";
      if (listType && listType !== nextType) {
        flushList();
      }
      listType = nextType;
      listItems.push(<li key={`li-${keyCounter++}`}>{renderInlineFormatting(listMatch[2])}</li>);
      continue;
    }

    flushList();
    const trimmed = rawLine.trim().replace(/^#{1,6}\s+/, "");
    if (trimmed) {
      blocks.push(<p key={`p-${keyCounter++}`}>{renderInlineFormatting(trimmed)}</p>);
    }
  }

  flushList();
  return blocks;
}

function modeAnnouncement(status: BarStatusPayload): string {
  if (status.approval) {
    return `Approval required: ${status.approval.title}. ${status.approval.summary}`;
  }
  if (status.statusText.trim()) return status.statusText.trim();
  const fallbacks: Record<BarMode, string> = {
    idle: "Ready",
    listening: "Listening",
    working: "Working",
    waiting_approval: "Waiting for approval",
    paused: "Paused",
    done: status.reply ? "Reply ready" : "Done",
    error: "Error",
  };
  return fallbacks[status.mode];
}

export function BarApp() {
  const [status, setStatus] = useState<BarStatusPayload>(INITIAL_STATUS);
  const [settings, setSettings] = useState<AppSettings>(PREVIEW_SETTINGS);
  const [plugins, setPlugins] = useState<PluginStatus[]>(PREVIEW_PLUGINS);

  const [instructions, setInstructions] = useState("");
  const [credit, setCredit] = useState<CreditInfo | null>(null);
  const [creditBusy, setCreditBusy] = useState(false);
  const [compact, setCompact] = useState(false);
  const [inputValue, setInputValue] = useState("");
  const [isHovered, setIsHovered] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [turnOffOpen, setTurnOffOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [history, setHistory] = useState<ConversationEntry[]>([]);
  const [dismissedReply, setDismissedReply] = useState<string | null>(null);

  const [secretProvider, setSecretProvider] = useState<SecretProvider>("gemini");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [testingKey, setTestingKey] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [togglingPluginId, setTogglingPluginId] = useState<string | null>(null);
  const [approvalBusyId, setApprovalBusyId] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [recordingHotkey, setRecordingHotkey] = useState(false);
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState(PREVIEW_SETTINGS.assistantName);
  const [wakeDraft, setWakeDraft] = useState(PREVIEW_SETTINGS.wakeWord);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const approvalBusyRef = useRef<string | null>(null);
  const togglingPluginRef = useRef<string | null>(null);
  const screenPromiseRef = useRef<Promise<boolean> | null>(null);
  const diffCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevThumbRef = useRef<Uint8Array | null>(null);
  const currThumbRef = useRef<Uint8Array | null>(null);
  const hasPrevThumbRef = useRef<boolean>(false);
  const lastFrameSentAtRef = useRef<number>(0);
  const diffTimerRef = useRef<number | null>(null);

  const barRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const gearBtnRef = useRef<HTMLButtonElement | null>(null);
  const powerBtnRef = useRef<HTMLButtonElement | null>(null);
  const settingsHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const allowBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusBeforeApprovalRef = useRef<HTMLElement | null>(null);
  const lastFocusedInBarRef = useRef<HTMLElement | null>(null);
  const focusTimerRef = useRef<number | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const waveRendererRef = useRef<WaveRenderer | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const isCollapsedRef = useRef(false);
  const lastDragMovedRef = useRef(false);

  // Window resize bookkeeping
  const wantedWidthRef = useRef<number>(COMPACT_WIDTH);
  const lastSentSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const shrinkTimerRef = useRef<number | null>(null);
  const tabRefs = useRef<Record<SettingsTab, HTMLButtonElement | null>>({
    general: null,
    models: null,
    plugins: null,
    history: null,
  });
  const reducedMotionRef = useRef<MediaQueryList | null>(null);
  const providerRef = useRef<ProviderId>(settings.provider);
  providerRef.current = settings.provider;

  // Microphone capture refs
  const micStreamRef = useRef<MediaStream | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const micWorkletRef = useRef<AudioWorkletNode | null>(null);
  const micProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const micGainRef = useRef<GainNode | null>(null);
  const micRunningRef = useRef(false);
  const micStartingRef = useRef(false);
  const micSessionGenRef = useRef(0);
  const resampleStateRef = useRef<{ prevSample: number | null; phase: number }>({
    prevSample: null,
    phase: 0,
  });

  // Audio playback refs (24kHz PCM16)
  const playbackCtxRef = useRef<AudioContext | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activePlaybackNodesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const voiceResponsesRef = useRef<boolean>(settings.voiceResponses);

  // Renderer screen stream refs for onRequestFrame / live streaming
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const screenStartingRef = useRef(false);
  const screenGenRef = useRef(0);

  // Unique IDs for accessibility
  const settingsPanelId = useId();
  const settingsHeadingId = useId();
  const providerId = useId();
  const secretSlotId = useId();
  const apiKeyId = useId();
  const apiKeyHintId = useId();
  const ollamaUrlId = useId();
  const ollamaModelId = useId();
  const teachModeId = useId();
  const teachModeHintId = useId();
  const voiceResponsesId = useId();
  const voiceResponsesHintId = useId();
  const hideFromCaptureId = useId();
  const hideFromCaptureHintId = useId();
  const approvalTitleId = useId();
  const approvalDescId = useId();

  const approval = status.approval;
  const showApproval = approval !== null;
  const showCollapsed = isCollapsed && !showApproval && !status.micActive && status.mode !== "working" && status.mode !== "error" && status.mode !== "paused";
  const showSettings = settingsOpen && !showApproval && !showCollapsed;
  const showTurnOff = turnOffOpen && !showApproval && !showSettings && !showCollapsed;
  const replyText = status.reply.trim();
  const voiceReply = status.micActive && !!replyText && status.mode !== "error" && status.mode !== "paused";
  const [expiredCaption, setExpiredCaption] = useState("");
  useEffect(() => {
    setExpiredCaption("");
    if (!voiceReply) return;
    const timer = window.setTimeout(() => setExpiredCaption(replyText), 8000);
    return () => window.clearTimeout(timer);
  }, [voiceReply, replyText]);
  const showCaption = voiceReply && expiredCaption !== replyText && !showSettings && !showApproval && !showTurnOff;
  const caption = replyText.length > 110 ? "… " + replyText.slice(-110).replace(/^\S*\s/, "") : replyText;
  const showReply =
    !voiceReply &&
    !showApproval &&
    !showSettings &&
    !showTurnOff &&
    !showCollapsed &&
    replyText.length > 0 &&
    dismissedReply !== status.reply;
  const hasFullSheet = showApproval || showSettings || showReply;
  const hasSheet = hasFullSheet || showTurnOff;
  isCollapsedRef.current = showCollapsed;

  const isActive =
    status.mode === "listening" ||
    status.mode === "working" ||
    status.mode === "waiting_approval";

  const showInput = !showApproval;
  const mayCollapse = status.micActive && status.mode !== "working" && !showCaption && !hasSheet && !isHovered && !isFocused &&
    !inputValue && status.mode !== "error" && status.mode !== "paused";
  const collapsed = mayCollapse && compact;
  useEffect(() => {
    if (!mayCollapse) {
      setCompact(false);
      return;
    }
    const timer = window.setTimeout(() => setCompact(true), 1400);
    return () => window.clearTimeout(timer);
  }, [mayCollapse]);

  const idle = !isActive && !status.micActive && !hasSheet && !inputValue && !isHovered &&
    !isFocused && !showCollapsed && (status.mode === "idle" || status.mode === "done");
  useEffect(() => {
    if (!idle) return;
    const timer = window.setTimeout(() => setIsCollapsed(true), 6000);
    return () => window.clearTimeout(timer);
  }, [idle]);

  const showInlineBanner =
    !hasSheet &&
    !showCollapsed &&
    (status.mode === "error" || status.mode === "paused") &&
    status.statusText.trim().length > 0;

  const isWide =
    !hasSheet &&
    !showCollapsed &&
    (showCaption || isFocused ||
      inputValue.trim().length > 0 ||
      status.mode === "listening" ||
      status.mode === "working" ||
      status.mode === "waiting_approval" ||
      status.mode === "paused" ||
      status.mode === "error");

  const targetBarWidth = collapsed ? 158 : showCollapsed
    ? COLLAPSED_SIZE
    : hasFullSheet
      ? SHEET_WIDTH
      : showTurnOff
        ? COMPACT_WIDTH
        : isWide
          ? WIDE_WIDTH
          : COMPACT_WIDTH;
  wantedWidthRef.current = targetBarWidth;

  const liveStatusText = useMemo(() => modeAnnouncement(status), [status]);
  const replyNodes = useMemo(() => (showReply ? renderReplyNodes(replyText) : null), [showReply, replyText]);
  const [availHeightPx, setAvailHeightPx] = useState<number>(() => {
    const avail = typeof window !== "undefined" ? window.screen?.availHeight : 900;
    return Number.isFinite(avail) && avail > 320 ? avail : 900;
  });
  useEffect(() => {
    const updateAvail = () => {
      const avail = window.screen?.availHeight;
      if (Number.isFinite(avail) && avail > 320) {
        setAvailHeightPx((prev) => (prev !== avail ? avail : prev));
      }
    };
    window.addEventListener("resize", updateAvail);
    return () => window.removeEventListener("resize", updateAvail);
  }, []);
  const maxSheetHeightPx = useMemo(
    () => Math.max(210, Math.min(548, availHeightPx - 140)),
    [availHeightPx],
  );
  const assistantDisplayName = status.assistantName || settings.assistantName || "SkyDesk";

  // Reset reply dismissal when a new non-empty reply arrives
  const prevReplyRef = useRef<string>("");
  useEffect(() => {
    if (status.reply !== prevReplyRef.current) {
      prevReplyRef.current = status.reply;
      if (status.reply.trim()) {
        setDismissedReply(null);
      }
    }
  }, [status.reply]);

  // Sync secret provider slot when provider setting is cloud-backed, and clear any unsaved key draft to avoid cross-slot leaks.
  const prevSecretProviderRef = useRef<SecretProvider>(secretProvider);
  useEffect(() => {
    const mapped = secretProviderForModel(settings.provider);
    if (mapped) {
      setSecretProvider(mapped);
    }
  }, [settings.provider]);
  useEffect(() => {
    if (prevSecretProviderRef.current !== secretProvider) {
      prevSecretProviderRef.current = secretProvider;
      setApiKeyInput("");
      setShowApiKey(false);
    }
  }, [secretProvider]);

  useEffect(() => {
    setCredit(null);
  }, [settings.provider]);

  const handleBilling = async (action: "refresh" | "open") => {
    const provider = settings.provider;
    setCreditBusy(true);
    try {
      const result = await window.skydeskBar?.billing(action);
      if (provider === providerRef.current && result && action === "refresh") setCredit(result);
    } catch {
      if (provider === providerRef.current) setCredit({ message: "Could not reach billing." });
    } finally {
      setCreditBusy(false);
    }
  };

  const savePreference = async (partial: Partial<AppSettings>) => {
    setSavingSettings(true);
    setFeedback(null);
    try {
      const updated = await window.skydeskBar?.saveSettings(partial) ?? { ...settings, ...partial };
      setSettings(updated);
      if (partial.customInstructions !== undefined) setInstructions(updated.customInstructions ?? "");
    } catch {
      setFeedback({ kind: "error", text: "Could not save preference." });
    } finally {
      setSavingSettings(false);
    }
  };

  const stopAudioPlayback = useCallback(() => {
    for (const node of activePlaybackNodesRef.current) {
      try {
        node.stop();
        node.disconnect();
      } catch {
        // Ignore already stopped source nodes
      }
    }
    activePlaybackNodesRef.current.clear();
    nextPlayTimeRef.current = 0;
  }, []);

  const ensurePlaybackContext = useCallback((): AudioContext => {
    let ctx = playbackCtxRef.current;
    if (!ctx || ctx.state === "closed") {
      try {
        ctx = new AudioContext({ sampleRate: 24000 });
      } catch {
        ctx = new AudioContext();
      }
      playbackCtxRef.current = ctx;
      nextPlayTimeRef.current = 0;
    }

    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }

    return ctx;
  }, []);

  const playPcm24kChunk = useCallback((pcmBase64: string) => {
    const samples = base64ToInt16(pcmBase64);
    if (!samples || samples.length === 0) return;

    const ctx = ensurePlaybackContext();

    const buffer = ctx.createBuffer(1, samples.length, 24000);
    const channelData = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i];
      channelData[i] = s < 0 ? s / 32768 : s / 32767;
    }

    const now = ctx.currentTime;
    const isFreshStart = nextPlayTimeRef.current <= now;
    const startAt = isFreshStart ? now + 0.04 : nextPlayTimeRef.current;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    activePlaybackNodesRef.current.add(source);
    source.onended = () => {
      activePlaybackNodesRef.current.delete(source);
      try {
        source.disconnect();
      } catch {
        // Ignore already disconnected source
      }
    };
    source.start(startAt);
    nextPlayTimeRef.current = startAt + buffer.duration;
  }, [ensurePlaybackContext]);

  const warmPlaybackContext = useCallback(() => {
    ensurePlaybackContext();
  }, [ensurePlaybackContext]);

  const stopMicCapture = useCallback(() => {
    micSessionGenRef.current += 1;
    micStartingRef.current = false;
    micRunningRef.current = false;

    if (micWorkletRef.current) {
      try {
        micWorkletRef.current.port.postMessage({ type: "stop" });
      } catch {
        // Ignore closed worklet port
      }
      micWorkletRef.current.port.onmessage = null;
      try {
        micWorkletRef.current.disconnect();
      } catch {
        // Ignore disconnect error
      }
      micWorkletRef.current = null;
    }
    if (micProcessorRef.current) {
      micProcessorRef.current.onaudioprocess = null;
      try {
        micProcessorRef.current.disconnect();
      } catch {
        // Ignore disconnect error
      }
      micProcessorRef.current = null;
    }
    if (micSourceRef.current) {
      try {
        micSourceRef.current.disconnect();
      } catch {
        // Ignore disconnect error
      }
      micSourceRef.current = null;
    }
    if (micGainRef.current) {
      try {
        micGainRef.current.disconnect();
      } catch {
        // Ignore disconnect error
      }
      micGainRef.current = null;
    }
    if (micCtxRef.current) {
      void micCtxRef.current.close().catch(() => {});
      micCtxRef.current = null;
    }
    if (micStreamRef.current) {
      for (const track of micStreamRef.current.getTracks()) {
        track.onended = null;
        track.stop();
      }
      micStreamRef.current = null;
    }
    resampleStateRef.current = { prevSample: null, phase: 0 };
    waveRendererRef.current?.setLevel(0);
  }, []);

  const handleAudioFrame = useCallback((pcmBuffer: ArrayBuffer, sourceSampleRate: number) => {
    const int16 = new Int16Array(pcmBuffer);
    if (int16.length === 0) return;

    const loudness = computeRmsLoudness(int16);
    waveRendererRef.current?.setLevel(loudness);

    const targetRate = providerRef.current === "openai-realtime" ? 24000 : 16000;
    const resampled = downsampleInt16(int16, sourceSampleRate, targetRate, resampleStateRef.current);
    if (resampled.length === 0) return;
    const b64 = int16ToBase64(resampled);
    window.skydeskBar?.sendAudioChunk(b64, targetRate);
  }, []);

  const startMicCapture = useCallback(async () => {
    if (micRunningRef.current || micStartingRef.current) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus((prev) => ({
        ...prev,
        mode: "error",
        micActive: false,
        statusText: "Microphone API unavailable in this browser.",
      }));
      void window.skydeskBar?.toggleMic(false, "Microphone unavailable.").catch(() => {});
      return;
    }

    const gen = ++micSessionGenRef.current;
    micStartingRef.current = true;
    resampleStateRef.current = { prevSample: null, phase: 0 };

    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;

    try {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch (error) {
        if (gen !== micSessionGenRef.current || (error as DOMException)?.name === "NotAllowedError") throw error;
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }

      if (gen !== micSessionGenRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const desiredRate = providerRef.current === "openai-realtime" ? 24000 : 16000;
      try {
        ctx = new AudioContext({ sampleRate: desiredRate });
      } catch {
        ctx = new AudioContext();
      }

      if (gen !== micSessionGenRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close().catch(() => {});
        return;
      }

      const source = ctx.createMediaStreamSource(stream);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      let workletNode: AudioWorkletNode | null = null;
      let processorNode: ScriptProcessorNode | null = null;

      if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
        const primaryUrl =
          window.location.protocol === "file:" ? "./mic-worklet.js" : "/mic-worklet.js";
        try {
          try {
            await ctx.audioWorklet.addModule(primaryUrl);
          } catch {
            await ctx.audioWorklet.addModule("./mic-worklet.js");
          }

          if (gen !== micSessionGenRef.current) {
            stream.getTracks().forEach((t) => t.stop());
            void ctx.close().catch(() => {});
            return;
          }

          workletNode = new AudioWorkletNode(ctx, "skydesk-mic");
          workletNode.port.onmessage = (event: MessageEvent) => {
            if (gen !== micSessionGenRef.current) return;
            const payload = event.data as { pcm?: ArrayBuffer; sampleRate?: number } | ArrayBuffer;
            if (payload instanceof ArrayBuffer) {
              handleAudioFrame(payload, ctx?.sampleRate ?? desiredRate);
              workletNode?.port.postMessage({ type: "recycle", pcm: payload }, [payload]);
            } else if (payload && payload.pcm instanceof ArrayBuffer) {
              handleAudioFrame(payload.pcm, payload.sampleRate ?? ctx?.sampleRate ?? desiredRate);
              workletNode?.port.postMessage({ type: "recycle", pcm: payload.pcm }, [payload.pcm]);
            }
          };
          source.connect(workletNode);
          workletNode.connect(silentGain);
        } catch {
          workletNode = null;
        }
      }

      if (!workletNode) {
        // Fallback if AudioWorkletNode is unavailable or fails to load
        processorNode = ctx.createScriptProcessor(1024, 1, 1);
        processorNode.onaudioprocess = (event: AudioProcessingEvent) => {
          if (gen !== micSessionGenRef.current) return;
          const floatSamples = event.inputBuffer.getChannelData(0);
          const int16 = new Int16Array(floatSamples.length);
          for (let i = 0; i < floatSamples.length; i += 1) {
            const s = Math.max(-1, Math.min(1, floatSamples[i]));
            int16[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
          }
          handleAudioFrame(int16.buffer, ctx?.sampleRate ?? 16000);
        };
        source.connect(processorNode);
        processorNode.connect(silentGain);
      }

      silentGain.connect(ctx.destination);
      await ctx.resume();

      if (gen !== micSessionGenRef.current) {
        workletNode?.disconnect();
        processorNode?.disconnect();
        source.disconnect();
        silentGain.disconnect();
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close().catch(() => {});
        return;
      }

      const audioTrack = stream.getAudioTracks()[0];
      if (audioTrack) {
        audioTrack.onended = () => {
          if (gen !== micSessionGenRef.current) return;
          stopMicCapture();
          if (window.skydeskBar) {
            void window.skydeskBar.toggleMic(false).catch(() => {});
          } else {
            setStatus((prev) => ({
              ...prev,
              mode: "idle",
              micActive: false,
              statusText: "Microphone disconnected",
            }));
          }
        };
      }

      micStreamRef.current = stream;
      micCtxRef.current = ctx;
      micSourceRef.current = source;
      micWorkletRef.current = workletNode;
      micProcessorRef.current = processorNode;
      micGainRef.current = silentGain;
      micStartingRef.current = false;
      micRunningRef.current = true;
    } catch (err) {
      stream?.getTracks().forEach((t) => t.stop());
      if (ctx) void ctx.close().catch(() => {});
      if (gen !== micSessionGenRef.current) {
        return;
      }
      micStartingRef.current = false;
      micRunningRef.current = false;

      const msg =
        err instanceof Error ? err.message : "Unable to access microphone.";
      setStatus((prev) => ({
        ...prev,
        mode: "error",
        micActive: false,
        statusText: msg,
      }));
      if (window.skydeskBar) {
        void window.skydeskBar.toggleMic(false, msg).catch(() => {});
      }
    }
  }, [handleAudioFrame, stopMicCapture]);

  const stopLiveFeedLoop = useCallback(() => {
    if (diffTimerRef.current !== null) {
      window.clearInterval(diffTimerRef.current);
      diffTimerRef.current = null;
    }
    hasPrevThumbRef.current = false;
  }, []);

  const stopScreenShare = useCallback(() => {
    stopLiveFeedLoop();
    screenGenRef.current += 1;
    screenStartingRef.current = false;
    screenPromiseRef.current = null;
    if (screenStreamRef.current) {
      for (const track of screenStreamRef.current.getTracks()) {
        track.onended = null;
        track.stop();
      }
      screenStreamRef.current = null;
    }
    if (screenVideoRef.current) {
      screenVideoRef.current.pause();
      screenVideoRef.current.srcObject = null;
    }
    if (screenCanvasRef.current) {
      screenCanvasRef.current.width = 0;
      screenCanvasRef.current.height = 0;
    }
  }, [stopLiveFeedLoop]);

  const ensureScreenShare = useCallback(async (): Promise<boolean> => {
    const existing = screenStreamRef.current;
    if (existing && existing.getVideoTracks().some((t) => t.readyState === "live")) {
      return true;
    }
    if (screenPromiseRef.current) {
      return screenPromiseRef.current;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      return false;
    }

    const gen = ++screenGenRef.current;
    screenStartingRef.current = true;
    const task = (async () => {
      let stream: MediaStream | null = null;
      try {
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: { frameRate: { ideal: 6, max: 8 } },
            audio: false,
          });
        } catch (err) {
          const name = (err as { name?: string })?.name;
          if (name === "NotAllowedError" || name === "AbortError") {
            return false;
          }
          stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        }

        if (gen !== screenGenRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return false;
        }

        const track = stream.getVideoTracks()[0];
        if (track) {
          track.onended = () => {
            if (gen !== screenGenRef.current) return;
            stopScreenShare();
            void window.skydeskBar?.toggleMic(false, "Screen sharing ended.").catch(() => {});
          };
        }

        const video = screenVideoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
          if (video.videoWidth <= 0 || video.videoHeight <= 0) {
            await new Promise<void>((resolve) => {
              let done = false;
              const finish = () => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                video.removeEventListener("loadeddata", finish);
                video.removeEventListener("loadedmetadata", finish);
                resolve();
              };
              const timer = window.setTimeout(finish, 350);
              video.addEventListener("loadeddata", finish, { once: true });
              video.addEventListener("loadedmetadata", finish, { once: true });
            });
          }
        }

        if (gen !== screenGenRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return false;
        }

        screenStreamRef.current = stream;
        return true;
      } catch {
        stream?.getTracks().forEach((t) => t.stop());
        return false;
      } finally {
        if (gen === screenGenRef.current) {
          screenStartingRef.current = false;
          screenPromiseRef.current = null;
        }
      }
    })();
    screenPromiseRef.current = task;
    return task;
  }, [stopScreenShare]);

  const sendActiveMediaFrame = useCallback(async (onlyIfChanged = false) => {
    const existing = screenStreamRef.current;
    const hasLiveTrack = Boolean(existing && existing.getVideoTracks().some((t) => t.readyState === "live"));
    if (!hasLiveTrack) {
      if (onlyIfChanged) return;
      const ok = await ensureScreenShare();
      if (!ok) return;
    }
    const stream = screenStreamRef.current;
    if (!stream) return;
    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack || videoTrack.readyState !== "live") return;

    const video = screenVideoRef.current;
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return;

    const now = Date.now();
    // Respect main's frame throttle before running expensive drawImage + JPEG encode.
    if (onlyIfChanged && now - lastFrameSentAtRef.current < MIN_STREAM_FRAME_INTERVAL_MS) {
      return;
    }

    // Fast 48x27 grayscale diff check so idle screens skip redundant uploads and active screens push immediately.
    let dCanvas = diffCanvasRef.current;
    if (!dCanvas) {
      dCanvas = document.createElement("canvas");
      dCanvas.width = 48;
      dCanvas.height = 27;
      diffCanvasRef.current = dCanvas;
    }
    const dCtx = dCanvas.getContext("2d", { willReadFrequently: true });
    if (dCtx) {
      dCtx.drawImage(video, 0, 0, 48, 27);
      const rgba = dCtx.getImageData(0, 0, 48, 27).data;
      const prev = prevThumbRef.current ?? (prevThumbRef.current = new Uint8Array(48 * 27));
      const curr = currThumbRef.current ?? (currThumbRef.current = new Uint8Array(48 * 27));
      const hasPrev = hasPrevThumbRef.current;
      let sumDiff = 0;
      let changedPixels = 0;
      for (let i = 0, p = 0; i < curr.length; i += 1, p += 4) {
        const lum = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
        curr[i] = lum;
        if (hasPrev) {
          const diff = Math.abs(lum - prev[i]);
          sumDiff += diff;
          if (diff >= 32) changedPixels++;
        }
      }
      const avgDiff = hasPrev ? sumDiff / curr.length : 999;
      const heartbeatDue = now - lastFrameSentAtRef.current >= LIVE_HEARTBEAT_MS;
      if (onlyIfChanged && hasPrev && avgDiff < LIVE_DIFF_THRESHOLD && changedPixels < 5 && !heartbeatDue) {
        return;
      }
      prevThumbRef.current = curr;
      currThumbRef.current = prev;
      hasPrevThumbRef.current = true;
    }

    let canvas = screenCanvasRef.current;
    if (!canvas) {
      canvas = document.createElement("canvas");
      screenCanvasRef.current = canvas;
    }

    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, width, height);
    lastFrameSentAtRef.current = Date.now();
    const jpegDataUrl = canvas.toDataURL("image/jpeg", 0.72);
    window.skydeskBar?.sendScreenFrame(jpegDataUrl);
  }, [ensureScreenShare]);

  useEffect(() => {
    voiceResponsesRef.current = settings.voiceResponses;
    if (!settings.voiceResponses) {
      stopAudioPlayback();
    }
  }, [settings.voiceResponses, stopAudioPlayback]);

  // Subscribe to Electron preload IPC bridges + pull initial status, settings, plugins & history
  useEffect(() => {
    const api = window.skydeskBar;
    if (!api) return;
    let cancelled = false;

    const unsubSettings = api.onOpenSettings?.(() => {
      setIsCollapsed(false);
      setTurnOffOpen(false);
      setSettingsTab("general");
      setSettingsOpen(true);
    });
    const unsubStatus = api.onStatus((payload) => {
      setStatus(payload);
    });
    const unsubAudio = api.onAudioOutput((pcmBase64) => {
      if (pcmBase64 === "") {
        stopAudioPlayback();
        return;
      }
      if (!voiceResponsesRef.current) return;
      playPcm24kChunk(pcmBase64);
    });
    const unsubFrame = api.onRequestFrame(() => {
      if (screenStreamRef.current) void sendActiveMediaFrame(false);
    });
    const unsubHistory = api.onHistoryUpdate((entries) => {
      setHistory(entries);
    });
    const unsubExpand = api.onExpand(() => {
      setIsCollapsed(false);
      setTurnOffOpen(false);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    });

    void api
      .getStatus()
      .then((loaded) => {
        if (!cancelled) setStatus(loaded);
      })
      .catch(() => {});
    void api
      .getSettings()
      .then((loaded) => {
        if (cancelled) return;
        persistedOllamaRef.current = { url: loaded.ollamaUrl, model: loaded.ollamaModel };
        setSettings(loaded);
        setNameDraft(loaded.assistantName);
        setWakeDraft(loaded.wakeWord);
        const slot = secretProviderForModel(loaded.provider);
        if (slot && !hasStoredSecret(loaded, slot)) {
          setSecretProvider(slot);
          setIsCollapsed(false);
          setSetupOpen(true);
          setSettingsTab("models");
          setSettingsOpen(true);
        }
        if (loaded.hotkeyError) setHotkeyError(loaded.hotkeyError);
      })
      .catch(() => {});
    void api
      .getPlugins()
      .then((loaded) => {
        if (!cancelled) setPlugins(loaded);
      })
      .catch(() => {});
    void api
      .getHistory()
      .then((loaded) => {
        if (!cancelled) setHistory(loaded);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      unsubSettings?.();
      unsubStatus();
      unsubAudio();
      unsubFrame();
      unsubHistory();
      unsubExpand();
    };
  }, [playPcm24kChunk, sendActiveMediaFrame, stopAudioPlayback]);

  // Synchronize mic capture & change-driven live screen feed with status.micActive
  useEffect(() => {
    if (status.micActive) {
      if (!micRunningRef.current && !micStartingRef.current) {
        void startMicCapture();
      }
      if (!screenStreamRef.current && !screenStartingRef.current) {
        const pending = ensureScreenShare();
        const generation = screenGenRef.current;
        void pending.then((ok) => {
          if (generation !== screenGenRef.current) return;
          if (!ok) {
            void window.skydeskBar?.toggleMic(false, "Screen sharing unavailable. Check display permissions.").catch(() => {});
            return;
          }
          if (diffTimerRef.current === null) {
            void sendActiveMediaFrame(false);
            diffTimerRef.current = window.setInterval(() => {
              void sendActiveMediaFrame(true);
            }, LIVE_DIFF_TICK_MS);
          }
        });
      } else if (diffTimerRef.current === null) {
        diffTimerRef.current = window.setInterval(() => {
          void sendActiveMediaFrame(true);
        }, LIVE_DIFF_TICK_MS);
      }
    } else {
      stopLiveFeedLoop();
      if (micRunningRef.current || micStartingRef.current) {
        stopMicCapture();
      }
      if (screenStreamRef.current || screenStartingRef.current) {
        stopScreenShare();
      }
    }
  }, [
    status.micActive,
    ensureScreenShare,
    sendActiveMediaFrame,
    startMicCapture,
    stopLiveFeedLoop,
    stopMicCapture,
    stopScreenShare,
  ]);

  // Mount/stop mountain-ridge WaveRenderer while in listening mode
  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!status.micActive || !canvas) return;

    const renderer = new WaveRenderer(canvas);
    waveRendererRef.current = renderer;
    renderer.start();

    return () => {
      renderer.stop();
      if (waveRendererRef.current === renderer) {
        waveRendererRef.current = null;
      }
    };
  }, [status.micActive, collapsed, showApproval]);

  // Auto-expand if an approval request arrives while collapsed
  useEffect(() => {
    if (showApproval || isActive || status.micActive) {
      setIsCollapsed(false);
      setTurnOffOpen(false);
    }
  }, [showApproval, isActive, status.micActive]);

  // Close Turn Off popover on outside click
  useEffect(() => {
    if (!showTurnOff) return;
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (barRef.current?.contains(target)) {
        if ((target as HTMLElement).closest?.(".turnoff-popover, .power-btn")) return;
      }
      setTurnOffOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [showTurnOff]);

  // Clean up audio/screen/drag resources on unmount
  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      stopMicCapture();
      stopAudioPlayback();
      stopScreenShare();
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
      if (playbackCtxRef.current) {
        void playbackCtxRef.current.close().catch(() => {});
        playbackCtxRef.current = null;
      }
    };
  }, [stopAudioPlayback, stopMicCapture, stopScreenShare]);

  // Refresh plugins, settings & history whenever Settings drawer opens (guarded against stale overwrites)
  useEffect(() => {
    if (!showSettings) return;
    const api = window.skydeskBar;
    let cancelled = false;
    if (api) {
      void api
        .getSettings()
        .then((loaded) => {
          if (cancelled) return;
          persistedOllamaRef.current = { url: loaded.ollamaUrl, model: loaded.ollamaModel };
          setSettings(loaded);
          setInstructions(loaded.customInstructions ?? "");
          setNameDraft(loaded.assistantName);
          setWakeDraft(loaded.wakeWord);
          setHotkeyError(loaded.hotkeyError ?? null);
        })
        .catch(() => {});
      void api
        .getPlugins()
        .then((loaded) => {
          if (!cancelled) setPlugins(loaded);
        })
        .catch(() => {});
      void api
        .getHistory()
        .then((loaded) => {
          if (!cancelled) setHistory(loaded);
        })
        .catch(() => {});
    }
    const timer = window.setTimeout(() => {
      settingsHeadingRef.current?.focus();
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [showSettings]);

  // Suspend global hotkey while recording a custom shortcut so old hotkey doesn't fire
  useEffect(() => {
    if (!recordingHotkey) return;
    void window.skydeskBar?.suspendHotkey().catch(() => {});
    const onKey = (ev: globalThis.KeyboardEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      const parsed = buildAcceleratorFromKeyEvent(ev);
      if (parsed === null) return;
      if (!parsed.ok) {
        setHotkeyError(parsed.error);
        setRecordingHotkey(false);
        return;
      }
      setRecordingHotkey(false);
      setHotkeyError(null);
      if (window.skydeskBar) {
        void window.skydeskBar
          .saveSettings({ hotkey: parsed.value })
          .then((updated) => {
            setSettings(updated);
            setFeedback({
              kind: "ok",
              text: `Shortcut updated to ${formatHotkeyParts(updated.hotkey).join("+")}.`,
            });
          })
          .catch((err) => {
            setHotkeyError(err instanceof Error ? err.message : "Could not register shortcut.");
          });
      } else {
        setSettings((prev) => ({ ...prev, hotkey: parsed.value }));
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      void window.skydeskBar?.resumeHotkey().catch(() => {});
    };
  }, [recordingHotkey]);

  // Focus the safe Cancel button whenever an approval request opens, and restore prior focus on close
  const approvalId = approval?.id ?? null;
  const wasShowingApprovalRef = useRef(false);
  useEffect(() => {
    if (!approvalId) {
      setApprovalBusyId(null);
      if (!wasShowingApprovalRef.current) return;
      wasShowingApprovalRef.current = false;
      const target = prevFocusBeforeApprovalRef.current;
      prevFocusBeforeApprovalRef.current = null;
      const timer = window.setTimeout(() => {
        if (target && target !== document.body && target.isConnected) {
          target.focus();
        } else {
          inputRef.current?.focus();
        }
      }, 0);
      return () => window.clearTimeout(timer);
    }
    wasShowingApprovalRef.current = true;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const candidate =
      active && active !== document.body && !active.closest('[role="alertdialog"]')
        ? active
        : lastFocusedInBarRef.current;
    if (candidate && candidate !== document.body && candidate.isConnected) {
      prevFocusBeforeApprovalRef.current = candidate;
    }
    setApprovalBusyId(null);
    const timer = window.setTimeout(() => {
      cancelBtnRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [approvalId]);

  // ResizeObserver on #bar -> notifies window.skydeskBar?.resizeBar(w, h)
  const syncWindowSize = useCallback(() => {
    const barEl = barRef.current;
    if (!barEl) return;

    const padX = isCollapsedRef.current ? COLLAPSED_PAD_X : SHELL_PAD_X;
    const padY = isCollapsedRef.current ? COLLAPSED_PAD_Y : SHELL_PAD_Y;
    const rect = barEl.getBoundingClientRect();
    const measuredW = Math.ceil(rect.width) + padX;
    const measuredH = Math.ceil(rect.height) + padY;
    const targetW = Math.max(measuredW, wantedWidthRef.current + padX);
    const last = lastSentSizeRef.current;

    const sendResize = (w: number, h: number) => {
      if (w === lastSentSizeRef.current.w && h === lastSentSizeRef.current.h) return;
      lastSentSizeRef.current = { w, h };
      window.skydeskBar?.resizeBar(w, h);
    };

    if (last.w === 0 && last.h === 0) {
      sendResize(targetW, measuredH);
      return;
    }

    if (targetW > last.w || measuredH > last.h) {
      if (shrinkTimerRef.current !== null) {
        window.clearTimeout(shrinkTimerRef.current);
        shrinkTimerRef.current = null;
      }
      sendResize(Math.max(targetW, last.w), Math.max(measuredH, last.h));
      return;
    }

    if (targetW < last.w || measuredH < last.h) {
      if (shrinkTimerRef.current !== null) return;
      if (reducedMotionRef.current === null && typeof window.matchMedia === "function") {
        reducedMotionRef.current = window.matchMedia("(prefers-reduced-motion: reduce)");
      }
      const delay = isCollapsedRef.current || reducedMotionRef.current?.matches ? 0 : SHRINK_DELAY_MS;

      shrinkTimerRef.current = window.setTimeout(() => {
        shrinkTimerRef.current = null;
        const currentEl = barRef.current;
        if (!currentEl) return;
        const curPadX = isCollapsedRef.current ? COLLAPSED_PAD_X : SHELL_PAD_X;
        const curPadY = isCollapsedRef.current ? COLLAPSED_PAD_Y : SHELL_PAD_Y;
        const settled = currentEl.getBoundingClientRect();
        const settledW = Math.max(
          Math.ceil(settled.width) + curPadX,
          wantedWidthRef.current + curPadX,
        );
        const settledH = Math.ceil(settled.height) + curPadY;
        sendResize(settledW, settledH);
      }, delay);
    }
  }, []);

  useEffect(() => {
    const barEl = barRef.current;
    if (!barEl) return;

    syncWindowSize();
    const observer = new ResizeObserver(() => {
      syncWindowSize();
    });
    observer.observe(barEl);

    return () => {
      observer.disconnect();
      if (shrinkTimerRef.current !== null) {
        window.clearTimeout(shrinkTimerRef.current);
        shrinkTimerRef.current = null;
      }
    };
  }, [syncWindowSize]);

  // Also trigger resize check immediately when target width tier changes
  useEffect(() => {
    syncWindowSize();
  }, [targetBarWidth, showCollapsed, showTurnOff, showReply, showSettings, showApproval, showInlineBanner, syncWindowSize]);

  const ollamaDraftRef = useRef({
    provider: settings.provider,
    url: settings.ollamaUrl,
    model: settings.ollamaModel,
  });
  ollamaDraftRef.current = {
    provider: settings.provider,
    url: settings.ollamaUrl,
    model: settings.ollamaModel,
  };
  const persistedOllamaRef = useRef({
    url: PREVIEW_SETTINGS.ollamaUrl,
    model: PREVIEW_SETTINGS.ollamaModel,
  });

  const handleCloseSettings = useCallback(() => {
    setSetupOpen(false);
    setApiKeyInput("");
    setShowApiKey(false);
    setRecordingHotkey(false);
    if (window.skydeskBar && ollamaDraftRef.current.provider === "ollama") {
      const url = ollamaDraftRef.current.url.trim();
      const model = ollamaDraftRef.current.model.trim();
      const partial: Partial<AppSettings> = {};
      if (url && url !== persistedOllamaRef.current.url) partial.ollamaUrl = url;
      if (model && model !== persistedOllamaRef.current.model) partial.ollamaModel = model;
      if (Object.keys(partial).length > 0) {
        void window.skydeskBar
          .saveSettings(partial)
          .then((updated) => {
            persistedOllamaRef.current = { url: updated.ollamaUrl, model: updated.ollamaModel };
            setSettings(updated);
          })
          .catch(() => {});
      }
    }
    setSettingsOpen(false);
    setFeedback(null);
    if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
    focusTimerRef.current = window.setTimeout(() => {
      focusTimerRef.current = null;
      gearBtnRef.current?.focus();
    }, 0);
  }, []);

  const handleApprovalReply = useCallback(
    async (id: string, allow: boolean) => {
      if (approvalBusyRef.current === id) return;
      approvalBusyRef.current = id;
      setApprovalBusyId(id);
      setApprovalError(null);
      try {
        if (window.skydeskBar) {
          await window.skydeskBar.respondApproval(id, allow);
        } else {
          setStatus((prev) => ({
            ...prev,
            mode: allow ? "done" : "idle",
            approval: null,
            statusText: allow ? "Approved in preview" : "Cancelled",
          }));
        }
      } catch (err) {
        setApprovalError(err instanceof Error ? err.message : "Failed to send approval response.");
      } finally {
        approvalBusyRef.current = null;
        setApprovalBusyId(null);
      }
    },
    [],
  );

  // Global Escape handling inside the bar
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.key !== "Escape" || recordingHotkey) return;
      if (showApproval && approval) {
        event.preventDefault();
        void handleApprovalReply(approval.id, false);
        return;
      }
      if (showSettings) {
        event.preventDefault();
        handleCloseSettings();
        return;
      }
      if (showTurnOff) {
        event.preventDefault();
        setTurnOffOpen(false);
        powerBtnRef.current?.focus();
        return;
      }
      if (showReply) {
        event.preventDefault();
        setDismissedReply(status.reply);
        if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = window.setTimeout(() => {
          focusTimerRef.current = null;
          inputRef.current?.focus();
        }, 0);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [approval, handleApprovalReply, handleCloseSettings, recordingHotkey, showApproval, showReply, showSettings, showTurnOff, status.reply]);

  const handleToggleMic = async () => {
    const currentlyActive =
      status.micActive || micRunningRef.current || micStartingRef.current;
    const nextActive = !currentlyActive;
    if (nextActive) {
      setSettingsOpen(false);
      setDismissedReply(status.reply || null);
      warmPlaybackContext();
      if (window.skydeskBar) {
        try {
          await window.skydeskBar.toggleMic(true);
        } catch (err) {
          stopMicCapture();
          stopScreenShare();
          setStatus((prev) => ({
            ...prev,
            mode: "error",
            micActive: false,
            statusText: err instanceof Error ? err.message : "Failed to start microphone.",
          }));
        }
      } else {
        setStatus((prev) => ({
          ...prev,
          mode: "listening",
          micActive: true,
          transcript: "",
          statusText: "Listening…",
        }));
        void startMicCapture();
      }
    } else {
      stopMicCapture();
      if (window.skydeskBar) {
        try {
          await window.skydeskBar.toggleMic(false);
        } catch {
          // Ignore stop toggle error
        }
      } else {
        setStatus((prev) => ({
          ...prev,
          mode: "idle",
          micActive: false,
          statusText: "Ready",
        }));
      }
    }
  };

  const handleStop = async () => {
    setTurnOffOpen(false);
    stopMicCapture();
    stopAudioPlayback();
    stopScreenShare();
    if (window.skydeskBar) {
      try {
        await window.skydeskBar.stopExecution();
      } catch (err) {
        setStatus((prev) => ({
          ...prev,
          mode: "error",
          statusText: err instanceof Error ? err.message : "Failed to stop execution.",
        }));
      }
    } else {
      setStatus((prev) => ({
        ...prev,
        mode: "idle",
        micActive: false,
        wakeListening: false,
        approval: null,
        statusText: "Stopped",
      }));
    }
  };

  const runTextCommand = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    setSettingsOpen(false);
    setDismissedReply(null);
    if (window.skydeskBar) {
      try {
        setInputValue("");
        await window.skydeskBar.sendTextCommand(trimmed);
      } catch (err) {
        setStatus((prev) => ({
          ...prev,
          mode: "error",
          statusText: err instanceof Error ? err.message : "Command failed.",
        }));
        setInputValue((current) => current || trimmed);
      }
    } else {
      setInputValue("");
      setHistory((prev) => [
        ...prev,
        { id: `${Date.now()}-u`, role: "user", text: trimmed, timestamp: Date.now() },
        { id: `${Date.now()}-a`, role: "assistant", text: `Preview mode received "${trimmed}".`, timestamp: Date.now() },
      ]);
      setStatus((prev) => ({
        ...prev,
        mode: "done",
        statusText: "Preview response",
        reply: `Preview mode (no Electron preload): received "${trimmed}".`,
      }));
    }
  };

  const handleCommandSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = inputValue.trim();
    if (!trimmed) {
      if (!isActive) {
        await handleToggleMic();
      }
      return;
    }
    await runTextCommand(trimmed);
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Prevent premature submission while an IME (Japanese/Chinese/Korean) is composing
    if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229)) {
      event.preventDefault();
    }
  };

  const handleHideToTray = async () => {
    setTurnOffOpen(false);
    setSettingsOpen(false);
    stopMicCapture();
    stopAudioPlayback();
    stopScreenShare();
    if (window.skydeskBar) {
      try {
        await window.skydeskBar.hideToTray();
      } catch (err) {
        setFeedback({
          kind: "error",
          text: err instanceof Error ? err.message : "Could not hide SkyDesk.",
        });
      }
    } else {
      setStatus((prev) => ({ ...prev, mode: "idle", micActive: false, statusText: "Hidden to tray" }));
    }
  };

  const handleQuitApp = async () => {
    setTurnOffOpen(false);
    stopMicCapture();
    stopAudioPlayback();
    stopScreenShare();
    if (window.skydeskBar) {
      try {
        await window.skydeskBar.quitApp();
      } catch (err) {
        setFeedback({
          kind: "error",
          text: err instanceof Error ? err.message : "Could not quit SkyDesk.",
        });
      }
    } else {
      setStatus((prev) => ({ ...prev, mode: "idle", micActive: false, statusText: "Quit requested" }));
    }
  };

  const handleResetPosition = async () => {
    setFeedback(null);
    if (window.skydeskBar) {
      try {
        await window.skydeskBar.resetBarPosition();
        setSettings((prev) => ({ ...prev, barPosition: null }));
        setFeedback({ kind: "ok", text: "Position reset to top center." });
      } catch (err) {
        setFeedback({
          kind: "error",
          text: err instanceof Error ? err.message : "Could not reset position.",
        });
      }
    } else {
      setSettings((prev) => ({ ...prev, barPosition: null }));
      setFeedback({ kind: "ok", text: "Position reset to top center." });
    }
  };

  const startWindowDrag = useCallback((event: React.PointerEvent<HTMLElement>, allowInteractiveSelf = false) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (!allowInteractiveSelf && target) {
      if (target.closest("button, input, select, textarea, a, label, [role='tab']")) {
        return;
      }
    }
    dragCleanupRef.current?.();
    const startX = event.screenX;
    const startY = event.screenY;
    const pointerId = event.pointerId;
    const captureEl = event.currentTarget;
    let moved = false;
    let rafId: number | null = null;
    lastDragMovedRef.current = false;

    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      // Ignore if pointer capture isn't supported on synthetic events
    }

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!moved) {
        if (Math.hypot(ev.screenX - startX, ev.screenY - startY) < DRAG_THRESHOLD_PX) return;
        moved = true;
        lastDragMovedRef.current = true;
        setIsDragging(true);
        window.skydeskBar?.moveBar("start");
      }
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        window.skydeskBar?.moveBar("move");
      });
    };

    const finish = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      try {
        if (captureEl.hasPointerCapture(pointerId)) {
          captureEl.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore
      }
      if (moved) {
        moved = false;
        setIsDragging(false);
        window.skydeskBar?.moveBar("end");
      }
      if (dragCleanupRef.current === finish) {
        dragCleanupRef.current = null;
      }
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      finish();
    };

    dragCleanupRef.current = finish;
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
  }, []);

  const handleOrbDoubleClick = useCallback(() => {
    setTurnOffOpen(false);
    if (!isCollapsedRef.current) {
      if (status.micActive || isActive) return;
      setSettingsOpen(false);
      setIsCollapsed(true);
    } else {
      setIsCollapsed(false);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [status.micActive, isActive]);

  const handleToggleSettings = () => {
    setTurnOffOpen(false);
    if (showSettings) {
      handleCloseSettings();
    } else {
      setFeedback(null);
      setSettingsOpen(true);
    }
  };

  const handleProviderChange = async (event: ChangeEvent<HTMLSelectElement>) => {
    const nextProvider = event.target.value as ProviderId;
    setApiKeyInput("");
    setShowApiKey(false);
    setFeedback(null);
    setSettings((prev) => ({ ...prev, provider: nextProvider }));
    if (window.skydeskBar) {
      setSavingSettings(true);
      try {
        const updated = await window.skydeskBar.saveSettings({ provider: nextProvider });
        setSettings(updated);
      } catch (err) {
        setSettings(settings);
        setFeedback({
          kind: "error",
          text: err instanceof Error ? err.message : "Failed to save provider.",
        });
      } finally {
        setSavingSettings(false);
      }
    }
  };

  const handleSettingToggle = async (
    field: "teachMode" | "voiceResponses" | "hideFromCapture",
    checked: boolean,
  ) => {
    setFeedback(null);
    setSettings((prev) => ({ ...prev, [field]: checked }));
    if (window.skydeskBar) {
      setSavingSettings(true);
      try {
        const updated = await window.skydeskBar.saveSettings({ [field]: checked });
        setSettings(updated);
      } catch (err) {
        setSettings((prev) => ({ ...prev, [field]: !checked }));
        setFeedback({
          kind: "error",
          text: err instanceof Error ? err.message : "Failed to save preference.",
        });
      } finally {
        setSavingSettings(false);
      }
    }
  };

  const handleSaveOllamaField = async (field: "ollamaUrl" | "ollamaModel", value: string) => {
    const trimmed = value.trim();
    if (!trimmed || !window.skydeskBar) return;
    try {
      const updated = await window.skydeskBar.saveSettings({ [field]: trimmed });
      persistedOllamaRef.current = { url: updated.ollamaUrl, model: updated.ollamaModel };
      setSettings(updated);
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to update Ollama settings.",
      });
    }
  };

  const handleSaveApiKey = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = apiKeyInput.trim();
    if (!trimmed || savingKey || savingSettings) return;

    setSavingKey(true);
    setFeedback(null);

    try {
      if (window.skydeskBar) {
        const updated = await window.skydeskBar.setApiKey(secretProvider, trimmed);
        setCredit(null);
        setSettings(updated);
      } else {
        setSettings((prev) => ({
          ...prev,
          hasGeminiKey: secretProvider === "gemini" ? true : prev.hasGeminiKey,
          hasOpenaiKey: secretProvider === "openai" ? true : prev.hasOpenaiKey,
          hasOpenrouterKey: secretProvider === "openrouter" ? true : prev.hasOpenrouterKey,
        }));
      }
      setApiKeyInput("");
      setFeedback({
        kind: "ok",
        text: `${SECRET_PROVIDER_LABELS[secretProvider]} API key encrypted and saved via Windows DPAPI. Click "Test Key" to verify access.`,
      });
      if (
        status.mode === "error" &&
        /add (?:gemini|openai) api key/i.test(status.statusText) &&
        secretProviderForModel(settings.provider) === secretProvider
      ) {
        setStatus((prev) => ({ ...prev, mode: "idle", statusText: "Ready", reply: "" }));
      }
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to store API key.",
      });
    } finally {
      setSavingKey(false);
    }
  };

  const handleTestApiKey = async () => {
    if (testingKey) return;
    if (!window.skydeskBar) {
      setFeedback({ kind: "ok", text: "Preview mode: key verification runs inside desktop app." });
      return;
    }
    const candidate = apiKeyInput.trim();
    if (!candidate && !hasStoredSecret(settings, secretProvider)) {
      setFeedback({ kind: "error", text: "Paste or save an API key first." });
      return;
    }
    setTestingKey(true);
    setFeedback(null);
    try {
      const res = await window.skydeskBar.testApiKey(secretProvider, candidate || undefined);
      setFeedback({
        kind: res.ok ? "ok" : "error",
        text: res.message,
      });
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to test API key.",
      });
    } finally {
      setTestingKey(false);
    }
  };

  const handleSaveIdentity = async (nextNameRaw: string, nextWakeRaw: string) => {
    const cleanName = nextNameRaw.trim() || "SkyDesk";
    const cleanWake = nextWakeRaw.trim() || cleanName;
    setFeedback(null);
    if (!window.skydeskBar) {
      setSettings((prev) => ({ ...prev, assistantName: cleanName, wakeWord: cleanWake }));
      setStatus((prev) => ({ ...prev, assistantName: cleanName }));
      setFeedback({ kind: "ok", text: `Call name set to "${cleanName}".` });
      return;
    }
    setSavingSettings(true);
    try {
      const updated = await window.skydeskBar.saveSettings({
        assistantName: cleanName,
        wakeWord: cleanWake,
      });
      setSettings(updated);
      setNameDraft(updated.assistantName);
      setWakeDraft(updated.wakeWord);
      setFeedback({ kind: "ok", text: `Saved call name "${updated.assistantName}".` });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "Failed to save name." });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleVoiceModeChange = async (nextMode: VoiceMode) => {
    setFeedback(null);
    setSettings((prev) => ({
      ...prev,
      voiceMode: nextMode,
      alwaysOnMic: nextMode === "wake",
      wakeWordEnabled: nextMode === "wake",
    }));
    if (!window.skydeskBar) return;
    setSavingSettings(true);
    try {
      const updated = await window.skydeskBar.saveSettings({ voiceMode: nextMode });
      setSettings(updated);
      if (nextMode === "wake" && !status.micActive) {
        setFeedback({
          kind: "ok",
          text: `Wake mode enabled. Press the mic button once to arm standby for "Hi ${updated.wakeWord}".`,
        });
      }
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "Failed to update voice mode." });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleResetHotkey = async () => {
    setHotkeyError(null);
    setRecordingHotkey(false);
    if (!window.skydeskBar) {
      setSettings((prev) => ({ ...prev, hotkey: DEFAULT_HOTKEY }));
      return;
    }
    try {
      const updated = await window.skydeskBar.saveSettings({ hotkey: DEFAULT_HOTKEY });
      setSettings(updated);
      setFeedback({ kind: "ok", text: "Shortcut reset to Ctrl+Space." });
    } catch (err) {
      setHotkeyError(err instanceof Error ? err.message : "Failed to reset shortcut.");
    }
  };

  const handleProviderModelChange = async (provider: ProviderId, modelValue: string) => {
    const trimmed = modelValue.trim();
    if (!trimmed) return;
    setFeedback(null);
    setSettings((prev) => ({
      ...prev,
      model: provider === prev.provider ? trimmed : prev.model,
      providerModels: { ...prev.providerModels, [provider]: trimmed },
    }));
    if (!window.skydeskBar) return;
    try {
      const updated = await window.skydeskBar.saveSettings({
        model: trimmed,
        providerModels: { ...settings.providerModels, [provider]: trimmed },
      });
      setSettings(updated);
      setFeedback({ kind: "ok", text: `Model set to ${trimmed}.` });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "Failed to save model." });
    }
  };

  const handleCopyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === key ? null : prev));
      }, 1500);
    } catch {
      // Clipboard unavailable in restricted sandbox
    }
  };

  const handleClearHistory = async () => {
    if (window.skydeskBar) {
      try {
        const cleared = await window.skydeskBar.clearHistory();
        setHistory(cleared);
      } catch {
        setFeedback({ kind: "error", text: "Could not clear history." });
      }
    } else {
      setHistory([]);
    }
  };

  const handleTogglePlugin = async (pluginId: string, enabled: boolean) => {
    if (togglingPluginRef.current === pluginId) return;
    togglingPluginRef.current = pluginId;
    setTogglingPluginId(pluginId);
    setFeedback(null);

    // Optimistic UI update
    setPlugins((prev) =>
      prev.map((p) => (p.id === pluginId ? { ...p, enabled } : p)),
    );

    try {
      if (window.skydeskBar) {
        const updated = await window.skydeskBar.togglePlugin(pluginId, enabled);
        setPlugins(updated);
      } else {
        setPlugins((prev) =>
          prev.map((p) =>
            p.id === pluginId ? { ...p, enabled, connected: enabled && p.kind !== "mcp-stdio" } : p,
          ),
        );
      }
    } catch (err) {
      setPlugins((prev) =>
        prev.map((p) => (p.id === pluginId ? { ...p, enabled: !enabled } : p)),
      );
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to toggle plugin.",
      });
    } finally {
      togglingPluginRef.current = null;
      setTogglingPluginId(null);
    }
  };

  const showSendButton = showInput && inputValue.trim().length > 0;
  const hasCurrentSecret = hasStoredSecret(settings, secretProvider);
  const mappedCloudSecret = secretProviderForModel(settings.provider);

  const barClasses = [
    showCollapsed ? "is-collapsed" : "",
    collapsed ? "is-compact" : !showCollapsed && isWide ? "is-wide" : "",
    hasFullSheet ? "is-sheet" : "",
    showTurnOff ? "is-turnoff" : "",
    isDragging ? "is-dragging" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const orbClasses = [
    "orb-handle",
    showCollapsed ? "is-collapsed-orb" : "",
    isDragging ? "is-dragging" : "",
    isActive ? "is-active" : "",
    status.mode === "waiting_approval" ? "is-waiting" : "",
    status.mode === "error" ? "is-error" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const suppressPoliteStatus =
    showApproval ||
    (showInlineBanner && status.mode === "error") ||
    Boolean(approvalError) ||
    feedback?.kind === "error";

  const activeProviderModel =
    settings.providerModels?.[settings.provider] ?? settings.model ?? "";
  const modelPresets = MODEL_PRESETS[settings.provider] ?? [];
  const hotkeyParts = formatHotkeyParts(settings.hotkey);
  const tabOrder: SettingsTab[] = ["general", "models", "plugins", "history"];
  const handleTabKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    const idx = tabOrder.indexOf(settingsTab);
    let nextTab: SettingsTab | null = null;
    if (ev.key === "ArrowRight") nextTab = tabOrder[(idx + 1) % tabOrder.length];
    else if (ev.key === "ArrowLeft") nextTab = tabOrder[(idx - 1 + tabOrder.length) % tabOrder.length];
    else if (ev.key === "Home") nextTab = tabOrder[0];
    else if (ev.key === "End") nextTab = tabOrder[tabOrder.length - 1];
    if (!nextTab) return;
    ev.preventDefault();
    setSettingsTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };

  return (
    <div className={`bar-shell${showCollapsed ? " is-collapsed" : ""}`}>
      <main
        id="bar"
        ref={barRef}
        className={barClasses}
        data-mode={status.mode}
        aria-label={`${assistantDisplayName} command bar`}
        style={{ ["--skydesk-max-sheet-h" as string]: `${maxSheetHeightPx}px` }}
        onMouseEnter={() => { if (!collapsed) setIsHovered(true); }}
        onMouseLeave={() => setIsHovered(false)}
        onFocusCapture={(e) => {
          const target = e.target;
          if (
            target instanceof HTMLElement &&
            target !== document.body &&
            !target.closest('[role="alertdialog"]')
          ) {
            lastFocusedInBarRef.current = target;
          }
        }}
        onFocus={(event) => { if (!collapsed || event.target.matches(":focus-visible")) setIsFocused(true); }}
        onBlur={(e) => {
          const next = e.relatedTarget as Node | null;
          if (!next || !barRef.current?.contains(next)) {
            setIsFocused(false);
          }
        }}
      >
        <h1 className="sr-only">{assistantDisplayName} Assistant</h1>
        <video ref={screenVideoRef} className="sr-only" muted playsInline aria-hidden="true" />
        {showCollapsed ? (
          <button
            type="button"
            className={orbClasses}
            title={`Drag to move · Click to open ${assistantDisplayName}`}
            aria-label={`Drag to move ${assistantDisplayName} or click to expand`}
            onPointerDown={(e) => startWindowDrag(e, true)}
            onDoubleClick={handleOrbDoubleClick}
            onClick={(e) => {
              if (!lastDragMovedRef.current) setIsCollapsed(false);
              if (lastDragMovedRef.current) {
                e.preventDefault();
                lastDragMovedRef.current = false;
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setIsCollapsed(false);
                window.setTimeout(() => inputRef.current?.focus(), 0);
              }
            }}
          >
            <img src="./sky-orb.png" alt="" draggable={false} />
            {status.wakeListening && <span className="wake-dot" />}
          </button>
        ) : (
        <>
        <form
          className="command-row"
          inert={showApproval || undefined}
          onPointerDown={(e) => startWindowDrag(e, false)}
          onSubmit={(e) => void handleCommandSubmit(e)}
        >
          {collapsed && (
            <>
              <button type="button" className="voice-orb" aria-label="Expand voice controls"
                onMouseEnter={() => setIsHovered(true)}
                onClick={() => { setIsHovered(true); setCompact(false); }}>
                <img src="./sky-orb.png" alt="" />
              </button>
              <button type="button" className="compact-title" onClick={() => { setIsHovered(true); setCompact(false); }}>
                {status.mode === "working" ? "Working" : status.wakeListening && status.mode === "idle" ? "Standby" : "Listening"}
              </button>
            </>
          )}
          {!collapsed && (
          <button
            type="button"
            className={orbClasses}
            title={`Drag to move · Double-click for mini icon`}
            aria-label={`Drag to move ${assistantDisplayName} or double-click to collapse to mini icon`}
            onPointerDown={(e) => startWindowDrag(e, true)}
            onDoubleClick={handleOrbDoubleClick}
            onClick={(e) => {
              if (lastDragMovedRef.current) {
                e.preventDefault();
                lastDragMovedRef.current = false;
              }
            }}
          >
            <img src="./sky-orb.png" alt="" draggable={false} />
            {status.wakeListening && <span className="wake-dot" />}
          </button>
          )}
          <div className="command-center" hidden={collapsed}>
            {showInput && (
              <input
                ref={inputRef}
                type="text"
                className="command-input"
                dir="auto"
                autoComplete="off"
                spellCheck={false}
                aria-label={`Ask ${assistantDisplayName}`}
                placeholder={status.wakeListening && status.mode === "idle" ? `Say “Hi ${settings.wakeWord}”`
                  : status.micActive ? "Talk or type" : status.mode === "working" ? "Add instructions"
                  : showReply || replyText ? "Ask a follow-up" : "Control computer"}
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={handleInputKeyDown}
              />
            )}

            {!collapsed && (status.mode === "working" || status.micActive) && !showApproval && (
              <span className="activity-caption" title={status.statusText}>
                {status.mode === "working" ? status.statusText :
                  status.transcript || (status.screenSharing ? "Listening · Screen shared" : status.statusText)}
              </span>
            )}
            {showApproval && (
              <div className="working-slot">
                <span className="status-dot" aria-hidden="true" />
                <span className="status-text-inline" dir="auto">
                  {status.statusText || "Waiting for approval…"}
                </span>
              </div>
            )}
          </div>

          <div className="command-actions">
            <button
              type="button"
              className="icon-btn icon-btn-gear"
              title="History"
              aria-label="Open conversation history"
              onClick={() => {
                setSettingsTab("history");
                setSettingsOpen(true);
                setFeedback(null);
              }}
            >
              <History size={14} strokeWidth={2} aria-hidden="true" />
            </button>

            <button
              ref={gearBtnRef}
              type="button"
              className="icon-btn icon-btn-gear"
              title="Settings & Plugins"
              aria-label="Settings and plugins"
              aria-expanded={showSettings}
              aria-controls={settingsPanelId}
              onClick={handleToggleSettings}
            >
              <Settings size={15} strokeWidth={2} aria-hidden="true" />
            </button>

            {showSendButton && (
              <button
                type="submit"
                className="icon-btn primary-action is-send"
                title="Send command"
                aria-label="Send command"
              >
                <ArrowUp size={15} strokeWidth={2.5} aria-hidden="true" />
              </button>
            )}
            {!collapsed && (!showSendButton || status.micActive) && (
              <button
                type="button"
                className={`icon-btn primary-action is-mic ${status.micActive ? "is-active" : ""}`}
                title={status.micActive ? "Stop microphone" : "Start voice"}
                aria-label={status.micActive ? "Stop microphone" : "Start voice"}
                aria-pressed={status.micActive}
                onClick={(e) => {
                  if (e.detail) e.currentTarget.blur();
                  void handleToggleMic();
                }}
              >
                {status.micActive
                  ? <canvas ref={waveCanvasRef} className="wave-canvas" aria-hidden="true" />
                  : <Mic size={21} strokeWidth={2.1} aria-hidden="true" />}
              </button>
            )}

            {(isActive || status.micActive) ? (
              <button
                type="button"
                className="icon-btn stop-btn"
                title="Stop"
                aria-label="Stop"
                onClick={() => void handleStop()}
              >
                <Square size={12} fill="currentColor" strokeWidth={0} aria-hidden="true" />
              </button>
            ) : (
              <button
                ref={powerBtnRef}
                type="button"
                className={`icon-btn icon-btn-gear power-btn${showTurnOff ? " is-open" : ""}`}
                title="Turn off or hide SkyDesk"
                aria-label="Turn off or hide SkyDesk"
                aria-expanded={showTurnOff}
                onClick={() => {
                  setSettingsOpen(false);
                  setTurnOffOpen((prev) => !prev);
                }}
              >
                <X size={16} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
          </div>
          {status.mode === "working" && (
            <progress className="task-progress" aria-label={status.statusText || "Working"} />
          )}
        </form>

        {showCaption && <div className="spoken-note" role="status" dir="auto">{caption}</div>}

        {showTurnOff && (
          <section className="sheet-drawer turnoff-popover" aria-label="Turn off SkyDesk">
            <div className="turnoff-actions">
              <button
                type="button"
                className="turnoff-btn"
                onClick={() => void handleHideToTray()}
              >
                <EyeOff size={14} strokeWidth={2} aria-hidden="true" />
                <span className="turnoff-copy">
                  <span className="turnoff-title">Hide to Tray</span>
                  <span className="turnoff-sub">Keeps shortcut active</span>
                </span>
              </button>
              <button
                type="button"
                className="turnoff-btn is-danger"
                onClick={() => void handleQuitApp()}
              >
                <Power size={14} strokeWidth={2} aria-hidden="true" />
                <span className="turnoff-copy">
                  <span className="turnoff-title">Quit SkyDesk</span>
                  <span className="turnoff-sub">Exit completely</span>
                </span>
              </button>
            </div>
          </section>
        )}

        {showInlineBanner && (
          <div
            className={`inline-banner ${status.mode === "error" ? "is-error" : "is-paused"}`}
            role={status.mode === "error" ? "alert" : undefined}
            inert={showApproval || undefined}
          >
            <span className="inline-banner-text" dir="auto">{status.statusText}</span>
            <button
              type="button"
              className="btn-copy-inline inline-banner-copy"
              title="Copy message"
              aria-label="Copy message"
              onClick={() => void handleCopyText(status.statusText, "inline-banner")}
            >
              {copiedId === "inline-banner" ? <Check size={13} /> : <Copy size={13} />}
            </button>
          </div>
        )}

        {showApproval && approval && (
          <section
            className="sheet-drawer approval-card"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={approvalTitleId}
            aria-describedby={approvalDescId}
            onKeyDown={(e) => {
              if (e.key !== "Tab") return;
              const cancelEl = cancelBtnRef.current;
              const allowEl = allowBtnRef.current;
              if (!cancelEl || !allowEl) return;
              if (e.shiftKey && document.activeElement === cancelEl) {
                e.preventDefault();
                allowEl.focus();
              } else if (!e.shiftKey && document.activeElement === allowEl) {
                e.preventDefault();
                cancelEl.focus();
              }
            }}
          >
            <div className="approval-top">
              <span className="approval-badge">
                {APPROVAL_KIND_LABELS[approval.kind] ?? "Confirmation required"}
              </span>
              {typeof approval.x === "number" && typeof approval.y === "number" && (
                <span className="approval-coords">
                  ({Math.round(approval.x)}, {Math.round(approval.y)})
                </span>
              )}
            </div>

            <h2 id={approvalTitleId} className="sheet-title" dir="auto">
              {approval.title}
            </h2>

            <p id={approvalDescId} className="approval-desc" dir="auto">
              {approval.reason}
              {approval.summary ? (
                <span className="approval-summary">{approval.summary}</span>
              ) : null}
            </p>

            {isSafePreviewImageUrl(approval.previewDataUrl) && (
              <div className="approval-preview">
                <img src={approval.previewDataUrl} alt="Target action preview" />
              </div>
            )}

            {approvalError && (
              <p className="feedback-msg is-error" role="alert">
                {approvalError}
              </p>
            )}

            <div className="approval-actions">
              <button
                ref={cancelBtnRef}
                type="button"
                className="btn btn-secondary"
                disabled={approvalBusyId === approval.id}
                onClick={() => void handleApprovalReply(approval.id, false)}
              >
                Cancel
              </button>
              <button
                ref={allowBtnRef}
                type="button"
                className="btn btn-primary"
                disabled={approvalBusyId === approval.id}
                onClick={() => void handleApprovalReply(approval.id, true)}
              >
                Allow
              </button>
            </div>
          </section>
        )}

        {showReply && (
          <section className="sheet-drawer" aria-label="AI reply">
            <div
              className="sheet-header is-draggable"
              onPointerDown={(e) => startWindowDrag(e, false)}
            >
              <h2 className="sheet-title">{assistantDisplayName}</h2>
              <div className="drawer-header-actions">
                <button
                  type="button"
                  className="icon-btn icon-btn-subtle"
                  title="Copy reply"
                  aria-label="Copy reply"
                  onClick={() => void handleCopyText(replyText, "live-reply")}
                >
                  {copiedId === "live-reply" ? (
                    <Check size={14} strokeWidth={2.2} aria-hidden="true" />
                  ) : (
                    <Copy size={14} strokeWidth={2} aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  className="icon-btn icon-btn-subtle"
                  title="Dismiss reply"
                  aria-label="Dismiss reply"
                  onClick={() => {
                    setDismissedReply(status.reply);
                    inputRef.current?.focus();
                  }}
                >
                  <X size={15} strokeWidth={2.1} aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="reply-body" dir="auto">
              {replyNodes}
            </div>
          </section>
        )}

        {showSettings && (
          <section
            id={settingsPanelId}
            className="sheet-drawer"
            aria-labelledby={settingsHeadingId}
          >
            <div
              className="sheet-header is-draggable"
              onPointerDown={(e) => startWindowDrag(e, false)}
            >
              <h2
                id={settingsHeadingId}
                ref={settingsHeadingRef}
                tabIndex={-1}
                className="sheet-title"
              >
                {setupOpen && settingsTab === "models" ? "Welcome to SkyDesk" : "Settings"}
              </h2>
              <button
                type="button"
                className="icon-btn icon-btn-subtle"
                title="Close settings"
                aria-label="Close settings"
                onClick={handleCloseSettings}
              >
                <X size={15} strokeWidth={2.1} aria-hidden="true" />
              </button>
            </div>

            <div
              className="drawer-tablist"
              role="tablist"
              aria-label="Settings sections"
              onKeyDown={handleTabKeyDown}
            >
              {(["general", "models", "plugins", "history"] as SettingsTab[]).map((tab) => (
                <button
                  key={tab}
                  ref={(el) => {
                    tabRefs.current[tab] = el;
                  }}
                  id={`${settingsPanelId}-tab-${tab}`}
                  type="button"
                  role="tab"
                  tabIndex={settingsTab === tab ? 0 : -1}
                  aria-selected={settingsTab === tab}
                  aria-controls={`${settingsPanelId}-panel-${tab}`}
                  className="drawer-tab"
                  onClick={() => {
                    setFeedback(null);
                    setSettingsTab(tab);
                  }}
                >
                  {tab === "general"
                    ? "General"
                    : tab === "models"
                      ? "Models"
                      : tab === "plugins"
                        ? "Plugins"
                        : (
                          <>
                            History
                            {history.length > 0 && <span className="tab-count-pill">{history.length}</span>}
                          </>
                        )}
                </button>
              ))}
            </div>

            {settingsTab === "general" && (
              <div
                id={`${settingsPanelId}-panel-general`}
                role="tabpanel"
                aria-labelledby={`${settingsPanelId}-tab-general`}
                className="settings-form"
              >
                <div className="preference-row">
                  <label className="field-label" htmlFor="action-speed">Action speed</label>
                  <select className="ui-select" id="action-speed" value={settings.actionSpeed ?? "balanced"}
                    disabled={savingSettings}
                    onChange={(e) => void savePreference({ actionSpeed: e.target.value as AppSettings["actionSpeed"] })}>
                    <option value="deliberate">Deliberate</option>
                    <option value="balanced">Balanced</option>
                    <option value="fast">Fast</option>
                  </select>
                </div>
                <details className="instructions">
                  <summary className="field-label">Custom instructions</summary>
                  <textarea className="ui-input" rows={3} aria-label="Custom instructions"
                    placeholder="For example, use Outlook for email." value={instructions}
                    maxLength={1500} onChange={(event) => setInstructions(event.target.value)} />
                  <div className="preference-row">
                    <span className="field-hint">Shared with your model. Leave out secrets.</span>
                    <button type="button" className="btn btn-primary btn-xs"
                      disabled={savingSettings || instructions === (settings.customInstructions ?? "")}
                      onClick={() => void savePreference({ customInstructions: instructions })}>Save</button>
                  </div>
                </details>
                <form
                  className="field-group"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSaveIdentity(nameDraft, wakeDraft);
                  }}
                >
                  <label htmlFor={`${settingsPanelId}-call-name`} className="field-label">
                    Call / Wake Name
                  </label>
                  <span className="field-hint">
                    Say &ldquo;Hi {wakeDraft.trim() || "SkyDesk"}&rdquo; in wake mode — app stays SkyDesk.
                  </span>
                  <div className="key-row">
                    <input
                      id={`${settingsPanelId}-call-name`}
                      type="text"
                      maxLength={32}
                      className="ui-input"
                      value={nameDraft}
                      placeholder="SkyDesk"
                      onChange={(e) => {
                        setNameDraft(e.target.value);
                        if (wakeDraft === settings.assistantName) {
                          setWakeDraft(e.target.value);
                        }
                      }}
                    />
                    <button type="submit" className="btn btn-primary" disabled={savingSettings}>
                      Save
                    </button>
                  </div>
                </form>

                <div className="field-group">
                  <span className="field-label">Voice Activation</span>
                  <div className="mode-choice-grid">
                    <button
                      type="button"
                      className="mode-choice"
                      aria-pressed={settings.voiceMode !== "wake"}
                      onClick={() => void handleVoiceModeChange("shortcut")}
                    >
                      <span className="mode-choice-title">Shortcut Only</span>
                      <span className="mode-choice-sub">Mic stays off until pressed (private)</span>
                    </button>
                    <button
                      type="button"
                      className="mode-choice"
                      aria-pressed={settings.voiceMode === "wake"}
                      onClick={() => void handleVoiceModeChange("wake")}
                    >
                      <span className="mode-choice-title">Always-On Wake</span>
                      <span className="mode-choice-sub">Say &ldquo;Hi {settings.wakeWord}&rdquo;</span>
                    </button>
                  </div>
                  {settings.voiceMode === "wake" && (
                    <div className="note-box">
                      Wake mode uses cloud transcript gating (Gemini Live / OpenAI Realtime). Room audio streams to your chosen provider while standby is armed. Switch to Shortcut Only anytime for zero background streaming.
                    </div>
                  )}
                </div>

                <div className="field-group">
                  <span className="field-label">Global Toggle Shortcut</span>
                  <div className={`hotkey-row${recordingHotkey ? " is-recording" : ""}`}>
                    <div className="hotkey-keys" aria-live="polite">
                      {recordingHotkey ? (
                        <span className="field-hint">Press new shortcut (e.g. Ctrl+Alt+S)…</span>
                      ) : (
                        hotkeyParts.map((part, idx) => (
                          <span key={`${part}-${idx}`} className="hotkey-key-segment">
                            {idx > 0 && <span className="hotkey-plus">+</span>}
                            <kbd className="hotkey-keycap">{part}</kbd>
                          </span>
                        ))
                      )}
                    </div>
                    <div className="hotkey-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => {
                          setHotkeyError(null);
                          setRecordingHotkey((prev) => !prev);
                        }}
                      >
                        {recordingHotkey ? "Cancel" : "Record"}
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn-subtle icon-btn-compact"
                        title="Reset shortcut to Ctrl+Space"
                        aria-label="Reset shortcut to Ctrl+Space"
                        onClick={() => void handleResetHotkey()}
                      >
                        <RotateCcw size={13} strokeWidth={2} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  {hotkeyError && (
                    <p className="feedback-msg is-error" role="alert">
                      {hotkeyError}
                    </p>
                  )}
                </div>

                <div className="check-list">
                  <label className="check-row" htmlFor={teachModeId} style={{ cursor: "pointer" }}>
                    <input
                      id={teachModeId}
                      name="teachMode"
                      type="checkbox"
                      className="ui-checkbox"
                      aria-describedby={teachModeHintId}
                      checked={settings.teachMode}
                      onChange={(e) => void handleSettingToggle("teachMode", e.target.checked)}
                    />
                    <span className="check-copy">
                      <span className="check-label">Teach Mode</span>
                      <span id={teachModeHintId} className="check-hint">
                        Show virtual pointer, halos, and step annotations
                      </span>
                    </span>
                  </label>

                  <label className="check-row" htmlFor={voiceResponsesId} style={{ cursor: "pointer" }}>
                    <input
                      id={voiceResponsesId}
                      name="voiceResponses"
                      type="checkbox"
                      className="ui-checkbox"
                      aria-describedby={voiceResponsesHintId}
                      checked={settings.voiceResponses}
                      onChange={(e) =>
                        void handleSettingToggle("voiceResponses", e.target.checked)
                      }
                    />
                    <span className="check-copy">
                      <span className="check-label">Voice Responses</span>
                      <span id={voiceResponsesHintId} className="check-hint">
                        Play spoken 24 kHz audio replies when active
                      </span>
                    </span>
                  </label>

                  <label className="check-row" htmlFor={hideFromCaptureId} style={{ cursor: "pointer" }}>
                    <input
                      id={hideFromCaptureId}
                      name="hideFromCapture"
                      type="checkbox"
                      className="ui-checkbox"
                      aria-describedby={hideFromCaptureHintId}
                      checked={Boolean(settings.hideFromCapture)}
                      onChange={(e) =>
                        void handleSettingToggle("hideFromCapture", e.target.checked)
                      }
                    />
                    <span className="check-copy">
                      <span className="check-label">Hide from Screenshots</span>
                      <span id={hideFromCaptureHintId} className="check-hint">
                        Off by default so Snipping Tool &amp; Win+Shift+S can capture SkyDesk
                      </span>
                    </span>
                  </label>
                </div>

                <div className="field-group window-power-card">
                  <span className="field-label">Window &amp; Power</span>
                  <span className="field-hint">
                    Drag the orb or header to move · Double-click orb to collapse to a mini icon.
                  </span>
                  <div className="power-row">
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => void handleResetPosition()}
                    >
                      <RotateCcw size={12} strokeWidth={2} aria-hidden="true" />
                      <span>Reset Position</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => void handleHideToTray()}
                    >
                      <EyeOff size={12} strokeWidth={2} aria-hidden="true" />
                      <span>Hide to Tray</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger-ghost btn-xs"
                      onClick={() => void handleQuitApp()}
                    >
                      <Power size={12} strokeWidth={2} aria-hidden="true" />
                      <span>Quit</span>
                    </button>
                  </div>
                </div>

                {feedback && (
                  <div
                    className={`feedback-msg is-${feedback.kind}${feedback.kind === "error" ? " feedback-with-copy" : ""}`}
                    role={feedback.kind === "error" ? "alert" : "status"}
                  >
                    <span>{feedback.text}</span>
                    {feedback.kind === "error" && (
                      <button
                        type="button"
                        className="btn-copy-inline"
                        title="Copy error"
                        aria-label="Copy error"
                        onClick={() => void handleCopyText(feedback.text, "general-feedback")}
                      >
                        {copiedId === "general-feedback" ? <Check size={12} /> : <Copy size={12} />}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {settingsTab === "models" && (
              <div
                id={`${settingsPanelId}-panel-models`}
                role="tabpanel"
                aria-labelledby={`${settingsPanelId}-tab-models`}
                className="settings-form"
              >
                {setupOpen && (
                  <section className="usage-panel setup-intro" aria-label="Set up SkyDesk">
                    <strong>{mappedCloudSecret ? "Connect your own account" : "Use SkyDesk locally"}</strong>
                    <span className="field-hint">
                      {mappedCloudSecret
                        ? "Choose a provider and save your own API key. Usage is billed to your account. Choose Offline to use local commands without a key."
                        : settings.provider === "ollama"
                          ? "Connect to your local Ollama server below. No cloud API key is needed."
                          : "Use typed commands and Windows screen controls without a key. Live voice needs Gemini or OpenAI."}
                    </span>
                    {(!mappedCloudSecret || hasStoredSecret(settings, mappedCloudSecret)) && (
                      <button type="button" className="btn btn-primary setup-done" disabled={savingSettings}
                        onClick={handleCloseSettings}>Continue to SkyDesk</button>
                    )}
                  </section>
                )}
                <div className="field-group">
                  <label htmlFor={providerId} className="field-label">
                    AI Backend
                  </label>
                  <select
                    id={providerId}
                    name="provider"
                    className="ui-select"
                    value={settings.provider}
                    disabled={savingSettings || savingKey || testingKey}
                    onChange={(e) => void handleProviderChange(e)}
                  >
                    {PROVIDER_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {!setupOpen && modelPresets.length > 0 && (
                  <div className="field-group">
                    <label htmlFor={`${settingsPanelId}-model`} className="field-label">
                      Model
                    </label>
                    <select
                      id={`${settingsPanelId}-model`}
                      className="ui-select"
                      value={
                        modelPresets.some((m) => m.value === activeProviderModel)
                          ? activeProviderModel
                          : modelPresets[0].value
                      }
                      onChange={(e) =>
                        void handleProviderModelChange(settings.provider, e.target.value)
                      }
                    >
                      {modelPresets.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {!setupOpen && mappedCloudSecret && (
                  <section className="usage-panel" aria-label="Provider usage and credit">
                    <div className="preference-row">
                      <strong>Usage &amp; credit</strong>
                      <button type="button" className="btn btn-xs btn-secondary" disabled={creditBusy}
                        onClick={() => void handleBilling("open")}>Open billing ↗</button>
                    </div>
                    <span className="field-hint">
                      {status.usage?.provider === settings.provider
                        ? `Latest usage report · ${status.usage.tokens.toLocaleString()} tokens`
                        : "No token usage reported yet."}
                    </span>
                    {settings.provider === "openrouter-live" ? (
                      <div className="preference-row">
                        <span className="field-hint" aria-live="polite">
                          {credit?.remaining !== undefined && credit.spent !== undefined
                            ? `${credit.scope === "key" ? "Key limit" : "Account"} · USD ${credit.remaining.toFixed(2)} left · ${credit.spent.toFixed(2)} used`
                            : credit?.message ?? "Check available OpenRouter credit."}
                        </span>
                        <button type="button" className="btn btn-xs btn-secondary" disabled={creditBusy || !settings.hasOpenrouterKey}
                          onClick={() => void handleBilling("refresh")}>{creditBusy ? "Checking…" : "Refresh"}</button>
                      </div>
                    ) : <span className="field-hint">See billing for remaining credit.</span>}
                  </section>
                )}

                {settings.provider === "ollama" && (
                  <form
                    className="settings-form"
                    noValidate
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSaveOllamaField("ollamaUrl", settings.ollamaUrl);
                      void handleSaveOllamaField("ollamaModel", settings.ollamaModel);
                    }}
                  >
                    <div className="field-group">
                      <label htmlFor={ollamaUrlId} className="field-label">
                        Ollama URL
                      </label>
                      <input
                        id={ollamaUrlId}
                        name="ollamaUrl"
                        type="url"
                        className="ui-input ui-input-mono"
                        autoComplete="off"
                        spellCheck={false}
                        value={settings.ollamaUrl}
                        onChange={(e) =>
                          setSettings((prev) => ({ ...prev, ollamaUrl: e.target.value }))
                        }
                        onBlur={(e) => void handleSaveOllamaField("ollamaUrl", e.target.value)}
                      />
                    </div>
                    <div className="field-group">
                      <label htmlFor={ollamaModelId} className="field-label">
                        Ollama Vision Model
                      </label>
                      <input
                        id={ollamaModelId}
                        name="ollamaModel"
                        type="text"
                        className="ui-input ui-input-mono"
                        autoComplete="off"
                        spellCheck={false}
                        value={settings.ollamaModel}
                        onChange={(e) =>
                          setSettings((prev) => ({ ...prev, ollamaModel: e.target.value }))
                        }
                        onBlur={(e) => void handleSaveOllamaField("ollamaModel", e.target.value)}
                      />
                    </div>
                  </form>
                )}

                {(!setupOpen || mappedCloudSecret) && <form
                  className="settings-form"
                  noValidate
                  onSubmit={(e) => void handleSaveApiKey(e)}
                >
                  {!mappedCloudSecret && (
                    <div className="field-group">
                      <label htmlFor={secretSlotId} className="field-label">
                        API Key Vault Slot
                      </label>
                      <select
                        id={secretSlotId}
                        name="secretProvider"
                        className="ui-select"
                        value={secretProvider}
                        onChange={(e) => {
                          setFeedback(null);
                          setSecretProvider(e.target.value as SecretProvider);
                        }}
                      >
                        <option value="gemini">Gemini</option>
                        <option value="openai">OpenAI</option>
                        <option value="openrouter">OpenRouter</option>
                      </select>
                    </div>
                  )}

                  <div className="field-group">
                    <div className="field-label-row">
                      <label htmlFor={apiKeyId} className="field-label">
                        {SECRET_PROVIDER_LABELS[secretProvider]} API Key
                      </label>
                      <span className={`vault-badge ${hasCurrentSecret ? "" : "is-missing"}`}>
                        {hasCurrentSecret ? "DPAPI Saved" : "Not set"}
                      </span>
                    </div>
                    <span id={apiKeyHintId} className="field-hint">
                      Encrypted locally with Windows DPAPI. Never stored in plaintext.
                    </span>
                    <div className="key-row">
                      <input
                        id={apiKeyId}
                        name="apiKey"
                        type={showApiKey ? "text" : "password"}
                        className="ui-input ui-input-mono"
                        autoComplete="off"
                        spellCheck={false}
                        aria-describedby={apiKeyHintId}
                        placeholder={
                          hasCurrentSecret ? "Saved — enter new key to update…" : "Paste API key…"
                        }
                        value={apiKeyInput}
                        onChange={(e) => setApiKeyInput(e.target.value)}
                      />
                      <button
                        type="button"
                        className="icon-btn icon-btn-subtle"
                        aria-label={showApiKey ? "Hide API key" : "Show API key"}
                        onClick={() => setShowApiKey((v) => !v)}
                      >
                        {showApiKey ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                      <button
                        type="submit"
                        className="btn btn-primary"
                        disabled={savingSettings || savingKey || apiKeyInput.trim().length === 0}
                      >
                        {savingKey ? "Saving…" : "Save"}
                      </button>
                    </div>
                    <div className="key-actions-row">
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        disabled={testingKey || (!hasCurrentSecret && apiKeyInput.trim().length === 0)}
                        onClick={() => void handleTestApiKey()}
                      >
                        {testingKey ? "Testing…" : "Test Key"}
                      </button>
                      <span className="field-hint">
                        Checks key validity and live model access.
                      </span>
                    </div>
                  </div>
                </form>}

                {feedback && (
                  <div className={`feedback-msg is-${feedback.kind} feedback-with-copy`} role={feedback.kind === "error" ? "alert" : "status"}>
                    <span>{feedback.text}</span>
                    {feedback.kind === "error" && (
                      <button
                        type="button"
                        className="btn-copy-inline"
                        title="Copy error"
                        aria-label="Copy error"
                        onClick={() => void handleCopyText(feedback.text, "models-feedback")}
                      >
                        {copiedId === "models-feedback" ? <Check size={12} /> : <Copy size={12} />}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {settingsTab === "plugins" && (
              <div
                id={`${settingsPanelId}-panel-plugins`}
                role="tabpanel"
                aria-labelledby={`${settingsPanelId}-tab-plugins`}
                className="settings-form"
              >
                <ul className="plugins-list" role="list" aria-label="Installed plugins and MCP tools">
                  {plugins.map((plugin) => {
                    const labelId = `${settingsPanelId}-plugin-${plugin.id}`;
                    const dotClass = plugin.error
                      ? "plugin-dot is-error"
                      : plugin.enabled && plugin.connected
                        ? "plugin-dot is-connected"
                        : "plugin-dot";
                    const toolsBase =
                      plugin.tools.length > 0
                        ? plugin.tools.slice(0, 4).join(", ") +
                          (plugin.tools.length > 4 ? ` +${plugin.tools.length - 4}` : "")
                        : "";
                    const toolsSummary = !plugin.enabled
                      ? "Disabled"
                      : plugin.connected
                        ? toolsBase || "Connected"
                        : toolsBase
                          ? `Disconnected · ${toolsBase}`
                          : "Disconnected";

                    return (
                      <li key={plugin.id} className="plugin-item">
                        <div className="plugin-meta">
                          <div className="plugin-name-row">
                            <span className={dotClass} aria-hidden="true" />
                            <span id={labelId} className="plugin-name" title={plugin.name}>
                              {plugin.name}
                            </span>
                            <span className="plugin-kind">{plugin.kind}</span>
                          </div>
                          <span className="plugin-tools" title={plugin.tools.join(", ") || toolsSummary}>
                            {toolsSummary}
                          </span>
                          {plugin.error && (
                            <span className="plugin-error" role="alert">
                              {plugin.error}
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          role="switch"
                          aria-checked={plugin.enabled}
                          aria-labelledby={labelId}
                          className="switch-btn"
                          disabled={togglingPluginId === plugin.id}
                          onClick={() => void handleTogglePlugin(plugin.id, !plugin.enabled)}
                        >
                          <span className="switch-track" aria-hidden="true">
                            <span className="switch-thumb" />
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>

                {feedback && (
                  <p
                    className={`feedback-msg is-${feedback.kind}`}
                    role={feedback.kind === "error" ? "alert" : "status"}
                  >
                    {feedback.text}
                  </p>
                )}
              </div>
            )}

            {settingsTab === "history" && (
              <div
                id={`${settingsPanelId}-panel-history`}
                role="tabpanel"
                aria-labelledby={`${settingsPanelId}-tab-history`}
                className="settings-form"
              >
                <div className="history-toolbar">
                  <span className="field-hint">
                    {history.length === 0
                      ? "Secrets are redacted automatically."
                      : `${history.length} recent turns (redacted)`}
                  </span>
                  {history.length > 0 && (
                    <div className="hotkey-actions">
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() =>
                          void handleCopyText(
                            history
                              .map((h) => `[${formatHistoryTime(h.timestamp)}] ${h.role === "user" ? "You" : assistantDisplayName}: ${h.text}`)
                              .join("\n"),
                            "all-history",
                          )
                        }
                      >
                        {copiedId === "all-history" ? "Copied" : "Copy All"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => void handleClearHistory()}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                        Clear
                      </button>
                    </div>
                  )}
                </div>

                {history.length === 0 ? (
                  <div>
                    <p className="field-hint" style={{ margin: 0 }}>
                      No conversations yet. Try a quick command:
                    </p>
                    <div className="starter-chips">
                      {STARTER_CHIPS.map((chip) => (
                        <button
                          key={chip}
                          type="button"
                          className="starter-chip"
                          onClick={() => void runTextCommand(chip)}
                        >
                          {chip}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="history-list">
                    {history.map((entry) => (
                      <article
                        key={entry.id}
                        className={`history-item ${entry.role === "user" ? "is-user" : "is-assistant"}`}
                      >
                        <div className="history-meta">
                          <span>
                            {entry.role === "user" ? "You" : assistantDisplayName} ·{" "}
                            {formatHistoryTime(entry.timestamp)}
                          </span>
                          <button
                            type="button"
                            className="btn-copy-inline"
                            aria-label="Copy message"
                            onClick={() => void handleCopyText(entry.text, entry.id)}
                          >
                            {copiedId === entry.id ? <Check size={12} /> : <Copy size={12} />}
                          </button>
                        </div>
                        <div className="history-text" dir="auto">
                          {entry.text}
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}
        </>
        )}
      </main>

      <div className="sr-only" role="status" aria-live="polite">
        {suppressPoliteStatus ? "" : liveStatusText}
      </div>
    </div>
  );
}
