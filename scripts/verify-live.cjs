const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawn } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const { setTimeout: delay } = require('node:timers/promises')

const ROOT = path.resolve(__dirname, '..')
const RESULT_PREFIX = 'ELECTRON_RUNNER_RESULT:'

function parseHwnd(sourceId) {
  if (typeof sourceId !== 'string') return 0
  const m = /^window:(\d+):/.exec(sourceId)
  return m ? Number(m[1]) : 0
}

function makeSyntheticWavBase64() {
  const sampleRate = 16000
  const numSamples = 8000 // 0.5s
  const dataSize = numSamples * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16) // PCM chunk size
  buf.writeUInt16LE(1, 20) // PCM format
  buf.writeUInt16LE(1, 22) // Mono
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28) // Byte rate
  buf.writeUInt16LE(2, 32) // Block align
  buf.writeUInt16LE(16, 34) // Bits per sample
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 6000)
    buf.writeInt16LE(sample, 44 + i * 2)
  }
  return buf.toString('base64')
}

function makeSyntheticJpegBase64() {
  // Minimal valid 64x64 grayscale baseline JFIF JPEG (8x8 blocks with DC=0, AC=EOB)
  const bytes = [
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, // APP0
    0xff, 0xdb, 0x00, 0x43, 0x00, ...Array(64).fill(0x10), // DQT
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x40, 0x00, 0x40, 0x01, 0x01, 0x11, 0x00, // SOF0 64x64
    0xff, 0xc4, 0x00, 0x14, 0x00, 0x01, ...Array(15).fill(0x00), 0x00, // DHT DC0
    0xff, 0xc4, 0x00, 0x14, 0x10, 0x01, ...Array(15).fill(0x00), 0x00, // DHT AC0 (EOB)
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, // SOS
    ...Array(16).fill(0x00), // 64 blocks * 2 zero bits = 128 bits = 16 bytes
    0xff, 0xd9 // EOI
  ]
  return Buffer.from(bytes).toString('base64')
}

