"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import productsData from "@/data/products.json";

export type CartItem = {
  id: string;
  qty: number;
};

type CartContextValue = {
  items: CartItem[];
  add: (id: string, qty?: number) => void;
  remove: (id: string) => void;
  setQty: (id: string, qty: number) => void;
  clear: () => void;
  count: number;
  total: number;
};

type ProductPrice = {
  id: string;
  price: number;
};

const STORAGE_KEY = "pulsecart-cart";
const productPrices = new Map(
  (productsData as ProductPrice[]).map((product) => [product.id, product.price]),
);
const CartContext = createContext<CartContextValue | null>(null);

function isCartItem(value: unknown): value is CartItem {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    productPrices.has(item.id) &&
    typeof item.qty === "number" &&
    Number.isInteger(item.qty) &&
    item.qty > 0
  );
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      let savedItems: CartItem[] = [];

      try {
        const saved = window.localStorage.getItem(STORAGE_KEY);
        if (saved) {
          const parsed: unknown = JSON.parse(saved);
          if (Array.isArray(parsed)) {
            savedItems = parsed.filter(isCartItem);
          }
        }
      } catch {
        // Ignore unavailable storage or invalid saved data and start with an empty cart.
      }
      setItems(savedItems);
      setLoaded(true);
    }, 0);

    return () => window.clearTimeout(timeoutId);
  }, []);

  useEffect(() => {
    if (!loaded) {
      return;
    }

    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch {
      // The cart remains usable for this page session if storage is unavailable.
    }
  }, [items, loaded]);

  const add = useCallback((id: string, qty = 1) => {
    if (!productPrices.has(id) || !Number.isInteger(qty) || qty < 1) {
      return;
    }

    setItems((current) => {
      const existing = current.find((item) => item.id === id);
      if (existing) {
        return current.map((item) =>
          item.id === id ? { ...item, qty: item.qty + qty } : item,
        );
      }

      return [...current, { id, qty }];
    });
  }, []);

  const remove = useCallback((id: string) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const setQty = useCallback((id: string, qty: number) => {
    if (!Number.isInteger(qty)) {
      return;
    }

    setItems((current) =>
      qty < 1
        ? current.filter((item) => item.id !== id)
        : current.map((item) => (item.id === id ? { ...item, qty } : item)),
    );
  }, []);

  const clear = useCallback(() => setItems([]), []);

  const value = useMemo<CartContextValue>(
    () => ({
      items,
      add,
      remove,
      setQty,
      clear,
      count: items.reduce((sum, item) => sum + item.qty, 0),
      total: items.reduce(
        (sum, item) => sum + (productPrices.get(item.id) ?? 0) * item.qty,
        0,
      ),
    }),
    [items, add, remove, setQty, clear],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const cart = useContext(CartContext);
  if (!cart) {
    throw new Error("useCart must be used inside CartProvider.");
  }
  return cart;
}

export function ProductPurchaseControls({ productId }: { productId: string }) {
  const { add } = useCart();
  const [qty, setQty] = useState(1);
  const [added, setAdded] = useState(false);

  function addToCart() {
    add(productId, qty);
    setAdded(true);
    window.setTimeout(() => setAdded(false), 1600);
  }

  return (
    <div className="mt-8 flex flex-wrap items-center gap-4">
      <div className="inline-flex items-center rounded-xl border border-stone-200 bg-white">
        <button
          aria-label="Decrease quantity"
          className="h-11 w-11 rounded-l-xl text-lg text-stone-700 hover:bg-stone-50 disabled:opacity-40"
          disabled={qty <= 1}
          onClick={() => setQty((current) => Math.max(1, current - 1))}
          type="button"
        >
          −
        </button>
        <span
          aria-live="polite"
          className="min-w-10 text-center font-medium text-slate-900"
        >
          {qty}
        </span>
        <button
          aria-label="Increase quantity"
          className="h-11 w-11 rounded-r-xl text-lg text-stone-700 hover:bg-stone-50"
          onClick={() => setQty((current) => current + 1)}
          type="button"
        >
          +
        </button>
      </div>
      <button
        className="min-h-11 rounded-xl bg-indigo-600 px-6 font-semibold text-white transition hover:bg-indigo-700 active:scale-[0.98]"
        onClick={addToCart}
        type="button"
      >
        {added ? "Added to cart" : "Add to cart"}
      </button>
    </div>
  );
}
