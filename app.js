// Track only pages opened from the local desktop launcher. Browser reloads reuse the ticket.
(() => {
  if (typeof location === 'undefined' || location.hostname !== '127.0.0.1' || location.protocol !== 'http:') return;
  const url = new URL(location.href);
  const key = '__desktop_session';
  const fragment = /^#__desktop_session=([^&]+)(?:&(.*))?$/.exec(url.hash);
  let ticket = fragment?.[1] || url.searchParams.get(key);
  try {
    if (ticket) {
      sessionStorage.setItem(key, ticket);
      if (fragment) url.hash = fragment[2] || '';
      url.searchParams.delete(key);
      history.replaceState(history.state, '', url);
    } else {
      ticket = sessionStorage.getItem(key);
    }
  } catch { /* A private browser can still use the launch ticket for this page. */ }
  const match = /^(\d{1,5})\.([\w-]{40,48})$/.exec(ticket || '');
  if (!match || +match[1] < 1 || +match[1] > 65535) return;
  const broker = 'http://127.0.0.1:' + match[1];
  function notify(action, value) {
    navigator.sendBeacon(broker + '/' + action + '/' + match[2] + '/' + value);
  }
  let stream;
  let restore;
  let original;
  let marked;
  function connect() {
    if (stream) return;
    stream = new EventSource(broker + '/presence/' + match[2]);
    stream.onmessage = event => {
      if (!/^\[desktop-[a-f0-9]{16}\]$/.test(event.data)) return;
      if (Number(event.lastEventId) > 0) {
        if (document.hidden) window.focus();
        notify('focused', event.lastEventId);
      }
      if (document.title !== marked) original = document.title;
      marked = original + ' ' + event.data;
      document.title = marked;
      clearTimeout(restore);
      restore = setTimeout(() => { if (document.title === marked) document.title = original; }, 1250);
    };
  }
  addEventListener('pagehide', () => { notify('hidden', Date.now()); stream?.close(); stream = null; });
  addEventListener('pageshow', connect);
  connect();
})();


