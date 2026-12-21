import { spawn, type ChildProcess } from "node:child_process";
import { win32 as path } from "node:path";

export interface UiaControl {
  id: string;
  role: string;
  name: string;
  isPassword?: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface UiaSnapshot {
  window: string;
  title: string;
  controls: UiaControl[];
  visibleText?: string[];
}

export interface UiaProbeResult {
  ok: boolean;
  window?: string;
  control?: UiaControl;
  error?: string;
}

const UIA_DAEMON_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false))
$writer.AutoFlush = $true
$wpf = [IO.Path]::Combine([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory(), 'WPF')
$refs = foreach ($lib in 'WindowsBase', 'UIAutomationTypes', 'UIAutomationClient') {
  $file = [IO.Path]::Combine($wpf, $lib + '.dll')
  [void][Reflection.Assembly]::LoadFrom($file)
  $file
}
Import-Module -Name ([IO.Path]::Combine($PSHOME, 'Modules', 'Microsoft.PowerShell.Utility', 'Microsoft.PowerShell.Utility.psd1'))
Add-Type -ReferencedAssemblies $refs -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Windows;
using System.Windows.Automation;

public sealed class SkyControl {
  public string id, role, name;
  public bool isPassword;
  public double x, y, width, height;
}

public sealed class SkyUiaResult {
  public bool ok;
  public string window;
  public string title;
  public string error;
  public List<string> visibleText = new List<string>();
  public List<SkyControl> controls = new List<SkyControl>();
}

public sealed class SkyActiveWindow {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Pixel pt);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, int flags);
  struct Pixel { public int x, y; }

  public string window;
  public string title;
  public List<SkyControl> controls = new List<SkyControl>();
  public List<string> visibleText = new List<string>();
  readonly IntPtr handle;
  readonly int owner, self;
  readonly AutomationElement root;
  readonly CacheRequest cache = new CacheRequest();
  readonly TreeWalker walker = TreeWalker.ControlViewWalker;
  readonly Stopwatch timer = Stopwatch.StartNew();
  int remaining = 1800;

  public static void InitDpi() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {}
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch {}
  }

  static string Identity(AutomationElement element, string prefix) {
    int[] id = element.GetRuntimeId();
    if (id == null || id.Length == 0) return prefix;
    using (var sha = SHA256.Create()) {
      var bytes = Encoding.UTF8.GetBytes(prefix + ":" + String.Join(".", id));
      return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
    }
  }

  static bool ValidRect(Rect box) {
    return !box.IsEmpty &&
      !Double.IsNaN(box.X) && !Double.IsInfinity(box.X) &&
      !Double.IsNaN(box.Y) && !Double.IsInfinity(box.Y) &&
      !Double.IsNaN(box.Width) && !Double.IsInfinity(box.Width) &&
      !Double.IsNaN(box.Height) && !Double.IsInfinity(box.Height);
  }

  public SkyActiveWindow(int selfPid) {
    self = selfPid;
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch {}
    handle = GetForegroundWindow();
    GetWindowThreadProcessId(handle, out owner);
    if (self <= 0 || owner <= 0 || owner == self || !Active()) throw new InvalidOperationException("No external active window");
    root = AutomationElement.FromHandle(handle);
    title = root.Current.Name ?? "";
    string stamp = owner + ":" + handle;
    try {
      using (var app = Process.GetProcessById(owner))
        stamp = owner + ":" + app.StartTime.Ticks + ":" + handle;
    } catch {}
    window = Identity(root, stamp);
    cache.Add(AutomationElement.ControlTypeProperty);
    cache.Add(AutomationElement.NameProperty);
    cache.Add(AutomationElement.ProcessIdProperty);
    cache.Add(AutomationElement.IsPasswordProperty);
    cache.Add(AutomationElement.IsOffscreenProperty);
    cache.Add(AutomationElement.IsEnabledProperty);
    cache.Add(AutomationElement.BoundingRectangleProperty);
  }

  public bool Active() {
    int pid;
    return handle != IntPtr.Zero && GetForegroundWindow() == handle &&
      GetWindowThreadProcessId(handle, out pid) != 0 && pid == owner &&
      IsWindowVisible(handle) && IsWindowEnabled(handle) && !IsIconic(handle);
  }

  static string Role(ControlType type) {
    if (type == ControlType.Button) return "button";
    if (type == ControlType.Hyperlink) return "link";
    if (type == ControlType.CheckBox) return "checkbox";
    if (type == ControlType.TabItem) return "tab";
    if (type == ControlType.RadioButton) return "radio";
    if (type == ControlType.MenuItem) return "menuitem";
    if (type == ControlType.Edit) return "edit";
    if (type == ControlType.ComboBox) return "combobox";
    if (type == ControlType.Slider) return "slider";
    return null;
  }

  public void Walk() {
    // Breadth-first scan ensures browser titlebars/toolbars (tabs, Ask Gemini, address bar)
    // are captured before exhausting budget deep inside a web page DOM.
    var queue = new Queue<KeyValuePair<AutomationElement, int>>();
    queue.Enqueue(new KeyValuePair<AutomationElement, int>(root, 0));
    while (queue.Count > 0 && remaining > 0 && timer.ElapsedMilliseconds < 900 && controls.Count < 240) {
      var item = queue.Dequeue();
      var parent = item.Key;
      var depth = item.Value;
      if (depth >= 24) continue;
      AutomationElement node = null;
      try { node = walker.GetFirstChild(parent, cache); } catch { continue; }
      while (node != null && remaining > 0 && timer.ElapsedMilliseconds < 900 && controls.Count < 240) {
        remaining--;
        try {
          var info = node.Cached;
          if (info.ProcessId > 0 && info.ProcessId != self && info.IsEnabled && !info.IsOffscreen) {
            var role = Role(info.ControlType);
            var box = info.BoundingRectangle;
            if (info.ControlType == ControlType.Text && !info.IsPassword && visibleText.Count < 32 &&
                ValidRect(box) && box.Width >= 2 && box.Height >= 2 &&
                !String.IsNullOrWhiteSpace(info.Name) && info.Name.Length <= 160) {
              visibleText.Add(info.Name);
            }
            if (role != null && ValidRect(box) && box.Width >= 2 && box.Height >= 2) {
              string name = "";
              try { name = info.Name ?? ""; } catch {}
              if (name.Length > 0 && name.Length <= 128) {
                controls.Add(new SkyControl {
                  id = Identity(node, info.ProcessId.ToString()),
                  role = role,
                  name = name,
                  isPassword = info.IsPassword,
                  x = box.X, y = box.Y, width = box.Width, height = box.Height
                });
              }
            }
            if (depth + 1 < 24) queue.Enqueue(new KeyValuePair<AutomationElement, int>(node, depth + 1));
          }
        } catch {}
        try { node = walker.GetNextSibling(node, cache); } catch { node = null; }
      }
    }
  }

  public static SkyControl ProbePoint(int x, int y, int selfPid, out string outWindow, out string outTitle) {
    outWindow = "";
    outTitle = "";
    InitDpi();
    var hwnd = WindowFromPoint(new Pixel { x = x, y = y });
    if (hwnd == IntPtr.Zero) return null;
    var rootHwnd = GetAncestor(hwnd, 2);
    if (rootHwnd == IntPtr.Zero) rootHwnd = hwnd;
    int hitPid;
    GetWindowThreadProcessId(rootHwnd, out hitPid);
    if (hitPid <= 0 || hitPid == selfPid) return null;
    if (!IsWindowVisible(rootHwnd) || !IsWindowEnabled(rootHwnd) || IsIconic(rootHwnd)) return null;

    var rootEl = AutomationElement.FromHandle(rootHwnd);
    outTitle = rootEl != null ? (rootEl.Current.Name ?? "") : "";
    string stamp = hitPid + ":" + rootHwnd;
    try {
      using (var app = Process.GetProcessById(hitPid))
        stamp = hitPid + ":" + app.StartTime.Ticks + ":" + rootHwnd;
    } catch {}
    outWindow = rootEl != null ? Identity(rootEl, stamp) : stamp;

    var el = AutomationElement.FromPoint(new Point(x, y));
    for (int i = 0; i < 4 && el != null; i++) {
      var cur = el.Current;
      if (cur.ProcessId == selfPid || !cur.IsEnabled || cur.IsOffscreen) return null;
      if (cur.ControlType != ControlType.Text && cur.ControlType != ControlType.Image) {
        var box = cur.BoundingRectangle;
        var hasBox = ValidRect(box);
        var role = Role(cur.ControlType) ?? "control";
        return new SkyControl {
          id = Identity(el, cur.ProcessId.ToString()),
          role = role,
          name = cur.Name ?? "",
          isPassword = cur.IsPassword,
          x = hasBox ? box.X : x,
          y = hasBox ? box.Y : y,
          width = hasBox ? box.Width : 0,
          height = hasBox ? box.Height : 0
        };
      }
      el = TreeWalker.ControlViewWalker.GetParent(el);
    }
    return null;
  }

  public static SkyControl FocusedControl(int selfPid, out string outWindow, out string outTitle) {
    outWindow = "";
    outTitle = "";
    InitDpi();
    var fg = GetForegroundWindow();
    if (fg == IntPtr.Zero) return null;
    int fgPid;
    GetWindowThreadProcessId(fg, out fgPid);
    if (fgPid <= 0 || fgPid == selfPid) return null;

    var rootEl = AutomationElement.FromHandle(fg);
    outTitle = rootEl != null ? (rootEl.Current.Name ?? "") : "";
    outWindow = rootEl != null ? Identity(rootEl, fgPid + ":" + fg) : (fgPid + ":" + fg);

    var el = AutomationElement.FocusedElement;
    if (el == null) return null;
    var cur = el.Current;
    if (cur.ProcessId == selfPid || !cur.IsEnabled) return null;
    var box = cur.BoundingRectangle;
    var hasBox = ValidRect(box);
    var role = Role(cur.ControlType) ?? "control";
    return new SkyControl {
      id = Identity(el, cur.ProcessId.ToString()),
      role = role,
      name = cur.Name ?? "",
      isPassword = cur.IsPassword,
      x = hasBox ? box.X : 0,
      y = hasBox ? box.Y : 0,
      width = hasBox ? box.Width : 0,
      height = hasBox ? box.Height : 0
    };
  }
}
'@
[SkyActiveWindow]::InitDpi()
$writer.WriteLine('{"ready":true}')
while (($line = [Console]::ReadLine()) -ne $null) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  try {
    $req = ConvertFrom-Json -InputObject $line
    if ($req.op -eq 'probe') {
      $pWin = ''
      $pTitle = ''
      $hit = [SkyActiveWindow]::ProbePoint([int]$req.x, [int]$req.y, [int]$req.self, [ref]$pWin, [ref]$pTitle)
      $res = [SkyUiaResult]::new()
      $res.ok = -not [string]::IsNullOrEmpty($pWin)
      $res.window = $pWin
      $res.title = $pTitle
      if ($hit -ne $null) { $res.controls.Add($hit) }
      $writer.WriteLine((ConvertTo-Json -InputObject $res -Depth 4 -Compress))
    } elseif ($req.op -eq 'focused') {
      $fWin = ''
      $fTitle = ''
      $hit = [SkyActiveWindow]::FocusedControl([int]$req.self, [ref]$fWin, [ref]$fTitle)
      $res = [SkyUiaResult]::new()
      $res.ok = -not [string]::IsNullOrEmpty($fWin)
      $res.window = $fWin
      $res.title = $fTitle
      if ($hit -ne $null) { $res.controls.Add($hit) }
      $writer.WriteLine((ConvertTo-Json -InputObject $res -Depth 4 -Compress))
    } else {
      $view = [SkyActiveWindow]::new([int]$req.self)
      $res = [SkyUiaResult]::new()
      $res.ok = $true
      $res.window = $view.window
      $res.title = $view.title
      $view.Walk()
      $res.controls = $view.controls
      if ($view.Active()) { $res.visibleText = $view.visibleText }
      $writer.WriteLine((ConvertTo-Json -InputObject $res -Depth 4 -Compress))
    }
  } catch {
    $err = @{ ok = $false; error = $_.Exception.Message }
    $writer.WriteLine((ConvertTo-Json -InputObject $err -Compress))
  }
}
`;

interface PendingCall {
  resolve: (value: unknown) => void;
  timer: NodeJS.Timeout;
  id?: number;
}

class PersistentUiaWorker {
  private child: ChildProcess | null = null;
  private readyPromise: Promise<void> | null = null;
  private rejectStartup: ((err: Error) => void) | null = null;
  private startupTimer: NodeJS.Timeout | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private activeCall: PendingCall | null = null;
  private buffer = "";
  private disposed = false;

  private ensureStarted(deadlineMs: number): Promise<void> {
    if (this.disposed) return Promise.reject(new Error("UIA daemon disposed"));
    if (this.child && this.child.exitCode === null && this.readyPromise) {
      return this.readyPromise;
    }
    this.close();

    const sysRoot = process.env.SystemRoot || "C:\\Windows";
    const psDir = path.join(sysRoot, "System32", "WindowsPowerShell", "v1.0");
    const psExe = path.join(psDir, "powershell.exe");

    this.readyPromise = new Promise<void>((resolve, reject) => {
      let readySettled = false;
      const child = spawn(
        psExe,
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Mta", "-Command", UIA_DAEMON_SCRIPT],
        {
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "ignore"],
          cwd: psDir,
          env: {
            SystemRoot: sysRoot,
            WINDIR: sysRoot,
            TEMP: process.env.TEMP,
            TMP: process.env.TMP,
            USERPROFILE: process.env.USERPROFILE,
            APPDATA: process.env.APPDATA,
            LOCALAPPDATA: process.env.LOCALAPPDATA,
            ProgramData: process.env.ProgramData,
            ProgramFiles: process.env.ProgramFiles,
            ComSpec: path.join(sysRoot, "System32", "cmd.exe"),
            PATH: [path.join(sysRoot, "System32"), sysRoot, psDir].join(";"),
            PSModulePath: path.join(psDir, "Modules"),
          },
        },
      );
      this.child = child;
      this.buffer = "";
      child.stdin?.on("error", () => {
        if (this.child === child) this.failActive();
      });

      const waitMs = Math.max(5500, Math.min(8000, deadlineMs - Date.now()));
      this.rejectStartup = (err: Error) => {
        if (!readySettled) {
          readySettled = true;
          this.rejectStartup = null;
          reject(err);
        }
      };
      this.startupTimer = setTimeout(() => {
        if (!readySettled && this.child === child) {
          this.rejectStartup?.(new Error("UIA daemon startup timed out"));
          this.close();
        }
      }, waitMs);
      this.startupTimer.unref?.();

      child.on("error", (err: unknown) => {
        if (this.child !== child) return;
        this.rejectStartup?.(err instanceof Error ? err : new Error(String(err)));
        if (this.startupTimer) {
          clearTimeout(this.startupTimer);
          this.startupTimer = null;
        }
        this.failActive();
      });

      child.on("close", () => {
        if (this.child !== child) return;
        this.rejectStartup?.(new Error("UIA daemon closed before ready"));
        if (this.startupTimer) {
          clearTimeout(this.startupTimer);
          this.startupTimer = null;
        }
        this.failActive();
        this.child = null;
        this.readyPromise = null;
      });

      child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
        if (this.child !== child) return;
        this.buffer += chunk;
        for (;;) {
          const idx = this.buffer.indexOf("\n");
          if (idx === -1) break;
          const line = this.buffer.slice(0, idx).trim();
          this.buffer = this.buffer.slice(idx + 1);
          if (!line) continue;
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(line) as Record<string, unknown>;
          } catch {
            if (this.activeCall) {
              this.failActive();
              this.close();
            }
            continue;
          }
          if (!readySettled && parsed.ready === true) {
            readySettled = true;
            this.rejectStartup = null;
            if (this.startupTimer) clearTimeout(this.startupTimer);
            this.startupTimer = null;
            resolve();
            continue;
          }
          if (this.activeCall) {
            const call = this.activeCall;
            this.activeCall = null;
            clearTimeout(call.timer);
            call.resolve(parsed);
          }
        }
      });
    });

    return this.readyPromise;
  }

  private failActive(): void {
    if (!this.activeCall) return;
    const call = this.activeCall;
    this.activeCall = null;
    clearTimeout(call.timer);
    call.resolve(null);
  }

  prewarm(): void {
    if (this.disposed || process.platform !== "win32") return;
    if (this.child && this.child.exitCode === null) return;
    void this.ensureStarted(Date.now() + 12_000).catch(() => {});
  }

  request<T>(payload: Record<string, unknown>, timeoutMs = 2500): Promise<T | null> {
    if (this.disposed || process.platform !== "win32" || timeoutMs <= 0) return Promise.resolve(null);
    const task = this.queue.then(async () => {
      if (this.disposed) return null;
      try {
        const wasCold = !this.child || this.child.exitCode !== null;
        const startDeadline = Date.now() + Math.max(timeoutMs, 6500);
        await this.ensureStarted(startDeadline);
        if (this.disposed) return null;
        const remainingMs = wasCold ? Math.max(1500, timeoutMs) : timeoutMs;
        if (
          remainingMs <= 0 ||
          !this.child?.stdin?.writable ||
          this.child.killed ||
          this.child.exitCode !== null
        ) {
          return null;
        }
        return await new Promise<T | null>((resolve) => {
          const timer = setTimeout(() => {
            this.failActive();
            this.close();
          }, remainingMs);
          timer.unref?.();
          this.activeCall = {
            resolve: (val) => resolve((val as T | null) ?? null),
            timer,
          };
          this.child!.stdin!.write(JSON.stringify(payload) + "\n");
        });
      } catch {
        this.close();
        return null;
      }
    });
    this.queue = task.catch(() => null);
    return task;
  }

  close(permanent = false): void {
    if (permanent) this.disposed = true;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.rejectStartup) {
      this.rejectStartup(new Error("UIA daemon closed"));
    }
    this.failActive();
    const c = this.child;
    this.child = null;
    this.readyPromise = null;
    this.buffer = "";
    if (c && c.exitCode === null) {
      try {
        c.kill();
      } catch {
        // Ignore
      }
    }
  }
}

const worker = new PersistentUiaWorker();
process.once("exit", () => worker.close());

export async function snapshotActiveWindow(selfPid = process.pid, timeoutMs = 5000): Promise<UiaSnapshot | null> {
  const res = await worker.request<{
    ok?: boolean;
    window?: string;
    title?: string;
    controls?: UiaControl[];
    visibleText?: string[];
  }>({ op: "snapshot", self: selfPid }, timeoutMs);
  if (!res?.ok || !Array.isArray(res.controls) || !res.window) return null;
  return {
    window: res.window,
    title: res.title ?? "",
    controls: res.controls,
    visibleText: res.visibleText ?? [],
  };
}

export async function probeControlAtPoint(
  screenX: number,
  screenY: number,
  selfPid = process.pid,
  timeoutMs = 2500,
): Promise<UiaProbeResult> {
  const res = await worker.request<{
    ok?: boolean;
    window?: string;
    controls?: UiaControl[];
    error?: string;
  }>({ op: "probe", self: selfPid, x: Math.round(screenX), y: Math.round(screenY) }, timeoutMs);
  if (!res?.ok) {
    return { ok: false, error: res?.error ?? "UIA probe unavailable" };
  }
  return {
    ok: true,
    window: res.window,
    control: res.controls?.[0],
  };
}

export async function probeFocusedControl(
  selfPid = process.pid,
  timeoutMs = 2500,
): Promise<UiaProbeResult> {
  const res = await worker.request<{
    ok?: boolean;
    window?: string;
    controls?: UiaControl[];
    error?: string;
  }>({ op: "focused", self: selfPid }, timeoutMs);
  if (!res?.ok) {
    return { ok: false, error: res?.error ?? "Focused UIA probe unavailable" };
  }
  return {
    ok: true,
    window: res.window,
    control: res.controls?.[0],
  };
}

export function findControlByName(snapshot: UiaSnapshot | null, query: string): UiaControl | null {
  if (!snapshot || !query.trim()) return null;
  const q = query.trim().toLowerCase();
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wordRe = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, "u");
  const interactive = new Set(["button", "tab", "link", "menuitem", "checkbox", "radio", "edit", "combobox"]);
  let best: UiaControl | null = null;
  let bestScore = -1;
  for (const c of snapshot.controls) {
    const name = c.name.trim().toLowerCase();
    if (!name) continue;
    let score = 0;
    if (name === q) score = 100;
    else if (name.startsWith(q)) score = 70;
    else if (wordRe.test(name)) score = 50;
    else if (name.includes(q)) score = 30;
    else continue;
    if (interactive.has(c.role)) score += 8;
    const area = Math.max(1, c.width * c.height);
    if (area < 50_000) score += 2;
    score -= Math.min(10, name.length / 25);
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

export function findControlAtPoint(
  snapshot: UiaSnapshot | null,
  screenX: number,
  screenY: number,
): UiaControl | null {
  if (!snapshot) return null;
  let best: UiaControl | null = null;
  let bestArea = Infinity;
  for (let i = 0; i < snapshot.controls.length; i += 1) {
    const c = snapshot.controls[i];
    if (
      screenX >= c.x &&
      screenX <= c.x + c.width &&
      screenY >= c.y &&
      screenY <= c.y + c.height
    ) {
      const area = c.width * c.height;
      if (area < bestArea) {
        best = c;
        bestArea = area;
      }
    }
  }
  return best;
}

export function prewarmUiaWorker(): void {
  worker.prewarm();
}

export function closeUiaWorker(): void {
  worker.close(true);
}
