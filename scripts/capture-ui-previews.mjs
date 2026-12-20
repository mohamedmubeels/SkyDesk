import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { app, BrowserWindow, ipcMain, session } from "electron";

const ROOT_DIR = process.cwd();
const DIST_BAR = resolve(ROOT_DIR, "dist", "bar.html");
const DIST_OVERLAY = resolve(ROOT_DIR, "dist", "overlay.html");
const OUT_DIR = resolve(ROOT_DIR, "artifacts", "screenshots");

if (!existsSync(DIST_BAR) || !existsSync(DIST_OVERLAY)) {
  console.error("Missing built dist/bar.html or dist/overlay.html. Run `npm run build` first.");
  process.exit(1);
}

// Isolate Electron userData into a disposable temp folder so %APPDATA%\SkyDesk is never touched.
const tmpRoot = mkdtempSync(join(tmpdir(), "skydesk-ui-preview-"));
app.setPath("userData", join(tmpRoot, "userData"));

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function createPreviewPreload(preloadPath) {
  const code = `"use strict";
const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, cb) {
  const listener = (_ev, data) => cb(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const barApi = {
  onStatus: (cb) => subscribe("skydesk:bar-status", cb),
  getStatus: () => ipcRenderer.invoke("skydesk:bar-status-get"),
  onAudioOutput: (cb) => subscribe("skydesk:bar-audio-output", cb),
  onRequestFrame: (cb) => subscribe("skydesk:bar-request-frame", () => cb()),
  onHistoryUpdate: (cb) => subscribe("skydesk:history-update", cb),
  onExpand: (cb) => subscribe("skydesk:bar-expand", () => cb()),
  resizeBar: (w, h) => ipcRenderer.send("skydesk:bar-resize", w, h),
  moveBar: () => {},
  resetBarPosition: async () => {},
  hideToTray: async () => {},
  quitApp: async () => {},
  sendTextCommand: async () => {},
  toggleMic: async () => {},
  stopExecution: async () => {},
  respondApproval: async () => {},
  sendAudioChunk: () => {},
  sendScreenFrame: () => {},
  suspendHotkey: async () => {},
  resumeHotkey: async () => {},
  getHistory: () => ipcRenderer.invoke("skydesk:history-get"),
  clearHistory: async () => [],
  getSettings: () => ipcRenderer.invoke("skydesk:settings-get"),
  saveSettings: async (partial) => ipcRenderer.invoke("skydesk:settings-save", partial),
  setApiKey: async () => ipcRenderer.invoke("skydesk:settings-get"),
  testApiKey: async () => ({ ok: true, message: "Preview key valid." }),
  getPlugins: () => ipcRenderer.invoke("skydesk:plugins-get"),
  togglePlugin: async () => ipcRenderer.invoke("skydesk:plugins-get"),
};

const overlayApi = {
  onOverlayEvent: (cb) => subscribe("skydesk:overlay-event", cb),
};

const pathname = typeof location !== "undefined" ? location.pathname.toLowerCase() : "";
if (pathname.endsWith("/bar.html")) {
  contextBridge.exposeInMainWorld("skydeskBar", barApi);
}
if (pathname.endsWith("/overlay.html")) {
  contextBridge.exposeInMainWorld("skydeskOverlay", overlayApi);
}
`;
  writeFileSync(preloadPath, code, "utf8");
}

const PREVIEW_SETTINGS = {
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
  hotkey: "CommandOrControl+Space",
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
  hasGeminiKey: true,
  hasOpenaiKey: false,
  hasOpenrouterKey: false,
};

