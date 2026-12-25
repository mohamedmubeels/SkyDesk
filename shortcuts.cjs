const DEFAULT_SHORTCUT_SHOW = 'Control+Space'
const DEFAULT_SHORTCUT_STOP = 'Control+Shift+Space'

const MODIFIER_ORDER = ['Control', 'Alt', 'Shift', 'Super']
const MODIFIER_ALIASES = new Map([
  ['ctrl', 'Control'],
  ['control', 'Control'],
  ['cmdorctrl', 'Control'],
  ['commandorcontrol', 'Control'],
  ['alt', 'Alt'],
  ['option', 'Alt'],
  ['shift', 'Shift'],
  ['win', 'Super'],
  ['windows', 'Super'],
  ['meta', 'Super'],
  ['super', 'Super'],
  ['cmd', 'Super'],
  ['command', 'Super']
])

const KEY_ALIASES = new Map([
  ['enter', 'Enter'],
  ['return', 'Enter'],
  ['esc', 'Escape'],
  ['escape', 'Escape'],
  ['tab', 'Tab'],
  ['backspace', 'Backspace'],
  ['del', 'Delete'],
  ['delete', 'Delete'],
  ['ins', 'Insert'],
  ['insert', 'Insert'],
  ['space', 'Space'],
  ['spacebar', 'Space'],
  ['up', 'Up'],
  ['arrowup', 'Up'],
  ['down', 'Down'],
  ['arrowdown', 'Down'],
  ['left', 'Left'],
  ['arrowleft', 'Left'],
  ['right', 'Right'],
  ['arrowright', 'Right'],
  ['home', 'Home'],
  ['end', 'End'],
  ['pgup', 'PageUp'],
  ['pageup', 'PageUp'],
  ['pgdn', 'PageDown'],
  ['pagedown', 'PageDown'],
  ['prtsc', 'PrintScreen'],
  ['printsc', 'PrintScreen'],
  ['printscreen', 'PrintScreen'],
  ['pause', 'Pause'],
  ['capslock', 'CapsLock'],
  ['plus', 'Plus'],
  ['+', 'Plus'],
  ['=', 'Equal'],
  ['equal', 'Equal'],
  ['-', 'Minus'],
  ['minus', 'Minus'],
  ['[', '['],
  [']', ']'],
  ['\\', '\\'],
  [';', ';'],
  ["'", "'"],
  [',', ','],
  ['.', '.'],
  ['/', '/'],
  ['`', '`']
])

function splitChordTokens(raw) {
  let str = String(raw).trim()
  if (!str) return null
  let trailingPlus = false
  if (str === '+') {
    return ['+']
  }
  if (/\+\s*\+$/.test(str)) {
    trailingPlus = true
    str = str.replace(/\+\s*\+$/, '')
  }
  const parts = str.split('+').map(t => t.trim())
  if (parts.some(p => p.length === 0)) return null
  if (trailingPlus) parts.push('+')
  return parts
}

function normalizePrimaryKey(token) {
  const lower = token.toLowerCase()
  if (KEY_ALIASES.has(lower)) return KEY_ALIASES.get(lower)
  if (/^[a-z]$/i.test(token)) return token.toUpperCase()
  if (/^[0-9]$/.test(token)) return token
  const fnMatch = /^f([1-9]|1[0-9]|2[0-4])$/i.exec(token)
  if (fnMatch) return `F${fnMatch[1]}`
  return ''
}

function formatShortcutLabel(accel) {
  if (typeof accel !== 'string' || !accel.trim()) return ''
  return accel
    .split('+')
    .map(part => {
      const p = part.trim()
      if (p === 'Control') return 'Ctrl'
      if (p === 'Super') return 'Win'
      if (p === 'Plus') return '+'
      if (p === 'Equal') return '='
      if (p === 'Minus') return '-'
      return p
    })
    .join('+')
}

