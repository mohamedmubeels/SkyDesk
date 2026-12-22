import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionExecutor } from "../electron/core/action-executor";
import { KeyVaultStore } from "../electron/core/key-vault";
import { buildSystemPrompt, orderedMenuLabels } from "../electron/core/live-agent";
import { openRouterCredit } from "../electron/core/usage";
import { glideDuration, typingCadence } from "../electron/core/win32-driver";
import { findControlByName } from "../electron/core/win32-uia";
import type { AppSettings } from "../electron/shared/types";

test("speed preferences bound pointer motion and preserve per-key yielding options", () => {
  for (const dist of [1, 45, 720, 4000, 12000]) {
    const normal = glideDuration(dist);
    assert.ok(glideDuration(dist, "fast") < normal);
    assert.ok(normal < glideDuration(dist, "deliberate"));
    assert.ok(normal >= 170 && normal <= 210);
  }
  assert.equal(typingCadence("deliberate").group, 1);
  assert.ok(typingCadence("fast").group > typingCadence().group);
});

test("speed, position and bounded instructions survive restart without retaining a pasted key", () => {
  const dir = mkdtempSync(join(tmpdir(), "skydesk-ux-"));
  try {
    const open = () => new KeyVaultStore(dir, {
      isEncryptionAvailable: () => false,
      encryptString: () => { throw new Error("Unexpected encryption request"); },
      decryptString: () => { throw new Error("Unexpected decryption request"); },
    });
    const vault = open();
    assert.equal(vault.loadSettings().actionSpeed, "balanced");
    const fake = "sk-" + "A".repeat(45);
    vault.saveSettings({ actionSpeed: "fast", barPosition: { x: -42, y: 24 },
      customInstructions: "Use Outlook " + fake + " " + "x".repeat(2000) });
    const saved = open().loadSettings();
    assert.equal(saved.actionSpeed, "fast");
    assert.equal(saved.customInstructions?.length, 1500);
    assert.deepEqual(saved.barPosition, { x: -42, y: 24 });
    assert.ok(!saved.customInstructions?.includes(fake));
    assert.equal(vault.saveSettings({ actionSpeed: "bad" } as unknown as AppSettings).actionSpeed, "fast");
    const prompt = buildSystemPrompt("SkyDesk", saved.customInstructions);
    assert.match(prompt, /Use Outlook/);
    assert.match(prompt, /Safety gates/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("account credit, a capped key and unavailable balance are distinct", async () => {
  const seen: string[] = [];
  const read: typeof fetch = async (url, init) => {
    seen.push(String(url));
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer example");
    return Response.json({ data: { total_credits: 10, total_usage: 2.75 } });
  };
  assert.deepEqual(await openRouterCredit("example", read), { scope: "account", spent: 2.75, remaining: 7.25 });
  assert.deepEqual(seen, ["https://openrouter.ai/api/v1/credits"]);
  const capped: typeof fetch = async (url) => String(url).endsWith("/key")
    ? Response.json({ data: { limit_remaining: 0, usage: 12 } }) : new Response("", { status: 403 });
  assert.deepEqual(await openRouterCredit("example", capped), { scope: "key", remaining: 0, spent: 12 });
  const missing = await openRouterCredit("example", async () => Response.json({ data: { usage: 0, limit_remaining: null } }));
  assert.equal(missing.remaining, undefined);
  assert.match(missing.message ?? "", /unavailable/);
  await openRouterCredit("", read);
  assert.equal(seen.length, 1);
  const fail = await openRouterCredit("example", async () => { throw new Error("example"); });
  assert.doesNotMatch(JSON.stringify(fail), /example/);
});

test("OCR-only coordinates on a secondary screen retain their display without exact UIA pixels", async () => {
  const secondary = { x: -1400, y: 0, width: 1400, height: 900 };
  const seen: Array<{ x: number; y: number }> = [];
  const executor = new ActionExecutor({
    driver: { heldKey: () => 0, glideTo: async (p: {x: number; y: number}) => { seen.push(p); return p; } },
    windowManager: { sendOverlayEvent() {}, scheduleOverlayHide() {}, restoreBar() {}, clearOverlay() {} },
    onUpdateStatus() {},
    keyVault: { loadSettings: () => ({ enabledPlugins: {}, actionSpeed: "fast" }) },
    isMicActive: () => false,
  } as unknown as ConstructorParameters<typeof ActionExecutor>[0]);
  const move = executor.bindExactPoint({ type: "move", x: 500, y: 500 }, undefined, undefined, secondary);
  const result = await executor.executeBatch([move], "point to an OCR match");
  assert.ok(result.ok, result.summary);
  assert.deepEqual(seen, [{ x: -700, y: 450 }]);
});

test("findControlByName ranks exact interactive Chrome buttons over long container matches", () => {
  const best = findControlByName(
    {
      window: "chrome",
      title: "Google",
      controls: [
        { id: "1", role: "link", name: "Learn more about Ask Gemini features in Chrome browser", x: 100, y: 400, width: 600, height: 120 },
        { id: "2", role: "button", name: "Ask Gemini", x: 1620, y: 12, width: 110, height: 32 },
        { id: "3", role: "button", name: "Ask Gemini side panel options", x: 1730, y: 12, width: 32, height: 32 },
      ],
    },
    "ask gemini",
  );
  assert.equal(best?.id, "2");
});

test("overlay uses redesigned obsidian-pearl cursor and replaces ephemeral click labels without piling arrows", () => {
  const overlayTsx = readFileSync(join(process.cwd(), "src", "overlay", "OverlayApp.tsx"), "utf8");
  const overlayCss = readFileSync(join(process.cwd(), "src", "overlay", "overlay.css"), "utf8");
  const executorTs = readFileSync(join(process.cwd(), "electron", "core", "action-executor.ts"), "utf8");
  assert.doesNotMatch(overlayTsx, /#5878a1|#243958|#0d1831/);
  assert.doesNotMatch(overlayTsx, /mark-label-pointer/);
  assert.doesNotMatch(overlayCss, /\.mark-label-pointer/);
  assert.match(overlayTsx, /!item\.ephemeral/);
  assert.match(executorTs, /ephemeral:\s*true/);
});

test("menu reading follows screen order and excludes menu bars and unrelated controls", () => {
  const item = (x: number, y: number, name: string) => ({ n: 1, x, y, name, controlType: "menuitem" });
  const bar = [item(30, 40, "File"), item(60, 40, "Edit")];
  const menu = [item(180, 110, "Rows"), item(180, 80, "Cells")];
  assert.deepEqual(orderedMenuLabels(bar), []);
  assert.deepEqual(orderedMenuLabels([...bar, ...menu, { ...item(180, 50, "Other"), controlType: "edit" }]), ["Cells", "Rows"]);
  assert.deepEqual(orderedMenuLabels([...menu, item(340, 80, "A"), item(340, 110, "B")]), []);
});
