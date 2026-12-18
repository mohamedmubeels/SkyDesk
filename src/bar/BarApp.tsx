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
import type {
  AppSettings,
  ApprovalRequest,
  BarMode,
  BarStatusPayload,
  PluginStatus,
  ProviderId,
} from "../../electron/shared/types";
import { WaveRenderer, computeRmsLoudness } from "./wave";
import "./bar.css";

type SecretProvider = "gemini" | "openai" | "openrouter";

const SHELL_PAD = 12; // Matches 6px outer padding on .bar-shell
const COMPACT_WIDTH = 256;
const WIDE_WIDTH = 360;
const SHEET_WIDTH = 400;
const SHRINK_DELAY_MS = 360;

const INITIAL_STATUS: BarStatusPayload = {
  mode: "idle",
  transcript: "",
  reply: "",
  statusText: "Ready",
  micActive: false,
  screenSharing: false,
  approval: null,
};

const PREVIEW_SETTINGS: AppSettings = {
  provider: "gemini-live",
  model: "gemini-3.8-live",
  ollamaUrl: "http://127.0.0.1:11434",
  ollamaModel: "qwen2.5vl",
  hotkey: "CommandOrControl+Space",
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
};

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

function downsampleInt16(
  input: Int16Array,
  sourceRate: number,
  targetRate = 16000,
  state?: { prevSample: number | null; phase: number },
): Int16Array {
  if (sourceRate <= 0 || Math.abs(sourceRate - targetRate) < 1) {
    return input;
  }
  if (input.length === 0) return input;
  const ratio = sourceRate / targetRate;
  const prev = state?.prevSample ?? input[0];
  let phase = state?.phase ?? 0;

  const outSamples: number[] = [];
  while (phase < input.length - 1e-6) {
    const idx = Math.floor(phase);
    const frac = phase - idx;
    const s0 = idx === 0 ? prev : input[idx - 1];
    const s1 = input[Math.min(input.length - 1, idx)];
    const val = s0 + (s1 - s0) * frac;
    outSamples.push(Math.max(-32768, Math.min(32767, Math.round(val))));
    phase += ratio;
  }
  if (state) {
    state.prevSample = input[input.length - 1];
    state.phase = Math.max(0, phase - input.length);
  }
  return Int16Array.from(outSamples);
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

  const [inputValue, setInputValue] = useState("");
  const [isHovered, setIsHovered] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dismissedReply, setDismissedReply] = useState<string | null>(null);

  const [secretProvider, setSecretProvider] = useState<SecretProvider>("gemini");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savingKey, setSavingKey] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [togglingPluginId, setTogglingPluginId] = useState<string | null>(null);
  const [approvalBusyId, setApprovalBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const barRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const gearBtnRef = useRef<HTMLButtonElement | null>(null);
  const settingsHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const allowBtnRef = useRef<HTMLButtonElement | null>(null);
  const prevFocusBeforeApprovalRef = useRef<HTMLElement | null>(null);
  const lastFocusedInBarRef = useRef<HTMLElement | null>(null);
  const focusTimerRef = useRef<number | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const waveRendererRef = useRef<WaveRenderer | null>(null);

  // Window resize bookkeeping
  const wantedWidthRef = useRef<number>(COMPACT_WIDTH);
  const lastSentSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const shrinkTimerRef = useRef<number | null>(null);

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
  const pluginsHeadingId = useId();
  const approvalTitleId = useId();
  const approvalDescId = useId();

  const approval = status.approval;
  const showApproval = approval !== null;
  const showSettings = settingsOpen && !showApproval;
  const replyText = status.reply.trim();
  const showReply = !showApproval && !showSettings && replyText.length > 0 && dismissedReply !== status.reply;
  const hasSheet = showApproval || showSettings || showReply;

  const isActive =
    status.mode === "listening" ||
    status.mode === "working" ||
    status.mode === "waiting_approval";

  const showInput =
    status.mode === "idle" ||
    status.mode === "done" ||
    status.mode === "error" ||
    status.mode === "paused";

  const showInlineBanner =
    !hasSheet &&
    (status.mode === "error" || status.mode === "paused") &&
    status.statusText.trim().length > 0;

  const isWide =
    !hasSheet &&
    (isHovered ||
      isFocused ||
      inputValue.trim().length > 0 ||
      (status.mode === "listening" && status.transcript.trim().length > 0) ||
      status.mode === "working" ||
      status.mode === "waiting_approval" ||
      status.mode === "paused" ||
      status.mode === "error");

  const targetBarWidth = hasSheet ? SHEET_WIDTH : isWide ? WIDE_WIDTH : COMPACT_WIDTH;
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
    () => Math.max(220, Math.min(460, availHeightPx - 110)),
    [availHeightPx],
  );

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

  // Sync secret provider slot when provider setting is cloud-backed
  useEffect(() => {
    const mapped = secretProviderForModel(settings.provider);
    if (mapped) {
      setSecretProvider(mapped);
    }
  }, [settings.provider]);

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

  const playPcm24kChunk = useCallback((pcmBase64: string) => {
    const samples = base64ToInt16(pcmBase64);
    if (!samples || samples.length === 0) return;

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
      if (activePlaybackNodesRef.current.size >= 16) {
        for (const node of activePlaybackNodesRef.current) {
          try {
            node.stop();
            node.disconnect();
          } catch {
            // Ignore
          }
        }
        activePlaybackNodesRef.current.clear();
        nextPlayTimeRef.current = 0;
      }
    }

    const buffer = ctx.createBuffer(1, samples.length, 24000);
    const channelData = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i];
      channelData[i] = s < 0 ? s / 32768 : s / 32767;
    }

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.015, nextPlayTimeRef.current);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    activePlaybackNodesRef.current.add(source);
    source.onended = () => {
      activePlaybackNodesRef.current.delete(source);
    };
    source.start(startAt);
    nextPlayTimeRef.current = startAt + buffer.duration;
  }, []);

  const stopMicCapture = useCallback(() => {
    micSessionGenRef.current += 1;
    micStartingRef.current = false;
    micRunningRef.current = false;

    if (micWorkletRef.current) {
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

    const resampled = downsampleInt16(int16, sourceSampleRate, 16000, resampleStateRef.current);
    if (resampled.length === 0) return;
    const b64 = int16ToBase64(resampled);
    window.skydeskBar?.sendAudioChunk(b64);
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
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }

      if (gen !== micSessionGenRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      try {
        ctx = new AudioContext({ sampleRate: 16000 });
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
              handleAudioFrame(payload, ctx?.sampleRate ?? 16000);
            } else if (payload && payload.pcm instanceof ArrayBuffer) {
              handleAudioFrame(payload.pcm, payload.sampleRate ?? ctx?.sampleRate ?? 16000);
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

  const stopScreenShare = useCallback(() => {
    screenGenRef.current += 1;
    screenStartingRef.current = false;
    if (screenStreamRef.current) {
      for (const track of screenStreamRef.current.getTracks()) {
        track.onended = null;
        track.stop();
      }
      screenStreamRef.current = null;
    }
    if (screenVideoRef.current) {
      screenVideoRef.current.srcObject = null;
    }
  }, []);

  const ensureScreenShare = useCallback(async (): Promise<boolean> => {
    const existing = screenStreamRef.current;
    if (existing && existing.getVideoTracks().some((t) => t.readyState === "live")) {
      return true;
    }
    if (screenStartingRef.current || !navigator.mediaDevices?.getDisplayMedia) {
      return false;
    }

    const gen = ++screenGenRef.current;
    screenStartingRef.current = true;
    let stream: MediaStream | null = null;
    try {
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 2, max: 5 } },
          audio: false,
        });
      } catch {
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
            const timer = window.setTimeout(finish, 450);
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
      screenStartingRef.current = false;
      return true;
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      if (gen === screenGenRef.current) {
        screenStartingRef.current = false;
      }
      return false;
    }
  }, [stopScreenShare]);

  const sendActiveMediaFrame = useCallback(async () => {
    if (!screenStreamRef.current) {
      await ensureScreenShare();
    }
    const stream = screenStreamRef.current;
    if (!stream) return;
    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack || videoTrack.readyState !== "live") return;

    const video = screenVideoRef.current;
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return;

    let canvas = screenCanvasRef.current;
    if (!canvas) {
      canvas = document.createElement("canvas");
      screenCanvasRef.current = canvas;
    }

    const scale = Math.min(1, 1440 / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, width, height);
    const jpegDataUrl = canvas.toDataURL("image/jpeg", 0.78);
    window.skydeskBar?.sendScreenFrame(jpegDataUrl);
  }, [ensureScreenShare]);

  useEffect(() => {
    voiceResponsesRef.current = settings.voiceResponses;
    if (!settings.voiceResponses) {
      stopAudioPlayback();
    }
  }, [settings.voiceResponses, stopAudioPlayback]);

  // Subscribe to Electron preload IPC bridges + load initial settings & plugins
  useEffect(() => {
    const api = window.skydeskBar;
    if (!api) return;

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
      void sendActiveMediaFrame();
    });

    void api
      .getSettings()
      .then((loaded) => {
        persistedOllamaRef.current = { url: loaded.ollamaUrl, model: loaded.ollamaModel };
        setSettings(loaded);
      })
      .catch(() => {});
    void api
      .getPlugins()
      .then((loaded) => setPlugins(loaded))
      .catch(() => {});

    return () => {
      unsubStatus();
      unsubAudio();
      unsubFrame();
    };
  }, [playPcm24kChunk, sendActiveMediaFrame, stopAudioPlayback]);

  // Synchronize mic capture & screen share with status.micActive (from hotkey or main process)
  useEffect(() => {
    if (status.micActive) {
      if (!micRunningRef.current && !micStartingRef.current) {
        void startMicCapture();
      }
      if (!screenStreamRef.current && !screenStartingRef.current) {
        void ensureScreenShare();
      }
    } else {
      if (micRunningRef.current || micStartingRef.current) {
        stopMicCapture();
      }
      if (screenStreamRef.current || screenStartingRef.current) {
        stopScreenShare();
      }
    }
  }, [status.micActive, ensureScreenShare, startMicCapture, stopMicCapture, stopScreenShare]);

  // Mount/stop mountain-ridge WaveRenderer while in listening mode
  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (status.mode !== "listening" || !canvas) return;

    const renderer = new WaveRenderer(canvas);
    waveRendererRef.current = renderer;
    renderer.start();

    return () => {
      renderer.stop();
      if (waveRendererRef.current === renderer) {
        waveRendererRef.current = null;
      }
    };
  }, [status.mode]);

  // Clean up audio/screen resources on unmount
  useEffect(() => {
    return () => {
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

  // Refresh plugins and settings whenever Settings drawer opens
  useEffect(() => {
    if (!showSettings) return;
    const api = window.skydeskBar;
    if (api) {
      void api
        .getSettings()
        .then((loaded) => {
          persistedOllamaRef.current = { url: loaded.ollamaUrl, model: loaded.ollamaModel };
          setSettings(loaded);
        })
        .catch(() => {});
      void api
        .getPlugins()
        .then((loaded) => setPlugins(loaded))
        .catch(() => {});
    }
    const timer = window.setTimeout(() => {
      settingsHeadingRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [showSettings]);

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

    const rect = barEl.getBoundingClientRect();
    const measuredW = Math.ceil(rect.width) + SHELL_PAD;
    const measuredH = Math.ceil(rect.height) + SHELL_PAD;
    const targetW = Math.max(measuredW, wantedWidthRef.current + SHELL_PAD);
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

    if (measuredW < last.w || measuredH < last.h) {
      if (shrinkTimerRef.current !== null) {
        window.clearTimeout(shrinkTimerRef.current);
      }
      const reducedMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const delay = reducedMotion ? 0 : SHRINK_DELAY_MS;

      shrinkTimerRef.current = window.setTimeout(() => {
        shrinkTimerRef.current = null;
        const currentEl = barRef.current;
        if (!currentEl) return;
        const settled = currentEl.getBoundingClientRect();
        const settledW = Math.max(
          Math.ceil(settled.width) + SHELL_PAD,
          wantedWidthRef.current + SHELL_PAD,
        );
        const settledH = Math.ceil(settled.height) + SHELL_PAD;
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
  }, [targetBarWidth, showReply, showSettings, showApproval, showInlineBanner, syncWindowSize]);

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
      if (approvalBusyId === id) return;
      setApprovalBusyId(id);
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
        setFeedback({
          kind: "error",
          text: err instanceof Error ? err.message : "Failed to send approval response.",
        });
      } finally {
        setApprovalBusyId(null);
      }
    },
    [approvalBusyId],
  );

  // Global Escape handling inside the bar
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.key !== "Escape") return;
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
  }, [approval, handleApprovalReply, handleCloseSettings, showApproval, showReply, showSettings, status.reply]);

  const handleToggleMic = async () => {
    const currentlyActive =
      status.micActive || micRunningRef.current || micStartingRef.current;
    const nextActive = !currentlyActive;
    if (nextActive) {
      setSettingsOpen(false);
      setDismissedReply(status.reply || null);
      if (window.skydeskBar) {
        void startMicCapture();
        try {
          await window.skydeskBar.toggleMic(true);
        } catch (err) {
          stopMicCapture();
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
    stopMicCapture();
    stopAudioPlayback();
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
        approval: null,
        statusText: "Stopped",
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

    setSettingsOpen(false);
    setDismissedReply(null);
    setInputValue("");

    if (window.skydeskBar) {
      try {
        await window.skydeskBar.sendTextCommand(trimmed);
      } catch (err) {
        setStatus((prev) => ({
          ...prev,
          mode: "error",
          statusText: err instanceof Error ? err.message : "Command failed.",
        }));
      }
    } else {
      setStatus((prev) => ({
        ...prev,
        mode: "done",
        statusText: "Preview response",
        reply: `Preview mode (no Electron preload): received "${trimmed}".`,
      }));
    }
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Prevent premature submission while an IME (Japanese/Chinese/Korean) is composing
    if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229)) {
      event.preventDefault();
    }
  };

  const handleToggleSettings = () => {
    if (showSettings) {
      handleCloseSettings();
    } else {
      setFeedback(null);
      setSettingsOpen(true);
    }
  };

  const handleProviderChange = async (event: ChangeEvent<HTMLSelectElement>) => {
    const nextProvider = event.target.value as ProviderId;
    setFeedback(null);
    setSettings((prev) => ({ ...prev, provider: nextProvider }));
    if (window.skydeskBar) {
      setSavingSettings(true);
      try {
        const updated = await window.skydeskBar.saveSettings({ provider: nextProvider });
        setSettings(updated);
      } catch (err) {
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
    field: "teachMode" | "voiceResponses",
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
    if (!trimmed || savingKey) return;

    setSavingKey(true);
    setFeedback(null);

    try {
      if (window.skydeskBar) {
        const updated = await window.skydeskBar.setApiKey(secretProvider, trimmed);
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
        text: `${SECRET_PROVIDER_LABELS[secretProvider]} API key encrypted and saved via Windows DPAPI.`,
      });
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to store API key.",
      });
    } finally {
      setSavingKey(false);
    }
  };

  const handleTogglePlugin = async (pluginId: string, enabled: boolean) => {
    if (togglingPluginId === pluginId) return;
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
      setTogglingPluginId(null);
    }
  };

  const showSendButton = showInput && inputValue.trim().length > 0;
  const hasCurrentSecret = hasStoredSecret(settings, secretProvider);
  const mappedCloudSecret = secretProviderForModel(settings.provider);

  const barClasses = ["bar-root", isWide ? "is-wide" : "", hasSheet ? "is-sheet" : ""]
    .filter(Boolean)
    .join(" ");

  const orbClasses = [
    "orb-handle",
    isActive ? "is-active" : "",
    status.mode === "waiting_approval" ? "is-waiting" : "",
    status.mode === "error" ? "is-error" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const suppressPoliteStatus =
    showApproval ||
    (showInlineBanner && status.mode === "error") ||
    feedback?.kind === "error";

  return (
    <div className="bar-shell">
      <main
        id="bar"
        ref={barRef}
        className={barClasses}
        aria-label="SkyDesk command bar"
        style={{ ["--skydesk-max-sheet-h" as string]: `${maxSheetHeightPx}px` }}
        onMouseEnter={() => setIsHovered(true)}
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
        onFocus={() => setIsFocused(true)}
        onBlur={(e) => {
          const next = e.relatedTarget as Node | null;
          if (!next || !barRef.current?.contains(next)) {
            setIsFocused(false);
          }
        }}
      >
        <h1 className="sr-only">SkyDesk Assistant</h1>
        <video ref={screenVideoRef} className="sr-only" muted playsInline aria-hidden="true" />
        <form
          className="command-row"
          inert={showApproval || undefined}
          onSubmit={(e) => void handleCommandSubmit(e)}
        >
          <div className={orbClasses} title="Drag SkyDesk" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none">
              <path
                d="M12 4.5 19.5 18.5 12 14.8 4.5 18.5Z"
                fill="currentColor"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
            </svg>
          </div>

          <div className="command-center">
            {showInput && (
              <input
                ref={inputRef}
                type="text"
                className="command-input"
                dir="auto"
                autoComplete="off"
                spellCheck={false}
                aria-label="Ask SkyDesk"
                placeholder={showReply || replyText ? "Ask a follow-up…" : "Ask SkyDesk…"}
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={handleInputKeyDown}
              />
            )}

            {status.mode === "listening" && (
              <div
                className={`listening-slot ${status.transcript.trim() ? "has-transcript" : ""}`}
              >
                <canvas
                  ref={waveCanvasRef}
                  className="wave-canvas"
                  aria-hidden="true"
                />
                {status.transcript.trim() && (
                  <span className="transcript-preview" dir="auto">
                    {status.transcript}
                  </span>
                )}
              </div>
            )}

            {status.mode === "working" && (
              <div className="working-slot">
                <progress
                  className="status-spinner"
                  aria-label={status.statusText || "Working"}
                />
                <span className="status-text-inline" dir="auto">
                  {status.statusText || "Working…"}
                </span>
              </div>
            )}

            {status.mode === "waiting_approval" && (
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
              ref={gearBtnRef}
              type="button"
              className="icon-btn icon-btn-gear"
              title="Settings & Plugins"
              aria-label="Settings and plugins"
              aria-expanded={showSettings}
              aria-controls={settingsPanelId}
              onClick={handleToggleSettings}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.79 1 1.44 1.07H21a2 2 0 1 1 0 4h-.09c-.65.07-1.18.47-1.51 1Z" />
              </svg>
            </button>

            {showSendButton ? (
              <button
                type="submit"
                className="icon-btn primary-action is-send"
                title="Send command"
                aria-label="Send command"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 19V5M6 11l6-6 6 6" />
                </svg>
              </button>
            ) : (
              <button
                type="button"
                className={`icon-btn primary-action is-mic ${status.micActive ? "is-active" : ""}`}
                title={status.micActive ? "Stop microphone" : "Start voice"}
                aria-label={status.micActive ? "Stop microphone" : "Start voice"}
                aria-pressed={status.micActive}
                onClick={() => void handleToggleMic()}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="9" y="3" width="6" height="11" rx="3" />
                  <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
                </svg>
              </button>
            )}

            {isActive && (
              <button
                type="button"
                className="icon-btn stop-btn"
                title="Stop"
                aria-label="Stop"
                onClick={() => void handleStop()}
              >
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <rect x="7" y="7" width="10" height="10" rx="2.2" />
                </svg>
              </button>
            )}
          </div>
        </form>

        {showInlineBanner && (
          <div
            className={`inline-banner ${status.mode === "error" ? "is-error" : "is-paused"}`}
            role={status.mode === "error" ? "alert" : undefined}
            inert={showApproval || undefined}
          >
            <span>{status.statusText}</span>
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
            <div className="sheet-header">
              <h2 className="sheet-title">SkyDesk</h2>
              <button
                type="button"
                className="icon-btn icon-btn-subtle"
                title="Dismiss reply"
                aria-label="Dismiss reply"
                onClick={() => setDismissedReply(status.reply)}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M7 7l10 10M17 7L7 17" />
                </svg>
              </button>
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
            <div className="sheet-header">
              <h2
                id={settingsHeadingId}
                ref={settingsHeadingRef}
                tabIndex={-1}
                className="sheet-title"
              >
                Settings &amp; Plugins
              </h2>
              <button
                type="button"
                className="icon-btn icon-btn-subtle"
                title="Close settings"
                aria-label="Close settings"
                onClick={handleCloseSettings}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M7 7l10 10M17 7L7 17" />
                </svg>
              </button>
            </div>

            <form
              className="settings-form"
              aria-labelledby={settingsHeadingId}
              onSubmit={(e) => void handleSaveApiKey(e)}
            >
              <div className="field-group">
                <label htmlFor={providerId} className="field-label">
                  Provider
                </label>
                <select
                  id={providerId}
                  name="provider"
                  className="ui-select"
                  value={settings.provider}
                  disabled={savingSettings}
                  onChange={(e) => void handleProviderChange(e)}
                >
                  {PROVIDER_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {settings.provider === "ollama" && (
                <>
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
                </>
              )}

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
                    type="password"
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
                    type="submit"
                    className="btn btn-primary"
                    disabled={savingKey || apiKeyInput.trim().length === 0}
                  >
                    {savingKey ? "Saving…" : "Save"}
                  </button>
                </div>
              </div>

              <div className="check-list">
                <div className="check-row">
                  <input
                    id={teachModeId}
                    name="teachMode"
                    type="checkbox"
                    className="ui-checkbox"
                    aria-describedby={teachModeHintId}
                    checked={settings.teachMode}
                    onChange={(e) => void handleSettingToggle("teachMode", e.target.checked)}
                  />
                  <div className="check-copy">
                    <label htmlFor={teachModeId} className="check-label">
                      Teach Mode
                    </label>
                    <span id={teachModeHintId} className="check-hint">
                      Show virtual pointer, halos, and step annotations on screen
                    </span>
                  </div>
                </div>

                <div className="check-row">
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
                  <div className="check-copy">
                    <label htmlFor={voiceResponsesId} className="check-label">
                      Voice Responses
                    </label>
                    <span id={voiceResponsesHintId} className="check-hint">
                      Play spoken 24 kHz audio replies when active
                    </span>
                  </div>
                </div>
              </div>

              {feedback && (
                <p
                  className={`feedback-msg is-${feedback.kind}`}
                  role={feedback.kind === "error" ? "alert" : "status"}
                >
                  {feedback.text}
                </p>
              )}

              <div className="plugins-section">
                <h3 id={pluginsHeadingId} className="section-heading">
                  Plugins &amp; MCP Tools
                </h3>
                <ul className="plugins-list" role="list" aria-labelledby={pluginsHeadingId}>
                  {plugins.map((plugin) => {
                    const labelId = `${settingsPanelId}-plugin-${plugin.id}`;
                    const dotClass = plugin.error
                      ? "plugin-dot is-error"
                      : plugin.enabled && plugin.connected
                        ? "plugin-dot is-connected"
                        : "plugin-dot";

                    return (
                      <li key={plugin.id} className="plugin-item">
                        <div className="plugin-meta">
                          <div className="plugin-name-row">
                            <span className={dotClass} aria-hidden="true" />
                            <span id={labelId} className="plugin-name">
                              {plugin.name}
                            </span>
                            <span className="plugin-kind">{plugin.kind}</span>
                          </div>
                          <span className="plugin-tools">
                            {plugin.tools.length > 0
                              ? plugin.tools.slice(0, 4).join(", ") +
                                (plugin.tools.length > 4 ? ` +${plugin.tools.length - 4}` : "")
                              : plugin.enabled
                                ? "Waiting for connection…"
                                : "Disabled"}
                          </span>
                          {plugin.error && (
                            <span className="plugin-error">{plugin.error}</span>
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
              </div>
            </form>
          </section>
        )}
      </main>

      <div className="sr-only" role="status" aria-live="polite">
        {suppressPoliteStatus ? "" : liveStatusText}
      </div>
    </div>
  );
}