function validateAccelerator(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { valid: false, error: 'Shortcut is required.' }
  }
  if (/[\u0000-\u001F\u007F]/.test(raw)) {
    return { valid: false, error: 'Shortcut contains invalid characters.' }
  }
  const tokens = splitChordTokens(raw)
  if (!tokens || !tokens.length) {
    return { valid: false, error: 'Invalid shortcut syntax.' }
  }

  const mods = new Set()
  let primaryKey = ''
  for (const tok of tokens) {
    const mod = MODIFIER_ALIASES.get(tok.toLowerCase())
    if (mod) {
      if (mods.has(mod)) {
        return { valid: false, error: `Duplicate modifier "${mod}" in shortcut.` }
      }
      mods.add(mod)
      continue
    }
    const key = normalizePrimaryKey(tok)
    if (!key) {
      return { valid: false, error: `Unsupported key "${tok}" in shortcut.` }
    }
    if (primaryKey) {
      return { valid: false, error: 'Shortcut can only have one primary key.' }
    }
    primaryKey = key
  }

  if (!primaryKey) {
    return { valid: false, error: 'Shortcut must include a primary key (e.g. Control+Space).' }
  }

  const isFunctionKey = /^F(?:[1-9]|1[0-9]|2[0-4])$/.test(primaryKey)
  if (mods.size === 0 && !isFunctionKey) {
    return { valid: false, error: 'Shortcut must include a modifier key (Ctrl, Alt, Shift, Win) or function key.' }
  }

  const orderedMods = MODIFIER_ORDER.filter(m => mods.has(m))
  const accelerator = [...orderedMods, primaryKey].join('+')

  if (accelerator === 'Control+Alt+Delete') {
    return { valid: false, error: 'Control+Alt+Delete is reserved by Windows.' }
  }

  return {
    valid: true,
    accelerator,
    label: formatShortcutLabel(accelerator),
    modifiers: orderedMods,
    key: primaryKey
  }
}

function validateShortcutPair(showRaw, stopRaw) {
  const showRes = validateAccelerator(showRaw)
  if (!showRes.valid) {
    return { valid: false, error: `Open shortcut invalid: ${showRes.error}` }
  }
  const stopRes = validateAccelerator(stopRaw)
  if (!stopRes.valid) {
    return { valid: false, error: `Stop shortcut invalid: ${stopRes.error}` }
  }
  if (showRes.accelerator === stopRes.accelerator) {
    return { valid: false, error: 'Open and Stop shortcuts must be different.' }
  }
  return {
    valid: true,
    show: showRes.accelerator,
    stop: stopRes.accelerator,
    showKey: showRes.label,
    stopKey: stopRes.label
  }
}

class ShortcutManager {
  constructor({ globalShortcut, loadSettings, saveSettings, userDataDir, filePath, onShow, onStop } = {}) {
    if (!globalShortcut || typeof globalShortcut.register !== 'function' || typeof globalShortcut.unregister !== 'function') {
      throw new Error('ShortcutManager requires a globalShortcut implementation.')
    }
    this.globalShortcut = globalShortcut
    const settingsOpts = filePath ? { filePath } : userDataDir ? { userDataDir } : undefined
    this.loadSettings = typeof loadSettings === 'function'
      ? loadSettings
      : () => require('./settings.cjs').loadSettings(settingsOpts)
    this.saveSettings = typeof saveSettings === 'function'
      ? saveSettings
      : patch => require('./settings.cjs').saveSettings(settingsOpts || {}, patch)
    this.onShow = typeof onShow === 'function' ? onShow : () => {}
    this.onStop = typeof onStop === 'function' ? onStop : () => {}

    const loaded = this.loadSettings() || {}
    const pair = validateShortcutPair(
      loaded.shortcutShow || DEFAULT_SHORTCUT_SHOW,
      loaded.shortcutStop || DEFAULT_SHORTCUT_STOP
    )
    this.showAccelerator = pair.valid ? pair.show : DEFAULT_SHORTCUT_SHOW
    this.stopAccelerator = pair.valid ? pair.stop : DEFAULT_SHORTCUT_STOP
    this.showRegistered = false
    this.stopRegistered = false
  }

  _tryRegister(accelerator, callback) {
    try {
      const ok = Boolean(this.globalShortcut.register(accelerator, callback))
      return { ok, error: ok ? '' : `Shortcut "${formatShortcutLabel(accelerator)}" is unavailable or in use by another app.` }
    } catch (err) {
      return { ok: false, error: err?.message || `Failed to register "${formatShortcutLabel(accelerator)}".` }
    }
  }

  _tryUnregister(accelerator) {
    try {
      this.globalShortcut.unregister(accelerator)
    } catch {}
  }

