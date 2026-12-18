import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { IPC_CHANNELS } from "../electron/shared/ipc";
import { computeRmsLoudness, ridge } from "../src/bar/wave";

test("preload script keeps inline IPC channel parity with electron/shared/ipc.ts", () => {
  const preloadSrc = readFileSync(join(process.cwd(), "electron", "preload.ts"), "utf8");
  assert.equal(
    /require\(["']\.\/shared/.test(preloadSrc),
    false,
    "preload.ts must not value-import relative modules in sandbox mode",
  );
  for (const [key, channel] of Object.entries(IPC_CHANNELS)) {
    assert.ok(
      preloadSrc.includes(`${key}: "${channel}"`),
      `preload.ts missing inline IPC channel ${key}: ${channel}`,
    );
  }
});

test("computeRmsLoudness handles aligned and unaligned ArrayBufferView buffers safely", () => {
  const silent = new Int16Array(160).fill(0);
  assert.ok(computeRmsLoudness(silent) < 0.01);

  const loud = new Int16Array(160).fill(18000);
  assert.ok(computeRmsLoudness(loud) > 0.7);

  // Create an intentionally odd-byte-offset DataView over Int16 samples.
  const backing = new ArrayBuffer(33);
  const view = new Int16Array(backing, 2, 8);
  view.fill(8000);
  const unalignedBytes = new Uint8Array(backing, 1, 17);
  unalignedBytes.set(new Uint8Array(backing, 2, 16), 0);
  const oddSlice = new DataView(backing, 1, 16);
  const level = computeRmsLoudness(oddSlice);
  assert.ok(Number.isFinite(level) && level > 0.4);

  const h = ridge(0.5, 5);
  assert.ok(Number.isFinite(h) && h >= 0);
});

test("built HTML/CSP assets and unpacked packaging config are valid", () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
    build?: { files?: string[]; asarUnpack?: string[] };
  };
  const files = pkg.build?.files ?? [];
  assert.ok(files.includes("build/tray.png"));
  assert.ok(files.includes("build/icon.png"));
  const unpack = pkg.build?.asarUnpack ?? [];
  for (const req of ["@modelcontextprotocol", "zod", "minimatch", "diff", "koffi", "tesseract-wasm"]) {
    assert.ok(unpack.some((p) => p.includes(req)), `asarUnpack missing ${req}`);
  }

  const barHtml = readFileSync(join(process.cwd(), "bar.html"), "utf8");
  const overlayHtml = readFileSync(join(process.cwd(), "overlay.html"), "utf8");
  assert.match(barHtml, /object-src 'none'/);
  assert.match(barHtml, /base-uri 'none'/);
  assert.match(overlayHtml, /object-src 'none'/);
  assert.match(overlayHtml, /base-uri 'none'/);
  assert.equal(existsSync(join(process.cwd(), "public", "mic-worklet.js")), true);
});
