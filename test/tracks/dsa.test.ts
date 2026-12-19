import assert from "node:assert/strict";
import test from "node:test";
import { layoutFlags, type TextItem } from "tesseract-wasm";
import { OpenAiToolTurnTracker } from "../../electron/core/live-agent";
import { isolateBrightUiText, matchTextLabel } from "../../electron/core/ocr";
import { minimumJerk } from "../../electron/core/win32-driver";
import { findControlAtPoint, type UiaControl, type UiaSnapshot } from "../../electron/core/win32-uia";

test("minimumJerk is monotonic, bounded in [0, 1], and symmetric around 0.5", () => {
  assert.equal(minimumJerk(-1), 0);
  assert.equal(minimumJerk(0), 0);
  assert.equal(minimumJerk(0.5), 0.5);
  assert.equal(minimumJerk(1), 1);
  assert.equal(minimumJerk(2.5), 1);

  let prev = -1;
  for (let i = 0; i <= 100; i += 1) {
    const t = i / 100;
    const v = minimumJerk(t);
    assert.ok(v >= 0 && v <= 1, `value out of [0, 1] at t=${t}: ${v}`);
    assert.ok(v >= prev, `not monotonic at t=${t}: ${v} < ${prev}`);
    assert.ok(Math.abs(v + minimumJerk(1 - t) - 1) < 1e-12, `symmetry broken at t=${t}`);
    prev = v;
  }
});

test("matchTextLabel prioritizes longest candidate, averages confidence, and rejects ambiguity/low-confidence", () => {
  const words: TextItem[] = [
    {
      text: "Cancel",
      confidence: 0.9,
      flags: layoutFlags.StartOfLine,
      rect: { left: 50, top: 100, right: 150, bottom: 140 },
    },
    {
      text: "Save",
      confidence: 0.8,
      flags: 0,
      rect: { left: 200, top: 100, right: 300, bottom: 140 },
    },
    {
      text: "button",
      confidence: 0.9,
      flags: layoutFlags.EndOfLine,
      rect: { left: 320, top: 100, right: 420, bottom: 140 },
    },
  ];

  // Longest candidate ("save button") claims its span without also colliding with substring "save".
  const hit = matchTextLabel(words, "the Save button", 1000, 1000);
  assert.ok(hit);
  assert.equal(hit.text, "save button");
  assert.equal(hit.x, 310);
  assert.equal(hit.y, 120);
  assert.ok(Math.abs(hit.confidence - 0.85) < 1e-9);

  // Ambiguous duplicate matches across two lines must return null.
  const duplicateLines: TextItem[] = [
    {
      text: "Open",
      confidence: 0.95,
      flags: layoutFlags.StartOfLine | layoutFlags.EndOfLine,
      rect: { left: 100, top: 100, right: 200, bottom: 130 },
    },
    {
      text: "Open",
      confidence: 0.95,
      flags: layoutFlags.StartOfLine | layoutFlags.EndOfLine,
      rect: { left: 100, top: 200, right: 200, bottom: 230 },
    },
  ];
  assert.equal(matchTextLabel(duplicateLines, "Open", 1000, 1000), null);

  // Low-confidence words (< 0.72) must be rejected.
  const lowConf: TextItem[] = [
    {
      text: "Apply",
      confidence: 0.65,
      flags: layoutFlags.StartOfLine | layoutFlags.EndOfLine,
      rect: { left: 100, top: 100, right: 200, bottom: 130 },
    },
  ];
  assert.equal(matchTextLabel(lowConf, "Apply", 1000, 1000), null);
  assert.equal(matchTextLabel(words, "Save", 0, 1000), null);
});

test("findControlAtPoint selects smallest-area enclosing control and respects boundaries", () => {
  const outer: UiaControl = { id: "outer", role: "pane", name: "Panel", x: 100, y: 100, width: 400, height: 300 };
  const inner: UiaControl = { id: "inner", role: "button", name: "Submit", x: 200, y: 180, width: 80, height: 32 };
  const sibling: UiaControl = { id: "sib", role: "button", name: "Edge", x: 600, y: 100, width: 50, height: 50 };
  const snapshot: UiaSnapshot = { window: "win", title: "Demo", controls: [outer, inner, sibling] };

  assert.equal(findControlAtPoint(null, 220, 190), null);
  assert.equal(findControlAtPoint(snapshot, 220, 190)?.id, "inner");
  assert.equal(findControlAtPoint(snapshot, 110, 110)?.id, "outer");
  // Inclusive edge boundary on sibling [600..650, 100..150]
  assert.equal(findControlAtPoint(snapshot, 650, 150)?.id, "sib");
  assert.equal(findControlAtPoint(snapshot, 651, 150), null);
});

