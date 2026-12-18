export interface Point {
  x: number;
  y: number;
}

const POINTER_TOLERANCE_PX = 14;

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function movedDuringAction(expected: Point, current: Point, tolerance = POINTER_TOLERANCE_PX): boolean {
  return distance(expected, current) > tolerance;
}

export function* pressedVirtualKeys(heldFn: (vk: number) => number): Generator<number> {
  for (let vk = 8; vk < 223; vk += 1) {
    // Skip gamepad range
    if (vk >= 0xc3 && vk <= 0xda) continue;
    if (heldFn(vk) < 0) yield vk;
  }
}

export function isUserTyping(heldFn: (vk: number) => number): boolean {
  return !pressedVirtualKeys(heldFn).next().done;
}

export function isUserMousePressed(
  heldFn: (vk: number) => number,
  allowedMouseButtons: readonly number[] = [],
): boolean {
  // VK_LBUTTON(1), VK_RBUTTON(2), VK_MBUTTON(4), VK_XBUTTON1(5), VK_XBUTTON2(6)
  return [1, 2, 4, 5, 6].some(
    (vk) => !allowedMouseButtons.includes(vk) && heldFn(vk) < 0,
  );
}

export function checkUserTakeover(
  heldFn: (vk: number) => number,
  expectedCursor?: Point,
  actualCursor?: Point,
  options: { allowedMouseButtons?: readonly number[]; tolerancePx?: number } = {},
): string | null {
  if (isUserMousePressed(heldFn, options.allowedMouseButtons)) {
    return "Paused · You clicked the mouse";
  }
  if (isUserTyping(heldFn)) {
    return "Paused · You pressed a key";
  }
  if (
    expectedCursor &&
    actualCursor &&
    movedDuringAction(expectedCursor, actualCursor, options.tolerancePx)
  ) {
    return "Paused · You moved the mouse";
  }
  return null;
}

export function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - (1 - clamped) ** 3;
}
