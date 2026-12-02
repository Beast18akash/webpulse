import {
  initialPredictorState,
  predict,
  type PredictorState,
  type Risk,
} from "./dropPredictor";
import { createMetrics, wrapFetch, type Metrics } from "./metrics";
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
export type RequestTag = "user" | "background" | "probe";
export type ProbePolicy = "real" | "fast";

export type SimulationProduct = {
  id: string;
  hdImage: string;
  liteImage: string;
};

export type SimulationScenario = {
  products: SimulationProduct[];
  prefetchProductIds: string[];
  durationMs: number;
  pollIntervalMs: number;
  detailStartMs: number;
  detailIntervalMs: number;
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
  probePolicy?: ProbePolicy;
  scenario?: Partial<SimulationScenario>;
  onProgress?: (snapshot: SimulationProgressSnapshot) => void;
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
  completedAtMs: number;
  bytes: number;
  failed: boolean;
  pollPaused: boolean;
};

export type SimulationPageView = {
  path: string;
  startedAtMs: number;
  loadMs: number;
  failed: boolean;
};

export type PageViewStatistics = {
  viewCount: number;
  medianLoadMs: number | null;
  p95LoadMs: number | null;
  successOnlyMedianLoadMs: number | null;
  completedViews: number;
  failedViews: number;
};

export type SimulationSideResult = {
  requests: number;
  userRequests: number;
  backgroundRequests: number;
  failedUserRequests: number;
  failedBackgroundRequests: number;
  probeRequests: number;
  probeBytes: number;
  bytes: number;
  bytesIncludingProbes: number;
  bytesExcludingProbes: number;
  timeToUsable: number | null;
  allViews: PageViewStatistics;
  degradedWindow: PageViewStatistics;
  pageViews: SimulationPageView[];
  ordersSaved: number;
  ordersLost: number;
  finalOrderStatus: string | null;
  highRiskAtMs: number | null;
  leadTimeSeconds: number | null;
  timeline: SimulationTimelinePoint[];
  requestLog: SimulationRequestRecord[];
};

export type SimulationResult = {
  probePolicy: ProbePolicy;
  standard: SimulationSideResult;
  pro: SimulationSideResult;
  dataSavedIncludingProbes: number;
  dataSavedExcludingProbes: number;
};

export type SimulationTileStatus =
  | "HD loaded"
  | "Lite loaded"
  | "Loading"
  | "Failed";

export type SimulationProgressSide = {
  requests: number;
  failedUserRequests: number;
  bytesExcludingProbes: number;
  probeRequests: number;
  products: Array<{ id: string; status: SimulationTileStatus }>;
  orderStatus: string;
  risk: Risk;
  riskReason: string;
  highRiskAtMs: number | null;
};

export type SimulationProgressSnapshot = {
  elapsedMs: number;
  durationMs: number;
  networkState: NetworkState;
  standard: SimulationProgressSide;
  pro: SimulationProgressSide;
};

const DEFAULT_PRODUCTS: SimulationProduct[] = [
  { id: "smartphone", hdImage: "/products/smartphone-hd.jpg", liteImage: "/products/smartphone-lite.jpg" },
  { id: "wireless-earbuds", hdImage: "/products/wireless-earbuds-hd.jpg", liteImage: "/products/wireless-earbuds-lite.jpg" },
  { id: "bluetooth-speaker", hdImage: "/products/bluetooth-speaker-hd.jpg", liteImage: "/products/bluetooth-speaker-lite.jpg" },
  { id: "power-bank", hdImage: "/products/power-bank-hd.jpg", liteImage: "/products/power-bank-lite.jpg" },
  { id: "smart-watch", hdImage: "/products/smart-watch-hd.jpg", liteImage: "/products/smart-watch-lite.jpg" },
  { id: "basmati-rice", hdImage: "/products/basmati-rice-hd.jpg", liteImage: "/products/basmati-rice-lite.jpg" },
  { id: "whole-wheat-atta", hdImage: "/products/whole-wheat-atta-hd.jpg", liteImage: "/products/whole-wheat-atta-lite.jpg" },
  { id: "sunflower-oil", hdImage: "/products/sunflower-oil-hd.jpg", liteImage: "/products/sunflower-oil-lite.jpg" },
  { id: "assam-tea", hdImage: "/products/assam-tea-hd.jpg", liteImage: "/products/assam-tea-lite.jpg" },
  { id: "digestive-biscuits", hdImage: "/products/digestive-biscuits-hd.jpg", liteImage: "/products/digestive-biscuits-lite.jpg" },
];

