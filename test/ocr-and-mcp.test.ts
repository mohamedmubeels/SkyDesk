import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { KeyVaultStore } from "../electron/core/key-vault";
import { McpPluginHost } from "../electron/core/mcp-host";
import { LocalOcrEngine, matchTextLabel } from "../electron/core/ocr";
import { layoutFlags } from "tesseract-wasm";

test("matchTextLabel finds unambiguous normalized coordinates", () => {
  const words = [
    {
      text: "Save",
      confidence: 0.94,
      flags: layoutFlags.StartOfLine | layoutFlags.EndOfLine,
      rect: { left: 400, top: 200, right: 500, bottom: 240 },
    },
    {
      text: "Cancel",
      confidence: 0.92,
      flags: layoutFlags.StartOfLine | layoutFlags.EndOfLine,
      rect: { left: 200, top: 200, right: 300, bottom: 240 },
    },
  ];
  const hit = matchTextLabel(words, "the Save button", 1000, 1000);
  assert.ok(hit);
  assert.equal(hit.x, 450);
  assert.equal(hit.y, 220);

  // "Cancel Save button" on one horizontal line must not collide "Save button" with its own "Save" span.
  const sharedLine = [
    {
      text: "Cancel",
      confidence: 0.94,
      flags: layoutFlags.StartOfLine,
      rect: { left: 100, top: 200, right: 200, bottom: 240 },
    },
    {
      text: "Save",
      confidence: 0.94,
      flags: 0,
      rect: { left: 400, top: 200, right: 500, bottom: 240 },
    },
    {
      text: "button",
      confidence: 0.94,
      flags: layoutFlags.EndOfLine,
      rect: { left: 510, top: 200, right: 600, bottom: 240 },
    },
  ];
  const multiHit = matchTextLabel(sharedLine, "the Save button", 1000, 1000);
  assert.ok(multiHit);
  assert.equal(multiHit.x, 500);
});

test("LocalOcrEngine initializes WASM and tessdata cleanly", async () => {
  const ocr = new LocalOcrEngine();
  try {
    const blank = new Uint8ClampedArray(64 * 32 * 4).fill(255);
    const words = await ocr.readWords(blank, 64, 32);
    assert.ok(Array.isArray(words));
    await assert.rejects(() => ocr.readWords(new Uint8ClampedArray(10), 64, 32), RangeError);
  } finally {
    await ocr.destroy();
  }
});

test("KeyVaultStore encrypts secrets via StorageCrypto and refuses plaintext storage", () => {
  const dir = mkdtempSync(join(tmpdir(), "skydesk-vault-"));
  try {
    const fakeCrypto = {
      isEncryptionAvailable: () => true,
      encryptString: (v: string) => Buffer.from(`ENC:${v}`, "utf8"),
      decryptString: (b: Buffer) => b.toString("utf8").replace(/^ENC:/, ""),
    };
    const vault = new KeyVaultStore(dir, fakeCrypto);
    vault.setKey("gemini", "AIzaTestSecretKey12345");
    assert.equal(vault.getKey("gemini"), "AIzaTestSecretKey12345");
    const settings = vault.loadSettings();
    assert.equal(settings.hasGeminiKey, true);

    const insecureVault = new KeyVaultStore(dir, {
      ...fakeCrypto,
      isEncryptionAvailable: () => false,
    });
    assert.throws(() => insecureVault.setKey("openai", "sk-test"), /DPAPI/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("McpPluginHost connects to filesystem MCP server, enforces approval rules, and reads files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "skydesk-mcp-"));
  const sampleFile = join(dir, "hello.txt");
  writeFileSync(sampleFile, "SkyDesk MCP OK", "utf8");

  const host = new McpPluginHost(join(process.cwd(), "plugins", "registry.json"));
  try {
    await host.initialize({ "mcp-filesystem": true }, [dir]);
    const plugins = host.listPlugins();
    const fsPlugin = plugins.find((p) => p.id === "mcp-filesystem");
    assert.ok(fsPlugin);
    assert.equal(fsPlugin.connected, true);
    assert.ok(fsPlugin.tools.includes("read_file"));

    assert.equal(host.requiresApproval("mcp-filesystem", "write_file"), true);
    assert.equal(host.requiresApproval("mcp-filesystem", "read_file"), false);

    // Calling an approval-gated tool without explicit approval must fail closed.
    await assert.rejects(
      () => host.callTool("mcp-filesystem", "write_file", { path: sampleFile, content: "nope" }),
      /requires explicit user approval/,
    );

    const content = await host.callTool("mcp-filesystem", "read_text_file", { path: sampleFile }).catch(async () =>
      host.callTool("mcp-filesystem", "read_file", { path: sampleFile }),
    );
    assert.match(content, /SkyDesk MCP OK/);
  } finally {
    await host.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("KeyVaultStore rejects unsafe Ollama URLs, credentials in URLs, and prototype-pollution keys", () => {
  const dir = mkdtempSync(join(tmpdir(), "skydesk-vault-sec-"));
  try {
    const fakeCrypto = {
      isEncryptionAvailable: () => true,
      encryptString: (v: string) => Buffer.from(`ENC:${v}`, "utf8"),
      decryptString: (b: Buffer) => b.toString("utf8").replace(/^ENC:/, ""),
    };
    const vault = new KeyVaultStore(dir, fakeCrypto);

    // Non-loopback HTTP and credential-bearing URLs must fall back to loopback default.
    assert.equal(vault.saveSettings({ ollamaUrl: "http://192.168.1.50:11434" }).ollamaUrl, "http://127.0.0.1:11434");
    assert.equal(vault.saveSettings({ ollamaUrl: "http://user:pass@127.0.0.1:11434" }).ollamaUrl, "http://127.0.0.1:11434");
    assert.equal(vault.saveSettings({ ollamaUrl: "https://user:pass@ollama.example.com" }).ollamaUrl, "http://127.0.0.1:11434");

    // Safe loopback HTTP and remote HTTPS URLs are accepted.
    assert.equal(vault.saveSettings({ ollamaUrl: "http://localhost:11434" }).ollamaUrl, "http://localhost:11434");
    assert.equal(vault.saveSettings({ ollamaUrl: "https://ollama.example.com:11434" }).ollamaUrl, "https://ollama.example.com:11434");

    // Prototype/constructor keys parsed from untrusted JSON must be stripped.
    const malicious = JSON.parse(
      '{"enabledPlugins":{"prototype":false,"__proto__":false,"constructor":false,"win32-input":false}}',
    );
    const saved = vault.saveSettings(malicious);
    assert.equal(Object.prototype.hasOwnProperty.call(saved.enabledPlugins, "prototype"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(saved.enabledPlugins, "constructor"), false);
    assert.equal(saved.enabledPlugins["win32-input"], false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
