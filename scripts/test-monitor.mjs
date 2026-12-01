import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/dropPredictor") {
      return nextResolve(new URL("../lib/dropPredictor.ts", import.meta.url).href, context);
    }
    return nextResolve(specifier, context);
  },
});

const { createNetworkMonitor, formatProbeInterval } = await import(
  "../lib/networkMonitor.ts"
);

function flushPromises() {
  let pending = Promise.resolve();
  for (let index = 0; index < 8; index += 1) {
    pending = pending.then(() => undefined);
  }
  return pending;
}

function useMockTimers(context) {
  context.mock.timers.enable({
    apis: ["setTimeout", "Date"],
    now: 0,
  });
  context.after(() => context.mock.timers.reset());
}

function makeEventTarget() {
  const target = new EventTarget();
  const activeListeners = new Map();

  return {
    activeListeners,
    addEventListener(type, listener) {
      target.addEventListener(type, listener);
      activeListeners.set(type, (activeListeners.get(type) ?? 0) + 1);
    },
    removeEventListener(type, listener) {
      target.removeEventListener(type, listener);
      activeListeners.set(type, (activeListeners.get(type) ?? 0) - 1);
    },
    dispatch(type) {
      target.dispatchEvent(new Event(type));
    },
  };
}

function createTestEnvironment(overrides = {}) {
  const documentEvents = makeEventTarget();
  const windowEvents = makeEventTarget();
  const documentInfo = { ...documentEvents, hidden: false };
  const navigatorInfo = {
    onLine: true,
    connection: {
      effectiveType: "4g",
      downlink: 20,
      rtt: 50,
      saveData: false,
    },
  };
  let clockOffset = 0;
  const options = {
    fetchFn: async () => ({ ok: true }),
    now: () => Date.now() + clockOffset,
    document: documentInfo,
    window: windowEvents,
    navigator: navigatorInfo,
    ...overrides,
  };

  return {
    options,
    documentInfo,
    windowEvents,
    navigatorInfo,
    documentEvents,
    setClockOffset(value) {
      clockOffset = value;
    },
  };
}

test("records an immediate probe and continues at the configured interval", async (t) => {
  useMockTimers(t);
  const calls = [];
  const environment = createTestEnvironment({
    fetchFn: async (url, init) => {
      calls.push({ url, init });
      return { ok: true };
    },
  });
  const monitor = createNetworkMonitor(environment.options);

  monitor.start();
  await flushPromises();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^\/api\/ping\?t=/);
  assert.equal(calls[0].init.method, "HEAD");
  assert.equal(calls[0].init.cache, "no-store");

  t.mock.timers.tick(1999);
  await flushPromises();
  assert.equal(calls.length, 1);

  t.mock.timers.tick(1);
  await flushPromises();
  assert.equal(calls.length, 2);
  monitor.stop();
});

test("records first-probe latency without feeding it to the predictor", async (t) => {
  useMockTimers(t);
  const monitor = createNetworkMonitor(createTestEnvironment().options);

  monitor.start();
  await flushPromises();
  assert.equal(monitor.getState().latestMs, 0);
  assert.deepEqual(monitor.getState().samples, []);
  assert.match(monitor.getState().reason, /waiting for network samples/i);

  t.mock.timers.tick(2000);
  await flushPromises();
  assert.deepEqual(monitor.getState().samples, [0]);
  assert.match(monitor.getState().reason, /latency is steady/i);
  monitor.stop();
});

test("records a timed-out probe as a null sample", async (t) => {
  useMockTimers(t);
  let requestCount = 0;
  const monitor = createNetworkMonitor(
    createTestEnvironment({
      timeoutMs: 500,
      fetchFn: () => {
        requestCount += 1;
        return requestCount === 1
          ? Promise.resolve({ ok: true })
          : new Promise(() => {});
      },
    }).options,
  );

  monitor.start();
  await flushPromises();
  assert.deepEqual(monitor.getState().samples, []);
  t.mock.timers.tick(2000);
  await flushPromises();
  t.mock.timers.tick(500);
  await flushPromises();

  assert.deepEqual(monitor.getState().samples, [null]);
  monitor.stop();
});

test("keeps no more than six latency samples", async (t) => {
  useMockTimers(t);
  const monitor = createNetworkMonitor(createTestEnvironment().options);

  monitor.start();
  await flushPromises();
  for (let interval = 0; interval < 7; interval += 1) {
    t.mock.timers.tick(2000);
    await flushPromises();
  }

  assert.equal(monitor.getState().samples.length, 6);
  monitor.stop();
});

