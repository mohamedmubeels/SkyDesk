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
  const list = names.map(n => `'${n}'`).join(',')
  const ps = `@(Get-Process -Name ${list} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id) | ConvertTo-Json -Compress`
  const encoded = Buffer.from(ps, 'utf16le').toString('base64')
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
    if (!out) return []
    const parsed = JSON.parse(out)
    return Array.isArray(parsed) ? parsed.filter(Number.isInteger) : Number.isInteger(parsed) ? [parsed] : []
  } catch {
    return []
  }
}

function getProcessNameByPid(pid) {
  const ps = `$p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; if ($p) { $p.ProcessName }`
  const encoded = Buffer.from(ps, 'utf16le').toString('base64')
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim().toLowerCase()
  } catch {
    return ''
  }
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

  if (!apiKey) {
    for (const name of ['text', 'audio', 'image', 'google_search', 'live_websocket']) {
      checks.push({
        name,
        status: 'BLOCKED/UNVERIFIED',
        detail: 'GEMINI_API_KEY not set'
      })
    }
    return { keyPresent: false, checks }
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
  const { app, desktopCapturer, nativeImage, screen } = require('electron')
  const { place } = require(path.join(ROOT, 'logic.cjs'))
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
    console.error('[electron-runner] Hard watchdog timeout (45s)')
    app.exit(1)
  }, 45000)
  watchdog.unref()

  await app.whenReady()

  const results = []
  let exitCode = 0
  const io = native()
  const koffi = require('koffi')
  const user32 = koffi.load('user32.dll')
  const postMessage = user32.func('int PostMessageW(uintptr_t, uint32_t, uintptr_t, intptr_t)')
  const WM_CLOSE = 0x0010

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
          const { bounds, thumbSize } = await captureAndVerifyFrame(win.id, win.hwnd)
          await verifyFocusLossGuard(win.hwnd, bounds)

          let posBefore = io.pos()
          let performed = false
          let lastErr = null
          for (let attempt = 1; attempt <= 2; attempt++) {
            posBefore = io.pos()
            try {
              await perform(
                io,
                { id: win.hwnd, bounds, plan: { action: 'type', x: 500, y: 500, text: 'SkyDesk OK' } },
                new AbortController().signal
              )
              performed = true
              break
            } catch (err) {
              lastErr = err
              if (err?.message === 'User moved mouse' && attempt < 2) {
                await delay(300)
                continue
              }
              throw err
            }
          }
          assert(performed, lastErr?.message || 'Chrome perform failed')
          const posAfter = io.pos()
          assert.deepEqual(posAfter, posBefore, 'Cursor was not restored after Chrome type')
          await delay(200)
          await captureAndVerifyFrame(win.id, win.hwnd)

          results.push({
            name: 'disposable_chrome',
            status: 'PASS',
            detail: `hwnd=${win.hwnd} pid=${bounds.pid} frame=${thumbSize.width}x${thumbSize.height} cursorRestored=true focusGuard=true`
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
        if (chromeChildPid) killDisposablePid(chromeChildPid, preChrome.pids, new Set(['chrome']))
        await delay(300)
      }
    }

    // 3. Disposable Paint (mspaint.exe) verification
    const paintExe = findPaint()
    if (!paintExe) {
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

          let posBefore = io.pos()
          for (let attempt = 1; attempt <= 2; attempt++) {
            posBefore = io.pos()
            try {
              await perform(
                io,
                { id: win.hwnd, bounds, plan: { action: 'drag', x: 350, y: 450, toX: 550, toY: 550 } },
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
          const posAfter = io.pos()
          assert.deepEqual(posAfter, posBefore, 'Cursor was not restored after Paint drag')
          await delay(200)
          await captureAndVerifyFrame(win.id, win.hwnd)

          results.push({
            name: 'disposable_paint',
            status: 'PASS',
            detail: `hwnd=${win.hwnd} pid=${bounds.pid} frame=${thumbSize.width}x${thumbSize.height} cursorRestored=true focusGuard=true`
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
        if (paintStubPid) killDisposablePid(paintStubPid, prePaint.pids, new Set(['mspaint']))
        await delay(300)
      }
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

function runElectronStage(tempRoot) {
  const electronExe = require('electron')
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE

  return new Promise((resolve, reject) => {
    const child = spawn(electronExe, [__filename, '--electron-runner', '--temp-root', tempRoot], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    })

    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
    child.on('error', reject)
    child.on('close', code => {
      let parsed = null
      for (const line of stdout.split(/\r?\n/)) {
        if (line.startsWith(RESULT_PREFIX)) {
          try { parsed = JSON.parse(line.slice(RESULT_PREFIX.length)) } catch {}
        }
      }
      resolve({ code, stdout, stderr, results: parsed })
    })
  })
}

async function main() {
  if (process.argv.includes('--electron-runner')) {
    await runElectronRunner()
    return
  }

  const requireLive = process.argv.includes('--require-live')
  const tempRoot = fs.mkdtempSync(path.join(__dirname, '.tmp-verify-'))

  try {
    console.log('=== SkyDesk Live Gemini & Disposable Windows Verification ===')
    const nodeStage = await runNodeStage()
    console.log('')
    console.log(`Node Stage (GEMINI_API_KEY=${nodeStage.keyPresent ? 'set' : 'unset'}):`)
    for (const c of nodeStage.checks) {
      console.log(`  [${c.status}] ${c.name}: ${c.detail}`)
    }

    const electronStage = await runElectronStage(tempRoot)
    console.log('')
    console.log(`Electron Stage (exit=${electronStage.code}):`)
    if (Array.isArray(electronStage.results)) {
      for (const r of electronStage.results) {
        console.log(`  [${r.status}] ${r.name}: ${r.detail}`)
      }
    } else {
      console.log('  [FAIL] electron_runner: no structured result emitted')
      if (electronStage.stderr.trim()) console.error(electronStage.stderr.trim())
    }

    const nodeFailed = nodeStage.checks.some(c => c.status === 'FAIL')
    const nodeBlocked = nodeStage.checks.some(c => c.status === 'BLOCKED/UNVERIFIED')
    const electronFailed =
      electronStage.code !== 0 ||
      !Array.isArray(electronStage.results) ||
      electronStage.results.some(r => r.status === 'FAIL')

    console.log('')
    if (nodeFailed || electronFailed) {
      console.log('Overall Verification: FAIL')
      process.exitCode = 1
    } else if (nodeBlocked && requireLive) {
      console.log('Overall Verification: BLOCKED/UNVERIFIED (--require-live set -> exiting 1)')
      process.exitCode = 1
    } else if (nodeBlocked) {
      console.log('Overall Verification: PASS (disposable/multi-monitor) | BLOCKED/UNVERIFIED (live Gemini: GEMINI_API_KEY not set)')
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
