import type { OfflineOrder, OrderStatus, SubmitResult } from "./offlineQueue";

export type CheckoutDescription = {
  message: string;
  cartAction: "clear" | "keep";
};

export function describeCheckoutResult(
  result: SubmitResult,
): CheckoutDescription {
  switch (result.kind) {
    case "synced":
      return {
        message: `Order confirmed. Order ID: ${result.order.orderId}`,
        cartAction: "clear",
      };
    case "queued":
      return {
        message: `Saved offline. We will send it when your signal returns. Order ID: ${result.order.orderId}`,
        cartAction: "clear",
      };
    case "server-error":
      return {
        message: `Checkout could not complete. Please try again. Order ID: ${result.order.orderId}`,
        cartAction: "keep",
      };
    case "rejected": {
      const status = result.order.lastError?.match(/HTTP (\d{3})/)?.[1];
      return {
        message: status
          ? `Checkout was rejected (HTTP ${status}). Review your cart and try again.`
          : "Checkout was rejected. Review your cart and try again.",
        cartAction: "keep",
      };
    }
    case "needs-confirmation":
      return {
        message: `Order ${result.order.orderId} needs confirmation before it can be sent. Review it in saved orders.`,
        cartAction: "keep",
      };
  }
}

const orderStatusBadges: Record<OrderStatus, { label: string; className: string }> = {
  queued: {
    label: "Queued, waiting for signal",
    className: "bg-amber-100 text-amber-900",
  },
  sending: {
    label: "Sending...",
    className: "bg-blue-100 text-blue-900",
  },
  synced: {
    label: "Synced",
    className: "bg-emerald-100 text-emerald-900",
  },
  "needs-confirmation": {
    label: "Needs confirmation",
    className: "bg-amber-100 text-amber-900",
  },
  failed: {
    label: "Failed",
    className: "bg-rose-100 text-rose-900",
  },
};

function savedAge(createdAt: number, now: number): string {
  const elapsed = Math.max(0, now - createdAt);
  if (elapsed < 60_000) {
    return "Saved just now";
  }

  const units = [
    { duration: 24 * 60 * 60 * 1000, name: "day" },
    { duration: 60 * 60 * 1000, name: "hour" },
    { duration: 60 * 1000, name: "minute" },
  ];
  const unit = units.find(({ duration }) => elapsed >= duration);
  if (!unit) {
    return "Saved just now";
  }

  const count = Math.floor(elapsed / unit.duration);
  return `Saved ${count} ${unit.name}${count === 1 ? "" : "s"} ago`;
}

export function orderBadge(order: OfflineOrder, now: number) {
  return {
    ...orderStatusBadges[order.status],
    ageLabel: savedAge(order.createdAt, now),
  };
}