const DEFAULT_SCENARIO: SimulationScenario = {
  products: DEFAULT_PRODUCTS,
  prefetchProductIds: DEFAULT_PRODUCTS.slice(0, 3).map(({ id }) => id),
  durationMs: 15_000,
  pollIntervalMs: 2000,
  detailStartMs: 1500,
  detailIntervalMs: 1500,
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
  advanceSleep: SimulatedSleep,
  onAdvance?: () => void,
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

  async function drainMicrotasks(): Promise<void> {
    for (let index = 0; index < 8; index += 1) {
      await Promise.resolve();
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    for (let index = 0; index < 8; index += 1) {
      await Promise.resolve();
    }
  }

  async function advanceTo(targetMs: number): Promise<void> {
    while (true) {
      const nextDue = Math.min(
        ...[...scheduled].map(({ dueAt }) => dueAt),
        Number.POSITIVE_INFINITY,
      );
      if (nextDue > targetMs) {
        if (targetMs > elapsedMs) {
          await advanceSleep(targetMs - elapsedMs);
          elapsedMs = targetMs;
          onAdvance?.();
        }
        await drainMicrotasks();
        if (![...scheduled].some(({ dueAt }) => dueAt <= targetMs)) {
          return;
        }
        continue;
      }

      if (nextDue > elapsedMs) {
        await advanceSleep(nextDue - elapsedMs);
        elapsedMs = nextDue;
        onAdvance?.();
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
    scenario.pollIntervalMs <= 0 ||
    scenario.detailIntervalMs <= 0 ||
    scenario.detailStartMs < 0 ||
    scenario.checkoutAtMs < 0
  ) {
    throw new Error("Simulation scenario timings must be positive.");
  }
  if (scenario.products.length === 0) {
    throw new Error("The simulation scenario needs at least one product.");
  }
  const productIds = new Set(scenario.products.map(({ id }) => id));
  if (scenario.prefetchProductIds.some((id) => !productIds.has(id))) {
    throw new Error("Every prefetch product ID must exist in the scenario products.");
  }
}

type SideState = {
  name: SimulatorSide;
  metrics: Metrics;
  store: QueueStore;
  queue?: ReturnType<typeof createOfflineQueue>;
  requestLog: SimulationRequestRecord[];
  inFlightRequestIds: Set<string>;
  timeline: SimulationTimelinePoint[];
  pageViews: SimulationPageView[];
  requestNumber: number;
  pollPaused: boolean;
  liteImages: boolean;
  prefetched: boolean;
  samples: Array<number | null>;
  predictorState: PredictorState;
  risk: Risk;
  riskReason: string;
  latestSample: number | null;
  queueFlushTriggered: boolean;
  highRiskAtMs: number | null;
  ordersSaved: number;
  ordersLost: number;
  finalOrderStatus: string | null;
  checkoutStatus: string;
  timeToUsable: number | null;
  probeIntervalMs: number;
};

const OFFLINE_START_MS = 9000;
const RETURN_TO_NETWORK_MS = 12_000;
const PROBE_TIMEOUT_MS = 3000;
const NORMAL_PROBE_INTERVAL_MS = 2000;
const FAST_PROBE_INTERVAL_MS = 1000;
const QUICK_PROBE_INTERVAL_MS = 500;
const SLOW_SAMPLE_THRESHOLD_MS = 150;
const PAGE_VIEW_TIMEOUT_MS = 8000;
const DEGRADED_VIEW_START_MS = 3000;
const DEGRADED_VIEW_END_MS = 12_000;
// Pro-only probes and prefetches must not shift paired user failure outcomes.
const TAG_SEED_OFFSETS: Record<RequestTag, number> = {
  user: 0,
  background: 0x9e3779b9,
  probe: 0x85ebca6b,
};

export async function runSimulation(
  options: SimulationOptions = {},
): Promise<SimulationResult> {
  const scenario: SimulationScenario = {
    ...DEFAULT_SCENARIO,
    ...options.scenario,
    products: options.scenario?.products ?? DEFAULT_SCENARIO.products,
    prefetchProductIds:
      options.scenario?.prefetchProductIds ??
      (options.scenario?.products
        ? options.scenario.products.slice(0, 3).map(({ id }) => id)
        : DEFAULT_SCENARIO.prefetchProductIds),
  };
  const probePolicy = options.probePolicy ?? "real";
  validateScenario(scenario);
  if (probePolicy !== "real" && probePolicy !== "fast") {
    throw new Error(`Unknown probe policy: ${String(probePolicy)}`);
  }

  const clock = createSimulationClock(
    (options.now ?? Date.now)(),
    options.sleep ??
      ((milliseconds) =>
        new Promise((resolve) => setTimeout(resolve, milliseconds))),
    options.onProgress ? () => emitProgress() : undefined,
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
      inFlightRequestIds: new Set<string>(),
      timeline: [],
      pageViews: [],
      requestNumber: 0,
      pollPaused: false,
      liteImages: false,
      prefetched: false,
      samples: [],
      predictorState: initialPredictorState(),
      risk: "LOW",
      riskReason: "Waiting for the first network probe.",
      latestSample: null,
      queueFlushTriggered: false,
      highRiskAtMs: null,
      ordersSaved: 0,
      ordersLost: 0,
      finalOrderStatus: null,
      checkoutStatus: "Pending",
      timeToUsable: null,
      probeIntervalMs:
        probePolicy === "fast"
          ? QUICK_PROBE_INTERVAL_MS
          : NORMAL_PROBE_INTERVAL_MS,
    };
  }

  function getTileStatus(
    side: SideState,
    product: SimulationProduct,
  ): SimulationTileStatus {
    const imageRequests = side.requestLog.filter(
      ({ url }) => url === product.hdImage || url === product.liteImage,
    );
    if (
      imageRequests.some(({ requestId }) =>
        side.inFlightRequestIds.has(requestId),
      )
    ) {
      return "Loading";
    }

    const loadedImage = imageRequests
      .filter(({ requestId, failed }) =>
        !failed && !side.inFlightRequestIds.has(requestId),
      )
      .sort((left, right) => right.completedAtMs - left.completedAtMs)[0];
    if (loadedImage) {
      return loadedImage.url === product.liteImage ? "Lite loaded" : "HD loaded";
    }
    return imageRequests.length > 0 ? "Failed" : "Loading";
  }

  function getProgressSide(side: SideState): SimulationProgressSide {
    const requests = side.requestLog;
    return {
      requests: requests.length,
      failedUserRequests: requests.filter(
        ({ tag, failed }) => tag === "user" && failed,
      ).length,
      bytesExcludingProbes: requests.reduce(
        (sum, request) =>
          sum + (request.tag === "probe" ? 0 : request.bytes),
        0,
      ),
      probeRequests: requests.filter(({ tag }) => tag === "probe").length,
      products: scenario.products.map((product) => ({
        id: product.id,
        status: getTileStatus(side, product),
      })),
      orderStatus: side.checkoutStatus,
      risk: side.risk,
      riskReason: side.riskReason,
      highRiskAtMs: side.highRiskAtMs,
    };
  }

  function emitProgress(): void {
    options.onProgress?.({
      elapsedMs: clock.elapsed(),
      durationMs: scenario.durationMs,
      networkState: getCondition(clock.elapsed()).state,
      standard: getProgressSide(sides.standard),
      pro: getProgressSide(sides.pro),
    });
  }

  function trackTask(task: Promise<void>): void {
    const tracked = task.catch(() => {});
    pendingTasks.add(tracked);
    void tracked.then(() => pendingTasks.delete(tracked));
  }

  function createMeasuredFetch(side: SideState) {
    const simulatedFetches: Record<RequestTag, FetchFunction> = {
      user: createSimulatedFetch(
        baseFetch,
        () => clock.elapsed(),
        seed + TAG_SEED_OFFSETS.user,
        clock.sleep,
      ),
      background: createSimulatedFetch(
        baseFetch,
        () => clock.elapsed(),
        seed + TAG_SEED_OFFSETS.background,
        clock.sleep,
      ),
      probe: createSimulatedFetch(
        baseFetch,
        () => clock.elapsed(),
        seed + TAG_SEED_OFFSETS.probe,
        clock.sleep,
      ),
    };
    const routedFetch: typeof fetch = (input, init) => {
      const requestTag = new Headers(init?.headers).get("X-Request-Tag");
      const tag: RequestTag =
        requestTag === "probe" || requestTag === "background"
          ? requestTag
          : "user";
      return simulatedFetches[tag](input, init);
    };
    return wrapFetch(side.metrics, routedFetch);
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
    const record: SimulationRequestRecord = {
      requestId: `${side.name}-${side.requestNumber}`,
      url: path,
      tag,
      tMs: clock.elapsed(),
      completedAtMs: clock.elapsed(),
      bytes: 0,
      failed: false,
      pollPaused: side.pollPaused,
    };
    side.requestLog.push(record);
    side.inFlightRequestIds.add(record.requestId);
    emitProgress();
    const headers = new Headers(init.headers);
    headers.set("X-Request-ID", record.requestId);
    headers.set("X-Request-Tag", tag);

    try {
      const response = await measuredFetches[side.name](path, {
        ...init,
        headers,
      });
      record.completedAtMs = clock.elapsed();
      record.bytes = (await response.clone().arrayBuffer()).byteLength;
      record.failed = !response.ok;
      side.inFlightRequestIds.delete(record.requestId);
      emitProgress();
      return response;
    } catch (error) {
      record.completedAtMs = clock.elapsed();
      record.failed = true;
      side.inFlightRequestIds.delete(record.requestId);
      emitProgress();
      throw error;
    }
  }

  function startPageView(
    side: SideState,
    path: string,
    requestPaths: string[],
  ): void {
    const view: SimulationPageView = {
      path,
      startedAtMs: clock.elapsed(),
      loadMs: 0,
      failed: false,
    };
    side.pageViews.push(view);

    const requestController = new AbortController();
    const timeoutController = new AbortController();
    const requestResults = requestPaths.map((requestPath) =>
      request(side, requestPath, "user", {
        signal: requestController.signal,
      }),
    );
    const allRequests = Promise.allSettled(requestResults).then((results) =>
      results.every(
        (result) => result.status === "fulfilled" && result.value.ok,
      ),
    );
    const timedOut = clock
      .sleep(PAGE_VIEW_TIMEOUT_MS, timeoutController.signal)
      .then(() => false);

    const viewTask = Promise.race([allRequests, timedOut])
      .then((allSucceeded) => {
        view.failed = !allSucceeded;
        if (allSucceeded) {
          view.loadMs = clock.elapsed() - view.startedAtMs;
          if (path === "/" && side.timeToUsable === null) {
            side.timeToUsable = clock.elapsed();
            side.metrics.markUsable();
          }
        } else {
          view.loadMs = PAGE_VIEW_TIMEOUT_MS;
          requestController.abort();
        }
      })
      .finally(() => timeoutController.abort());
    trackTask(viewTask);
  }

  function startHomeLoad(side: SideState): void {
    startPageView(side, "/", [
      scenario.productsPath,
      ...scenario.products.map(({ hdImage }) => hdImage),
    ]);
  }

  function startProductDetail(side: SideState, index: number): void {
    const product = scenario.products[index % scenario.products.length];
    const image =
      side.name === "pro" && side.liteImages
        ? product.liteImage
        : product.hdImage;
    startPageView(side, `${scenario.detailPathPrefix}${product.id}`, [
      `${scenario.productPathPrefix}${product.id}`,
      image,
    ]);
  }

  function startPoll(side: SideState): void {
    if (side.pollPaused) {
      return;
    }
    trackTask(
      request(side, scenario.productsPath, "background").then(() => {}),
    );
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
    for (const id of scenario.prefetchProductIds) {
      trackTask(
        request(side, `${scenario.detailPathPrefix}${id}`, "background").then(
          () => {},
        ),
      );
    }
  }

  function updateRisk(side: SideState, sample: number | null): void {
    const previousRisk = side.risk;
    side.latestSample = sample;
    side.samples = [...side.samples, sample].slice(-6);
    const prediction = predict(
      side.samples,
      side.predictorState,
      clock.elapsed(),
      side.probeIntervalMs,
    );
    side.predictorState = prediction.next;
    side.risk = prediction.risk;
    side.riskReason = prediction.reason;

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

  function selectNextProbeInterval(side: SideState): number {
    if (probePolicy === "fast") {
      return QUICK_PROBE_INTERVAL_MS;
    }
    return side.risk !== "LOW" ||
      side.latestSample === null ||
      side.latestSample > SLOW_SAMPLE_THRESHOLD_MS
      ? FAST_PROBE_INTERVAL_MS
      : NORMAL_PROBE_INTERVAL_MS;
  }

  function startProbe(
    side: SideState,
    warmup: boolean,
  ): Promise<void> {
    const startedAt = clock.elapsed();
    const requestController = new AbortController();
    const timeoutController = new AbortController();
    const requestPromise = request(side, scenario.pingPath, "probe", {
      method: "HEAD",
      cache: "no-store",
      signal: requestController.signal,
    }).then((response) => response.ok);
    const timeoutPromise = clock
      .sleep(PROBE_TIMEOUT_MS, timeoutController.signal)
      .then(() => {
        requestController.abort();
        return false;
      });

    const probeTask = Promise.race([requestPromise, timeoutPromise])
      .then((success) => {
        const sampledAt = clock.elapsed();
        const sample = success ? Math.max(0, sampledAt - startedAt) : null;
        if (!warmup) {
          updateRisk(side, sample);
        } else {
          side.latestSample = sample;
        }
        const condition = getCondition(sampledAt);
        side.timeline.push({
          tMs: sampledAt,
          state: condition.state,
          latencyMs: sample,
          risk: side.risk,
        });
        emitProgress();
        return sample;
      })
      .catch(() => {
        const sampledAt = clock.elapsed();
        if (!warmup) {
          updateRisk(side, null);
        } else {
          side.latestSample = null;
        }
        const condition = getCondition(sampledAt);
        side.timeline.push({
          tMs: sampledAt,
          state: condition.state,
          latencyMs: null,
          risk: side.risk,
        });
        emitProgress();
        return null;
      })
      .finally(() => timeoutController.abort());

    return probeTask.then((sample) => {
      const sampledAt = clock.elapsed();
      const onlineAgain =
        sample !== null &&
        sampledAt >= RETURN_TO_NETWORK_MS &&
        getCondition(sampledAt).state !== "OFFLINE";
      if (onlineAgain && side.queue && !side.queueFlushTriggered) {
        side.queueFlushTriggered = true;
        return side.queue.flush().then(async () => {
          const orders = await side.queue?.list();
          const order = orders?.find(({ orderId }) => orderId === "sim-pro-order");
          side.checkoutStatus =
            order?.status === "synced"
              ? "Synced"
              : order?.status === "queued"
                ? "Saved offline"
                : order?.status === "failed"
                  ? "LOST"
                  : side.checkoutStatus;
          emitProgress();
        });
      }
    });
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
          side.finalOrderStatus = response.ok ? "confirmed" : "lost";
          side.ordersLost = response.ok ? 0 : 1;
          side.checkoutStatus = response.ok ? "Synced" : "LOST";
          emitProgress();
          return;
        }
      } catch {
        if (attempt === 1) {
          side.finalOrderStatus = "lost";
          side.ordersLost = 1;
          side.checkoutStatus = "LOST";
          emitProgress();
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
      const grant =
        typeof optionsOrCallback === "function"
          ? optionsOrCallback
          : callback;
      if (!grant) {
        throw new Error("The simulator lock callback is missing.");
      }
      return grant(lock);
    };
    return { request };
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
        side.checkoutStatus =
          result.kind === "queued"
            ? "Saved offline"
            : result.kind === "synced"
              ? "Synced"
              : "LOST";
        emitProgress();
      });
    trackTask(checkoutTask);
  }

  const fixedEvents: Array<{ at: number; type: "poll" | "detail" | "checkout"; index?: number }> = [];
  for (let at = scenario.pollIntervalMs; at < scenario.durationMs; at += scenario.pollIntervalMs) {
    fixedEvents.push({ at, type: "poll" });
  }
  for (
    let at = scenario.detailStartMs, index = 0;
    at <= 13_500 && at < scenario.durationMs;
    at += scenario.detailIntervalMs, index += 1
  ) {
    fixedEvents.push({ at, type: "detail", index });
  }
  if (scenario.checkoutAtMs < scenario.durationMs) {
    fixedEvents.push({ at: scenario.checkoutAtMs, type: "checkout" });
  }
  fixedEvents.sort((left, right) => left.at - right.at);

  configureProQueue(sides.pro);
  startHomeLoad(sides.standard);
  startHomeLoad(sides.pro);
  let nextProbeAt: number | null = 0;
  let probeInFlight = false;
  let probeWarmup = true;
  let eventIndex = 0;

  while (true) {
    const nextFixedAt = fixedEvents[eventIndex]?.at ?? Number.POSITIVE_INFINITY;
    const nextAt = Math.min(
      nextFixedAt,
      probeInFlight ? Number.POSITIVE_INFINITY : (nextProbeAt ?? Number.POSITIVE_INFINITY),
      scenario.durationMs,
    );
    await clock.advanceTo(nextAt);

    while (fixedEvents[eventIndex]?.at === nextAt) {
      const event = fixedEvents[eventIndex];
      eventIndex += 1;
      if (event.type === "poll") {
        startPoll(sides.standard);
        startPoll(sides.pro);
      } else if (event.type === "detail") {
        startProductDetail(sides.standard, event.index ?? 0);
        startProductDetail(sides.pro, event.index ?? 0);
      } else {
        trackTask(checkoutStandard(sides.standard));
        startProCheckout(sides.pro);
      }
    }

    if (nextProbeAt === nextAt && nextAt < scenario.durationMs) {
      const isRealPolicy = probePolicy === "real";
      if (isRealPolicy) {
        nextProbeAt = null;
        probeInFlight = true;
      } else {
        sides.pro.probeIntervalMs = QUICK_PROBE_INTERVAL_MS;
        nextProbeAt = nextAt + QUICK_PROBE_INTERVAL_MS;
      }

      const warmup = isRealPolicy && probeWarmup;
      if (isRealPolicy) {
        probeWarmup = false;
      }
      const task = startProbe(sides.pro, warmup);
      if (isRealPolicy) {
        trackTask(
          task.finally(() => {
            probeInFlight = false;
            const interval = warmup
              ? NORMAL_PROBE_INTERVAL_MS
              : selectNextProbeInterval(sides.pro);
            sides.pro.probeIntervalMs = interval;
            nextProbeAt = clock.elapsed() + interval;
          }),
        );
      } else {
        trackTask(task);
      }
    }

    if (nextAt >= scenario.durationMs) {
      break;
    }
  }

  const standardTimeline: SimulationTimelinePoint[] = [];
  for (let tMs = 0; tMs <= scenario.durationMs; tMs += QUICK_PROBE_INTERVAL_MS) {
    const condition = getCondition(tMs);
    standardTimeline.push({
      tMs,
      state: condition.state,
      latencyMs: condition.state === "OFFLINE" ? null : condition.latencyMs,
      risk: "LOW",
    });
  }
  sides.standard.timeline = standardTimeline;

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
  sides.pro.checkoutStatus =
    proOrder?.status === "synced"
      ? "Synced"
      : proOrder?.status === "queued"
        ? "Saved offline"
        : proOrder?.status === "failed"
          ? "LOST"
          : sides.pro.checkoutStatus;
  emitProgress();

  for (const side of Object.values(sides)) {
    side.timeline.sort((left, right) => left.tMs - right.tMs);
  }

  const standard = createSideResult(sides.standard);
  const pro = createSideResult(sides.pro);
  return {
    probePolicy,
    standard,
    pro,
    dataSavedIncludingProbes:
      standard.bytesIncludingProbes - pro.bytesIncludingProbes,
    dataSavedExcludingProbes:
      standard.bytesExcludingProbes - pro.bytesExcludingProbes,
  };
}

