const { test } = require('node:test')
const assert = require('node:assert/strict')
const { normalizeWheelDelta, TIMINGS, perform } = require('./control.cjs')
const { normCoord, normalizeLiveToolPlan } = require('./logic.cjs')
const { parsePlan } = require('./agent.cjs')
const {
  computeFrameDiff,
  titleMatchesQuery,
  evaluateActionVerification,
  runWithVerificationLoop
} = require('./verify-action.cjs')

function solidFrame(width, height, r, g, b, paintRect = null) {
  const bitmap = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      const hit = paintRect && x >= paintRect.x && x < paintRect.x + paintRect.w && y >= paintRect.y && y < paintRect.y + paintRect.h
      bitmap[idx] = hit ? paintRect.b : b
      bitmap[idx + 1] = hit ? paintRect.g : g
      bitmap[idx + 2] = hit ? paintRect.r : r
      bitmap[idx + 3] = 255
    }
  }
  return { width, height, bitmap }
}

test('normalizeWheelDelta scales tiny notch counts and clamps range', () => {
  assert.equal(normalizeWheelDelta(-3), -360)
  assert.equal(normalizeWheelDelta(2), 240)
  assert.equal(normalizeWheelDelta(-360), -360)
  assert.equal(normalizeWheelDelta(2500), 1200)
  assert.equal(normalizeWheelDelta(-2500), -1200)
  assert.equal(normalizeWheelDelta(0), -360)
})

test('scroll delivers notch-sized wheel events and right/left clicks hold briefly', async () => {
  const bounds = { x: 0, y: 0, width: 1000, height: 800, pid: 42 }
  const events = []
  let pos = { x: 10, y: 10 }
  const io = {
    bounds: () => bounds,
    focus() {},
    active: () => 1,
    hit: () => 1,
    clear: () => true,
    move: p => { pos = p },
    pos: () => pos,
    button: b => events.push({ kind: 'left', b, t: Date.now() }),
    rightButton: b => events.push({ kind: 'right', b, t: Date.now() }),
    wheel: d => events.push({ kind: 'wheel', d }),
    key() {},
    type() {}
  }

  await perform(io, { id: 1, bounds, plan: { action: 'scroll', x: 500, y: 500, deltaY: -360 } }, new AbortController().signal, { delay: async () => {} })
  assert.deepEqual(events.map(e => e.d), [-120, -120, -120])

  events.length = 0
  const delays = []
  await perform(io, { id: 1, bounds, plan: { action: 'click', x: 500, y: 500 } }, new AbortController().signal, {
    holdMs: 45,
    delay: async ms => { delays.push(ms) }
  })
  assert.deepEqual(events.map(e => [e.kind, e.b]), [['left', true], ['left', false]])
  assert(delays.includes(45), 'Expected left click hold delay >= 45ms')
  assert(TIMINGS.leftClickHoldMs >= 20 && TIMINGS.rightClickHoldMs >= 20)

  events.length = 0
  delays.length = 0
  await perform(io, { id: 1, bounds, plan: { action: 'right_click', x: 500, y: 500 } }, new AbortController().signal, {
    delay: async ms => { delays.push(ms) }
  })
  assert.deepEqual(events.map(e => [e.kind, e.b]), [['right', true], ['right', false]])
  assert(delays.includes(TIMINGS.rightClickHoldMs))
})

