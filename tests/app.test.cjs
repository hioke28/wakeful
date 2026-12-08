const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const SESSION = 'wakeful-session-v1';

class Element {
  constructor(id) {
    this.id = id;
    this.textContent = '';
    this.innerHTML = '';
    this.hidden = false;
    this.disabled = false;
    this.dataset = {};
    this.attributes = new Map();
    this.listeners = new Map();
    this.styles = new Map();
    this.style = {setProperty: (key, value) => this.styles.set(key, value)};
    const classes = new Set();
    this.classList = {toggle: (key, active) => active ? classes.add(key) : classes.delete(key), contains: (key) => classes.has(key)};
  }
  get value() { return this._value || ''; }
  set value(value) { this._value = String(value); }
  setAttribute(key, value) { this.attributes.set(key, value); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  removeAttribute(key) { this.attributes.delete(key); }
  addEventListener(key, callback) { this.listeners.set(key, callback); }
  focus() { this.focused = true; }
}
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((accept, refuse) => { resolve = accept; reject = refuse; });
  return {promise, resolve, reject};
};
const flush = async () => { for (let index = 0; index < 12; index++) await Promise.resolve(); };
function sentinel() {
  let onRelease = () => {};
  return {
    released: false, releaseCalls: 0,
    addEventListener(event, handler) { if (event === 'release') onRelease = handler; },
    async release() { this.releaseCalls++; this.released = true; onRelease(); },
    emitRelease() { this.released = true; onRelease(); },
  };
}
function app(options = {}) {
  const storage = options.storage || new Map();
  let wall = options.now ?? 1700000000000;
  let monotonic = 0;
  let intervalId = 0;
  const timers = new Map();
  const ids = new Map([...html.matchAll(/id="([^"]+)"/g)].map((match) => [match[1], new Element(match[1])]));
  const badge = new Element('badge');
  const body = new Element('body');
  const modes = ['timer', 'stopwatch'].map((mode) => Object.assign(new Element(mode), {dataset: {mode}}));
  const presets = [15, 30, 60, 120].map((minutes) => Object.assign(new Element('preset-' + minutes), {dataset: {minutes: String(minutes)}}));
  const documentEvents = new Map();
  const windowEvents = new Map();
  const requests = [];
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [wall])); }
    static now() { return wall; }
  }
  const document = {
    body, title: '', visibilityState: 'visible', fullscreenEnabled: true, fullscreenElement: null,
    documentElement: new Element('html'),
    querySelector: (selector) => selector === '.wake-badge' ? badge : ids.get(selector.slice(1)),
    querySelectorAll: (selector) => selector === '.mode-button' ? modes : presets,
    addEventListener: (name, handler) => documentEvents.set(name, handler),
  };
  ids.get('settingsPanel').hidden = true;
  const context = {
    Date: Clock, performance: {now: () => monotonic}, document,
    navigator: options.supported === false ? {} : {wakeLock: {request: () => {
      const result = options.request ? options.request() : Promise.resolve(sentinel());
      requests.push(result);
      return result;
    }}},
    localStorage: {
      getItem(key) { if (options.storageBlocked) throw new Error('Storage disabled'); return storage.get(key) ?? null; },
      setItem(key, value) { if (options.storageBlocked) throw new Error('Storage disabled'); storage.set(key, value); },
    },
    window: {
      isSecureContext: options.secure !== false,
      setInterval(callback) { const id = ++intervalId; timers.set(id, callback); return id; },
      clearInterval(id) { timers.delete(id); },
      addEventListener: (name, handler) => windowEvents.set(name, handler),
    },
  };
  vm.runInNewContext(source, context);
  return {
    ids, modes, presets, badge, document, requests, storage,
    text: (id) => ids.get(id).textContent,
    action: () => ids.get('startButton').innerHTML.replace(/<[^>]*>/g, '').trim().slice(1).trim(),
    fire(id, event = 'click', payload = {}) {
      const element = ids.get(id);
      if (event === 'click' && element.disabled) return;
      return element.listeners.get(event)({preventDefault() {}, ...payload});
    },
    mode(value) { return modes.find((button) => button.dataset.mode === value).listeners.get('click')(); },
    visibility(value) { document.visibilityState = value; documentEvents.get('visibilitychange')(); },
    pagehide() { windowEvents.get('pagehide')(); },
    advance(ms, {tick = true, wallDelta = ms} = {}) {
      monotonic += ms; wall += wallDelta;
      if (tick) [...timers.values()].forEach((callback) => callback());
    },
    now: () => wall,
    settings(hours, minutes, message = 'A quiet night.') {
      this.fire('customizeButton');
      ids.get('hoursInput').value = hours;
      ids.get('minutesInput').value = minutes;
      ids.get('messageInput').value = message;
      this.fire('settingsPanel', 'submit');
    },
    saved: () => JSON.parse(storage.get(SESSION)),
  };
}

