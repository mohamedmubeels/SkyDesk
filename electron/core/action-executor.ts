import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {
  ActionRecord,
  AppSettings,
  ApprovalRequest,
  BarStatusPayload,
  DesktopAction,
  OverlayEvent,
} from "../shared/types";
import type { KeyVaultStore } from "./key-vault";
import type { McpPluginHost } from "./mcp-host";
import { assessActionRisk, describeDesktopAction, normalizeChord, scrubSecrets, type RiskAssessment } from "./policy";
import type { Win32Driver } from "./win32-driver";
import { probeControlAtPoint, probeFocusedControl, type UiaControl } from "./win32-uia";
import { launchWindowsApp } from "./windows-apps";

const MAX_ACTION_HISTORY = 40;
const APPROVAL_WAIT_TIMEOUT_MS = 120_000;
const FALLBACK_DISPLAY_BOUNDS: ScreenRect = { x: 0, y: 0, width: 1920, height: 1080 };

export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface ScreenAdapter {
  getPrimaryDisplayBounds(): ScreenRect;
  getDisplayBoundsForPoint(dipPoint: ScreenPoint): ScreenRect;
  getDisplayBoundsForRect(rect: ScreenRect): ScreenRect;
  dipToScreenPoint(dipPoint: ScreenPoint): ScreenPoint;
  screenToDipPoint(physPoint: ScreenPoint): ScreenPoint;
  getCursorScreenPoint(): ScreenPoint;
}

export function createDefaultScreenAdapter(): ScreenAdapter {
  let electronScreen: typeof import("electron").screen | null = null;
  if (process.versions.electron) {
    try {
      // Lazy require keeps pure-Node test suites free of Electron runtime bootstrap.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require("electron") as typeof import("electron");
      if (mod && typeof mod === "object" && mod.screen) {
        electronScreen = mod.screen;
      }
    } catch {
      electronScreen = null;
    }
  }
  if (electronScreen) {
    const scr = electronScreen;
    return {
      getPrimaryDisplayBounds: () => scr.getPrimaryDisplay().bounds,
      getDisplayBoundsForPoint: (dipPoint) => scr.getDisplayNearestPoint(dipPoint).bounds,
      getDisplayBoundsForRect: (rect) => scr.getDisplayMatching(rect).bounds,
      dipToScreenPoint: (dipPoint) =>
        process.platform === "win32" ? scr.dipToScreenPoint(dipPoint) : dipPoint,
      screenToDipPoint: (physPoint) =>
        process.platform === "win32" ? scr.screenToDipPoint(physPoint) : physPoint,
      getCursorScreenPoint: () => scr.getCursorScreenPoint(),
    };
  }
  return {
    getPrimaryDisplayBounds: () => ({ ...FALLBACK_DISPLAY_BOUNDS }),
    getDisplayBoundsForPoint: () => ({ ...FALLBACK_DISPLAY_BOUNDS }),
    getDisplayBoundsForRect: () => ({ ...FALLBACK_DISPLAY_BOUNDS }),
    dipToScreenPoint: (dipPoint) => ({ x: Math.round(dipPoint.x), y: Math.round(dipPoint.y) }),
    screenToDipPoint: (physPoint) => ({ x: Math.round(physPoint.x), y: Math.round(physPoint.y) }),
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
  };
}

export function clampNorm(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1000, Math.round(value)));
}

export function normalizedToDisplayDip(
  nx: number,
  ny: number,
  displayBounds?: ScreenRect,
  screenAdapter: ScreenAdapter = createDefaultScreenAdapter(),
): ScreenPoint {
  const bounds = displayBounds ?? screenAdapter.getPrimaryDisplayBounds();
  const cx = clampNorm(nx);
  const cy = clampNorm(ny);
  return {
    x: bounds.x + Math.min(bounds.width - 1, Math.round((cx * bounds.width) / 1000)),
    y: bounds.y + Math.min(bounds.height - 1, Math.round((cy * bounds.height) / 1000)),
  };
}

export function normalizedToPhysical(
  nx: number,
  ny: number,
  displayBounds?: ScreenRect,
  screenAdapter: ScreenAdapter = createDefaultScreenAdapter(),
): ScreenPoint {
  const dip = normalizedToDisplayDip(nx, ny, displayBounds, screenAdapter);
  return screenAdapter.dipToScreenPoint(dip);
}

