export type NetworkState = "4G" | "WORSENING" | "VERY_SLOW" | "OFFLINE";

export type NetworkCondition = {
  state: NetworkState;
  latencyMs: number;
  failureRate: number;
  bandwidthKbps: number;
};

export type FetchFunction = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;
export type SimulatedSleep = (
  milliseconds: number,
  signal?: AbortSignal | null,
) => Promise<void>;

const TIMELINE_DURATION_MS = 15_000;
const FOUR_G_LATENCY_MS = 50;
const FOUR_G_BANDWIDTH_KBPS = 20_000;
const WORSENING_START_MS = 3000;
const WORSENING_STAGE_DURATION_MS = 750;
const WORSENING_LATENCIES_MS = [95, 210, 480, 850];
const WORSENING_BANDWIDTHS_KBPS = [8000, 4000, 1500, 600];
const VERY_SLOW_START_MS = 6000;
const VERY_SLOW_LATENCY_MS = 1500;
const VERY_SLOW_FAILURE_RATE = 0.3;
const VERY_SLOW_BANDWIDTH_KBPS = 150;
const OFFLINE_START_MS = 9000;
const RETURN_TO_4G_START_MS = 12_000;

export function getCondition(tMs: number): NetworkCondition {
  const time = Number.isFinite(tMs)
    ? ((tMs % TIMELINE_DURATION_MS) + TIMELINE_DURATION_MS) %
      TIMELINE_DURATION_MS
    : 0;

  if (time < WORSENING_START_MS) {
    return {
      state: "4G",
      latencyMs: FOUR_G_LATENCY_MS,
      failureRate: 0,
      bandwidthKbps: FOUR_G_BANDWIDTH_KBPS,
    };
  }

  if (time < VERY_SLOW_START_MS) {
    const stage = Math.min(
      WORSENING_LATENCIES_MS.length - 1,
      Math.floor((time - WORSENING_START_MS) / WORSENING_STAGE_DURATION_MS),
    );
    return {
      state: "WORSENING",
      latencyMs: WORSENING_LATENCIES_MS[stage],
      failureRate: 0,
      bandwidthKbps: WORSENING_BANDWIDTHS_KBPS[stage],
    };
  }

  if (time < OFFLINE_START_MS) {
    return {
      state: "VERY_SLOW",
      latencyMs: VERY_SLOW_LATENCY_MS,
      failureRate: VERY_SLOW_FAILURE_RATE,
      bandwidthKbps: VERY_SLOW_BANDWIDTH_KBPS,
    };
  }

  if (time < RETURN_TO_4G_START_MS) {
    return { state: "OFFLINE", latencyMs: 0, failureRate: 1, bandwidthKbps: 0 };
  }

  return {
    state: "4G",
    latencyMs: FOUR_G_LATENCY_MS,
    failureRate: 0,
    bandwidthKbps: FOUR_G_BANDWIDTH_KBPS,
  };
}

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  if (state === 0) {
    state = 0x6d2b79f5;
  }

  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

function throwIfAborted(signal: AbortSignal | null | undefined): void {
  if (signal?.aborted) {
    throw abortError();
  }
}

function wait(
  milliseconds: number,
  signal: AbortSignal | null | undefined,
  sleep?: SimulatedSleep,
): Promise<void> {
  throwIfAborted(signal);
  if (milliseconds <= 0) {
    return Promise.resolve();
  }

  if (sleep) {
    return new Promise((resolve, reject) => {
      const cleanup = () => signal?.removeEventListener("abort", onAbort);
      const onAbort = () => {
        cleanup();
        reject(abortError());
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      Promise.resolve(sleep(milliseconds, signal)).then(
        () => {
          cleanup();
          try {
            throwIfAborted(signal);
            resolve();
          } catch (error) {
            reject(error);
          }
        },
        (error: unknown) => {
          cleanup();
          reject(error);
        },
      );

      if (signal?.aborted) {
        onAbort();
      }
    });
  }

  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(abortError());
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, milliseconds);
    signal?.addEventListener("abort", onAbort, { once: true });

    if (signal?.aborted) {
      onAbort();
    }
  });
}

export function createSimulatedFetch(
  baseFetch: FetchFunction,
  getTime: () => number,
  seed: number,
  sleep?: SimulatedSleep,
): FetchFunction {
  const random = createSeededRandom(seed);

  return async (input, init) => {
    const request = typeof Request !== "undefined" && input instanceof Request
      ? input
      : undefined;
    const signal = init?.signal !== undefined ? init.signal : request?.signal;
    throwIfAborted(signal);

    const condition = getCondition(getTime());
    if (condition.state === "OFFLINE") {
      throw new TypeError("Failed to fetch");
    }

    await wait(condition.latencyMs, signal, sleep);
    throwIfAborted(signal);
    if (random() < condition.failureRate) {
      throw new TypeError("Failed to fetch");
    }

    const response = await baseFetch(input, init);
    throwIfAborted(signal);
    const responseBytes = (await response.clone().arrayBuffer()).byteLength;
    const sizeDelay = (responseBytes * 8) / condition.bandwidthKbps;
    if (sizeDelay > 0) {
      await wait(sizeDelay, signal, sleep);
    }
    throwIfAborted(signal);

    return response;
  };
}
