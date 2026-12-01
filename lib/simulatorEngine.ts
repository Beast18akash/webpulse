import {
  initialPredictorState,
  predict,
  type PredictorState,
  type Risk,
} from "./dropPredictor";
import {
  createMetrics,
  wrapFetch,
  type Metrics,
} from "./metrics";
import {
  createOfflineQueue,
  type OfflineOrder,
  type QueueStore,
} from "./offlineQueue";
import {
  createSimulatedFetch,
  getCondition,
  type FetchFunction,
  type NetworkState,
  type SimulatedSleep,
} from "./simulatedNetwork";

export type SimulatorSide = "standard" | "pro";
export type RequestTag = "user" | "background";

export type SimulationProduct = {
  id: string;
  hdImage: string;
  liteImage: string;
};

export type SimulationScenario = {
  products: SimulationProduct[];
  detailProductIds: string[];
  durationMs: number;
  sampleIntervalMs: number;
  pollIntervalMs: number;
  detailOpenAtMs: number;
  checkoutAtMs: number;
  productsPath: string;
  productPathPrefix: string;
  detailPathPrefix: string;
  pingPath: string;
  checkoutPath: string;
};

export type SimulationOptions = {
  baseFetch?: FetchFunction;
  now?: () => number;
  sleep?: SimulatedSleep;
  seed?: number;
  scenario?: Partial<SimulationScenario>;
};

export type SimulationTimelinePoint = {
  tMs: number;
  state: NetworkState;
  latencyMs: number | null;
  risk: Risk;
};

export type SimulationRequestRecord = {
  requestId: string;
  url: string;
  tag: RequestTag;
  tMs: number;
  pollPaused: boolean;
};

export type SimulationSideResult = {
  requests: number;
  failedUserRequests: number;
  failedBackgroundRequests: number;
  bytes: number;
  timeToUsable: number | null;
  ordersSaved: number;
  ordersLost: number;
  finalOrderStatus: string | null;
  highRiskAtMs: number | null;
  leadTimeSeconds: number | null;
  timeline: SimulationTimelinePoint[];
  requestLog: SimulationRequestRecord[];
};

export type SimulationResult = {
  standard: SimulationSideResult;
  pro: SimulationSideResult;
};

const DEFAULT_PRODUCTS: SimulationProduct[] = [
  { id: "smartphone", hdImage: "/products/smartphone-hd.svg", liteImage: "/products/smartphone-lite.svg" },
  { id: "wireless-earbuds", hdImage: "/products/wireless-earbuds-hd.svg", liteImage: "/products/wireless-earbuds-lite.svg" },
  { id: "bluetooth-speaker", hdImage: "/products/bluetooth-speaker-hd.svg", liteImage: "/products/bluetooth-speaker-lite.svg" },
  { id: "power-bank", hdImage: "/products/power-bank-hd.svg", liteImage: "/products/power-bank-lite.svg" },
  { id: "smart-watch", hdImage: "/products/smart-watch-hd.svg", liteImage: "/products/smart-watch-lite.svg" },
  { id: "basmati-rice", hdImage: "/products/basmati-rice-hd.svg", liteImage: "/products/basmati-rice-lite.svg" },
  { id: "whole-wheat-atta", hdImage: "/products/whole-wheat-atta-hd.svg", liteImage: "/products/whole-wheat-atta-lite.svg" },
  { id: "sunflower-oil", hdImage: "/products/sunflower-oil-hd.svg", liteImage: "/products/sunflower-oil-lite.svg" },
  { id: "assam-tea", hdImage: "/products/assam-tea-hd.svg", liteImage: "/products/assam-tea-lite.svg" },
  { id: "digestive-biscuits", hdImage: "/products/digestive-biscuits-hd.svg", liteImage: "/products/digestive-biscuits-lite.svg" },
];

const DEFAULT_SCENARIO: SimulationScenario = {
  products: DEFAULT_PRODUCTS,
  detailProductIds: DEFAULT_PRODUCTS.slice(0, 3).map(({ id }) => id),
  durationMs: 15_000,
  sampleIntervalMs: 500,
  pollIntervalMs: 2000,
  detailOpenAtMs: 5000,
  checkoutAtMs: 10_000,
  productsPath: "/api/products",
  productPathPrefix: "/api/products/",
  detailPathPrefix: "/product/",
  pingPath: "/api/ping",
  checkoutPath: "/api/checkout",
};