export function physicalToNormalized(
  px: number,
  py: number,
  displayBounds?: ScreenRect,
  screenAdapter: ScreenAdapter = createDefaultScreenAdapter(),
): ScreenPoint {
  const bounds = displayBounds ?? screenAdapter.getPrimaryDisplayBounds();
  const dip = screenAdapter.screenToDipPoint({ x: px, y: py });
  return {
    x: clampNorm(((dip.x - bounds.x) * 1000) / Math.max(1, bounds.width)),
    y: clampNorm(((dip.y - bounds.y) * 1000) / Math.max(1, bounds.height)),
  };
}

export function getDisplayBoundsForPhysicalPoint(
  phys: ScreenPoint,
  screenAdapter: ScreenAdapter = createDefaultScreenAdapter(),
): ScreenRect {
  const dip = screenAdapter.screenToDipPoint(phys);
  return screenAdapter.getDisplayBoundsForPoint(dip);
}

export function physicalToOverlayCursor(
  phys: ScreenPoint,
  label?: string,
  displayBounds?: ScreenRect,
  screenAdapter: ScreenAdapter = createDefaultScreenAdapter(),
): { event: OverlayEvent; displayBounds: ScreenRect } {
  const bounds = displayBounds ?? getDisplayBoundsForPhysicalPoint(phys, screenAdapter);
  const dip = screenAdapter.screenToDipPoint(phys);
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

function capStatusText(text: string, maxLen = 160): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

export class ActionCancelledError extends Error {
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

export interface NumberedTarget {
  control: UiaControl;
  physX: number;
  physY: number;
  normX: number;
  normY: number;
  displayBounds: ScreenRect;
}

export interface ActionExecutorWindowManager {
  sendOverlayEvent(
    event: OverlayEvent,
    options?: { autoClearMs?: number; displayBounds?: ScreenRect },
  ): void;
  scheduleOverlayHide(delayMs?: number): void;
  clearOverlay(): void;
  showBar(focus?: boolean): void;
  restoreBar(): void;
  parkBarForCapture(point?: ScreenPoint): boolean;
  getBarWindow(): { getBounds(): ScreenRect } | null;
  getActiveCaptureDisplay?(): { bounds: ScreenRect };
  getLastExternalWindow(): { hwnd: bigint } | null;
  releaseFocusToExternalWindow(driver?: Win32Driver | null): boolean;
  releaseFocusWithDetails(driver?: Win32Driver | null): {
    hasExternalFocus: boolean;
    changedFocus: boolean;
  };
  isDoubleEscapeArmed(): boolean;
  armDoubleEscape(): void;
  disarmDoubleEscape(): void;
}

export interface ActionExecutorDeps {
  windowManager: ActionExecutorWindowManager;
  driver: Win32Driver | null;
  keyVault: Pick<KeyVaultStore, "loadSettings">;
  mcpHost: Pick<McpPluginHost, "requiresApproval" | "callTool">;
  onUpdateStatus: (patch: Partial<BarStatusPayload>) => void;
  isMicActive: () => boolean;
  onApprovalDeclined?: () => void;
  screenAdapter?: ScreenAdapter;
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
    { physX: number; physY: number; dipX: number; dipY: number; displayBounds: ScreenRect }
  >();
  private actionDisplayBounds = new WeakMap<DesktopAction, ScreenRect>();
  private readonly screenAdapter: ScreenAdapter;

  constructor(private readonly deps: ActionExecutorDeps) {
    this.screenAdapter = deps.screenAdapter ?? createDefaultScreenAdapter();
  }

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
    displayBounds?: ScreenRect,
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
    displayBounds?: ScreenRect,
  ): T {
    if (
      typeof physX === "number" &&
      typeof physY === "number" &&
      Number.isFinite(physX) &&
      Number.isFinite(physY)
    ) {
      const roundedPhys = { x: Math.round(physX), y: Math.round(physY) };
      const dip = this.screenAdapter.screenToDipPoint(roundedPhys);
      const disp = displayBounds ?? this.screenAdapter.getDisplayBoundsForPoint(dip);
      this.exactPhysicalPoints.set(action, {
        physX: roundedPhys.x,
        physY: roundedPhys.y,
        dipX: dip.x,
        dipY: dip.y,
        displayBounds: disp,
      });
      this.actionDisplayBounds.set(action, disp);
    }
    return this.bindDisplayBounds(action, displayBounds);
  }

  private resolveActionCoords(action: DesktopAction, nx: number, ny: number): {
    phys: ScreenPoint;
    dip: ScreenPoint;
    displayBounds: ScreenRect;
  } {
    const bound = this.exactPhysicalPoints.get(action);
    if (bound) {
      return {
        phys: { x: bound.physX, y: bound.physY },
        dip: { x: bound.dipX, y: bound.dipY },
        displayBounds: bound.displayBounds,
      };
    }
    const boundDisplay = this.actionDisplayBounds.get(action) ?? this.deps.windowManager.getActiveCaptureDisplay?.().bounds;
    const displayBounds = boundDisplay ?? this.screenAdapter.getPrimaryDisplayBounds();
    return {
      phys: normalizedToPhysical(nx, ny, displayBounds, this.screenAdapter),
      dip: normalizedToDisplayDip(nx, ny, displayBounds, this.screenAdapter),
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
    options?: { intermediate?: boolean },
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

    const run = this.runBatchInternal(actions, task, controller, options?.intermediate === true).finally(() => {
      externalSignal?.removeEventListener("abort", onExternalAbort);
    });
    this.activeRun = run;
    return run;
  }

  private async runBatchInternal(
    actions: DesktopAction[],
    task: string,
    controller: AbortController,
    intermediate: boolean,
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

      // Let the single overlay cursor linger briefly at the destination.
      if (!placedPersistentOverlay) {
        this.deps.windowManager.scheduleOverlayHide(900);
      }
      this.deps.windowManager.restoreBar();

      const safeSummary = scrubSecrets(finalSummary);
      this.deps.onUpdateStatus({
        mode: intermediate ? "working" : "done",
        reply: intermediate ? "" : safeSummary,
        statusText: capStatusText(safeSummary, 160),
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
          statusText: capStatusText(safeMessage, 160),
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

  private async ensureExternalFocus(signal: AbortSignal, alreadyReleased = false, expected?: bigint): Promise<void> {
    const { driver, windowManager } = this.deps;
    if (!alreadyReleased) {
      const res = windowManager.releaseFocusWithDetails(driver);
      if (res.changedFocus) {
        await delay(40, undefined, { signal });
      }
    }
    if (!driver) return;
    const active = driver.activeWindowInfo();
    signal.throwIfAborted();
    if (expected !== undefined && active?.hwnd !== expected) {
      throw new Error("Paused · Foreground window changed");
    }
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

    if (isPointerAction(action)) this.assertPluginEnabled("win32-input", "Windows Native Input Controller", settings);
    let keyboardTarget: bigint | undefined;
    let controlLabel: string | undefined;
    let isPasswordField = false;
    let releasedExternalFocus = false;

    if (
      driver &&
      (action.type === "click" ||
        action.type === "double_click" ||
        action.type === "right_click" ||
        action.type === "drag")
    ) {
      const rel = windowManager.releaseFocusWithDetails(driver);
      releasedExternalFocus = rel.hasExternalFocus;
      if (rel.changedFocus) await delay(40, undefined, { signal });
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
      const rel = windowManager.releaseFocusWithDetails(driver);
      releasedExternalFocus = rel.hasExternalFocus;
      if (rel.changedFocus) await delay(35, undefined, { signal });
      const active = driver.activeWindowInfo();
      const externalHwnd =
        active && active.pid !== process.pid
          ? active.hwnd
          : windowManager.getLastExternalWindow()?.hwnd ?? null;
      keyboardTarget = externalHwnd ?? undefined;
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
        if (!signal.aborted) this.deps.onApprovalDeclined?.();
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
        if (!driver) throw new Error("Win32 input driver is only available on Windows x64.");
        const { phys, displayBounds } = this.resolveActionCoords(action, action.x, action.y);
        await driver.glideTo(phys, {
          virtual: "preview",
          speed: settings.actionSpeed,
          signal,
          onFrame: (pt) => {
            const payload = physicalToOverlayCursor(pt, action.label, undefined, this.screenAdapter);
            windowManager.sendOverlayEvent(payload.event, { displayBounds: payload.displayBounds });
          },
        });
        windowManager.sendOverlayEvent(
          { type: "halo", x: action.x, y: action.y, ok: true },
          { displayBounds },
        );
        return action.label ? `Pointed to ${action.label}` : "Moved assistant pointer";
      }

      case "click":
      case "double_click":
      case "right_click": {
        // A click can navigate within the same HWND. Drop the previous page's marks.
        windowManager.clearOverlay();
        if (!driver) throw new Error("Win32 input driver is only available on Windows x64.");

        const { dip, phys, displayBounds } = this.resolveActionCoords(action, action.x, action.y);
        const origin = driver.cursorPos();
        windowManager.releaseFocusToExternalWindow(driver);
        if (windowManager.parkBarForCapture(dip)) {
          await delay(35, undefined, { signal });
        }

        await driver.glideTo(phys, {
          virtual: true,
          speed: settings.actionSpeed,
          signal,
          onFrame: (pt) => {
            const payload = physicalToOverlayCursor(pt, action.target, undefined, this.screenAdapter);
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
              ephemeral: true,
            },
            { autoClearMs: 650, displayBounds },
          );
        }

        const button = action.type === "right_click" ? "right" : "left";
        const count = action.type === "double_click" ? 2 : 1;
        await driver.click(phys, button, count, signal, { skipGlide: true, origin });

        const active = driver.activeWindowInfo();
        this.lastClickedHwnd = active?.hwnd ?? null;
        this.lastClickedIsPassword = isPasswordField;
        return describeDesktopAction(action);
      }

      case "drag": {
        if (!driver) throw new Error("Win32 input driver is only available on Windows x64.");

        const origin = this.resolveActionCoords(action, action.from_x, action.from_y);
        const dest = this.resolveActionCoords(action, action.to_x, action.to_y);
        windowManager.releaseFocusToExternalWindow(driver);
        if (windowManager.parkBarForCapture(origin.dip)) {
          await delay(35, undefined, { signal });
        }

        await driver.drag(origin.phys, dest.phys, signal, (pt) => {
          const payload = physicalToOverlayCursor(pt, "Dragging", undefined, this.screenAdapter);
          windowManager.sendOverlayEvent(payload.event, { displayBounds: payload.displayBounds });
        }, settings.actionSpeed);
        windowManager.sendOverlayEvent(
          { type: "halo", x: action.to_x, y: action.to_y, ok: true },
          { displayBounds: dest.displayBounds },
        );
        return describeDesktopAction(action);
      }

      case "scroll": {
        if (!driver) throw new Error("Win32 input driver is only available on Windows x64.");

        const focus = windowManager.releaseFocusWithDetails(driver);
        if (focus.changedFocus) await delay(35, undefined, { signal });

        if (action.x !== undefined && action.y !== undefined) {
          const target = this.resolveActionCoords(action, action.x, action.y);
          await driver.glideTo(target.phys, {
            speed: settings.actionSpeed,
            signal,
            onFrame: (pt) => {
              const payload = physicalToOverlayCursor(pt, "Scroll", undefined, this.screenAdapter);
              windowManager.sendOverlayEvent(payload.event, { displayBounds: payload.displayBounds });
            },
          });
        } else {
          // Ensure cursor isn't parked over SkyDesk's bar (on whichever monitor the bar is on).
          const barBounds = windowManager.getBarWindow()?.getBounds();
          const curDip = this.screenAdapter.getCursorScreenPoint();
          if (
            barBounds &&
            curDip.x >= barBounds.x &&
            curDip.x <= barBounds.x + barBounds.width &&
            curDip.y >= barBounds.y &&
            curDip.y <= barBounds.y + barBounds.height
          ) {
            const barDisp = this.screenAdapter.getDisplayBoundsForRect(barBounds);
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
            const safePhys = this.screenAdapter.dipToScreenPoint(safeDip);
            await driver.glideTo(safePhys, {
              speed: settings.actionSpeed,
              signal,
              onFrame: (pt) => {
                const payload = physicalToOverlayCursor(pt, undefined, undefined, this.screenAdapter);
                windowManager.sendOverlayEvent(payload.event, { displayBounds: payload.displayBounds });
              },
            });
          }
        }
        driver.scroll(action.dy);
        return action.dy >= 0 ? "Scrolled down" : "Scrolled up";
      }

      case "type": {
        if (!driver) throw new Error("Win32 input driver is only available on Windows x64.");
        await this.ensureExternalFocus(signal, releasedExternalFocus, keyboardTarget);
        await driver.typeText(action.text, signal, settings.actionSpeed);
        if (action.submit) {
          await this.ensureExternalFocus(signal, true, keyboardTarget);
          driver.pressChord("enter");
        }
        return "Typed text";
      }

      case "key": {
        if (!driver) throw new Error("Win32 input driver is only available on Windows x64.");
        await this.ensureExternalFocus(signal, releasedExternalFocus, keyboardTarget);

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
        return await launchWindowsApp(action.app, { browser: action.browser });
      }

      case "annotate": {
        const displayBounds =
          this.actionDisplayBounds.get(action) ?? windowManager.getActiveCaptureDisplay?.().bounds ?? this.screenAdapter.getPrimaryDisplayBounds();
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
          this.screenAdapter.getPrimaryDisplayBounds();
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
        return scrubSecrets(output).slice(0, 8192);
      }

      case "done": {
        return action.summary;
      }
    }
  }
}