test('a delayed wake request is released after the timer ends', async () => {
  const response = deferred();
  const h = app({request: () => response.promise});
  const started = h.fire('startButton');
  await flush();
  await h.fire('startButton');
  const lock = sentinel();
  response.resolve(lock);
  await started;
  assert.equal(lock.releaseCalls, 1);
  assert.equal(h.text('wakeBadgeText'), 'Screen lock off');
  assert.equal(h.action(), 'Start timer');
  assert.equal(h.saved().phase, 'idle');
});
test('rapid restart serializes requests and ignores old sentinel release events', async () => {
  const first = deferred(), second = deferred();
  let calls = 0;
  const h = app({request: () => ++calls === 1 ? first.promise : second.promise});
  const initial = h.fire('startButton');
  await flush();
  await h.fire('startButton');
  const restarted = h.fire('startButton');
  await flush();
  assert.equal(calls, 1);
  const old = sentinel();
  first.resolve(old);
  await flush();
  assert.equal(old.releaseCalls, 1);
  assert.equal(calls, 2);
  const current = sentinel();
  second.resolve(current);
  await Promise.all([initial, restarted]);
  old.emitRelease();
  assert.equal(h.text('wakeBadgeText'), 'Screen awake');
  await h.fire('startButton');
  assert.equal(current.releaseCalls, 1);
});
test('concurrent visibility requests coalesce without automatic failure retries', async () => {
  const response = deferred();
  const h = app({request: () => response.promise});
  const start = h.fire('startButton');
  await flush();
  h.visibility('visible'); h.visibility('visible');
  assert.equal(h.requests.length, 1);
  response.reject(Object.assign(new Error('Denied'), {name: 'NotAllowedError'}));
  await start; await flush();
  assert.equal(h.requests.length, 1);
  assert.equal(h.text('wakeBadgeText'), 'Lock unavailable');
  assert.match(h.text('wakeDetail'), /battery saver or browser permissions/);
});
test('hidden sessions release and reacquire a screen lock on return', async () => {
  const locks = [];
  const h = app({request: () => { const lock = sentinel(); locks.push(lock); return Promise.resolve(lock); }});
  await h.fire('startButton');
  h.visibility('hidden');
  await flush();
  assert.equal(locks[0].releaseCalls, 1);
  assert.equal(h.text('wakeBadgeText'), 'Lock released');
  h.visibility('visible');
  await flush();
  assert.equal(locks.length, 2);
  assert.equal(h.text('wakeBadgeText'), 'Screen awake');
});
test('a timer expiring while hidden never acquires a new lock on return', async () => {
  const h = app();
  h.settings(0, 1);
  await h.fire('startButton');
  h.visibility('hidden');
  h.advance(65000, {tick: false});
  h.visibility('visible');
  await flush();
  assert.equal(h.requests.length, 1);
  assert.equal(h.text('clockLabel'), 'Completed');
  assert.equal(h.action(), 'Start again');
});

