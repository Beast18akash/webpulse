import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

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

const {
  buildScoreboardRows,
  formatBytes,
  formatMs,
  simulatorStatusMessage,
  winnerForMetric,
} = await import("../lib/simulatorView.ts");

function viewStats(medianLoadMs, failedViews, completedViews) {
  return {
    viewCount: failedViews + completedViews,
    medianLoadMs,
    p95LoadMs: medianLoadMs,
    successOnlyMedianLoadMs: medianLoadMs,
    completedViews,
    failedViews,
  };
}

function side(overrides = {}) {
  return {
    allViews: viewStats(1000, 4, 6),
    degradedWindow: viewStats(5000, 3, 2),
    bytesExcludingProbes: 2_000_000,
    probeRequests: 0,
    ordersSaved: 0,
    ordersLost: 1,
    leadTimeSeconds: null,
    finalOrderStatus: "lost",
    ...overrides,
  };
}

function resultFixture() {
  return {
    probePolicy: "real",
    standard: side(),
    pro: side({
      allViews: viewStats(800, 2, 8),
      degradedWindow: viewStats(2000, 1, 4),
      bytesExcludingProbes: 1_000_000,
      probeRequests: 9,
      ordersSaved: 1,
      ordersLost: 0,
      leadTimeSeconds: 1.5,
      finalOrderStatus: "synced",
    }),
    dataSavedIncludingProbes: 1_000_000,
    dataSavedExcludingProbes: 1_000_000,
  };
}

test("formats transferred bytes in KB and durations in readable units", () => {
  assert.equal(formatBytes(1024), "1.0 KB");
  assert.equal(formatBytes(1_500_000), "1,464.8 KB");
  assert.equal(formatMs(245), "245 ms");
  assert.equal(formatMs(1250), "1.3 s");
  assert.equal(formatMs(null), "—");
});

test("builds scoreboard rows from the supplied simulation result", () => {
  const rows = buildScoreboardRows(resultFixture());
  const row = (key) => rows.find((entry) => entry.key === key);

  assert.equal(row("all-median").standard, "1.0 s");
  assert.equal(row("all-median").pro, "800 ms");
  assert.equal(row("all-failed").standard, "4");
  assert.equal(row("all-failed").pro, "2");
  assert.equal(row("bytes").standard, "1,953.1 KB");
  assert.equal(row("bytes").pro, "976.6 KB");
  assert.equal(row("probes").standard, "0");
  assert.equal(row("probes").pro, "9");
  assert.equal(row("orders-saved").pro, "1");
  assert.equal(row("orders-lost").pro, "0");
  assert.equal(row("lead-time").pro, "1.5 s");
});

test("highlights metric winners and leaves ties or incomparable values neutral", () => {
  const rows = buildScoreboardRows(resultFixture());
  const row = (key) => rows.find((entry) => entry.key === key);

  assert.equal(row("all-median").winner, "pro");
  assert.equal(row("all-failed").winner, "pro");
  assert.equal(row("all-completed").winner, "pro");
  assert.equal(row("bytes").winner, "pro");
  assert.equal(row("lead-time").winner, "pro");
  assert.equal(row("probes").winner, null);
  assert.equal(winnerForMetric(5, 5, "lower"), null);
  assert.equal(winnerForMetric(null, 5, "higher"), null);
  assert.equal(winnerForMetric(7, 3, "lower"), "pro");
  assert.equal(winnerForMetric(7, 3, "higher"), "standard");
});

test("provides an idle, running, and completed status message", () => {
  assert.equal(
    simulatorStatusMessage(false, null),
    "Ready to run a 15-second simulated tunnel drop test.",
  );
  assert.equal(
    simulatorStatusMessage(true, null),
    "Simulation running. Live results are updating.",
  );
  assert.equal(
    simulatorStatusMessage(false, resultFixture()),
    "Simulation complete. Run again to repeat the test.",
  );
});
