import {
  initialPredictorState,
  predict,
  type PredictorState,
  type Risk,
} from "@/lib/dropPredictor";

type ConnectionInfo = {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  saveData?: boolean;
};

type NavigatorInfo = {
  onLine?: boolean;
  connection?: ConnectionInfo;
};

type EventTargetInfo = Pick<EventTarget, "addEventListener" | "removeEventListener">;
type DocumentInfo = EventTargetInfo & Pick<Document, "hidden">;

export type NetworkMonitorState = {
  latestMs: number | null;
  samples: Array<number | null>;
  risk: Risk;
  reason: string;
  etaSeconds?: number;
  connection: ConnectionInfo | null;
  online: boolean;
  updatedAt: number;
  probeIntervalMs: number;
};

export type NetworkMonitorOptions = {
  fetchFn?: typeof fetch;
  now?: () => number;
  intervalMs?: number;
  timeoutMs?: number;
  document?: DocumentInfo;
  window?: EventTargetInfo;
  navigator?: NavigatorInfo;
};

type NetworkMonitor = {
  start: () => void;
  stop: () => void;
  subscribe: (listener: () => void) => () => void;
  getState: () => NetworkMonitorState;
};

const DEFAULT_INTERVAL_MS = 2000;
const FAST_INTERVAL_MS = 1000;
const DEFAULT_TIMEOUT_MS = 3000;
const SLOW_SAMPLE_THRESHOLD_MS = 150;
const MAX_SAMPLES = 6;

function createAbortError(): DOMException {
  return new DOMException("The ping request was aborted.", "AbortError");
}

export function formatProbeInterval(intervalMs: number): string {
  return `Probe every ${intervalMs} ms`;
}

