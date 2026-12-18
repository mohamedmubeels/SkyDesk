import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AppSettings, ProviderId } from "../shared/types";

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

const VALID_SECRET_PROVIDERS = new Set<SecretProvider>(["gemini", "openai", "openrouter"]);

const DEFAULT_SETTINGS: AppSettings = {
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
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

function sanitizeOllamaUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  try {
    const u = new URL(raw.trim());
    if (u.username || u.password) return fallback;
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
    renameSync(tmpPath, filePath);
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

  constructor(
    private readonly userDataDir: string,
    private readonly crypto: StorageCrypto,
  ) {
    this.settingsPath = join(userDataDir, "skydesk-settings.json");
    this.secretsPath = join(userDataDir, "skydesk-secrets.json");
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
          if (typeof parsed.model === "string" && parsed.model.trim()) base.model = parsed.model.trim();
          base.ollamaUrl = sanitizeOllamaUrl(parsed.ollamaUrl, base.ollamaUrl);
          if (typeof parsed.ollamaModel === "string" && parsed.ollamaModel.trim()) {
            base.ollamaModel = parsed.ollamaModel.trim();
          }
          if (typeof parsed.hotkey === "string" && parsed.hotkey.trim()) base.hotkey = parsed.hotkey.trim();
          if (typeof parsed.teachMode === "boolean") base.teachMode = parsed.teachMode;
          if (typeof parsed.voiceResponses === "boolean") base.voiceResponses = parsed.voiceResponses;
          if (isPlainObject(parsed.enabledPlugins)) {
            for (const [k, v] of Object.entries(parsed.enabledPlugins)) {
              if (k !== "__proto__" && k !== "constructor" && k !== "prototype" && typeof v === "boolean") {
                base.enabledPlugins[k] = v;
              }
            }
          }
        }
      } catch {
        // Return defaults on corrupted settings file
      }
    }
    base.hasGeminiKey = Boolean(this.getKey("gemini"));
    base.hasOpenaiKey = Boolean(this.getKey("openai"));
    base.hasOpenrouterKey = Boolean(this.getKey("openrouter"));
    return base;
  }

  saveSettings(partial: Partial<AppSettings>): AppSettings {
    const current = this.loadSettings();
    if (!isPlainObject(partial)) {
      return current;
    }
    const merged: AppSettings = {
      provider:
        partial.provider && VALID_PROVIDERS.has(partial.provider) ? partial.provider : current.provider,
      model: typeof partial.model === "string" && partial.model.trim() ? partial.model.trim() : current.model,
      ollamaUrl: sanitizeOllamaUrl(partial.ollamaUrl, current.ollamaUrl),
      ollamaModel:
        typeof partial.ollamaModel === "string" && partial.ollamaModel.trim()
          ? partial.ollamaModel.trim()
          : current.ollamaModel,
      hotkey: typeof partial.hotkey === "string" && partial.hotkey.trim() ? partial.hotkey.trim() : current.hotkey,
      teachMode: typeof partial.teachMode === "boolean" ? partial.teachMode : current.teachMode,
      voiceResponses:
        typeof partial.voiceResponses === "boolean" ? partial.voiceResponses : current.voiceResponses,
      enabledPlugins: { ...current.enabledPlugins },
    };

    if (isPlainObject(partial.enabledPlugins)) {
      for (const [k, v] of Object.entries(partial.enabledPlugins)) {
        if (k !== "__proto__" && k !== "constructor" && k !== "prototype" && typeof v === "boolean") {
          merged.enabledPlugins[k] = v;
        }
      }
    }

    atomicWriteJson(this.settingsPath, merged);
    return this.loadSettings();
  }

  private readSecretsMap(): Record<string, string> {
    if (!existsSync(this.secretsPath)) return {};
    try {
      const parsed = JSON.parse(readFileSync(this.secretsPath, "utf8")) as unknown;
      if (!isPlainObject(parsed)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (VALID_SECRET_PROVIDERS.has(k as SecretProvider) && typeof v === "string") {
          out[k] = v;
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  setKey(provider: SecretProvider, rawKey: string): void {
    if (!VALID_SECRET_PROVIDERS.has(provider)) {
      throw new Error(`Unsupported secret provider: ${provider}`);
    }
    if (typeof rawKey !== "string") {
      throw new Error("API key must be a string.");
    }
    const trimmed = rawKey.trim();
    const map = this.readSecretsMap();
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
    const map = this.readSecretsMap();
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
}