(() => {
  'use strict';
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const DEFAULT_MESSAGE = 'Rest easy. Your work is still running.';
  const SESSION_KEY = 'wakeful-session-v1';
  let storageAvailable = true;

  function readStorage(key) {
    try { return localStorage.getItem(key); }
    catch { storageAvailable = false; return null; }
  }
  function writeStorage(key, value) {
    try { localStorage.setItem(key, value); }
    catch { storageAvailable = false; }
  }
  const ui = {
    badge: $('.wake-badge'), badgeText: $('#wakeBadgeText'), screenState: $('#screenState'), status: $('#statusNote'),
    clock: $('#clockDisplay'), clockLabel: $('#clockLabel'), clockCaption: $('#clockCaption'),
    ring: $('#timerRing'), halo: $('#timerHalo'), start: $('#startButton'), reset: $('#resetButton'),
    customize: $('#customizeButton'), fullscreen: $('#fullscreenButton'), presets: $('#presetRow'),
    stopwatchHint: $('#stopwatchHint'), displayMessage: $('#displayMessage'), settings: $('#settingsPanel'),
    messageInput: $('#messageInput'), durationFields: $('#durationFields'), hours: $('#hoursInput'), minutes: $('#minutesInput'),
    durationHint: $('#durationHint'), settingsError: $('#settingsError'), cancelSettings: $('#cancelSettingsButton'),
    recovery: $('#recoveryPanel'), recoveryNote: $('#recoveryNote'), discardRecovery: $('#discardRecoveryButton'),
    wakeFeedback: $('#wakeFeedback'), wakeDetail: $('#wakeDetail'), retryWake: $('#retryWakeButton'),
    storageNotice: $('#storageNotice'),
  };
  const hasWakeLock = 'wakeLock' in navigator;
  const secure = window.isSecureContext !== false;
  const restingWakeState = () => !hasWakeLock ? 'unsupported' : !secure ? 'insecure' : 'idle';
  const savedDuration = Number(readStorage('wakeful-duration'));
  const state = {
    mode: readStorage('wakeful-mode') === 'stopwatch' ? 'stopwatch' : 'timer',
    durationMinutes: Number.isInteger(savedDuration) && savedDuration >= 1 && savedDuration <= 1440 ? savedDuration : 60,
    message: (readStorage('wakeful-message') || DEFAULT_MESSAGE).slice(0, 110),
    phase: 'idle', remainingSeconds: 0, elapsedMs: 0, elapsedBaseMs: 0,
    startedAt: null, monotonicStartedAt: null, endsAt: null, interval: null,
    wakeLock: null, wakeRequest: null, wakeRequestGeneration: null, wakeGeneration: 0,
    wakeState: restingWakeState(), wakeReason: '', sessionNote: '', actionMessage: '',
  };
  state.remainingSeconds = state.durationMinutes * 60;
  const isRunning = () => state.phase === 'running';
  const isRecovering = () => state.phase === 'recovery';
  const controlsLocked = () => isRunning() || isRecovering();
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  function setText(element, value) {
    if (element.textContent !== value) element.textContent = value;
  }
  function formatTime(seconds) {
    const safe = Math.max(0, Math.floor(seconds));
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    const two = (number) => String(number).padStart(2, '0');
    return (hours > 0 ? two(hours) + ':' : '') + two(minutes) + ':' + two(safe % 60);
  }
  function durationLabel(minutes) {
    if (minutes < 60) return minutes + ' min';
    if (minutes % 60 === 0) return minutes / 60 + ' hr';
    return Math.floor(minutes / 60) + ' hr ' + minutes % 60 + ' min';
  }
  function finishLabel() {
    const finish = new Date(state.endsAt);
    const time = finish.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return finish.toDateString() === new Date().toDateString() ? 'Ends at ' + time
      : 'Ends ' + finish.toLocaleDateString([], { weekday: 'short' }) + ' at ' + time;
  }
  function sampleClock() {
    if (!controlsLocked()) return;
    if (state.mode === 'timer') {
      state.remainingSeconds = Math.max(0, Math.ceil((state.endsAt - Date.now()) / 1000));
    } else {
      const sinceStart = isRecovering() ? Date.now() - state.startedAt : performance.now() - state.monotonicStartedAt;
      state.elapsedMs = state.elapsedBaseMs + Math.max(0, sinceStart);
    }
  }
  function persistPreferences() {
    writeStorage('wakeful-mode', state.mode);
    writeStorage('wakeful-duration', String(state.durationMinutes));
    writeStorage('wakeful-message', state.message);
  }
  function persistSession() {
    sampleClock();
    writeStorage(SESSION_KEY, JSON.stringify({
      version: 1, mode: state.mode, phase: isRecovering() ? 'running' : state.phase,
      durationMinutes: state.durationMinutes, endsAt: state.endsAt,
      elapsedMs: isRecovering() && state.mode === 'stopwatch' ? state.elapsedBaseMs : state.elapsedMs,
      startedAt: isRecovering() ? state.startedAt : isRunning() ? Date.now() : null,
    }));
  }
  function restoreSession() {
    let saved;
    try { saved = JSON.parse(readStorage(SESSION_KEY)); } catch { return; }
    if (!saved || saved.version !== 1 || !['timer', 'stopwatch'].includes(saved.mode)
        || !['idle', 'paused', 'completed', 'running'].includes(saved.phase)
        || !Number.isInteger(saved.durationMinutes) || saved.durationMinutes < 1 || saved.durationMinutes > 1440
        || !Number.isFinite(saved.elapsedMs) || saved.elapsedMs < 0 || saved.elapsedMs > Number.MAX_SAFE_INTEGER) return;
    if (saved.phase === 'running' && (saved.mode === 'timer'
      ? !Number.isFinite(saved.endsAt) || saved.endsAt <= 0
      : !Number.isFinite(saved.startedAt) || saved.startedAt <= 0)) return;
    if ((saved.phase === 'completed' && saved.mode !== 'timer') || (saved.phase === 'paused' && saved.mode !== 'stopwatch')) return;
    state.mode = saved.mode;
    state.durationMinutes = saved.durationMinutes;
    state.elapsedMs = saved.elapsedMs;
    state.elapsedBaseMs = saved.elapsedMs;
    state.remainingSeconds = state.durationMinutes * 60;
    state.phase = saved.phase === 'running' ? 'recovery' : saved.phase;
    if (isRecovering()) {
      state.endsAt = saved.mode === 'timer' ? saved.endsAt : null;
      state.startedAt = saved.startedAt;
      sampleClock();
      if (state.mode === 'timer' && state.remainingSeconds === 0) {
        state.phase = 'completed';
        state.startedAt = null;
        state.endsAt = null;
        persistSession();
      } else ensureTicker();
    } else if (state.phase === 'completed') state.remainingSeconds = 0;
  }
  function statusText() {
    if (state.actionMessage) return state.actionMessage;
    if (isRecovering()) return 'Previous session found · screen lock off';
    if (state.phase === 'completed') return 'Timer complete · screen lock off';
    if (state.phase === 'paused') return 'Stopwatch paused · screen lock off';
    if (!isRunning()) {
      const note = state.sessionNote || (state.mode === 'timer' ? 'Timer ready' : 'Stopwatch ready');
      return ['unsupported', 'insecure'].includes(state.wakeState) ? note + ' · screen lock unavailable' : note;
    }
    return {
      active: 'Screen awake · session running', requesting: 'Session running · requesting screen lock…',
      released: 'Session running · screen lock released', failed: 'Session running · screen lock unavailable',
      unsupported: 'Session running · screen lock unsupported', insecure: 'Session running · local server needed',
      idle: 'Session running · screen lock off',
    }[state.wakeState];
  }
  function updateDisplay() {
    const stopwatch = state.mode === 'stopwatch';
    const running = isRunning();
    const recovering = isRecovering();
    const locked = controlsLocked();
    const completed = state.phase === 'completed';
    const paused = stopwatch && state.elapsedMs > 0 && !locked;
    const time = formatTime(stopwatch ? state.elapsedMs / 1000 : state.remainingSeconds);
    setText(ui.clock, time);
    ui.clock.value = time;
    ui.clock.setAttribute('aria-label', stopwatch ? 'Elapsed time' : completed ? 'Completed timer' : locked ? 'Time remaining' : 'Timer duration');
    setText(ui.clockLabel, recovering ? 'Recovered session' : completed ? 'Completed' : stopwatch ? running ? 'Stopwatch running' : paused ? 'Paused' : 'Stopwatch' : running ? 'Time remaining' : 'Duration');
    setText(ui.clockCaption, stopwatch ? locked ? 'Counting up' : paused ? 'Ready to resume' : 'No time limit' : completed ? durationLabel(state.durationMinutes) + ' session finished' : locked ? finishLabel() : durationLabel(state.durationMinutes));
    const progress = stopwatch ? ((state.elapsedMs / 1000) % 60) / 60 : completed ? 1 : locked ? 1 - state.remainingSeconds / (state.durationMinutes * 60) : 0;
    ui.ring.style.setProperty('--progress', clamp(progress, 0, 1) * 360 + 'deg');
    ui.halo.classList.toggle('active', running);
    ui.halo.classList.toggle('completed', completed);
    document.body.classList.toggle('session-running', running);
    document.body.dataset.mode = state.mode;
    ui.start.classList.toggle('running', running);
    const action = running ? stopwatch ? 'Pause stopwatch' : 'End timer'
      : recovering ? stopwatch ? 'Resume stopwatch' : 'Resume timer'
      : stopwatch ? paused ? 'Resume stopwatch' : 'Start stopwatch' : completed ? 'Start again' : 'Start timer';
    const markup = '<span aria-hidden="true">' + (running ? '■' : '▶') + '</span> ' + action;
    if (ui.start.innerHTML !== markup) ui.start.innerHTML = markup;
    ui.reset.hidden = !stopwatch;
    ui.reset.disabled = locked || state.elapsedMs === 0;
    ui.presets.hidden = stopwatch;
    ui.stopwatchHint.hidden = !stopwatch;
    ui.durationFields.hidden = stopwatch;
    ui.durationHint.hidden = stopwatch;
    ui.durationFields.disabled = locked;
    ui.hours.disabled = locked;
    ui.minutes.disabled = locked;
    setText(ui.durationHint, locked ? 'Duration is fixed during this session. You can still edit the message.' : 'Choose 1 minute to 24 hours.');
    $$('.mode-button').forEach((button) => {
      const selected = button.dataset.mode === state.mode;
      button.disabled = locked;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    $$('#presetRow button').forEach((button) => {
      const selected = Number(button.dataset.minutes) === state.durationMinutes;
      button.disabled = locked;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    const badgeText = {
      idle: 'Screen lock off', requesting: 'Requesting lock', active: 'Screen awake',
      released: 'Lock released', failed: 'Lock unavailable', unsupported: 'Not supported', insecure: 'Local server needed',
    }[state.wakeState];
    setText(ui.badgeText, badgeText);
    ui.badge.setAttribute('data-state', state.wakeState);
    ui.badge.setAttribute('aria-label', 'Display wake lock: ' + badgeText);
    ui.badge.classList.toggle('active', state.wakeState === 'active');
    ui.screenState.classList.toggle('active', state.wakeState === 'active');
    setText(ui.status, statusText());
    ui.wakeFeedback.hidden = !running || !['unsupported', 'insecure', 'released', 'failed'].includes(state.wakeState);
    setText(ui.wakeDetail, state.wakeReason || {
      unsupported: 'This browser can run the session, but cannot keep the display awake.',
      insecure: 'Open Wakeful through its local server to request a screen lock.',
      released: 'The browser released the screen lock. Keep this tab visible and retry when ready.',
    }[state.wakeState] || '');
    ui.retryWake.hidden = !hasWakeLock || !secure;
    ui.recovery.hidden = !recovering;
    if (recovering) setText(ui.recoveryNote, stopwatch
      ? 'Elapsed time includes time away. Resume to keep the display awake.'
      : finishLabel() + '. Resume to keep the display awake.');
    ui.storageNotice.hidden = storageAvailable;
    setText(ui.displayMessage, state.message);
    document.title = locked ? time + (stopwatch ? ' — Wakeful stopwatch' : ' — Wakeful')
      : completed ? 'Timer complete — Wakeful' : 'Wakeful — Rest while it runs';
  }
  function setWakeState(value, reason = '') {
    state.wakeState = value;
    state.wakeReason = reason;
    updateDisplay();
  }
  function requestWakeLock() {
    if (!isRunning() || document.visibilityState !== 'visible') return Promise.resolve();
    if (!hasWakeLock || !secure) { setWakeState(restingWakeState()); return Promise.resolve(); }
    if (state.wakeLock && !state.wakeLock.released) return Promise.resolve();
    if (state.wakeRequest) {
      if (state.wakeRequestGeneration === state.wakeGeneration) return state.wakeRequest;
      const generation = state.wakeGeneration;
      return state.wakeRequest.then(() => {
        if (generation === state.wakeGeneration && isRunning()
            && document.visibilityState === 'visible' && !state.wakeLock) return requestWakeLock();
      });
    }
    const generation = state.wakeGeneration;
    const current = () => generation === state.wakeGeneration && isRunning() && document.visibilityState === 'visible';
    setWakeState('requesting');
    const pending = Promise.resolve().then(async () => {
      if (!current()) return;
      const lock = await navigator.wakeLock.request('screen');
      if (!current()) {
        if (!lock.released) await lock.release();
        return;
      }
      if (lock.released) { setWakeState('released'); return; }
      state.wakeLock = lock;
      lock.addEventListener('release', () => {
        // Release events from an old sentinel must never clear a newer lock.
        if (state.wakeLock !== lock) return;
        state.wakeLock = null;
        setWakeState(isRunning() ? 'released' : restingWakeState());
      });
      setWakeState('active');
    }).catch((error) => {
      if (!current()) return;
      setWakeState('failed', error.name === 'NotSupportedError' ? 'Screen wake locks are unavailable on this device.'
        : 'The screen lock could not be acquired. Keep this tab visible and check battery saver or browser permissions.');
    }).finally(() => {
      if (state.wakeRequest === pending) state.wakeRequest = null;
    });
    state.wakeRequest = pending;
    state.wakeRequestGeneration = generation;
    return pending;
  }
  function releaseWakeLock(releasedByVisibility = false) {
    state.wakeGeneration += 1;
    const lock = state.wakeLock;
    state.wakeLock = null;
    setWakeState(releasedByVisibility && isRunning() && hasWakeLock && secure ? 'released' : restingWakeState());
    // Update visuals before awaiting release, so a late release cannot overwrite a new session.
    return lock && !lock.released ? Promise.resolve().then(() => lock.release()).catch(() => {}) : Promise.resolve();
  }

  function ensureTicker() {
    if (state.interval !== null) window.clearInterval(state.interval);
    state.interval = window.setInterval(tick, 1000);
  }
  function tick() {
    if (!controlsLocked()) return;
    sampleClock();
    if (state.mode === 'timer' && state.remainingSeconds === 0) { stopSession(true); return; }
    updateDisplay();
  }
  function startSession(recover = false) {
    if (controlsLocked() && !recover) return Promise.resolve();
    sampleClock();
    if (recover && state.mode === 'timer' && state.remainingSeconds === 0) return stopSession(true);
    state.actionMessage = '';
    state.sessionNote = '';
    if (state.mode === 'timer' && !recover) {
      state.remainingSeconds = state.durationMinutes * 60;
      state.endsAt = Date.now() + state.durationMinutes * 60000;
    }
    state.elapsedBaseMs = state.elapsedMs;
    state.startedAt = Date.now();
    state.monotonicStartedAt = performance.now();
    state.phase = 'running';
    state.wakeGeneration += 1;
    ensureTicker();
    persistSession();
    updateDisplay();
    return requestWakeLock();
  }
  function stopSession(completed = false) {
    sampleClock();
    if (state.interval !== null) window.clearInterval(state.interval);
    state.interval = null;
    state.phase = state.mode === 'timer' ? completed ? 'completed' : 'idle' : state.elapsedMs > 0 ? 'paused' : 'idle';
    state.startedAt = null;
    state.monotonicStartedAt = null;
    state.endsAt = null;
    state.elapsedBaseMs = state.elapsedMs;
    if (state.mode === 'timer') state.remainingSeconds = completed ? 0 : state.durationMinutes * 60;
    state.sessionNote = completed ? '' : state.mode === 'timer' ? 'Timer stopped' : 'Stopwatch paused';
    state.actionMessage = '';
    persistSession();
    return releaseWakeLock();
  }
  function chooseMode(mode) {
    if (controlsLocked() || mode === state.mode) return;
    closeSettings(false);
    state.mode = mode;
    state.phase = mode === 'stopwatch' && state.elapsedMs > 0 ? 'paused' : 'idle';
    state.remainingSeconds = state.durationMinutes * 60;
    state.sessionNote = '';
    state.actionMessage = '';
    persistPreferences();
    persistSession();
    updateDisplay();
  }
  function chooseDuration(minutes) {
    if (controlsLocked()) return;
    state.durationMinutes = minutes;
    state.remainingSeconds = minutes * 60;
    state.phase = 'idle';
    state.sessionNote = '';
    state.actionMessage = '';
    persistPreferences();
    persistSession();
    updateDisplay();
  }
  function clearSettingsError() {
    ui.settingsError.hidden = true;
    setText(ui.settingsError, '');
    ui.hours.removeAttribute('aria-invalid');
    ui.minutes.removeAttribute('aria-invalid');
  }
  function syncSettingsDraft() {
    ui.messageInput.value = state.message;
    ui.hours.value = Math.floor(state.durationMinutes / 60);
    ui.minutes.value = state.durationMinutes % 60;
    clearSettingsError();
  }
  function closeSettings(restoreFocus = true) {
    ui.settings.hidden = true;
    ui.customize.setAttribute('aria-expanded', 'false');
    syncSettingsDraft();
    if (restoreFocus) ui.customize.focus();
  }
  function openSettings() {
    syncSettingsDraft();
    ui.settings.hidden = false;
    ui.customize.setAttribute('aria-expanded', 'true');
    ui.messageInput.focus();
  }
  function settingsError(message, input) {
    setText(ui.settingsError, message);
    ui.settingsError.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    input.focus();
  }
  function applySettings(event) {
    event.preventDefault();
    clearSettingsError();
    let duration = state.durationMinutes;
    if (state.mode === 'timer' && !controlsLocked()) {
      const hours = Number(ui.hours.value);
      const minutes = Number(ui.minutes.value);
      if (!String(ui.hours.value).trim() || !Number.isInteger(hours) || hours < 0 || hours > 24) {
        settingsError('Enter whole hours from 0 to 24.', ui.hours); return;
      }
      if (!String(ui.minutes.value).trim() || !Number.isInteger(minutes) || minutes < 0 || minutes > 59) {
        settingsError('Enter whole minutes from 0 to 59.', ui.minutes); return;
      }
      duration = hours * 60 + minutes;
      if (duration < 1 || duration > 1440) {
        settingsError('Choose a duration between 1 minute and 24 hours.', ui.hours); return;
      }
    }
    state.message = ui.messageInput.value.trim().slice(0, 110) || DEFAULT_MESSAGE;
    if (duration !== state.durationMinutes) {
      state.durationMinutes = duration;
      state.remainingSeconds = duration * 60;
      state.phase = 'idle';
    }
    state.actionMessage = '';
    persistPreferences();
    persistSession();
    closeSettings();
    updateDisplay();
  }
  function updateFullscreenButton() {
    const active = Boolean(document.fullscreenElement);
    ui.fullscreen.setAttribute('aria-pressed', String(active));
    ui.fullscreen.setAttribute('aria-label', active ? 'Exit fullscreen' : 'Enter fullscreen');
    ui.fullscreen.disabled = document.fullscreenEnabled === false;
    if (ui.fullscreen.disabled) ui.fullscreen.title = 'Fullscreen is unavailable in this browser';
  }

  ui.start.addEventListener('click', () => {
    closeSettings(false);
    return isRunning() ? stopSession() : startSession(isRecovering());
  });
  ui.reset.addEventListener('click', () => {
    if (controlsLocked()) return;
    state.elapsedMs = 0;
    state.elapsedBaseMs = 0;
    state.phase = 'idle';
    state.sessionNote = 'Stopwatch reset';
    state.actionMessage = '';
    persistSession();
    updateDisplay();
  });
  ui.discardRecovery.addEventListener('click', () => {
    if (!isRecovering()) return;
    state.phase = 'idle';
    if (state.mode === 'stopwatch') state.elapsedMs = 0;
    stopSession();
    state.sessionNote = 'Previous session discarded';
    updateDisplay();
    ui.start.focus();
  });
  $$('.mode-button').forEach((button) => button.addEventListener('click', () => chooseMode(button.dataset.mode)));
  $$('#presetRow button').forEach((button) => button.addEventListener('click', () => {
    if (controlsLocked()) return;
    closeSettings(false);
    chooseDuration(Number(button.dataset.minutes));
  }));
  ui.customize.addEventListener('click', () => ui.settings.hidden ? openSettings() : closeSettings());
  ui.cancelSettings.addEventListener('click', () => closeSettings());
  ui.settings.addEventListener('submit', applySettings);
  ui.settings.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); closeSettings(); }
  });
  ui.retryWake.addEventListener('click', () => { tick(); return requestWakeLock(); });
  ui.fullscreen.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
      state.actionMessage = '';
    } catch { state.actionMessage = 'Fullscreen is unavailable here. Use your browser’s fullscreen control.'; }
    updateFullscreenButton();
    updateDisplay();
  });
  document.addEventListener('fullscreenchange', updateFullscreenButton);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      if (isRunning()) releaseWakeLock(true);
    } else {
      tick();
      if (isRunning()) requestWakeLock();
    }
  });
  window.addEventListener('pagehide', () => { persistSession(); releaseWakeLock(); });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) { tick(); if (isRunning()) requestWakeLock(); }
  });
  restoreSession();
  syncSettingsDraft();
  updateFullscreenButton();
  updateDisplay();
})();
