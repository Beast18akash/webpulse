import assert from "node:assert/strict";
import test from "node:test";
import { createOfflineQueue } from "../lib/offlineQueue.ts";

function createMemoryStore(initial = new Map()) {
  const records = initial;
  return {
    records,
    async get(key) {
      return records.get(key);
    },
    async set(key, value) {
      records.set(key, structuredClone(value));
    },
    async del(key) {
      records.delete(key);
    },
    async keys() {
      return [...records.keys()];
    },
  };
}

function newOrder(orderId, createdAt = 1000) {
  return {
    orderId,
    items: [{ productId: "tea", quantity: 1 }],
    total: 25,
    createdAt,
  };
}

function successfulResponse() {
  return new Response(JSON.stringify({ status: "confirmed" }), { status: 200 });
}

function makeQueue(dependencies = {}) {
  return createOfflineQueue({
    now: () => 10_000,
    locks: {
      request: (_name, options, callback) =>
        callback(options.ifAvailable ? { name: "test-lock" } : null),
    },
    ...dependencies,
  });
}

test("enqueue is idempotent by order ID", async () => {
  const store = createMemoryStore();
  const queue = makeQueue({ store, now: () => 2000 });

  const first = await queue.enqueue(newOrder("same", 1000));
  const second = await queue.enqueue({ ...newOrder("same", 500), total: 99 });

  assert.deepEqual(second, first);
  assert.equal((await queue.list()).length, 1);
  assert.equal(second.total, 25);
});

test("a network failure queues the order", async () => {
  const queue = makeQueue({
    store: createMemoryStore(),
    sendFn: async () => {
      throw new TypeError("Failed to fetch");
    },
    pingFn: async () => true,
  });

  const result = await queue.submitOrder(newOrder("offline"));

  assert.equal(result.kind, "queued");
  assert.equal(result.order.status, "queued");
  assert.equal(result.order.attempts, 1);
});

test("a 503 is returned as a server error and is not queued", async () => {
  const queue = makeQueue({
    store: createMemoryStore(),
    sendFn: async () => new Response("unavailable", { status: 503 }),
  });

  const result = await queue.submitOrder(newOrder("server-error"));

  assert.equal(result.kind, "server-error");
  assert.equal(result.retryable, true);
  assert.equal(result.order.status, "failed");
  assert.equal((await queue.list()).filter((order) => order.status === "queued").length, 0);
});

test("a timed-out send with a working ping is a server error, not queued", async () => {
  let pingCalls = 0;
  const queue = makeQueue({
    store: createMemoryStore(),
    timeoutMs: 2,
    isOnline: () => true,
    sendFn: (_order, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            const error = new Error("Request timed out.");
            error.name = "AbortError";
            reject(error);
          },
          { once: true },
        );
      }),
    pingFn: async () => {
      pingCalls += 1;
      return true;
    },
  });

  const result = await queue.submitOrder(newOrder("slow"));

  assert.equal(result.kind, "server-error");
  assert.equal(result.order.status, "failed");
  assert.equal(pingCalls, 1);
});

test("sendWithRetry uses exact backoff delays and one order ID", async () => {
  const attempts = [];
  const waits = [];
  const queue = makeQueue({
    store: createMemoryStore(),
    sendFn: async (order) => {
      attempts.push(order.orderId);
      return new Response("unavailable", { status: 503 });
    },
    now: () => 5000,
    sleep: async (milliseconds) => waits.push(milliseconds),
  });
  const order = await queue.enqueue(newOrder("retry-same-id"));

  const result = await queue.sendWithRetry(order);

  assert.equal(result.kind, "server-error");
  assert.equal(attempts.length, 4);
  assert.deepEqual(new Set(attempts), new Set(["retry-same-id"]));
  assert.deepEqual(waits, [1000, 2000, 4000]);
});

test("sendWithRetry retries HTTP 429 responses", async () => {
  const waits = [];
  let attempts = 0;
  const queue = makeQueue({
    store: createMemoryStore(),
    sendFn: async () => {
      attempts += 1;
      return new Response("too many requests", { status: 429 });
    },
    sleep: async (milliseconds) => waits.push(milliseconds),
  });
  const order = await queue.enqueue(newOrder("rate-limited"));

  const result = await queue.sendWithRetry(order);

  assert.equal(result.kind, "server-error");
  assert.equal(attempts, 4);
  assert.deepEqual(waits, [1000, 2000, 4000]);
});

test("sendWithRetry retries HTTP 408 responses", async () => {
  const waits = [];
  let attempts = 0;
  const queue = makeQueue({
    store: createMemoryStore(),
    sendFn: async () => {
      attempts += 1;
      return new Response("request timeout", { status: 408 });
    },
    sleep: async (milliseconds) => waits.push(milliseconds),
  });
  const order = await queue.enqueue(newOrder("request-timeout"));

  const result = await queue.sendWithRetry(order);

  assert.equal(result.kind, "server-error");
  assert.equal(attempts, 4);
  assert.deepEqual(waits, [1000, 2000, 4000]);
});

