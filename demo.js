(function () {
  'use strict';

  const stage = document.getElementById('stage-canvas');
  const form = document.getElementById('command-form');
  const input = document.getElementById('command-input');
  const orbBtn = document.getElementById('orb-toggle');
  const historyBtn = document.getElementById('history-toggle');
  const historyPanel = document.getElementById('history-panel');
  const historyList = document.getElementById('history-list');
  const historyClear = document.getElementById('history-clear');
  const voiceBtn = document.getElementById('voice-btn');
  const actionBtn = document.getElementById('action-btn');
  const stopControl = document.getElementById('stop-control');
  const heroStart = document.getElementById('hero-start');
  const standaloneCursorBtn = document.getElementById('standalone-cursor-btn');
  const captionStrip = document.getElementById('caption-strip');
  const badgeIcon = document.getElementById('badge-icon');
  const badgeText = document.getElementById('badge-text');
  const captionText = document.getElementById('caption-text');
  const errorRetryBtn = document.getElementById('error-retry-btn');
  const simSharing = document.getElementById('sim-sharing');
  const simReview = document.getElementById('sim-review');
  const reviewProposal = document.getElementById('review-proposal');
  const reviewDetail = document.getElementById('review-detail');
  const reviewCancel = document.getElementById('review-cancel');
  const reviewApply = document.getElementById('review-apply');
  const simSheetCell = document.getElementById('sim-sheet-cell');
  const pointer = document.getElementById('sim-pointer');
  const chips = Array.from(document.querySelectorAll('.chip[data-scenario]'));
  const tryButtons = Array.from(document.querySelectorAll('[data-try-scenario]'));
  const targetCards = {
    chrome: document.getElementById('target-chrome'),
    notes: document.getElementById('target-notes'),
    sheets: document.getElementById('target-sheets'),
    paint: document.getElementById('target-paint')
  };

  const reduceMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const POINTER_HOTSPOT_X = 3;
  const POINTER_HOTSPOT_Y = 3;
  const MAX_HISTORY = 10;
  const REVIEW_EXPIRY_MS = 20000;

  let runToken = 0;
  let running = false;
  let timers = [];
  let reviewTimer = null;
  let pendingReview = null;
  let activeAnim = null;
  let currentTarget = 'paint';
  const sessionLog = [];

  const BADGES = {
    idle: ['●', 'Ready'],
    compact: ['○', 'Compact'],
    listening: ['◉', 'Listening (sim)'],
    instruction: ['»', 'Instruction (sim)'],
    working: ['◌', 'Working (sim)'],
    pointing: ['↗', 'Pointing (sim)'],
    review: ['!', 'Review (sim)'],
    done: ['✓', 'Done (sim)'],
    stopped: ['■', 'Stopped'],
    error: ['⚠', 'Error (sim)']
  };

  const SCENARIOS = {
    voice: {
      label: 'Voice + pointer tour',
      steps: [
        { state: 'listening', delay: 1100, text: 'Recording simulated voice turn (up to 20s max)…' },
        { state: 'instruction', delay: 900, text: 'You (simulated): "Show my release notes, Sheets, and Paint."' },
        { state: 'working', delay: 900, text: 'SkyDesk (sim): Planning pointer tour across workspace cards…' },
        { state: 'pointing', target: 'notes', delay: 1600, text: 'SkyDesk: Pointing to Notes — checking release checklist items.' },
        { state: 'pointing', target: 'sheets', delay: 1600, text: 'SkyDesk: Moving to Google Sheets sample metrics table.' },
        { state: 'pointing', target: 'paint', delay: 1600, text: 'SkyDesk: Pointing to Paint annotation canvas. Tour complete.' }
      ],
      summary: 'Voice tour: Notes -> Sheets -> Paint (simulated)'
    },
    review: {
      label: 'Action preview',
      steps: [
        { state: 'listening', delay: 900, text: 'Recording simulated voice command…' },
        {
          state: 'instruction',
          delay: 900,
          sharing: 'Sharing · Google Sheets (sim)',
          text: 'You (simulated): "Update the preview status cell in Google Sheets to Verified."'
        },
        {
          state: 'working',
          delay: 900,
          sharing: 'Sharing · Google Sheets (sim)',
          text: 'SkyDesk (sim): Inspecting selected window snapshot and preparing preview…'
        },
        {
          state: 'pointing',
          target: 'sheets',
          delay: 1100,
          sharing: 'Sharing · Google Sheets (sim)',
          text: 'SkyDesk: Highlighting target cell in Google Sheets.'
        },
        {
          state: 'review',
          target: 'sheets',
          delay: 0,
          sharing: 'Sharing · Google Sheets (sim)',
          waitForReview: true,
          proposal: 'TYPE · Google Sheets',
          detail: 'Simulated preview: click Preview cell and insert "Verified". Expires in 20s.',
          text: 'Review required: confirm Apply once or Cancel (20s simulated expiry).'
        }
      ],
      followUpSteps: [
        {
          state: 'working',
          delay: 800,
          sharing: 'Sharing · Google Sheets (sim)',
          text: 'Checking window bounds, focus, and pixel stability (sim)…'
        },
        {
          state: 'pointing',
          target: 'sheets',
          delay: 1200,
          sharing: 'Sharing · Google Sheets (sim)',
          sheetValue: 'Verified',
          text: 'SkyDesk: Simulated "Verified" entry applied once to Google Sheets.'
        }
      ],
      summary: 'Action preview: TYPE · Google Sheets -> applied once (sim)'
    },
    chrome: {
      label: 'Open Chrome',
      steps: [
        { state: 'listening', delay: 800, text: 'Listening for allowlisted app command (sim)…' },
        { state: 'instruction', delay: 800, text: 'Command (simulated): "open Chrome"' },
        { state: 'working', delay: 800, text: 'SkyDesk (sim): Resolving allowlisted Chrome target…' },
        { state: 'pointing', target: 'chrome', delay: 1600, text: 'SkyDesk: Highlighting mock Chrome tab (no external browser opened).' }
      ],
      summary: 'open Chrome -> highlighted mock Chrome card'
    },
    paint: {
      label: 'Open Paint',
      steps: [
        { state: 'listening', delay: 800, text: 'Listening for allowlisted app command (sim)…' },
        { state: 'instruction', delay: 800, text: 'Command (simulated): "open Paint"' },
        { state: 'working', delay: 800, text: 'SkyDesk (sim): Resolving allowlisted Paint target…' },
        { state: 'pointing', target: 'paint', delay: 1600, text: 'SkyDesk: Highlighting mock Paint canvas (no real app launched on web).' }
      ],
      summary: 'open Paint -> highlighted mock Paint card'
    },
    sheets: {
      label: 'Open Sheets',
      steps: [
        { state: 'listening', delay: 800, text: 'Listening for allowlisted app command (sim)…' },
        {
          state: 'instruction',
          delay: 800,
          sharing: 'Sharing · Google Sheets (sim)',
          text: 'Command (simulated): "open Google Sheets"'
        },
        {
          state: 'working',
          delay: 800,
          sharing: 'Sharing · Google Sheets (sim)',
          text: 'SkyDesk (sim): Preparing Google Sheets preview card…'
        },
        {
          state: 'pointing',
          target: 'sheets',
          delay: 1600,
          sharing: 'Sharing · Google Sheets (sim)',
          text: 'SkyDesk: Highlighting Sheets preview card (no external tab opened).'
        }
      ],
      summary: 'open Google Sheets -> highlighted mock Sheets card'
    },
    cursor: {
      label: 'Demo cursor',
      steps: [
        { state: 'pointing', target: 'notes', delay: 1400, text: 'Demo cursor: step 1 of 4 — Notes (real mouse stays free).' },
        { state: 'pointing', target: 'sheets', delay: 1400, text: 'Demo cursor: step 2 of 4 — Google Sheets.' },
        { state: 'pointing', target: 'paint', delay: 1400, text: 'Demo cursor: step 3 of 4 — Paint.' },
        { state: 'pointing', target: 'chrome', delay: 1400, text: 'Demo cursor: step 4 of 4 — Chrome.' }
      ],
      summary: 'demo cursor -> walked 4 simulated cards'
    },
    error: {
      label: 'Error & recovery',
      steps: [
        { state: 'listening', delay: 800, text: 'Recording simulated request…' },
        { state: 'instruction', delay: 800, text: 'You (simulated): "Simulate a missing API key or changed window error."' },
        { state: 'working', delay: 900, text: 'SkyDesk (sim): Checking request preconditions…' },
        {
          state: 'error',
          delay: 0,
          isError: true,
          text: 'Simulated error: No session key or target window changed. Press Reset & retry, Stop, or start a new command.'
        }
      ]
    }
  };

  function setStatus(state, message) {
    const [icon, label] = BADGES[state] || BADGES.idle;
    captionStrip.dataset.state = state;
    badgeIcon.textContent = icon;
    badgeText.textContent = label;
    captionText.textContent = message;
  }

  function clearTimers() {
    for (const id of timers) window.clearTimeout(id);
    timers = [];
    if (reviewTimer !== null) {
      window.clearTimeout(reviewTimer);
      reviewTimer = null;
    }
  }

  function clearTargets() {
    Object.values(targetCards).forEach((card) => {
      if (card) card.classList.remove('is-targeted');
    });
  }

  function setSharing(label) {
    if (!label) {
      simSharing.hidden = true;
      simSharing.textContent = '';
      return;
    }
    simSharing.textContent = label;
    simSharing.hidden = false;
  }

  function setReviewOpen(open, restoreFocus, proposal, detail) {
    if (open) {
      reviewProposal.textContent = proposal || 'ACTION · Window (sim)';
      reviewDetail.textContent = detail || '';
      simReview.hidden = false;
      return;
    }
    const focusInsideReview = simReview.contains(document.activeElement);
    simReview.hidden = true;
    pendingReview = null;
    if (restoreFocus && focusInsideReview) {
      const targetFocus = form.classList.contains('is-compact') ? orbBtn : input;
      targetFocus.focus();
    }
  }

  function cancelPointerAnimation() {
    if (activeAnim) {
      activeAnim.cancel();
      activeAnim = null;
    }
    if (typeof pointer.getAnimations === 'function') {
      pointer.getAnimations().forEach((anim) => anim.cancel());
    }
  }

  function pointToPoint(targetKey) {
    const stageRect = stage.getBoundingClientRect();
    const card = targetCards[targetKey] || targetCards.paint;
    const rect = card.getBoundingClientRect();
    return {
      x: Math.round(rect.left - stageRect.left + rect.width * 0.62 - POINTER_HOTSPOT_X),
      y: Math.round(rect.top - stageRect.top + rect.height * 0.52 - POINTER_HOTSPOT_Y)
    };
  }

  function placePointerAt(targetKey, animate) {
    currentTarget = targetKey;
    const dest = pointToPoint(targetKey);
    const destTransform = `translate3d(${dest.x}px, ${dest.y}px, 0)`;

    cancelPointerAnimation();

    if (!animate || reduceMotionQuery.matches || typeof pointer.animate !== 'function') {
      pointer.style.transform = destTransform;
      return;
    }

    const fromTransform = getComputedStyle(pointer).transform;
    const startTransform = fromTransform && fromTransform !== 'none'
      ? fromTransform
      : destTransform;

    const animToken = runToken;
    activeAnim = pointer.animate(
      [{ transform: startTransform }, { transform: destTransform }],
      { duration: 720, easing: 'cubic-bezier(.25, .1, .2, 1)', fill: 'forwards' }
    );
    activeAnim.onfinish = () => {
      if (animToken !== runToken) return;
      pointer.style.transform = destTransform;
      activeAnim = null;
    };
  }

  function updateRunningUI(isActive, mode) {
    running = isActive;
    const isListening = isActive && mode === 'listening';
    const isWorking = isActive && mode === 'working';

    form.classList.toggle('is-working', isWorking);

    voiceBtn.setAttribute('aria-pressed', String(isListening));
    voiceBtn.setAttribute(
      'aria-label',
      isListening ? 'Stop simulated voice' : 'Start simulated voice'
    );

    actionBtn.classList.toggle('is-running', isActive);
    actionBtn.setAttribute(
      'aria-label',
      isActive ? 'Stop simulation' : 'Send simulated command'
    );
    actionBtn.setAttribute('title', isActive ? 'Stop' : 'Send');

    stopControl.setAttribute('aria-disabled', String(!isActive && mode !== 'error'));
  }

  function renderHistory() {
    historyList.replaceChildren();
    if (sessionLog.length === 0) {
      const li = document.createElement('li');
      li.className = 'history-empty';
      li.textContent = 'No simulated turns yet.';
      historyList.appendChild(li);
      return;
    }
    for (const entry of sessionLog) {
      const li = document.createElement('li');
      li.textContent = entry;
      historyList.appendChild(li);
    }
  }

  function pushHistory(entry) {
    sessionLog.unshift(entry);
    sessionLog.length = Math.min(MAX_HISTORY, sessionLog.length);
    renderHistory();
  }

  function setHistoryOpen(open) {
    historyPanel.hidden = !open;
    historyBtn.setAttribute('aria-expanded', String(open));
    historyBtn.setAttribute(
      'aria-label',
      open ? 'Hide simulated history' : 'Show simulated history'
    );
  }

  function teardownRunState(restoreReviewFocus) {
    runToken += 1;
    clearTimers();
    cancelPointerAnimation();
    clearTargets();
    form.classList.remove('is-working');
    setReviewOpen(false, Boolean(restoreReviewFocus));
    setSharing('');
    errorRetryBtn.hidden = true;
  }

  function resetToIdle(message) {
    teardownRunState(true);
    updateRunningUI(false, 'idle');
    setStatus('idle', message || 'Tap Voice, try a preset below, or press Enter after typing a command.');
    placePointerAt(currentTarget, false);
  }

  function stopSimulation(reason) {
    teardownRunState(true);
    updateRunningUI(false, 'stopped');
    setStatus('stopped', reason || 'Simulation stopped. Pointer and captions halted.');
    placePointerAt(currentTarget, false);
  }

  function setCompact(compact, restoreIdle) {
    if (compact && (running || captionStrip.dataset.state === 'error')) {
      stopSimulation('Simulation stopped and bar collapsed.');
    }
    form.classList.toggle('is-compact', compact);
    orbBtn.setAttribute('aria-expanded', String(!compact));
    orbBtn.setAttribute(
      'aria-label',
      compact ? 'Expand command bar' : 'Collapse command bar'
    );
    if (compact) {
      setHistoryOpen(false);
      setReviewOpen(false, true);
      setSharing('');
      errorRetryBtn.hidden = true;
      setStatus('compact', 'Bar collapsed to compact orb. Click the orb to expand.');
    } else if (restoreIdle) {
      setStatus('idle', 'Command bar expanded. Tap Voice, try a preset, or type a command.');
      input.focus();
    }
  }

  function runSteps(steps, summary, options = {}) {
    teardownRunState(false);
    const token = runToken;
    setCompact(false, false);
    setHistoryOpen(false);
    if (simSheetCell && options.resetSheet !== false) {
      simSheetCell.textContent = 'Pending';
    }

    let elapsed = 0;
    steps.forEach((step, idx) => {
      const startAt = elapsed;
      const runStep = () => {
        if (token !== runToken) return;

        if (step.sheetValue && simSheetCell) {
          simSheetCell.textContent = step.sheetValue;
        }
        setSharing(step.sharing || '');

        if (step.isError) {
          clearTargets();
          setReviewOpen(false, false);
          updateRunningUI(false, 'error');
          errorRetryBtn.hidden = false;
          setStatus('error', step.text);
          return;
        }

        errorRetryBtn.hidden = true;
        updateRunningUI(true, step.state);
        setStatus(step.state, step.text);
        clearTargets();

        if (step.target && targetCards[step.target]) {
          targetCards[step.target].classList.add('is-targeted');
          placePointerAt(step.target, true);
        }

        if (step.waitForReview) {
          pendingReview = {
            token,
            followUpSteps: options.followUpSteps || [],
            summary
          };
          setReviewOpen(true, false, step.proposal, step.detail);
          reviewTimer = window.setTimeout(() => {
            if (token !== runToken) return;
            stopSimulation('Simulated preview expired after 20s.');
          }, REVIEW_EXPIRY_MS);
        }
      };

      if (startAt === 0) {
        runStep();
      } else {
        timers.push(window.setTimeout(runStep, startAt));
      }

      if (step.waitForReview || step.isError) {
        return;
      }

      elapsed += reduceMotionQuery.matches ? Math.max(step.delay, 1200) : step.delay;

      if (idx === steps.length - 1) {
        timers.push(window.setTimeout(() => {
          if (token !== runToken) return;
          setSharing('');
          updateRunningUI(false, 'idle');
          setStatus('done', `${step.text} (Ready to replay or press Stop.)`);
          if (summary) pushHistory(summary);
        }, elapsed));
      }
    });
  }

  function runScenario(id) {
    const scenario = SCENARIOS[id];
    if (!scenario) return;
    runSteps(scenario.steps, scenario.summary, {
      followUpSteps: scenario.followUpSteps
    });
  }

  function routeTypedCommand(raw) {
    const text = raw.trim();
    if (!text) return;
    const lower = text.toLowerCase().replace(/[.!?]+$/, '');

    if (lower === 'demo cursor') {
      runScenario('cursor');
      return;
    }
    if (/^(?:please )?(?:open|launch) (?:google )?chrome$/.test(lower)) {
      runScenario('chrome');
      return;
    }
    if (/^(?:please )?(?:open|launch) (?:microsoft )?paint$/.test(lower)) {
      runScenario('paint');
      return;
    }
    if (/^(?:please )?(?:open|launch) (?:google )?sheets$/.test(lower)) {
      runScenario('sheets');
      return;
    }
    if (lower === 'review' || lower === 'preview action' || lower === 'action preview') {
      runScenario('review');
      return;
    }
    if (lower === 'error' || lower === 'simulate error') {
      runScenario('error');
      return;
    }

    runSteps(
      [
        { state: 'instruction', delay: 850, text: `You (simulated): "${text}"` },
        { state: 'working', delay: 850, text: 'SkyDesk (sim): Composing offline response…' },
        {
          state: 'pointing',
          target: 'notes',
          delay: 1400,
          text: `SkyDesk (simulated reply): "${text}" — no API key or network call made.`
        }
      ],
      `${text} -> simulated reply`
    );
  }

  function scrollToStageAndRun(scenarioId) {
    stage.scrollIntoView({
      behavior: reduceMotionQuery.matches ? 'auto' : 'smooth',
      block: 'center'
    });
    runScenario(scenarioId);
  }

  function hydrateReleaseConfig() {
    const configEl = document.getElementById('download-config');
    const statusEl = document.getElementById('download-status');
    const versionEl = document.getElementById('download-version');
    const shaEl = document.getElementById('download-sha256');
    const btn = document.getElementById('download-btn');
    if (!configEl || !statusEl || !versionEl || !shaEl || !btn) return;

    const ext = (window.SKYDESK_RELEASE_CONFIG && typeof window.SKYDESK_RELEASE_CONFIG === 'object')
      ? window.SKYDESK_RELEASE_CONFIG
      : {};

    const rawUrl = typeof ext.downloadUrl === 'string'
      ? ext.downloadUrl
      : (configEl.dataset.downloadUrl || '');
    const rawPreviewUrl = typeof ext.previewUrl === 'string'
      ? ext.previewUrl
      : (configEl.dataset.previewUrl || '');
    const version = typeof ext.version === 'string' && ext.version.trim()
      ? ext.version.trim()
      : (configEl.dataset.releaseVersion || '0.0.1-dev');
    const sha256 = typeof ext.sha256 === 'string' && ext.sha256.trim()
      ? ext.sha256.trim()
      : (configEl.dataset.releaseSha256 || '');
    const verifiedFlag = typeof ext.verified === 'boolean'
      ? ext.verified
      : configEl.dataset.releaseVerified === 'true';

    const cleanUrl = rawUrl.trim();
    const cleanPreviewUrl = rawPreviewUrl.trim();
    const safePattern = /^(https:\/\/|\.\/|\/[^/])/;
    const isVerified = verifiedFlag === true && safePattern.test(cleanUrl);
    const hasPreview = !isVerified && safePattern.test(cleanPreviewUrl);

    if (isVerified) {
      btn.setAttribute('href', cleanUrl);
      btn.setAttribute('aria-disabled', 'false');
      btn.textContent = `Download Windows Preview (${version})`;
      statusEl.textContent = `Verified Release · v${version}`;
      statusEl.classList.add('is-verified');
      versionEl.textContent = version;
      shaEl.textContent = sha256 || 'Provided with release';
    } else if (hasPreview) {
      btn.setAttribute('href', cleanPreviewUrl);
      btn.setAttribute('aria-disabled', 'false');
      btn.textContent = `Download unsigned preview (v${version})`;
      statusEl.textContent = `Unsigned Developer Preview · v${version}`;
      statusEl.classList.remove('is-verified');
      versionEl.textContent = `${version} (unsigned preview)`;
      shaEl.textContent = sha256 || 'Pending build hash';
    } else {
      btn.removeAttribute('href');
      btn.setAttribute('aria-disabled', 'true');
      btn.textContent = 'Installer pending verification';
      statusEl.textContent = 'Developer Preview · Installer Pending';
      statusEl.classList.remove('is-verified');
      versionEl.textContent = `${version} (unverified preview)`;
      shaEl.textContent = sha256 || 'Pending verified build';
    }

    if (!btn.dataset.boundReleaseGuard) {
      btn.dataset.boundReleaseGuard = 'true';
      const handleBlockedActivate = (event) => {
        if (btn.getAttribute('aria-disabled') !== 'true') return;
        event.preventDefault();
        statusEl.focus();
      };
      btn.addEventListener('click', handleBlockedActivate);
      btn.addEventListener('keydown', (event) => {
        if ((event.key === 'Enter' || event.key === ' ') && btn.getAttribute('aria-disabled') === 'true') {
          handleBlockedActivate(event);
        }
      });
    }
  }

  orbBtn.addEventListener('click', () => {
    const compact = !form.classList.contains('is-compact');
    setCompact(compact, !compact);
  });

  historyBtn.addEventListener('click', () => {
    setHistoryOpen(historyPanel.hidden);
  });

  historyClear.addEventListener('click', () => {
    sessionLog.length = 0;
    renderHistory();
    historyBtn.focus();
    setHistoryOpen(false);
  });

  voiceBtn.addEventListener('click', () => {
    if (running) {
      stopSimulation('Simulated voice stopped by user.');
    } else {
      runScenario('voice');
    }
  });

  if (heroStart) {
    heroStart.addEventListener('click', () => scrollToStageAndRun('voice'));
  }

  if (standaloneCursorBtn) {
    standaloneCursorBtn.addEventListener('click', () => scrollToStageAndRun('cursor'));
  }

  tryButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const scenarioId = btn.dataset.tryScenario;
      if (scenarioId) scrollToStageAndRun(scenarioId);
    });
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (running) {
      stopSimulation('Simulation stopped from command bar.');
      return;
    }
    const text = input.value;
    if (!text.trim()) {
      runScenario('voice');
      return;
    }
    input.value = '';
    routeTypedCommand(text);
  });

  stopControl.addEventListener('click', () => {
    if (stopControl.getAttribute('aria-disabled') === 'true') return;
    stopSimulation('Simulation stopped via Stop button.');
  });

  errorRetryBtn.addEventListener('click', () => {
    resetToIdle('Simulation reset. Ready for a new command.');
    input.focus();
  });

  reviewCancel.addEventListener('click', () => {
    stopSimulation('Action preview cancelled by user.');
  });

  reviewApply.addEventListener('click', () => {
    if (!pendingReview || pendingReview.token !== runToken) return;
    const { followUpSteps, summary } = pendingReview;
    const focusInsideReview = simReview.contains(document.activeElement);
    setReviewOpen(false, false);
    if (focusInsideReview) {
      stopControl.focus();
    }
    runSteps(followUpSteps, summary, { resetSheet: false });
  });

  chips.forEach((chip) => {
    chip.addEventListener('click', () => runScenario(chip.dataset.scenario));
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!historyPanel.hidden) {
      setHistoryOpen(false);
      historyBtn.focus();
    }
    if (running || captionStrip.dataset.state === 'error' || !simReview.hidden) {
      stopSimulation('Simulation stopped with Escape.');
    }
  });

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      if (!activeAnim) placePointerAt(currentTarget, false);
    }).observe(stage);
  } else {
    window.addEventListener('resize', () => {
      if (!activeAnim) placePointerAt(currentTarget, false);
    });
  }

  window.hydrateSkyDeskRelease = hydrateReleaseConfig;
  hydrateReleaseConfig();
  placePointerAt('paint', false);
  updateRunningUI(false, 'idle');
})();
