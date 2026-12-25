const { spawn } = require('node:child_process')
const { EventEmitter } = require('node:events')

const DEFAULT_WAKE_PHRASE = 'SkyDesk'
const DEFAULT_COOLDOWN_MS = 2500
const DEFAULT_RESUME_DELAY_MS = 400
const MIN_CONFIDENCE = 0.55

function sanitizeWakePhrase(raw) {
  if (typeof raw !== 'string') {
    return { valid: false, phrase: DEFAULT_WAKE_PHRASE, error: 'Wake phrase must be text.' }
  }
  if (/[\u0000-\u001F\u007F]/.test(raw)) {
    return { valid: false, phrase: DEFAULT_WAKE_PHRASE, error: 'Wake phrase contains invalid characters.' }
  }
  const phrase = raw.trim().replace(/\s+/g, ' ')
  if (phrase.length < 2 || phrase.length > 48) {
    return { valid: false, phrase: DEFAULT_WAKE_PHRASE, error: 'Wake phrase must be 2 to 48 characters.' }
  }
  if (!/[\p{L}\p{N}]/u.test(phrase)) {
    return { valid: false, phrase: DEFAULT_WAKE_PHRASE, error: 'Wake phrase must include a letter or number.' }
  }
  return { valid: true, phrase }
}

