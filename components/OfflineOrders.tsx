"use client";

import { useEffect, useState } from "react";
import { SMART_MODE } from "@/lib/config";
import { orderBadge } from "@/lib/checkoutUi";
import { getQueue } from "@/lib/queueClient";
import type { OfflineOrder, OfflineQueue } from "@/lib/offlineQueue";

export function OfflineOrders() {
  const [orders, setOrders] = useState<OfflineOrder[]>([]);
  const [now, setNow] = useState(0);
  const [queue, setQueue] = useState<OfflineQueue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);

  useEffect(() => {
    if (!SMART_MODE) {
      return;
    }

    let active = true;
    let unsubscribe = () => {};
    void getQueue()
      .then((sharedQueue) => {
        if (!active || !sharedQueue) {
          return;
        }

        setQueue(sharedQueue);
        const refresh = () => {
          void sharedQueue
            .list()
            .then((nextOrders) => {
              if (active) {
                setOrders(nextOrders.sort((left, right) => right.createdAt - left.createdAt));
                setNow(Date.now());
                setError(null);
              }
            })
            .catch((cause: unknown) => {
              if (active) {
                setError(
                  cause instanceof Error
                    ? cause.message
                    : "Saved orders could not be loaded.",
                );
              }
            });
        };
        unsubscribe = sharedQueue.subscribe(refresh);
        refresh();
      })
      .catch((cause: unknown) => {
        if (active) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Saved orders could not be loaded.",
          );
        }
      });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  async function confirmOrder(orderId: string) {
    if (!queue) {
      return;
    }
    setBusyOrderId(orderId);
    setError(null);
    try {
      const confirmed = await queue.confirm(orderId);
      if (!confirmed) {
        setError("This order is no longer waiting for confirmation.");
        return;
      }
      await queue.flush();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "The order could not be confirmed.",
      );
    } finally {
      setBusyOrderId(null);
    }
  }

  async function discardOrder(orderId: string) {
    if (!queue) {
      return;
    }
    setBusyOrderId(orderId);
    setError(null);
    try {
      const discarded = await queue.discard(orderId);
      if (!discarded) {
        setError("This order could not be found.");
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "The order could not be discarded.",
      );
    } finally {
      setBusyOrderId(null);
    }
  }

  if (!SMART_MODE) {
    return null;
  }

  return (
    <section
      aria-label="Saved offline orders"
      className="mt-6 border-t border-stone-200 pt-5"
    >
      <h3 className="text-base font-bold text-stone-900">Saved orders</h3>
      {error && (
        <p className="mt-2 rounded-lg bg-rose-50 p-2 text-sm text-rose-800" role="alert">
          {error}
        </p>
      )}
      {orders.length === 0 ? (
        <p className="mt-2 text-sm text-stone-500">No saved orders.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {orders.map((order) => {
            const badge = orderBadge(order, now);
            return (
              <li
                className="min-w-0 rounded-xl border border-stone-200 p-3"
                key={order.orderId}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`rounded-full px-2.5 py-1 text-xs font-semibold ${badge.className}`}
                  >
                    {badge.label}
                  </span>
                  <span className="text-xs text-stone-500">{badge.ageLabel}</span>
                </div>
                <p className="mt-2 break-all text-xs text-stone-600">
                  Order ID: {order.orderId}
                </p>
                {order.status === "needs-confirmation" && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      className="min-h-9 rounded-lg bg-indigo-600 px-3 text-sm font-semibold text-white disabled:opacity-60"
                      disabled={busyOrderId === order.orderId}
                      onClick={() => void confirmOrder(order.orderId)}
                      type="button"
                    >
                      Confirm
                    </button>
                    <button
                      className="min-h-9 rounded-lg border border-stone-300 px-3 text-sm font-semibold text-stone-700 disabled:opacity-60"
                      disabled={busyOrderId === order.orderId}
                      onClick={() => void discardOrder(order.orderId)}
                      type="button"
                    >
                      Discard
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