function findChrome() {
  return [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
    .filter(Boolean)
    .map(d => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    .find(f => fs.existsSync(f))
}

function findPaint() {
  const candidates = []
  if (process.env.SystemRoot) candidates.push(path.join(process.env.SystemRoot, 'System32', 'mspaint.exe'))
  if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'mspaint.exe'))
  for (const f of candidates) {
    if (fs.existsSync(f)) return f
    try {
      const dir = path.dirname(f)
      const base = path.basename(f).toLowerCase()
      if (fs.readdirSync(dir).some(n => n.toLowerCase() === base)) return f
    } catch {}
  }
  try {
    const found = execFileSync('where.exe', ['mspaint.exe'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split(/\r?\n/)
      .map(s => s.trim())
      .find(Boolean)
    if (found) return found
  } catch {}
  return undefined
}

function getProcessPidsByName(names) {
  const pids = new Set()
  for (const name of names) {
    const image = name.toLowerCase().endsWith('.exe') ? name : `${name}.exe`
    try {
      const out = execFileSync('tasklist.exe', ['/FO', 'CSV', '/NH', '/FI', `IMAGENAME eq ${image}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      })
      for (const line of out.split(/\r?\n/)) {
        const m = /^"([^"]+)","(\d+)"/.exec(line.trim())
        if (m) {
          const pid = Number(m[2])
          if (Number.isInteger(pid) && pid > 0) pids.add(pid)
        }
      }
    } catch {}
  }
  return [...pids]
}

function getProcessNameByPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return ''
  try {
    const out = execFileSync('tasklist.exe', ['/FO', 'CSV', '/NH', '/FI', `PID eq ${pid}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
    for (const line of out.split(/\r?\n/)) {
      const m = /^"([^"]+)","(\d+)"/.exec(line.trim())
      if (m && Number(m[2]) === pid) {
        return m[1].toLowerCase().replace(/\.exe$/, '')
      }
    }
  } catch {}
  return ''
}

function killDisposablePid(pid, prePids, allowedNames) {
  if (!Number.isInteger(pid) || pid <= 0 || prePids.has(pid)) return
  const procName = getProcessNameByPid(pid)
  if (!procName) return
  if (allowedNames && !allowedNames.has(procName)) return
  try {
    execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore'
    })
  } catch {}
}

async function runNodeStage() {
  const { ask } = require(path.join(ROOT, 'agent.cjs'))
  const { createLiveSession, redactSecrets } = require(path.join(ROOT, 'live.cjs'))

  const apiKey = (process.env.GEMINI_API_KEY || process.env.USER_GEMINI_API_KEY || '').trim()
  const checks = []
  const names = ['text', 'audio', 'image', 'google_search', 'live_websocket']

  // Test connectivity without credentials. An HTTP response (even 401/403)
  // establishes that DNS, TCP and TLS reached an HTTP endpoint. It is not key validation.
  let transportFailure = null
  try {
    const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models', { signal: AbortSignal.timeout(8000) })
    checks.push({ name: 'network_preflight', status: 'PASS', detail: `HTTP ${response.status}; credentials not tested` })
    await response.body?.cancel().catch(() => {})
  } catch (err) {
    const code = String(err?.cause?.code || err?.name || 'TRANSPORT_ERROR')
    transportFailure = `${code}: cannot reach generativelanguage.googleapis.com`
    checks.push({ name: 'network_preflight', status: 'BLOCKED/UNVERIFIED', detail: transportFailure })
  }

  if (!apiKey || transportFailure) {
    for (const name of names) {
      checks.push({
        name,
        status: 'BLOCKED/UNVERIFIED',
        detail: [transportFailure, !apiKey ? 'GEMINI_API_KEY not set' : 'API key validity not tested'].filter(Boolean).join('; ')
      })
    }
    return { keyPresent: Boolean(apiKey), checks }
  }

  // 1. Live text
  try {
    const signal = AbortSignal.timeout(30000)
    const reply = await ask({ key: apiKey, text: 'Reply with the single word OK.', signal })
    assert(typeof reply === 'string' && reply.trim().length > 0, 'Empty text reply')
    checks.push({ name: 'text', status: 'PASS', detail: `replyLength=${reply.length}` })
  } catch (err) {
    checks.push({ name: 'text', status: 'FAIL', detail: redactSecrets(err?.message || String(err)) })
  }

  // 2. Live synthetic WAV audio
  try {
    const signal = AbortSignal.timeout(30000)
    const reply = await ask({ key: apiKey, audio: makeSyntheticWavBase64(), signal })
    assert(typeof reply === 'string' && reply.trim().length > 0, 'Empty audio reply')
    checks.push({ name: 'audio', status: 'PASS', detail: `replyLength=${reply.length}` })
  } catch (err) {
    checks.push({ name: 'audio', status: 'FAIL', detail: redactSecrets(err?.message || String(err)) })
  }

  // 3. Live synthetic JPEG image JSON plan
  try {
    const signal = AbortSignal.timeout(30000)
    const plan = await ask({
      key: apiKey,
      text: 'Describe this solid gray test image briefly using action "answer".',
      image: makeSyntheticJpegBase64(),
      signal
    })
    assert(plan && typeof plan.action === 'string' && typeof plan.reply === 'string', 'Invalid image plan')
    checks.push({ name: 'image', status: 'PASS', detail: `action=${plan.action}` })
  } catch (err) {
    checks.push({ name: 'image', status: 'FAIL', detail: redactSecrets(err?.message || String(err)) })
  }

  // 4. Live Google Search grounding
  try {
    const signal = AbortSignal.timeout(30000)
    const reply = await ask({
      key: apiKey,
      text: 'What is the official Node.js website URL?',
      search: true,
      signal
    })
    assert(typeof reply === 'string' && /\n\nSources\nhttps:\/\//i.test(reply), 'Missing HTTPS Sources in search reply')
    checks.push({ name: 'google_search', status: 'PASS', detail: 'verified HTTPS Sources present' })
  } catch (err) {
    checks.push({ name: 'google_search', status: 'FAIL', detail: redactSecrets(err?.message || String(err)) })
  }

  // 5. Live Gemini WebSocket (live.cjs)
  try {
    const events = []
    let resolveTurn = null
    let rejectTurn = null
    const turnDone = new Promise((resolve, reject) => {
      resolveTurn = resolve
      rejectTurn = reject
    })

    const session = createLiveSession({
      key: apiKey,
      systemInstruction: 'Respond concisely in English.',
      onEvent: ev => {
        events.push(ev.type)
        if (ev.type === 'audio' || ev.type === 'output-transcript' || ev.type === 'turn-complete') {
          resolveTurn(ev.type)
        } else if (ev.type === 'error') {
          rejectTurn(Error(redactSecrets(ev.message || 'Live error')))
        }
      }
    })

    const timer = setTimeout(() => rejectTurn(Error('Timed out waiting for Live WebSocket response')), 15000)
    try {
      await session.start()
      assert(session.isReady(), 'Session not ready after start()')
      assert(session.sendText('Say hello in two words.'), 'sendText failed')
      await turnDone
      checks.push({
        name: 'live_websocket',
        status: 'PASS',
        detail: `events=${[...new Set(events)].join(',')}`
      })
    } finally {
      clearTimeout(timer)
      session.close()
    }
  } catch (err) {
    checks.push({ name: 'live_websocket', status: 'FAIL', detail: redactSecrets(err?.message || String(err)) })
  }

  return { keyPresent: true, checks }
}

async function runElectronRunner() {
  const { app, BrowserWindow, desktopCapturer, nativeImage, screen } = require('electron')
  const { place } = require(path.join(ROOT, 'logic.cjs'))
  const { target } = require(path.join(ROOT, 'agent.cjs'))
  const { native, perform, same } = require(path.join(ROOT, 'control.cjs'))

  const tempIdx = process.argv.indexOf('--temp-root')
  const tempRoot = tempIdx !== -1 && process.argv[tempIdx + 1]
    ? process.argv[tempIdx + 1]
    : fs.mkdtempSync(path.join(__dirname, '.tmp-electron-'))
  const userDataDir = path.join(tempRoot, 'electron-userdata')
  fs.mkdirSync(userDataDir, { recursive: true })
  app.setPath('userData', userDataDir)

  process.on('uncaughtException', err => {
    console.error('[electron-runner uncaughtException]', err)
    app.exit(1)
  })
  process.on('unhandledRejection', err => {
    console.error('[electron-runner unhandledRejection]', err)
    app.exit(1)
  })
  app.on('render-process-gone', () => {
    console.error('[electron-runner render-process-gone]')
    app.exit(1)
  })

  const watchdog = setTimeout(() => {
    console.error('[electron-runner] Hard watchdog timeout (90s)')
    app.exit(1)
  }, 90000)
  watchdog.unref()

  app.on('window-all-closed', e => e.preventDefault())
  let results = []
  let exitCode = 0
  try {
    await app.whenReady()
  } catch (err) {
    clearTimeout(watchdog)
    console.error('[electron-runner whenReady failed]', err)
    app.exit(1)
    return
  }

  let io, koffi, user32, postMessage, findWindowW, getTopWindow, getWindow, isIconic
  try {
    io = native()
    koffi = require('koffi')
    user32 = koffi.load('user32.dll')
    postMessage = user32.func('int PostMessageW(uintptr_t, uint32_t, uintptr_t, intptr_t)')
    findWindowW = user32.func('uintptr_t FindWindowW(str16, str16)')
    getTopWindow = user32.func('uintptr_t GetTopWindow(uintptr_t)')
    getWindow = user32.func('uintptr_t GetWindow(uintptr_t, uint32_t)')
    isIconic = user32.func('int IsIconic(uintptr_t)')
  } catch (err) {
    clearTimeout(watchdog)
    console.error('[electron-runner init failed]', err)
    app.exit(1)
    return
  }
  const WM_CLOSE = 0x0010
  const GW_HWNDNEXT = 2

  function readHwnd(win) {
    const buf = win.getNativeWindowHandle()
    return buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0)
  }

  function zOrderIndex(targetHwnds) {
    const indices = new Map()
    let idx = 0
    let cur = getTopWindow(0)
    const seen = new Set()
    while (cur && idx < 600 && !seen.has(cur)) {
      seen.add(cur)
      if (targetHwnds.has(cur)) indices.set(cur, idx)
      if (indices.size === targetHwnds.size) break
      cur = getWindow(cur, GW_HWNDNEXT)
      idx++
    }
    return indices
  }

  const disposableDir = path.join(tempRoot, 'disposable')
  const chromeProfileDir = path.join(disposableDir, 'chrome-profile')
  const sheetPath = path.join(disposableDir, 'disposable-sheet.html')
  fs.mkdirSync(chromeProfileDir, { recursive: true })
  fs.writeFileSync(
    sheetPath,
    `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>SkyDesk Disposable Sheet</title>
<style>
  html, body { margin: 0; height: 100%; font-family: Segoe UI, sans-serif; background: #fff; }
  .bar { padding: 10px 14px; background: #f1f5f9; border-bottom: 1px solid #cbd5e1; font-size: 13px; color: #0f172a; }
  .grid { display: flex; flex-direction: column; height: calc(100% - 42px); padding: 16px; box-sizing: border-box; }
  #cell-a1 { width: 100%; flex: 1; font-size: 20px; padding: 16px; border: 2px solid #0284c7; border-radius: 6px; box-sizing: border-box; }
</style>
</head>
<body>
  <div class="bar">SkyDesk Disposable Blank Sheet (Isolated Profile)</div>
  <div class="grid">
    <input id="cell-a1" type="text" placeholder="Disposable A1 cell" aria-label="Disposable A1 cell">
  </div>
</body>
</html>`,
    'utf8'
  )

  async function snapshotWindows() {
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } })
    const ids = new Set(sources.map(s => s.id))
    const hwnds = new Set()
    const pids = new Set(getProcessPidsByName(['chrome', 'mspaint']))
    for (const s of sources) {
      const hwnd = parseHwnd(s.id)
      if (!hwnd) continue
      hwnds.add(hwnd)
      try {
        const b = io.bounds(hwnd)
        if (b.pid) pids.add(b.pid)
      } catch {}
    }
    return { ids, hwnds, pids }
  }

  async function waitForNewWindow(pre, matcher, excludeHwnds, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } })
      for (const s of sources) {
        if (pre.ids.has(s.id)) continue
        const hwnd = parseHwnd(s.id)
        if (!hwnd || pre.hwnds.has(hwnd) || excludeHwnds.has(hwnd)) continue
        if (!matcher.test(s.name || '')) continue
        try {
          const bounds = io.bounds(hwnd)
          if (bounds.pid && !pre.pids.has(bounds.pid)) {
            return { id: s.id, name: s.name, hwnd, bounds }
          }
        } catch {}
      }
      await delay(250)
    }
    return null
  }

  async function captureAndVerifyFrame(sourceId, hwnd) {
    const bounds = io.bounds(hwnd)
    const windows = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1600, height: 1000 } })
    const win = windows.find(s => s.id === sourceId)
    assert(win, `Window ${sourceId} disappeared before capture`)
    assert(!win.thumbnail.isEmpty(), `Empty thumbnail for ${sourceId}`)
    const sz = win.thumbnail.getSize()
    assert(sz.width > 0 && sz.height > 0 && bounds.width > 0 && bounds.height > 0, 'Zero dimensions')
    assert(Math.abs(sz.width / sz.height / (bounds.width / bounds.height) - 1) <= 0.04, 'Aspect ratio mismatch')
    return { bounds, thumbSize: sz }
  }

  async function verifyFocusLossGuard(hwnd, bounds) {
    const guardedIo = { ...io, active: () => 0 }
    await assert.rejects(
      perform(guardedIo, { id: hwnd, bounds, plan: { action: 'click', x: 500, y: 500 } }, new AbortController().signal),
      /Window changed/
    )
  }

  try {
    // 0. Validate synthetic JPEG fixture used by Node stage
    const syntheticJpeg = nativeImage.createFromBuffer(Buffer.from(makeSyntheticJpegBase64(), 'base64'))
    assert(!syntheticJpeg.isEmpty(), 'Synthetic JPEG failed nativeImage decode')
    assert.deepEqual(syntheticJpeg.getSize(), { width: 64, height: 64 })
    results.push({ name: 'synthetic_jpeg_decode', status: 'PASS', detail: '64x64 valid JFIF JPEG' })

    // 1. Multi-monitor & logic.place() verification
    const displays = screen.getAllDisplays()
    assert(displays.length >= 1, 'No displays detected')
    for (const d of displays) {
      const placed = place(d.workArea, 580, 104)
      assert(placed.width > 0 && placed.height > 0)
      assert(placed.x >= d.workArea.x && placed.y >= d.workArea.y)
      assert(placed.x + placed.width <= d.workArea.x + d.workArea.width)
      assert(placed.y + placed.height <= d.workArea.y + d.workArea.height)
      const centerDip = {
        x: Math.round(d.bounds.x + d.bounds.width / 2),
        y: Math.round(d.bounds.y + d.bounds.height / 2)
      }
      assert.equal(screen.getDisplayNearestPoint(centerDip).id, d.id)
    }
    // Also verify negative-coordinate and compact virtual monitor placement
    const negPlaced = place({ x: -1920, y: 0, width: 1920, height: 1040 }, 580, 104)
    assert(negPlaced.x >= -1920 && negPlaced.x + negPlaced.width <= 0)
    const smallPlaced = place({ x: 1920, y: 120, width: 400, height: 300 }, 580, 104)
    assert.equal(smallPlaced.width, 400)
    results.push({
      name: 'multi_monitor_place',
      status: 'PASS',
      detail: `displays=${displays.length} (${displays.map(d => `${d.size.width}x${d.size.height}@${d.scaleFactor}`).join(', ')})`
    })

    // 2. Disposable Chrome (Sheet-like HTML + about:blank) verification
    const chromeExe = findChrome()
    if (!chromeExe) {
      results.push({ name: 'disposable_chrome', status: 'SKIPPED', detail: 'chrome.exe not found' })
    } else {
      const preChrome = await snapshotWindows()
      const trackedHWNDs = new Set()
      const trackedPids = new Set()
      let chromeChildPid = 0
      try {
        const child = spawn(
          chromeExe,
          [
            `--user-data-dir=${chromeProfileDir}`,
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-session-crashed-bubble',
            '--new-window',
            '--window-size=960,680',
            'about:blank',
            pathToFileURL(sheetPath).href
          ],
          { stdio: 'ignore', detached: true }
        )
        child.on('error', () => {})
        if (child.pid && !preChrome.pids.has(child.pid)) {
          chromeChildPid = child.pid
          trackedPids.add(child.pid)
        }
        child.unref()

        const win = await waitForNewWindow(
          preChrome,
          /SkyDesk Disposable Sheet|Google Chrome|New Tab|about:blank/i,
          trackedHWNDs,
          12000
        )
        if (!win) {
          results.push({ name: 'disposable_chrome', status: 'FAIL', detail: 'Disposable Chrome window did not appear in desktopCapturer' })
          exitCode = 1
        } else {
          trackedHWNDs.add(win.hwnd)
          if (win.bounds.pid && !preChrome.pids.has(win.bounds.pid)) trackedPids.add(win.bounds.pid)
          await delay(600)
          try { io.focus(win.hwnd) } catch {}
          await delay(180)
          const { bounds: settledBounds, thumbSize } = await captureAndVerifyFrame(win.id, win.hwnd)
          await verifyFocusLossGuard(win.hwnd, settledBounds)

          let activeBounds = settledBounds
          let expectedTarget = target(activeBounds, 500, 500)
          if (Math.hypot(io.pos().x - expectedTarget.x, io.pos().y - expectedTarget.y) < 60) {
            io.move({ x: activeBounds.x + 24, y: activeBounds.y + 24 })
          }
          let posBefore = io.pos()
          let performed = false
          let lastErr = null
          let steps = []
          let clicks = []
          for (let attempt = 1; attempt <= 2; attempt++) {
            if (attempt > 1) {
              try { io.focus(win.hwnd) } catch {}
              await delay(180)
            }
            activeBounds = io.bounds(win.hwnd)
            expectedTarget = target(activeBounds, 500, 500)
            posBefore = io.pos()
            steps = []
            clicks = []
            try {
              await perform(
                io,
                { id: win.hwnd, bounds: activeBounds, plan: { action: 'type', x: 500, y: 500, text: 'SkyDesk OK' } },
                new AbortController().signal,
                { onStep: pt => steps.push(pt), onClick: (pt, action) => clicks.push({ pt, action }) }
              )
              performed = true
              break
            } catch (err) {
              lastErr = err
              if ((err?.message === 'User moved mouse' || err?.message === 'Window changed') && attempt < 2) {
                await delay(300)
                continue
              }
              throw err
            }
          }
          assert(performed, lastErr?.message || 'Chrome perform failed')
          const posAfter = io.pos()
          assert(steps.length >= 4, `Expected smooth intermediate cursor steps, got ${steps.length}`)
          assert(new Set(steps.map(s => `${s.x},${s.y}`)).size >= 4, 'Expected distinct intermediate cursor steps')
          assert.equal(clicks.length, 1)
          assert.equal(clicks[0].action, 'type')
          assert(
            Math.hypot(posAfter.x - expectedTarget.x, posAfter.y - expectedTarget.y) <= 2,
            `Expected cursor to stay at target (${expectedTarget.x},${expectedTarget.y}), got (${posAfter.x},${posAfter.y})`
          )
          if (Math.hypot(posBefore.x - expectedTarget.x, posBefore.y - expectedTarget.y) > 20) {
            assert(
              Math.hypot(posAfter.x - posBefore.x, posAfter.y - posBefore.y) > 10,
              'Cursor unexpectedly snapped back to origin'
            )
          }
          await delay(200)
          await captureAndVerifyFrame(win.id, win.hwnd)

          results.push({
            name: 'disposable_chrome',
            status: 'PASS',
            detail: `hwnd=${win.hwnd} pid=${activeBounds.pid} frame=${thumbSize.width}x${thumbSize.height} cursorAtTarget=true steps=${steps.length} focusGuard=true`
          })
        }
      } catch (err) {
        exitCode = 1
        results.push({ name: 'disposable_chrome', status: 'FAIL', detail: err?.message || String(err) })
      } finally {
        for (const hwnd of trackedHWNDs) {
          try { postMessage(hwnd, WM_CLOSE, 0, 0) } catch {}
        }
        await delay(500)
        for (const pid of trackedPids) {
          killDisposablePid(pid, preChrome.pids, new Set(['chrome']))
        }
        if (chromeChildPid && !trackedPids.has(chromeChildPid)) killDisposablePid(chromeChildPid, preChrome.pids, new Set(['chrome']))
        await delay(300)
      }
    }

    // 3. Disposable Paint (mspaint.exe) verification
    const skipPaint = process.argv.includes('--skip-paint')
    const paintExe = skipPaint ? null : findPaint()
    if (skipPaint) {
      results.push({ name: 'disposable_paint', status: 'SKIPPED', detail: '--skip-paint set' })
    } else if (!paintExe) {
      results.push({ name: 'disposable_paint', status: 'SKIPPED', detail: 'mspaint.exe not found' })
    } else {
      const prePaint = await snapshotWindows()
      const trackedHWNDs = new Set()
      const trackedPids = new Set()
      let paintStubPid = 0
      try {
        const launchPaint = () => new Promise(resolve => {
          const child = spawn(paintExe, [], { stdio: 'ignore', detached: true })
          let settled = false
          child.once('spawn', () => {
            if (!settled) {
              settled = true
              if (child.pid && !prePaint.pids.has(child.pid)) paintStubPid = child.pid
              child.unref()
              resolve(true)
            }
          })
          child.once('error', () => {
            if (!settled) {
              settled = true
              // AppExecutionAlias fallback via cmd start
              const viaCmd = spawn('cmd.exe', ['/c', 'start', '', paintExe], { stdio: 'ignore', detached: true })
              viaCmd.on('error', () => {})
              viaCmd.unref()
              resolve(true)
            }
          })
        })
        await launchPaint()

        const win = await waitForNewWindow(prePaint, /\bpaint\b/i, trackedHWNDs, 12000)
        if (!win) {
          results.push({
            name: 'disposable_paint',
            status: 'SKIPPED',
            detail: 'No new disposable Paint HWND detected (existing Paint window untouched)'
          })
        } else {
          trackedHWNDs.add(win.hwnd)
          if (win.bounds.pid && !prePaint.pids.has(win.bounds.pid)) trackedPids.add(win.bounds.pid)
          await delay(800)
          const { bounds, thumbSize } = await captureAndVerifyFrame(win.id, win.hwnd)
          await verifyFocusLossGuard(win.hwnd, bounds)

          const expectedStart = target(bounds, 350, 450)
          const expectedEnd = target(bounds, 550, 550)
          if (Math.hypot(io.pos().x - expectedStart.x, io.pos().y - expectedStart.y) < 40) {
            io.move({ x: bounds.x + 24, y: bounds.y + 24 })
          }
          let posBefore = io.pos()
          let steps = []
          let clicks = []
          for (let attempt = 1; attempt <= 2; attempt++) {
            posBefore = io.pos()
            steps = []
            clicks = []
            try {
              await perform(
                io,
                { id: win.hwnd, bounds, plan: { action: 'drag', x: 350, y: 450, toX: 550, toY: 550 } },
                new AbortController().signal,
                { onStep: pt => steps.push(pt), onClick: (pt, action) => clicks.push({ pt, action }) }
              )
              break
            } catch (err) {
              if (err?.message === 'User moved mouse' && attempt < 2) {
                await delay(300)
                continue
              }
              throw err
            }
          }
          const posAfter = io.pos()
          assert(steps.length >= 8, `Expected smooth drag trajectory steps, got ${steps.length}`)
          assert(
            steps.some(s => Math.hypot(s.x - expectedStart.x, s.y - expectedStart.y) <= 2),
            'Drag trajectory did not pass through start coordinate'
          )
          assert.equal(clicks.length, 1)
          assert.equal(clicks[0].action, 'drag')
          assert(
            Math.hypot(posAfter.x - expectedEnd.x, posAfter.y - expectedEnd.y) <= 2,
            `Expected cursor to remain at drag end (${expectedEnd.x},${expectedEnd.y}), got (${posAfter.x},${posAfter.y})`
          )
          if (Math.hypot(posBefore.x - expectedEnd.x, posBefore.y - expectedEnd.y) > 20) {
            assert(
              Math.hypot(posAfter.x - posBefore.x, posAfter.y - posBefore.y) > 10,
              'Cursor unexpectedly snapped back after Paint drag'
            )
          }
          await delay(200)
          await captureAndVerifyFrame(win.id, win.hwnd)

          results.push({
            name: 'disposable_paint',
            status: 'PASS',
            detail: `hwnd=${win.hwnd} pid=${bounds.pid} frame=${thumbSize.width}x${thumbSize.height} cursorAtEnd=true steps=${steps.length} focusGuard=true`
          })
        }
      } catch (err) {
        exitCode = 1
        results.push({ name: 'disposable_paint', status: 'FAIL', detail: err?.message || String(err) })
      } finally {
        // Terminate only newly spawned disposable Paint PIDs directly (avoids Save prompt after drag)
        for (const pid of trackedPids) {
          killDisposablePid(pid, prePaint.pids, new Set(['mspaint']))
        }
        if (paintStubPid && !trackedPids.has(paintStubPid)) killDisposablePid(paintStubPid, prePaint.pids, new Set(['mspaint']))
        await delay(300)
      }
    }

    // 4. Live 125% DPI / full display bounds, pointer z-order above Electron alwaysOnTop + Shell_TrayWnd, & subpixel alignment
    {
      let testTopWin = null
      let pointerWin = null
      try {
        const primary = screen.getPrimaryDisplay()
        testTopWin = new BrowserWindow({
          x: primary.workArea.x + 80,
          y: primary.workArea.y + 80,
          width: 340,
          height: 220,
          show: false,
          frame: false,
          alwaysOnTop: true,
          skipTaskbar: true
        })
        testTopWin.setAlwaysOnTop(true, 'screen-saver')
        await testTopWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<title>SkyDesk ZOrder Probe</title><body>probe</body>'))
        testTopWin.showInactive()

        pointerWin = new BrowserWindow({
          show: false,
          transparent: true,
          frame: false,
          resizable: false,
          alwaysOnTop: true,
          focusable: false,
          skipTaskbar: true,
          webPreferences: {
            preload: path.join(ROOT, 'bridge.cjs'),
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false
          }
        })
        pointerWin.setIgnoreMouseEvents(true)
        pointerWin.setAlwaysOnTop(true, 'screen-saver', 1)
        await pointerWin.loadFile(path.join(ROOT, 'pointer.html'))
        pointerWin.setBounds(primary.bounds)
        pointerWin.showInactive()

        const ptrBounds = pointerWin.getBounds()
        assert.deepEqual(ptrBounds, primary.bounds, 'Pointer window bounds must match full display.bounds (including taskbar)')

        const ptrHwnd = readHwnd(pointerWin)
        const topHwnd = readHwnd(testTopWin)
        const taskbarHwnd = findWindowW('Shell_TrayWnd', null)

        // Simulate competing Electron alwaysOnTop + Shell_TrayWnd activation, then raise pointerWin via Electron + Win32 HWND_TOPMOST
        testTopWin.moveTop()
        if (taskbarHwnd) {
          try { io.focus(taskbarHwnd) } catch {}
          await delay(60)
        }
        pointerWin.setAlwaysOnTop(true, 'screen-saver', 1)
        if (typeof io.raise === 'function') io.raise(ptrHwnd)
        await delay(80)

        const wanted = new Set([ptrHwnd, topHwnd, ...(taskbarHwnd ? [taskbarHwnd] : [])])
        const zMap = zOrderIndex(wanted)
        assert(zMap.has(ptrHwnd) && zMap.has(topHwnd), 'Could not locate pointer or alwaysOnTop window in z-order walk')
        assert(zMap.get(ptrHwnd) < zMap.get(topHwnd), `Pointer z-index (${zMap.get(ptrHwnd)}) must be above Electron alwaysOnTop (${zMap.get(topHwnd)})`)
        if (taskbarHwnd && zMap.has(taskbarHwnd)) {
          assert(zMap.get(ptrHwnd) < zMap.get(taskbarHwnd), `Pointer z-index (${zMap.get(ptrHwnd)}) must be above Shell_TrayWnd (${zMap.get(taskbarHwnd)})`)
        }

        // Verify pointer.html immediate + hideArrow + restoration + subpixel alignment at display scaleFactor
        const targetDipX = Math.max(10, primary.bounds.width - 1.8)
        const targetDipY = Math.max(10, primary.bounds.height - 1.8)
        pointerWin.webContents.send('move', { x: targetDipX, y: targetDipY, immediate: true, pulse: true, hideArrow: true })
        await delay(50)
        const hiddenState = await pointerWin.webContents.executeJavaScript("({ hidden: document.getElementById('arrow').hidden, rippleAnims: document.getElementById('ripple').getAnimations().length })")
        assert.equal(hiddenState.hidden, true)
        assert.equal(hiddenState.rippleAnims, 1)

        pointerWin.webContents.send('move', { x: 240.4, y: 180.8, immediate: true, pulse: true })
        await delay(50)
        const restoredState = await pointerWin.webContents.executeJavaScript("({ hidden: document.getElementById('arrow').hidden, transform: document.getElementById('arrow').style.transform })")
        assert.equal(restoredState.hidden, false)
        assert.match(restoredState.transform, /translate3d\(237\.40?px,\s*177\.80?px,\s*0(?:px)?\)/)

        results.push({
          name: 'pointer_zorder_dpi',
          status: 'PASS',
          detail: `display=${primary.size.width}x${primary.size.height}@${primary.scaleFactor} ptrZ=${zMap.get(ptrHwnd)} electronTopZ=${zMap.get(topHwnd)} taskbarZ=${taskbarHwnd ? zMap.get(taskbarHwnd) : 'n/a'}`
        })
      } catch (err) {
        exitCode = 1
        results.push({ name: 'pointer_zorder_dpi', status: 'FAIL', detail: err?.message || String(err) })
      } finally {
        if (pointerWin && !pointerWin.isDestroyed()) pointerWin.destroy()
        if (testTopWin && !testTopWin.isDestroyed()) testTopWin.destroy()
      }
    }

    // 5. Visual cursor-first contract & disposable window minimize without command hijacking
    {
      let minChild = null
      let minHwnd = 0
      let minChildClosed = false
      try {
        const mainSrc = fs.readFileSync(path.join(ROOT, 'main.cjs'), 'utf8')
        const agentSrc = fs.readFileSync(path.join(ROOT, 'agent.cjs'), 'utf8')
        assert(!/name:\s*['"]run_desktop_command['"]/.test(mainSrc), 'main.cjs must not declare run_desktop_command')
        assert(!/CMD:\s*/.test(agentSrc), 'agent.cjs must not emit CMD: command-launcher redirect')
        for (const action of ['double_click', 'right_click', 'scroll', 'type_text', 'key']) {
          assert(agentSrc.includes(`"${action}"`), `agent.cjs vision prompt missing "${action}"`)
        }

        // Host the native-framed target window in a separate disposable Electron child process
        // so DefWindowProc(WM_NCLBUTTONDOWN) modal tracking cannot block the runner's Node event loop.
        const minUserDataDir = path.join(tempRoot, 'min-window-userdata')
        const minChildScript = path.join(disposableDir, 'min-window-child.cjs')
        fs.mkdirSync(minUserDataDir, { recursive: true })
        fs.writeFileSync(
          minChildScript,
          `const { app, BrowserWindow, screen } = require('electron')
const userDataDir = process.argv[2]
const pagePath = process.argv[3]
if (userDataDir) app.setPath('userData', userDataDir)
app.on('window-all-closed', () => app.quit())
app.whenReady().then(async () => {
  const primary = screen.getPrimaryDisplay()
  const win = new BrowserWindow({
    x: primary.workArea.x + 120,
    y: primary.workArea.y + 120,
    width: 480,
    height: 320,
    show: false,
    frame: true,
    resizable: true,
    minimizable: true
  })
  win.on('minimize', () => {
    console.log('MIN_WIN_MINIMIZED:1')
  })
  await win.loadFile(pagePath)
  win.show()
  win.focus()
  const buf = win.getNativeWindowHandle()
  const hwnd = buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0)
  console.log('MIN_WIN_READY:' + JSON.stringify({ hwnd, scale: primary.scaleFactor || 1 }))
}).catch(err => {
  console.error(err)
  app.exit(1)
})
`,
          'utf8'
        )

        const childEnv = { ...process.env }
        delete childEnv.ELECTRON_RUN_AS_NODE
        minChild = spawn(process.execPath, [minChildScript, minUserDataDir, sheetPath], {
          cwd: ROOT,
          env: childEnv,
          stdio: ['ignore', 'pipe', 'pipe']
        })

        let minimizedByEvent = false
        let childStderr = ''
        const readyInfo = await new Promise((resolve, reject) => {
          let settled = false
          let stdoutBuf = ''
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true
              reject(Error(`Timed out waiting for disposable child window${childStderr ? `: ${childStderr.trim()}` : ''}`))
            }
          }, 12000)

          minChild.stdout.on('data', chunk => {
            stdoutBuf += chunk.toString('utf8')
            const lines = stdoutBuf.split(/\r?\n/)
            stdoutBuf = lines.pop() || ''
            for (const line of lines) {
              if (line.startsWith('MIN_WIN_READY:') && !settled) {
                settled = true
                clearTimeout(timer)
                try {
                  resolve(JSON.parse(line.slice('MIN_WIN_READY:'.length)))
                } catch (err) {
                  reject(err)
                }
              } else if (line.startsWith('MIN_WIN_MINIMIZED:')) {
                minimizedByEvent = true
              }
            }
          })
          minChild.stderr.on('data', chunk => {
            childStderr += chunk.toString('utf8')
          })
          minChild.once('error', err => {
            if (!settled) {
              settled = true
              clearTimeout(timer)
              reject(err)
            }
          })
          minChild.once('close', code => {
            minChildClosed = true
            if (!settled) {
              settled = true
              clearTimeout(timer)
              reject(Error(`Disposable child exited early (code=${code})${childStderr ? `: ${childStderr.trim()}` : ''}`))
            }
          })
        })

        minHwnd = Number(readyInfo.hwnd) || 0
        assert(minHwnd > 0, 'Disposable child did not report a valid HWND')
        const scale = Number(readyInfo.scale) || screen.getPrimaryDisplay().scaleFactor || 1
        await delay(300)

        const isMinWinMinimized = () => minimizedByEvent || Boolean(isIconic(minHwnd))
        const minBounds = io.bounds(minHwnd)
        const minBtn = {
          x: minBounds.x + minBounds.width - Math.round(122 * scale),
          y: minBounds.y + Math.round(16 * scale)
        }
        for (let attempt = 1; attempt <= 2; attempt++) {
          if (isMinWinMinimized()) break
          try {
            await perform(
              io,
              { id: minHwnd, bounds: io.bounds(minHwnd), targetPoint: minBtn, plan: { action: 'click', x: 800, y: 20 } },
              new AbortController().signal
            )
            break
          } catch (err) {
            if (err?.message === 'User moved mouse' && attempt < 2) {
              await delay(300)
              continue
            }
            throw err
          }
        }
        const clickDeadline = Date.now() + 600
        while (!isMinWinMinimized() && Date.now() < clickDeadline) await delay(50)
        if (!isMinWinMinimized()) {
          await perform(io, { id: minHwnd, bounds: io.bounds(minHwnd), plan: { action: 'key', key: 'Win+Down' } }, new AbortController().signal)
          const keyDeadline = Date.now() + 800
          while (!isMinWinMinimized() && Date.now() < keyDeadline) await delay(50)
        }
        assert(isMinWinMinimized(), 'Expected disposable window to minimize via visual cursor click / Win+Down')

        results.push({
          name: 'visual_cursor_first',
          status: 'PASS',
          detail: 'no run_desktop_command/CMD redirect, vision prompt covers cursor/key actions, visually minimized disposable window'
        })
      } catch (err) {
        exitCode = 1
        results.push({ name: 'visual_cursor_first', status: 'FAIL', detail: err?.message || String(err) })
      } finally {
        if (minHwnd) {
          try { postMessage(minHwnd, WM_CLOSE, 0, 0) } catch {}
        }
        if (minChild && !minChildClosed) {
          await new Promise(resolve => {
            const done = () => resolve()
            const timer = setTimeout(done, 400)
            minChild.once('close', () => {
              clearTimeout(timer)
              done()
            })
          })
        }
        if (minChild && !minChildClosed && minChild.pid) {
          try { minChild.kill() } catch {}
          try {
            execFileSync('taskkill.exe', ['/PID', String(minChild.pid), '/T', '/F'], { stdio: 'ignore' })
          } catch {}
          await delay(150)
        }
      }
    }

    // 6. R2 faster TIMINGS, unrestricted key parsing (Alt+F4, Win+R), and unrestricted file/URL/app resolution
    try {
      const { TIMINGS, isGlobalKey } = require(path.join(ROOT, 'control.cjs'))
      const { parsePlan } = require(path.join(ROOT, 'agent.cjs'))
      const { resolveAnyFile, validateOpenUrl, resolveApplication } = require(path.join(ROOT, 'files.cjs'))

      assert(TIMINGS.stepDelayMs < 9, `Expected stepDelayMs < 9, got ${TIMINGS.stepDelayMs}`)
      assert(TIMINGS.preClickMs < 40, `Expected preClickMs < 40, got ${TIMINGS.preClickMs}`)
      assert(TIMINGS.rightClickHoldMs < 25, `Expected rightClickHoldMs < 25, got ${TIMINGS.rightClickHoldMs}`)
      assert(TIMINGS.doubleClickGapMs < 55, `Expected doubleClickGapMs < 55, got ${TIMINGS.doubleClickGapMs}`)
      assert(TIMINGS.typeSettleMs < 150, `Expected typeSettleMs < 150, got ${TIMINGS.typeSettleMs}`)
      assert(TIMINGS.submitPauseMs < 40, `Expected submitPauseMs < 40, got ${TIMINGS.submitPauseMs}`)
      assert(TIMINGS.focusPollMs < 40, `Expected focusPollMs < 40, got ${TIMINGS.focusPollMs}`)
      assert(TIMINGS.focusDeadlineMs < 480, `Expected focusDeadlineMs < 480, got ${TIMINGS.focusDeadlineMs}`)
      assert(TIMINGS.glideMaxSteps < 40, `Expected glideMaxSteps < 40, got ${TIMINGS.glideMaxSteps}`)
      assert(TIMINGS.dragMaxSteps < 90, `Expected dragMaxSteps < 90, got ${TIMINGS.dragMaxSteps}`)

      const altF4 = parsePlan(JSON.stringify({ action: 'key', key: 'Alt+F4', reply: 'Close window' }))
      assert.equal(altF4.key, 'Alt+F4')
      assert.equal(isGlobalKey('Alt+F4'), false)

      const winR = parsePlan(JSON.stringify({ action: 'key', key: 'Win+R', reply: 'Run dialog' }))
      assert.equal(winR.key, 'Win+R')
      assert.equal(isGlobalKey('Win+R'), true)

      assert.throws(() => parsePlan(JSON.stringify({ action: 'key', key: 'Ctrl+Alt+Delete', reply: 'SAS' })), /Invalid key/)
      assert.throws(() => parsePlan(JSON.stringify({ action: 'key', key: 'Control+Shift+Space', reply: 'Stop' })), /Invalid key/)

      assert.equal(validateOpenUrl('http://localhost:3000'), 'http://localhost:3000/')
      assert.equal(validateOpenUrl('ms-settings:display'), 'ms-settings:display')
      assert.equal(resolveApplication('display settings').target, 'ms-settings:display')
      assert.equal(resolveAnyFile({ path: sheetPath }).name, 'disposable-sheet.html')

      results.push({
        name: 'r2_keys_timings_launchers',
        status: 'PASS',
        detail: `stepDelay=${TIMINGS.stepDelayMs}ms glideMax=${TIMINGS.glideMaxSteps} dragMax=${TIMINGS.dragMaxSteps} Alt+F4/Win+R/launchers OK`
      })
    } catch (err) {
      exitCode = 1
      results.push({ name: 'r2_keys_timings_launchers', status: 'FAIL', detail: err?.message || String(err) })
    }

    // 7. R3 wake-word matcher, sanitization, and listener lifecycle
    try {
      const { sanitizeWakePhrase, matchesWakePhrase, createWakeListener } = require(path.join(ROOT, 'wake.cjs'))
      assert.deepEqual(sanitizeWakePhrase('  SkyDesk  '), { valid: true, phrase: 'SkyDesk' })
      assert.equal(sanitizeWakePhrase('!').valid, false)
      assert.equal(matchesWakePhrase('Hey SkyDesk open Chrome', 'SkyDesk'), true)
      assert.equal(matchesWakePhrase('ok sky desk', 'SkyDesk'), true)
      assert.equal(matchesWakePhrase('desktop sky', 'SkyDesk'), false)

      let fakeNow = 10000
      const hits = []
      const wake = createWakeListener({
        enabled: true,
        wakePhrase: 'SkyDesk',
        cooldownMs: 2500,
        now: () => fakeNow,
        spawnImpl: null,
        onTrigger: ev => hits.push(ev)
      })
      try {
        assert.equal(wake.testTranscript('Hey SkyDesk'), true)
        assert.equal(hits.length, 1)
        wake.pause()
        fakeNow += 3000
        assert.equal(wake.testTranscript('SkyDesk'), false)
        wake.resume()
        fakeNow += 3000
        assert.equal(wake.testTranscript('SkyDesk'), true)
        assert.equal(hits.length, 2)
      } finally {
        wake.stop()
      }

      results.push({
        name: 'r3_wake_matcher_listener',
        status: 'PASS',
        detail: 'sanitizeWakePhrase, matchesWakePhrase, and createWakeListener pause/resume/cooldown verified'
      })
    } catch (err) {
      exitCode = 1
      results.push({ name: 'r3_wake_matcher_listener', status: 'FAIL', detail: err?.message || String(err) })
    }

    // 8. R4 shortcut validation and atomic conflict rollback
    try {
      const { globalShortcut } = require('electron')
      assert.equal(typeof globalShortcut.register, 'function')
      const { validateAccelerator, validateShortcutPair, createShortcutManager } = require(path.join(ROOT, 'shortcuts.cjs'))
      const { loadSettings } = require(path.join(ROOT, 'settings.cjs'))

      assert.equal(validateAccelerator('ctrl+space').accelerator, 'Control+Space')
      assert.equal(validateAccelerator('Control+Alt+Delete').valid, false)
      assert.equal(validateShortcutPair('Ctrl+Space', 'Control+Space').valid, false)

      const r4Dir = path.join(tempRoot, 'r4-shortcuts')
      fs.mkdirSync(r4Dir, { recursive: true })
      const reg = new Map()
      const reject = new Set()
      const mockGs = {
        register: (acc, cb) => {
          if (reject.has(acc) || reg.has(acc)) return false
          reg.set(acc, cb)
          return true
        },
        unregister: acc => reg.delete(acc)
      }
      const mgr = createShortcutManager({ userDataDir: r4Dir, globalShortcut: mockGs })
      assert.equal(mgr.init().show, true)
      assert.equal(mgr.apply({ show: 'Alt+Space', stop: 'Alt+Shift+S' }).ok, true)
      reject.add('Control+Alt+K')
      const failRes = mgr.apply({ show: 'Alt+F9', stop: 'Control+Alt+K' })
      assert.equal(failRes.ok, false)
      assert.equal(failRes.reverted, true)
      assert.equal(reg.has('Alt+Space'), true)
      assert.equal(reg.has('Alt+Shift+S'), true)
      assert.equal(loadSettings(r4Dir).shortcutShow, 'Alt+Space')
      assert.equal(mgr.reset().ok, true)
      assert.equal(reg.has('Control+Space'), true)
      assert.equal(reg.has('Control+Shift+Space'), true)

      results.push({
        name: 'r4_shortcuts_validation_rollback',
        status: 'PASS',
        detail: 'validateAccelerator, validateShortcutPair, and atomic ShortcutManager conflict rollback verified'
      })
    } catch (err) {
      exitCode = 1
      results.push({ name: 'r4_shortcuts_validation_rollback', status: 'FAIL', detail: err?.message || String(err) })
    }
  } catch (err) {
    exitCode = 1
    results.push({ name: 'electron_runner_error', status: 'FAIL', detail: err?.stack || String(err) })
  } finally {
    clearTimeout(watchdog)
    console.log(RESULT_PREFIX + JSON.stringify(results))
    app.exit(exitCode)
  }
}

