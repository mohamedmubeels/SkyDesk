import assert from "node:assert/strict";
import test from "node:test";
import { createWin32Driver } from "../electron/core/win32-driver";
import { closeUiaWorker, probeControlAtPoint, snapshotActiveWindow } from "../electron/core/win32-uia";
import { launchWindowsApp, listSupportedApps } from "../electron/core/windows-apps";

test("Win32 koffi driver is idempotent and reads virtual screen bounds, cursor, and active window", () => {
  const driver = createWin32Driver();
  const driver2 = createWin32Driver();
  const bounds = driver2.virtualScreenBounds();
  assert.ok(bounds.width >= 320 && bounds.height >= 240);

  const pos = driver.cursorPos();
  assert.ok(Number.isFinite(pos.x) && Number.isFinite(pos.y));

  const info = driver.activeWindowInfo();
  if (info) {
    assert.ok(info.pid > 0);
    assert.equal(typeof info.hwnd, "bigint");
    assert.equal(typeof info.title, "string");
  }
});

test("Persistent UIA worker recovers from timeout and handles snapshot + probe", async () => {
  try {
    const snap1 = await snapshotActiveWindow(process.pid, 5000);
    const timedOut = await snapshotActiveWindow(process.pid, 0);
    assert.equal(timedOut, null);
    const snap2 = await snapshotActiveWindow(process.pid, 5000);
    if (snap1) {
      assert.equal(typeof snap1.window, "string");
      assert.ok(Array.isArray(snap1.controls));
      assert.ok(snap2 !== null && Array.isArray(snap2.controls));
    }
    const probe = await probeControlAtPoint(100, 100, process.pid, 2500);
    assert.equal(typeof probe.ok, "boolean");
  } finally {
    closeUiaWorker();
  }
});

test("Safe Windows app launcher validates known apps and rejects unknown targets", async () => {
  const apps = listSupportedApps();
  assert.ok(apps.some((a) => a.id === "notepad"));
  assert.ok(apps.some((a) => a.id === "calculator"));

  let openedUri = "";
  const msg = await launchWindowsApp("settings", {
    openExternal: async (uri) => {
      openedUri = uri;
    },
  });
  assert.equal(openedUri, "ms-settings:");
  assert.match(msg, /Windows Settings/);

  await assert.rejects(() => launchWindowsApp("evil.bat && calc"), /not in the safe launcher list/);
});
