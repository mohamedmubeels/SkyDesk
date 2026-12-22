import { launchAction } from "./core/windows-apps";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  app,
  clipboard,
  ClipboardItem,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  nativeImage,
  safeStorage,
  shell,
  screen,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import {
  ActionCancelledError,
  ActionExecutor,
  DEFAULT_HOTKEY,
  KeyVaultStore,
  LocalOcrEngine,
  McpPluginHost,
  clampNorm,
  closeUiaWorker,
  createWin32Driver,
  findControlByName,
  formatAgentError,
  physicalToNormalized,
  prewarmUiaWorker,
  scrubSecrets,
  snapshotActiveWindow,
  validateHotkeyAccelerator,
  type NumberedTarget,
  type ScreenAdapter,
  type SecretProvider,
  type UiaControl,
  type Win32Driver,
} from "./core";
import { billingPages, openRouterCredit } from "./core/usage";
import { IPC_CHANNELS } from "./shared/ipc";
import type {
  AppSettings,
  BarStatusPayload,
  DesktopAction,
  PluginStatus,
} from "./shared/types";
import { WindowManager, selectPrimaryScreenSource } from "./windows/window-manager";
import {
  LiveAgentController,
  resolveEffectiveModel,
  testProviderApiKey,
  type AgentNumberedControl,
} from "./core/live-agent";

export { ActionExecutor, ActionCancelledError, type NumberedTarget, type ScreenAdapter };

const APP_USER_MODEL_ID = "com.skydesk.windows";

const REGION_PRESETS: Record<string, { x: number; y: number; label: string }> = {
  center: { x: 500, y: 500, label: "Screen Center" },
  middle: { x: 500, y: 500, label: "Screen Center" },
  "top left": { x: 140, y: 140, label: "Top Left" },
  "top-left": { x: 140, y: 140, label: "Top Left" },
  "top right": { x: 860, y: 140, label: "Top Right" },
  "top-right": { x: 860, y: 140, label: "Top Right" },
  "bottom left": { x: 140, y: 860, label: "Bottom Left" },
  "bottom-left": { x: 140, y: 860, label: "Bottom Left" },
  "bottom right": { x: 860, y: 860, label: "Bottom Right" },
  "bottom-right": { x: 860, y: 860, label: "Bottom Right" },
  top: { x: 500, y: 110, label: "Top Edge" },
  bottom: { x: 500, y: 890, label: "Bottom Edge" },
  left: { x: 140, y: 500, label: "Left Side" },
  right: { x: 860, y: 500, label: "Right Side" },
};