type ScheduledWait = {
  dueAt: number;
  resolve: () => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal | null;
  onAbort?: () => void;
};

function createSimulationClock(
  startedAt: number,
  realSleep: SimulatedSleep,
) {
  let elapsedMs = 0;
  const scheduled = new Set<ScheduledWait>();

  function sleep(milliseconds: number, signal?: AbortSignal | null) {
    if (signal?.aborted) {
      return Promise.reject(
        new DOMException("The operation was aborted.", "AbortError"),
      );
    }
    if (milliseconds <= 0) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const wait: ScheduledWait = {
        dueAt: elapsedMs + milliseconds,
        resolve,
        reject,
        signal,
      };
      wait.onAbort = () => {
        scheduled.delete(wait);
        reject(new DOMException("The operation was aborted.", "AbortError"));
      };
      signal?.addEventListener("abort", wait.onAbort, { once: true });
      scheduled.add(wait);
    });
  }

  async function advanceTo(targetMs: number): Promise<void> {
    while (true) {
      const nextDue = Math.min(
        ...[...scheduled].map(({ dueAt }) => dueAt),
        Number.POSITIVE_INFINITY,
      );
      if (nextDue <= targetMs) {
        if (nextDue > elapsedMs) {
          await realSleep(nextDue - elapsedMs);
          elapsedMs = nextDue;
        }

        const dueWaits = [...scheduled].filter(
          (wait) => wait.dueAt <= elapsedMs,
        );
        for (const wait of dueWaits) {
          scheduled.delete(wait);
          wait.signal?.removeEventListener("abort", wait.onAbort!);
          wait.resolve();
        }
        await drainMicrotasks();
        continue;
      }

      if (targetMs > elapsedMs) {
        await realSleep(targetMs - elapsedMs);
        elapsedMs = targetMs;
      }
      await drainMicrotasks();
      if (![...scheduled].some(({ dueAt }) => dueAt <= targetMs)) {
        return;
      }
    }
  }

  async function drain(): Promise<void> {
    await drainMicrotasks();
    while (scheduled.size > 0) {
      const nextDue = Math.min(...[...scheduled].map(({ dueAt }) => dueAt));
      await advanceTo(nextDue);
    }
    await drainMicrotasks();
  }

  async function drainMicrotasks(): Promise<void> {
    for (let index = 0; index < 8; index += 1) {
      await Promise.resolve();
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    for (let index = 0; index < 8; index += 1) {
      await Promise.resolve();
    }
  }

  return {
    now: () => startedAt + elapsedMs,
    elapsed: () => elapsedMs,
    sleep,
    advanceTo,
    drain,
  };
}