test("HTTP 400 is rejected once without retry or backoff", async () => {
  const waits = [];
  let attempts = 0;
  const queue = makeQueue({
    store: createMemoryStore(),
    sendFn: async () => {
      attempts += 1;
      return new Response("invalid order", { status: 400 });
    },
    sleep: async (milliseconds) => waits.push(milliseconds),
  });
  const order = await queue.enqueue(newOrder("rejected"));

  const result = await queue.sendWithRetry(order);

  assert.equal(result.kind, "rejected");
  assert.equal(result.order.status, "failed");
  assert.match(result.order.lastError, /HTTP 400/);
  assert.equal(attempts, 1);
  assert.deepEqual(waits, []);
});

test("submitOrder returns rejected for HTTP 400", async () => {
  const queue = makeQueue({
    store: createMemoryStore(),
    sendFn: async () => new Response("invalid order", { status: 400 }),
  });

  const result = await queue.submitOrder(newOrder("submit-rejected"));

  assert.equal(result.kind, "rejected");
  assert.equal(result.order.status, "failed");
  assert.match(result.order.lastError, /HTTP 400/);
});

test("overlapping flush calls send each order only once at a time", async () => {
  let sendCount = 0;
  let releaseSend;
  const sendGate = new Promise((resolve) => {
    releaseSend = resolve;
  });
  const queue = makeQueue({
    store: createMemoryStore(),
    sendFn: async () => {
      sendCount += 1;
      await sendGate;
      return successfulResponse();
    },
    sleep: async () => {},
  });
  await queue.enqueue(newOrder("one"));
  await queue.enqueue(newOrder("two", 2000));

  const firstFlush = queue.flush();
  const secondFlush = queue.flush();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sendCount, 1);
  releaseSend();
  await Promise.all([firstFlush, secondFlush]);

  assert.equal(sendCount, 2);
  assert.ok((await queue.list()).every((order) => order.status === "synced"));
});

test("a fresh queue recovers a stuck sending order and sends it once", async () => {
  const store = createMemoryStore();
  store.records.set("pulsecart-order:stuck", {
    ...newOrder("stuck"),
    status: "sending",
    attempts: 1,
  });
  let sends = 0;
  const queue = makeQueue({
    store,
    sendFn: async () => {
      sends += 1;
      return successfulResponse();
    },
  });

  await queue.flush();

  assert.equal(sends, 1);
  assert.equal((await queue.list())[0].status, "synced");
});

test("flush stops on a network failure and leaves later orders queued", async () => {
  const store = createMemoryStore();
  let sendCount = 0;
  const queue = makeQueue({
    store,
    isOnline: () => true,
    sendFn: async () => {
      sendCount += 1;
      throw new TypeError("Network unavailable");
    },
  });
  await queue.enqueue(newOrder("first"));
  await queue.enqueue(newOrder("second", 2000));

  await queue.flush();

  const orders = await queue.list();
  assert.equal(sendCount, 1);
  assert.deepEqual(
    orders.map((order) => order.status),
    ["queued", "queued"],
  );
  assert.equal(orders[0].attempts, 1);
  assert.equal(orders[1].attempts, 0);
});

test("flush deletes synced orders older than 24 hours", async () => {
  const store = createMemoryStore();
  const now = 24 * 60 * 60 * 1000 + 5000;
  store.records.set("pulsecart-order:old-synced", {
    ...newOrder("old-synced", 1000),
    status: "synced",
    attempts: 1,
    syncedAt: 1000,
  });
  store.records.set("pulsecart-order:recent-synced", {
    ...newOrder("recent-synced"),
    status: "synced",
    attempts: 1,
    syncedAt: now - 1000,
  });
  const queue = makeQueue({ store, now: () => now });

  await queue.flush();

  assert.deepEqual(
    (await queue.list()).map((order) => order.orderId),
    ["recent-synced"],
  );
});

test("orders older than 48 hours require confirmation and can be discarded", async () => {
  const store = createMemoryStore();
  let sends = 0;
  const now = 48 * 60 * 60 * 1000 + 5000;
  const queue = makeQueue({
    store,
    now: () => now,
    sendFn: async () => {
      sends += 1;
      return successfulResponse();
    },
  });
  await queue.enqueue(newOrder("old", 1000));

  await queue.flush();
  assert.equal(sends, 0);
  assert.equal((await queue.list())[0].status, "needs-confirmation");

  assert.equal(await queue.confirm("old"), true);
  assert.equal((await queue.list())[0].status, "queued");
  assert.equal(await queue.discard("old"), true);
  assert.deepEqual(await queue.list(), []);
});

