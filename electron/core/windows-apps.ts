import { spawn } from "node:child_process";
import { once } from "node:events";
import { realpathSync, statSync } from "node:fs";
import { win32 as path } from "node:path";

interface AppSpec {
  label: string;
  exePaths?: string[];
  userPaths?: string[];
  uri?: string;
  systemExe?: string;
}

const KNOWN_APPS: Record<string, AppSpec> = {
  calculator: { label: "Calculator", systemExe: "calc.exe" },
  calc: { label: "Calculator", systemExe: "calc.exe" },
  notepad: { label: "Notepad", systemExe: "notepad.exe" },
  files: { label: "File Explorer", systemExe: "explorer.exe" },
  explorer: { label: "File Explorer", systemExe: "explorer.exe" },
  settings: { label: "Windows Settings", uri: "ms-settings:" },
  chrome: {
    label: "Google Chrome",
    exePaths: ["Google/Chrome/Application/chrome.exe"],
    userPaths: ["Google/Chrome/Application/chrome.exe"],
  },
  edge: {
    label: "Microsoft Edge",
    exePaths: ["Microsoft/Edge/Application/msedge.exe"],
  },
  vscode: {
    label: "Visual Studio Code",
    exePaths: ["Microsoft VS Code/Code.exe"],
    userPaths: ["Programs/Microsoft VS Code/Code.exe"],
  },
  word: {
    label: "Microsoft Word",
    exePaths: ["Microsoft Office/root/Office16/WINWORD.EXE", "Microsoft Office/Office16/WINWORD.EXE"],
  },
  excel: {
    label: "Microsoft Excel",
    exePaths: ["Microsoft Office/root/Office16/EXCEL.EXE", "Microsoft Office/Office16/EXCEL.EXE"],
  },
  paint: { label: "Paint", systemExe: "mspaint.exe" },
  cmd: { label: "Command Prompt", systemExe: "cmd.exe" },
  powershell: { label: "PowerShell", systemExe: "WindowsPowerShell/v1.0/powershell.exe" },
};

const ALIASES: Record<string, string> = {
  "google chrome": "chrome",
  browser: "chrome",
  "microsoft edge": "edge",
  "file explorer": "explorer",
  finder: "explorer",
  "vs code": "vscode",
  "visual studio code": "vscode",
  "system settings": "settings",
  "system preferences": "settings",
  "ms paint": "paint",
  "microsoft paint": "paint",
  mspaint: "paint",
  "microsoft word": "word",
  "microsoft excel": "excel",
};

function isSafeRegularExecutable(file: string): boolean {
  try {
    return statSync(file).isFile() && realpathSync.native(file).toLowerCase() === file.toLowerCase();
  } catch {
    return false;
  }
}

function sanitizedAppEnv(): Record<string, string> {
  const allow = [
    "SystemRoot",
    "WINDIR",
    "ComSpec",
    "PATH",
    "PATHEXT",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramW6432",
    "HOMEDRIVE",
    "HOMEPATH",
  ];
  const env: Record<string, string> = {};
  for (const key of allow) {
    const val = process.env[key];
    if (typeof val === "string") env[key] = val;
  }
  return env;
}

function validateExternalHttpsUrl(raw: string): string {
  if (/[\u0000-\u001f\u007f\s]/.test(raw)) {
    throw new Error("URL must not contain whitespace or control characters.");
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Invalid URL format.");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || !parsed.hostname) {
    throw new Error("Only clean https:// URLs without embedded credentials are permitted.");
  }
  return parsed.toString();
}

function defaultOpenExternal(uri: string): Promise<void> {
  if (process.versions.electron) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require("electron") as { shell?: { openExternal(u: string): Promise<void> } };
    if (electron?.shell?.openExternal) {
      return electron.shell.openExternal(uri);
    }
  }
  return Promise.reject(new Error("External URI launch requires Electron shell runtime."));
}