function createMemoryStore(): QueueStore {
  const records = new Map<string, OfflineOrder>();
  return {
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

function validateScenario(scenario: SimulationScenario): void {
  if (
    scenario.durationMs <= 0 ||
    scenario.sampleIntervalMs <= 0 ||
    scenario.pollIntervalMs <= 0 ||
    scenario.detailOpenAtMs < 0 ||
    scenario.checkoutAtMs < 0
  ) {
    throw new Error("Simulation scenario timings must be positive.");
  }
  if (scenario.products.length === 0) {
    throw new Error("The simulation scenario needs at least one product.");
  }
  if (scenario.detailProductIds.some((id) => !scenario.products.some((product) => product.id === id))) {
    throw new Error("Every detail product ID must exist in the scenario products.");
  }
}

type SideState = {
  name: SimulatorSide;
  metrics: Metrics;
  store: QueueStore;
  queue?: ReturnType<typeof createOfflineQueue>;
  requestLog: SimulationRequestRecord[];
  timeline: SimulationTimelinePoint[];
  requestNumber: number;
  failedUserRequests: number;
  failedBackgroundRequests: number;
  pollPaused: boolean;
  liteImages: boolean;
  prefetched: boolean;
  samples: Array<number | null>;
  predictorState: PredictorState;
  risk: Risk;
  highRiskAtMs: number | null;
  ordersSaved: number;
  ordersLost: number;
  finalOrderStatus: string | null;
  timeToUsable: number | null;
};

export async function runSimulation(
  options: SimulationOptions = {},
): Promise<SimulationResult> {
  const scenario: SimulationScenario = {
    ...DEFAULT_SCENARIO,
    ...options.scenario,
    products: options.scenario?.products ?? DEFAULT_SCENARIO.products,
    detailProductIds:
      options.scenario?.detailProductIds ??
      DEFAULT_SCENARIO.detailProductIds,
  };
  validateScenario(scenario);

  const startedAt = (options.now ?? Date.now)();
  const clock = createSimulationClock(
    startedAt,
    options.sleep ??
      ((milliseconds) =>
        new Promise((resolve) => setTimeout(resolve, milliseconds))),
  );
  const seed = options.seed ?? 1;
  const baseFetch =
    options.baseFetch ??
    ((input: RequestInfo | URL, init?: RequestInit) =>
      globalThis.fetch(input, init));
  const sides: Record<SimulatorSide, SideState> = {
    standard: createSideState("standard"),
    pro: createSideState("pro"),
  };
  const pendingTasks = new Set<Promise<void>>();

  function createSideState(name: SimulatorSide): SideState {
    return {
      name,
      metrics: createMetrics(),
      store: createMemoryStore(),
      requestLog: [],
      timeline: [],
      requestNumber: 0,
      failedUserRequests: 0,
      failedBackgroundRequests: 0,
      pollPaused: false,
      liteImages: false,
      prefetched: false,
      samples: [],
      predictorState: initialPredictorState(),
      risk: "LOW",
      highRiskAtMs: null,
      ordersSaved: 0,
      ordersLost: 0,
      finalOrderStatus: null,
      timeToUsable: null,
    };
  }

  function trackTask(task: Promise<void>): void {
    const tracked = task.catch(() => {});
    pendingTasks.add(tracked);
    void tracked.then(() => pendingTasks.delete(tracked));
  }

  function createMeasuredFetch(side: SideState) {
    const simulatedFetch = createSimulatedFetch(
      baseFetch,
      () => clock.elapsed(),
      seed,
      clock.sleep,
    );
    return wrapFetch(side.metrics, simulatedFetch as typeof fetch);
  }

  const measuredFetches: Record<SimulatorSide, typeof fetch> = {
    standard: createMeasuredFetch(sides.standard),
    pro: createMeasuredFetch(sides.pro),
  };

  async function request(
    side: SideState,
    path: string,
    tag: RequestTag,
    init: RequestInit = {},
  ): Promise<Response> {
    side.requestNumber += 1;
    const requestId = `${side.name}-${side.requestNumber}`;
    const headers = new Headers(init.headers);
    headers.set("X-Request-ID", requestId);
    headers.set("X-Request-Tag", tag);
    side.requestLog.push({
      requestId,
      url: path,
      tag,
      tMs: clock.elapsed(),
      pollPaused: side.pollPaused,
    });

    try {
      const response = await measuredFetches[side.name](path, {
        ...init,
        headers,
      });
      if (!response.ok) {
        recordFailure(side, tag);
      }
      return response;
    } catch (error) {
      recordFailure(side, tag);
      throw error;
    }
  }

  function recordFailure(side: SideState, tag: RequestTag): void {
    if (tag === "user") {
      side.failedUserRequests += 1;
    } else {
      side.failedBackgroundRequests += 1;
    }
  }

  function startHomeLoad(side: SideState): void {
    const homeRequests = [
      request(side, scenario.productsPath, "user"),
      ...scenario.products.map((product) =>
        request(side, product.hdImage, "user"),
      ),
    ];
    const homeTask = Promise.allSettled(homeRequests).then((results) => {
      const usable = results.every(
        (result) => result.status === "fulfilled" && result.value.ok,
      );
      if (usable && side.timeToUsable === null) {
        side.timeToUsable = clock.elapsed();
        side.metrics.markUsable();
      }
    });
    trackTask(homeTask);
  }

  function startPoll(side: SideState): void {
    if (side.pollPaused) {
      return;
    }
    trackTask(
      request(side, scenario.productsPath, "background").then(() => {}),
    );
  }

  function startProductDetails(side: SideState): void {
    for (const id of scenario.detailProductIds) {
      const product = scenario.products.find((item) => item.id === id)!;
      const image = side.name === "pro" && side.liteImages
        ? product.liteImage
        : product.hdImage;
      const detailRequests = [
        request(side, `${scenario.productPathPrefix}${id}`, "user"),
        request(side, image, "user"),
      ];
      trackTask(Promise.allSettled(detailRequests).then(() => {}));
    }
  }

  function startPrefetch(side: SideState): void {
    if (
      side.name !== "pro" ||
      side.prefetched ||
      getCondition(clock.elapsed()).state === "OFFLINE"
    ) {
      return;
    }
    side.prefetched = true;
    for (const id of scenario.detailProductIds) {
      trackTask(
        request(
          side,
          `${scenario.detailPathPrefix}${id}`,
          "background",
        ).then(() => {}),
      );
    }
  }

  function updateRisk(side: SideState, sample: number | null): void {
    const previousRisk = side.risk;
    side.samples.push(sample);
    side.samples = side.samples.slice(-6);
    const prediction = predict(
      side.samples,
      side.predictorState,
      clock.elapsed(),
      scenario.sampleIntervalMs,
    );
    side.predictorState = prediction.next;
    side.risk = prediction.risk;

    if (side.risk === "HIGH" && side.highRiskAtMs === null) {
      side.highRiskAtMs = clock.elapsed();
    }
    if (side.risk === "MEDIUM" || side.risk === "HIGH") {
      side.liteImages = true;
      side.pollPaused = true;
      startPrefetch(side);
    } else if (side.risk === "LOW" && previousRisk !== "LOW") {
      side.liteImages = false;
      side.pollPaused = false;
    }
  }

  function startProbe(side: SideState, sampleAtMs: number): void {
    if (side.name !== "pro") {
      const condition = getCondition(sampleAtMs);
      side.timeline.push({
        tMs: sampleAtMs,
        state: condition.state,
        latencyMs: condition.latencyMs,
        risk: "LOW",
      });
      return;
    }

    const requestStartedAt = clock.elapsed();
    const initialCondition = getCondition(requestStartedAt);
    const probeTask = request(side, scenario.pingPath, "background")
      .then(() => {
        const sampledAtMs = clock.elapsed();
        const sample = Math.max(0, sampledAtMs - requestStartedAt);
        const condition = getCondition(sampledAtMs);
        updateRisk(side, sample);
        side.timeline.push({
          tMs: sampledAtMs,
          state: condition.state,
          latencyMs: sample,
          risk: side.risk,
        });
        if (
          sampleAtMs >= 12_000 &&
          initialCondition.state === "4G" &&
          side.queue
        ) {
          return side.queue.flush();
        }
      })
      .catch(() => {
        const sampledAtMs = clock.elapsed();
        const condition = getCondition(sampledAtMs);
        updateRisk(side, null);
        side.timeline.push({
          tMs: sampledAtMs,
          state: condition.state,
          latencyMs: null,
          risk: side.risk,
        });
      });
    trackTask(probeTask);
  }

  async function checkoutStandard(side: SideState): Promise<void> {
    const checkoutRequest: RequestInit = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderId: "sim-standard-order",
        items: [{ id: "smartphone", qty: 1 }],
        total: 14_999,
      }),
    };

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await request(
          side,
          scenario.checkoutPath,
          "user",
          checkoutRequest,
        );
        if (response.status < 500 || attempt === 1) {
          if (response.ok) {
            side.finalOrderStatus = "confirmed";
          } else {
            side.finalOrderStatus = "lost";
            side.ordersLost = 1;
          }
          return;
        }
      } catch {
        if (attempt === 1) {
          side.finalOrderStatus = "lost";
          side.ordersLost = 1;
          return;
        }
      }

      await clock.sleep(500);
    }
  }

  function createSimulationLocks(): Pick<LockManager, "request"> {
    const lock = {
      name: "pulsecart-flush",
      mode: "exclusive",
    } as Lock;
    const request: Pick<LockManager, "request">["request"] = async <T>(
      _name: string,
      optionsOrCallback: LockOptions | LockGrantedCallback<T>,
      callback?: LockGrantedCallback<T>,
    ) => {
      const grant = typeof optionsOrCallback === "function"
        ? optionsOrCallback
        : callback;
      if (!grant) {
        throw new Error("The simulator lock callback is missing.");
      }
      return grant(lock);
    };
    return {
      request,
    };
  }

  function configureProQueue(side: SideState): void {
    side.queue = createOfflineQueue({
      store: side.store,
      now: clock.now,
      sleep: clock.sleep,
      isOnline: () => getCondition(clock.elapsed()).state !== "OFFLINE",
      pingFn: async () => getCondition(clock.elapsed()).state !== "OFFLINE",
      locks: createSimulationLocks(),
      timeoutMs: 12_000,
      sendFn: (order, signal) =>
        request(side, scenario.checkoutPath, "user", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            orderId: order.orderId,
            items: order.items,
            total: order.total,
          }),
          signal,
        }),
    });
  }

  function startProCheckout(side: SideState): void {
    if (!side.queue) {
      throw new Error("The Pro simulator queue was not initialized.");
    }
    const checkoutTask = side.queue
      .submitOrder({
        orderId: "sim-pro-order",
        items: [{ id: "smartphone", qty: 1 }],
        total: 14_999,
      })
      .then((result) => {
        if (result.kind === "queued" || result.kind === "synced") {
          side.ordersSaved = 1;
        }
      })
      .catch((error: unknown) => {
        console.error("Pro simulator checkout failed.", error);
      });
    trackTask(checkoutTask);
  }

  configureProQueue(sides.pro);
  startHomeLoad(sides.standard);
  startHomeLoad(sides.pro);

  for (
    let sampleAtMs = 0;
    sampleAtMs < scenario.durationMs;
    sampleAtMs += scenario.sampleIntervalMs
  ) {
    await clock.advanceTo(sampleAtMs);
    startProbe(sides.standard, sampleAtMs);
    startProbe(sides.pro, sampleAtMs);

    if (sampleAtMs > 0 && sampleAtMs % scenario.pollIntervalMs === 0) {
      startPoll(sides.standard);
      startPoll(sides.pro);
    }
    if (sampleAtMs === scenario.detailOpenAtMs) {
      startProductDetails(sides.standard);
      startProductDetails(sides.pro);
    }
    if (sampleAtMs === scenario.checkoutAtMs) {
      trackTask(checkoutStandard(sides.standard));
      startProCheckout(sides.pro);
    }
  }

  await clock.advanceTo(scenario.durationMs);
  await clock.drain();
  while (pendingTasks.size > 0) {
    await Promise.all([...pendingTasks]);
    await clock.drain();
  }

  const savedOrders = await sides.pro.queue!.list();
  const proOrder = savedOrders.find(
    (order) => order.orderId === "sim-pro-order",
  );
  sides.pro.finalOrderStatus = proOrder?.status ?? null;
  sides.pro.ordersSaved =
    proOrder && proOrder.status !== "failed" ? 1 : 0;
  sides.pro.ordersLost = proOrder?.status === "failed" ? 1 : 0;

  for (const side of Object.values(sides)) {
    side.timeline.sort((left, right) => left.tMs - right.tMs);
  }

  const standard = createSideResult(sides.standard, null);
  const pro = createSideResult(sides.pro, 9000);
  return { standard, pro };
}

function createSideResult(
  side: SideState,
  offlineAtMs: number | null,
): SimulationSideResult {
  return {
    requests: side.metrics.snapshot().requests,
    failedUserRequests: side.failedUserRequests,
    failedBackgroundRequests: side.failedBackgroundRequests,
    bytes: side.metrics.snapshot().bytes,
    timeToUsable: side.timeToUsable,
    ordersSaved: side.ordersSaved,
    ordersLost: side.ordersLost,
    finalOrderStatus: side.finalOrderStatus,
    highRiskAtMs: side.highRiskAtMs,
    leadTimeSeconds:
      offlineAtMs !== null && side.highRiskAtMs !== null
        ? (offlineAtMs - side.highRiskAtMs) / 1000
        : null,
    timeline: side.timeline,
    requestLog: side.requestLog,
  };
}
