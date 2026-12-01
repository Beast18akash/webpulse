"use client";

import { useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { SMART_MODE } from "@/lib/config";
import { describeCheckoutResult } from "@/lib/checkoutUi";
import { getQueue } from "@/lib/queueClient";
import { useCart } from "@/components/CartProvider";
import type { CartItem } from "@/components/CartProvider";
import { OfflineOrders } from "@/components/OfflineOrders";
import productsData from "@/data/products.json";

type StoreProduct = {
  id: string;
  name: string;
  price: number;
};

type CheckoutAttempt = {
  orderId: string;
  items: CartItem[];
  total: number;
};

type CheckoutResponse = {
  orderId?: string;
  status?: string;
  error?: string;
};

const products = new Map(
  (productsData as StoreProduct[]).map((product) => [product.id, product]),
);
const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

export function CartDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { items, setQty, remove, clear, total } = useCart();
  const [checkingOut, setCheckingOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [confirmationMessage, setConfirmationMessage] = useState<string | null>(
    null,
  );
  const [confirmationIdLabel, setConfirmationIdLabel] = useState("Confirmation");
  const [queueNotice, setQueueNotice] = useState<string | null>(null);
  const pendingAttempt = useRef<CheckoutAttempt | null>(null);

  async function checkout() {
    if (!pendingAttempt.current) {
      pendingAttempt.current = {
        orderId: crypto.randomUUID(),
        items: items.map((item) => ({ ...item })),
        total,
      };
    }

    setCheckingOut(true);
    setError(null);
    setQueueNotice(null);

    try {
      if (SMART_MODE) {
        const queue = await getQueue();
        if (!queue) {
          throw new Error("Offline checkout is unavailable in this browser.");
        }

        const result = await queue.submitOrder(pendingAttempt.current);
        const description = describeCheckoutResult(result);
        if (description.cartAction === "clear") {
          clear();
          pendingAttempt.current = null;
          setConfirmation(result.order.orderId);
          setConfirmationMessage(
            result.kind === "queued"
              ? "Saved offline. We will send it when your signal returns."
              : description.message,
          );
          setConfirmationIdLabel("Order ID");
          return;
        }

        if (result.kind === "server-error") {
          setError(description.message);
        } else if (result.kind === "rejected") {
          pendingAttempt.current = null;
          setError(description.message);
        } else {
          setQueueNotice(description.message);
        }
        return;
      }

      const response = await apiFetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(pendingAttempt.current),
      });

      let result: CheckoutResponse;
      try {
        result = (await response.json()) as CheckoutResponse;
      } catch {
        throw new Error("The checkout response could not be read. Please try again.");
      }

      if (!response.ok) {
        throw new Error(result.error ?? "Checkout failed. Please try again.");
      }

      if (typeof result.orderId !== "string" || result.status !== "confirmed") {
        throw new Error("The checkout response was incomplete. Please try again.");
      }

      clear();
      pendingAttempt.current = null;
      setConfirmation(result.orderId);
      setConfirmationMessage("Order confirmed");
      setConfirmationIdLabel("Confirmation");
    } catch (checkoutError) {
      setError(
        checkoutError instanceof Error
          ? checkoutError.message
          : "Checkout failed. Please check your connection and try again.",
      );
    } finally {
      setCheckingOut(false);
    }
  }

  return (
    <>
      {open && (
        <button
          aria-label="Close cart"
          className="fixed inset-0 z-40 cursor-default bg-stone-950/40"
          onClick={onClose}
          type="button"
        />
      )}
      <aside
        aria-label="Shopping cart"
        aria-modal={open}
        className={`fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col bg-white shadow-2xl transition-transform duration-300 ${
          open ? "translate-x-0" : "translate-x-full"
        }`}
        role="dialog"
      >
        <div className="flex items-center justify-between border-b border-stone-200 px-5 py-5 sm:px-7">
          <div>
            <p className="text-sm font-medium text-stone-500">Your selection</p>
            <h2 className="text-xl font-bold text-stone-900">Shopping cart</h2>
          </div>
          <button
            aria-label="Close shopping cart"
            className="flex h-10 w-10 items-center justify-center rounded-full text-2xl text-stone-500 hover:bg-stone-100"
            onClick={onClose}
            type="button"
          >
            ×
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-7">
          {queueNotice && (
            <p
              aria-live="polite"
              className="mb-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900"
              role="status"
            >
              {queueNotice}
            </p>
          )}
          {confirmation ? (
            <div className="rounded-2xl bg-emerald-50 p-5 text-emerald-950">
              <p className="font-semibold">
                {confirmationMessage ?? "Order confirmed"}
              </p>
              <p className="mt-2 text-sm">
                {confirmationIdLabel}: {confirmation}
              </p>
              <button
                className="mt-5 text-sm font-semibold text-emerald-800 underline underline-offset-4"
                onClick={() => {
                  setConfirmation(null);
                  setConfirmationMessage(null);
                }}
                type="button"
              >
                Continue shopping
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-stone-300 px-5 py-12 text-center">
              <p className="text-lg font-semibold text-stone-800">Your cart is empty</p>
              <p className="mt-2 text-sm text-stone-500">
                Add something you like and it will appear here.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-stone-100">
              {items.map((item) => {
                const product = products.get(item.id);
                if (!product) {
                  return null;
                }

                return (
                  <li className="flex gap-4 py-5" key={item.id}>
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-stone-900">{product.name}</p>
                      <p className="mt-1 text-sm text-stone-500">
                        {inr.format(product.price)} each
                      </p>
                      <div className="mt-3 flex items-center gap-2">
                        <button
                          aria-label={`Decrease ${product.name} quantity`}
                          className="h-8 w-8 rounded-lg border border-stone-200 hover:bg-stone-50"
                          disabled={checkingOut}
                          onClick={() => setQty(item.id, item.qty - 1)}
                          type="button"
                        >
                          −
                        </button>
                        <span className="min-w-6 text-center text-sm">{item.qty}</span>
                        <button
                          aria-label={`Increase ${product.name} quantity`}
                          className="h-8 w-8 rounded-lg border border-stone-200 hover:bg-stone-50"
                          disabled={checkingOut}
                          onClick={() => setQty(item.id, item.qty + 1)}
                          type="button"
                        >
                          +
                        </button>
                        <button
                          className="ml-2 text-sm font-medium text-stone-500 underline underline-offset-4 hover:text-rose-700"
                          disabled={checkingOut}
                          onClick={() => remove(item.id)}
                          type="button"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                    <p className="shrink-0 font-semibold text-stone-900">
                      {inr.format(product.price * item.qty)}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
          {SMART_MODE && <OfflineOrders />}
        </div>

        {!confirmation && items.length > 0 && (
          <div className="border-t border-stone-200 px-5 py-5 sm:px-7">
            <div className="mb-4 flex items-center justify-between text-lg font-bold text-stone-900">
              <span>Total</span>
              <span>{inr.format(total)}</span>
            </div>
            {error && (
              <div
                aria-live="polite"
                className="mb-4 rounded-xl bg-rose-50 p-3 text-sm text-rose-800"
                role="alert"
              >
                <p>{error}</p>
                <button
                  className="mt-2 font-semibold underline underline-offset-4"
                  disabled={checkingOut}
                  onClick={checkout}
                  type="button"
                >
                  Try again
                </button>
              </div>
            )}
            <button
              className="min-h-12 w-full rounded-xl bg-indigo-600 px-5 font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
              disabled={checkingOut || items.length === 0}
              onClick={checkout}
              type="button"
            >
              {checkingOut ? "Placing order..." : "Checkout"}
            </button>
            <p className="mt-3 text-center text-xs text-stone-500">
              Checkout is a local demo confirmation.
            </p>
          </div>
        )}
      </aside>
    </>
  );
}
