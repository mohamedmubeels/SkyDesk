import assert from "node:assert/strict";
import test from "node:test";
import {
  checkUserTakeover,
  distance,
  easeOutCubic,
  movedDuringAction,
} from "../electron/core/input-guard";
import { minimumJerk } from "../electron/core/win32-driver";

test("easeOutCubic and minimumJerk satisfy smooth endpoint invariants", () => {
  assert.equal(easeOutCubic(0), 0);
  assert.equal(easeOutCubic(1), 1);
  assert.equal(minimumJerk(0), 0);
  assert.equal(minimumJerk(1), 1);
  assert.equal(minimumJerk(Number.NaN), 0);
  assert.ok(minimumJerk(0.5) === 0.5);
  assert.ok(minimumJerk(0.25) < 0.25); // Smooth slow start
  assert.ok(minimumJerk(0.75) > 0.75); // Smooth slow settle
});

test("checkUserTakeover detects mouse click, key press, drag allowlist, and pointer drift", () => {
  const noInput = () => 0;
  assert.equal(checkUserTakeover(noInput, { x: 100, y: 100 }, { x: 105, y: 104 }), null);

  const leftClick = (vk: number) => (vk === 1 ? -32768 : 0);
  assert.match(checkUserTakeover(leftClick) ?? "", /clicked the mouse/);
  // During synthetic drag, VK_LBUTTON(1) is expected while other buttons still interrupt
  assert.equal(checkUserTakeover(leftClick, undefined, undefined, { allowedMouseButtons: [1] }), null);
  const rightClick = (vk: number) => (vk === 2 ? -32768 : 0);
  assert.match(
    checkUserTakeover(rightClick, undefined, undefined, { allowedMouseButtons: [1] }) ?? "",
    /clicked the mouse/,
  );

  const keyPress = (vk: number) => (vk === 65 ? -32768 : 0);
  assert.match(checkUserTakeover(keyPress) ?? "", /pressed a key/);

  assert.equal(movedDuringAction({ x: 100, y: 100 }, { x: 130, y: 100 }), true);
  assert.match(
    checkUserTakeover(noInput, { x: 100, y: 100 }, { x: 130, y: 100 }) ?? "",
    /moved the mouse/,
  );
  assert.equal(distance({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
});
