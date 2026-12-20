import type {
  AppSettings,
  BarStatusPayload,
  ConversationEntry,
  CreditInfo,
  KeyTestResult,
  OverlayEvent,
  PluginStatus,
} from "./types";

export const IPC_CHANNELS = {
  BAR_STATUS: "skydesk:bar-status",
  BAR_STATUS_GET: "skydesk:bar-status-get",
  BAR_RESIZE: "skydesk:bar-resize",
  BAR_MOVE: "skydesk:bar-move",
  BAR_EXPAND: "skydesk:bar-expand",
  BAR_RESET_POSITION: "skydesk:bar-reset-position",
  BAR_HIDE: "skydesk:bar-hide",
  BAR_QUIT: "skydesk:bar-quit",
  BAR_COMMAND: "skydesk:bar-command",
  BAR_TOGGLE_MIC: "skydesk:bar-toggle-mic",
  BILLING: "skydesk:billing",
  OPEN_SETTINGS: "skydesk:open-settings",
  BAR_STOP: "skydesk:bar-stop",
  BAR_APPROVAL_REPLY: "skydesk:bar-approval-reply",
  BAR_AUDIO_CHUNK: "skydesk:bar-audio-chunk",
  BAR_AUDIO_OUTPUT: "skydesk:bar-audio-output",
  BAR_SCREEN_FRAME: "skydesk:bar-screen-frame",
  BAR_REQUEST_FRAME: "skydesk:bar-request-frame",
  HOTKEY_SUSPEND: "skydesk:hotkey-suspend",
  HOTKEY_RESUME: "skydesk:hotkey-resume",
  HISTORY_GET: "skydesk:history-get",
  HISTORY_CLEAR: "skydesk:history-clear",
  HISTORY_UPDATE: "skydesk:history-update",
  SETTINGS_GET: "skydesk:settings-get",
  SETTINGS_SAVE: "skydesk:settings-save",
  KEY_SET: "skydesk:key-set",
  KEY_TEST: "skydesk:key-test",
  PLUGINS_GET: "skydesk:plugins-get",
  PLUGIN_TOGGLE: "skydesk:plugin-toggle",
  OVERLAY_EVENT: "skydesk:overlay-event",
} as const;

export interface SkyDeskBarApi {
  onStatus(cb: (payload: BarStatusPayload) => void): () => void;
  getStatus(): Promise<BarStatusPayload>;
  onAudioOutput(cb: (pcmBase64: string) => void): () => void;
  onRequestFrame(cb: () => void): () => void;
  onHistoryUpdate(cb: (entries: ConversationEntry[]) => void): () => void;
  onExpand(cb: () => void): () => void;
  resizeBar(width: number, height: number): void;
  moveBar(phase: "start" | "move" | "end"): void;
  resetBarPosition(): Promise<void>;
  hideToTray(): Promise<void>;
  quitApp(): Promise<void>;
  sendTextCommand(text: string): Promise<void>;
  toggleMic(active?: boolean, errorReason?: string): Promise<void>;
  billing(action: "refresh" | "open"): Promise<CreditInfo>;
  onOpenSettings(cb: () => void): () => void;
  stopExecution(): Promise<void>;
  respondApproval(id: string, allow: boolean): Promise<void>;
  sendAudioChunk(pcm16Base64: string, sampleRate?: number): void;
  sendScreenFrame(jpegDataUrl: string): void;
  suspendHotkey(): Promise<void>;
  resumeHotkey(): Promise<void>;
  getHistory(): Promise<ConversationEntry[]>;
  clearHistory(): Promise<ConversationEntry[]>;
  getSettings(): Promise<AppSettings>;
  saveSettings(partial: Partial<AppSettings>): Promise<AppSettings>;
  setApiKey(provider: "gemini" | "openai" | "openrouter", key: string): Promise<AppSettings>;
  testApiKey(provider: "gemini" | "openai" | "openrouter", candidateKey?: string): Promise<KeyTestResult>;
  getPlugins(): Promise<PluginStatus[]>;
  togglePlugin(pluginId: string, enabled: boolean): Promise<PluginStatus[]>;
}

export interface SkyDeskOverlayApi {
  onOverlayEvent(cb: (event: OverlayEvent) => void): () => void;
}