test("confirmed orders older than 48 hours flush to synced", async () => {
  const store = createMemoryStore();
  let sends = 0;
  const now = 48 * 60 * 60 * 1000 + 5000;
  const queue = makeQueue({
    store,
    now: () => now,
    sendFn: async () => {
      sends += 1;
      return successfulResponse();
    },
  });
  await queue.enqueue(newOrder("confirmed-old", 1000));

  await queue.flush();
  assert.equal((await queue.list())[0].status, "needs-confirmation");

  assert.equal(await queue.confirm("confirmed-old"), true);
  assert.equal((await queue.list())[0].confirmed, true);
  await queue.flush();

  const order = (await queue.list())[0];
  assert.equal(sends, 1);
  assert.equal(order.status, "synced");
  assert.equal(order.confirmed, true);
});

test("a new queue instance over the same store sees persisted orders", async () => {
  const store = createMemoryStore();
  const firstQueue = makeQueue({ store, now: () => 1234 });
  const saved = await firstQueue.enqueue(newOrder("reload"));
  const reloadedQueue = makeQueue({ store });

  assert.deepEqual(await reloadedQueue.list(), [saved]);
});

test("attachTriggers registers once and flushes on a successful ping", async () => {
  const windowTarget = makeTarget();
  const documentTarget = makeTarget();
  const intervals = [];
  const cleared = [];
  let sendCount = 0;
  windowTarget.setInterval = (callback, delay) => {
    const interval = { callback, delay };
    intervals.push(interval);
    return interval;
  };
  windowTarget.clearInterval = (interval) => cleared.push(interval);
  const queue = makeQueue({
    store: createMemoryStore(),
    sendFn: async () => {
      sendCount += 1;
      return successfulResponse();
    },
    window: windowTarget,
    document: documentTarget,
    pingFn: async () => true,
  });
  await queue.enqueue(newOrder("ping-trigger"));

  const detachFirst = queue.attachTriggers();
  const detachSecond = queue.attachTriggers();

  assert.equal(detachFirst, detachSecond);
  assert.equal(windowTarget.listenerCount("online"), 1);
  assert.equal(documentTarget.listenerCount("visibilitychange"), 1);
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].delay, 5000);
  intervals[0].callback();
  await waitForAsyncWork();
  assert.equal(sendCount, 1);

  detachFirst();
  detachSecond();
  assert.equal(windowTarget.listenerCount("online"), 0);
  assert.equal(documentTarget.listenerCount("visibilitychange"), 0);
  assert.deepEqual(cleared, [intervals[0]]);
});

test("the periodic ping check skips an empty queue", async () => {
  const windowTarget = makeTarget();
  const documentTarget = makeTarget();
  let pingCalls = 0;
  windowTarget.setInterval = (callback, delay) => {
    const interval = { callback, delay };
    windowTarget.intervals.push(interval);
    return interval;
  };
  windowTarget.clearInterval = () => {};
  const queue = makeQueue({
    store: createMemoryStore(),
    window: windowTarget,
    document: documentTarget,
    pingFn: async () => {
      pingCalls += 1;
      return true;
    },
  });

  const detach = queue.attachTriggers();
  windowTarget.intervals?.[0]?.callback();
  await waitForAsyncWork();

  assert.equal(pingCalls, 0);
  detach();
});

test("flush syncs queued orders when locks is null", async () => {
  let sends = 0;
  const queue = makeQueue({
    store: createMemoryStore(),
    locks: null,
    sendFn: async () => {
      sends += 1;
      return successfulResponse();
    },
  });
  await queue.enqueue(newOrder("no-lock-support"));

  await queue.flush();

  assert.equal(sends, 1);
  assert.equal((await queue.list())[0].status, "synced");
});

test("flush runs only when the optional cross-tab lock is granted", async () => {
  const store = createMemoryStore();
  const requests = [];
  let sends = 0;
  const queue = makeQueue({
    store,
    locks: {
      request: async (name, options, callback) => {
        requests.push({ name, options });
        return callback(null);
      },
    },
    sendFn: async () => {
      sends += 1;
      return successfulResponse();
    },
  });
  await queue.enqueue(newOrder("lock-protected"));

  await queue.flush();

  assert.deepEqual(requests, [
    { name: "pulsecart-flush", options: { ifAvailable: true } },
  ]);
  assert.equal(sends, 0);
  assert.equal((await queue.list())[0].status, "queued");
});

function makeTarget() {
  const listeners = new Map();
  const intervals = [];
  return {
    addEventListener(type, listener) {
      const current = listeners.get(type) ?? new Set();
      current.add(listener);
      listeners.set(type, current);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
    intervals,
    dispatch(type) {
      for (const listener of listeners.get(type) ?? []) {
        listener(new Event(type));
      }
    },
    setInterval: undefined,
    clearInterval: undefined,
  };
}

async function waitForAsyncWork() {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setImmediate(resolve));
}