test("discards samples after a tick arrives more than twice the interval late", async (t) => {
  useMockTimers(t);
  const environment = createTestEnvironment();
  const monitor = createNetworkMonitor(environment.options);

  monitor.start();
  await flushPromises();
  assert.deepEqual(monitor.getState().samples, []);
  t.mock.timers.tick(2000);
  await flushPromises();
  assert.equal(monitor.getState().samples.length, 1);

  environment.setClockOffset(5000);
  t.mock.timers.tick(2000);
  await flushPromises();

  assert.deepEqual(monitor.getState().samples, []);
  assert.match(monitor.getState().reason, /late probe was discarded/i);
  monitor.stop();
});

test("does not probe while hidden and probes immediately when visible", async (t) => {
  useMockTimers(t);
  let calls = 0;
  const environment = createTestEnvironment({
    fetchFn: async () => {
      calls += 1;
      return { ok: true };
    },
  });
  environment.documentInfo.hidden = true;
  const monitor = createNetworkMonitor(environment.options);

  monitor.start();
  await flushPromises();
  assert.equal(calls, 0);

  environment.documentInfo.hidden = false;
  environment.documentEvents.dispatch("visibilitychange");
  await flushPromises();
  assert.equal(calls, 1);

  environment.documentInfo.hidden = true;
  environment.documentEvents.dispatch("visibilitychange");
  t.mock.timers.tick(3000);
  await flushPromises();
  assert.equal(calls, 1);
  monitor.stop();
});

test("stop clears the timer and all event listeners", async (t) => {
  useMockTimers(t);
  let calls = 0;
  const environment = createTestEnvironment({
    fetchFn: async () => {
      calls += 1;
      return { ok: true };
    },
  });
  const monitor = createNetworkMonitor(environment.options);

  monitor.start();
  monitor.start();
  await flushPromises();
  assert.equal(calls, 1);

  monitor.stop();
  assert.equal(environment.documentEvents.activeListeners.get("visibilitychange"), 0);
  assert.equal(environment.windowEvents.activeListeners.get("offline"), 0);
  assert.equal(environment.windowEvents.activeListeners.get("online"), 0);
  t.mock.timers.tick(10_000);
  await flushPromises();
  assert.equal(calls, 1);
});

test("notifies subscribers and does not notify after unsubscribe", async (t) => {
  useMockTimers(t);
  const environment = createTestEnvironment();
  const monitor = createNetworkMonitor(environment.options);
  let notifications = 0;
  const unsubscribe = monitor.subscribe(() => {
    notifications += 1;
  });

  monitor.start();
  await flushPromises();
  assert.ok(notifications >= 2);

  unsubscribe();
  const notificationCount = notifications;
  environment.navigatorInfo.onLine = false;
  environment.windowEvents.dispatch("offline");
  assert.equal(notifications, notificationCount);
  assert.equal(monitor.getState().samples.at(-1), null);
  monitor.stop();
});

test("adapts to a 1000 ms interval after a slow sample and returns to 2000 ms", async (t) => {
  useMockTimers(t);
  let clock = 0;
  let requestCount = 0;
  const environment = createTestEnvironment({
    now: () => clock,
    fetchFn: async () => {
      requestCount += 1;
      clock += requestCount <= 2 ? 200 : 50;
      return { ok: true };
    },
  });
  const monitor = createNetworkMonitor(environment.options);

  monitor.start();
  await flushPromises();
  assert.equal(monitor.getState().latestMs, 200);
  assert.deepEqual(monitor.getState().samples, []);
  assert.equal(monitor.getState().probeIntervalMs, 2000);

  t.mock.timers.tick(2000);
  await flushPromises();
  assert.equal(requestCount, 2);
  assert.equal(monitor.getState().latestMs, 200);
  assert.deepEqual(monitor.getState().samples, [200]);
  assert.equal(monitor.getState().probeIntervalMs, 1000);

  t.mock.timers.tick(1000);
  await flushPromises();
  assert.equal(requestCount, 3);
  assert.equal(monitor.getState().latestMs, 50);
  assert.equal(monitor.getState().probeIntervalMs, 2000);

  t.mock.timers.tick(1999);
  await flushPromises();
  assert.equal(requestCount, 3);
  t.mock.timers.tick(1);
  await flushPromises();
  assert.equal(requestCount, 4);
  monitor.stop();
});

test("formats the current probe interval for the banner", () => {
  assert.equal(formatProbeInterval(1000), "Probe every 1000 ms");
  assert.equal(formatProbeInterval(2000), "Probe every 2000 ms");
});
