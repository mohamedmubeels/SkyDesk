const { setTimeout: delay } = require('node:timers/promises')

const MAX_VERIFY_ATTEMPTS = 3

function safeResizeBitmap(img, width = 96, height = 60) {
  if (!img || typeof img.isEmpty === 'function' && img.isEmpty()) return null
  if (typeof img.resize === 'function') {
    const small = img.resize({ width, height, quality: 'fast' })
    const sz = small.getSize()
    const bmp = small.toBitmap()
    if (!sz.width || !sz.height || !bmp?.length) return null
    return { width: sz.width, height: sz.height, bitmap: bmp }
  }
  const sz = typeof img.getSize === 'function' ? img.getSize() : null
  const bmp = typeof img.toBitmap === 'function' ? img.toBitmap() : null
  if (!sz?.width || !sz?.height || !bmp?.length) return null
  return { width: sz.width, height: sz.height, bitmap: bmp }
}

function computeFrameDiff(beforeSnap, afterSnap, normPoint = null, radiusNorm = 140) {
  if (!beforeSnap || !afterSnap) {
    return { valid: false, overallPct: 0, regionPct: 0 }
  }
  if (
    beforeSnap.width !== afterSnap.width ||
    beforeSnap.height !== afterSnap.height ||
    beforeSnap.bitmap.length !== afterSnap.bitmap.length
  ) {
    return { valid: false, overallPct: 0, regionPct: 0 }
  }
  const { width, height } = beforeSnap
  const a = beforeSnap.bitmap
  const b = afterSnap.bitmap
  if (!width || !height || a.length !== width * height * 4 || b.length !== a.length) return {valid:false,overallPct:0,regionPct:0}
  const totalPixels = width * height
  const hasRegion = Boolean(
    normPoint &&
    Number.isFinite(normPoint.x) &&
    Number.isFinite(normPoint.y)
  )
  const cx = hasRegion ? (normPoint.x / 999) * (width - 1) : 0
  const cy = hasRegion ? (normPoint.y / 999) * (height - 1) : 0
  const rx = hasRegion ? Math.max(6, (radiusNorm / 999) * width) : 0
  const ry = hasRegion ? Math.max(6, (radiusNorm / 999) * height) : 0

  let overallChanged = 0
  let regionTotal = 0
  let regionChanged = 0

  for (let i = 0, p = 0; i + 2 < a.length; i += 4, p++) {
    const delta = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])
    const changed = delta >= 28
    if (changed) overallChanged++
    if (hasRegion) {
      const px = p % width
      const py = Math.floor(p / width)
      if (Math.abs(px - cx) <= rx && Math.abs(py - cy) <= ry) {
        regionTotal++
        if (changed) regionChanged++
      }
    }
  }

  const overallPct = Number(((overallChanged / totalPixels) * 100).toFixed(2))
  const regionPct = hasRegion && regionTotal > 0
    ? Number(((regionChanged / regionTotal) * 100).toFixed(2))
    : overallPct
  return { valid: true, overallPct, regionPct }
}