export function listSupportedApps(): Array<{ id: string; label: string }> {
  return Object.entries(KNOWN_APPS)
    .filter(([id]) => id !== "calc" && id !== "files")
    .map(([id, spec]) => ({ id, label: spec.label }));
}

// Resolve names before risk assessment so website shortcuts retain HTTPS approval.
export function resolveLaunchName(name: string): string {
  const clean = name.trim();
  if (/^(?:google )?gemini(?: website)?[.!]?$/i.test(clean)) return "https://gemini.google.com/";
  if (/^you\s?tube(?: website)?[.!]?$/i.test(clean)) return "https://www.youtube.com/";
  if (/^(?:google )?sheets[.!]?$/i.test(clean)) return "https://sheets.google.com/";
  return clean;
}

export function launchAction(name: string) {
  const match = /^(.+?)\s+in\s+(?:google\s+)?chrome[.!]?$/i.exec(name.trim());
  if (match) {
    const site = resolveLaunchName(match[1]);
    if (site !== match[1].trim()) return { type: "launch", app: site, browser: "chrome" } as const;
  }
  return { type: "launch", app: resolveLaunchName(name) } as const;
}

export async function launchWindowsApp(
  rawName: string,
  options: { browser?: "chrome"; openExternal?: (uri: string) => Promise<void> } = {},
): Promise<string> {
  const openExternal = options.openExternal ?? defaultOpenExternal;
  const trimmed = rawName.trim();

  let chromeUrl: string | undefined;
  if (/^https:\/\//i.test(trimmed)) {
    const safeUrl = validateExternalHttpsUrl(trimmed);
    if (options.browser === "chrome") chromeUrl = safeUrl;
    else {
      await openExternal(safeUrl);
      return "Sent URL to the default browser. Page load not verified.";
    }
  }

  const key = chromeUrl ? "chrome" : trimmed.toLowerCase().replace(/\s+/g, " ");
  const canonical = ALIASES[key] ?? key;

  const spec = KNOWN_APPS[canonical];
  if (!spec) {
    throw new Error(`App "${rawName}" is not in the safe launcher list. Try Windows Search instead.`);
  }

  if (spec.uri) {
    await openExternal(spec.uri);
    return `Opened ${spec.label}`;
  }

  const candidates: string[] = [];
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  if (spec.systemExe) {
    candidates.push(path.join(sysRoot, "System32", spec.systemExe));
    candidates.push(path.join(sysRoot, spec.systemExe));
  }
  const roots = [process.env.ProgramFiles, process.env.ProgramW6432, process.env["ProgramFiles(x86)"]].filter(
    (v): v is string => Boolean(v),
  );
  for (const root of new Set(roots)) {
    for (const rel of spec.exePaths ?? []) candidates.push(path.join(root, rel));
  }
  if (process.env.LOCALAPPDATA) {
    for (const rel of spec.userPaths ?? []) candidates.push(path.join(process.env.LOCALAPPDATA, rel));
  }

  let target = candidates.find(isSafeRegularExecutable);
  const args = chromeUrl ? [chromeUrl] : [];
  // Windows 11 Paint has a zero-byte packaged app alias.
  if (!target && canonical === "paint") {
    const explorer = path.join(sysRoot, "explorer.exe");
    if (isSafeRegularExecutable(explorer)) {
      target = explorer;
      args.push("shell:AppsFolder\\Microsoft.Paint_8wekyb3d8bbwe!App");
    }
  }
  if (!target) {
    throw new Error(`${spec.label} was not found on this Windows PC.`);
  }

  const child = spawn(target, args, {
    detached: true,
    stdio: "ignore",
    shell: false,
    env: sanitizedAppEnv(),
  });
  await once(child, "spawn");
  child.unref();
  if (canonical === "paint" && args.length) return "Requested Paint. Verify the Paint window before drawing.";
  if (chromeUrl) return "Sent URL to Chrome. Page load not verified.";
  return `Launched ${spec.label}`;
}