function resolvePluginsManifestPath(): string {
  const candidates = [
    path.join(__dirname, "../plugins/registry.json"),
    path.join(app.getAppPath(), "plugins/registry.json"),
    path.join(process.cwd(), "plugins/registry.json"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

function getDisplayForPhysicalPoint(phys: { x: number; y: number }): Electron.Display {
  const dip = process.platform === "win32" ? screen.screenToDipPoint(phys) : phys;
  return screen.getDisplayNearestPoint(dip);
}

const SAFE_FRAME_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]{1,4000000}$/i;

interface ResolvedTarget {
  x: number;
  y: number;
  physX?: number;
  physY?: number;
  displayBounds?: Electron.Rectangle;
  w?: number;
  h?: number;
  label: string;
}

function parseCoordinatePair(raw: string): { x: number; y: number } | null {
  const match = raw.trim().match(/^(\d{1,4})\s*[,\s]\s*(\d{1,4})$/);
  if (!match) return null;
  const x = Number(match[1]);
  const y = Number(match[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: clampNorm(x), y: clampNorm(y) };
}

function buildOverlayBoxForRegion(x: number, y: number, label: string): DesktopAction[] {
  const boxW = 180;
  const boxH = 120;
  return [
    { type: "move", x, y, label },
    {
      type: "annotate",
      kind: "box",
      x: Math.max(0, x - Math.round(boxW / 2)),
      y: Math.max(0, y - Math.round(boxH / 2)),
      w: boxW,
      h: boxH,
      text: label,
    },
    { type: "done", summary: `Highlighted ${label}` },
  ];
}

async function resolveUiaOrOcrTarget(
  query: string,
  deps: {
    windowManager: WindowManager;
    driver: Win32Driver | null;
    ocrEngine: LocalOcrEngine;
    settings: AppSettings;
    signal?: AbortSignal;
  },
): Promise<ResolvedTarget | null> {
  const { windowManager, driver, ocrEngine, settings, signal } = deps;
  signal?.throwIfAborted();

  if (driver && settings.enabledPlugins["win32-uia"] !== false) {
    const rel = windowManager.releaseFocusWithDetails(driver);
    if (rel.changedFocus) await delay(40, undefined, { signal });
    const snap = await snapshotActiveWindow(process.pid, 2200).catch(() => null);
    signal?.throwIfAborted();
    const ctrl = findControlByName(snap, query);
    if (ctrl) {
      const physX = Math.round(ctrl.x + ctrl.width / 2);
      const physY = Math.round(ctrl.y + ctrl.height / 2);
      const targetDisplay = getDisplayForPhysicalPoint({ x: physX, y: physY });
      const topLeft = physicalToNormalized(ctrl.x, ctrl.y, targetDisplay.bounds);
      const bottomRight = physicalToNormalized(
        ctrl.x + ctrl.width,
        ctrl.y + ctrl.height,
        targetDisplay.bounds,
      );
      return {
        x: Math.round((topLeft.x + bottomRight.x) / 2),
        y: Math.round((topLeft.y + bottomRight.y) / 2),
        physX,
        physY,
        displayBounds: targetDisplay.bounds,
        w: Math.max(12, bottomRight.x - topLeft.x),
        h: Math.max(12, bottomRight.y - topLeft.y),
        label: ctrl.name || query,
      };
    }
  }

  if (settings.enabledPlugins["local-ocr"] !== false) {
    const targetDisplay = windowManager.getActiveCaptureDisplay();
    const scale = targetDisplay.scaleFactor || 1;
    const rawW = Math.max(1, Math.round(targetDisplay.size.width * scale));
    const rawH = Math.max(1, Math.round(targetDisplay.size.height * scale));
    const capScale = rawW * rawH > 8_000_000 ? Math.sqrt(8_000_000 / (rawW * rawH)) : 1;
    const captureSize = {
      width: Math.max(1, Math.floor(rawW * capScale)),
      height: Math.max(1, Math.floor(rawH * capScale)),
    };
    const needPark = !windowManager.isContentProtected();
    let parked = needPark ? windowManager.parkBarForCapture() : false;
    try {
      if (parked) await delay(50, undefined, { signal });
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: captureSize,
      });
      signal?.throwIfAborted();
      // Restore before potentially slow OCR on the captured bitmap.
      if (parked) {
        windowManager.restoreBar();
        parked = false;
      }
      const source = selectPrimaryScreenSource(sources, targetDisplay.id, driver);
      if (!source || source.thumbnail.isEmpty()) return null;
      const { width, height } = source.thumbnail.getSize();
      const bitmap = source.thumbnail.toBitmap();
      const match =
        (await ocrEngine.findLabelNormalized(bitmap, width, height, query, { isBgra: true })) ??
        (await ocrEngine.findLabelNormalized(bitmap, width, height, query, {
          isBgra: true,
          brightTextOnDark: true,
        }));
      signal?.throwIfAborted();
      if (match) {
        return {
          x: match.x,
          y: match.y,
          displayBounds: targetDisplay.bounds,
          w: Math.max(16, match.width),
          h: Math.max(14, match.height),
          label: match.text,
        };
      }
    } finally {
      if (parked) windowManager.restoreBar();
    }
  }

  return null;
}

async function inspectExternalWindowControls(deps: {
  windowManager: WindowManager;
  driver: Win32Driver | null;
  settings: AppSettings;
  signal?: AbortSignal;
}): Promise<{
  title: string;
  controls: AgentNumberedControl[];
  visibleText?: string[];
  chosen: UiaControl[];
  displayBounds: Electron.Rectangle;
} | null> {
  if (!deps.driver || deps.settings.enabledPlugins["win32-uia"] === false) {
    return null;
  }
  const rel = deps.windowManager.releaseFocusWithDetails(deps.driver);
  if (rel.changedFocus) await delay(40, undefined, { signal: deps.signal });
  const snap = await snapshotActiveWindow(process.pid, 2500).catch(() => null);
  deps.signal?.throwIfAborted();
  if (!snap || snap.controls.length === 0) {
    return {
      title: snap?.title ?? "",
      visibleText: snap?.visibleText,
      controls: [],
      chosen: [],
      displayBounds: screen.getPrimaryDisplay().bounds,
    };
  }
  const chosen = snap.controls.slice(0, 24);
  const firstPhys = {
    x: Math.round(chosen[0].x + chosen[0].width / 2),
    y: Math.round(chosen[0].y + chosen[0].height / 2),
  };
  const displayBounds = getDisplayForPhysicalPoint(firstPhys).bounds;
  // A single overlay uses one display's coordinate space. Never clamp a
  // control from an adjacent monitor onto its edge.
  const visible = chosen.filter((ctrl) => {
    const point = { x: Math.round(ctrl.x + ctrl.width / 2), y: Math.round(ctrl.y + ctrl.height / 2) };
    const bounds = getDisplayForPhysicalPoint(point).bounds;
    return bounds.x === displayBounds.x && bounds.y === displayBounds.y;
  });
  const controls: AgentNumberedControl[] = visible.map((ctrl, idx) => {
    const physX = Math.round(ctrl.x + ctrl.width / 2);
    const physY = Math.round(ctrl.y + ctrl.height / 2);
    const norm = physicalToNormalized(physX, physY, displayBounds);
    return {
      n: idx + 1,
      name: ctrl.name || ctrl.role || `Control ${idx + 1}`,
      controlType: ctrl.role,
      x: norm.x,
      y: norm.y,
    };
  });
  return { title: snap.title, visibleText: snap.visibleText, controls, chosen: visible, displayBounds };
}

async function capturePrimaryScreenDataUrl(
  driver: Win32Driver | null,
  windowManager: WindowManager | null,
  signal?: AbortSignal,
): Promise<string | null> {
  const targetDisplay = windowManager?.getActiveCaptureDisplay() ?? screen.getPrimaryDisplay();
  const scale = targetDisplay.scaleFactor || 1;
  const rawW = Math.max(1, Math.round(targetDisplay.size.width * scale));
  const rawH = Math.max(1, Math.round(targetDisplay.size.height * scale));
  const maxEdgeScale = Math.min(1, 1024 / Math.max(rawW, rawH));
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: {
      width: Math.max(1, Math.floor(rawW * maxEdgeScale)),
      height: Math.max(1, Math.floor(rawH * maxEdgeScale)),
    },
  });
  signal?.throwIfAborted();
  const source = selectPrimaryScreenSource(sources, targetDisplay.id, driver);
  if (!source || source.thumbnail.isEmpty()) return null;
  return `data:image/jpeg;base64,${source.thumbnail.toJPEG(72).toString("base64")}`;
}

async function executeBoundTargetBox(
  query: string,
  rawInput: string,
  summaryVerb: "Highlighted" | "Found",
  notFoundReply: (safeQuery: string) => string,
  deps: {
    executor: ActionExecutor;
    windowManager: WindowManager;
    driver: Win32Driver | null;
    keyVault: KeyVaultStore;
    ocrEngine: LocalOcrEngine;
    onUpdateStatus: (patch: Partial<BarStatusPayload>) => void;
    signal?: AbortSignal;
  },
  settings: AppSettings,
): Promise<void> {
  const found = await resolveUiaOrOcrTarget(query, {
    windowManager: deps.windowManager,
    driver: deps.driver,
    ocrEngine: deps.ocrEngine,
    settings,
    signal: deps.signal,
  });
  if (found) {
    const boxW = found.w ?? 140;
    const boxH = found.h ?? 60;
    const moveAction = deps.executor.bindExactPoint(
      { type: "move", x: found.x, y: found.y, label: found.label },
      found.physX,
      found.physY,
      found.displayBounds,
    );
    const annotateAction = deps.executor.bindDisplayBounds(
      {
        type: "annotate",
        kind: "box",
        x: Math.max(0, found.x - Math.round(boxW / 2)),
        y: Math.max(0, found.y - Math.round(boxH / 2)),
        w: boxW,
        h: boxH,
        text: found.label,
      },
      found.displayBounds,
    );
    await deps.executor.executeBatch(
      [
        moveAction,
        annotateAction,
        { type: "done", summary: `${summaryVerb} "${found.label}"` },
      ],
      rawInput,
      deps.signal,
    );
    return;
  }
  const safeQuery = scrubSecrets(query);
  deps.onUpdateStatus({
    mode: "done",
    transcript: scrubSecrets(rawInput),
    reply: notFoundReply(safeQuery),
    statusText: `Not found: ${safeQuery}`,
    approval: null,
  });
}

