import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type {
  IPC_CHANNELS as IpcChannelsMap,
  SkyDeskBarApi,
  SkyDeskOverlayApi,
} from "./shared/ipc";
import type { AppSettings, BarStatusPayload, ConversationEntry, OverlayEvent } from "./shared/types";

// Sandboxed preloads cannot require local relative modules at runtime;
// keep channel names inline and type-checked against IPC_CHANNELS.
const IPC_CHANNELS = {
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
} as const satisfies typeof IpcChannelsMap;

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, data: T) => cb(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const barApi: SkyDeskBarApi = {
  onStatus: (cb) => subscribe<BarStatusPayload>(IPC_CHANNELS.BAR_STATUS, cb),
  getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.BAR_STATUS_GET),
  onAudioOutput: (cb) => subscribe<string>(IPC_CHANNELS.BAR_AUDIO_OUTPUT, cb),
  onRequestFrame: (cb) => subscribe<void>(IPC_CHANNELS.BAR_REQUEST_FRAME, () => cb()),
  onHistoryUpdate: (cb) => subscribe<ConversationEntry[]>(IPC_CHANNELS.HISTORY_UPDATE, cb),
  onExpand: (cb) => subscribe<void>(IPC_CHANNELS.BAR_EXPAND, () => cb()),
  resizeBar: (width, height) => ipcRenderer.send(IPC_CHANNELS.BAR_RESIZE, width, height),
  moveBar: (phase) => ipcRenderer.send(IPC_CHANNELS.BAR_MOVE, phase),
  resetBarPosition: () => ipcRenderer.invoke(IPC_CHANNELS.BAR_RESET_POSITION),
  hideToTray: () => ipcRenderer.invoke(IPC_CHANNELS.BAR_HIDE),
  quitApp: () => ipcRenderer.invoke(IPC_CHANNELS.BAR_QUIT),
  sendTextCommand: (text) => ipcRenderer.invoke(IPC_CHANNELS.BAR_COMMAND, text),
  toggleMic: (active, errorReason) =>
    ipcRenderer.invoke(IPC_CHANNELS.BAR_TOGGLE_MIC, active, errorReason),
  billing: (action) => ipcRenderer.invoke(IPC_CHANNELS.BILLING, action),
  onOpenSettings: (cb) => subscribe<void>(IPC_CHANNELS.OPEN_SETTINGS, cb),
  stopExecution: () => ipcRenderer.invoke(IPC_CHANNELS.BAR_STOP),
  respondApproval: (id, allow) => ipcRenderer.invoke(IPC_CHANNELS.BAR_APPROVAL_REPLY, id, allow),
  sendAudioChunk: (pcm16Base64, sampleRate) =>
    ipcRenderer.send(IPC_CHANNELS.BAR_AUDIO_CHUNK, pcm16Base64, sampleRate),
  sendScreenFrame: (jpegDataUrl) => ipcRenderer.send(IPC_CHANNELS.BAR_SCREEN_FRAME, jpegDataUrl),
  suspendHotkey: () => ipcRenderer.invoke(IPC_CHANNELS.HOTKEY_SUSPEND),
  resumeHotkey: () => ipcRenderer.invoke(IPC_CHANNELS.HOTKEY_RESUME),
  getHistory: () => ipcRenderer.invoke(IPC_CHANNELS.HISTORY_GET),
  clearHistory: () => ipcRenderer.invoke(IPC_CHANNELS.HISTORY_CLEAR),
  getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
  saveSettings: (partial: Partial<AppSettings>) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SAVE, partial),
  setApiKey: (provider, key) => ipcRenderer.invoke(IPC_CHANNELS.KEY_SET, provider, key),
  testApiKey: (provider, candidateKey) =>
    ipcRenderer.invoke(IPC_CHANNELS.KEY_TEST, provider, candidateKey),
  getPlugins: () => ipcRenderer.invoke(IPC_CHANNELS.PLUGINS_GET),
  togglePlugin: (pluginId, enabled) => ipcRenderer.invoke(IPC_CHANNELS.PLUGIN_TOGGLE, pluginId, enabled),
};

const overlayApi: SkyDeskOverlayApi = {
  onOverlayEvent: (cb) => subscribe<OverlayEvent>(IPC_CHANNELS.OVERLAY_EVENT, cb),
};

const pathname = typeof location !== "undefined" ? location.pathname.toLowerCase() : "";
const protocol = typeof location !== "undefined" ? location.protocol.toLowerCase() : "";
const isAllowedScheme = protocol === "file:" || protocol === "http:" || protocol === "https:";
const isBarWindow = isAllowedScheme && (pathname === "/bar.html" || pathname.endsWith("/bar.html"));
const isOverlayWindow =
  isAllowedScheme && (pathname === "/overlay.html" || pathname.endsWith("/overlay.html"));

if (isBarWindow) {
  contextBridge.exposeInMainWorld("skydeskBar", barApi);
}
if (isOverlayWindow) {
  contextBridge.exposeInMainWorld("skydeskOverlay", overlayApi);
}
