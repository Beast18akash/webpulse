"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useCart } from "@/components/CartProvider";
import { SMART_MODE } from "@/lib/config";
import type { Product } from "@/lib/products";
import {
  getServerSnapshot,
  getState,
  subscribe,
} from "@/lib/resourceManager";

const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

export function ProductImage({
  product,
  className,
}: {
  product: Product;
  className: string;
}) {
  const resourceState = useSyncExternalStore(
    subscribe,
    getState,
    getServerSnapshot,
  );
  const image = SMART_MODE && resourceState.liteImages
    ? product.liteImage
    : product.hdImage;

  return (
    <span className="relative block">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        alt={product.name}
        className={className}
        height={600}
        loading="lazy"
        src={image}
        width={800}
      />
      {SMART_MODE && resourceState.liteImages && (
        <span className="absolute right-2 top-2 rounded-md bg-indigo-950 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-white shadow-sm">
          Lite
        </span>
      )}
    </span>
  );
}

function ProductCard({
  product,
  add,
}: {
  product: Product;
  add: (id: string) => void;
}) {
  const [added, setAdded] = useState(false);
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (feedbackTimer.current !== null) {
        clearTimeout(feedbackTimer.current);
      }
    },
    [],
  );

  function handleAdd() {
    add(product.id);
    setAdded(true);
    if (feedbackTimer.current !== null) {
      clearTimeout(feedbackTimer.current);
    }
    feedbackTimer.current = setTimeout(() => {
      setAdded(false);
      feedbackTimer.current = null;
    }, 1200);
  }

  return (
    <article
      className="group flex min-w-0 flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-lg"
      key={product.id}
    >
      <Link
        aria-label={`View ${product.name}`}
        className="block overflow-hidden bg-stone-100"
        href={`/product/${product.id}`}
      >
        <ProductImage
          className="aspect-[4/3] w-full object-cover transition duration-300 group-hover:scale-[1.03]"
          product={product}
        />
      </Link>
      <div className="flex flex-1 flex-col p-3 sm:p-4">
        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-indigo-700 sm:text-xs">
          {product.category}
        </p>
        <Link
          className="mt-1 line-clamp-2 min-h-10 text-sm font-semibold leading-5 text-stone-900 hover:text-indigo-700 sm:min-h-12 sm:text-base"
          href={`/product/${product.id}`}
        >
          {product.name}
        </Link>
        <p className="mt-2 text-base font-bold text-stone-900 sm:text-lg">
          {inr.format(product.price)}
        </p>
        <button
          aria-label={`Add to cart: ${product.name}`}
          className={`mt-3 min-h-10 w-full rounded-xl px-2 text-xs font-semibold transition active:scale-[0.98] sm:text-sm ${
            added
              ? "bg-emerald-100 text-emerald-900"
              : "bg-stone-900 text-white hover:bg-indigo-700"
          }`}
          onClick={handleAdd}
          type="button"
        >
          {added ? "Added ✓" : "Add to cart"}
        </button>
      </div>
    </article>
  );
}

export function ProductGrid({ products }: { products: Product[] }) {
  const { add } = useCart();

  return (
    <>
      <section className="relative overflow-hidden bg-indigo-950">
        <div className="absolute -right-20 -top-32 h-80 w-80 rounded-full bg-indigo-500/25 blur-3xl" />
        <div className="relative mx-auto max-w-7xl px-5 py-12 sm:px-8 sm:py-16 lg:py-20">
          <p className="text-xs font-bold uppercase tracking-[0.22em] text-indigo-200">
            Thoughtful picks, everyday value
          </p>
          <h1 className="mt-4 max-w-2xl text-4xl font-black tracking-tight text-white sm:text-5xl">
            Good finds. <span className="text-indigo-300">Better days.</span>
          </h1>
          <p className="mt-4 max-w-xl text-sm leading-6 text-indigo-100/80 sm:text-base">
            Shop useful tech and pantry favourites, picked to make everyday life a
            little easier.
          </p>
        </div>
      </section>

      <section
        aria-labelledby="products-heading"
        className="mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8"
      >
        <div className="mb-6 flex items-end justify-between gap-3 sm:mb-8">
          <div>
            <p className="text-sm font-semibold text-indigo-700">The everyday edit</p>
            <h2
              className="mt-1 text-2xl font-bold tracking-tight text-stone-900 sm:text-3xl"
              id="products-heading"
            >
              Shop all products
            </h2>
          </div>
          <p className="text-sm text-stone-500">{products.length} picks</p>
        </div>

        {products.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-stone-300 p-10 text-center text-stone-600">
            Products will be back soon. Please check again later.
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3 xl:grid-cols-4">
            {products.map((product) => (
              <ProductCard add={add} key={product.id} product={product} />
            ))}
          </div>
        )}
      </section>
    </>
  );
}