const PREVIEW_PLUGINS = [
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
    connected: true,
    tools: ["read_file", "write_file", "list_directory", "search_files"],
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

const PREVIEW_HISTORY = [
  {
    id: "h-1",
    role: "user",
    text: "Show numbers on the active window and read notes.txt",
    timestamp: Date.now() - 180_000,
    provider: "gemini-live",
  },
  {
    id: "h-2",
    role: "assistant",
    text: "Displayed 5 numbered UIA controls and read notes.txt via mcp-filesystem.",
    timestamp: Date.now() - 170_000,
    provider: "gemini-live",
  },
];

const BASE_STATUS = {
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

async function installMediaStubs(win) {
  await win.webContents.executeJavaScript(`
    (() => {
      if (!navigator.mediaDevices) {
        Object.defineProperty(navigator, "mediaDevices", { value: {}, configurable: true });
      }
      navigator.mediaDevices.getUserMedia = async () => {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.value = 0.08;
        const dest = ctx.createMediaStreamDestination();
        osc.connect(gain);
        gain.connect(dest);
        osc.start();
        return dest.stream;
      };
      navigator.mediaDevices.getDisplayMedia = async () => {
        const c = document.createElement("canvas");
        c.width = 640;
        c.height = 360;
        const g = c.getContext("2d");
        g.fillStyle = "#e8eef6";
        g.fillRect(0, 0, c.width, c.height);
        return c.captureStream(1);
      };
    })();
  `);
}

async function applyPreviewBackdrop(win) {
  await win.webContents.insertCSS(`
    html, body {
      background: linear-gradient(135deg, #cfd9e8 0%, #e5dff0 48%, #d4e2ee 100%) !important;
      width: 100%;
      height: 100%;
    }
  `);
}

async function saveCapture(win, fileName) {
  await delay(140);
  const image = await win.webContents.capturePage();
  const png = image.toPNG();
  if (!png || png.length <= 1024) {
    throw new Error(`Captured PNG for ${fileName} is unexpectedly empty (${png?.length ?? 0} bytes).`);
  }
  const dest = join(OUT_DIR, fileName);
  writeFileSync(dest, png);
  return { fileName, dest, bytes: statSync(dest).size };
}

async function main() {
  await app.whenReady();
  mkdirSync(OUT_DIR, { recursive: true });

  const preloadPath = join(tmpRoot, "preview-preload.cjs");
  createPreviewPreload(preloadPath);

  let currentSettings = { ...PREVIEW_SETTINGS };
  let currentStatus = { ...BASE_STATUS };
  let barWin = null;

  session.defaultSession.setPermissionCheckHandler(() => true);
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(true));

  ipcMain.handle("skydesk:bar-status-get", () => currentStatus);
  ipcMain.handle("skydesk:settings-get", () => currentSettings);
  ipcMain.handle("skydesk:settings-save", (_ev, partial) => {
    currentSettings = { ...currentSettings, ...(partial || {}) };
    return currentSettings;
  });
  ipcMain.handle("skydesk:plugins-get", () => PREVIEW_PLUGINS);
  ipcMain.handle("skydesk:history-get", () => PREVIEW_HISTORY);
  ipcMain.on("skydesk:bar-resize", (_ev, width, height) => {
    if (!barWin || barWin.isDestroyed()) return;
    const w = Math.max(368, Math.min(760, Math.ceil(Number(width) || 368)));
    const h = Math.max(98, Math.min(760, Math.ceil(Number(height) || 98)));
    barWin.setContentSize(w, h);
  });

  barWin = new BrowserWindow({
    width: 368,
    height: 112,
    frame: false,
    transparent: false,
    backgroundColor: "#d9e2ef",
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: preloadPath,
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });

  await barWin.loadFile(DIST_BAR);
  await applyPreviewBackdrop(barWin);
  await installMediaStubs(barWin);
  await delay(120);

  const results = [];

  // 1. Idle pill
  currentStatus = { ...BASE_STATUS, mode: "idle", statusText: "Ready" };
  barWin.webContents.send("skydesk:bar-status", currentStatus);
  barWin.setContentSize(400, 108);
  await delay(140);
  results.push(await saveCapture(barWin, "01-bar-idle.png"));

  // 1b. Turn Off popover (Hide to Tray / Quit SkyDesk)
  await barWin.webContents.executeJavaScript(`
    document.querySelector('button[aria-label="Turn off or hide SkyDesk"]')?.click();
  `);
  barWin.setContentSize(400, 196);
  await delay(200);
  results.push(await saveCapture(barWin, "08-bar-turnoff-popover.png"));
  await barWin.webContents.executeJavaScript(`
    document.querySelector('button[aria-label="Turn off or hide SkyDesk"]')?.click();
  `);
  barWin.setContentSize(400, 108);
  await delay(120);

  // 1c. Collapsed floating movable orb icon (via double-click on orb)
  await barWin.webContents.executeJavaScript(`
    document.querySelector('.orb-handle')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  `);
  barWin.setContentSize(112, 112);
  await delay(220);
  results.push(await saveCapture(barWin, "09-bar-collapsed-orb.png"));
  await barWin.webContents.executeJavaScript(`
    document.querySelector('.orb-handle')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  `);
  barWin.setContentSize(400, 108);
  await delay(180);

  // 2. Active listening state with live fluid wave canvas
  currentStatus = {
    ...BASE_STATUS,
    mode: "listening",
    micActive: true,
    screenSharing: true,
    transcript: "Highlight the Save button",
    statusText: "Gemini Live · Listening",
  };
  barWin.webContents.send("skydesk:bar-status", currentStatus);
  barWin.setContentSize(476, 112);
  await delay(260);
  results.push(await saveCapture(barWin, "02-bar-listening.png"));

  // 3. Extended thinking / working pill state
  currentStatus = {
    ...BASE_STATUS,
    mode: "working",
    micActive: false,
    transcript: "Inspect active window & read notes.txt",
    statusText: "Thinking · Analyzing UIA controls…",
  };
  barWin.webContents.send("skydesk:bar-status", currentStatus);
  barWin.setContentSize(476, 112);
  results.push(await saveCapture(barWin, "03-bar-thinking-working.png"));

  // Reset to idle before opening Settings drawer
  currentStatus = { ...BASE_STATUS, mode: "idle", statusText: "Ready" };
  barWin.webContents.send("skydesk:bar-status", currentStatus);
  await delay(100);

  // Open Settings drawer via Gear button
  await barWin.webContents.executeJavaScript(`
    document.querySelector('button[aria-label="Settings and plugins"]')?.click();
  `);
  await delay(180);

  // 4. Settings -> General tab (scroll to show Window & Power card too)
  await barWin.webContents.executeJavaScript(`
    document.querySelector('button[role="tab"][id$="-tab-general"]')?.click();
  `);
  barWin.setContentSize(492, 820);
  await delay(300);
  await barWin.webContents.executeJavaScript(`
    document.querySelector('.window-power-card')?.scrollIntoView({ block: 'end' });
  `);
  await delay(120);
  results.push(await saveCapture(barWin, "04-settings-general.png"));

  // 5. Settings -> Models tab
  await barWin.webContents.executeJavaScript(`
    document.querySelector('button[role="tab"][id$="-tab-models"]')?.click();
  `);
  barWin.setContentSize(492, 540);
  await delay(320);
  results.push(await saveCapture(barWin, "05-settings-models.png"));

  // 6. Settings -> Plugins tab (with History badge visible in tab strip)
  await barWin.webContents.executeJavaScript(`
    document.querySelector('button[role="tab"][id$="-tab-plugins"]')?.click();
  `);
  barWin.setContentSize(492, 520);
  await delay(420);
  results.push(await saveCapture(barWin, "06-settings-plugins-history.png"));

  // 7. Capture transparent bar approval card and composite cleanly over the overlay scene
  await barWin.webContents.executeJavaScript(`
    document.querySelector('button[aria-label="Close settings"]')?.click();
  `);
  await delay(120);
  currentStatus = {
    ...BASE_STATUS,
    mode: "waiting_approval",
    statusText: "Approve plugin action?",
    approval: {
      id: "preview-approval-1",
      title: "Approve plugin action?",
      reason: 'Plugin "mcp-filesystem" requested "write_file", which modifies files or system state.',
      summary: "Run plugin mcp-filesystem.write_file",
      kind: "mcp-write",
      x: 520,
      y: 420,
    },
  };
  const approvalBarWin = new BrowserWindow({
    width: 492,
    height: 360,
    frame: false,
    transparent: true,
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: preloadPath,
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  await approvalBarWin.loadFile(DIST_BAR);
  await approvalBarWin.webContents.insertCSS(`
    .sheet-drawer, .approval-card {
      animation-duration: 0.001ms !important;
      animation-delay: 0s !important;
    }
  `);
  await delay(220);
  approvalBarWin.webContents.send("skydesk:bar-status", currentStatus);
  approvalBarWin.setContentSize(492, 350);
  await delay(260);
  const approvalDiag = await approvalBarWin.webContents.executeJavaScript(`
    ({ hasApi: Boolean(window.skydeskBar), alerts: document.querySelectorAll('[role="alertdialog"]').length, text: document.body.innerText.slice(0, 100) })
  `);
  console.log("Approval bar state:", JSON.stringify(approvalDiag));
  const approvalPngPath = join(tmpRoot, "approval-card.png");
  writeFileSync(approvalPngPath, (await approvalBarWin.webContents.capturePage()).toPNG());
  approvalBarWin.destroy();

  const overlayWin = new BrowserWindow({
    width: 1280,
    height: 720,
    frame: false,
    transparent: false,
    backgroundColor: "#d9e2ef",
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: preloadPath,
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  await overlayWin.loadFile(DIST_OVERLAY);
  await applyPreviewBackdrop(overlayWin);
  await overlayWin.webContents.insertCSS(`
    .mark-box, .mark-pill, .mark-line-svg, .mark-label-pointer-wrap, .number-badge-pill {
      animation-duration: 0.001ms !important;
      animation-delay: 0s !important;
    }
  `);
  await delay(200);

  // Send numbered target badges, box annotation, halo, and virtual cursor
  overlayWin.webContents.send("skydesk:overlay-event", {
    type: "numbers",
    points: [
      { x: 180, y: 310 },
      { x: 340, y: 310 },
      { x: 520, y: 420 },
      { x: 740, y: 420 },
      { x: 880, y: 560 },
    ],
  });
  overlayWin.webContents.send("skydesk:overlay-event", {
    type: "mark",
    action: "box",
    x: 470,
    y: 385,
    w: 100,
    h: 70,
    text: "Save Changes",
  });
  overlayWin.webContents.send("skydesk:overlay-event", {
    type: "halo",
    x: 520,
    y: 420,
    ok: false,
  });
  overlayWin.webContents.send("skydesk:overlay-event", {
    type: "cursor",
    x: 520,
    y: 420,
    px: 716,
    py: 306,
    screenWidth: 1280,
    screenHeight: 720,
    label: "write_file",
  });
  await delay(320);
  const overlayDiag = await overlayWin.webContents.executeJavaScript(`
    ({
      boxes: document.querySelectorAll('.mark-box').length,
      badges: document.querySelectorAll('.number-badge').length,
      halos: document.querySelectorAll('.halo').length,
      cursorVisible: !document.querySelector('.agent-cursor')?.hasAttribute('hidden'),
      cursorCls: document.querySelector('.agent-cursor')?.className
    })
  `);
  console.log("Overlay DOM state:", JSON.stringify(overlayDiag));
  const overlayPngPath = join(tmpRoot, "overlay-scene.png");
  writeFileSync(overlayPngPath, (await overlayWin.webContents.capturePage()).toPNG());
  overlayWin.destroy();

  const compositeHtmlPath = join(tmpRoot, "composite.html");
  writeFileSync(
    compositeHtmlPath,
    `<!doctype html><html><body style="margin:0;width:1280px;height:720px;overflow:hidden;position:relative;background:#d9e2ef;">
      <img src="overlay-scene.png" style="position:absolute;inset:0;width:1280px;height:720px;" />
      <img src="approval-card.png" style="position:absolute;top:0;left:50%;transform:translateX(-50%);width:492px;height:360px;" />
    </body></html>`,
    "utf8",
  );
  const compositeWin = new BrowserWindow({
    width: 1280,
    height: 720,
    frame: false,
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  await compositeWin.loadFile(compositeHtmlPath);
  results.push(await saveCapture(compositeWin, "07-overlay-targets-and-approval.png"));
  compositeWin.destroy();
  barWin.destroy();

  for (const r of results) {
    console.log(`Captured ${r.fileName} (${r.bytes} bytes) -> ${r.dest}`);
  }
}

function cleanupTempDir() {
  try {
    rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 2, retryDelay: 40 });
  } catch {
    // Windows Electron holds Chromium userData file locks until process exit; ignore EPERM on disposable tmpdir.
  }
}

main()
  .then(() => {
    cleanupTempDir();
    app.exit(0);
  })
  .catch((err) => {
    console.error("UI preview capture failed:", err);
    cleanupTempDir();
    app.exit(1);
  });