function percentile(values: number[], fraction: number): number | null {
  if (values.length === 0) {
    return null;
  }
  const ordered = [...values].sort((left, right) => left - right);
  const rank = Math.max(1, Math.ceil(fraction * ordered.length));
  return ordered[rank - 1];
}

function getViewStatistics(views: SimulationPageView[]): PageViewStatistics {
  const loadTimes = views
    .map(({ loadMs }) => loadMs)
    .sort((left, right) => left - right);
  const successfulLoadTimes = views
    .filter((view) => !view.failed)
    .map(({ loadMs }) => loadMs)
    .sort((left, right) => left - right);

  function median(values: number[]): number | null {
    if (values.length === 0) {
      return null;
    }
    const middle = Math.floor(values.length / 2);
    return values.length % 2 === 0
      ? (values[middle - 1] + values[middle]) / 2
      : values[middle];
  }

  return {
    viewCount: views.length,
    medianLoadMs: median(loadTimes),
    p95LoadMs: percentile(loadTimes, 0.95),
    successOnlyMedianLoadMs: median(successfulLoadTimes),
    completedViews: successfulLoadTimes.length,
    failedViews: views.filter((view) => view.failed).length,
  };
}

function createSideResult(side: SideState): SimulationSideResult {
  const requests = side.requestLog.filter(({ tag }) => tag !== "probe");
  const probes = side.requestLog.filter(({ tag }) => tag === "probe");
  const degradedViews = side.pageViews.filter(
    ({ startedAtMs }) =>
      startedAtMs >= DEGRADED_VIEW_START_MS &&
      startedAtMs <= DEGRADED_VIEW_END_MS,
  );
  const totalBytes = side.requestLog.reduce(
    (sum, request) => sum + request.bytes,
    0,
  );
  const probeBytes = probes.reduce((sum, request) => sum + request.bytes, 0);
  const userRequests = requests.filter(({ tag }) => tag === "user");
  const backgroundRequests = requests.filter(
    ({ tag }) => tag === "background",
  );

  return {
    requests: requests.length,
    userRequests: userRequests.length,
    backgroundRequests: backgroundRequests.length,
    failedUserRequests: userRequests.filter(({ failed }) => failed).length,
    failedBackgroundRequests: backgroundRequests.filter(({ failed }) => failed)
      .length,
    probeRequests: probes.length,
    probeBytes,
    bytes: totalBytes,
    bytesIncludingProbes: totalBytes,
    bytesExcludingProbes: totalBytes - probeBytes,
    timeToUsable: side.timeToUsable,
    allViews: getViewStatistics(side.pageViews),
    degradedWindow: getViewStatistics(degradedViews),
    pageViews: side.pageViews,
    ordersSaved: side.ordersSaved,
    ordersLost: side.ordersLost,
    finalOrderStatus: side.finalOrderStatus,
    highRiskAtMs: side.highRiskAtMs,
    leadTimeSeconds:
      side.highRiskAtMs === null
        ? null
        : (OFFLINE_START_MS - side.highRiskAtMs) / 1000,
    timeline: side.timeline,
    requestLog: side.requestLog,
  };
}
