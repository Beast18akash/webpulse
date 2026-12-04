export type OrderStatus =
  | "queued"
  | "sending"
  | "synced"
  | "failed"
  | "needs-confirmation";

export type OfflineOrder = {
  orderId: string;
  items: unknown[];
  total: number;
  createdAt: number;
  status: OrderStatus;
  attempts: number;
  confirmed?: boolean;
  lastError?: string;
  syncedAt?: number;
};

export type NewOrder = Pick<OfflineOrder, "orderId" | "items" | "total"> & {
  createdAt?: number;
};

export interface QueueStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: OfflineOrder): Promise<void>;
  del(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export type QueueDependencies = {
  store?: QueueStore;
  sendFn?: (order: OfflineOrder, signal: AbortSignal) => Promise<Response>;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  isOnline?: () => boolean;
  pingFn?: () => Promise<boolean>;
  window?: Pick<Window, "addEventListener" | "removeEventListener"> & {
    setInterval?: typeof setInterval;
    clearInterval?: typeof clearInterval;
  };
  document?: Pick<Document, "addEventListener" | "removeEventListener" | "hidden">;
  timeoutMs?: number;
  locks?: Pick<LockManager, "request"> | null;
};

export type FailureKind = "network" | "server" | "rejected";

export type SubmitResult =
  | { kind: "synced"; order: OfflineOrder }
  | { kind: "queued"; order: OfflineOrder }
  | { kind: "server-error"; retryable: true; order: OfflineOrder }
  | { kind: "rejected"; order: OfflineOrder }
  | { kind: "needs-confirmation"; order: OfflineOrder };

export type RetryResult =
  | { kind: "synced"; order: OfflineOrder }
  | { kind: "network-error"; order: OfflineOrder }
  | { kind: "server-error"; retryable: true; order: OfflineOrder }
  | { kind: "rejected"; order: OfflineOrder };

export type OfflineQueue = {
  enqueue: (order: NewOrder) => Promise<OfflineOrder>;
  submitOrder: (order: NewOrder) => Promise<SubmitResult>;
  sendWithRetry: (order: OfflineOrder | string) => Promise<RetryResult>;
  classifyFailure: (errorOrResponse: unknown) => Promise<FailureKind>;
  flush: () => Promise<void>;
  confirm: (orderId: string) => Promise<boolean>;
  discard: (orderId: string) => Promise<boolean>;
  subscribe: (listener: () => void) => () => void;
  list: () => Promise<OfflineOrder[]>;
  attachTriggers: () => () => void;
};

const STORE_PREFIX = "pulsecart-order:";
const MAX_RETRIES = 3;
const RETRY_DELAYS_MS = [1000, 2000, 4000];
const ORDER_MAX_AGE_MS = 48 * 60 * 60 * 1000;
const SYNCED_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 12_000;
const PING_INTERVAL_MS = 5000;

let idbKeyvalPromise: Promise<typeof import("idb-keyval")> | undefined;
let persistenceRequested = false;

function getIdbKeyval(): Promise<typeof import("idb-keyval")> {
  idbKeyvalPromise ??= import("idb-keyval");
  return idbKeyvalPromise;
}

const defaultStore: QueueStore = {
  async get(key) {
    return (await getIdbKeyval()).get(key);
  },
  async set(key, value) {
    await (await getIdbKeyval()).set(key, value);
  },
  async del(key) {
    await (await getIdbKeyval()).del(key);
  },
  async keys() {
    const storedKeys = await (await getIdbKeyval()).keys();
    return storedKeys.filter(
      (key): key is string =>
        typeof key === "string" && key.startsWith(STORE_PREFIX),
    );
  },
};

function orderKey(orderId: string): string {
  return `${STORE_PREFIX}${orderId}`;
}

function defaultIsOnline(): boolean {
  return typeof navigator === "undefined" ? true : (navigator.onLine ?? true);
}

async function defaultPing(): Promise<boolean> {
  const response = await fetch("/api/ping", {
    method: "HEAD",
    cache: "no-store",
  });
  return response.ok;
}

function defaultSend(
  order: OfflineOrder,
  signal: AbortSignal,
): Promise<Response> {
  return fetch("/api/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      orderId: order.orderId,
      items: order.items,
      total: order.total,
    }),
    signal,
  });
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function isResponse(value: unknown): value is Response {
  return (
    typeof value === "object" &&
    value !== null &&
    "status" in value &&
    "ok" in value
  );
}

function requestStoragePersistence(): void {
  if (persistenceRequested || typeof navigator === "undefined") {
    return;
  }

  const persist = navigator.storage?.persist;
  if (typeof persist !== "function") {
    return;
  }

  persistenceRequested = true;
  try {
    void persist.call(navigator.storage).catch((error: unknown) => {
      console.error("Could not request persistent offline storage.", error);
    });
  } catch (error) {
    console.error("Could not request persistent offline storage.", error);
  }
}

