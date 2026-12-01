import assert from "node:assert/strict";
import test from "node:test";
import { describeCheckoutResult, orderBadge } from "../lib/checkoutUi.ts";

function order(status, createdAt = 1000, lastError) {
  return {
    orderId: "order-123",
    items: [],
    total: 25,
    createdAt,
    status,
    attempts: 0,
    lastError,
  };
}

test("checkout results map to the expected cart and message behavior", () => {
  const cases = [
    {
      result: { kind: "synced", order: order("synced") },
      cartAction: "clear",
      includes: "Order confirmed",
    },
    {
      result: { kind: "queued", order: order("queued") },
      cartAction: "clear",
      includes: "Saved offline. We will send it when your signal returns.",
    },
    {
      result: {
        kind: "server-error",
        retryable: true,
        order: order("failed"),
      },
      cartAction: "keep",
      includes: "Please try again",
    },
    {
      result: {
        kind: "rejected",
        order: order("failed", 1000, "Checkout returned HTTP 400."),
      },
      cartAction: "keep",
      includes: "HTTP 400",
    },
    {
      result: {
        kind: "needs-confirmation",
        order: order("needs-confirmation"),
      },
      cartAction: "keep",
      includes: "needs confirmation",
    },
  ];

  for (const { result, cartAction, includes } of cases) {
    const description = describeCheckoutResult(result);
    assert.equal(description.cartAction, cartAction);
    assert.ok(description.message.includes(includes));
  }
});

test("each order status maps to its expected badge", () => {
  const labels = {
    queued: "Queued, waiting for signal",
    sending: "Sending...",
    synced: "Synced",
    "needs-confirmation": "Needs confirmation",
    failed: "Failed",
  };

  for (const [status, label] of Object.entries(labels)) {
    assert.equal(orderBadge(order(status), 1000).label, label);
  }
});

test("saved ages use readable singular, plural, and recent wording", () => {
  const now = 10 * 24 * 60 * 60 * 1000;
  assert.equal(orderBadge(order("queued", now), now).ageLabel, "Saved just now");
  assert.equal(
    orderBadge(order("queued", now - 60 * 60 * 1000), now).ageLabel,
    "Saved 1 hour ago",
  );
  assert.equal(
    orderBadge(order("queued", now - 3 * 60 * 60 * 1000), now).ageLabel,
    "Saved 3 hours ago",
  );
});