test('verify-action evaluates frame diffs, scroll changes, and expected window titles', () => {
  const before = { activeHwnd: 1, activeTitle: 'Desktop', windowTitles: ['Chrome'], frame: solidFrame(96, 60, 20, 20, 20) }
  const sameAfter = { activeHwnd: 1, activeTitle: 'Desktop', windowTitles: ['Chrome'], frame: solidFrame(96, 60, 20, 20, 20) }
  const changedAfter = {
    activeHwnd: 1,
    activeTitle: 'Desktop',
    windowTitles: ['Chrome'],
    frame: solidFrame(96, 60, 20, 20, 20, { x: 40, y: 20, w: 20, h: 20, r: 240, g: 240, b: 240 })
  }
  const openedSpotify = { activeHwnd: 2, activeTitle: 'Spotify Free', windowTitles: ['Chrome', 'Spotify Free'], frame: sameAfter.frame }

  assert.equal(computeFrameDiff(before.frame, sameAfter.frame).overallPct, 0)
  assert.equal(evaluateActionVerification({ action: 'right_click', before, after: sameAfter, normPoint: { x: 500, y: 500 } }).verified, false)
  assert.equal(evaluateActionVerification({ action: 'right_click', before, after: changedAfter, normPoint: { x: 500, y: 500 } }).observed, true)
  // Pure focus switch without title/bounds/pixel change must NOT falsely verify a click
  const focusOnly = { ...before, activeHwnd: 99 }
  assert.equal(evaluateActionVerification({ action: 'click', before, after: focusOnly, normPoint: { x: 500, y: 500 } }).verified, false)
  assert.equal(evaluateActionVerification({ action: 'key', before, after: focusOnly }).observed, true)
  // Tiny unrelated edge flicker (< 3% overall, 0% at target) must NOT falsely verify a click
  const edgeFlicker = { ...before, frame: solidFrame(96, 60, 20, 20, 20, { x: 0, y: 0, w: 8, h: 8, r: 240, g: 240, b: 240 }) }
  assert.equal(evaluateActionVerification({ action: 'click', before, after: edgeFlicker, normPoint: { x: 500, y: 500 } }).verified, false)
  assert.equal(evaluateActionVerification({ action: 'scroll', before, after: sameAfter }).verified, false)
  assert.equal(evaluateActionVerification({ action: 'scroll', before, after: changedAfter }).observed, true)
  assert.equal(evaluateActionVerification({ action: 'verify', before, after: openedSpotify, expectedTitle: 'Spotify' }).verified, true)
  assert.equal(evaluateActionVerification({ action: 'verify', before, after: sameAfter, expectedTitle: 'Spotify' }).verified, false)
  assert.equal(titleMatchesQuery('Untitled - Google Chrome', 'chrome'), true)
  assert.equal(titleMatchesQuery('Settings', 'spotify'), false)
  assert.equal(titleMatchesQuery('Google Chrome', 'Chrome profile Mohamed Mubeen'), false)
  assert.equal(titleMatchesQuery('Mohamed Mubeen - Google Chrome', 'Chrome profile Mohamed Mubeen'), true)
})

