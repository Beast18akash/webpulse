import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createMetrics, wrapFetch } from "../lib/metrics.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.startsWith("./") &&
      !/\.[a-z]+$/i.test(specifier) &&
      context.parentURL?.includes("/lib/")
    ) {
      return nextResolve(
        new URL(`${specifier}.ts`, context.parentURL).href,
        context,
      );
    }
    return nextResolve(specifier, context);
  },
});

const { runSimulation } = await import("../lib/simulatorEngine.ts");

function bodyOfSize(size) {
  return new Uint8Array(size);
}

function createBaseFetch({ failPrefetch = false } = {}) {
  return async (input, init = {}) => {
    const url = new URL(String(input), "https://pulsecart.test");
    const tag = new Headers(init.headers).get("X-Request-Tag");

    if (failPrefetch && tag === "background" && url.pathname.startsWith("/product/")) {
      throw new TypeError("Prefetch unavailable");
    }
    if (url.pathname === "/api/checkout") {
      return new Response(bodyOfSize(100), { status: 200 });
    }
    if (
      url.pathname === "/api/products" ||
      url.pathname.startsWith("/api/products/")
    ) {
      return new Response(bodyOfSize(2657), { status: 200 });
    }
    if (url.pathname.startsWith("/products/")) {
      const size = url.pathname.includes("-lite") ? 8000 : 150_000;
      return new Response(bodyOfSize(size), { status: 200 });
    }
    if (url.pathname.startsWith("/product/")) {
      return new Response(bodyOfSize(256), { status: 200 });
    }
    return new Response("ok", { status: 200 });
  };
}

function createOptions(overrides = {}) {
  return {
    baseFetch: createBaseFetch(),
    now: () => 0,
    sleep: async () => {},
    seed: 12345,
    ...overrides,
  };
}

function printResults(result) {
  const rows = ["standard", "pro"].map((side) => {
    const value = result[side];
    return [
      side,
      value.requests,
      value.failedUserRequests,
      value.failedBackgroundRequests,
      value.bytes,
      value.timeToUsable,
      value.ordersSaved,
      value.ordersLost,
      value.finalOrderStatus,
      value.highRiskAtMs,
      value.leadTimeSeconds,
    ].join(" | ");
  });
  console.log(
    [
      "Side | Requests | Failed user | Failed background | Bytes | Usable ms | Saved | Lost | Final status | HIGH ms | Lead s",
      ...rows,
    ].join("\n"),
  );
}

test("Standard loses checkout while Pro queues and syncs it after the drop", async () => {
  const result = await runSimulation(createOptions());

  assert.equal(result.standard.ordersLost, 1);
  assert.equal(result.standard.finalOrderStatus, "lost");
  assert.equal(result.pro.ordersSaved, 1);
  assert.equal(result.pro.ordersLost, 0);
  assert.equal(result.pro.finalOrderStatus, "synced");
  assert.ok(
    result.pro.requestLog.some(
      (request) =>
        request.url === "/api/checkout" &&
        request.tMs >= 12_000 &&
        request.tag === "user",
    ),
    "Pro should retry the queued checkout after 12 seconds",
  );

  printResults(result);
});

test("Pro transfers fewer bytes than Standard and uses separate metrics", async () => {
  const result = await runSimulation(createOptions());

  assert.ok(result.pro.bytes < result.standard.bytes);
  assert.notEqual(result.pro.requests, result.standard.requests);
  assert.notEqual(result.pro.requestLog, result.standard.requestLog);
});

test("Pro detail loads use lite images after risk reaches MEDIUM", async () => {
  const result = await runSimulation(
    createOptions({ scenario: { detailOpenAtMs: 6000 } }),
  );
  const liteImages = result.pro.requestLog.filter(
    (request) => request.url.includes("-lite"),
  );

  assert.equal(liteImages.length, 3);
});

test("Pro raises HIGH before offline and reports positive lead time", async () => {
  const result = await runSimulation(createOptions());

  assert.notEqual(result.pro.highRiskAtMs, null);
  assert.ok(result.pro.highRiskAtMs < 9000);
  assert.ok(result.pro.leadTimeSeconds > 0);
  console.log(`Pro lead time before OFFLINE: ${result.pro.leadTimeSeconds} seconds.`);
});

test("a repeated seed produces identical side results", async () => {
  const first = await runSimulation(createOptions());
  const second = await runSimulation(createOptions());

  assert.deepEqual(first, second);
});

test("prefetch failures are background failures, not user failures", async () => {
  const result = await runSimulation(
    createOptions({ baseFetch: createBaseFetch({ failPrefetch: true }) }),
  );

  assert.ok(result.pro.failedBackgroundRequests >= 3);
  assert.equal(result.pro.failedUserRequests, 1);
});

test("Pro does not poll products while polling is paused", async () => {
  const result = await runSimulation(createOptions());
  const pausedPolls = result.pro.requestLog.filter(
    (request) =>
      request.url === "/api/products" &&
      request.tag === "background" &&
      request.pollPaused,
  );

  assert.deepEqual(pausedPolls, []);
  assert.ok(result.pro.timeline.some((point) => point.risk === "MEDIUM"));
});

test("every request has a unique ID and an explicit audience tag", async () => {
  const result = await runSimulation(createOptions());
  for (const side of Object.values(result)) {
    const ids = side.requestLog.map((request) => request.requestId);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(
      side.requestLog.every(
        (request) => request.tag === "user" || request.tag === "background",
      ),
    );
  }
});

test("metrics add bytes from concurrent response bodies", async () => {
  const metrics = createMetrics();
  const measuredFetch = wrapFetch(
    metrics,
    async () => new Response(new Uint8Array(150_000)),
  );

  await Promise.all(
    Array.from({ length: 10 }, (_, index) =>
      measuredFetch("/image", {
        headers: { "X-Request-ID": `image-${index}` },
      }),
    ),
  );

  assert.equal(metrics.snapshot().bytes, 1_500_000);
});
