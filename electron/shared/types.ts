export type ProviderId =
  | "gemini-live"
  | "openai-realtime"
  | "openrouter-live"
  | "ollama"
  | "offline";

export type ActionSpeed = "deliberate" | "balanced" | "fast";

export type VoiceMode = "shortcut" | "wake";

export type BarMode =
  | "idle"
  | "listening"
  | "working"
  | "waiting_approval"
  | "paused"
  | "done"
  | "error";

export interface ConversationEntry {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestamp: number;
  provider?: ProviderId;
}

export type DesktopAction =
  | { type: "move"; x: number; y: number; label?: string }
  | {
      type: "click" | "double_click" | "right_click";
      x: number;
      y: number;
      target?: string;
      effect?: string;
    }
  | { type: "drag"; from_x: number; from_y: number; to_x: number; to_y: number }
  | { type: "scroll"; dy: number; x?: number; y?: number }
  | { type: "type"; text: string; submit?: boolean; effect?: string }
  | { type: "key"; keys: string; effect?: string }
  | { type: "launch"; app: string; browser?: "chrome" }
  | {
      type: "annotate";
      kind: "box" | "label" | "line";
      x: number;
      y: number;
      w?: number;
      h?: number;
      text?: string;
    }
  | { type: "numbers"; points: Array<{ x: number; y: number }> }
  | { type: "clear_annotations" }
  | { type: "wait"; ms?: number }
  | { type: "mcp_call"; pluginId: string; tool: string; args: Record<string, unknown> }
  | { type: "done"; summary: string };

export interface ActionRecord {
  action: DesktopAction;
  timestamp: number;
  ok: boolean;
}

export interface ApprovalRequest {
  id: string;
  title: string;
  reason: string;
  summary: string;
  kind: "risky-action" | "dangerous-chord" | "mcp-write" | "credential-guard";
  previewDataUrl?: string;
  x?: number;
  y?: number;
}

export interface PluginStatus {
  id: string;
  name: string;
  kind: string;
  enabled: boolean;
  connected: boolean;
  tools: string[];
  error?: string;
}

export interface AppSettings {
  provider: ProviderId;
  model: string;
  providerModels: Partial<Record<ProviderId, string>>;
  ollamaUrl: string;
  ollamaModel: string;
  hotkey: string;
  assistantName: string;
  voiceMode: VoiceMode;
  alwaysOnMic: boolean;
  wakeWordEnabled: boolean;
  wakeWord: string;
  actionSpeed?: ActionSpeed;
  customInstructions?: string;
  teachMode: boolean;
  voiceResponses: boolean;
  hideFromCapture?: boolean;
  barPosition?: { x: number; y: number } | null;
  enabledPlugins: Record<string, boolean>;
  hasGeminiKey?: boolean;
  hasOpenaiKey?: boolean;
  hasOpenrouterKey?: boolean;
  hotkeyError?: string;
}

export interface KeyTestResult {
  ok: boolean;
  status?: number;
  message: string;
}

export interface CreditInfo {
  scope?: "account" | "key";
  remaining?: number;
  spent?: number;
  message?: string;
}

export interface BarStatusPayload {
  usage?: { provider: ProviderId; tokens: number };

  mode: BarMode;
  transcript: string;
  reply: string;
  statusText: string;
  micActive: boolean;
  wakeListening?: boolean;
  screenSharing: boolean;
  assistantName?: string;
  approval: ApprovalRequest | null;
}

export type OverlayEvent =
  | {
      type: "cursor";
      x: number;
      y: number;
      px?: number;
      py?: number;
      screenWidth?: number;
      screenHeight?: number;
      label?: string;
    }
  | { type: "cursor-hide" }
  | { type: "halo"; x: number; y: number; ok?: boolean }
  | {
      type: "mark";
      action: "box" | "label" | "line";
      x: number;
      y: number;
      w?: number;
      h?: number;
      text?: string;
      ephemeral?: boolean;
    }
  | { type: "numbers"; points: Array<{ x: number; y: number }> }
  | { type: "clear" };