  init() {
    this.showRegistered = this._tryRegister(this.showAccelerator, this.onShow).ok
    this.stopRegistered = this._tryRegister(this.stopAccelerator, this.onStop).ok
    return this.getState()
  }

  apply({ show, stop } = {}) {
    const pair = validateShortcutPair(show, stop)
    if (!pair.valid) {
      return { ok: false, error: pair.error, ...this.getState() }
    }

    const prevShow = this.showAccelerator
    const prevStop = this.stopAccelerator
    const prevShowReg = this.showRegistered
    const prevStopReg = this.stopRegistered

    const needShowRegister = pair.show !== prevShow || !prevShowReg
    const needStopRegister = pair.stop !== prevStop || !prevStopReg

    if (!needShowRegister && !needStopRegister) {
      return { ok: true, ...this.getState() }
    }

    // Unregister all changing active bindings first so swapping show <-> stop never self-collides.
    if (prevShowReg && pair.show !== prevShow) {
      this._tryUnregister(prevShow)
    }
    if (prevStopReg && pair.stop !== prevStop) {
      this._tryUnregister(prevStop)
    }

    const newlyRegistered = []
    let failError = ''

    if (needShowRegister) {
      const res = this._tryRegister(pair.show, this.onShow)
      if (res.ok) {
        newlyRegistered.push(pair.show)
      } else {
        failError = res.error
      }
    }

    if (!failError && needStopRegister) {
      const res = this._tryRegister(pair.stop, this.onStop)
      if (res.ok) {
        newlyRegistered.push(pair.stop)
      } else {
        failError = res.error
      }
    }

    if (failError) {
      for (const acc of newlyRegistered) {
        this._tryUnregister(acc)
      }
      this.showAccelerator = prevShow
      this.stopAccelerator = prevStop
      this.showRegistered = prevShowReg
        ? (pair.show !== prevShow ? this._tryRegister(prevShow, this.onShow).ok : true)
        : false
      this.stopRegistered = prevStopReg
        ? (pair.stop !== prevStop ? this._tryRegister(prevStop, this.onStop).ok : true)
        : false

      return {
        ok: false,
        error: failError,
        reverted: true,
        revertedShortcuts: {
          show: this.showAccelerator,
          stop: this.stopAccelerator,
          showKey: formatShortcutLabel(this.showAccelerator),
          stopKey: formatShortcutLabel(this.stopAccelerator)
        },
        ...this.getState()
      }
    }

    this.showAccelerator = pair.show
    this.stopAccelerator = pair.stop
    this.showRegistered = true
    this.stopRegistered = true

    this.saveSettings({
      shortcutShow: this.showAccelerator,
      shortcutStop: this.stopAccelerator
    })

    return { ok: true, ...this.getState() }
  }

  reset() {
    return this.apply({
      show: DEFAULT_SHORTCUT_SHOW,
      stop: DEFAULT_SHORTCUT_STOP
    })
  }

  unregisterAll() {
    if (this.showRegistered) {
      this._tryUnregister(this.showAccelerator)
      this.showRegistered = false
    }
    if (this.stopRegistered) {
      this._tryUnregister(this.stopAccelerator)
      this.stopRegistered = false
    }
    if (typeof this.globalShortcut.unregisterAll === 'function') {
      try { this.globalShortcut.unregisterAll() } catch {}
    }
  }

  getState() {
    return {
      show: this.showRegistered,
      stop: this.stopRegistered,
      showRegistered: this.showRegistered,
      stopRegistered: this.stopRegistered,
      showAccelerator: this.showAccelerator,
      stopAccelerator: this.stopAccelerator,
      showKey: formatShortcutLabel(this.showAccelerator),
      stopKey: formatShortcutLabel(this.stopAccelerator)
    }
  }

  getBlockedAccelerators() {
    return this.stopAccelerator ? [this.stopAccelerator] : []
  }
}

function createShortcutManager(opts) {
  return new ShortcutManager(opts)
}

module.exports = {
  DEFAULT_SHORTCUT_SHOW,
  DEFAULT_SHORTCUT_STOP,
  validateAccelerator,
  formatShortcutLabel,
  formatAcceleratorLabel: formatShortcutLabel,
  validateShortcutPair,
  ShortcutManager,
  createShortcutManager
}
