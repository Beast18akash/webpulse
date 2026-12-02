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

const PRODUCTS = [
  "smartphone",
  "wireless-earbuds",
  "bluetooth-speaker",
  "power-bank",
  "smart-watch",
  "basmati-rice",
  "whole-wheat-atta",
  "sunflower-oil",
  "assam-tea",
  "digestive-biscuits",
].map((id) => ({
  id,
  hdImage: `/products/${id}-hd.svg`,
  liteImage: `/products/${id}-lite.svg`,
}));

function bodyOfSize(size) {
  return new Uint8Array(size);
}

function createBaseFetch({ failPrefetch = false } = {}) {
  return async (input, init = {}) => {
    const url = new URL(String(input), "https://pulsecart.test");
    const tag = new Headers(init.headers).get("X-Request-Tag");

    if (
      failPrefetch &&
      tag === "background" &&
      url.pathname.startsWith("/product/")
    ) {
      throw new TypeError("Prefetch unavailable");
    }
    if (url.pathname === "/api/ping") {
      return new Response(null, { status: 200 });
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
    scenario: { products: PRODUCTS },
    ...overrides,
  };
}

function printPolicyTable(result) {
  console.log(`\n${result.probePolicy.toUpperCase()} PROBE POLICY`);
  console.log(
    "Side | Requests | Probes | Probe bytes | Failed user | Failed background | Total bytes incl. probes | Bytes excl. probes | All views median/p95/success-median/completed/failed | Degraded views median/p95/success-median/completed/failed | Orders saved/lost | Final order | HIGH at ms | Lead s | Data saved incl./excl. probes",
  );
  for (const sideName of ["standard", "pro"]) {
    const side = result[sideName];
    console.log(
      [
        sideName,
        side.requests,
        side.probeRequests,
        side.probeBytes,
        side.failedUserRequests,
        side.failedBackgroundRequests,
        side.bytesIncludingProbes,
        side.bytesExcludingProbes,
        `${side.allViews.medianLoadMs}/${side.allViews.p95LoadMs}/${side.allViews.successOnlyMedianLoadMs}/${side.allViews.completedViews}/${side.allViews.failedViews}`,
        `${side.degradedWindow.medianLoadMs}/${side.degradedWindow.p95LoadMs}/${side.degradedWindow.successOnlyMedianLoadMs}/${side.degradedWindow.completedViews}/${side.degradedWindow.failedViews}`,
        `${side.ordersSaved}/${side.ordersLost}`,
        side.finalOrderStatus,
        side.highRiskAtMs,
        side.leadTimeSeconds,
        `${result.dataSavedIncludingProbes}/${result.dataSavedExcludingProbes}`,
      ].join(" | "),
    );
  }
}

async function runPolicy(probePolicy) {
  return runSimulation(createOptions({ probePolicy }));
}

test("real and fast policies run the requested scenario and print full tables", async () => {
  const real = await runPolicy("real");
  const fast = await runPolicy("fast");

  printPolicyTable(real);
  printPolicyTable(fast);

  for (const result of [real, fast]) {
    assert.equal(result.standard.pageViews.length, 10);
    assert.equal(result.pro.pageViews.length, 10);
    assert.deepEqual(
      result.standard.pageViews.slice(1).map(({ startedAtMs }) => startedAtMs),
      [1500, 3000, 4500, 6000, 7500, 9000, 10_500, 12_000, 13_500],
    );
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
      "Pro should retry the queued checkout after connectivity returns",
    );
    assert.equal(result.standard.probeRequests, 0);
    assert.ok(result.pro.probeRequests > 0);
    if (result.probePolicy === "fast") {
      assert.equal(result.pro.probeRequests, 30);
    }
    assert.ok(result.pro.probeBytes >= 0);
    assert.equal(
      result.pro.failedUserRequests,
      result.pro.requestLog.filter(
        (request) => request.tag === "user" && request.failed,
      ).length,
      "probe failures must not be included in user failures",
    );
  }
});

test("Pro has no worse degraded-window median, p95, or failed-view count", async () => {
  for (const probePolicy of ["real", "fast"]) {
    const result = await runPolicy(probePolicy);
    assert.ok(
      result.pro.degradedWindow.medianLoadMs <=
        result.standard.degradedWindow.medianLoadMs,
      `${probePolicy}: Pro median ${result.pro.degradedWindow.medianLoadMs} should be no worse than Standard ${result.standard.degradedWindow.medianLoadMs}`,
    );
    assert.ok(
      result.pro.degradedWindow.p95LoadMs <=
        result.standard.degradedWindow.p95LoadMs,
      `${probePolicy}: Pro p95 ${result.pro.degradedWindow.p95LoadMs} should be no worse than Standard ${result.standard.degradedWindow.p95LoadMs}`,
    );
    assert.ok(
      result.pro.degradedWindow.failedViews <=
        result.standard.degradedWindow.failedViews,
      `${probePolicy}: Pro failed ${result.pro.degradedWindow.failedViews} views, Standard failed ${result.standard.degradedWindow.failedViews}`,
    );
  }
});

test("the fast policy reaches HIGH before offline and reports positive lead time", async () => {
  const result = await runPolicy("fast");
  assert.notEqual(result.pro.highRiskAtMs, null);
  assert.ok(result.pro.highRiskAtMs < 9000);
  assert.ok(result.pro.leadTimeSeconds > 0);
  console.log(`Fast-policy lead time before OFFLINE: ${result.pro.leadTimeSeconds} seconds.`);
});

