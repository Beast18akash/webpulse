"use client";

import Link from "next/link";
import { useState } from "react";
import { CartDrawer } from "@/components/CartDrawer";
import { useCart } from "@/components/CartProvider";
import { SMART_MODE } from "@/lib/config";

const otherModeUrl =
  process.env.NEXT_PUBLIC_OTHER_MODE_URL ?? "http://localhost:3001";

export function Navbar() {
  const { count } = useCart();
  const [cartOpen, setCartOpen] = useState(false);
  const buildName = SMART_MODE ? "Pro build" : "Standard build";
  const switchName = SMART_MODE ? "Switch to Standard" : "Switch to Pro";

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-stone-200/80 bg-white/95 backdrop-blur">
        <nav
          aria-label="Main navigation"
          className="mx-auto flex min-h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8"
        >
          <Link
            className="shrink-0 text-xl font-black tracking-tight text-indigo-700 sm:text-2xl"
            href="/"
          >
            PulseCart
          </Link>

          <div className="flex items-center gap-2 sm:gap-4">
            <span className="hidden rounded-full bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 sm:inline-flex">
              {buildName}
            </span>
            <Link
              className="hidden rounded-full border border-indigo-200 bg-white px-3 py-1.5 text-sm font-semibold text-indigo-800 transition hover:border-indigo-300 hover:bg-indigo-50 sm:inline-flex"
              href="/simulator"
            >
              Simulator
            </Link>
            <a
              className="hidden text-sm font-medium text-stone-600 hover:text-indigo-700 md:inline"
              href={otherModeUrl}
            >
              {switchName}
            </a>
            <button
              aria-label={`Open cart, ${count} items`}
              className="relative inline-flex min-h-10 items-center gap-2 rounded-xl border border-stone-200 px-3 text-sm font-semibold text-stone-800 transition hover:border-indigo-200 hover:bg-indigo-50"
              onClick={() => setCartOpen(true)}
              type="button"
            >
              <svg
                aria-hidden="true"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                viewBox="0 0 24 24"
              >
                <path
                  d="M3 4h2l2.2 10.1a2 2 0 0 0 2 1.6h8.5a2 2 0 0 0 2-1.6L21 8H6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx="10" cy="20" r="1" />
                <circle cx="18" cy="20" r="1" />
              </svg>
              <span>Cart</span>
              {count > 0 && (
                <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-indigo-600 px-1 text-[11px] font-bold text-white">
                  {count}
                </span>
              )}
            </button>
          </div>
        </nav>
        <div className="flex items-center justify-center gap-3 border-t border-stone-100 px-4 py-2 sm:hidden">
          <span className="rounded-full bg-indigo-50 px-3 py-1 text-[11px] font-semibold text-indigo-700">
            {buildName}
          </span>
          <Link
            className="rounded-full border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-indigo-800 transition hover:border-indigo-300 hover:bg-indigo-50"
            href="/simulator"
          >
            Simulator
          </Link>
          <a className="text-xs font-medium text-stone-600" href={otherModeUrl}>
            {switchName}
          </a>
        </div>
      </header>
      <CartDrawer open={cartOpen} onClose={() => setCartOpen(false)} />
    </>
  );
}