test('perform clears stuck synthetic modifier keys before Input busy and reports held key names', async () => {
  const bounds = { x: 0, y: 0, width: 1000, height: 800, pid: 55 }
  let stuck = true
  let released = 0
  let clicked = 0
  const ioRecover = {
    bounds: () => bounds,
    focus() {},
    active: () => 1,
    hit: () => 1,
    clear: () => !stuck,
    releaseSynthetic: () => { released++; stuck = false; return true },
    heldKeys: () => (stuck ? ['Ctrl', 'Win'] : []),
    pos: () => ({ x: 500, y: 400 }),
    move() {},
    button: b => { if (b) clicked++ },
    rightButton() {},
    wheel() {},
    key() {},
    type() {}
  }
  await perform(ioRecover, { id: 1, bounds, plan: { action: 'click', x: 500, y: 500 } }, new AbortController().signal, { delay: async () => {} })
  assert.equal(released, 1)
  assert.equal(clicked, 1)

  const ioHeld = {
    ...ioRecover,
    clear: () => false,
    releaseSynthetic: () => false,
    heldKeys: () => ['Ctrl', 'Win']
  }
  await assert.rejects(
    perform(ioHeld, { id: 1, bounds, plan: { action: 'click', x: 500, y: 500 } }, new AbortController().signal, { delay: async () => {} }),
    /Input busy \(Ctrl\/Win held/
  )
})

test('samePidPopup clicks context-menu Cut/Paste items without stealing focus while still blocking foreign apps', async () => {
  const menuBounds = { x: 200, y: 200, width: 220, height: 240, pid: 700 }
  const parentBounds = { x: 0, y: 0, width: 1200, height: 900, pid: 700 }
  const foreignBounds = { x: 0, y: 0, width: 800, height: 600, pid: 999 }
  let focusCalls = 0
  let clicked = 0
  let activeId = 100
  let pos = { x: 260, y: 260 }
  const io = {
    bounds: id => id === 200 ? menuBounds : id === 100 ? parentBounds : foreignBounds,
    focus: () => { focusCalls++ },
    active: () => activeId,
    hit: () => 200,
    isShell: () => false,
    clear: () => true,
    pos: () => pos,
    move: p => { pos = p },
    button: b => { if (b) clicked++ },
    rightButton() {},
    wheel() {},
    key() {},
    type() {}
  }
  await perform(
    io,
    { id: 200, bounds: menuBounds, samePidPopup: true, plan: { action: 'click', x: 500, y: 300 } },
    new AbortController().signal,
    { delay: async () => {} }
  )
  assert.equal(focusCalls, 0, 'Must NOT call SetForegroundWindow on an owned Cut/Paste popup menu')
  assert.equal(clicked, 1)

  activeId = 300 // foreign process pid=999
  await assert.rejects(
    perform(
      io,
      { id: 200, bounds: menuBounds, samePidPopup: true, plan: { action: 'click', x: 500, y: 300 } },
      new AbortController().signal,
      { delay: async () => {} }
    ),
    /Window changed/
  )
})

test('runWithVerificationLoop retries until verified, respects maxAttempts, and aborts on stop signal', async () => {
  const attempts = []
  const statuses = []
  const res = await runWithVerificationLoop({
    maxAttempts: 3,
    settleMs: 0,
    retryBackoffMs: 0,
    delayFn: async () => {},
    captureState: async () => ({ step: attempts.length }),
    execute: async a => { attempts.push(a) },
    evaluate: (_b, after) => after.step >= 2
      ? { verified: true, reason: 'Opened on retry' }
      : { verified: false, reason: 'No change' },
    onStatus: st => statuses.push(st.state)
  })
  assert.equal(res.verified, true)
  assert.equal(res.attempts, 2)
  assert.deepEqual(attempts, [1, 2])
  assert.deepEqual(statuses, ['retrying', 'verified'])

  // Stops at maxAttempts when action never verifies
  const capped = await runWithVerificationLoop({
    maxAttempts: 3,
    settleMs: 0,
    retryBackoffMs: 0,
    delayFn: async () => {},
    captureState: async () => ({}),
    execute: async () => {},
    evaluate: () => ({ verified: false, reason: 'Still unchanged' })
  })
  assert.equal(capped.verified, false)
  assert.equal(capped.attempts, 3)

  // Emergency stop aborts immediately
  const ctrl = new AbortController()
  ctrl.abort()
  await assert.rejects(
    runWithVerificationLoop({
      signal: ctrl.signal,
      maxAttempts: 3,
      settleMs: 0,
      captureState: async () => ({}),
      execute: async () => {},
      evaluate: () => ({ verified: false, reason: 'nope' })
    }),
    /abort/i
  )
})

test('normCoord and normalizeLiveToolPlan normalize floats, clamps, and drag aliases while keeping missing targets invalid', () => {
  assert.equal(normCoord(512.7), 513)
  assert.equal(normCoord(1000), 999)
  assert.ok(Number.isNaN(normCoord(-5)))
  assert.ok(Number.isNaN(normCoord(1200)))
  assert.ok(Number.isNaN(normCoord(undefined)))
  assert.ok(Number.isNaN(normCoord('')))

  const fracClick = normalizeLiveToolPlan('click', { x: 0.5, y: 0.25, description: 'Fractional center' })
  assert.equal(parsePlan(JSON.stringify(fracClick)).x, 500)
  assert.equal(parsePlan(JSON.stringify(fracClick)).y, 250)

  const dragFloat = normalizeLiveToolPlan('drag', { x: 100.4, y: 200.6, toX: 1000, toY: 850.2, description: 'Drag card' })
  const parsedDrag = parsePlan(JSON.stringify(dragFloat))
  assert.equal(parsedDrag.x, 100)
  assert.equal(parsedDrag.y, 201)
  assert.equal(parsedDrag.toX, 999)
  assert.equal(parsedDrag.toY, 850)

  const dragAliases = normalizeLiveToolPlan('drag', { startX: 10, startY: 20, endX: 300, endY: 400 })
  assert.equal(parsePlan(JSON.stringify(dragAliases)).toX, 300)

  const dragMissing = normalizeLiveToolPlan('drag', { x: 100, y: 200 })
  assert.throws(() => parsePlan(JSON.stringify(dragMissing)), /Invalid target/)

  const scrollFloat = normalizeLiveToolPlan('scroll', { x: 400.2, y: 500.8, deltaY: -360.6 })
  assert.equal(parsePlan(JSON.stringify(scrollFloat)).deltaY, -361)
  const scrollClamp = normalizeLiveToolPlan('scroll', { x: 400, y: 500, deltaY: -2400 })
  assert.equal(parsePlan(JSON.stringify(scrollClamp)).deltaY, -1200)
})

test('screen.session auto-dodges floating bar when target is under the bar and restores bar visibility', async () => {
  const Module = require('node:module')
  const origLoad = Module._load
  const screenPath = require.resolve('./screen.cjs')
  const origCached = require.cache[screenPath]
  const events = []
  let barVisible = true
  const mockBounds = { x: 0, y: 0, width: 1000, height: 800, pid: 77 }
  const mockElectron = {
    desktopCapturer: {
      getSources: async ({ types }) => types[0] === 'screen'
        ? [{ id: 'screen:1:0', name: 'Entire screen', display_id: '1', thumbnail: { isEmpty: () => false, getSize: () => ({ width: 640, height: 512 }), resize: () => ({ getSize: () => ({ width: 96, height: 60 }), toBitmap: () => Buffer.alloc(96 * 60 * 4) }) } }]
        : []
    },
    screen: {
      getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1000, height: 800 }, scaleFactor: 1 }],
      getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1000, height: 800 }, scaleFactor: 1 }),
      getDisplayNearestPoint: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1000, height: 800 }, scaleFactor: 1 }),
      dipToScreenRect: (_w, r) => r,
      screenToDipPoint: p => p
    }
  }
  const mockControl = {
    native: () => ({
      active: () => 2,
      title: () => 'Target App',
      bounds: () => mockBounds,
      isShell: () => false,
      hit: () => { events.push(barVisible ? 'hit-blocked' : 'hit-clear'); return 2 },
      raise: () => true
    }),
    perform: async () => { events.push(barVisible ? 'perform-blocked' : 'perform-clear') },
    same: (a, b) => Boolean(a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height),
    isGlobalKey: () => false,
    normalizeKey: k => k
  }
  const mockBar = {
    isDestroyed: () => false,
    isVisible: () => barVisible,
    getBounds: () => ({ x: 300, y: 0, width: 400, height: 120 }),
    hide: () => { barVisible = false; events.push('hide') },
    showInactive: () => { barVisible = true; events.push('show') },
    on() {}
  }
  const mockPointer = {
    isDestroyed: () => false,
    isVisible: () => false,
    getNativeWindowHandle: () => null,
    getBounds: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
    setBounds() {},
    setAlwaysOnTop() {},
    showInactive() {},
    hide() {},
    webContents: { send() {} }
  }
  try {
    delete require.cache[screenPath]
    Module._load = function (req, parent, isMain) {
      if (req === 'electron') return mockElectron
      if (req === './control.cjs' && parent?.filename === screenPath) return mockControl
      return origLoad.apply(this, arguments)
    }
    const { session } = require('./screen.cjs')
    const desk = session(mockBar, mockPointer)
    // Click directly inside bar bounds (500, 50 out of 1000x800 => x=500, y=62)
    await desk.executeNow('screen:1:0', { action: 'click', x: 500, y: 62, reply: 'Click under bar' }, new AbortController().signal, { verify: false })
    assert.equal(barVisible, true, 'Bar must be restored after click under bar')
    assert.ok(events.includes('hide'))
    assert.ok(events.includes('hit-clear'), 'hit-testing must happen while bar is hidden')
    assert.ok(events.includes('perform-clear'), 'perform must happen while bar is hidden')
    assert.equal(events[events.length - 1], 'show')
  } finally {
    Module._load = origLoad
    if (origCached) require.cache[screenPath] = origCached
    else delete require.cache[screenPath]
  }
})

