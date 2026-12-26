const fs = require('node:fs')
const path = require('node:path')
const { DEFAULT_WAKE_PHRASE, sanitizeWakePhrase } = require('./wake.cjs')
const {
  DEFAULT_SHORTCUT_SHOW,
  DEFAULT_SHORTCUT_STOP,
  validateAccelerator,
  validateShortcutPair
} = require('./shortcuts.cjs')

const SETTINGS_FILE_NAME = 'skydesk-settings.json'

const SETTINGS_DEFAULTS = Object.freeze({
  version: 1,
  stay: false,
  duplex: true,
  autoScreen: true,
  autoAct: true,
  automatic: false,
  conversation: false,
  web: false,
  wakeWordEnabled: true,
  wakePhrase: DEFAULT_WAKE_PHRASE,
  shortcutShow: DEFAULT_SHORTCUT_SHOW,
  shortcutStop: DEFAULT_SHORTCUT_STOP
})

const BOOLEAN_KEYS = [
  'stay',
  'duplex',
  'autoScreen',
  'autoAct',
  'automatic',
  'conversation',
  'web',
  'wakeWordEnabled'
]

function sanitizeSettings(raw) {
  const next = { ...SETTINGS_DEFAULTS }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return next
  }

  for (const k of BOOLEAN_KEYS) {
    if (typeof raw[k] === 'boolean') {
      next[k] = raw[k]
    }
  }

  if (typeof raw.wakePhrase === 'string') {
    const wakeCheck = sanitizeWakePhrase(raw.wakePhrase)
    if (wakeCheck.valid) {
      next.wakePhrase = wakeCheck.phrase
    }
  }

  const showCheck = typeof raw.shortcutShow === 'string'
    ? validateAccelerator(raw.shortcutShow)
    : { valid: false }
  const stopCheck = typeof raw.shortcutStop === 'string'
    ? validateAccelerator(raw.shortcutStop)
    : { valid: false }

  const candidateShow = showCheck.valid ? showCheck.accelerator : SETTINGS_DEFAULTS.shortcutShow
  const candidateStop = stopCheck.valid ? stopCheck.accelerator : SETTINGS_DEFAULTS.shortcutStop
  const pairCheck = validateShortcutPair(candidateShow, candidateStop)
  if (pairCheck.valid) {
    next.shortcutShow = pairCheck.show
    next.shortcutStop = pairCheck.stop
  } else {
    next.shortcutShow = SETTINGS_DEFAULTS.shortcutShow
    next.shortcutStop = SETTINGS_DEFAULTS.shortcutStop
  }

  next.version = 1
  return next
}

function isOptsLike(v) {
  if (typeof v === 'string') return true
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    return 'filePath' in v || 'userDataDir' in v || Object.keys(v).length === 0
  }
  return false
}

function resolveSettingsPath(opts = {}) {
  if (typeof opts === 'string' && opts.trim()) {
    return opts.toLowerCase().endsWith('.json')
      ? opts
      : path.join(opts, SETTINGS_FILE_NAME)
  }
  if (opts && typeof opts.filePath === 'string' && opts.filePath.trim()) {
    return opts.filePath
  }
  if (opts && typeof opts.userDataDir === 'string' && opts.userDataDir.trim()) {
    return path.join(opts.userDataDir, SETTINGS_FILE_NAME)
  }
  try {
    const electron = require('electron')
    const userData = electron?.app?.getPath?.('userData')
    if (userData) return path.join(userData, SETTINGS_FILE_NAME)
  } catch {}
  return ''
}

function getSettingsPath(opts = {}) {
  return resolveSettingsPath(opts)
}

function loadSettings(opts = {}) {
  const filePath = resolveSettingsPath(opts)
  if (!filePath) return { ...SETTINGS_DEFAULTS }
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    return sanitizeSettings(parsed)
  } catch {
    return { ...SETTINGS_DEFAULTS }
  }
}

function writeSettingsAtomic(filePath, sanitized) {
  if (!filePath) return sanitized
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpName = `.${SETTINGS_FILE_NAME}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  const tmpPath = path.join(dir, tmpName)
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(sanitized, null, 2)}\n`, 'utf8')
    fs.renameSync(tmpPath, filePath)
  } catch (err) {
    try { fs.rmSync(tmpPath, { force: true }) } catch {}
    throw err
  }
  return sanitized
}

function saveSettings(arg1, arg2) {
  const opts = isOptsLike(arg1) && arg2 !== undefined ? arg1 : (arg2 !== undefined && isOptsLike(arg2) ? arg2 : {})
  const data = opts === arg1 ? arg2 : arg1
  const filePath = resolveSettingsPath(opts)
  const existing = loadSettings(opts)
  const patch = data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  const sanitized = sanitizeSettings({ ...existing, ...patch })
  return writeSettingsAtomic(filePath, sanitized)
}

function updateSettings(arg1, arg2) {
  const opts = isOptsLike(arg1) && arg2 !== undefined ? arg1 : (arg2 !== undefined && isOptsLike(arg2) ? arg2 : {})
  const rawPatch = opts === arg1 ? arg2 : arg1
  const existing = loadSettings(opts)

  if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
    return { ok: false, error: 'Invalid settings update.', settings: existing }
  }

  const next = { ...existing }

  for (const k of BOOLEAN_KEYS) {
    if (rawPatch[k] !== undefined) {
      if (typeof rawPatch[k] !== 'boolean') {
        return { ok: false, error: `Invalid boolean for "${k}".`, settings: existing }
      }
      next[k] = rawPatch[k]
    }
  }

  if (rawPatch.wakePhrase !== undefined) {
    const wakeCheck = sanitizeWakePhrase(rawPatch.wakePhrase)
    if (!wakeCheck.valid) {
      return { ok: false, error: wakeCheck.error || 'Invalid wake phrase.', settings: existing }
    }
    next.wakePhrase = wakeCheck.phrase
  }

  if (rawPatch.shortcutShow !== undefined || rawPatch.shortcutStop !== undefined) {
    const candidateShow = rawPatch.shortcutShow !== undefined ? rawPatch.shortcutShow : next.shortcutShow
    const candidateStop = rawPatch.shortcutStop !== undefined ? rawPatch.shortcutStop : next.shortcutStop
    const pairCheck = validateShortcutPair(candidateShow, candidateStop)
    if (!pairCheck.valid) {
      return { ok: false, error: pairCheck.error, settings: existing }
    }
    next.shortcutShow = pairCheck.show
    next.shortcutStop = pairCheck.stop
  }

  const filePath = resolveSettingsPath(opts)
  const saved = writeSettingsAtomic(filePath, sanitizeSettings(next))
  return { ok: true, settings: saved, ...saved }
}

module.exports = {
  SETTINGS_FILE_NAME,
  SETTINGS_DEFAULTS,
  sanitizeSettings,
  resolveSettingsPath,
  getSettingsPath,
  loadSettings,
  saveSettings,
  updateSettings
}
