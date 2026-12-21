import { existsSync } from "node:fs";
import path from "node:path";
import {
  BrowserWindow,
  Menu,
  Tray,
  desktopCapturer,
  globalShortcut,
  nativeImage,
  nativeTheme,
  screen,
  session,
  type DesktopCapturerSource,
  type Display,
  type Rectangle,
} from "electron";
import { IPC_CHANNELS } from "../shared/ipc";
import type { BarStatusPayload, OverlayEvent } from "../shared/types";
import type { ActiveWindowInfo, Win32Driver } from "../core/win32-driver";

export const BAR_DEFAULT_WIDTH = 400;
export const BAR_DEFAULT_HEIGHT = 98;
const BAR_MIN_WIDTH = 92;
const BAR_MAX_WIDTH = 760;
const BAR_MIN_HEIGHT = 88;
const BAR_TOP_OFFSET = 0;
const DOUBLE_ESCAPE_WINDOW_MS = 1000;

export interface WindowManagerCallbacks {
  onShowBar: () => void;
  onToggleListening: () => void;
  onStopAction: () => void;
  onEmergencyAbort: () => void;
  onCopyScreen?: () => void;
  onQuit: () => void;
  canEmergencyAbort?: () => boolean;
  onBarReady?: () => void;
  onBarClosed?: () => void;
  onDisplayChanged?: () => void;
  onOverlayVisibilityChange?: () => void;
  onOverlayCleared?: () => void;
}

function resolvePreloadPath(): string {
  return path.join(__dirname, "../preload.js");
}

function loadRendererPage(win: BrowserWindow, page: "bar.html" | "overlay.html"): void {
  const devServerUrl = process.env.VITE_DEV_SERVER_URL?.trim();
  if (devServerUrl) {
    const base = devServerUrl.replace(/\/+$/, "");
    void win.loadURL(`${base}/${page}`);
    return;
  }
  const distPath =
    page === "bar.html"
      ? path.join(__dirname, "../../dist/bar.html")
      : path.join(__dirname, "../../dist/overlay.html");
  void win.loadFile(distPath);
}

function lockWindowNavigation(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => {
    event.preventDefault();
  });
}

function resolveTrayIcon(): Electron.NativeImage {
  const candidates = [
    path.join(__dirname, "../../build/tray.png"),
    path.join(__dirname, "../../build/icon.png"),
    path.join(process.resourcesPath ?? "", "build/tray.png"),
    path.join(process.resourcesPath ?? "", "build/icon.png"),
  ];
  for (const candidate of candidates) {
    if (!candidate || !existsSync(candidate)) continue;
    const loaded = nativeImage.createFromPath(candidate);
    if (!loaded.isEmpty()) {
      return loaded.resize({ width: 18, height: 18 });
    }
  }
  return nativeImage.createEmpty();
}