test("Pro transfers fewer non-probe bytes and reports both savings measures", async () => {
  for (const probePolicy of ["real", "fast"]) {
    const result = await runPolicy(probePolicy);
    assert.ok(
      result.pro.bytesExcludingProbes < result.standard.bytesExcludingProbes,
    );
    assert.equal(
      result.dataSavedExcludingProbes,
      result.standard.bytesExcludingProbes - result.pro.bytesExcludingProbes,
    );
    assert.equal(
      result.dataSavedIncludingProbes,
      result.standard.bytesIncludingProbes - result.pro.bytesIncludingProbes,
    );
    assert.equal(
      result.pro.bytesIncludingProbes,
      result.pro.bytesExcludingProbes + result.pro.probeBytes,
    );
  }
});

test("probe requests are reported separately and never count as user failures", async () => {
  const result = await runPolicy("real");
  const proProbes = result.pro.requestLog.filter(
    ({ tag }) => tag === "probe",
  );
  assert.equal(result.pro.probeRequests, proProbes.length);
  assert.equal(
    result.pro.probeBytes,
    proProbes.reduce((sum, request) => sum + request.bytes, 0),
  );
  assert.equal(result.pro.userRequests, result.pro.requestLog.filter(({ tag }) => tag === "user").length);
  assert.equal(
    result.pro.failedUserRequests,
    result.pro.requestLog.filter(({ tag, failed }) => tag === "user" && failed).length,
  );
});

test("each probe policy reports its actual lead time without clamping", async () => {
  for (const probePolicy of ["real", "fast"]) {
    const result = await runPolicy(probePolicy);
    const { highRiskAtMs, leadTimeSeconds } = result.pro;
    if (highRiskAtMs === null) {
      assert.equal(leadTimeSeconds, null);
    } else {
      assert.equal(leadTimeSeconds, (9000 - highRiskAtMs) / 1000);
    }
    console.log(
      `${probePolicy} policy lead time: ${leadTimeSeconds ?? "no HIGH prediction"} seconds.`,
    );
  }
});

test("repeated seeds produce identical request, probe, and page-load results", async () => {
  for (const probePolicy of ["real", "fast"]) {
    const first = await runPolicy(probePolicy);
    const second = await runPolicy(probePolicy);
    assert.deepEqual(first, second);
  }
});

test("prefetch failures are background failures, not user failures", async () => {
  const result = await runSimulation(
    createOptions({
      probePolicy: "fast",
      baseFetch: createBaseFetch({ failPrefetch: true }),
    }),
  );

  assert.ok(result.pro.failedBackgroundRequests >= 3);
  assert.equal(
    result.pro.failedUserRequests,
    result.pro.requestLog.filter(
      ({ tag, failed }) => tag === "user" && failed,
    ).length,
  );
});

test("Pro does not poll products while polling is paused", async () => {
  const result = await runPolicy("fast");
  const pausedPolls = result.pro.requestLog.filter(
    (request) =>
      request.url === "/api/products" &&
      request.tag === "background" &&
      request.pollPaused,
  );

  assert.deepEqual(pausedPolls, []);
  assert.ok(result.pro.timeline.some((point) => point.risk !== "LOW"));
});

test("all requests have unique IDs and carry a valid tag", async () => {
  const result = await runPolicy("real");
  for (const side of Object.values(result).filter(
    (value) => typeof value === "object" && "requestLog" in value,
  )) {
    const ids = side.requestLog.map((request) => request.requestId);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(
      side.requestLog.every((request) =>
        ["user", "background", "probe"].includes(request.tag),
      ),
    );
  }
});

test("optional progress snapshots expose live network and side state", async () => {
  const snapshots = [];
  await runSimulation(
    createOptions({
      onProgress(snapshot) {
        snapshots.push(snapshot);
      },
    }),
  );

  assert.ok(snapshots.length > 0);
  assert.ok(snapshots.some(({ networkState }) => networkState === "OFFLINE"));
  assert.ok(snapshots.some(({ pro }) => pro.risk === "HIGH"));
  assert.ok(
    snapshots.some(({ standard }) =>
      standard.products.some(({ status }) => status === "HD loaded"),
    ),
  );
  const finalSnapshot = snapshots[snapshots.length - 1];
  assert.equal(finalSnapshot.standard.orderStatus, "LOST");
  assert.equal(finalSnapshot.pro.orderStatus, "Synced");
});

test("capped failed-view times contribute to percentiles and remain separately counted", async () => {
  const result = await runPolicy("real");
  for (const side of [result.standard, result.pro]) {
    for (const stats of [side.allViews, side.degradedWindow]) {
      assert.ok(stats.viewCount > 0);
      assert.ok(stats.failedViews >= 0);
      assert.ok(stats.failedViews <= stats.viewCount);
      assert.equal(stats.completedViews + stats.failedViews, stats.viewCount);
      assert.ok(
        side.pageViews
          .filter(
            (view) =>
              stats === side.allViews ||
              (view.startedAtMs >= 3000 && view.startedAtMs <= 12_000),
          )
          .every((view) =>
            view.failed ? view.loadMs === 8000 : view.loadMs < 8000,
          ),
      );
      assert.ok(
        stats.medianLoadMs === null || stats.p95LoadMs >= stats.medianLoadMs,
      );
    }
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
