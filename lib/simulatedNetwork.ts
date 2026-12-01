export type NetworkState = "4G" | "WORSENING" | "VERY_SLOW" | "OFFLINE";

export type NetworkCondition = {
  state: NetworkState;
  latencyMs: number;
  failureRate: number;
};

export type FetchFunction = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

const TIMELINE_DURATION_MS = 15_000;
const FOUR_G_LATENCY_MS = 50;
const WORSENING_START_MS = 3000;
const WORSENING_STAGE_DURATION_MS = 750;
const WORSENING_LATENCIES_MS = [95, 210, 480, 850];
const VERY_SLOW_START_MS = 6000;
const VERY_SLOW_LATENCY_MS = 1500;
const VERY_SLOW_FAILURE_RATE = 0.3;
const OFFLINE_START_MS = 9000;
const RETURN_TO_4G_START_MS = 12_000;
const RESPONSE_SIZE_DELAY_MS_PER_KIB = 4;

export function getCondition(tMs: number): NetworkCondition {
  const time = Number.isFinite(tMs)
    ? ((tMs % TIMELINE_DURATION_MS) + TIMELINE_DURATION_MS) %
      TIMELINE_DURATION_MS
    : 0;

  if (time < WORSENING_START_MS) {
    return { state: "4G", latencyMs: FOUR_G_LATENCY_MS, failureRate: 0 };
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
    };
  }

  if (time < OFFLINE_START_MS) {
    return {
      state: "VERY_SLOW",
      latencyMs: VERY_SLOW_LATENCY_MS,
      failureRate: VERY_SLOW_FAILURE_RATE,
    };
  }

  if (time < RETURN_TO_4G_START_MS) {
    return { state: "OFFLINE", latencyMs: 0, failureRate: 1 };
  }

  return { state: "4G", latencyMs: FOUR_G_LATENCY_MS, failureRate: 0 };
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

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export function createSimulatedFetch(
  baseFetch: FetchFunction,
  getTime: () => number,
  seed: number,
): FetchFunction {
  const random = createSeededRandom(seed);

  return async (input, init) => {
    const condition = getCondition(getTime());
    if (condition.state === "OFFLINE") {
      throw new TypeError("Failed to fetch");
    }

    await wait(condition.latencyMs);
    if (random() < condition.failureRate) {
      throw new TypeError("Failed to fetch");
    }

    const response = await baseFetch(input, init);
    const responseBytes = (await response.clone().arrayBuffer()).byteLength;
    const sizeDelay = Math.ceil(
      (responseBytes / 1024) * RESPONSE_SIZE_DELAY_MS_PER_KIB,
    );
    if (sizeDelay > 0) {
      await wait(sizeDelay);
    }

    return response;
  };
}
