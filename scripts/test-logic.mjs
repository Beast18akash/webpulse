import assert from "node:assert/strict";
import test from "node:test";
import {
  initialPredictorState,
  predict,
} from "../lib/dropPredictor.ts";
import { createMetrics, wrapFetch } from "../lib/metrics.ts";
import {
  createSimulatedFetch,
  getCondition,
} from "../lib/simulatedNetwork.ts";

function initialState(risk = "LOW", now = 0) {
  return {
    risk,
    badStreak: 0,
    goodStreak: 0,
    lastChangeAt: now - 6000,
  };
}

test("stable 45-55 ms readings stay LOW", () => {
  const result = predict(
    [45, 50, 48, 55, 47, 51],
    initialState(),
    0,
  );
  assert.equal(result.risk, "LOW");
  assert.match(result.reason, /latency is steady/i);
});

test("a rising latency ramp reaches HIGH with an ETA and readable reason", () => {
  const ramp = [45, 50, 95, 210, 480, 850];
  let state = initialState();
  let result;

  for (let index = 0; index < ramp.length; index += 1) {
    result = predict(ramp.slice(0, index + 1), state, index * 2000);
    state = result.next;
  }

  assert.equal(result.risk, "HIGH");
  assert.equal(typeof result.etaSeconds, "number");
  assert.match(result.reason, /latency rose .*x.*last 10 seconds/i);
});

test("rising-latency reasons use singular and plural elapsed-time units", () => {
  const oneSecond = predict(
    [100, 300],
    initialState(),
    1000,
    1000,
  );
  const threeSeconds = predict(
    [100, 200, 300, 400],
    initialState(),
    3000,
    1000,
  );

  assert.match(oneSecond.reason, /over the last 1 second\./i);
  assert.match(threeSeconds.reason, /over the last 3 seconds\./i);
});

test("two consecutive timeouts raise risk to HIGH", () => {
  const first = predict([null], initialState(), 0);
  assert.notEqual(first.risk, "HIGH");

  const second = predict([null, null], first.next, 2000);
  assert.equal(second.risk, "HIGH");
  assert.match(second.reason, /2 consecutive network timeouts/i);
});

test("one latency spike does not flip risk", () => {
  const result = predict([50, 50, 50, 50, 850], initialState(), 0);
  assert.equal(result.risk, "LOW");
  assert.equal(result.next.badStreak, 1);
  assert.equal("etaSeconds" in result, false);
});

test("risk recovery requires three good readings", () => {
  const stableSamples = [50, 51, 49, 52, 48, 50];
  let state = initialState("HIGH");

  for (let reading = 1; reading <= 2; reading += 1) {
    const result = predict(stableSamples, state, reading * 2000);
    assert.equal(result.risk, "HIGH");
    state = result.next;
  }

  const recovered = predict(stableSamples, state, 6000);
  assert.equal(recovered.risk, "LOW");
  assert.equal(recovered.next.lastChangeAt, 6000);
});

test("getCondition follows the tunnel timeline", () => {
  assert.deepEqual(getCondition(1000), {
    state: "4G",
    latencyMs: 50,
    failureRate: 0,
    bandwidthKbps: 20_000,
  });
  assert.deepEqual(getCondition(4500), {
    state: "WORSENING",
    latencyMs: 480,
    failureRate: 0,
    bandwidthKbps: 1500,
  });
  assert.deepEqual(getCondition(7000), {
    state: "VERY_SLOW",
    latencyMs: 1500,
    failureRate: 0.3,
    bandwidthKbps: 150,
  });
  assert.deepEqual(getCondition(10_000), {
    state: "OFFLINE",
    latencyMs: 0,
    failureRate: 1,
    bandwidthKbps: 0,
  });
  assert.deepEqual(getCondition(13_000), {
    state: "4G",
    latencyMs: 50,
    failureRate: 0,
    bandwidthKbps: 20_000,
  });
});

test("the same seed produces the same simulated failures", async () => {
  async function runFailures(seed) {
    const simulatedFetch = createSimulatedFetch(
      async () => new Response("ok"),
      () => 7000,
      seed,
    );
    const requests = Array.from({ length: 30 }, async () => {
      try {
        await simulatedFetch("/test");
        return false;
      } catch (error) {
        assert.ok(error instanceof TypeError);
        assert.equal(error.message, "Failed to fetch");
        return true;
      }
    });
    return Promise.all(requests);
  }

  const firstPattern = await runFailures(12345);
  const repeatedPattern = await runFailures(12345);
  const differentPattern = await runFailures(54321);

  assert.deepEqual(firstPattern, repeatedPattern);
  assert.ok(firstPattern.some(Boolean), "the run should include at least one failure");
  assert.ok(
    firstPattern.some((failed) => !failed),
    "the run should include at least one successful request",
  );
  assert.notDeepEqual(firstPattern, differentPattern);
});