test('Cancel and Escape discard all customization drafts', () => {
  const h = app();
  h.fire('customizeButton');
  assert.equal(h.ids.get('customizeButton').getAttribute('aria-expanded'), 'true');
  assert.equal(h.ids.get('messageInput').focused, true);
  h.ids.get('hoursInput').value = 0;
  h.ids.get('minutesInput').value = 10;
  h.ids.get('messageInput').value = 'Unapplied message';
  h.fire('cancelSettingsButton');
  assert.equal(h.text('clockDisplay'), '01:00:00');
  assert.equal(h.text('displayMessage'), 'Rest easy. Your work is still running.');
  h.fire('customizeButton');
  assert.equal(h.ids.get('hoursInput').value, '1');
  h.ids.get('messageInput').value = 'Another draft';
  h.fire('settingsPanel', 'keydown', {key: 'Escape'});
  assert.equal(h.ids.get('settingsPanel').hidden, true);
  assert.equal(h.ids.get('customizeButton').getAttribute('aria-expanded'), 'false');
});
test('Apply commits the message and custom duration together', () => {
  const h = app();
  h.settings(1, 25, 'Time to rest.');
  assert.equal(h.text('clockDisplay'), '01:25:00');
  assert.equal(h.text('displayMessage'), 'Time to rest.');
  assert.equal(h.storage.get('wakeful-duration'), '85');
  assert.equal(h.saved().durationMinutes, 85);
  assert.equal(h.ids.get('settingsPanel').hidden, true);
  assert.equal(h.presets.every((button) => button.getAttribute('aria-pressed') === 'false'), true);
});
test('invalid durations never partially apply a message or duration', async (t) => {
  for (const [hours, minutes] of [[0, 0], [24, 1], [1.5, 0], [-1, 0], [0, 60], ['', 1], [0, '']]) {
    await t.test(hours + ':' + minutes, () => {
      const h = app();
      h.settings(hours, minutes, 'Must not be saved');
      assert.equal(h.text('clockDisplay'), '01:00:00');
      assert.equal(h.text('displayMessage'), 'Rest easy. Your work is still running.');
      assert.equal(h.ids.get('settingsError').hidden, false);
      assert.equal(h.ids.get('settingsPanel').hidden, false);
    });
  }
  const h = app();
  h.settings(24, 0);
  assert.equal(h.text('clockDisplay'), '24:00:00');
});
test('running sessions lock duration and mode controls while allowing message edits', async () => {
  const h = app();
  await h.fire('startButton');
  const target = h.saved().endsAt;
  assert.equal(h.modes.every((button) => button.disabled), true);
  assert.equal(h.presets.every((button) => button.disabled), true);
  assert.equal(h.modes[0].getAttribute('aria-pressed'), 'true');
  h.mode('stopwatch');
  assert.equal(h.saved().mode, 'timer');
  h.settings(0, 1, 'A new message during the session.');
  assert.equal(h.ids.get('hoursInput').disabled, true);
  assert.equal(h.text('displayMessage'), 'A new message during the session.');
  assert.equal(h.saved().endsAt, target);
  assert.equal(h.saved().durationMinutes, 60);
});
test('completion fills the ring, releases the lock, and starts a fresh timer on Start again', async () => {
  const h = app();
  h.settings(0, 1);
  await h.fire('startButton');
  h.advance(65000);
  await flush();
  assert.equal(h.text('clockDisplay'), '00:00');
  assert.equal(h.text('clockLabel'), 'Completed');
  assert.equal(h.ids.get('timerRing').styles.get('--progress'), '360deg');
  assert.equal(h.text('wakeBadgeText'), 'Screen lock off');
  assert.equal(h.modes.some((button) => button.disabled), false);
  assert.equal(h.action(), 'Start again');
  await h.fire('startButton');
  assert.equal(h.text('clockDisplay'), '01:00');
  assert.equal(h.requests.length, 2);
});
test('timer recovery preserves the original deadline and waits for Resume before acquiring a lock', async () => {
  const original = app();
  original.settings(0, 1);
  await original.fire('startButton');
  const target = original.saved().endsAt;
  const recovered = app({storage: original.storage, now: original.now() + 10000});
  assert.equal(recovered.text('clockDisplay'), '00:50');
  assert.equal(recovered.action(), 'Resume timer');
  assert.equal(recovered.requests.length, 0);
  assert.equal(recovered.ids.get('recoveryPanel').hidden, false);
  recovered.advance(5000);
  await recovered.fire('startButton');
  assert.equal(recovered.saved().endsAt, target);
  assert.equal(recovered.text('clockDisplay'), '00:45');
  assert.equal(recovered.requests.length, 1);
  assert.equal(recovered.ids.get('recoveryPanel').hidden, true);
});
test('expired saved timers restore as Completed without requesting a screen lock', async () => {
  const original = app();
  original.settings(0, 1);
  await original.fire('startButton');
  const restored = app({storage: original.storage, now: original.now() + 61000});
  assert.equal(restored.text('clockLabel'), 'Completed');
  assert.equal(restored.requests.length, 0);
  assert.equal(restored.saved().phase, 'completed');
});
test('stopwatch pause samples time between ticks and preserves fractions across resume', async () => {
  const h = app();
  h.mode('stopwatch');
  await h.fire('startButton');
  h.advance(1500, {tick: false});
  await h.fire('startButton');
  assert.equal(h.text('clockDisplay'), '00:01');
  assert.equal(h.saved().elapsedMs, 1500);
  h.advance(20000);
  await h.fire('startButton');
  h.advance(500);
  await h.fire('startButton');
  assert.equal(h.text('clockDisplay'), '00:02');
  assert.equal(h.saved().elapsedMs, 2000);
});
test('running stopwatch recovery includes time away; paused recovery stays paused', async () => {
  const h = app();
  h.mode('stopwatch');
  await h.fire('startButton');
  h.advance(3000, {tick: false});
  h.pagehide();
  const running = app({storage: h.storage, now: h.now() + 5000});
  assert.equal(running.text('clockDisplay'), '00:08');
  assert.equal(running.requests.length, 0);
  await running.fire('startButton');
  running.advance(2000, {tick: false});
  await running.fire('startButton');
  const paused = app({storage: running.storage, now: running.now() + 60000});
  assert.equal(paused.text('clockDisplay'), '00:10');
  assert.equal(paused.action(), 'Resume stopwatch');
  assert.equal(paused.ids.get('recoveryPanel').hidden, true);
});
test('discarding a recovered stopwatch resets it and persists the reset', async () => {
  const h = app();
  h.mode('stopwatch');
  await h.fire('startButton');
  const restored = app({storage: h.storage, now: h.now() + 20000});
  restored.fire('discardRecoveryButton');
  assert.equal(restored.text('clockDisplay'), '00:00');
  assert.equal(restored.action(), 'Start stopwatch');
  assert.equal(restored.saved().elapsedMs, 0);
  assert.equal(restored.saved().phase, 'idle');
});
test('paused stopwatch time survives switching modes and reloading', async () => {
  const h = app();
  h.mode('stopwatch');
  await h.fire('startButton');
  h.advance(3000);
  await h.fire('startButton');
  h.mode('timer');
  const restored = app({storage: h.storage, now: h.now() + 60000});
  restored.mode('stopwatch');
  assert.equal(restored.text('clockDisplay'), '00:03');
});
test('running stopwatch uses a monotonic clock when system time changes', async () => {
  const h = app();
  h.mode('stopwatch');
  await h.fire('startButton');
  h.advance(2000, {wallDelta: 3600000});
  await h.fire('startButton');
  assert.equal(h.text('clockDisplay'), '00:02');
});
test('unsupported and insecure contexts report their limitations before starting', async () => {
  const unsupported = app({supported: false});
  assert.equal(unsupported.text('wakeBadgeText'), 'Not supported');
  await unsupported.fire('startButton');
  assert.equal(unsupported.requests.length, 0);
  assert.equal(unsupported.ids.get('wakeFeedback').hidden, false);
  const insecure = app({secure: false});
  assert.equal(insecure.text('wakeBadgeText'), 'Local server needed');
  await insecure.fire('startButton');
  assert.equal(insecure.requests.length, 0);
});
test('blocked storage and malformed saved sessions do not break session controls', async () => {
  const blocked = app({storageBlocked: true});
  await blocked.fire('startButton');
  assert.equal(blocked.text('wakeBadgeText'), 'Screen awake');
  assert.equal(blocked.ids.get('storageNotice').hidden, false);
  const badJson = app({storage: new Map([[SESSION, '{bad json']])});
  assert.equal(badJson.action(), 'Start timer');
  const invalid = app({storage: new Map([[SESSION, JSON.stringify({
    version: 1, mode: 'timer', phase: 'running', durationMinutes: 60, elapsedMs: 0, endsAt: 'invalid',
  })]])});
  assert.equal(invalid.ids.get('recoveryPanel').hidden, true);
});
