import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AppSettings, ConversationEntry, ProviderId, VoiceMode } from "../shared/types";
import { scrubSecrets } from "./policy";

export type SecretProvider = "gemini" | "openai" | "openrouter";

export interface StorageCrypto {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

const VALID_PROVIDERS = new Set<ProviderId>([
  "gemini-live",
  "openai-realtime",
  "openrouter-live",
  "ollama",
  "offline",
]);

const VALID_VOICE_MODES = new Set<VoiceMode>(["shortcut", "wake"]);
const VALID_SECRET_PROVIDERS = new Set<SecretProvider>(["gemini", "openai", "openrouter"]);
const MAX_HISTORY_ENTRIES = 80;
const MAX_HISTORY_TEXT_CHARS = 1200;
const MAX_SETTINGS_STR_CHARS = 128;

export const DEFAULT_HOTKEY = "CommandOrControl+Space";
export const DEFAULT_ASSISTANT_NAME = "SkyDesk";

const DEFAULT_SETTINGS: AppSettings = {
  provider: "gemini-live",
  model: "gemini-3.8-live",
  providerModels: {
    "gemini-live": "gemini-3.8-live",
    "openai-realtime": "gpt-realtime-2.1",
    "openrouter-live": "google/gemini-2.5-flash",
    ollama: "qwen2.5vl",
    offline: "offline",
  },
  ollamaUrl: "http://127.0.0.1:11434",
  ollamaModel: "qwen2.5vl",
  hotkey: DEFAULT_HOTKEY,
  assistantName: DEFAULT_ASSISTANT_NAME,
  voiceMode: "shortcut",
  alwaysOnMic: false,
  wakeWordEnabled: false,
  wakeWord: DEFAULT_ASSISTANT_NAME,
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
};

export function sanitizeAssistantName(raw: unknown, fallback = DEFAULT_ASSISTANT_NAME): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/[^\p{L}\p{N} .'-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 32);
  return cleaned.length >= 2 ? cleaned : fallback;
}

const VALID_HOTKEY_MODS = new Set([
  "commandorcontrol",
  "cmdorctrl",
  "control",
  "ctrl",
  "alt",
  "option",
  "shift",
  "super",
  "meta",
  "command",
  "cmd",
  "altgr",
]);

const VALID_HOTKEY_KEY_RE = /^(?:[a-z0-9]|f(?:[1-9]|1[0-9]|2[0-4])|space|tab|enter|return|backspace|delete|insert|home|end|pageup|pagedown|up|down|left|right|plus|minus|comma|period|slash|backslash|semicolon|quote|bracketleft|bracketright|backquote)$/i;

/** Validate a global shortcut accelerator string; requires a modifier + key or a standalone F-key. */
export function validateHotkeyAccelerator(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "Shortcut must be a string." };
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64 || /[\p{Cc}\p{Cf}]/u.test(trimmed)) {
    return { ok: false, error: "Enter a valid shortcut like Ctrl+Space or Ctrl+Alt+S." };
  }
  const tokens = trimmed.split("+").map((t) => t.trim()).filter(Boolean);
  if (tokens.length === 0) {
    return { ok: false, error: "Enter a valid shortcut like Ctrl+Space." };
  }
  const lower = tokens.map((t) => t.toLowerCase());
  if (lower.some((t) => t === "esc" || t === "escape")) {
    return { ok: false, error: "Escape is reserved for emergency stop and cannot be used as the toggle shortcut." };
  }
  const mods: string[] = [];
  const keys: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (VALID_HOTKEY_MODS.has(lower[i])) {
      mods.push(tokens[i]);
    } else {
      keys.push(tokens[i]);
    }
  }
  if (keys.length !== 1 || !VALID_HOTKEY_KEY_RE.test(keys[0])) {
    return { ok: false, error: "Shortcut must include exactly one key (e.g., Space, A–Z, 0–9, or F1–F24)." };
  }
  const isFnKey = /^f(?:[1-9]|1[0-9]|2[0-4])$/i.test(keys[0]);
  if (mods.length === 0 && !isFnKey) {
    return { ok: false, error: "Include a modifier like Ctrl, Alt, or Shift (or use F1–F24)." };
  }
  const normalizedMods = Array.from(
    new Set(
      mods.map((m) => {
        const lm = m.toLowerCase();
        if (lm === "ctrl" || lm === "control" || lm === "cmdorctrl" || lm === "commandorcontrol") {
          return "CommandOrControl";
        }
        if (lm === "alt" || lm === "option") return "Alt";
        if (lm === "shift") return "Shift";
        if (lm === "win" || lm === "super" || lm === "meta" || lm === "command" || lm === "cmd") {
          return "Super";
        }
        return m;
      }),
    ),
  );
  const keyTok = keys[0].length === 1 ? keys[0].toUpperCase() : keys[0].charAt(0).toUpperCase() + keys[0].slice(1);
  return { ok: true, value: [...normalizedMods, keyTok].join("+") };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

function isBlockedMetadataHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    host === "169.254.169.254" ||
    host.startsWith("169.254.") ||
    host.startsWith("fe80:") ||
    host === "metadata.google.internal"
  );
}

function sanitizeOllamaUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  try {
    const u = new URL(raw.trim());
    if (u.username || u.password || isBlockedMetadataHost(u.hostname)) return fallback;
    if (u.protocol === "https:") return u.origin;
    if (u.protocol === "http:" && isLoopbackHost(u.hostname)) return u.origin;
    return fallback;
  } catch {
    return fallback;
  }
}

let writeSeq = 0;

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  writeSeq = (writeSeq + 1) % 1_000_000;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${writeSeq}.tmp`;
  try {
    writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (attempt < 2 && (code === "EPERM" || code === "EBUSY")) continue;
        throw err;
      }
    }
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failures
    }
    throw err;
  }
}

export class KeyVaultStore {
  private readonly settingsPath: string;
  private readonly secretsPath: string;
  private readonly historyPath: string;

  constructor(
    private readonly userDataDir: string,
    private readonly crypto: StorageCrypto,
  ) {
    this.settingsPath = join(userDataDir, "skydesk-settings.json");
    this.secretsPath = join(userDataDir, "skydesk-secrets.json");
    this.historyPath = join(userDataDir, "skydesk-history.json");
  }

  private readSecretsMapSafe(): Record<string, string> {
    if (!existsSync(this.secretsPath)) return {};
    const parsed = JSON.parse(readFileSync(this.secretsPath, "utf8")) as unknown;
    if (!isPlainObject(parsed)) {
      throw new Error("Secrets vault file is corrupted; refusing to overwrite existing keys.");
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (VALID_SECRET_PROVIDERS.has(k as SecretProvider) && typeof v === "string") {
        out[k] = v;
      }
    }
    return out;
  }

  private readSecretsPresence(): { hasGeminiKey: boolean; hasOpenaiKey: boolean; hasOpenrouterKey: boolean } {
    let map: Record<string, string> = {};
    try {
      map = this.readSecretsMapSafe();
    } catch {
      map = {};
    }
    const canDecrypt = this.crypto.isEncryptionAvailable();
    const check = (provider: SecretProvider, envVal: string | undefined): boolean => {
      const encoded = map[provider];
      if (typeof encoded === "string" && encoded.length > 0 && canDecrypt) {
        try {
          if (this.crypto.decryptString(Buffer.from(encoded, "base64")).trim()) return true;
        } catch {
          // Fall back to env check
        }
      }
      return Boolean(envVal?.trim());
    };
    return {
      hasGeminiKey: check("gemini", process.env.GEMINI_API_KEY),
      hasOpenaiKey: check("openai", process.env.OPENAI_API_KEY),
      hasOpenrouterKey: check("openrouter", process.env.OPENROUTER_API_KEY),
    };
  }

  loadSettings(): AppSettings {
    const base = structuredClone(DEFAULT_SETTINGS);
    if (existsSync(this.settingsPath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.settingsPath, "utf8")) as unknown;
        if (isPlainObject(parsed)) {
          if (typeof parsed.provider === "string" && VALID_PROVIDERS.has(parsed.provider as ProviderId)) {
            base.provider = parsed.provider as ProviderId;
          }
          if (typeof parsed.model === "string" && parsed.model.trim()) {
            base.model = parsed.model.trim().slice(0, MAX_SETTINGS_STR_CHARS);
          }
          if (isPlainObject(parsed.providerModels)) {
            for (const [k, v] of Object.entries(parsed.providerModels)) {
              if (VALID_PROVIDERS.has(k as ProviderId) && typeof v === "string" && v.trim()) {
                base.providerModels[k as ProviderId] = v.trim().slice(0, MAX_SETTINGS_STR_CHARS);
              }
            }
          }
          base.ollamaUrl = sanitizeOllamaUrl(parsed.ollamaUrl, base.ollamaUrl);
          if (typeof parsed.ollamaModel === "string" && parsed.ollamaModel.trim()) {
            base.ollamaModel = parsed.ollamaModel.trim().slice(0, MAX_SETTINGS_STR_CHARS);
          }
          if (typeof parsed.hotkey === "string" && parsed.hotkey.trim()) {
            const check = validateHotkeyAccelerator(parsed.hotkey);
            if (check.ok) base.hotkey = check.value;
          }
          base.assistantName = sanitizeAssistantName(parsed.assistantName, base.assistantName);
          base.wakeWord = sanitizeAssistantName(parsed.wakeWord, base.assistantName);
          if (typeof parsed.voiceMode === "string" && VALID_VOICE_MODES.has(parsed.voiceMode as VoiceMode)) {
            base.voiceMode = parsed.voiceMode as VoiceMode;
          } else if (parsed.alwaysOnMic === true && parsed.wakeWordEnabled === true) {
            base.voiceMode = "wake";
          }
          base.alwaysOnMic = base.voiceMode === "wake";
          base.wakeWordEnabled = base.voiceMode === "wake";
          if (typeof parsed.teachMode === "boolean") base.teachMode = parsed.teachMode;
          if (typeof parsed.voiceResponses === "boolean") base.voiceResponses = parsed.voiceResponses;
          if (typeof parsed.hideFromCapture === "boolean") base.hideFromCapture = parsed.hideFromCapture;
          if (isPlainObject(parsed.enabledPlugins)) {
            for (const [k, v] of Object.entries(parsed.enabledPlugins)) {
              if (
                k !== "__proto__" &&
                k !== "constructor" &&
                k !== "prototype" &&
                k.length <= 64 &&
                typeof v === "boolean"
              ) {
                base.enabledPlugins[k] = v;
              }
            }
          }
        }
      } catch {
        // Return defaults on corrupted settings file
      }
    }
    const presence = this.readSecretsPresence();
    base.hasGeminiKey = presence.hasGeminiKey;
    base.hasOpenaiKey = presence.hasOpenaiKey;
    base.hasOpenrouterKey = presence.hasOpenrouterKey;
    return base;
  }

  saveSettings(partial: Partial<AppSettings>): AppSettings {
    const current = this.loadSettings();
    if (!isPlainObject(partial)) {
      return current;
    }
    const provider =
      partial.provider && VALID_PROVIDERS.has(partial.provider) ? partial.provider : current.provider;
    const providerModels: Partial<Record<ProviderId, string>> = { ...current.providerModels };
    if (isPlainObject(partial.providerModels)) {
      for (const [k, v] of Object.entries(partial.providerModels)) {
        if (VALID_PROVIDERS.has(k as ProviderId) && typeof v === "string" && v.trim()) {
          providerModels[k as ProviderId] = v.trim().slice(0, MAX_SETTINGS_STR_CHARS);
        }
      }
    }
    const nextModel =
      typeof partial.model === "string" && partial.model.trim()
        ? partial.model.trim().slice(0, MAX_SETTINGS_STR_CHARS)
        : providerModels[provider] || current.model;
    if (typeof partial.model === "string" && partial.model.trim()) {
      providerModels[provider] = nextModel;
    }

    const nextOllamaModel =
      typeof partial.ollamaModel === "string" && partial.ollamaModel.trim()
        ? partial.ollamaModel.trim().slice(0, MAX_SETTINGS_STR_CHARS)
        : current.ollamaModel;
    providerModels.ollama = nextOllamaModel;

    let nextHotkey = current.hotkey;
    if (typeof partial.hotkey === "string" && partial.hotkey.trim()) {
      const checked = validateHotkeyAccelerator(partial.hotkey);
      if (checked.ok) {
        nextHotkey = checked.value;
      }
    }

    const assistantName =
      partial.assistantName !== undefined
        ? sanitizeAssistantName(partial.assistantName, current.assistantName)
        : current.assistantName;
    const wakeWord =
      partial.wakeWord !== undefined
        ? sanitizeAssistantName(partial.wakeWord, assistantName)
        : current.wakeWord === current.assistantName
          ? assistantName
          : current.wakeWord;

    let voiceMode: VoiceMode = current.voiceMode;
    if (partial.voiceMode && VALID_VOICE_MODES.has(partial.voiceMode)) {
      voiceMode = partial.voiceMode;
    } else if (typeof partial.alwaysOnMic === "boolean" || typeof partial.wakeWordEnabled === "boolean") {
      const wantWake =
        (partial.alwaysOnMic ?? current.alwaysOnMic) && (partial.wakeWordEnabled ?? current.wakeWordEnabled);
      voiceMode = wantWake ? "wake" : "shortcut";
    }

    const merged: AppSettings = {
      provider,
      model: nextModel,
      providerModels,
      ollamaUrl: sanitizeOllamaUrl(partial.ollamaUrl, current.ollamaUrl),
      ollamaModel: nextOllamaModel,
      hotkey: nextHotkey,
      assistantName,
      voiceMode,
      alwaysOnMic: voiceMode === "wake",
      wakeWordEnabled: voiceMode === "wake",
      wakeWord,
      teachMode: typeof partial.teachMode === "boolean" ? partial.teachMode : current.teachMode,
      voiceResponses:
        typeof partial.voiceResponses === "boolean" ? partial.voiceResponses : current.voiceResponses,
      hideFromCapture:
        typeof partial.hideFromCapture === "boolean" ? partial.hideFromCapture : Boolean(current.hideFromCapture),
      enabledPlugins: { ...current.enabledPlugins },
    };

    if (isPlainObject(partial.enabledPlugins)) {
      for (const [k, v] of Object.entries(partial.enabledPlugins)) {
        if (
          k !== "__proto__" &&
          k !== "constructor" &&
          k !== "prototype" &&
          k.length <= 64 &&
          typeof v === "boolean"
        ) {
          merged.enabledPlugins[k] = v;
        }
      }
    }

    atomicWriteJson(this.settingsPath, merged);
    return this.loadSettings();
  }

  setKey(provider: SecretProvider, rawKey: string): void {
    if (!VALID_SECRET_PROVIDERS.has(provider)) {
      throw new Error(`Unsupported secret provider: ${provider}`);
    }
    if (typeof rawKey !== "string") {
      throw new Error("API key must be a string.");
    }
    const trimmed = rawKey.trim();
    if (trimmed.length > 512 || /[\p{Cc}\p{Cf}]/u.test(trimmed)) {
      throw new Error("API key contains invalid characters or is too long.");
    }
    const map = this.readSecretsMapSafe();
    if (!trimmed) {
      delete map[provider];
    } else {
      if (!this.crypto.isEncryptionAvailable()) {
        throw new Error("Windows DPAPI secure encryption is unavailable; refusing to store API key in plaintext.");
      }
      map[provider] = this.crypto.encryptString(trimmed).toString("base64");
    }
    atomicWriteJson(this.secretsPath, map);
  }

  getKey(provider: SecretProvider): string | null {
    if (!VALID_SECRET_PROVIDERS.has(provider)) return null;
    const envFallback: Record<SecretProvider, string | undefined> = {
      gemini: process.env.GEMINI_API_KEY,
      openai: process.env.OPENAI_API_KEY,
      openrouter: process.env.OPENROUTER_API_KEY,
    };
    let map: Record<string, string> = {};
    try {
      map = this.readSecretsMapSafe();
    } catch {
      map = {};
    }
    const encoded = map[provider];
    if (typeof encoded === "string" && encoded.length > 0 && this.crypto.isEncryptionAvailable()) {
      try {
        const decrypted = this.crypto.decryptString(Buffer.from(encoded, "base64")).trim();
        if (decrypted) return decrypted;
      } catch {
        // Fall back to environment key if stored ciphertext is unreadable
      }
    }
    return envFallback[provider]?.trim() || null;
  }

  loadHistory(): ConversationEntry[] {
    if (!existsSync(this.historyPath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(this.historyPath, "utf8")) as unknown;
      if (!Array.isArray(parsed)) return [];
      const out: ConversationEntry[] = [];
      for (const item of parsed.slice(-MAX_HISTORY_ENTRIES)) {
        if (!isPlainObject(item)) continue;
        const role = item.role === "user" || item.role === "assistant" ? item.role : null;
        if (!role || typeof item.text !== "string" || !item.text.trim()) continue;
        out.push({
          id: typeof item.id === "string" && item.id ? item.id.slice(0, 64) : `${Date.now()}-${out.length}`,
          role,
          text: scrubSecrets(item.text).slice(0, MAX_HISTORY_TEXT_CHARS),
          timestamp: typeof item.timestamp === "number" && Number.isFinite(item.timestamp) ? item.timestamp : Date.now(),
          ...(typeof item.provider === "string" && VALID_PROVIDERS.has(item.provider as ProviderId)
            ? { provider: item.provider as ProviderId }
            : {}),
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  appendHistory(entry: Omit<ConversationEntry, "id"> & { id?: string }): ConversationEntry[] {
    const cleanText = scrubSecrets(entry.text).trim().slice(0, MAX_HISTORY_TEXT_CHARS);
    if (!cleanText) return this.loadHistory();
    const list = this.loadHistory();
    const last = list[list.length - 1];
    if (last && last.role === entry.role && last.text === cleanText && Math.abs(entry.timestamp - last.timestamp) < 1500) {
      return list;
    }
    const next: ConversationEntry = {
      id: entry.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      role: entry.role,
      text: cleanText,
      timestamp: Number.isFinite(entry.timestamp) ? entry.timestamp : Date.now(),
      ...(entry.provider && VALID_PROVIDERS.has(entry.provider) ? { provider: entry.provider } : {}),
    };
    const capped = [...list.slice(-(MAX_HISTORY_ENTRIES - 1)), next];
    try {
      atomicWriteJson(this.historyPath, capped);
    } catch {
      // Non-fatal history write error
    }
    return capped;
  }

  clearHistory(): ConversationEntry[] {
    try {
      atomicWriteJson(this.historyPath, []);
    } catch {
      // Ignore cleanup errors
    }
    return [];
  }
}
