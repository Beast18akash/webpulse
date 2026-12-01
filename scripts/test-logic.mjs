import assert from "node:assert/strict";
import test from "node:test";
import { predict } from "../lib/dropPredictor.ts";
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
  });
  assert.deepEqual(getCondition(4500), {
    state: "WORSENING",
    latencyMs: 480,
    failureRate: 0,
  });
  assert.deepEqual(getCondition(7000), {
    state: "VERY_SLOW",
    latencyMs: 1500,
    failureRate: 0.3,
  });
  assert.equal(getCondition(10_000).state, "OFFLINE");
  assert.deepEqual(getCondition(13_000), {
    state: "4G",
    latencyMs: 50,
    failureRate: 0,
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

  assert.deepEqual(await runFailures(12345), await runFailures(12345));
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