test('snapshotVerificationState hides pointer during capture and approve() polls without replaying clicks', async () => {
  const Module = require('node:module')
  const origLoad = Module._load
  const screenPath = require.resolve('./screen.cjs')
  const origCached = require.cache[screenPath]
  const events = []
  let pointerVisible = true
  let performCount = 0
  let captureCount = 0
  const unchangedBmp = Buffer.alloc(96 * 60 * 4, 20)
  const updatedBmp = Buffer.alloc(96 * 60 * 4, 220)
  const mockBounds = { x: 0, y: 0, width: 1000, height: 800, pid: 77 }
  const mockElectron = {
    desktopCapturer: {
      getSources: async ({ types }) => types[0] === 'screen'
        ? [{
          id: 'screen:1:0',
          name: 'Entire screen',
          display_id: '1',
          thumbnail: {
            isEmpty: () => false,
            getSize: () => ({ width: 640, height: 512 }),
            resize: () => {
              captureCount++
              events.push(pointerVisible ? 'capture-with-pointer' : 'capture-clean')
              const bmp = performCount >= 1 && captureCount >= 5 ? updatedBmp : unchangedBmp
              return { getSize: () => ({ width: 96, height: 60 }), toBitmap: () => Buffer.from(bmp) }
            }
          }
        }]
        : []
    },
    screen: {
      getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1000, height: 800 }, scaleFactor: 1 }],
      getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1000, height: 800 }, scaleFactor: 1 }),
      getDisplayNearestPoint: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1000, height: 800 }, scaleFactor: 1 }),
      dipToScreenRect: (_w, r) => r,
      screenToDipPoint: p => p
    }
  }
  const mockControl = {
    native: () => ({
      active: () => 2,
      title: () => 'Target App',
      bounds: () => mockBounds,
      isShell: () => false,
      hit: () => 2,
      raise: () => true
    }),
    perform: async () => { performCount++ },
    same: (a, b) => Boolean(a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height),
    isGlobalKey: () => false,
    normalizeKey: k => k
  }
  const mockBar = {
    isDestroyed: () => false,
    isVisible: () => true,
    getBounds: () => ({ x: 0, y: 0, width: 100, height: 40 }),
    hide() {},
    showInactive() {},
    on() {}
  }
  const mockPointer = {
    isDestroyed: () => false,
    isVisible: () => pointerVisible,
    getNativeWindowHandle: () => null,
    getBounds: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
    setBounds() {},
    setAlwaysOnTop() {},
    showInactive: () => { pointerVisible = true; events.push('ptr-show') },
    hide: () => { pointerVisible = false; events.push('ptr-hide') },
    webContents: { send() {} }
  }
  try {
    delete require.cache[screenPath]
    Module._load = function (req, parent, isMain) {
      if (req === 'electron') return mockElectron
      if (req === './control.cjs' && parent?.filename === screenPath) return mockControl
      return origLoad.apply(this, arguments)
    }
    const { session } = require('./screen.cjs')
    const desk = session(mockBar, mockPointer)
    // Stage a reviewed click and approve it; one click produces a delayed update during observation
    await desk.stageReview('screen:1:0', { action: 'click', x: 500, y: 500, reply: 'Click button' }, new AbortController().signal)
    const msg = await desk.approve(new AbortController().signal)
    assert.match(msg, /^Clicked\. \(Observed change, not semantic confirmation:/)
    assert.equal(performCount, 1)
    assert.ok(captureCount >= 3)
    assert.ok(!events.includes('capture-with-pointer'), 'Pointer must be hidden during verification captures')
    assert.ok(events.includes('capture-clean'))
    assert.equal(pointerVisible, false, 'Approved preview pointer must be hidden')
  } finally {
    Module._load = origLoad
    if (origCached) require.cache[screenPath] = origCached
    else delete require.cache[screenPath]
  }
})