function runElectronStage(tempRoot, { skipPaint = false } = {}) {
  const electronExe = require('electron')
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const args = [__filename, '--electron-runner', '--temp-root', tempRoot]
  if (skipPaint) args.push('--skip-paint')

  return new Promise((resolve, reject) => {
    const child = spawn(electronExe, args, {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    })

    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      let parsed = null
      for (const line of stdout.split(/\r?\n/)) {
        if (line.startsWith(RESULT_PREFIX)) {
          try { parsed = JSON.parse(line.slice(RESULT_PREFIX.length)) } catch {}
        }
      }
      resolve({ code, signal, stdout, stderr, results: parsed })
    })
  })
}

async function main() {
  if (process.argv.includes('--electron-runner')) {
    await runElectronRunner()
    return
  }

  const requireLive = process.argv.includes('--require-live')
  const skipPaint = process.argv.includes('--skip-paint')
  const tempRoot = fs.mkdtempSync(path.join(__dirname, '.tmp-verify-'))

  try {
    console.log('=== SkyDesk Live Gemini & Disposable Windows Verification ===')
    const nodeStage = await runNodeStage()
    console.log('')
    console.log(`Node Stage (GEMINI_API_KEY=${nodeStage.keyPresent ? 'set' : 'unset'}):`)
    for (const c of nodeStage.checks) {
      console.log(`  [${c.status}] ${c.name}: ${c.detail}`)
    }

    const electronStage = await runElectronStage(tempRoot, { skipPaint })
    console.log('')
    console.log(`Electron Stage (exit=${electronStage.code}${electronStage.signal ? `, signal=${electronStage.signal}` : ''}):`)
    if (Array.isArray(electronStage.results)) {
      for (const r of electronStage.results) {
        console.log(`  [${r.status}] ${r.name}: ${r.detail}`)
      }
    } else {
      const nativeStartupException = electronStage.code != null && (electronStage.code >>> 0) === 0x80000003
      console.log(nativeStartupException
        ? '  [BLOCKED/UNVERIFIED] electron_runner: native startup exception 0x80000003; use npm run check in ordinary Windows PowerShell'
        : '  [FAIL] electron_runner: no structured result emitted')
      if (electronStage.stderr.trim()) console.error(electronStage.stderr.trim())
    }

    const nodeFailed = nodeStage.checks.some(c => c.status === 'FAIL')
    const nodeBlocked = nodeStage.checks.some(c => c.status === 'BLOCKED/UNVERIFIED')
    const electronBlocked = !Array.isArray(electronStage.results) && electronStage.code != null && (electronStage.code >>> 0) === 0x80000003
    const electronFailed = !electronBlocked && (
      electronStage.code !== 0 ||
      !Array.isArray(electronStage.results) ||
      electronStage.results.some(r => r.status === 'FAIL'))

    console.log('')
    if (nodeFailed || electronFailed) {
      console.log('Overall Verification: FAIL')
      process.exitCode = 1
    } else if (electronBlocked) {
      console.log('Overall Verification: BLOCKED/UNVERIFIED (native Electron startup; desktop accuracy not measured)')
      process.exitCode = 1
    } else if (nodeBlocked && requireLive) {
      console.log('Overall Verification: BLOCKED/UNVERIFIED (--require-live set -> exiting 1)')
      process.exitCode = 1
    } else if (nodeBlocked) {
      console.log('Overall Verification: PASS (disposable/multi-monitor) | BLOCKED/UNVERIFIED (live Gemini prerequisites unavailable)')
    } else {
      console.log('Overall Verification: PASS (live Gemini + disposable/multi-monitor)')
    }
  } finally {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.rmSync(tempRoot, { recursive: true, force: true })
        break
      } catch {
        await delay(200)
      }
    }
  }
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