export function selectPrimaryScreenSource(
  sources: DesktopCapturerSource[],
  primaryDisplayId: number,
  driver: Win32Driver | null,
): DesktopCapturerSource | null {
  const only = (list: DesktopCapturerSource[]) => (list.length === 1 ? list[0] : null);
  const named = sources.filter((source) => source.display_id === String(primaryDisplayId));
  if (named.length > 0) return only(named);
  if (sources.length <= 1) return only(sources);
  // Windows non-DXGI capture can omit display_id; fall back to Win32 primary index.
  if (!driver || sources.some((source) => Boolean(source.display_id))) return null;
  const primaryIndex = driver.primaryDisplayIndex();
  if (primaryIndex === null || !Number.isSafeInteger(primaryIndex)) return null;
  return only(sources.filter((source) => source.id.startsWith(`screen:${primaryIndex}:`)));
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

export class WindowManager {
  private overlayWindow: BrowserWindow | null = null;
  private barWindow: BrowserWindow | null = null;
  private tray: Tray | null = null;
  private driver: Win32Driver | null = null;

  private parked = false;
  private lastBarBounds: Rectangle | null = null;
  private anchorCenterX: number | null = null;
  private anchorTopY: number | null = null;
  private barDragState: { startCursorX: number; startCursorY: number; startBounds: Rectangle } | null = null;
  private lastExternalWindow: ActiveWindowInfo | null = null;
  private externalWatchTimer: NodeJS.Timeout | null = null;

  private registeredHotkey: string | null = null;
  private hotkeyCallback: (() => void) | null = null;
  private hotkeySuspended = false;
  private escapeArmed = false;
  private lastEscapeAt = 0;
  private overlayReady = false;
  private pendingOverlayEvents: OverlayEvent[] = [];
  private activeAssistantName = "SkyDesk";
  private contentProtected = false;
  private lastTrayTooltip = "";

  private overlayAutoClearTimer: NodeJS.Timeout | null = null;
  private overlayHideTimer: NodeJS.Timeout | null = null;
  private displayListenersAttached = false;
  private mediaHandlersRegistered = false;
  private targetCaptureDisplayId: number | null = null;

  private readonly handleDisplayChange = () => {
    this.barDragState = null;
    this.syncOverlayBounds();
    if (this.barWindow && !this.barWindow.isDestroyed()) {
      const current = this.barWindow.getBounds();
      // Reset lastBarBounds so OS display scaling/relocation isn't mistaken for an intentional drag.
      this.lastBarBounds = null;
      this.resizeBar(current.width, current.height, { skipDragDetect: true });
    }
    this.callbacks.onDisplayChanged?.();
  };

  constructor(private readonly callbacks: WindowManagerCallbacks) {}

  createWindows(
    driver: Win32Driver | null,
    initialHotkey = "CommandOrControl+Space",
    hideFromCapture = false,
    initialBarPosition: { x: number; y: number } | null = null,
  ): boolean {
    this.driver = driver;
    this.contentProtected = Boolean(hideFromCapture);
    // Align native menus, scrollbars, and dialogs with SkyDesk's light frosted glass theme.
    try {
      nativeTheme.themeSource = "light";
    } catch {
      // Ignore on unsupported hosts
    }
    const primary = screen.getPrimaryDisplay();

    this.createBarWindow(primary, initialBarPosition);
    this.createOverlayWindow(primary);
    this.registerMediaHandlers();
    this.createTray();
    const hotkeyRegistered = this.registerGlobalHotkey(initialHotkey, () => this.callbacks.onToggleListening());
    this.trackLastExternalWindow(driver);
    this.attachDisplayListeners();
    return hotkeyRegistered;
  }

  private createOverlayWindow(primary: Display): void {
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) return;

    const overlay = new BrowserWindow({
      x: primary.bounds.x,
      y: primary.bounds.y,
      width: primary.bounds.width,
      height: primary.bounds.height,
      frame: false,
      transparent: true,
      focusable: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: resolvePreloadPath(),
        sandbox: true,
        contextIsolation: true,
        backgroundThrottling: false,
      },
    });

    overlay.setIgnoreMouseEvents(true);
    overlay.setAlwaysOnTop(true, "screen-saver");
    overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    if (process.platform === "win32" && this.contentProtected) {
      try {
        overlay.setContentProtection(true);
      } catch {
        // Older Windows builds may ignore content protection
      }
    }
    lockWindowNavigation(overlay);
    this.overlayReady = false;
    overlay.webContents.once("did-finish-load", () => {
      if (this.overlayWindow !== overlay || overlay.isDestroyed() || overlay.webContents.isDestroyed()) return;
      this.overlayReady = true;
      const queued = this.pendingOverlayEvents.splice(0, this.pendingOverlayEvents.length);
      for (const ev of queued) {
        overlay.webContents.send(IPC_CHANNELS.OVERLAY_EVENT, ev);
      }
    });
    loadRendererPage(overlay, "overlay.html");

    overlay.on("show", () => {
      this.callbacks.onOverlayVisibilityChange?.();
    });

    overlay.on("hide", () => {
      this.callbacks.onOverlayVisibilityChange?.();
    });

    overlay.on("closed", () => {
      if (this.overlayWindow === overlay) {
        this.overlayWindow = null;
      }
      this.callbacks.onOverlayVisibilityChange?.();
    });

    this.overlayWindow = overlay;
  }

  private createBarWindow(
    primary: Display,
    initialBarPosition: { x: number; y: number } | null = null,
  ): void {
    if (this.barWindow && !this.barWindow.isDestroyed()) return;

    let startWorkArea = primary.workArea;
    let resetAnchor = true;
    if (
      initialBarPosition &&
      Number.isFinite(initialBarPosition.x) &&
      Number.isFinite(initialBarPosition.y)
    ) {
      const targetDisplay = screen.getDisplayNearestPoint({
        x: Math.round(initialBarPosition.x + BAR_DEFAULT_WIDTH / 2),
        y: Math.round(initialBarPosition.y + BAR_DEFAULT_HEIGHT / 2),
      });
      startWorkArea = targetDisplay.workArea;
      this.anchorCenterX = initialBarPosition.x + BAR_DEFAULT_WIDTH / 2;
      this.anchorTopY = initialBarPosition.y;
      resetAnchor = false;
    }

    const initialBounds = this.computeBarBounds(
      startWorkArea,
      BAR_DEFAULT_WIDTH,
      BAR_DEFAULT_HEIGHT,
      resetAnchor,
    );
    this.lastBarBounds = initialBounds;

    const bar = new BrowserWindow({
      x: initialBounds.x,
      y: initialBounds.y,
      width: initialBounds.width,
      height: initialBounds.height,
      frame: false,
      transparent: true,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: resolvePreloadPath(),
        sandbox: true,
        contextIsolation: true,
        backgroundThrottling: false,
      },
    });

    bar.setAlwaysOnTop(true, "floating");
    bar.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    if (process.platform === "win32" && this.contentProtected) {
      try {
        bar.setContentProtection(true);
      } catch {
        // Older Windows builds may ignore content protection
      }
    }
    lockWindowNavigation(bar);

    bar.webContents.on("before-input-event", (_event, input) => {
      if (
        !this.escapeArmed &&
        this.callbacks.canEmergencyAbort?.() &&
        input.type === "keyDown" &&
        input.key === "Escape" &&
        !input.isAutoRepeat
      ) {
        this.handleEscapePress();
      }
    });

    let barReadyEmitted = false;
    const emitBarReady = () => {
      if (barReadyEmitted) return;
      barReadyEmitted = true;
      this.callbacks.onBarReady?.();
    };

    bar.once("ready-to-show", () => {
      this.showBar(true);
      emitBarReady();
    });

    bar.webContents.on("did-finish-load", () => {
      emitBarReady();
    });

    bar.on("closed", () => {
      if (this.barWindow === bar) {
        this.barWindow = null;
      }
      this.callbacks.onBarClosed?.();
    });

    loadRendererPage(bar, "bar.html");
    this.barWindow = bar;
  }

  private registerMediaHandlers(): void {
    if (this.mediaHandlersRegistered) return;
    this.mediaHandlersRegistered = true;

    session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
      try {
        const bar = this.barWindow;
        if (!bar || bar.isDestroyed() || !request.frame || request.frame !== bar.webContents.mainFrame) {
          callback({});
          return;
        }
        const displayId = this.getActiveCaptureDisplay().id;
        const sources = await desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: { width: 0, height: 0 },
        });
        const source = selectPrimaryScreenSource(sources, displayId, this.driver);
        if (source) this.targetCaptureDisplayId = displayId;
        callback(source ? { video: source } : {});
      } catch {
        try {
          callback({});
        } catch {
          // Callback may fail if requesting frame has already disposed.
        }
      }
    });

    session.defaultSession.setPermissionCheckHandler((webContents, permission, _origin, details) => {
      const bar = this.barWindow;
      const isBarWebContents = Boolean(
        bar &&
          !bar.isDestroyed() &&
          webContents === bar.webContents &&
          details?.isMainFrame !== false,
      );
      return isBarWebContents && (permission === "media" || permission === "display-capture");
    });

    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const bar = this.barWindow;
      const isBarWebContents = Boolean(
        bar &&
          !bar.isDestroyed() &&
          webContents === bar.webContents &&
          details?.isMainFrame !== false,
      );
      const allowed = isBarWebContents && (permission === "media" || permission === "display-capture");
      callback(allowed);
    });
  }

  releaseCaptureDisplay(): void {
    this.targetCaptureDisplayId = null;
  }

  getActiveCaptureDisplay(): Display {
    const primary = screen.getPrimaryDisplay();
    if (this.targetCaptureDisplayId !== null) {
      const explicit = screen.getAllDisplays().find((d) => d.id === this.targetCaptureDisplayId);
      if (explicit) return explicit;
    }
    // GetWindowRect returns physical pixels. Electron matches rectangles in DIP.
    const displayFor = (bounds: Rectangle) =>
      screen.getDisplayMatching(process.platform === "win32" && screen.screenToDipRect
        ? screen.screenToDipRect(null, bounds) : bounds);
    const active = this.driver?.activeWindowInfo() ?? null;
    if (active && active.pid !== process.pid && active.bounds && active.bounds.width > 0 && active.bounds.height > 0) {
      return displayFor(active.bounds);
    }
    if (this.lastExternalWindow?.bounds && this.lastExternalWindow.bounds.width > 0) {
      return displayFor(this.lastExternalWindow.bounds);
    }
    return primary;
  }

  private formatHotkeyLabel(accel: string): string {
    return accel.replace(/CommandOrControl/gi, "Ctrl").replace(/Super/gi, "Win");
  }

  updateTrayMenu(hotkey = this.registeredHotkey ?? "CommandOrControl+Space", assistantName = this.activeAssistantName): void {
    this.activeAssistantName = assistantName || "SkyDesk";
    if (!this.tray || this.tray.isDestroyed()) return;
    const menu = Menu.buildFromTemplate([
      {
        label: `Show ${this.activeAssistantName}`,
        click: () => this.callbacks.onShowBar(),
      },
      {
        label: `Toggle Listening (${this.formatHotkeyLabel(hotkey)})`,
        click: () => this.callbacks.onToggleListening(),
      },
      {
        label: "Settings",
        click: () => {
          this.showBar(true);
          this.barWindow?.webContents.send(IPC_CHANNELS.OPEN_SETTINGS);
        },
      },
      {
        label: "Copy screen in 3 seconds",
        enabled: !this.contentProtected,
        click: () => this.callbacks.onCopyScreen?.(),
      },
      {
        label: "Stop Action (Esc Esc)",
        click: () => this.callbacks.onStopAction(),
      },
      { type: "separator" },
      {
        label: "Quit",
        click: () => this.callbacks.onQuit(),
      },
    ]);
    this.tray.setContextMenu(menu);
  }

  private createTray(): void {
    if (this.tray) return;
    const tray = new Tray(resolveTrayIcon());
    tray.setToolTip("SkyDesk");
    this.tray = tray;
    this.updateTrayMenu();
    tray.on("click", () => this.callbacks.onShowBar());
  }

  private attachDisplayListeners(): void {
    if (this.displayListenersAttached) return;
    this.displayListenersAttached = true;
    screen.on("display-metrics-changed", this.handleDisplayChange);
    screen.on("display-removed", this.handleDisplayChange);
    screen.on("display-added", this.handleDisplayChange);
  }

  private detachDisplayListeners(): void {
    if (!this.displayListenersAttached) return;
    this.displayListenersAttached = false;
    screen.removeListener("display-metrics-changed", this.handleDisplayChange);
    screen.removeListener("display-removed", this.handleDisplayChange);
    screen.removeListener("display-added", this.handleDisplayChange);
  }

  private computeBarBounds(
    workArea: Rectangle,
    requestedWidth: number,
    requestedHeight: number,
    resetAnchor = false,
  ): Rectangle {
    const width = clamp(
      Math.ceil(requestedWidth),
      Math.min(BAR_MIN_WIDTH, workArea.width),
      Math.min(BAR_MAX_WIDTH, workArea.width),
    );
    const height = clamp(
      Math.ceil(requestedHeight),
      BAR_MIN_HEIGHT,
      Math.max(BAR_MIN_HEIGHT, workArea.height - 16),
    );

    if (resetAnchor || this.anchorCenterX === null || this.anchorTopY === null) {
      this.anchorCenterX = workArea.x + workArea.width / 2;
      this.anchorTopY = workArea.y + BAR_TOP_OFFSET;
    }

    const x = clamp(
      Math.round(this.anchorCenterX - width / 2),
      workArea.x,
      workArea.x + workArea.width - width,
    );
    const y = clamp(
      Math.round(this.anchorTopY),
      workArea.y,
      workArea.y + workArea.height - height,
    );

    return { x, y, width, height };
  }

  getBarWindow(): BrowserWindow | null {
    return this.barWindow;
  }

  getOverlayWindow(): BrowserWindow | null {
    return this.overlayWindow;
  }

  isContentProtected(): boolean {
    return this.contentProtected;
  }

  setContentProtection(enabled: boolean): void {
    this.contentProtected = Boolean(enabled);
    this.updateTrayMenu();
    if (process.platform !== "win32") return;
    for (const win of [this.overlayWindow, this.barWindow]) {
      if (!win || win.isDestroyed()) continue;
      try {
        win.setContentProtection(this.contentProtected);
      } catch {
        // Older Windows builds may ignore content protection
      }
    }
  }

  resizeBar(width: number, height: number, options: { skipDragDetect?: boolean } = {}): void {
    if (!this.barWindow || this.barWindow.isDestroyed()) return;
    if (!Number.isFinite(width) || !Number.isFinite(height)) return;

    const current = this.barWindow.getBounds();
    const workArea = screen.getDisplayMatching(current).workArea;

    // Detect intentional user drag (>2px tolerance for fractional DPI rounding) to update the horizontal anchor.
    if (
      !options.skipDragDetect &&
      !this.barDragState &&
      this.lastBarBounds &&
      (Math.abs(current.x - this.lastBarBounds.x) > 2 ||
        Math.abs(current.y - this.lastBarBounds.y) > 2)
    ) {
      this.anchorCenterX = current.x + current.width / 2;
      this.anchorTopY = current.y;
    }

    const next = this.computeBarBounds(workArea, width, height, false);
    this.lastBarBounds = next;

    if (
      next.x !== current.x ||
      next.y !== current.y ||
      next.width !== current.width ||
      next.height !== current.height
    ) {
      this.barWindow.setBounds(next);
    }
  }

  beginBarDrag(): void {
    if (!this.barWindow || this.barWindow.isDestroyed()) return;
    const cursor = screen.getCursorScreenPoint();
    const bounds = this.barWindow.getBounds();
    this.barDragState = {
      startCursorX: cursor.x,
      startCursorY: cursor.y,
      startBounds: { ...bounds },
    };
  }

  updateBarDrag(): void {
    if (!this.barWindow || this.barWindow.isDestroyed() || !this.barDragState) return;
    const cursor = screen.getCursorScreenPoint();
    const { startCursorX, startCursorY, startBounds } = this.barDragState;
    const rawX = Math.round(startBounds.x + (cursor.x - startCursorX));
    const rawY = Math.round(startBounds.y + (cursor.y - startCursorY));
    const workArea = screen.getDisplayNearestPoint(cursor).workArea;
    const x = clamp(rawX, workArea.x, workArea.x + workArea.width - startBounds.width);
    const y = clamp(rawY, workArea.y, workArea.y + workArea.height - startBounds.height);
    const next: Rectangle = { x, y, width: startBounds.width, height: startBounds.height };
    this.anchorCenterX = x + startBounds.width / 2;
    this.anchorTopY = y;
    this.lastBarBounds = next;
    const current = this.barWindow.getBounds();
    if (next.x !== current.x || next.y !== current.y) {
      if (typeof this.barWindow.setPosition === "function") {
        this.barWindow.setPosition(next.x, next.y);
      } else {
        this.barWindow.setBounds(next);
      }
    }
  }

  endBarDrag(): { x: number; y: number } | null {
    const hadDrag = Boolean(this.barDragState);
    if (hadDrag) {
      this.updateBarDrag();
    }
    this.barDragState = null;
    if (!hadDrag || !this.barWindow || this.barWindow.isDestroyed()) return null;
    const bounds = this.barWindow.getBounds();
    const centerX = this.anchorCenterX ?? bounds.x + bounds.width / 2;
    const topY = this.anchorTopY ?? bounds.y;
    return {
      x: Math.round(centerX - BAR_DEFAULT_WIDTH / 2),
      y: Math.round(topY),
    };
  }

  resetBarPosition(): void {
    this.barDragState = null;
    if (!this.barWindow || this.barWindow.isDestroyed()) return;
    const current = this.barWindow.getBounds();
    const primary = screen.getPrimaryDisplay();
    const next = this.computeBarBounds(primary.workArea, current.width, current.height, true);
    this.lastBarBounds = next;
    if (typeof this.barWindow.setPosition === "function") {
      this.barWindow.setPosition(next.x, next.y);
    } else {
      this.barWindow.setBounds(next);
    }
  }

  sendBarExpand(): void {
    if (!this.barWindow || this.barWindow.isDestroyed() || this.barWindow.webContents.isDestroyed()) return;
    this.barWindow.webContents.send(IPC_CHANNELS.BAR_EXPAND);
  }

  showBar(focus = true): void {
    if (!this.barWindow || this.barWindow.isDestroyed()) return;
    this.parked = false;
    if (focus) {
      this.barWindow.show();
      this.barWindow.focus();
    } else {
      this.barWindow.showInactive();
    }
  }

  hideBar(): void {
    this.parked = false;
    if (this.barWindow && !this.barWindow.isDestroyed() && this.barWindow.isVisible()) {
      this.barWindow.hide();
    }
  }

  parkBarForCapture(point?: { x: number; y: number }): boolean {
    if (!this.barWindow || this.barWindow.isDestroyed() || !this.barWindow.isVisible()) {
      return false;
    }
    if (point) {
      const bounds = this.barWindow.getBounds();
      const pad = 6;
      const overlaps =
        point.x >= bounds.x - pad &&
        point.y >= bounds.y - pad &&
        point.x <= bounds.x + bounds.width + pad &&
        point.y <= bounds.y + bounds.height + pad;
      if (!overlaps) return false;
    }
    this.parked = true;
    this.barWindow.hide();
    return true;
  }

  restoreBar(): void {
    if (!this.parked) return;
    this.parked = false;
    if (this.barWindow && !this.barWindow.isDestroyed() && !this.barWindow.isVisible()) {
      this.barWindow.showInactive();
    }
  }

  trackLastExternalWindow(driver: Win32Driver | null, intervalMs = 200): () => void {
    if (this.externalWatchTimer) {
      clearInterval(this.externalWatchTimer);
      this.externalWatchTimer = null;
    }
    this.driver = driver;
    if (!driver) return () => {};

    const sample = () => {
      if (!this.barWindow || this.barWindow.isDestroyed()) {
        if (this.externalWatchTimer) {
          clearInterval(this.externalWatchTimer);
          this.externalWatchTimer = null;
        }
        return;
      }
      if (this.barWindow.isFocused()) return;
      try {
        const fgHwnd = driver.activeWindow();
        if (fgHwnd === 0n) return;
        if (this.lastExternalWindow && fgHwnd === this.lastExternalWindow.hwnd) return;
        const info = driver.activeWindowInfo();
        if (info && info.hwnd !== 0n && info.pid !== process.pid) {
          this.lastExternalWindow = info;
        }
      } catch {
        // Ignore transient Win32 foreground inspection failures.
      }
    };

    sample();
    this.externalWatchTimer = setInterval(sample, intervalMs);
    this.externalWatchTimer.unref?.();

    return () => {
      if (this.externalWatchTimer) {
        clearInterval(this.externalWatchTimer);
        this.externalWatchTimer = null;
      }
    };
  }

  getLastExternalWindow(): ActiveWindowInfo | null {
    return this.lastExternalWindow;
  }

  releaseFocusToExternalWindow(driver: Win32Driver | null = this.driver): boolean {
    return this.releaseFocusWithDetails(driver).hasExternalFocus;
  }

  releaseFocusWithDetails(driver: Win32Driver | null = this.driver): {
    hasExternalFocus: boolean;
    changedFocus: boolean;
  } {
    const bar = this.barWindow;
    if (!bar || bar.isDestroyed()) return { hasExternalFocus: false, changedFocus: false };
    let changedFocus = false;

    const focusLastExternal = (): void => {
      if (!driver || !this.lastExternalWindow || this.lastExternalWindow.hwnd === 0n) return;
      changedFocus = true;
      const focused = driver.focusWindow(this.lastExternalWindow.hwnd);
      if (!focused) {
        this.lastExternalWindow = null;
      }
    };

    if (bar.isFocused()) {
      // Electron can still report the bar as focused after Windows has
      // activated another app. Blurring here would restore an older target.
      const foreground = driver?.activeWindowInfo();
      if (foreground && foreground.hwnd !== 0n && foreground.pid > 0 && foreground.pid !== process.pid) {
        this.lastExternalWindow = foreground;
        return { hasExternalFocus: true, changedFocus: false };
      }
      changedFocus = true;
      bar.blur();
      focusLastExternal();
      const stillSelfFocused =
        bar.isFocused() && (!driver || driver.activeWindowInfo()?.pid === process.pid);
      if (stillSelfFocused && bar.isVisible()) {
        bar.hide();
        bar.showInactive();
      }
    }

    if (!driver) return { hasExternalFocus: !bar.isFocused(), changedFocus };

    const current = driver.activeWindowInfo();
    if (current && current.pid === process.pid) {
      focusLastExternal();
      const verified = driver.activeWindowInfo();
      return {
        hasExternalFocus: Boolean(
          verified && verified.hwnd !== 0n && verified.pid !== process.pid && !bar.isFocused(),
        ),
        changedFocus,
      };
    }

    return {
      hasExternalFocus: Boolean(current && current.hwnd !== 0n && current.pid !== process.pid && !bar.isFocused()),
      changedFocus,
    };
  }

  sendBarStatus(payload: BarStatusPayload): void {
    if (!this.barWindow || this.barWindow.isDestroyed() || this.barWindow.webContents.isDestroyed()) return;
    this.barWindow.webContents.send(IPC_CHANNELS.BAR_STATUS, payload);
  }

  sendBarRequestFrame(): void {
    if (!this.barWindow || this.barWindow.isDestroyed() || this.barWindow.webContents.isDestroyed()) return;
    this.barWindow.webContents.send(IPC_CHANNELS.BAR_REQUEST_FRAME);
  }

  sendBarAudio(pcmBase64: string): void {
    if (!this.barWindow || this.barWindow.isDestroyed() || this.barWindow.webContents.isDestroyed()) return;
    this.barWindow.webContents.send(IPC_CHANNELS.BAR_AUDIO_OUTPUT, pcmBase64);
  }

  sendBarHistory(entries: import("../shared/types").ConversationEntry[]): void {
    if (!this.barWindow || this.barWindow.isDestroyed() || this.barWindow.webContents.isDestroyed()) return;
    this.barWindow.webContents.send(IPC_CHANNELS.HISTORY_UPDATE, entries);
  }

  private clearOverlayTimers(): void {
    if (this.overlayAutoClearTimer) {
      clearTimeout(this.overlayAutoClearTimer);
      this.overlayAutoClearTimer = null;
    }
    if (this.overlayHideTimer) {
      clearTimeout(this.overlayHideTimer);
      this.overlayHideTimer = null;
    }
  }

  private overlayDisplayBounds: Rectangle | null = null;

  private syncOverlayBounds(targetBounds?: Rectangle): void {
    if (!this.overlayWindow || this.overlayWindow.isDestroyed()) return;
    let bounds: Rectangle;
    if (targetBounds) {
      bounds = targetBounds;
    } else if (this.overlayDisplayBounds) {
      const center = {
        x: Math.round(this.overlayDisplayBounds.x + this.overlayDisplayBounds.width / 2),
        y: Math.round(this.overlayDisplayBounds.y + this.overlayDisplayBounds.height / 2),
      };
      bounds = screen.getDisplayNearestPoint(center).bounds;
    } else {
      bounds = screen.getPrimaryDisplay().bounds;
    }
    this.overlayDisplayBounds = bounds;
    const current = this.overlayWindow.getBounds();
    if (
      current.x !== bounds.x ||
      current.y !== bounds.y ||
      current.width !== bounds.width ||
      current.height !== bounds.height
    ) {
      this.overlayWindow.setBounds(bounds);
    }
  }

  sendOverlayEvent(
    event: OverlayEvent,
    options: { autoClearMs?: number; displayBounds?: Rectangle } = {},
  ): void {
    const overlay = this.overlayWindow;
    if (!overlay || overlay.isDestroyed()) return;

    if (event.type === "clear") {
      this.clearOverlay();
      return;
    }

    if (event.type === "cursor-hide") {
      if (overlay.isVisible() && this.overlayReady && !overlay.webContents.isDestroyed()) {
        overlay.webContents.send(IPC_CHANNELS.OVERLAY_EVENT, event);
      }
      return;
    }

    if (this.overlayHideTimer) {
      clearTimeout(this.overlayHideTimer);
      this.overlayHideTimer = null;
    }

    this.syncOverlayBounds(options.displayBounds);
    if (!overlay.isVisible()) {
      overlay.showInactive();
      this.callbacks.onOverlayVisibilityChange?.();
    }

    if (this.overlayReady && !overlay.webContents.isDestroyed()) {
      overlay.webContents.send(IPC_CHANNELS.OVERLAY_EVENT, event);
    } else {
      this.pendingOverlayEvents = [...this.pendingOverlayEvents.slice(-31), event];
    }

    if (options.autoClearMs && options.autoClearMs > 0) {
      if (this.overlayAutoClearTimer) clearTimeout(this.overlayAutoClearTimer);
      this.overlayAutoClearTimer = setTimeout(() => {
        this.overlayAutoClearTimer = null;
        this.clearOverlay();
      }, options.autoClearMs);
      this.overlayAutoClearTimer.unref?.();
    }
  }

  scheduleOverlayHide(delayMs = 850): void {
    if (this.overlayAutoClearTimer) return;
    if (this.overlayHideTimer) clearTimeout(this.overlayHideTimer);
    this.overlayHideTimer = setTimeout(() => {
      this.overlayHideTimer = null;
      if (this.overlayWindow && !this.overlayWindow.isDestroyed() && this.overlayWindow.isVisible()) {
        if (!this.overlayWindow.webContents.isDestroyed()) {
          this.overlayWindow.webContents.send(IPC_CHANNELS.OVERLAY_EVENT, {
            type: "cursor-hide",
          } satisfies OverlayEvent);
        }
        this.overlayWindow.hide();
        this.callbacks.onOverlayVisibilityChange?.();
      }
    }, delayMs);
    this.overlayHideTimer.unref?.();
  }

  clearOverlay(): void {
    this.clearOverlayTimers();
    this.overlayDisplayBounds = null;
    this.pendingOverlayEvents = [];
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      const wasVisible = this.overlayWindow.isVisible();
      if (!this.overlayWindow.webContents.isDestroyed()) {
        this.overlayWindow.webContents.send(IPC_CHANNELS.OVERLAY_EVENT, {
          type: "clear",
        } satisfies OverlayEvent);
      }
      if (wasVisible) {
        this.overlayWindow.hide();
        this.callbacks.onOverlayVisibilityChange?.();
      }
    }
    this.callbacks.onOverlayCleared?.();
  }

  isOverlayVisible(): boolean {
    return Boolean(this.overlayWindow && !this.overlayWindow.isDestroyed() && this.overlayWindow.isVisible());
  }

  registerGlobalHotkey(accelerator: string, onTrigger?: () => void): boolean {
    if (onTrigger) this.hotkeyCallback = onTrigger;

    const trimmed = accelerator.trim();
    if (!trimmed) return false;
    // Reserve Escape / Esc for the global emergency abort trigger.
    if (/^(?:esc|escape)$/i.test(trimmed)) return false;

    const previous = this.registeredHotkey;
    if (previous === trimmed && !this.hotkeySuspended) {
      return globalShortcut.isRegistered(trimmed);
    }

    // Try registering the new accelerator BEFORE unregistering the old one so we never drop both on conflict.
    let registeredNew = false;
    try {
      registeredNew = globalShortcut.register(trimmed, () => {
        if (!this.hotkeySuspended) this.hotkeyCallback?.();
      });
    } catch {
      registeredNew = false;
    }

    if (registeredNew) {
      if (previous && previous !== trimmed) {
        try {
          globalShortcut.unregister(previous);
        } catch {
          // Ignore cleanup errors on already-unregistered accelerators.
        }
      }
      this.registeredHotkey = trimmed;
      this.hotkeySuspended = false;
      this.updateTrayMenu(trimmed);
      return true;
    }
    return false;
  }

  suspendHotkey(): void {
    this.hotkeySuspended = true;
    this.disarmDoubleEscape();
    if (this.registeredHotkey) {
      try {
        globalShortcut.unregister(this.registeredHotkey);
      } catch {
        // Ignore
      }
    }
  }

  resumeHotkey(): void {
    if (!this.hotkeySuspended) return;
    this.hotkeySuspended = false;
    if (this.registeredHotkey) {
      try {
        globalShortcut.register(this.registeredHotkey, () => {
          if (!this.hotkeySuspended) this.hotkeyCallback?.();
        });
      } catch {
        // Ignore
      }
    }
  }

  getRegisteredHotkey(): string | null {
    return this.registeredHotkey;
  }

  armDoubleEscape(): void {
    if (this.escapeArmed) return;
    try {
      this.escapeArmed = globalShortcut.register("Escape", () => {
        this.handleEscapePress();
      });
    } catch {
      this.escapeArmed = false;
    }
  }

  disarmDoubleEscape(): void {
    this.lastEscapeAt = 0;
    if (!this.escapeArmed) return;
    try {
      globalShortcut.unregister("Escape");
    } catch {
      // Ignore
    }
    this.escapeArmed = false;
  }

  isDoubleEscapeArmed(): boolean {
    return this.escapeArmed;
  }

  private handleEscapePress(): void {
    const now = Date.now();
    if (this.lastEscapeAt > 0 && now - this.lastEscapeAt <= DOUBLE_ESCAPE_WINDOW_MS) {
      this.lastEscapeAt = 0;
      this.callbacks.onEmergencyAbort();
      return;
    }
    this.lastEscapeAt = now;
  }

  setTrayTooltip(text: string): void {
    if (text === this.lastTrayTooltip) return;
    if (this.tray && !this.tray.isDestroyed()) {
      this.lastTrayTooltip = text;
      this.tray.setToolTip(text);
    }
  }

  destroyTray(): void {
    if (this.tray && !this.tray.isDestroyed()) {
      this.tray.destroy();
    }
    this.tray = null;
  }

  dispose(): void {
    this.barDragState = null;
    this.detachDisplayListeners();
    if (this.externalWatchTimer) {
      clearInterval(this.externalWatchTimer);
      this.externalWatchTimer = null;
    }
    this.clearOverlayTimers();
    this.disarmDoubleEscape();
    if (this.registeredHotkey) {
      try {
        globalShortcut.unregister(this.registeredHotkey);
      } catch {
        // Ignore
      }
      this.registeredHotkey = null;
    }
    if (this.mediaHandlersRegistered) {
      try {
        session.defaultSession.setDisplayMediaRequestHandler(null);
        session.defaultSession.setPermissionRequestHandler(null);
        session.defaultSession.setPermissionCheckHandler(null);
      } catch {
        // Ignore session teardown errors if app is quitting
      }
      this.mediaHandlersRegistered = false;
    }
    this.destroyTray();
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      try {
        this.overlayWindow.destroy();
      } catch {
        // Ignore
      }
    }
    this.overlayWindow = null;
    if (this.barWindow && !this.barWindow.isDestroyed()) {
      try {
        this.barWindow.destroy();
      } catch {
        // Ignore
      }
    }
    this.barWindow = null;
    this.hotkeyCallback = null;
    this.lastExternalWindow = null;
  }
}
