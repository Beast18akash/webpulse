"use client";

import { SMART_MODE } from "@/lib/config";
import { formatProbeInterval } from "@/lib/networkMonitor";
import {
  getServerSnapshot,
  getState,
  subscribe,
} from "@/lib/resourceManager";
import { useNetworkState } from "@/lib/useNetworkState";
import { useEffect, useState, useSyncExternalStore } from "react";
import { getQueue } from "@/lib/queueClient";

const riskStyles = {
  LOW: "bg-emerald-100 text-emerald-800",
  MEDIUM: "bg-amber-100 text-amber-900",
  HIGH: "bg-rose-100 text-rose-800",
};

function Sparkline({ samples }: { samples: Array<number | null> }) {
  const values = samples.map((sample) => sample ?? 3000);
  const maximum = Math.max(...values, 50);
  const minimum = Math.min(...values, 0);
  const range = Math.max(maximum - minimum, 1);
  const points = values
    .map((value, index) => {
      const x = values.length < 2 ? 50 : (index / (values.length - 1)) * 100;
      const y = 28 - ((value - minimum) / range) * 24;
      return `${x},${y}`;
    })
    .join(" ");

  return (
    <svg
      aria-label="Recent latency trend"
      className="h-8 w-24 shrink-0 overflow-visible text-indigo-700"
      role="img"
      viewBox="0 0 100 32"
    >
      <line
        stroke="currentColor"
        strokeOpacity="0.3"
        strokeWidth="1.5"
        x1="0"
        x2="100"
        y1="30"
        y2="30"
      />
      {points && (
        <polyline
          fill="none"
          points={points}
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="3"
        />
      )}
    </svg>
  );
}

function ActiveNetworkHudBanner() {
  const state = useNetworkState();
  const [queuedOrderCount, setQueuedOrderCount] = useState(0);
  const resourceState = useSyncExternalStore(
    subscribe,
    getState,
    getServerSnapshot,
  );
  const connectionLabel =
    state.connection?.effectiveType?.toUpperCase() ?? "Unavailable";
  const actions = [...resourceState.actions].reverse();
  const [showAllActions, setShowAllActions] = useState(false);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};
    void getQueue()
      .then((queue) => {
        if (!active || !queue) {
          return;
        }
        const refresh = () => {
          void queue
            .list()
            .then((orders) => {
              if (active) {
                setQueuedOrderCount(
                  orders.filter((order) => order.status === "queued").length,
                );
              }
            })
            .catch((error: unknown) => {
              console.error("Could not count offline orders.", error);
            });
        };
        unsubscribe = queue.subscribe(refresh);
        refresh();
      })
      .catch((error: unknown) => {
        console.error("Could not initialize the offline order count.", error);
      });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return (
    <section
      aria-label="Network health"
      className="border-b border-stone-200 bg-white"
    >
      <div className="mx-auto max-w-7xl px-4 py-3 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <span
              aria-live="polite"
              className={`rounded-full px-2.5 py-1 text-xs font-bold ${riskStyles[state.risk]}`}
            >
              {state.risk} risk
            </span>
            <span
              className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                state.online ? "text-emerald-700" : "text-rose-700"
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full ${
                  state.online ? "bg-emerald-500" : "bg-rose-500"
                }`}
              />
              {state.online ? "Online" : "Offline"}
            </span>
            <span className="text-xs text-stone-500">
              Connection: {connectionLabel}
            </span>
          </div>

          <div className="flex items-center justify-between gap-4 sm:justify-end">
            <div className="text-left">
              <p className="text-[10px] font-medium uppercase tracking-wide text-stone-500">
                Latest latency
              </p>
              <p className="text-sm font-bold tabular-nums text-stone-900">
                {state.latestMs === null ? "—" : `${Math.round(state.latestMs)} ms`}
              </p>
            </div>
            <Sparkline samples={state.samples} />
          </div>
        </div>

        <div className="mt-2 flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <p className="min-w-0 flex-1 text-xs leading-5 text-stone-600">
            {state.reason}
          </p>
          <span className="shrink-0 pt-0.5 text-[10px] font-medium text-stone-500">
            {formatProbeInterval(state.probeIntervalMs)}
          </span>
        </div>

        <div className="mt-2 border-t border-stone-100 pt-2 text-[11px]">
          <span className="font-semibold text-stone-500">Actions taken</span>
          {actions.length > 0 ? (
            <>
              <ul className="mt-1 flex flex-col gap-1.5">
                {(showAllActions ? actions : actions.slice(0, 2)).map((action) => (
                  <li
                    className="border-l-2 border-indigo-300 pl-2 text-stone-700"
                    key={action.id}
                  >
                    {action.label}: {action.reason}
                  </li>
                ))}
              </ul>
              {actions.length > 2 && (
                <button
                  aria-expanded={showAllActions}
                  className="mt-1 rounded px-1 py-0.5 font-semibold text-indigo-800 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-700"
                  onClick={() => setShowAllActions((visible) => !visible)}
                  type="button"
                >
                  {showAllActions ? "Show less" : `Show all (${actions.length})`}
                </button>
              )}
            </>
          ) : (
            <p className="mt-1 text-stone-600">None yet</p>
          )}
        </div>

        {queuedOrderCount > 0 && (
          <p
            aria-live="polite"
            className="mt-2 text-xs font-semibold text-amber-800"
          >
            Orders waiting to sync: {queuedOrderCount}
          </p>
        )}
      </div>
    </section>
  );
}

export function NetworkHudBanner() {
  if (!SMART_MODE) {
    return null;
  }

  return <ActiveNetworkHudBanner />;
}
