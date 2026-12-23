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
  const captionStrip = document.getElementById('caption-strip');
  const badgeIcon = document.getElementById('badge-icon');
  const badgeText = document.getElementById('badge-text');
  const captionText = document.getElementById('caption-text');
  const pointer = document.getElementById('sim-pointer');
  const chips = Array.from(document.querySelectorAll('.chip[data-scenario]'));
  const targetCards = {
    notes: document.getElementById('target-notes'),
    sheets: document.getElementById('target-sheets'),
    paint: document.getElementById('target-paint')
  };

  const reduceMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const POINTER_HOTSPOT_X = 3;
  const POINTER_HOTSPOT_Y = 3;
  const MAX_HISTORY = 10;

  let runToken = 0;
  let running = false;
  let timers = [];
  let activeAnim = null;
  let currentTarget = 'paint';
  const sessionLog = [];

  const BADGES = {
    idle: ['●', 'Ready'],
    listening: ['◉', 'Listening (sim)'],
    pointing: ['↗', 'Pointing (sim)'],
    stopped: ['■', 'Stopped'],
    done: ['✓', 'Done (sim)']
  };

  const SCENARIOS = {
    voice: {
      label: 'Voice + pointer tour',
      steps: [
        { state: 'listening', delay: 1800, text: 'You (simulated): "Show my release notes, Sheets, and Paint."' },
        { state: 'pointing', target: 'notes', delay: 2000, text: 'SkyDesk: Pointing to Notes — checking release checklist items.' },
        { state: 'pointing', target: 'sheets', delay: 2000, text: 'SkyDesk: Moving to Google Sheets sample metrics table.' },
        { state: 'pointing', target: 'paint', delay: 2000, text: 'SkyDesk: Pointing to Paint annotation canvas. Demo complete.' }
      ],
      summary: 'Voice tour: Notes -> Sheets -> Paint (simulated)'
    },
    paint: {
      label: 'Open Paint',
      steps: [
        { state: 'listening', delay: 1200, text: 'Command (simulated): "open Paint"' },
        { state: 'pointing', target: 'paint', delay: 1900, text: 'SkyDesk: Highlighting Paint canvas (no real app launched on web).' }
      ],
      summary: 'open Paint -> highlighted mock Paint card'
    },
    sheets: {
      label: 'Open Sheets',
      steps: [
        { state: 'listening', delay: 1200, text: 'Command (simulated): "open Google Sheets"' },
        { state: 'pointing', target: 'sheets', delay: 1900, text: 'SkyDesk: Highlighting Sheets preview card (no external tab opened).' }
      ],
      summary: 'open Google Sheets -> highlighted mock Sheets card'
    },
    cursor: {
      label: 'Demo cursor',
      steps: [
        { state: 'pointing', target: 'notes', delay: 1500, text: 'Demo cursor: step 1 of 3 — Notes.' },
        { state: 'pointing', target: 'sheets', delay: 1500, text: 'Demo cursor: step 2 of 3 — Sheets.' },
        { state: 'pointing', target: 'paint', delay: 1500, text: 'Demo cursor: step 3 of 3 — Paint.' }
      ],
      summary: 'demo cursor -> walked 3 simulated cards'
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
  }

  function clearTargets() {
    Object.values(targetCards).forEach((card) => card.classList.remove('is-targeted'));
  }

  function cancelPointerAnimation() {
    if (activeAnim) {
      activeAnim.cancel();
      activeAnim = null;
    }
    pointer.getAnimations().forEach((anim) => anim.cancel());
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

    if (!animate || reduceMotionQuery.matches) {
      pointer.style.transform = destTransform;
      return;
    }

    const fromTransform = getComputedStyle(pointer).transform;
    const startTransform = fromTransform && fromTransform !== 'none'
      ? fromTransform
      : destTransform;

    activeAnim = pointer.animate(
      [{ transform: startTransform }, { transform: destTransform }],
      { duration: 720, easing: 'cubic-bezier(.25, .1, .2, 1)', fill: 'forwards' }
    );
    activeAnim.onfinish = () => {
      pointer.style.transform = destTransform;
      activeAnim = null;
    };
  }

  function updateRunningUI(isActive, mode) {
    running = isActive;
    const isListening = isActive && mode === 'listening';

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

    stopControl.setAttribute('aria-disabled', String(!isActive));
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

  function setCompact(compact) {
    form.classList.toggle('is-compact', compact);
    orbBtn.setAttribute('aria-expanded', String(!compact));
    orbBtn.setAttribute(
      'aria-label',
      compact ? 'Expand command bar' : 'Collapse command bar'
    );
    if (compact) {
      setHistoryOpen(false);
    }
  }

  function setHistoryOpen(open) {
    historyPanel.hidden = !open;
    historyBtn.setAttribute('aria-expanded', String(open));
    historyBtn.setAttribute(
      'aria-label',
      open ? 'Hide simulated history' : 'Show simulated history'
    );
  }

  function stopSimulation(reason) {
    runToken += 1;
    clearTimers();
    cancelPointerAnimation();
    clearTargets();
    updateRunningUI(false, 'idle');
    setStatus('stopped', reason || 'Simulation stopped. Pointer and captions halted.');
    placePointerAt(currentTarget, false);
  }

  function runSteps(steps, summary) {
    runToken += 1;
    const token = runToken;
    clearTimers();
    cancelPointerAnimation();
    clearTargets();
    setCompact(false);
    setHistoryOpen(false);

    let elapsed = 0;
    steps.forEach((step, idx) => {
      const startAt = elapsed;
      const runStep = () => {
        if (token !== runToken) return;
        updateRunningUI(true, step.state);
        setStatus(step.state, step.text);
        clearTargets();
        if (step.target) {
          targetCards[step.target].classList.add('is-targeted');
          placePointerAt(step.target, true);
        }
      };

      if (startAt === 0) {
        runStep();
      } else {
        timers.push(window.setTimeout(runStep, startAt));
      }

      elapsed += reduceMotionQuery.matches ? Math.max(step.delay, 1200) : step.delay;

      if (idx === steps.length - 1) {
        timers.push(window.setTimeout(() => {
          if (token !== runToken) return;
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
    runSteps(scenario.steps, scenario.summary);
  }

  function routeTypedCommand(raw) {
    const text = raw.trim();
    if (!text) return;
    const lower = text.toLowerCase().replace(/[.!?]+$/, '');

    if (lower === 'demo cursor') {
      runScenario('cursor');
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
    if (/^(?:please )?(?:open|launch) (?:google )?chrome$/.test(lower)) {
      runSteps(
        [
          { state: 'listening', delay: 700, text: `Command (simulated): "${text}"` },
          { state: 'pointing', target: 'sheets', delay: 1400, text: 'SkyDesk: Browser launch simulated on web (no external app opened).' }
        ],
        `${text} -> simulated browser action`
      );
      return;
    }

    runSteps(
      [
        { state: 'listening', delay: 650, text: `You (simulated): "${text}"` },
        { state: 'pointing', target: 'notes', delay: 1400, text: `SkyDesk (simulated reply): "${text}" — no API key or network call made.` }
      ],
      `${text} -> simulated reply`
    );
  }

  orbBtn.addEventListener('click', () => {
    const compact = !form.classList.contains('is-compact');
    setCompact(compact);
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

  heroStart.addEventListener('click', () => {
    stage.scrollIntoView({ behavior: reduceMotionQuery.matches ? 'auto' : 'smooth', block: 'center' });
    runScenario('voice');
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

  chips.forEach((chip) => {
    chip.addEventListener('click', () => runScenario(chip.dataset.scenario));
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!historyPanel.hidden) {
      setHistoryOpen(false);
      historyBtn.focus();
    }
    if (running) {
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

  placePointerAt('paint', false);
  updateRunningUI(false, 'idle');
})();
