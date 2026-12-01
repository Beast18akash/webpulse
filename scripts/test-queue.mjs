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
  return createOfflineQueue({ now: () => 10_000, ...dependencies });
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

function makeTarget() {
  const listeners = new Map();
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