async function dispatchLocalCommand(
  rawInput: string,
  deps: {
    executor: ActionExecutor;
    windowManager: WindowManager;
    driver: Win32Driver | null;
    keyVault: KeyVaultStore;
    ocrEngine: LocalOcrEngine;
    onUpdateStatus: (patch: Partial<BarStatusPayload>) => void;
    signal?: AbortSignal;
  },
): Promise<boolean> {
  const input = rawInput.trim();
  const lower = input.toLowerCase();
  const settings = deps.keyVault.loadSettings();

  if (/^(clear|clear overlay|clear marks|hide marks|hide overlay)$/i.test(lower)) {
    await deps.executor.executeBatch(
      [{ type: "clear_annotations" }, { type: "done", summary: "Overlay cleared." }],
      input,
      deps.signal,
    );
    return true;
  }

  if (/^(help|commands|\?)$/i.test(lower)) {
    const helpReply =
      'Local commands: "demo cursor", "open calculator", "open notepad", "open chrome", "open settings", "highlight center", "scroll down", "scroll up", "show numbers", "find <label>", "type <text>", "press <keys>", "clear".';
    deps.onUpdateStatus({
      mode: "done",
      transcript: scrubSecrets(input),
      reply: helpReply,
      statusText: "Local commands ready",
      approval: null,
    });
    return true;
  }

  if (/^(demo|demo cursor|test cursor)$/i.test(lower)) {
    await deps.executor.executeBatch(
      [
        { type: "move", x: 300, y: 350, label: "SkyDesk" },
        { type: "wait", ms: 160 },
        { type: "move", x: 500, y: 500, label: "Center" },
        {
          type: "annotate",
          kind: "box",
          x: 420,
          y: 440,
          w: 160,
          h: 120,
          text: `${settings.assistantName} Target`,
        },
        { type: "done", summary: "Cursor demo complete." },
      ],
      input,
      deps.signal,
    );
    return true;
  }

  const openMatch = input.match(/^(?:open|launch|start)\s+(.+)$/i);
  if (openMatch && !/\s+(?:and|then)\s+/i.test(openMatch[1])) {
    await deps.executor.executeBatch([launchAction(openMatch[1])], input, deps.signal);
    return true;
  }

  const scrollMatch = lower.match(/^(?:scroll|page)\s+(down|up)(?:\s+(\d+|a lot))?$/i);
  if (scrollMatch) {
    const dir = scrollMatch[1].toLowerCase() === "up" ? -1 : 1;
    const rawAmt = scrollMatch[2]?.toLowerCase();
    const mag = rawAmt === "a lot" ? 10 : rawAmt ? Math.min(25, Math.max(1, Number(rawAmt))) : lower.startsWith("page") ? 10 : 5;
    await deps.executor.executeBatch([{ type: "scroll", dy: dir * mag }], input, deps.signal);
    return true;
  }

  if (/^(?:show\s+)?numbers$/i.test(lower)) {
    deps.windowManager.clearOverlay();
    const inspected = await inspectExternalWindowControls({
      windowManager: deps.windowManager,
      driver: deps.driver,
      settings,
      signal: deps.signal,
    });
    if (!inspected) {
      deps.onUpdateStatus({
        mode: "error",
        transcript: scrubSecrets(input),
        reply: "Windows UI Automation is unavailable.",
        statusText: "UIA unavailable",
        approval: null,
      });
      return true;
    }
    if (inspected.chosen.length === 0) {
      deps.onUpdateStatus({
        mode: "done",
        transcript: scrubSecrets(input),
        reply: "No interactive controls found in the active window.",
        statusText: "No controls found",
        approval: null,
      });
      return true;
    }
    const { chosen, displayBounds } = inspected;
    const targets: NumberedTarget[] = chosen.map((ctrl) => {
      const physX = Math.round(ctrl.x + ctrl.width / 2);
      const physY = Math.round(ctrl.y + ctrl.height / 2);
      const norm = physicalToNormalized(physX, physY, displayBounds);
      return { control: ctrl, physX, physY, normX: norm.x, normY: norm.y, displayBounds };
    });
    deps.executor.setNumberedTargets(targets);
    const points = targets.map((t) => ({ x: t.normX, y: t.normY }));
    const numbersAction = deps.executor.bindDisplayBounds(
      { type: "numbers", points },
      displayBounds,
    );
    await deps.executor.executeBatch([numbersAction], input, deps.signal);
    return true;
  }

  const numClickMatch = lower.match(/^(?:click\s+)?(\d{1,2})$/);
  if (numClickMatch && deps.executor.getNumberedTargets().length > 0) {
    const index = Number(numClickMatch[1]) - 1;
    const target = deps.executor.getNumberedTargets()[index];
    if (!target) {
      deps.onUpdateStatus({
        mode: "error",
        transcript: scrubSecrets(input),
        reply: `Control #${numClickMatch[1]} is out of range.`,
        statusText: "Invalid number",
        approval: null,
      });
      return true;
    }
    const clickAction = deps.executor.bindExactPoint(
      {
        type: "click",
        x: target.normX,
        y: target.normY,
        target: target.control.name || `#${index + 1}`,
      },
      target.physX,
      target.physY,
      target.displayBounds,
    );
    const res = await deps.executor.executeBatch(
      [clickAction, { type: "clear_annotations" }],
      input,
      deps.signal,
    );
    if (res.ok) {
      deps.executor.clearNumberedTargets();
    }
    return true;
  }

  const highlightMatch = input.match(/^(?:highlight|mark)\s+(.+)$/i);
  if (highlightMatch) {
    const target = highlightMatch[1].trim();
    const preset = REGION_PRESETS[target.toLowerCase()];
    if (preset) {
      await deps.executor.executeBatch(
        buildOverlayBoxForRegion(preset.x, preset.y, preset.label),
        input,
        deps.signal,
      );
      return true;
    }
    const coords = parseCoordinatePair(target);
    if (coords) {
      await deps.executor.executeBatch(
        buildOverlayBoxForRegion(coords.x, coords.y, `(${coords.x}, ${coords.y})`),
        input,
        deps.signal,
      );
      return true;
    }
    await executeBoundTargetBox(
      target,
      input,
      "Highlighted",
      (safe) => `Could not locate "${safe}" to highlight.`,
      deps,
      settings,
    );
    return true;
  }

  const findMatch = input.match(/^(?:find|locate)\s+(.+)$/i);
  if (findMatch) {
    const query = findMatch[1].trim();
    await executeBoundTargetBox(
      query,
      input,
      "Found",
      (safe) => `Could not find "${safe}" on the screen.`,
      deps,
      settings,
    );
    return true;
  }

  const moveMatch = input.match(/^(?:move(?:\s+to)?|point(?:\s+to)?)\s+(.+)$/i);
  if (moveMatch) {
    const target = moveMatch[1].trim();
    const preset = REGION_PRESETS[target.toLowerCase()];
    if (preset) {
      await deps.executor.executeBatch(
        [{ type: "move", x: preset.x, y: preset.y, label: preset.label }],
        input,
        deps.signal,
      );
      return true;
    }
    const coords = parseCoordinatePair(target);
    if (coords) {
      await deps.executor.executeBatch(
        [{ type: "move", x: coords.x, y: coords.y, label: `(${coords.x}, ${coords.y})` }],
        input,
        deps.signal,
      );
      return true;
    }
  }

  const clickMatch = input.match(/^(double[- ]click|right[- ]click|click)\s+(.+)$/i);
  if (clickMatch) {
    const verb = clickMatch[1].toLowerCase();
    const actionType: "click" | "double_click" | "right_click" = verb.startsWith("double")
      ? "double_click"
      : verb.startsWith("right")
        ? "right_click"
        : "click";
    const target = clickMatch[2].trim();
    const coords = parseCoordinatePair(target);
    if (coords) {
      await deps.executor.executeBatch(
        [{ type: actionType, x: coords.x, y: coords.y }],
        input,
        deps.signal,
      );
      return true;
    }
    const found = await resolveUiaOrOcrTarget(target, {
      windowManager: deps.windowManager,
      driver: deps.driver,
      ocrEngine: deps.ocrEngine,
      settings,
      signal: deps.signal,
    });
    if (found) {
      const clickAction = deps.executor.bindExactPoint(
        { type: actionType, x: found.x, y: found.y, target: found.label },
        found.physX,
        found.physY,
        found.displayBounds,
      );
      await deps.executor.executeBatch([clickAction], input, deps.signal);
      return true;
    }
    deps.onUpdateStatus({
      mode: "done",
      transcript: scrubSecrets(input),
      reply: `Could not locate "${scrubSecrets(target)}" to click.`,
      statusText: `Target not found`,
      approval: null,
    });
    return true;
  }

  const labelMatch = input.match(/^(?:label|annotate)\s+(.+)$/i);
  if (labelMatch) {
    const text = labelMatch[1].trim();
    await deps.executor.executeBatch(
      [{ type: "annotate", kind: "label", x: 500, y: 500, text }],
      input,
      deps.signal,
    );
    return true;
  }

  const typeMatch = input.match(/^type\s+(.+)$/i);
  if (typeMatch) {
    await deps.executor.executeBatch([{ type: "type", text: typeMatch[1] }], input, deps.signal);
    return true;
  }

  const pressMatch = input.match(/^(?:press|hotkey|shortcut)\s+(.+)$/i);
  if (pressMatch) {
    await deps.executor.executeBatch(
      [{ type: "key", keys: pressMatch[1].trim() }],
      input,
      deps.signal,
    );
    return true;
  }

  return false;
}