test("metrics count body bytes without relying on content-length", async () => {
  const metrics = createMetrics();
  const measuredFetch = wrapFetch(
    metrics,
    async () => new Response("hello"),
  );

  const response = await measuredFetch("/body");
  assert.equal(response.headers.get("content-length"), null);
  assert.equal(metrics.snapshot().requests, 1);
  assert.equal(metrics.snapshot().failedRequests, 0);
  assert.equal(metrics.snapshot().bytes, 5);

  metrics.markUsable();
  assert.equal(typeof metrics.snapshot().timeToUsablePageMs, "number");
});

test("metrics count unsuccessful responses and thrown fetch failures", async () => {
  const metrics = createMetrics();
  const failedResponseFetch = wrapFetch(
    metrics,
    async () => new Response("bad", { status: 503 }),
  );
  const failedResponse = await failedResponseFetch("/unavailable");
  assert.equal(failedResponse.status, 503);

  const thrownFetch = wrapFetch(metrics, async () => {
    throw new TypeError("Failed to fetch");
  });
  await assert.rejects(thrownFetch("/offline"), /Failed to fetch/);

  assert.deepEqual(metrics.snapshot(), {
    requests: 2,
    failedRequests: 2,
    bytes: 3,
    timeToUsablePageMs: null,
  });
});

test("metrics deduplicate repeated request IDs and reset cleanly", async () => {
  const metrics = createMetrics();
  const measuredFetch = wrapFetch(
    metrics,
    async () => new Response("hello"),
  );
  const init = { headers: { "X-Request-ID": "same-request" } };

  await measuredFetch("/body", init);
  await measuredFetch("/body", init);
  assert.deepEqual(metrics.snapshot(), {
    requests: 1,
    failedRequests: 0,
    bytes: 5,
    timeToUsablePageMs: null,
  });

  metrics.reset();
  assert.deepEqual(metrics.snapshot(), {
    requests: 0,
    failedRequests: 0,
    bytes: 0,
    timeToUsablePageMs: null,
  });
});

test("one timeout followed by good readings never raises risk", () => {
  let state = initialPredictorState();
  const readings = [null, 50, 50, 50, 50, 50, 50, 50];
  const risks = [];

  for (let index = 0; index < readings.length; index += 1) {
    const result = predict(
      readings.slice(Math.max(0, index - 5), index + 1),
      state,
      index * 500,
      500,
    );
    risks.push(result.risk);
    state = result.next;
  }

  assert.ok(risks.every((risk) => risk === "LOW"));
});

test("one 500 ms blip followed by 50 ms readings stays LOW", () => {
  let state = initialPredictorState();
  const readings = [50, 50, 500, 50, 50, 50, 50, 50];
  const risks = [];

  for (let index = 0; index < readings.length; index += 1) {
    const result = predict(
      readings.slice(Math.max(0, index - 5), index + 1),
      state,
      index * 500,
      500,
    );
    risks.push(result.risk);
    state = result.next;
  }

  assert.ok(risks.every((risk) => risk === "LOW"));
});

test("a genuine ramp raises LOW to MEDIUM then HIGH without raise cooldown", () => {
  let result = predict([300], initialPredictorState(), 0, 500);
  assert.equal(result.risk, "LOW");

  result = predict([300, 300], result.next, 500, 500);
  assert.equal(result.risk, "MEDIUM");

  result = predict([50, 55, 70, 200, 500], result.next, 1000, 500);
  assert.equal(result.risk, "MEDIUM");

  result = predict(
    [50, 55, 70, 200, 500, 900],
    result.next,
    1500,
    500,
  );
  assert.equal(result.risk, "HIGH");
});