test("OpenAiToolTurnTracker coordinates multi-tool turns, deferred response.create, and abort isolation", () => {
  const tracker = new OpenAiToolTurnTracker();

  tracker.registerFunctionCall("resp-1");
  tracker.registerFunctionCall("resp-1");

  // Response finishes while two tool calls are still running: defer response.create.
  assert.deepEqual(tracker.markResponseDone("resp-1"), {
    shouldCreateResponse: false,
    hasPendingTools: true,
  });

  // First tool completes: still 1 pending.
  assert.deepEqual(tracker.completeFunctionCall("resp-1"), {
    shouldSendOutput: true,
    shouldCreateResponse: false,
  });

  // Second tool completes: now trigger response.create.
  assert.deepEqual(tracker.completeFunctionCall("resp-1"), {
    shouldSendOutput: true,
    shouldCreateResponse: true,
  });

  // Tool finishes before response.done: markResponseDone triggers response.create directly.
  tracker.registerFunctionCall("resp-2");
  assert.deepEqual(tracker.completeFunctionCall("resp-2"), {
    shouldSendOutput: true,
    shouldCreateResponse: false,
  });
  assert.deepEqual(tracker.markResponseDone("resp-2"), {
    shouldCreateResponse: true,
    hasPendingTools: true,
  });

  // Aborted turn must suppress both output submission and response.create.
  tracker.registerFunctionCall("resp-3");
  tracker.markAborted("resp-3");
  assert.deepEqual(tracker.completeFunctionCall("resp-3"), {
    shouldSendOutput: false,
    shouldCreateResponse: false,
  });
  assert.deepEqual(tracker.markResponseDone("resp-3"), {
    shouldCreateResponse: false,
    hasPendingTools: true,
  });

  // Unknown response IDs fail safe; undefined response ID returns immediate fallback.
  assert.deepEqual(tracker.completeFunctionCall("never-seen"), {
    shouldSendOutput: false,
    shouldCreateResponse: false,
  });
  assert.deepEqual(tracker.completeFunctionCall(undefined), {
    shouldSendOutput: true,
    shouldCreateResponse: true,
  });
});

test("isolateBrightUiText uses summed-area contrast to isolate bright ink on dark surfaces only", () => {
  const width = 40;
  const height = 40;
  const darkSurface = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const k = i * 4;
    darkSurface[k] = 20;
    darkSurface[k + 1] = 20;
    darkSurface[k + 2] = 20;
    darkSurface[k + 3] = 255;
  }
  // Place a 3x3 bright white glyph at the center (19..21, 19..21)
  for (let y = 19; y <= 21; y += 1) {
    for (let x = 19; x <= 21; x += 1) {
      const k = (y * width + x) * 4;
      darkSurface[k] = 255;
      darkSurface[k + 1] = 255;
      darkSurface[k + 2] = 255;
    }
  }

  const out = isolateBrightUiText(darkSurface, width, height);
  assert.equal(out.length, darkSurface.length);
  const centerIdx = (20 * width + 20) * 4;
  const cornerIdx = 0;
  // Bright glyph becomes black ink (0), dark background becomes white paper (255).
  assert.equal(out[centerIdx], 0);
  assert.equal(out[centerIdx + 3], 255);
  assert.equal(out[cornerIdx], 255);
  assert.equal(out[cornerIdx + 3], 255);

  // Uniform bright surface (mean >= 165) must stay completely white (no false ink).
  const brightSurface = new Uint8ClampedArray(width * height * 4).fill(240);
  const brightOut = isolateBrightUiText(brightSurface, width, height);
  for (let i = 0; i < brightOut.length; i += 4) {
    assert.equal(brightOut[i], 255);
    assert.equal(brightOut[i + 3], 255);
  }
});