function normalizeForWakeMatch(raw) {
  if (typeof raw !== 'string') return ''
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

function splitCamelTokens(raw) {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchesWakePhrase(transcript, wakePhrase = DEFAULT_WAKE_PHRASE) {
  const normTranscript = normalizeForWakeMatch(transcript)
  const normPhrase = normalizeForWakeMatch(wakePhrase)
  if (!normTranscript || !normPhrase) return false

  const exactBoundary = new RegExp(`(?:^|\\s)${escapeRegExp(normPhrase)}(?:\\s|$)`, 'u')
  if (exactBoundary.test(normTranscript)) return true

  // Support single compound word split match (e.g. "SkyDesk" -> "sky desk") while preserving word order.
  if (!normPhrase.includes(' ')) {
    const camelSplit = splitCamelTokens(wakePhrase)
    if (camelSplit && camelSplit !== normPhrase) {
      const splitBoundary = new RegExp(`(?:^|\\s)${escapeRegExp(camelSplit)}(?:\\s|$)`, 'u')
      if (splitBoundary.test(normTranscript)) return true
    }
    const tokens = normTranscript.split(' ')
    for (let i = 0; i < tokens.length - 1; i++) {
      if (tokens[i].length >= 2 && tokens[i + 1].length >= 2 && tokens[i] + tokens[i + 1] === normPhrase) {
        return true
      }
    }
  }
  return false
}

function buildWakePhrases(phrase) {
  const variants = new Set([phrase])
  const camelSplit = splitCamelTokens(phrase)
  if (camelSplit && camelSplit !== phrase.toLowerCase()) {
    variants.add(camelSplit)
  }
  const expanded = []
  for (const base of variants) {
    expanded.push(base, `Hey ${base}`, `OK ${base}`, `Hi ${base}`)
  }
  return [...new Set(expanded)]
}

function buildPowerShellWakeScript(phrase, minConfidence = MIN_CONFIDENCE) {
  const cfg = {
    phrases: buildWakePhrases(phrase),
    minConfidence
  }
  const cfgB64 = Buffer.from(JSON.stringify(cfg), 'utf8').toString('base64')
  const ps = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
function Emit($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}
try {
  $cfgJson = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${cfgB64}'))
  $cfg = $cfgJson | ConvertFrom-Json
  Add-Type -AssemblyName System.Speech
  $recognizers = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
  if (-not $recognizers -or $recognizers.Count -eq 0) {
    Emit @{ type = 'status'; state = 'unavailable'; reason = 'No Windows speech recognizer is installed.' }
    exit 0
  }
  $selected = $recognizers | Where-Object { $_.Culture.Name -like 'en-*' } | Select-Object -First 1
  if (-not $selected) { $selected = $recognizers[0] }
  $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine($selected)
  $choices = New-Object System.Speech.Recognition.Choices
  foreach ($p in $cfg.phrases) {
    if ($p) { $choices.Add([string]$p) }
  }
  $gbExact = New-Object System.Speech.Recognition.GrammarBuilder($choices)
  $gbExact.Culture = $selected.Culture
  $gExact = New-Object System.Speech.Recognition.Grammar($gbExact)
  $gExact.Name = 'WakeExact'
  $engine.LoadGrammar($gExact)

  $gbPrefix = New-Object System.Speech.Recognition.GrammarBuilder($choices)
  $gbPrefix.Culture = $selected.Culture
  $gbPrefix.AppendDictation()
  $gPrefix = New-Object System.Speech.Recognition.Grammar($gbPrefix)
  $gPrefix.Name = 'WakePrefix'
  $engine.LoadGrammar($gPrefix)

  try {
    $engine.SetInputToDefaultAudioDevice()
  } catch {
    Emit @{ type = 'status'; state = 'unavailable'; reason = 'No default microphone input device available.' }
    $engine.Dispose()
    exit 0
  }

  $sub = Register-ObjectEvent -InputObject $engine -EventName SpeechRecognized -SourceIdentifier 'SkyDeskWakeHit'
  $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
  Emit @{ type = 'status'; state = 'listening' }

  $readTask = [Console]::In.ReadLineAsync()
  $running = $true
  while ($running) {
    if ($readTask.IsCompleted) {
      $line = $readTask.Result
      if ($null -eq $line) {
        $running = $false
        break
      }
      $cmd = $line.Trim().ToUpperInvariant()
      if ($cmd -eq 'STOP') {
        $running = $false
        break
      } elseif ($cmd -eq 'PAUSE') {
        try { $engine.RecognizeAsyncCancel() } catch {}
        Emit @{ type = 'status'; state = 'paused' }
      } elseif ($cmd -eq 'RESUME') {
        try {
          $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
          Emit @{ type = 'status'; state = 'listening' }
        } catch {
          Emit @{ type = 'status'; state = 'unavailable'; reason = $_.Exception.Message }
        }
      }
      $readTask = [Console]::In.ReadLineAsync()
    }
    $ev = Wait-Event -SourceIdentifier 'SkyDeskWakeHit' -Timeout 1
    if ($null -ne $ev) {
      try {
        $res = $ev.SourceEventArgs.Result
        if ($null -ne $res -and $res.Confidence -ge [double]$cfg.minConfidence) {
          Emit @{ type = 'speech'; transcript = [string]$res.Text; confidence = [double]$res.Confidence }
        }
      } finally {
        Remove-Event -EventIdentifier $ev.EventIdentifier -ErrorAction SilentlyContinue
      }
    }
  }
} catch {
  Emit @{ type = 'status'; state = 'unavailable'; reason = $_.Exception.Message }
} finally {
  try { Unregister-Event -SourceIdentifier 'SkyDeskWakeHit' -ErrorAction SilentlyContinue } catch {}
  if ($engine) {
    try { $engine.RecognizeAsyncCancel() } catch {}
    try { $engine.Dispose() } catch {}
  }
}
`
  return Buffer.from(ps, 'utf16le').toString('base64')
}

function createWakeListener({
  wakePhrase = DEFAULT_WAKE_PHRASE,
  enabled = true,
  onWake,
  onTrigger,
  onStatus,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  resumeDelayMs = DEFAULT_RESUME_DELAY_MS,
  spawnImpl = spawn,
  now = Date.now,
  platform = process.platform
} = {}) {
  const emitter = new EventEmitter()
  const wakeCallback = typeof onWake === 'function' ? onWake : onTrigger
  let phrase = sanitizeWakePhrase(wakePhrase).phrase
  let isEnabled = Boolean(enabled)
  let paused = false
  let stopped = false
  let state = isEnabled ? 'idle' : 'disabled'
  let child = null
  let childGen = 0
  let stdoutBuf = ''
  let resumeTimer = null
  let lastTriggerAt = 0
  let triggerInFlight = false

  function emitStatus(nextState, extra = {}) {
    state = nextState
    const payload = { state: nextState, phrase, enabled: isEnabled, ...extra }
    onStatus?.(payload)
    emitter.emit('status', payload)
  }

  function clearResumeTimer() {
    if (resumeTimer) {
      clearTimeout(resumeTimer)
      resumeTimer = null
    }
  }

  function stopChild() {
    childGen++
    const active = child
    child = null
    stdoutBuf = ''
    if (!active) return
    try {
      if (active.stdin && active.stdin.writable) {
        active.stdin.write('STOP\n')
        active.stdin.end()
      }
    } catch {}
    try {
      active.kill()
    } catch {}
  }

  function handleTranscript(transcript, confidence = 1) {
    if (stopped || !isEnabled || paused) {
      return { matched: false, triggered: false, phrase }
    }
    const matched = matchesWakePhrase(transcript, phrase)
    if (!matched) {
      return { matched: false, triggered: false, phrase }
    }
    const tsNow = now()
    if (triggerInFlight || (lastTriggerAt > 0 && tsNow - lastTriggerAt < cooldownMs)) {
      return { matched: true, triggered: false, phrase, cooledDown: true }
    }
    lastTriggerAt = tsNow
    triggerInFlight = true
    const payload = { phrase, transcript: String(transcript || ''), confidence }
    try {
      const res = wakeCallback?.(payload)
      if (typeof onTrigger === 'function' && onTrigger !== wakeCallback) {
        onTrigger(payload)
      }
      emitter.emit('wake', payload)
      if (res && typeof res.then === 'function') {
        res.catch(() => {}).finally(() => { triggerInFlight = false })
      } else {
        triggerInFlight = false
      }
    } catch {
      triggerInFlight = false
    }
    return { matched: true, triggered: true, ...payload }
  }

  function handleLine(line, gen) {
    if (gen !== childGen || !line.trim()) return
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (!msg || typeof msg !== 'object') return
    if (msg.type === 'status') {
      emitStatus(msg.state || 'idle', msg.reason ? { reason: String(msg.reason) } : {})
    } else if (msg.type === 'speech') {
      const conf = Number(msg.confidence)
      if (Number.isFinite(conf) && conf < MIN_CONFIDENCE) return
      handleTranscript(msg.transcript, Number.isFinite(conf) ? conf : 1)
    }
  }

  function start() {
    clearResumeTimer()
    if (stopped) return { ok: false, state: 'stopped' }
    if (!isEnabled) {
      stopChild()
      emitStatus('disabled')
      return { ok: true, state: 'disabled' }
    }
    if (paused) {
      emitStatus('paused')
      return { ok: true, state: 'paused' }
    }
    if (!spawnImpl || (platform !== 'win32' && spawnImpl === spawn)) {
      emitStatus('unavailable', { reason: 'Wake word requires Windows Speech Recognition.' })
      return { ok: false, state: 'unavailable' }
    }
    if (child) {
      return { ok: true, state }
    }
    const gen = ++childGen
    const encoded = buildPowerShellWakeScript(phrase, MIN_CONFIDENCE)
    emitStatus('starting')
    let proc
    try {
      proc = spawnImpl(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
      )
    } catch (err) {
      if (gen === childGen) {
        emitStatus('unavailable', { reason: err?.message || 'Could not start speech recognizer.' })
      }
      return { ok: false, state: 'unavailable' }
    }
    child = proc
    stdoutBuf = ''
    proc.stdout?.setEncoding?.('utf8')
    proc.stdout?.on('data', chunk => {
      if (gen !== childGen) return
      stdoutBuf += String(chunk)
      const lines = stdoutBuf.split(/\r?\n/)
      stdoutBuf = lines.pop() || ''
      for (const line of lines) handleLine(line, gen)
    })
    proc.stderr?.on('data', () => {})
    proc.on('error', err => {
      if (gen !== childGen) return
      child = null
      emitStatus('unavailable', { reason: err?.message || 'Wake listener process error.' })
    })
    proc.on('exit', () => {
      if (gen !== childGen) return
      child = null
      if (!stopped && isEnabled && state !== 'unavailable') {
        emitStatus('unavailable', { reason: 'Wake listener exited.' })
      }
    })
    return { ok: true, state }
  }

  function pause() {
    clearResumeTimer()
    paused = true
    if (child && child.stdin && child.stdin.writable) {
      try { child.stdin.write('PAUSE\n') } catch {}
    }
    if (isEnabled && !stopped) {
      emitStatus('paused')
    }
  }

  function resume() {
    if (stopped || !isEnabled) return
    paused = false
    clearResumeTimer()
    const doResume = () => {
      resumeTimer = null
      if (stopped || !isEnabled || paused) return
      if (child && child.stdin && child.stdin.writable) {
        try { child.stdin.write('RESUME\n') } catch {}
      } else {
        start()
      }
    }
    if (resumeDelayMs > 0) {
      resumeTimer = setTimeout(doResume, resumeDelayMs)
    } else {
      doResume()
    }
  }

  function setConfig({ enabled: nextEnabled, wakePhrase: nextWakePhrase } = {}) {
    let phraseChanged = false
    let enabledChanged = false
    if (nextWakePhrase !== undefined) {
      const sanitized = sanitizeWakePhrase(nextWakePhrase)
      if (!sanitized.valid) {
        return { ok: false, error: sanitized.error, phrase, enabled: isEnabled }
      }
      if (sanitized.phrase !== phrase) {
        phrase = sanitized.phrase
        phraseChanged = true
      }
    }
    if (nextEnabled !== undefined) {
      const b = Boolean(nextEnabled)
      if (b !== isEnabled) {
        isEnabled = b
        enabledChanged = true
      }
    }
    if (!isEnabled) {
      clearResumeTimer()
      stopChild()
      emitStatus('disabled')
    } else if (phraseChanged && child) {
      stopChild()
      if (!paused) start()
      else emitStatus('paused')
    } else if (enabledChanged && isEnabled) {
      if (!paused) start()
      else emitStatus('paused')
    }
    return { ok: true, phrase, enabled: isEnabled, state }
  }

  function stop() {
    stopped = true
    paused = false
    clearResumeTimer()
    stopChild()
    emitStatus('stopped')
  }

  function testTranscript(transcript) {
    return Boolean(handleTranscript(transcript, 1).triggered)
  }

  return {
    start,
    pause,
    resume,
    setConfig,
    stop,
    testTranscript,
    getState: () => ({ state, phrase, enabled: isEnabled, paused, stopped }),
    on: (...args) => emitter.on(...args),
    off: (...args) => emitter.off(...args)
  }
}

module.exports = {
  DEFAULT_WAKE_PHRASE,
  DEFAULT_COOLDOWN_MS,
  DEFAULT_RESUME_DELAY_MS,
  MIN_CONFIDENCE,
  sanitizeWakePhrase,
  matchesWakePhrase,
  createWakeListener
}