export function createNetworkMonitor(
  options: NetworkMonitorOptions = {},
): NetworkMonitor {
  const fetchFn = options.fetchFn ?? fetch;
  const now = options.now ?? Date.now;
  const normalIntervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const documentInfo =
    options.document ??
    (typeof document === "undefined" ? undefined : document);
  const windowInfo =
    options.window ?? (typeof window === "undefined" ? undefined : window);
  const navigatorInfo =
    options.navigator ??
    (typeof navigator === "undefined"
      ? undefined
      : (navigator as NavigatorInfo));

  let running = false;
  let generation = 0;
  let probeGeneration = 0;
  let scheduledTimer: ReturnType<typeof setTimeout> | null = null;
  let expectedTickAt: number | null = null;
  let activeTimeout: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;
  let currentIntervalMs = normalIntervalMs;
  let samples: Array<number | null> = [];
  let warmupPending = true;
  let predictorState: PredictorState = initialPredictorState();
  const listeners = new Set<() => void>();

  function readConnection(): ConnectionInfo | null {
    const connection = navigatorInfo?.connection;
    if (!connection) {
      return null;
    }

    return {
      effectiveType: connection.effectiveType,
      downlink: connection.downlink,
      rtt: connection.rtt,
      saveData: connection.saveData,
    };
  }

  function readOnline(): boolean {
    return navigatorInfo?.onLine ?? true;
  }

  let state: NetworkMonitorState = {
    latestMs: null,
    samples,
    risk: predictorState.risk,
    reason: "Waiting for network samples.",
    connection: readConnection(),
    online: readOnline(),
    updatedAt: now(),
    probeIntervalMs: normalIntervalMs,
  };

  function notify(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function replaceState(nextState: NetworkMonitorState): void {
    state = nextState;
    notify();
  }

  function chooseInterval(): number {
    const hasLatestSample = samples.length > 0;
    const latestIsSlow =
      hasLatestSample &&
      (state.latestMs === null || state.latestMs > SLOW_SAMPLE_THRESHOLD_MS);

    return state.risk === "MEDIUM" || state.risk === "HIGH" || latestIsSlow
      ? FAST_INTERVAL_MS
      : normalIntervalMs;
  }

  function clearScheduledTimer(): void {
    if (scheduledTimer !== null) {
      clearTimeout(scheduledTimer);
      scheduledTimer = null;
    }
    expectedTickAt = null;
  }

  function cancelActiveProbe(): void {
    if (!activeController) {
      return;
    }

    probeGeneration += 1;
    if (activeTimeout !== null) {
      clearTimeout(activeTimeout);
      activeTimeout = null;
    }

    const controller = activeController;
    activeController = null;
    controller.abort();
  }

  function recordSample(sample: number | null, intervalUsed: number): void {
    samples = [...samples, sample].slice(-MAX_SAMPLES);
    const observedAt = now();
    const prediction = predict(samples, predictorState, observedAt, intervalUsed);
    predictorState = prediction.next;

    const nextState: NetworkMonitorState = {
      latestMs: sample,
      samples: [...samples],
      risk: prediction.risk,
      reason: prediction.reason,
      connection: readConnection(),
      online: readOnline(),
      updatedAt: observedAt,
      probeIntervalMs: normalIntervalMs,
      ...(prediction.etaSeconds === undefined
        ? {}
        : { etaSeconds: prediction.etaSeconds }),
    };
    state = nextState;
    currentIntervalMs = chooseInterval();
    if (currentIntervalMs !== state.probeIntervalMs) {
      state = { ...state, probeIntervalMs: currentIntervalMs };
    }
    notify();
  }

  function recordWarmup(sample: number | null): void {
    state = {
      ...state,
      latestMs: sample,
      samples: [...samples],
      connection: readConnection(),
      online: readOnline(),
      updatedAt: now(),
      probeIntervalMs: currentIntervalMs,
      etaSeconds: undefined,
    };
    notify();
  }

  function clearSamples(reason: string): void {
    samples = [];
    predictorState = {
      ...predictorState,
      badStreak: 0,
      goodStreak: 0,
    };
    currentIntervalMs = chooseInterval();
    replaceState({
      ...state,
      latestMs: null,
      samples: [],
      reason,
      connection: readConnection(),
      online: readOnline(),
      updatedAt: now(),
      probeIntervalMs: currentIntervalMs,
      etaSeconds: undefined,
    });
  }

  function scheduleNext(): void {
    if (!running || documentInfo?.hidden) {
      return;
    }

    clearScheduledTimer();
    currentIntervalMs = chooseInterval();
    if (state.probeIntervalMs !== currentIntervalMs) {
      state = { ...state, probeIntervalMs: currentIntervalMs };
      notify();
    }

    const intervalUsed = currentIntervalMs;
    expectedTickAt = now() + intervalUsed;
    const expectedAt = expectedTickAt;
    scheduledTimer = setTimeout(() => {
      scheduledTimer = null;
      expectedTickAt = null;

      if (!running || documentInfo?.hidden) {
        return;
      }

      const lateByMs = now() - expectedAt;
      if (lateByMs > intervalUsed * 2) {
        clearSamples("A late probe was discarded; waiting for a fresh reading.");
        scheduleNext();
        return;
      }

      void probe(intervalUsed);
    }, intervalUsed);
  }

  async function probe(intervalUsed: number): Promise<void> {
    if (!running || documentInfo?.hidden || activeController) {
      return;
    }

    const requestGeneration = ++probeGeneration;
    const monitorGeneration = generation;
    const controller = new AbortController();
    activeController = controller;
    const startedAt = now();
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    let abortListener: (() => void) | null = null;

    const abortPromise = new Promise<never>((_resolve, reject) => {
      abortListener = () => reject(createAbortError());
      controller.signal.addEventListener("abort", abortListener, { once: true });
    });
    timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);
    activeTimeout = timeoutHandle;

    let sample: number | null = null;
    try {
      const response = await Promise.race([
        Promise.resolve().then(() =>
          fetchFn(`/api/ping?t=${now()}`, {
            method: "HEAD",
            cache: "no-store",
            signal: controller.signal,
          }),
        ),
        abortPromise,
      ]);
      if (response.ok) {
        sample = Math.max(0, now() - startedAt);
      }
    } catch {
      sample = null;
    } finally {
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
      }
      if (abortListener) {
        controller.signal.removeEventListener("abort", abortListener);
      }
      if (activeTimeout === timeoutHandle) {
        activeTimeout = null;
      }
      if (activeController === controller) {
        activeController = null;
      }
    }

    if (
      !running ||
      monitorGeneration !== generation ||
      requestGeneration !== probeGeneration
    ) {
      return;
    }

    if (warmupPending) {
      warmupPending = false;
      recordWarmup(sample);
    } else {
      recordSample(sample, intervalUsed);
    }
    scheduleNext();
  }

  const handleVisibilityChange: EventListener = () => {
    if (!running) {
      return;
    }

    if (documentInfo?.hidden) {
      clearScheduledTimer();
      cancelActiveProbe();
      return;
    }

    clearScheduledTimer();
    clearSamples("Tab is visible again; checking network health.");
    void probe(currentIntervalMs);
  };

  const handleOffline: EventListener = () => {
    if (!running) {
      return;
    }

    clearScheduledTimer();
    cancelActiveProbe();
    state = { ...state, online: false };
    recordSample(null, currentIntervalMs);
    scheduleNext();
  };

  const handleOnline: EventListener = () => {
    if (!running) {
      return;
    }

    state = {
      ...state,
      online: true,
      connection: readConnection(),
      updatedAt: now(),
    };
    notify();
    clearScheduledTimer();
    void probe(currentIntervalMs);
  };

  function start(): void {
    if (running) {
      return;
    }

    running = true;
    warmupPending = true;
    generation += 1;
    documentInfo?.addEventListener("visibilitychange", handleVisibilityChange);
    windowInfo?.addEventListener("offline", handleOffline);
    windowInfo?.addEventListener("online", handleOnline);

    state = {
      ...state,
      online: readOnline(),
      connection: readConnection(),
      updatedAt: now(),
    };
    notify();

    if (documentInfo?.hidden) {
      return;
    }

    if (!readOnline()) {
      recordSample(null, currentIntervalMs);
      scheduleNext();
      return;
    }

    void probe(currentIntervalMs);
  }

  function stop(): void {
    if (!running) {
      return;
    }

    running = false;
    generation += 1;
    clearScheduledTimer();
    cancelActiveProbe();
    documentInfo?.removeEventListener("visibilitychange", handleVisibilityChange);
    windowInfo?.removeEventListener("offline", handleOffline);
    windowInfo?.removeEventListener("online", handleOnline);
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    start,
    stop,
    subscribe,
    getState: () => state,
  };
}