test("a 500 ms interval drives elapsed text, ETA, and early HIGH lead time", () => {
  const ramp = predict(
    [45, 50, 95, 210, 480, 850],
    { ...initialPredictorState(), badStreak: 1 },
    10_000,
    500,
  );
  assert.equal(ramp.risk, "HIGH");
  assert.equal(ramp.etaSeconds, 1);
  assert.match(ramp.reason, /last 2\.5 seconds/i);

  let state = initialPredictorState();
  const samples = [];
  let highAt;

  for (let timeMs = 0; timeMs <= 15_000; timeMs += 500) {
    const condition = getCondition(timeMs);
    samples.push(condition.state === "OFFLINE" ? null : condition.latencyMs);
    const result = predict(samples.slice(-6), state, timeMs, 500);
    state = result.next;

    if (highAt === undefined && result.risk === "HIGH") {
      highAt = timeMs;
    }
  }

  assert.notEqual(highAt, undefined, "the predictor should reach HIGH");
  assert.ok(highAt < 9000, `HIGH was reached at ${highAt} ms, not before OFFLINE`);
  const leadTimeSeconds = (9000 - highAt) / 1000;
  console.log(`Predictor lead time before OFFLINE: ${leadTimeSeconds.toFixed(1)} seconds.`);
});

test("cooldown delays lowering risk but not raising it", () => {
  const samples = [50, 50, 50, 50, 50, 50];
  let state = {
    ...initialPredictorState(),
    risk: "HIGH",
    lastChangeAt: 5000,
  };

  for (const timeMs of [6000, 7000, 8000]) {
    const result = predict(samples, state, timeMs, 500);
    assert.equal(result.risk, "HIGH");
    state = result.next;
  }

  const afterCooldown = predict(samples, state, 11_000, 500);
  assert.equal(afterCooldown.risk, "LOW");
});

test("steady 190 ms readings recover from HIGH to LOW after cooldown", () => {
  let state = {
    ...initialPredictorState(),
    risk: "HIGH",
    lastChangeAt: 0,
  };
  const results = [];

  for (const now of [2000, 4000, 6000]) {
    const result = predict(Array(6).fill(190), state, now, 2000);
    results.push(result);
    state = result.next;
  }

  assert.deepEqual(
    results.map((result) => result.next.goodStreak),
    [1, 2, 0],
  );
  assert.deepEqual(
    results.map((result) => result.risk),
    ["HIGH", "HIGH", "LOW"],
  );
  assert.equal(results[2].risk, "LOW");
  assert.equal(results[2].next.lastChangeAt, 6000);
});

test("steady 100 ms readings recover from HIGH to LOW after cooldown", () => {
  let state = {
    ...initialPredictorState(),
    risk: "HIGH",
    lastChangeAt: 0,
  };
  const results = [];

  for (const now of [2000, 4000, 6000]) {
    const result = predict(Array(6).fill(100), state, now, 2000);
    results.push(result);
    state = result.next;
  }

  assert.deepEqual(
    results.map((result) => result.risk),
    ["HIGH", "HIGH", "LOW"],
  );
});

test("steady 100 ms readings recover from MEDIUM to LOW", () => {
  let state = {
    ...initialPredictorState(),
    risk: "MEDIUM",
    lastChangeAt: 0,
  };
  const results = [];

  for (const now of [2000, 4000, 6000]) {
    const result = predict(Array(6).fill(100), state, now, 2000);
    results.push(result);
    state = result.next;
  }

  assert.deepEqual(
    results.map((result) => result.risk),
    ["MEDIUM", "MEDIUM", "LOW"],
  );
});

test("steady 190 ms readings from LOW stay LOW and never reach HIGH", () => {
  let state = initialPredictorState();
  const risks = [];

  for (const now of [0, 2000, 4000, 6000, 8000, 10_000]) {
    const result = predict(Array(6).fill(190), state, now, 2000);
    risks.push(result.risk);
    state = result.next;
  }

  assert.ok(risks.every((risk) => risk === "LOW"));
  assert.ok(!risks.includes("HIGH"));
});

test("an aborted signal rejects with AbortError before or during a wait", async () => {
  const simulatedFetch = createSimulatedFetch(
    async () => new Response("ok"),
    () => 1000,
    1,
  );
  const beforeWait = new AbortController();
  beforeWait.abort();

  await assert.rejects(
    simulatedFetch("/test", { signal: beforeWait.signal }),
    (error) => error instanceof DOMException && error.name === "AbortError",
  );

  const duringWait = new AbortController();
  const pendingRequest = simulatedFetch("/test", { signal: duringWait.signal });
  setTimeout(() => duringWait.abort(), 5);
  await assert.rejects(
    pendingRequest,
    (error) => error instanceof DOMException && error.name === "AbortError",
  );
});