function sameBounds(a, b) {
  if (!a || !b) return Boolean(a) === Boolean(b)
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

const TITLE_FILLER_WORDS = new Set([
  'the', 'and', 'open', 'app', 'exe', 'com', 'www', 'https', 'http',
  'profile', 'window', 'page', 'tab', 'site', 'home', 'new', 'browser'
])

function titleMatchesQuery(title, expected) {
  if (!title || !expected) return false
  const haystack = String(title).toLowerCase()
  const raw = String(expected).trim().toLowerCase()
  if (!raw) return false
  if (haystack===raw) return true
  const titleTokens=new Set(haystack.split(/[^\p{L}\p{N}]+/u).filter(Boolean))
  const rawTokens = raw
    .split(/[^\p{L}\p{N}]+/u)
    .map(t => t.trim())
    .filter(t => t.length >= 3)
  const tokens = rawTokens.filter(t => !TITLE_FILLER_WORDS.has(t))
  const effective = tokens.length > 0 ? tokens : rawTokens
  if (!effective.length) return false
  return effective.every(tok => titleTokens.has(tok))
}

function evaluateActionVerification({ action, before, after, normPoint = null, expectedTitle = '', activeOnly = false }) {
  const diff = computeFrameDiff(before?.frame, after?.frame, normPoint)
  const activeChanged = Boolean(before?.activeHwnd !== after?.activeHwnd)
  const titleChanged = String(before?.activeTitle || '') !== String(after?.activeTitle || '')
  const boundsChanged = !sameBounds(before?.targetBounds, after?.targetBounds)
  const beforeSet = new Set((before?.windowTitles || []).map(t => String(t).toLowerCase()))
  const newWindows = (after?.windowTitles || []).filter(t => !beforeSet.has(String(t).toLowerCase()))

  if (expectedTitle) {
    const matchedActive = titleMatchesQuery(after?.activeTitle, expectedTitle)
    const matchedList = (after?.windowTitles || []).some(t => titleMatchesQuery(t, expectedTitle))
    if (matchedActive || (!activeOnly && matchedList)) {
      return {
        verified: true,
        reason: matchedActive
          ? `Active window matches "${expectedTitle}" (${after.activeTitle}).`
          : `Window matching "${expectedTitle}" is open.`,
        activeTitle: after?.activeTitle || '',
        newWindows,
        overallPct: diff.overallPct,
        regionPct: diff.regionPct
      }
    }
    return {
      verified: false,
      reason: `No window matching "${expectedTitle}" detected yet.`,
      activeTitle: after?.activeTitle || '',
      newWindows,
      overallPct: diff.overallPct,
      regionPct: diff.regionPct
    }
  }

  if (action === 'scroll') {
    if (diff.valid && (diff.regionPct >= 0.45 || diff.overallPct >= 0.6)) {
      return {
        verified: false,
          observed: true,
        reason: `Screen scrolled (region ${diff.regionPct}%, screen ${diff.overallPct}%).`,
        activeTitle: after?.activeTitle || '',
        newWindows,
        overallPct: diff.overallPct,
        regionPct: diff.regionPct
      }
    }
    return {
      verified: false,
      reason: diff.valid
        ? `No visible scroll change detected (region ${diff.regionPct}%, screen ${diff.overallPct}%).`
        : 'Unable to compare before/after frames for scroll.',
      activeTitle: after?.activeTitle || '',
      newWindows,
      overallPct: diff.overallPct,
      regionPct: diff.regionPct
    }
  }

  if (titleChanged || boundsChanged || newWindows.length > 0) {
    const why = newWindows.length > 0
      ? `Opened "${newWindows[0]}".`
      : boundsChanged
        ? 'Target window moved, resized, or minimized.'
        : `Window changed to "${after?.activeTitle || 'new view'}".`
    return {
      verified: false,
          observed: true,
      screenShifted: true,
      reason: why,
      activeTitle: after?.activeTitle || '',
      newWindows,
      overallPct: diff.overallPct,
      regionPct: diff.regionPct
    }
  }

  // Only key actions (e.g. Alt+Tab, Win+D) should treat pure focus change without title/bounds/pixel change as verified.
  if (action === 'key' && activeChanged) {
    return {
      verified: false,
          observed: true,
      screenShifted: true,
      reason: 'Foreground window changed.',
      activeTitle: after?.activeTitle || '',
      newWindows,
      overallPct: diff.overallPct,
      regionPct: diff.regionPct
    }
  }

  const isClickAction = action === 'click' || action === 'double_click' || action === 'right_click'
  if (diff.valid) {
    if (isClickAction) {
      if (diff.regionPct >= 0.6) {
        return {
          verified: false,
          observed: true,
          screenShifted: false,
          reason: `Target area updated (region ${diff.regionPct}%, screen ${diff.overallPct}%).`,
          activeTitle: after?.activeTitle || '',
          newWindows,
          overallPct: diff.overallPct,
          regionPct: diff.regionPct
        }
      }
      if (diff.overallPct >= 3.0) {
        return {
          verified: false,
          observed: true,
          screenShifted: true,
          reason: `View updated (screen ${diff.overallPct}%, region ${diff.regionPct}%).`,
          activeTitle: after?.activeTitle || '',
          newWindows,
          overallPct: diff.overallPct,
          regionPct: diff.regionPct
        }
      }
    } else if (diff.regionPct >= 0.45 || diff.overallPct >= 0.8) {
      return {
        verified: false,
          observed: true,
        screenShifted: diff.overallPct >= 1.5,
        reason: `Screen updated (region ${diff.regionPct}%, screen ${diff.overallPct}%).`,
        activeTitle: after?.activeTitle || '',
        newWindows,
        overallPct: diff.overallPct,
        regionPct: diff.regionPct
      }
    }
  }

  return {
    verified: false,
    screenShifted: Boolean(activeChanged && diff.overallPct >= 1.5),
    reason: diff.valid
      ? `No change at target (region ${diff.regionPct}%, screen ${diff.overallPct}%).`
      : 'No state change detected.',
    activeTitle: after?.activeTitle || '',
    newWindows,
    overallPct: diff.overallPct,
    regionPct: diff.regionPct
  }
}

async function runWithVerificationLoop({
  execute,
  captureState,
  evaluate,
  onStatus = null,
  signal,
  maxAttempts = MAX_VERIFY_ATTEMPTS,
  settleMs = 180,
  retryBackoffMs = 110,
  delayFn = delay,
  shouldRetry = null,
  observationPolls = 1,
  preferSemantic = false
}) {
  const limit = Math.max(1, Math.min(5, Math.floor(maxAttempts) || 1))
  signal?.throwIfAborted()
  let attempted = 0
  let lastVerdict = { verified: false, reason: 'Verification did not run.' }

  for (let attempt = 1; attempt <= limit; attempt++) {
    signal?.throwIfAborted()
    if (attempt > 1) {
      onStatus?.({ state: 'retrying', attempt, maxAttempts: limit, reason: lastVerdict.reason })
    }
    const before = captureState ? await captureState() : null
    signal?.throwIfAborted()
    attempted = attempt
    await execute(attempt)
    if (settleMs > 0) {
      await delayFn(settleMs, null, { signal })
    }
    signal?.throwIfAborted()
    let observedVerdict=null
    for(let poll=0;poll<Math.max(1,Math.min(5,observationPolls));poll++){
      signal?.throwIfAborted()
      const after = captureState ? await captureState() : null
      signal?.throwIfAborted()
      lastVerdict = evaluate(before, after, attempt)
      if(lastVerdict.observed)observedVerdict=lastVerdict
      if(lastVerdict.verified||(!preferSemantic&&lastVerdict.observed))break
      if(poll+1<observationPolls)await delayFn(250,null,{signal})
    }
    if(!lastVerdict.verified&&observedVerdict)lastVerdict=observedVerdict
    if (lastVerdict.verified) {
      onStatus?.({ state: 'verified', attempt, maxAttempts: limit, reason: lastVerdict.reason })
      return { ...lastVerdict, attempts: attempt, maxAttempts: limit }
    }
    if (lastVerdict.observed || (shouldRetry && !shouldRetry(lastVerdict, attempt))) {
      break
    }
    if (attempt < limit && retryBackoffMs > 0) {
      await delayFn(retryBackoffMs, null, { signal })
    }
  }

  onStatus?.({ state: lastVerdict.observed?'observed':'unverified', attempt: attempted, maxAttempts: limit, reason: lastVerdict.reason })
  return { ...lastVerdict, attempts: attempted, maxAttempts: limit }
}

module.exports = {
  MAX_VERIFY_ATTEMPTS,
  safeResizeBitmap,
  computeFrameDiff,
  titleMatchesQuery,
  evaluateActionVerification,
  runWithVerificationLoop
}