export function createOfflineQueue(
  dependencies: QueueDependencies = {},
): OfflineQueue {
  const store = dependencies.store ?? defaultStore;
  const sendFn = dependencies.sendFn ?? defaultSend;
  const now = dependencies.now ?? Date.now;
  const sleep = dependencies.sleep ?? defaultSleep;
  const isOnline = dependencies.isOnline ?? defaultIsOnline;
  const pingFn = dependencies.pingFn ?? defaultPing;
  const timeoutMs = dependencies.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const windowTarget =
    dependencies.window ??
    (typeof window === "undefined" ? undefined : window);
  const documentTarget =
    dependencies.document ??
    (typeof document === "undefined" ? undefined : document);
  const locks =
    dependencies.locks === undefined
      ? typeof navigator === "undefined"
        ? undefined
        : navigator.locks
      : dependencies.locks;

  const listeners = new Set<() => void>();
  const sendingOrderIds = new Set<string>();
  let flushPromise: Promise<void> | null = null;
  let detachTriggers: (() => void) | null = null;

  requestStoragePersistence();

  function notify(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  async function getOrder(orderId: string): Promise<OfflineOrder | undefined> {
    const value = await store.get(orderKey(orderId));
    return value as OfflineOrder | undefined;
  }

  async function saveOrder(order: OfflineOrder): Promise<OfflineOrder> {
    await store.set(orderKey(order.orderId), order);
    notify();
    return order;
  }

  async function list(): Promise<OfflineOrder[]> {
    const keys = await store.keys();
    const orders = await Promise.all(
      keys
        .filter((key) => key.startsWith(STORE_PREFIX))
        .map(async (key) => (await store.get(key)) as OfflineOrder | undefined),
    );
    return orders
      .filter((order): order is OfflineOrder => order !== undefined)
      .sort((left, right) => left.createdAt - right.createdAt);
  }

  async function classifyFailure(
    errorOrResponse: unknown,
  ): Promise<FailureKind> {
    if (isResponse(errorOrResponse)) {
      if (
        errorOrResponse.status >= 400 &&
        errorOrResponse.status < 500 &&
        errorOrResponse.status !== 408 &&
        errorOrResponse.status !== 429
      ) {
        return "rejected";
      }
      return "server";
    }
    if (errorOrResponse instanceof TypeError || !isOnline()) {
      return "network";
    }

    try {
      return (await pingFn()) ? "server" : "network";
    } catch {
      return "network";
    }
  }

  async function attemptSend(
    order: OfflineOrder,
  ): Promise<
    | { kind: "synced"; order: OfflineOrder }
    | { kind: "failed"; failure: FailureKind; order: OfflineOrder }
  > {
    const sendingOrder: OfflineOrder = {
      ...order,
      status: "sending",
      attempts: order.attempts + 1,
      lastError: undefined,
    };
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        controller.abort();
        const error = new Error("Order request timed out.");
        error.name = "AbortError";
        reject(error);
      }, timeoutMs);
    });

    sendingOrderIds.add(order.orderId);
    try {
      await saveOrder(sendingOrder);
      const response = await Promise.race([
        sendFn(sendingOrder, controller.signal),
        timeout,
      ]);
      if (response.ok) {
        const syncedOrder: OfflineOrder = {
          ...sendingOrder,
          status: "synced",
          syncedAt: now(),
          lastError: undefined,
        };
        await saveOrder(syncedOrder);
        return { kind: "synced", order: syncedOrder };
      }

      return {
        kind: "failed",
        failure: await classifyFailure(response),
        order: {
          ...sendingOrder,
          status: "failed",
          lastError: `Checkout returned HTTP ${response.status}.`,
        },
      };
    } catch (error) {
      return {
        kind: "failed",
        failure: await classifyFailure(error),
        order: {
          ...sendingOrder,
          status: "failed",
          lastError: errorMessage(error),
        },
      };
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
      sendingOrderIds.delete(order.orderId);
    }
  }

  async function enqueue(order: NewOrder): Promise<OfflineOrder> {
    const existing = await getOrder(order.orderId);
    if (existing) {
      return existing;
    }

    return saveOrder({
      orderId: order.orderId,
      items: order.items,
      total: order.total,
      createdAt: order.createdAt ?? now(),
      status: "queued",
      attempts: 0,
    });
  }

  async function submitOrder(order: NewOrder): Promise<SubmitResult> {
    const existing = await getOrder(order.orderId);
    if (existing?.status === "synced") {
      return { kind: "synced", order: existing };
    }
    if (existing?.status === "needs-confirmation") {
      return { kind: "needs-confirmation", order: existing };
    }

    const queuedOrder = existing ?? (await enqueue(order));
    const result = await attemptSend(queuedOrder);
    if (result.kind === "synced") {
      return result;
    }

    const savedOrder: OfflineOrder = {
      ...result.order,
      status: result.failure === "network" ? "queued" : "failed",
    };
    await saveOrder(savedOrder);
    if (result.failure === "network") {
      return { kind: "queued", order: savedOrder };
    }
    if (result.failure === "rejected") {
      return { kind: "rejected", order: savedOrder };
    }
    return { kind: "server-error", retryable: true, order: savedOrder };
  }

  async function sendWithRetry(
    orderOrId: OfflineOrder | string,
  ): Promise<RetryResult> {
    let order =
      typeof orderOrId === "string"
        ? await getOrder(orderOrId)
        : await getOrder(orderOrId.orderId);
    if (!order) {
      throw new Error(
        `Cannot send order "${typeof orderOrId === "string" ? orderOrId : orderOrId.orderId}" because it is not stored.`,
      );
    }

    for (let retry = 0; retry <= MAX_RETRIES; retry += 1) {
      const result = await attemptSend(order);
      if (result.kind === "synced") {
        return result;
      }
      order = result.order;

      if (result.failure === "network") {
        const queuedOrder = await saveOrder({ ...order, status: "queued" });
        return { kind: "network-error", order: queuedOrder };
      }
      if (result.failure === "rejected") {
        const rejectedOrder = await saveOrder({ ...order, status: "failed" });
        return { kind: "rejected", order: rejectedOrder };
      }

      if (retry < MAX_RETRIES) {
        await sleep(RETRY_DELAYS_MS[retry]);
      }
    }

    const failedOrder = await saveOrder(order);
    return { kind: "server-error", retryable: true, order: failedOrder };
  }

  async function flushQueued(): Promise<void> {
    const storedOrders = await list();
    for (const order of storedOrders) {
      if (order.status === "sending" && !sendingOrderIds.has(order.orderId)) {
        await saveOrder({ ...order, status: "queued" });
      } else if (
        order.status === "synced" &&
        now() - (order.syncedAt ?? order.createdAt) > SYNCED_MAX_AGE_MS
      ) {
        await store.del(orderKey(order.orderId));
        notify();
      }
    }

    if (!isOnline()) {
      return;
    }

    const queuedOrders = (await list()).filter(
      (order) => order.status === "queued",
    );
    for (const order of queuedOrders) {
      if (
        order.confirmed !== true &&
        now() - order.createdAt > ORDER_MAX_AGE_MS
      ) {
        await saveOrder({ ...order, status: "needs-confirmation" });
        continue;
      }

      const result = await sendWithRetry(order);
      if (result.kind === "network-error") {
        break;
      }
    }
  }

  function flush(): Promise<void> {
    if (flushPromise) {
      return flushPromise;
    }

    const flushWork = locks
      ? locks.request("pulsecart-flush", { ifAvailable: true }, async (lock) => {
          if (lock) {
            await flushQueued();
          }
        })
      : flushQueued();
    flushPromise = Promise.resolve(flushWork).finally(() => {
      flushPromise = null;
    });
    return flushPromise;
  }

  async function confirm(orderId: string): Promise<boolean> {
    const order = await getOrder(orderId);
    if (!order || order.status !== "needs-confirmation") {
      return false;
    }
    await saveOrder({
      ...order,
      status: "queued",
      confirmed: true,
      lastError: undefined,
    });
    return true;
  }

  async function discard(orderId: string): Promise<boolean> {
    const order = await getOrder(orderId);
    if (!order) {
      return false;
    }
    await store.del(orderKey(orderId));
    notify();
    return true;
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function attachTriggers(): () => void {
    if (detachTriggers) {
      return detachTriggers;
    }

    const flushSafely = () => {
      void flush().catch((error: unknown) => {
        console.error("Could not flush offline orders.", error);
      });
    };
    const handleVisibilityChange: EventListener = () => {
      if (!documentTarget?.hidden) {
        flushSafely();
      }
    };
    const handleSuccessfulPing = async () => {
      const queuedOrders = (await list()).some(
        (order) => order.status === "queued",
      );
      if (!queuedOrders) {
        return;
      }

      try {
        if (await pingFn()) {
          flushSafely();
        }
      } catch {
        // A failed ping is not a flush trigger.
      }
    };

    windowTarget?.addEventListener("online", flushSafely);
    documentTarget?.addEventListener(
      "visibilitychange",
      handleVisibilityChange,
    );
    const setIntervalFn = windowTarget?.setInterval ?? setInterval;
    const clearIntervalFn = windowTarget?.clearInterval ?? clearInterval;
    const pingInterval = setIntervalFn(() => {
      void handleSuccessfulPing().catch((error: unknown) => {
        console.error("Could not check for queued orders.", error);
      });
    }, PING_INTERVAL_MS);

    let attached = true;
    detachTriggers = () => {
      if (!attached) {
        return;
      }
      attached = false;
      windowTarget?.removeEventListener("online", flushSafely);
      documentTarget?.removeEventListener(
        "visibilitychange",
        handleVisibilityChange,
      );
      clearIntervalFn(pingInterval);
      detachTriggers = null;
    };
    return detachTriggers;
  }

  return {
    enqueue,
    submitOrder,
    sendWithRetry,
    classifyFailure,
    flush,
    confirm,
    discard,
    subscribe,
    list,
    attachTriggers,
  };
}
