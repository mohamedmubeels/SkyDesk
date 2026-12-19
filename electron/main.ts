import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  app,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  safeStorage,
  screen,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import {
  DEFAULT_HOTKEY,
  KeyVaultStore,
  LocalOcrEngine,
  McpPluginHost,
  assessActionRisk,
  closeUiaWorker,
  createWin32Driver,
  describeDesktopAction,
  findControlByName,
  launchWindowsApp,
  normalizeChord,
  probeControlAtPoint,
  probeFocusedControl,
  scrubSecrets,
  snapshotActiveWindow,
  validateHotkeyAccelerator,
  type RiskAssessment,
  type SecretProvider,
  type UiaControl,
  type Win32Driver,
} from "./core";
import { IPC_CHANNELS } from "./shared/ipc";
import type {
  ActionRecord,
  AppSettings,
  ApprovalRequest,
  BarStatusPayload,
  DesktopAction,
  OverlayEvent,
  PluginStatus,
} from "./shared/types";
import { WindowManager, selectPrimaryScreenSource } from "./windows/window-manager";
import {
  LiveAgentController,
  resolveEffectiveModel,
  testProviderApiKey,
  type AgentNumberedControl,
} from "./core/live-agent";

const APP_USER_MODEL_ID = "com.skydesk.windows";
const MAX_ACTION_HISTORY = 40;
const APPROVAL_WAIT_TIMEOUT_MS = 120_000;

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

function clampNorm(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1000, Math.round(value)));
}

