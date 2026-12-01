import productsData from "../data/products.json" with { type: "json" };
import { setPollPaused } from "@/lib/backgroundPoll";
import type { Risk } from "@/lib/dropPredictor";

export type ResourceAction = {
  id: string;
  label: string;
  reason: string;
  at: number;
};

export type ResourceManagerState = {
  liteImages: boolean;
  pollPaused: boolean;
  prefetched: string[];
  actions: ResourceAction[];
};

export type ResourceEffect =
  | { type: "setPollPaused"; paused: boolean }
  | { type: "prefetch"; url: string };

export type ResourceTransition = {
  nextState: ResourceManagerState;
  effects: ResourceEffect[];
};

export const initialResourceManagerState: ResourceManagerState = {
  liteImages: false,
  pollPaused: false,
  prefetched: [],
  actions: [],
};

const MAX_ACTIONS = 5;
const TOP_PRODUCT_PAGES = productsData.slice(0, 3).map((product) => ({
  name: product.name,
  url: `/product/${product.id}`,
}));

function appendAction(
  actions: ResourceAction[],
  label: string,
  reason: string,
  at: number,
): ResourceAction[] {
  const baseId = `${at}-${label}`;
  let id = baseId;
  let suffix = 1;
  while (actions.some((action) => action.id === id)) {
    id = `${baseId}-${suffix}`;
    suffix += 1;
  }

  const action = {
    id,
    label,
    reason,
    at,
  };
  return [...actions, action].slice(-MAX_ACTIONS);
}

export function computeActions(
  risk: Risk,
  online: boolean,
  state: ResourceManagerState,
  now: number,
  monitorReason = "Network conditions changed.",
): ResourceTransition {
  let nextState = state;
  const effects: ResourceEffect[] = [];

  if (risk === "MEDIUM" || risk === "HIGH") {
    if (!state.liteImages) {
      nextState = {
        ...nextState,
        liteImages: true,
        actions: appendAction(
          nextState.actions,
          "Switched to lite images",
          monitorReason,
          now,
        ),
      };
    }

    if (!state.pollPaused) {
      nextState = {
        ...nextState,
        pollPaused: true,
        actions: appendAction(
          nextState.actions,
          "Paused recommendations polling",
          monitorReason,
          now,
        ),
      };
      effects.push({ type: "setPollPaused", paused: true });
    }

    if (online) {
      const newPages = TOP_PRODUCT_PAGES.filter(
        ({ url }) => !nextState.prefetched.includes(url),
      );
      if (newPages.length > 0) {
        const prefetched = [
          ...nextState.prefetched,
          ...newPages.map(({ url }) => url),
        ];
        let actions = nextState.actions;
        for (const product of newPages) {
          actions = appendAction(
            actions,
            `Prefetched ${product.name}`,
            monitorReason,
            now,
          );
        }
        nextState = { ...nextState, prefetched, actions };
        effects.push(
          ...newPages.map(({ url }) => ({ type: "prefetch" as const, url })),
        );
      }
    }
  } else {
    if (state.liteImages) {
      nextState = {
        ...nextState,
        liteImages: false,
        actions: appendAction(
          nextState.actions,
          "Restored high-resolution images",
          monitorReason,
          now,
        ),
      };
    }

    if (state.pollPaused) {
      nextState = {
        ...nextState,
        pollPaused: false,
        actions: appendAction(
          nextState.actions,
          "Resumed recommendations polling",
          monitorReason,
          now,
        ),
      };
      effects.push({ type: "setPollPaused", paused: false });
    }
  }

  return { nextState, effects };
}

let state = initialResourceManagerState;
const listeners = new Set<() => void>();

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getState(): ResourceManagerState {
  return state;
}

export function getServerSnapshot(): ResourceManagerState {
  return initialResourceManagerState;
}

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function applyNetworkState(
  risk: Risk,
  online: boolean,
  monitorReason: string,
  now = Date.now(),
): void {
  const transition = computeActions(risk, online, state, now, monitorReason);
  state = transition.nextState;

  for (const effect of transition.effects) {
    if (effect.type === "setPollPaused") {
      setPollPaused(effect.paused);
    } else {
      void fetch(effect.url).catch((error: unknown) => {
        console.error(`Could not prefetch ${effect.url}.`, error);
      });
    }
  }

  notify();
}