if (process.platform === "win32") {
  app.setAppUserModelId(APP_USER_MODEL_ID);
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  let windowManager: WindowManager | null = null;
  let keyVault: KeyVaultStore | null = null;
  let mcpHost: McpPluginHost | null = null;
  let ocrEngine: LocalOcrEngine | null = null;
  let driver: Win32Driver | null = null;
  let executor: ActionExecutor | null = null;
  let liveAgent: LiveAgentController | null = null;
  let isQuitting = false;
  let cleanupPromise: Promise<void> | null = null;
  let cleanupCompleted = false;
  let commandSeq = 0;
  let localCmdAbort: AbortController | null = null;
  let activeCommandRun: Promise<void> | null = null;
  let latestScreenFrame: { dataUrl: string; at: number } | null = null;
  let startupHotkeyError: string | undefined;
  let settingsMutex: Promise<unknown> = Promise.resolve();
  const screenFrameWaiters: Array<(dataUrl: string) => void> = [];

  const clearFrameCacheAndWaiters = () => {
    latestScreenFrame = null;
    if (screenFrameWaiters.length > 0) {
      const waiters = screenFrameWaiters.splice(0, screenFrameWaiters.length);
      for (const resolveWaiter of waiters) resolveWaiter("");
    }
  };

  const arePluginMapsEqual = (a: Record<string, boolean>, b: Record<string, boolean>): boolean => {
    const keysA = Object.keys(a).sort();
    const keysB = Object.keys(b).sort();
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k, i) => k === keysB[i] && a[k] === b[k]);
  };

  const recordHistory = (role: "user" | "assistant", text: string) => {
    if (!keyVault || !text.trim()) return;
    const provider = keyVault.loadSettings().provider;
    const next = keyVault.appendHistory({ role, text, timestamp: Date.now(), provider });
    windowManager?.sendBarHistory(next);
  };

  const barState: BarStatusPayload = {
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

  const syncEscapeAndTray = () => {
    if (!windowManager) return;
    const name = barState.assistantName || "SkyDesk";
    // Only arm OS-wide Escape during active automation or non-passive live mic calls — never passive wake standby or idle annotations.
    const isActive =
      barState.mode !== "waiting_approval" &&
      (barState.mode === "working" ||
        (barState.mode === "listening" && barState.micActive && !barState.wakeListening));

    if (isActive) {
      windowManager.armDoubleEscape();
    } else {
      windowManager.disarmDoubleEscape();
    }

    if (barState.mode === "waiting_approval") {
      windowManager.setTrayTooltip(`${name} · Waiting for approval`);
    } else if (barState.mode === "working") {
      windowManager.setTrayTooltip(`${name} · Working`);
    } else if (barState.wakeListening && barState.micActive && barState.mode === "idle") {
      windowManager.setTrayTooltip(`${name} · Wake standby`);
    } else if (barState.micActive || barState.mode === "listening") {
      windowManager.setTrayTooltip(`${name} · Listening`);
    } else {
      windowManager.setTrayTooltip(name);
    }
  };

  const updateBarStatus = (patch: Partial<BarStatusPayload>) => {
    if (patch.micActive === false) {
      clearFrameCacheAndWaiters();
      windowManager?.releaseCaptureDisplay();
    }
    Object.assign(barState, patch);
    windowManager?.sendBarStatus({ ...barState });
    syncEscapeAndTray();
  };

  const emergencyStop = (reason = "Stopped.") => {
    commandSeq += 1;
    localCmdAbort?.abort(new Error(reason));
    localCmdAbort = null;
    clearFrameCacheAndWaiters();
    liveAgent?.stopVoiceSession({ fromEmergency: true });
    executor?.cancel(reason, { fromEmergency: true });
    executor?.clearNumberedTargets();
    const isPaused = reason.startsWith("Paused · ");
    updateBarStatus({
      mode: isPaused ? "paused" : "idle",
      micActive: false,
      wakeListening: false,
      screenSharing: false,
      approval: null,
      statusText: reason,
      reply: reason === "Stopped." ? "" : reason,
    });
    windowManager?.clearOverlay();
    windowManager?.restoreBar();
  };

  const toggleMicState = (requested?: boolean, errorReason?: string) => {
    const nextMic = typeof requested === "boolean" ? requested : !barState.micActive;
    if (nextMic) {
      if (windowManager) {
        const bar = windowManager.getBarWindow();
        if (bar && !bar.isDestroyed() && !bar.isVisible()) {
          windowManager.showBar(false);
        }
        windowManager.sendBarExpand();
      }
      // Only publish micActive after the live provider and its key are validated.
      // A transient true here also starts display capture in the renderer.
      if (!executor?.isRunning()) updateBarStatus({ reply: "", transcript: "", statusText: "Connecting…" });
      void liveAgent?.startVoiceSession().catch((err) => {
        const msg = formatAgentError(err);
        updateBarStatus({
          micActive: false,
          wakeListening: false,
          screenSharing: false,
          mode: "error",
          statusText: msg,
          reply: msg,
        });
      });
    } else if (errorReason && errorReason.trim()) {
      clearFrameCacheAndWaiters();
      liveAgent?.stopVoiceSession();
      updateBarStatus({
        micActive: false,
        wakeListening: false,
        screenSharing: false,
        mode: executor?.isRunning() ? barState.mode : "error",
        statusText: scrubSecrets(errorReason.trim()),
      });
    } else {
      clearFrameCacheAndWaiters();
      liveAgent?.stopVoiceSession();
      updateBarStatus({
        micActive: false,
        wakeListening: false,
        screenSharing: false,
        mode: executor?.isRunning()
          ? barState.mode
          : barState.mode === "error"
            ? "error"
            : "idle",
        statusText: executor?.isRunning()
          ? barState.statusText
          : barState.mode === "error"
            ? barState.statusText
            : "Ready",
      });
    }
  };

  const isFromBarMainFrame = (event: IpcMainEvent | IpcMainInvokeEvent): boolean => {
    const bar = windowManager?.getBarWindow();
    if (!bar || bar.isDestroyed()) return false;
    return (
      event.sender === bar.webContents &&
      event.senderFrame !== null &&
      event.senderFrame === bar.webContents.mainFrame
    );
  };

  const runCleanupAsync = (): Promise<void> => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      commandSeq += 1;
      localCmdAbort?.abort(new Error("Shutting down."));
      localCmdAbort = null;
      liveAgent?.dispose();
      const cancelPromise = executor?.cancelAndWait("Shutting down.", { fromEmergency: true }) ?? Promise.resolve();
      windowManager?.dispose();
      try {
        globalShortcut.unregisterAll();
      } catch {
        // Ignore
      }
      try {
        closeUiaWorker();
      } catch {
        // Ignore
      }
      await Promise.race([
        Promise.allSettled([
          cancelPromise,
          mcpHost?.dispose() ?? Promise.resolve(),
          ocrEngine?.destroy() ?? Promise.resolve(),
        ]),
        delay(2300),
      ]);
    })();
    return cleanupPromise;
  };

  app.on("second-instance", () => {
    windowManager?.showBar(true);
    windowManager?.sendBarExpand();
  });

  app.on("before-quit", () => {
    isQuitting = true;
  });

  app.on("window-all-closed", () => {
    if (!isQuitting) {
      app.quit();
    }
  });

  app.on("will-quit", (event) => {
    isQuitting = true;
    if (!cleanupCompleted) {
      event.preventDefault();
      void runCleanupAsync().finally(() => {
        cleanupCompleted = true;
        app.quit();
      });
    }
  });

  void app.whenReady().then(() => {
    keyVault = new KeyVaultStore(app.getPath("userData"), safeStorage);
    mcpHost = new McpPluginHost(resolvePluginsManifestPath());
    ocrEngine = new LocalOcrEngine();

    if (process.platform === "win32") {
      try {
        driver = createWin32Driver();
        prewarmUiaWorker();
      } catch (err) {
        console.warn("Win32Driver initialization skipped:", err instanceof Error ? err.message : err);
        driver = null;
      }
    }

    const initialSettings = keyVault.loadSettings();
    barState.assistantName = initialSettings.assistantName;
    mcpHost.loadManifest();
    void mcpHost.initialize(initialSettings.enabledPlugins, [app.getPath("documents"), app.getPath("desktop")]).catch((err) => {
      console.warn("MCP plugin initialization failed:", err instanceof Error ? err.message : err);
    });

    let copyingScreen = false;
    windowManager = new WindowManager({
      onCopyScreen: async () => {
        if (copyingScreen || !windowManager || windowManager.isContentProtected()) return;
        copyingScreen = true;
        try {
          const display = windowManager.getActiveCaptureDisplay();
          await delay(3000);
          if (isQuitting || windowManager.isContentProtected()) return;
          const sources = await desktopCapturer.getSources({
            types: ["screen"],
            thumbnailSize: {
              width: Math.round(display.size.width * display.scaleFactor),
              height: Math.round(display.size.height * display.scaleFactor),
            },
          });
          const source = sources.find(s => s.display_id === String(display.id))
            ?? (sources.length === 1 && !sources[0].display_id ? sources[0] : undefined);
          if (isQuitting || windowManager.isContentProtected()) return;
          if (!source || source.thumbnail.isEmpty()) throw new Error("Display unavailable");
          const png = new Blob([new Uint8Array(source.thumbnail.toPNG())], { type: "image/png" });
          await clipboard.write([new ClipboardItem({ "image/png": png })]);
          updateBarStatus({ statusText: "Screenshot copied · Paste with Ctrl+V" });
        } catch {
          updateBarStatus({ statusText: "Could not copy screen · Try Windows Snipping Tool" });
        } finally {
          copyingScreen = false;
        }
      },
      onShowBar: () => {
        windowManager?.showBar(true);
        windowManager?.sendBarExpand();
      },
      onToggleListening: () => toggleMicState(),
      onStopAction: () => emergencyStop("Stopped."),
      onEmergencyAbort: () => emergencyStop("Emergency stop (Esc Esc)"),
      onQuit: () => {
        isQuitting = true;
        app.quit();
      },
      canEmergencyAbort: () =>
        barState.mode !== "waiting_approval" &&
        (barState.mode === "working" ||
          (barState.mode === "listening" && barState.micActive && !barState.wakeListening)),
      onBarReady: () => {
        windowManager?.sendBarStatus({ ...barState });
      },
      onBarClosed: () => {
        if (!isQuitting) {
          app.quit();
        }
      },
      onDisplayChanged: () => {
        clearFrameCacheAndWaiters();
        liveAgent?.clearInspectedDisplay();
        if (executor?.isRunning() || localCmdAbort) {
          emergencyStop("Paused · Display configuration changed.");
        } else if (windowManager?.isOverlayVisible()) {
          windowManager.clearOverlay();
        }
      },
      onOverlayVisibilityChange: () => {
        syncEscapeAndTray();
      },
      onOverlayCleared: () => {
        executor?.clearNumberedTargets();
        syncEscapeAndTray();
      },
    });

    // ActionExecutor (./core/action-executor) clicks with { skipGlide: true } after glideTo.
    executor = new ActionExecutor({
      windowManager,
      driver,
      keyVault,
      mcpHost,
      onUpdateStatus: (patch) => {
        // A takeover must also cancel the model turn. Otherwise the failed
        // tool result can cause a retry after the user has taken control.
        if (patch.mode === "paused") {
          emergencyStop(patch.statusText || "Paused · Input interrupted");
          return;
        }
        updateBarStatus(patch);
      },
      isMicActive: () => barState.micActive,
      onApprovalDeclined: () => emergencyStop("Action cancelled."),
    });

    const captureScreenFrameForAgent = async (
      signal?: AbortSignal,
      options?: { forceFresh?: boolean },
    ): Promise<string | null> => {
      signal?.throwIfAborted();
      if (!options?.forceFresh && latestScreenFrame && Date.now() - latestScreenFrame.at < 350) {
        return latestScreenFrame.dataUrl;
      }
      // Only ask the renderer video track when screen sharing is already live (avoids 220ms stalls on cold start).
      if (windowManager && barState.screenSharing) {
        const waited = await new Promise<string | null>((resolve) => {
          let settled = false;
          const finish = (val: string | null) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            const idx = screenFrameWaiters.indexOf(onFrame);
            if (idx >= 0) screenFrameWaiters.splice(idx, 1);
            signal?.removeEventListener("abort", onAbort);
            resolve(val || null);
          };
          const onFrame = (url: string) => finish(url);
          const onAbort = () => finish(null);
          const timer = setTimeout(() => finish(null), 220);
          screenFrameWaiters.push(onFrame);
          signal?.addEventListener("abort", onAbort, { once: true });
          windowManager?.sendBarRequestFrame();
        });
        if (waited) return waited;
      }
      signal?.throwIfAborted();
      return await capturePrimaryScreenDataUrl(driver, windowManager, signal).catch(() => null);
    };

    liveAgent = new LiveAgentController({
      keyVault,
      mcpHost,
      executor,
      windowManager,
      onUpdateStatus: updateBarStatus,
      onHistoryEntry: recordHistory,
      isPauseBlocked: () => barState.mode === "waiting_approval" || Boolean(executor?.isRunning()),
      captureScreenFrame: captureScreenFrameForAgent,
      readSharedFrame: async (frame) => {
        if (!ocrEngine || keyVault!.loadSettings().enabledPlugins["local-ocr"] === false) return "";
        const image = nativeImage.createFromDataURL(frame);
        const { width, height } = image.getSize();
        if (!width || !height || width * height > 4_000_000) return "";
        const words = await ocrEngine.readWords(image.toBitmap(), width, height, { isBgra: true });
        return words.filter(w => w.confidence >= 0.65).map(w => w.text).join(" ");
      },
      resolveTarget: (query, signal) =>
        resolveUiaOrOcrTarget(query, {
          windowManager: windowManager!,
          driver,
          ocrEngine: ocrEngine!,
          settings: keyVault!.loadSettings(),
          signal,
        }),
      inspectActiveWindow: async (signal) => {
        const inspected = await inspectExternalWindowControls({
          windowManager: windowManager!,
          driver,
          settings: keyVault!.loadSettings(),
          signal,
        });
        return {
          title: inspected?.title ?? "",
          visibleText: inspected?.visibleText,
          controls: inspected?.controls ?? [],
          displayBounds: inspected?.displayBounds,
        };
      },
      showNumberedControls: async (taskLabel, signal) => {
        windowManager!.clearOverlay();
        const inspected = await inspectExternalWindowControls({
          windowManager: windowManager!,
          driver,
          settings: keyVault!.loadSettings(),
          signal,
        });
        if (!inspected) {
          return { ok: false, summary: "Windows UI Automation is unavailable.", controls: [] };
        }
        if (inspected.chosen.length === 0) {
          return {
            ok: true,
            summary: "No interactive controls found in active window.",
            controls: [],
            displayBounds: inspected.displayBounds,
          };
        }
        const { chosen, displayBounds, controls } = inspected;
        const targets: NumberedTarget[] = chosen.map((ctrl) => {
          const physX = Math.round(ctrl.x + ctrl.width / 2);
          const physY = Math.round(ctrl.y + ctrl.height / 2);
          const norm = physicalToNormalized(physX, physY, displayBounds);
          return { control: ctrl, physX, physY, normX: norm.x, normY: norm.y, displayBounds };
        });
        executor!.setNumberedTargets(targets);
        const points = targets.map((t) => ({ x: t.normX, y: t.normY }));
        const numbersAction = executor!.bindDisplayBounds({ type: "numbers", points }, displayBounds);
        const res = await executor!.executeBatch([numbersAction], taskLabel, signal);
        return { ok: res.ok, summary: res.summary, controls, displayBounds };
      },
    });

    registerIpcHandlers();
    const hotkeyOk = windowManager.createWindows(
      driver,
      initialSettings.hotkey,
      Boolean(initialSettings.hideFromCapture),
      initialSettings.barPosition ?? null,
    );
    windowManager.updateTrayMenu(initialSettings.hotkey, initialSettings.assistantName);
    if (!hotkeyOk) {
      if (initialSettings.hotkey !== DEFAULT_HOTKEY && windowManager.registerGlobalHotkey(DEFAULT_HOTKEY)) {
        startupHotkeyError = `Shortcut "${initialSettings.hotkey}" was busy at launch; temporarily using ${DEFAULT_HOTKEY}.`;
        updateBarStatus({ statusText: startupHotkeyError });
      } else {
        startupHotkeyError = `Shortcut "${initialSettings.hotkey}" could not be registered — change it in Settings.`;
        updateBarStatus({ statusText: startupHotkeyError });
      }
    }
  });

  function registerIpcHandlers(): void {
    ipcMain.on(IPC_CHANNELS.BAR_RESIZE, (event, width: unknown, height: unknown) => {
      if (!isFromBarMainFrame(event)) return;
      if (typeof width !== "number" || typeof height !== "number") return;
      windowManager?.resizeBar(width, height);
    });

    ipcMain.on(IPC_CHANNELS.BAR_MOVE, (event, phase: unknown) => {
      if (!isFromBarMainFrame(event)) return;
      if (phase === "start") {
        windowManager?.beginBarDrag();
        return;
      }
      if (phase === "move") {
        windowManager?.updateBarDrag();
        return;
      }
      if (phase === "end") {
        const saved = windowManager?.endBarDrag();
        if (saved && keyVault) {
          keyVault.saveSettings({ barPosition: saved });
        }
      }
    });

    ipcMain.handle(IPC_CHANNELS.BAR_RESET_POSITION, async (event) => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      windowManager?.resetBarPosition();
      keyVault?.saveSettings({ barPosition: null });
    });

    ipcMain.handle(IPC_CHANNELS.BAR_HIDE, async (event) => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      if (
        barState.micActive ||
        barState.mode === "listening" ||
        barState.mode === "working" ||
        barState.mode === "waiting_approval" ||
        executor?.isRunning() ||
        localCmdAbort ||
        windowManager?.isOverlayVisible()
      ) {
        emergencyStop("Stopped.");
      }
      windowManager?.hideBar();
    });

    ipcMain.handle(IPC_CHANNELS.BAR_QUIT, async (event) => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      emergencyStop("Stopped.");
      isQuitting = true;
      app.quit();
    });

    ipcMain.handle(IPC_CHANNELS.BAR_STATUS_GET, (event): BarStatusPayload => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      return { ...barState };
    });

    ipcMain.handle(IPC_CHANNELS.HOTKEY_SUSPEND, (event) => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      windowManager?.suspendHotkey();
    });

    ipcMain.handle(IPC_CHANNELS.HOTKEY_RESUME, (event) => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      windowManager?.resumeHotkey();
    });

    ipcMain.handle(IPC_CHANNELS.HISTORY_GET, (event) => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      return keyVault ? keyVault.loadHistory() : [];
    });

    ipcMain.handle(IPC_CHANNELS.HISTORY_CLEAR, (event) => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      if (!keyVault) return [];
      const cleared = keyVault.clearHistory();
      windowManager?.sendBarHistory(cleared);
      return cleared;
    });

    ipcMain.on(IPC_CHANNELS.BAR_AUDIO_CHUNK, (event, pcm16Base64: unknown, sampleRate?: unknown) => {
      if (!isFromBarMainFrame(event)) return;
      if (typeof pcm16Base64 !== "string" || pcm16Base64.length === 0 || pcm16Base64.length > 262_144) return;
      const validatedRate =
        typeof sampleRate === "number" && Number.isFinite(sampleRate)
          ? Math.max(8000, Math.min(96000, Math.round(sampleRate)))
          : 16000;
      liveAgent?.onBarAudioChunk(pcm16Base64, validatedRate);
    });

    ipcMain.on(IPC_CHANNELS.BAR_SCREEN_FRAME, (event, jpegDataUrl: unknown) => {
      if (!isFromBarMainFrame(event)) return;
      if (typeof jpegDataUrl !== "string" || !SAFE_FRAME_DATA_URL_RE.test(jpegDataUrl)) return;
      if (!barState.micActive && screenFrameWaiters.length === 0) return;
      latestScreenFrame = { dataUrl: jpegDataUrl, at: Date.now() };
      const requestedFrame = screenFrameWaiters.length > 0;
      if (requestedFrame) {
        const waiters = screenFrameWaiters.splice(0, screenFrameWaiters.length);
        for (const resolveWaiter of waiters) resolveWaiter(jpegDataUrl);
      }
      if (!barState.screenSharing && barState.micActive) {
        updateBarStatus({ screenSharing: true });
      }
      if (!requestedFrame) liveAgent?.onBarScreenFrame(jpegDataUrl);
    });

    ipcMain.handle(IPC_CHANNELS.BAR_COMMAND, async (event, text: unknown) => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      if (typeof text !== "string") throw new Error("Command text must be a string.");
      const trimmed = text.trim();
      if (!trimmed) return;
      if (trimmed.length > 16_384) {
        throw new Error("Command text exceeds maximum allowed length (16384 characters).");
      }
      if (!executor || !windowManager || !keyVault || !ocrEngine) return;

      const seq = ++commandSeq;
      localCmdAbort?.abort(new Error("Replaced by new command."));
      liveAgent?.interruptTurn();
      const cmdAbort = new AbortController();
      localCmdAbort = cmdAbort;

      await executor.cancelAndWait("Replaced by new command.");
      if (activeCommandRun) {
        await activeCommandRun.catch(() => {});
      }
      if (seq !== commandSeq || cmdAbort.signal.aborted) return;

      const run = (async () => {
        try {
          updateBarStatus({ mode: "working", transcript: scrubSecrets(trimmed), reply: "", statusText: "Working…", approval: null });
          recordHistory("user", trimmed);
          const handledLocally = await dispatchLocalCommand(trimmed, {
            executor,
            windowManager,
            driver,
            keyVault,
            ocrEngine,
            onUpdateStatus: updateBarStatus,
            signal: cmdAbort.signal,
          });
          if (seq !== commandSeq || cmdAbort.signal.aborted) return;

          if (handledLocally) {
            if (barState.reply) recordHistory("assistant", barState.reply);
          } else {
            if (liveAgent) {
              await liveAgent.handleUserCommand(trimmed, cmdAbort.signal);
            } else {
              updateBarStatus({
                mode: "error",
                transcript: scrubSecrets(trimmed),
                reply: "Live agent is not initialized.",
                statusText: "Not ready",
                approval: null,
              });
            }
          }
        } catch (err) {
          if (seq !== commandSeq || cmdAbort.signal.aborted) return;
          const safeMessage = formatAgentError(err);
          updateBarStatus({
            mode: "error",
            transcript: scrubSecrets(trimmed),
            reply: safeMessage,
            statusText: safeMessage,
            approval: null,
          });
        } finally {
          if (localCmdAbort === cmdAbort) {
            localCmdAbort = null;
          }
        }
      })();
      activeCommandRun = run;
      try {
        await run;
      } finally {
        if (activeCommandRun === run) activeCommandRun = null;
      }
    });

    ipcMain.handle(IPC_CHANNELS.BAR_TOGGLE_MIC, async (event, active?: unknown, errorReason?: unknown) => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      if (active !== undefined && typeof active !== "boolean") {
        throw new Error("Invalid mic toggle argument.");
      }
      if (errorReason !== undefined && typeof errorReason !== "string") {
        throw new Error("Invalid mic error message.");
      }
      toggleMicState(active, errorReason);
    });


    ipcMain.handle(IPC_CHANNELS.BILLING, async (event, action: unknown) => {
      if (!isFromBarMainFrame(event) || !keyVault) throw new Error("Unauthorized IPC sender.");
      const provider = keyVault.loadSettings().provider;
      const url = billingPages[provider];
      if (action === "open" && url) {
        await shell.openExternal(url);
        return {};
      }
      if (action === "refresh" && provider === "openrouter-live") {
        return openRouterCredit(keyVault.getKey("openrouter") ?? "");
      }
      return { message: "View remaining credit on your provider’s billing page." };
    });

    ipcMain.handle(IPC_CHANNELS.BAR_STOP, async (event) => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      emergencyStop("Stopped.");
    });

    ipcMain.handle(IPC_CHANNELS.BAR_APPROVAL_REPLY, async (event, id: unknown, allow: unknown) => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      if (typeof id !== "string" || typeof allow !== "boolean") {
        throw new Error("Invalid approval reply payload.");
      }
      executor?.resolveApproval(id, allow);
    });

    ipcMain.handle(IPC_CHANNELS.SETTINGS_GET, (event): AppSettings => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      if (!keyVault) throw new Error("Settings store not initialized.");
      const s = keyVault.loadSettings();
      return startupHotkeyError ? { ...s, hotkeyError: startupHotkeyError } : s;
    });

    const runSerialized = <T>(fn: () => Promise<T>): Promise<T> => {
      const next = settingsMutex.then(fn, fn);
      settingsMutex = next.catch(() => {});
      return next;
    };

    ipcMain.handle(
      IPC_CHANNELS.SETTINGS_SAVE,
      async (event, partial: unknown): Promise<AppSettings> => {
        if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
        if (!keyVault) throw new Error("Settings store not initialized.");
        if (!partial || typeof partial !== "object" || Array.isArray(partial)) {
          throw new Error("Invalid settings payload.");
        }
        return runSerialized(async () => {
          const previous = keyVault!.loadSettings();
          const p = partial as Partial<AppSettings>;
          let nextPartial: Partial<AppSettings> = { ...p };

          // Validate and register hotkey BEFORE persisting to disk; never wipe unrelated settings on failure.
          if (typeof p.hotkey === "string") {
            const check = validateHotkeyAccelerator(p.hotkey);
            if (!check.ok) {
              throw new Error(check.error);
            }
            const needsRegister =
              check.value !== previous.hotkey ||
              (windowManager && windowManager.getRegisteredHotkey() !== check.value);
            if (needsRegister && windowManager) {
              const registered = windowManager.registerGlobalHotkey(check.value);
              if (!registered) {
                throw new Error(
                  `Shortcut "${check.value}" is already in use by another app; kept "${windowManager.getRegisteredHotkey() ?? previous.hotkey}".`,
                );
              }
            }
            startupHotkeyError = undefined;
            nextPartial = { ...nextPartial, hotkey: check.value };
          }

          const updated = keyVault!.saveSettings(nextPartial);
          barState.assistantName = updated.assistantName;
          windowManager?.setContentProtection(Boolean(updated.hideFromCapture));
          windowManager?.updateTrayMenu(
            windowManager.getRegisteredHotkey() ?? updated.hotkey,
            updated.assistantName,
          );
          updateBarStatus({
            assistantName: updated.assistantName,
            wakeListening: updated.voiceMode === "wake" && barState.micActive ? true : false,
          });

          if (mcpHost && !arePluginMapsEqual(updated.enabledPlugins, previous.enabledPlugins)) {
            liveAgent?.interruptTurn();
            commandSeq += 1;
            localCmdAbort?.abort(new Error("Plugin configuration changed."));
            await executor?.cancelAndWait("Plugin configuration changed.");
            if (activeCommandRun) await activeCommandRun.catch(() => {});
            await mcpHost.initialize(updated.enabledPlugins, [app.getPath("documents"), app.getPath("desktop")]).catch((err) => {
              console.warn("MCP re-initialization failed:", err instanceof Error ? err.message : err);
            });
          }
          liveAgent?.handleSettingsChanged(previous, updated);
          return startupHotkeyError ? { ...updated, hotkeyError: startupHotkeyError } : updated;
        });
      },
    );

    ipcMain.handle(
      IPC_CHANNELS.KEY_SET,
      (event, provider: unknown, key: unknown): AppSettings => {
        if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
        if (!keyVault) throw new Error("Settings store not initialized.");
        if (provider !== "gemini" && provider !== "openai" && provider !== "openrouter") {
          throw new Error("Unsupported API key provider.");
        }
        if (typeof key !== "string") {
          throw new Error("API key must be a string.");
        }
        keyVault.setKey(provider as SecretProvider, key);
        liveAgent?.handleKeyUpdated(provider as SecretProvider);
        return keyVault.loadSettings();
      },
    );

    ipcMain.handle(
      IPC_CHANNELS.KEY_TEST,
      async (event, provider: unknown, candidateKey?: unknown) => {
        if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
        if (!keyVault) throw new Error("Settings store not initialized.");
        if (provider !== "gemini" && provider !== "openai" && provider !== "openrouter") {
          throw new Error("Unsupported API key provider.");
        }
        const trimmedCandidate = typeof candidateKey === "string" ? candidateKey.trim() : "";
        const apiKey = trimmedCandidate || keyVault.getKey(provider as SecretProvider) || "";
        const settings = keyVault.loadSettings();
        const targetModel =
          provider === "gemini"
            ? settings.providerModels?.["gemini-live"] || resolveEffectiveModel({ ...settings, provider: "gemini-live" })
            : undefined;
        return await testProviderApiKey(provider as SecretProvider, apiKey, targetModel);
      },
    );

    ipcMain.handle(IPC_CHANNELS.PLUGINS_GET, (event): PluginStatus[] => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      if (!mcpHost || !keyVault) return [];
      return mcpHost.listPlugins(keyVault.loadSettings().enabledPlugins);
    });

    ipcMain.handle(
      IPC_CHANNELS.PLUGIN_TOGGLE,
      async (event, pluginId: unknown, enabled: unknown): Promise<PluginStatus[]> => {
        if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
        if (!mcpHost || !keyVault) throw new Error("Plugin host not initialized.");
        if (typeof pluginId !== "string" || typeof enabled !== "boolean") {
          throw new Error("Invalid plugin toggle arguments.");
        }
        return runSerialized(async () => {
          const known = mcpHost!.listPlugins().some((p) => p.id === pluginId);
          if (!known) {
            throw new Error(`Unknown plugin "${pluginId}".`);
          }
          const current = keyVault!.loadSettings();
          const updated = keyVault!.saveSettings({
            enabledPlugins: {
              ...current.enabledPlugins,
              [pluginId]: enabled,
            },
          });

          liveAgent?.interruptTurn();
          commandSeq += 1;
          localCmdAbort?.abort(new Error("Plugin toggled."));
          await executor?.cancelAndWait("Plugin toggled.");
          if (activeCommandRun) await activeCommandRun.catch(() => {});
          await mcpHost!.initialize(updated.enabledPlugins, [app.getPath("documents"), app.getPath("desktop")]).catch((err) => {
            console.warn("MCP plugin toggle failed:", err instanceof Error ? err.message : err);
          });
          liveAgent?.handleSettingsChanged(current, updated);

          return mcpHost!.listPlugins(updated.enabledPlugins);
        });
      },
    );
  }
}