function resolvePluginsManifestPath(): string {
  const candidates = [
    path.join(__dirname, "../plugins/registry.json"),
    path.join(app.getAppPath(), "plugins/registry.json"),
    path.join(process.cwd(), "plugins/registry.json"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

function normalizedToDisplayDip(
  nx: number,
  ny: number,
  displayBounds?: Electron.Rectangle,
): { x: number; y: number } {
  const bounds = displayBounds ?? screen.getPrimaryDisplay().bounds;
  const cx = clampNorm(nx);
  const cy = clampNorm(ny);
  return {
    x: bounds.x + Math.min(bounds.width - 1, Math.round((cx * bounds.width) / 1000)),
    y: bounds.y + Math.min(bounds.height - 1, Math.round((cy * bounds.height) / 1000)),
  };
}

function normalizedToPhysical(
  nx: number,
  ny: number,
  displayBounds?: Electron.Rectangle,
): { x: number; y: number } {
  const dip = normalizedToDisplayDip(nx, ny, displayBounds);
  if (process.platform === "win32") {
    return screen.dipToScreenPoint(dip);
  }
  return dip;
}

function physicalToNormalized(
  px: number,
  py: number,
  displayBounds?: Electron.Rectangle,
): { x: number; y: number } {
  const bounds = displayBounds ?? screen.getPrimaryDisplay().bounds;
  const dip = process.platform === "win32" ? screen.screenToDipPoint({ x: px, y: py }) : { x: px, y: py };
  return {
    x: clampNorm(((dip.x - bounds.x) * 1000) / Math.max(1, bounds.width)),
    y: clampNorm(((dip.y - bounds.y) * 1000) / Math.max(1, bounds.height)),
  };
}

function getDisplayForPhysicalPoint(phys: { x: number; y: number }): Electron.Display {
  const dip = process.platform === "win32" ? screen.screenToDipPoint(phys) : phys;
  return screen.getDisplayNearestPoint(dip);
}

function physicalToOverlayCursor(
  phys: { x: number; y: number },
  label?: string,
  display?: Electron.Display,
): { event: OverlayEvent; displayBounds: Electron.Rectangle } {
  const targetDisplay = display ?? getDisplayForPhysicalPoint(phys);
  const { bounds } = targetDisplay;
  const dip = process.platform === "win32" ? screen.screenToDipPoint(phys) : phys;
  const localX = Math.round(dip.x - bounds.x);
  const localY = Math.round(dip.y - bounds.y);
  return {
    displayBounds: bounds,
    event: {
      type: "cursor",
      x: clampNorm((localX * 1000) / Math.max(1, bounds.width)),
      y: clampNorm((localY * 1000) / Math.max(1, bounds.height)),
      px: localX,
      py: localY,
      screenWidth: bounds.width,
      screenHeight: bounds.height,
      label,
    },
  };
}

const SAFE_FRAME_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]{1,4000000}$/i;

function isPointerAction(action: DesktopAction): boolean {
  return (
    action.type === "move" ||
    action.type === "click" ||
    action.type === "double_click" ||
    action.type === "right_click" ||
    action.type === "drag" ||
    action.type === "scroll" ||
    action.type === "type" ||
    action.type === "key"
  );
}

async function waitForSubmitKeyRelease(
  driver: Win32Driver | null,
  signal: AbortSignal,
  maxWaitMs = 250,
): Promise<void> {
  if (!driver) return;
  const submitVks = [0x0d, 0x20]; // VK_RETURN, VK_SPACE
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const stillHeld = submitVks.some((vk) => driver.heldKey(vk) < 0);
    if (!stillHeld) return;
    await delay(15, undefined, { signal });
  }
}

class ActionCancelledError extends Error {
  constructor(message = "Action cancelled.") {
    super(message);
    this.name = "ActionCancelledError";
  }
}

interface PendingApproval {
  id: string;
  resolve: (allow: boolean) => void;
  timer: NodeJS.Timeout;
}

interface NumberedTarget {
  control: UiaControl;
  physX: number;
  physY: number;
  normX: number;
  normY: number;
  displayBounds: Electron.Rectangle;
}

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

export class ActionExecutor {
  private history: ActionRecord[] = [];
  private activeAbort: AbortController | null = null;
  private activeRun: Promise<{ ok: boolean; summary: string }> | null = null;
  private pendingApproval: PendingApproval | null = null;
  private emergencyCancelledControllers = new WeakSet<AbortController>();
  private lastClickedIsPassword = false;
  private lastClickedHwnd: bigint | null = null;
  private numberedTargets: NumberedTarget[] = [];
  private exactPhysicalPoints = new WeakMap<
    DesktopAction,
    { physX: number; physY: number; dipX: number; dipY: number; displayBounds: Electron.Rectangle }
  >();
  private actionDisplayBounds = new WeakMap<DesktopAction, Electron.Rectangle>();

  constructor(
    private readonly deps: {
      windowManager: WindowManager;
      driver: Win32Driver | null;
      keyVault: KeyVaultStore;
      mcpHost: McpPluginHost;
      onUpdateStatus: (patch: Partial<BarStatusPayload>) => void;
      isMicActive: () => boolean;
    },
  ) {}

  isRunning(): boolean {
    return this.activeAbort !== null;
  }

  getNumberedTargets(): readonly NumberedTarget[] {
    return this.numberedTargets;
  }

  setNumberedTargets(targets: NumberedTarget[]): void {
    this.numberedTargets = targets;
  }

  clearNumberedTargets(): void {
    this.numberedTargets = [];
  }

  bindDisplayBounds<T extends DesktopAction>(
    action: T,
    displayBounds?: Electron.Rectangle,
  ): T {
    if (displayBounds) {
      this.actionDisplayBounds.set(action, displayBounds);
    }
    return action;
  }

  bindExactPoint<T extends DesktopAction>(
    action: T,
    physX?: number,
    physY?: number,
    displayBounds?: Electron.Rectangle,
  ): T {
    if (
      typeof physX === "number" &&
      typeof physY === "number" &&
      Number.isFinite(physX) &&
      Number.isFinite(physY)
    ) {
      const roundedPhys = { x: Math.round(physX), y: Math.round(physY) };
      const dip = process.platform === "win32" ? screen.screenToDipPoint(roundedPhys) : roundedPhys;
      const disp = displayBounds ?? screen.getDisplayNearestPoint(dip).bounds;
      this.exactPhysicalPoints.set(action, {
        physX: roundedPhys.x,
        physY: roundedPhys.y,
        dipX: dip.x,
        dipY: dip.y,
        displayBounds: disp,
      });
      this.actionDisplayBounds.set(action, disp);
    }
    return action;
  }

  private resolveActionCoords(action: DesktopAction, nx: number, ny: number): {
    phys: { x: number; y: number };
    dip: { x: number; y: number };
    displayBounds: Electron.Rectangle;
  } {
    const bound = this.exactPhysicalPoints.get(action);
    if (bound) {
      return {
        phys: { x: bound.physX, y: bound.physY },
        dip: { x: bound.dipX, y: bound.dipY },
        displayBounds: bound.displayBounds,
      };
    }
    const boundDisplay = this.actionDisplayBounds.get(action);
    const displayBounds = boundDisplay ?? screen.getPrimaryDisplay().bounds;
    return {
      phys: normalizedToPhysical(nx, ny, displayBounds),
      dip: normalizedToDisplayDip(nx, ny, displayBounds),
      displayBounds,
    };
  }

  resolveApproval(id: string, allow: boolean): boolean {
    const pending = this.pendingApproval;
    if (!pending || pending.id !== id) return false;
    this.pendingApproval = null;
    clearTimeout(pending.timer);
    pending.resolve(allow);
    return true;
  }

  cancel(reason = "Stopped.", options: { fromEmergency?: boolean } = {}): void {
    if (this.pendingApproval) {
      const pending = this.pendingApproval;
      this.pendingApproval = null;
      clearTimeout(pending.timer);
      pending.resolve(false);
    }
    if (this.activeAbort) {
      if (options.fromEmergency) {
        this.emergencyCancelledControllers.add(this.activeAbort);
      }
      if (!this.activeAbort.signal.aborted) {
        this.activeAbort.abort(new Error(reason));
      }
    }
  }

  async cancelAndWait(reason = "Stopped.", options?: { fromEmergency?: boolean }): Promise<void> {
    this.cancel(reason, options);
    const current = this.activeRun;
    if (current) {
      await current.catch(() => {});
    }
  }

  executeBatch(
    actions: DesktopAction[],
    task: string,
    externalSignal?: AbortSignal,
  ): Promise<{ ok: boolean; summary: string }> {
    if (externalSignal?.aborted) {
      return Promise.reject(new ActionCancelledError("Cancelled."));
    }
    if (this.activeAbort) {
      return Promise.reject(new Error("SkyDesk is already running another action."));
    }

    const controller = new AbortController();
    this.activeAbort = controller;
    const onExternalAbort = () => {
      this.cancel("Cancelled.");
    };
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

    const run = this.runBatchInternal(actions, task, controller).finally(() => {
      externalSignal?.removeEventListener("abort", onExternalAbort);
    });
    this.activeRun = run;
    return run;
  }

  private async runBatchInternal(
    actions: DesktopAction[],
    task: string,
    controller: AbortController,
  ): Promise<{ ok: boolean; summary: string }> {
    let finalSummary = "Done";
    let placedPersistentOverlay = false;

    const safeTask = scrubSecrets(task);
    this.deps.onUpdateStatus({
      mode: "working",
      transcript: safeTask,
      reply: "",
      statusText: "Working…",
      approval: null,
    });

    let waitedForSubmitRelease = false;
    try {
      for (const action of actions) {
        controller.signal.throwIfAborted();
        if (!waitedForSubmitRelease && isPointerAction(action)) {
          await waitForSubmitKeyRelease(this.deps.driver, controller.signal);
          waitedForSubmitRelease = true;
        }
        if (action.type === "annotate" || action.type === "numbers") {
          placedPersistentOverlay = true;
        } else if (action.type === "clear_annotations") {
          placedPersistentOverlay = false;
        }

        const stepMsg = await this.executeSingle(action, task, controller.signal);
        controller.signal.throwIfAborted();
        this.recordAction(action, true);
        if (stepMsg) finalSummary = stepMsg;
      }

      this.deps.windowManager.sendOverlayEvent({ type: "cursor-hide" });
      if (!placedPersistentOverlay) {
        this.deps.windowManager.scheduleOverlayHide(900);
      }
      this.deps.windowManager.restoreBar();

      const safeSummary = scrubSecrets(finalSummary);
      this.deps.onUpdateStatus({
        mode: "done",
        reply: safeSummary,
        statusText: safeSummary,
        approval: null,
      });

      return { ok: true, summary: safeSummary };
    } catch (err) {
      const abortReason = controller.signal.aborted
        ? controller.signal.reason instanceof Error
          ? controller.signal.reason.message
          : typeof controller.signal.reason === "string" && controller.signal.reason.trim()
            ? controller.signal.reason
            : "Stopped."
        : null;
      const rawMessage = abortReason ?? (err instanceof Error ? err.message : String(err));
      const safeMessage = scrubSecrets(rawMessage || "Action stopped.");
      const isPaused = safeMessage.startsWith("Paused · ");
      const isCancelled = err instanceof ActionCancelledError || controller.signal.aborted;

      this.deps.windowManager.clearOverlay();
      this.deps.windowManager.restoreBar();

      if (this.activeAbort === controller && !this.emergencyCancelledControllers.has(controller)) {
        this.deps.onUpdateStatus({
          mode: isPaused ? "paused" : isCancelled ? (this.deps.isMicActive() ? "listening" : "idle") : "error",
          reply: isCancelled && !isPaused ? "" : safeMessage,
          statusText: safeMessage,
          approval: null,
        });
      }

      return { ok: false, summary: safeMessage };
    } finally {
      if (this.activeAbort === controller) {
        this.activeAbort = null;
        this.activeRun = null;
      }
    }
  }

  private recordAction(action: DesktopAction, ok: boolean): void {
    this.history.push({ action, timestamp: Date.now(), ok });
    if (this.history.length > MAX_ACTION_HISTORY) {
      this.history.splice(0, this.history.length - MAX_ACTION_HISTORY);
    }
  }

  private async requestApproval(
    risk: RiskAssessment,
    action: DesktopAction,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (signal.aborted) return false;

    const approval: ApprovalRequest = {
      id: randomUUID(),
      title: risk.title || "Confirm action",
      reason: risk.reason || "This step requires your confirmation before running.",
      summary: risk.summary || describeDesktopAction(action),
      kind: risk.kind === "none" ? "risky-action" : risk.kind,
      x: "x" in action ? action.x : undefined,
      y: "y" in action ? action.y : undefined,
    };

    if (approval.x !== undefined && approval.y !== undefined) {
      const target = this.resolveActionCoords(action, approval.x, approval.y);
      this.deps.windowManager.sendOverlayEvent(
        {
          type: "halo",
          x: approval.x,
          y: approval.y,
          ok: false,
        },
        { displayBounds: target.displayBounds },
      );
    }

    this.deps.windowManager.showBar(true);
    this.deps.onUpdateStatus({
      mode: "waiting_approval",
      statusText: approval.title,
      approval,
    });

    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        if (this.pendingApproval?.id === approval.id) {
          this.pendingApproval = null;
          clearTimeout(timer);
          this.deps.onUpdateStatus({ approval: null });
          resolve(false);
        }
      };

      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        if (this.pendingApproval?.id === approval.id) {
          this.pendingApproval = null;
          this.deps.onUpdateStatus({ approval: null });
          resolve(false);
        }
      }, APPROVAL_WAIT_TIMEOUT_MS);
      timer.unref?.();

      this.pendingApproval = {
        id: approval.id,
        resolve: (allowed) => {
          signal.removeEventListener("abort", onAbort);
          resolve(allowed);
        },
        timer,
      };

      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private assertPluginEnabled(pluginId: string, label: string, settings: AppSettings): void {
    if (settings.enabledPlugins[pluginId] === false) {
      throw new Error(`Plugin "${label}" is disabled in Settings.`);
    }
  }

  private async ensureExternalFocus(signal: AbortSignal): Promise<void> {
    const { driver, windowManager } = this.deps;
    windowManager.releaseFocusToExternalWindow(driver);
    await delay(45, undefined, { signal });
    if (!driver) return;
    const active = driver.activeWindowInfo();
    if (!active || active.hwnd === 0n || active.pid === process.pid) {
      throw new Error("Paused · Click a target window first, then try again.");
    }
  }

  private async executeSingle(
    action: DesktopAction,
    task: string,
    signal: AbortSignal,
  ): Promise<string> {
    const settings = this.deps.keyVault.loadSettings();
    const { driver, windowManager, mcpHost } = this.deps;

    let controlLabel: string | undefined;
    let isPasswordField = false;

    if (
      driver &&
      (action.type === "click" ||
        action.type === "double_click" ||
        action.type === "right_click" ||
        action.type === "drag")
    ) {
      windowManager.releaseFocusToExternalWindow(driver);
      await delay(45, undefined, { signal });
      const targetX = action.type === "drag" ? action.from_x : action.x;
      const targetY = action.type === "drag" ? action.from_y : action.y;
      const { phys } = this.resolveActionCoords(action, targetX, targetY);
      const probe = await probeControlAtPoint(phys.x, phys.y, process.pid, 4500).catch(() => ({
        ok: false as const,
      }));
      signal.throwIfAborted();
      if (probe.ok && probe.control) {
        controlLabel = probe.control.name || undefined;
        isPasswordField = Boolean(probe.control.isPassword);
      }
    } else if (driver && (action.type === "type" || action.type === "key")) {
      windowManager.releaseFocusToExternalWindow(driver);
      await delay(35, undefined, { signal });
      const active = driver.activeWindowInfo();
      const externalHwnd =
        active && active.pid !== process.pid
          ? active.hwnd
          : windowManager.getLastExternalWindow()?.hwnd ?? null;
      if (externalHwnd !== null && this.lastClickedHwnd !== null && externalHwnd === this.lastClickedHwnd) {
        isPasswordField = this.lastClickedIsPassword;
      }
      if (!isPasswordField) {
        const focused = await probeFocusedControl(process.pid, 2800).catch(() => ({
          ok: false as const,
        }));
        signal.throwIfAborted();
        if (focused.ok && focused.control?.isPassword) {
          isPasswordField = true;
        }
      }
    }

    const mcpRequiresApproval =
      action.type === "mcp_call" ? mcpHost.requiresApproval(action.pluginId, action.tool) : undefined;

    const risk = assessActionRisk(action, {
      task,
      history: this.history,
      controlLabel,
      isPasswordField,
      mcpRequiresApproval,
    });

    if (risk.requiresApproval) {
      const allowed = await this.requestApproval(risk, action, signal);
      if (!allowed) {
        throw new ActionCancelledError("Action cancelled.");
      }
      this.deps.onUpdateStatus({
        mode: "working",
        statusText: describeDesktopAction(action),
        approval: null,
      });
    }

    this.deps.onUpdateStatus({ statusText: describeDesktopAction(action) });

    switch (action.type) {
      case "move": {
        this.assertPluginEnabled("win32-input", "Windows Native Input Controller", settings);
        if (!driver) throw new Error("Win32 input driver is only available on Windows x64.");
        const { phys, displayBounds } = this.resolveActionCoords(action, action.x, action.y);
        await driver.glideTo(phys, {
          signal,
          onFrame: (pt) => {
            const payload = physicalToOverlayCursor(pt, action.label);
            windowManager.sendOverlayEvent(payload.event, { displayBounds: payload.displayBounds });
          },
        });
        windowManager.sendOverlayEvent(
          { type: "halo", x: action.x, y: action.y, ok: true },
          { displayBounds },
        );
        return action.label ? `Moved pointer to ${action.label}` : "Moved pointer";
      }

      case "click":
      case "double_click":
      case "right_click": {
        this.assertPluginEnabled("win32-input", "Windows Native Input Controller", settings);
        if (!driver) throw new Error("Win32 input driver is only available on Windows x64.");

        const { dip, phys, displayBounds } = this.resolveActionCoords(action, action.x, action.y);
        windowManager.releaseFocusToExternalWindow(driver);
        if (windowManager.parkBarForCapture(dip)) {
          await delay(35, undefined, { signal });
        }

        await driver.glideTo(phys, {
          signal,
          onFrame: (pt) => {
            const payload = physicalToOverlayCursor(pt, action.target);
            windowManager.sendOverlayEvent(payload.event, { displayBounds: payload.displayBounds });
          },
        });

        windowManager.sendOverlayEvent(
          { type: "halo", x: action.x, y: action.y, ok: true },
          { displayBounds },
        );
        if (settings.teachMode && action.target) {
          windowManager.sendOverlayEvent(
            {
              type: "mark",
              action: "label",
              x: action.x,
              y: action.y,
              text: action.target,
            },
            { autoClearMs: 4500, displayBounds },
          );
        }

        const button = action.type === "right_click" ? "right" : "left";
        const count = action.type === "double_click" ? 2 : 1;
        await driver.click(phys, button, count, signal);

        const active = driver.activeWindowInfo();
        this.lastClickedHwnd = active?.hwnd ?? null;
        this.lastClickedIsPassword = isPasswordField;
        return describeDesktopAction(action);
      }

      case "drag": {
        this.assertPluginEnabled("win32-input", "Windows Native Input Controller", settings);
        if (!driver) throw new Error("Win32 input driver is only available on Windows x64.");

        const origin = this.resolveActionCoords(action, action.from_x, action.from_y);
        const dest = this.resolveActionCoords(action, action.to_x, action.to_y);
        windowManager.releaseFocusToExternalWindow(driver);
        if (windowManager.parkBarForCapture(origin.dip)) {
          await delay(35, undefined, { signal });
        }

        await driver.drag(origin.phys, dest.phys, signal, (pt) => {
          const payload = physicalToOverlayCursor(pt, "Dragging");
          windowManager.sendOverlayEvent(payload.event, { displayBounds: payload.displayBounds });
        });
        windowManager.sendOverlayEvent(
          { type: "halo", x: action.to_x, y: action.to_y, ok: true },
          { displayBounds: dest.displayBounds },
        );
        return describeDesktopAction(action);
      }

      case "scroll": {
        this.assertPluginEnabled("win32-input", "Windows Native Input Controller", settings);
        if (!driver) throw new Error("Win32 input driver is only available on Windows x64.");

        windowManager.releaseFocusToExternalWindow(driver);
        await delay(35, undefined, { signal });

        if (action.x !== undefined && action.y !== undefined) {
          const target = this.resolveActionCoords(action, action.x, action.y);
          await driver.glideTo(target.phys, {
            signal,
            onFrame: (pt) => {
              const payload = physicalToOverlayCursor(pt, "Scroll");
              windowManager.sendOverlayEvent(payload.event, { displayBounds: payload.displayBounds });
            },
          });
        } else {
          // Ensure cursor isn't parked over SkyDesk's bar (on whichever monitor the bar is on).
          const barBounds = windowManager.getBarWindow()?.getBounds();
          const curDip = screen.getCursorScreenPoint();
          if (
            barBounds &&
            curDip.x >= barBounds.x &&
            curDip.x <= barBounds.x + barBounds.width &&
            curDip.y >= barBounds.y &&
            curDip.y <= barBounds.y + barBounds.height
          ) {
            const barDisp = screen.getDisplayMatching(barBounds).bounds;
            const candidates = [
              { x: barDisp.x + Math.round(barDisp.width * 0.5), y: barDisp.y + Math.round(barDisp.height * 0.5) },
              { x: barDisp.x + Math.round(barDisp.width * 0.5), y: barDisp.y + Math.round(barDisp.height * 0.76) },
              { x: barDisp.x + Math.round(barDisp.width * 0.5), y: barDisp.y + Math.round(barDisp.height * 0.24) },
            ];
            const safeDip =
              candidates.find(
                (d) =>
                  d.x < barBounds.x ||
                  d.x > barBounds.x + barBounds.width ||
                  d.y < barBounds.y ||
                  d.y > barBounds.y + barBounds.height,
              ) ?? candidates[1];
            const safePhys = process.platform === "win32" ? screen.dipToScreenPoint(safeDip) : safeDip;
            await driver.glideTo(safePhys, {
              signal,
              durationMs: 140,
              onFrame: (pt) => {
                const payload = physicalToOverlayCursor(pt);
                windowManager.sendOverlayEvent(payload.event, { displayBounds: payload.displayBounds });
              },
            });
          }
        }
        driver.scroll(action.dy);
        return action.dy >= 0 ? "Scrolled down" : "Scrolled up";
      }

      case "type": {
        this.assertPluginEnabled("win32-input", "Windows Native Input Controller", settings);
        if (!driver) throw new Error("Win32 input driver is only available on Windows x64.");
        await this.ensureExternalFocus(signal);
        await driver.typeText(action.text, signal);
        if (action.submit) {
          driver.pressChord("enter");
        }
        return "Typed text";
      }

      case "key": {
        this.assertPluginEnabled("win32-input", "Windows Native Input Controller", settings);
        if (!driver) throw new Error("Win32 input driver is only available on Windows x64.");
        await this.ensureExternalFocus(signal);

        const isEscape = normalizeChord(action.keys) === "escape";
        const wasArmed = isEscape && windowManager.isDoubleEscapeArmed();
        if (wasArmed) windowManager.disarmDoubleEscape();
        try {
          driver.pressChord(action.keys);
        } finally {
          if (wasArmed && !signal.aborted) {
            windowManager.armDoubleEscape();
          }
        }
        return `Pressed ${normalizeChord(action.keys)}`;
      }

      case "launch": {
        this.assertPluginEnabled("win-apps-launcher", "Windows Apps & Shell Bridge", settings);
        return await launchWindowsApp(action.app);
      }

      case "annotate": {
        const displayBounds =
          this.actionDisplayBounds.get(action) ?? screen.getPrimaryDisplay().bounds;
        windowManager.sendOverlayEvent(
          {
            type: "mark",
            action: action.kind,
            x: action.x,
            y: action.y,
            w: action.w,
            h: action.h,
            text: action.text,
          },
          { autoClearMs: 8000, displayBounds },
        );
        return action.text ? `Highlighted ${action.text}` : "Highlighted area";
      }

      case "numbers": {
        const displayBounds =
          this.actionDisplayBounds.get(action) ??
          this.numberedTargets[0]?.displayBounds ??
          screen.getPrimaryDisplay().bounds;
        windowManager.sendOverlayEvent(
          { type: "numbers", points: action.points },
          { autoClearMs: 8000, displayBounds },
        );
        return `Showing ${action.points.length} numbered controls`;
      }

      case "clear_annotations": {
        this.clearNumberedTargets();
        windowManager.clearOverlay();
        return "Cleared overlay";
      }

      case "wait": {
        const ms = Math.min(10_000, Math.max(0, action.ms ?? 400));
        await delay(ms, undefined, { signal });
        return `Waited ${ms} ms`;
      }

      case "mcp_call": {
        this.assertPluginEnabled(action.pluginId, action.pluginId, settings);
        const output = await mcpHost.callTool(action.pluginId, action.tool, action.args, {
          approved: true,
        });
        return scrubSecrets(output).slice(0, 240);
      }

      case "done": {
        return action.summary;
      }
    }
  }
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
    windowManager.releaseFocusToExternalWindow(driver);
    await delay(55, undefined, { signal });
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
    const parked = needPark ? windowManager.parkBarForCapture() : false;
    if (parked) await delay(50, undefined, { signal });
    try {
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: captureSize,
      });
      signal?.throwIfAborted();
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
  chosen: UiaControl[];
  displayBounds: Electron.Rectangle;
} | null> {
  if (!deps.driver || deps.settings.enabledPlugins["win32-uia"] === false) {
    return null;
  }
  deps.windowManager.releaseFocusToExternalWindow(deps.driver);
  await delay(55, undefined, { signal: deps.signal });
  const snap = await snapshotActiveWindow(process.pid, 2500).catch(() => null);
  deps.signal?.throwIfAborted();
  if (!snap || snap.controls.length === 0) {
    return {
      title: snap?.title ?? "",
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
  const controls: AgentNumberedControl[] = chosen.map((ctrl, idx) => {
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
  return { title: snap.title, controls, chosen, displayBounds };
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
      'Local commands: "open calculator", "open notepad", "open chrome", "open settings", "highlight center", "scroll down", "scroll up", "show numbers", "find <label>", "type <text>", "press <keys>", "clear".';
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
        { type: "move", x: 300, y: 350, label: "Step 1" },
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
    const appName = openMatch[1].trim();
    await deps.executor.executeBatch([{ type: "launch", app: appName }], input, deps.signal);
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
    const found = await resolveUiaOrOcrTarget(target, {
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
          { type: "done", summary: `Highlighted "${found.label}"` },
        ],
        input,
        deps.signal,
      );
      return true;
    }
    const safeTarget = scrubSecrets(target);
    deps.onUpdateStatus({
      mode: "done",
      transcript: scrubSecrets(input),
      reply: `Could not locate "${safeTarget}" to highlight.`,
      statusText: `Not found: ${safeTarget}`,
      approval: null,
    });
    return true;
  }

  const findMatch = input.match(/^(?:find|locate)\s+(.+)$/i);
  if (findMatch) {
    const query = findMatch[1].trim();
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
          { type: "done", summary: `Found "${found.label}"` },
        ],
        input,
        deps.signal,
      );
    } else {
      const safeQuery = scrubSecrets(query);
      deps.onUpdateStatus({
        mode: "done",
        transcript: scrubSecrets(input),
        reply: `Could not find "${safeQuery}" on the screen.`,
        statusText: `Not found: ${safeQuery}`,
        approval: null,
      });
    }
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
    } else if (barState.wakeListening && !barState.micActive) {
      windowManager.setTrayTooltip(`${name} · Wake standby`);
    } else if (barState.micActive || barState.mode === "listening") {
      windowManager.setTrayTooltip(`${name} · Listening`);
    } else {
      windowManager.setTrayTooltip(name);
    }
  };

  const updateBarStatus = (patch: Partial<BarStatusPayload>) => {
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
      }
      updateBarStatus({
        micActive: true,
        wakeListening: false,
        mode: executor?.isRunning() ? barState.mode : "listening",
        statusText: executor?.isRunning() ? barState.statusText : "Listening · Live vision active",
        reply: "",
      });
      void liveAgent?.startVoiceSession().catch((err) => {
        const msg = scrubSecrets(err instanceof Error ? err.message : String(err));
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
      } catch (err) {
        console.warn("Win32Driver initialization skipped:", err instanceof Error ? err.message : err);
        driver = null;
      }
    }

    const initialSettings = keyVault.loadSettings();
    barState.assistantName = initialSettings.assistantName;
    mcpHost.loadManifest();
    void mcpHost.initialize(initialSettings.enabledPlugins).catch((err) => {
      console.warn("MCP plugin initialization failed:", err instanceof Error ? err.message : err);
    });

    windowManager = new WindowManager({
      onShowBar: () => windowManager?.showBar(true),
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

    executor = new ActionExecutor({
      windowManager,
      driver,
      keyVault,
      mcpHost,
      onUpdateStatus: updateBarStatus,
      isMicActive: () => barState.micActive,
    });

    const captureScreenFrameForAgent = async (
      signal?: AbortSignal,
      options?: { forceFresh?: boolean },
    ): Promise<string | null> => {
      if (!options?.forceFresh && latestScreenFrame && Date.now() - latestScreenFrame.at < 350) {
        return latestScreenFrame.dataUrl;
      }
      // Only ask the renderer video track when screen sharing is already live (avoids leaking a cold getDisplayMedia stream on text-only turns).
      if (windowManager && (barState.micActive || barState.screenSharing)) {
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
          controls: inspected?.controls ?? [],
          displayBounds: inspected?.displayBounds,
        };
      },
      showNumberedControls: async (taskLabel, signal) => {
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

    ipcMain.on(IPC_CHANNELS.BAR_AUDIO_CHUNK, (event, pcm16Base64: unknown) => {
      if (!isFromBarMainFrame(event)) return;
      if (typeof pcm16Base64 !== "string" || pcm16Base64.length === 0 || pcm16Base64.length > 262_144) return;
      liveAgent?.onBarAudioChunk(pcm16Base64);
    });

    ipcMain.on(IPC_CHANNELS.BAR_SCREEN_FRAME, (event, jpegDataUrl: unknown) => {
      if (!isFromBarMainFrame(event)) return;
      if (typeof jpegDataUrl !== "string" || !SAFE_FRAME_DATA_URL_RE.test(jpegDataUrl)) return;
      if (!barState.micActive && screenFrameWaiters.length === 0) return;
      latestScreenFrame = { dataUrl: jpegDataUrl, at: Date.now() };
      if (screenFrameWaiters.length > 0) {
        const waiters = screenFrameWaiters.splice(0, screenFrameWaiters.length);
        for (const resolveWaiter of waiters) resolveWaiter(jpegDataUrl);
      }
      if (!barState.screenSharing && barState.micActive) {
        updateBarStatus({ screenSharing: true });
      }
      liveAgent?.onBarScreenFrame(jpegDataUrl);
    });

    ipcMain.handle(IPC_CHANNELS.BAR_COMMAND, async (event, text: unknown) => {
      if (!isFromBarMainFrame(event)) throw new Error("Unauthorized IPC sender.");
      if (typeof text !== "string") throw new Error("Command text must be a string.");
      const trimmed = text.trim();
      if (!trimmed) return;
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
      if (mcpHost) {
        await mcpHost.waitUntilReady().catch(() => {});
      }
      if (seq !== commandSeq || cmdAbort.signal.aborted) return;

      const run = (async () => {
        try {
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
          const safeMessage = scrubSecrets(err instanceof Error ? err.message : String(err));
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
      activeCommandRun = run.finally(() => {
        if (activeCommandRun === run) {
          activeCommandRun = null;
        }
      });
      await run;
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
            await mcpHost.initialize(updated.enabledPlugins).catch((err) => {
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
          await mcpHost!.initialize(updated.enabledPlugins).catch((err) => {
            console.warn("MCP plugin toggle failed:", err instanceof Error ? err.message : err);
          });
          liveAgent?.handleSettingsChanged(current, updated);

          return mcpHost!.listPlugins(updated.enabledPlugins);
        });
      },
    );
  }
}
