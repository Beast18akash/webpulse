export type MetricsSnapshot = {
  requests: number;
  failedRequests: number;
  bytes: number;
  timeToUsablePageMs: number | null;
};

export type Metrics = {
  snapshot: () => MetricsSnapshot;
  reset: () => void;
  markUsable: () => void;
};

type MetricsState = {
  requestIds: Set<string>;
  nextRequestNumber: number;
  requestCount: number;
  failedRequestCount: number;
  byteCount: number;
  startedAt: number;
  timeToUsablePageMs: number | null;
};

const metricsStates = new WeakMap<Metrics, MetricsState>();

function createState(): MetricsState {
  return {
    requestIds: new Set<string>(),
    nextRequestNumber: 0,
    requestCount: 0,
    failedRequestCount: 0,
    byteCount: 0,
    startedAt: Date.now(),
    timeToUsablePageMs: null,
  };
}

function getState(metrics: Metrics): MetricsState {
  const state = metricsStates.get(metrics);
  if (!state) {
    throw new Error("Metrics instance was not created by createMetrics().");
  }
  return state;
}

export function createMetrics(): Metrics {
  const metrics: Metrics = {
    snapshot() {
      const state = getState(metrics);
      return {
        requests: state.requestCount,
        failedRequests: state.failedRequestCount,
        bytes: state.byteCount,
        timeToUsablePageMs: state.timeToUsablePageMs,
      };
    },
    reset() {
      metricsStates.set(metrics, createState());
    },
    markUsable() {
      const state = getState(metrics);
      if (state.timeToUsablePageMs === null) {
        state.timeToUsablePageMs = Date.now() - state.startedAt;
      }
    },
  };

  metricsStates.set(metrics, createState());
  return metrics;
}

function getRequestId(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  generatedId: string,
): string {
  const request = input instanceof Request ? input : undefined;
  const headers = new Headers(init?.headers ?? request?.headers);
  return headers.get("x-request-id") ?? generatedId;
}

export function wrapFetch(metrics: Metrics, fetchFn: typeof fetch): typeof fetch {
  return async (input, init) => {
    const state = getState(metrics);
    state.nextRequestNumber += 1;
    const requestId = getRequestId(
      input,
      init,
      `metrics-request-${state.nextRequestNumber}`,
    );
    const isNewRequest = !state.requestIds.has(requestId);

    if (isNewRequest) {
      state.requestIds.add(requestId);
      state.requestCount += 1;
    }

    try {
      const response = await fetchFn(input, init);
      if (isNewRequest) {
        if (!response.ok) {
          state.failedRequestCount += 1;
        }
        const responseBytes = (await response.clone().arrayBuffer()).byteLength;
        state.byteCount += responseBytes;
      }
      return response;
    } catch (error) {
      if (isNewRequest) {
        state.failedRequestCount += 1;
      }
      throw error;
    }
  };
}
