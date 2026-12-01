import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/backgroundPoll") {
      return nextResolve(
        new URL("../lib/backgroundPoll.ts", import.meta.url).href,
        context,
      );
    }
    if (specifier === "@/lib/api") {
      return nextResolve(new URL("../lib/api.ts", import.meta.url).href, context);
    }
    return nextResolve(specifier, context);
  },
});

const { computeActions, initialResourceManagerState } = await import(
  "../lib/resourceManager.ts"
);
const products = (await import("../data/products.json", {
  with: { type: "json" },
})).default;
const expectedPages = products
  .slice(0, 3)
  .map((product) => `/product/${product.id}`);

function transition(risk, online, state, now = 1000, reason = "Latency is elevated.") {
  return computeActions(risk, online, state, now, reason);
}

test("MEDIUM enables lite images, pauses polling, and prefetches three pages", () => {
  const { nextState, effects } = transition(
    "MEDIUM",
    true,
    initialResourceManagerState,
  );

  assert.equal(nextState.liteImages, true);
  assert.equal(nextState.pollPaused, true);
  assert.deepEqual(nextState.prefetched, expectedPages);
  assert.deepEqual(
    effects.filter((effect) => effect.type === "prefetch").map(({ url }) => url),
    expectedPages,
  );
  assert.ok(effects.some((effect) => effect.type === "setPollPaused" && effect.paused));
  assert.ok(nextState.actions.every((action) => action.reason.includes("Latency is elevated.")));
});

test("HIGH after MEDIUM does not prefetch any page again", () => {
  const medium = transition("MEDIUM", true, initialResourceManagerState);
  const high = transition("HIGH", true, medium.nextState, 2000);

  assert.deepEqual(
    high.effects.filter((effect) => effect.type === "prefetch"),
    [],
  );
  assert.deepEqual(high.nextState.prefetched, expectedPages);
});

test("offline elevated risk changes resources without prefetching", () => {
  const { nextState, effects } = transition(
    "HIGH",
    false,
    initialResourceManagerState,
  );

  assert.equal(nextState.liteImages, true);
  assert.equal(nextState.pollPaused, true);
  assert.deepEqual(nextState.prefetched, []);
  assert.ok(!effects.some((effect) => effect.type === "prefetch"));
});

test("LOW restores high-resolution images and resumes polling", () => {
  const medium = transition("MEDIUM", true, initialResourceManagerState);
  const low = transition("LOW", true, medium.nextState, 2000);

  assert.equal(low.nextState.liteImages, false);
  assert.equal(low.nextState.pollPaused, false);
  assert.deepEqual(low.nextState.prefetched, expectedPages);
  assert.ok(low.effects.some((effect) => effect.type === "setPollPaused" && !effect.paused));
});

test("a product page is never prefetched twice", () => {
  const offline = transition("MEDIUM", false, initialResourceManagerState);
  const online = transition("MEDIUM", true, offline.nextState, 2000);
  const high = transition("HIGH", true, online.nextState, 3000);
  const prefetchEffects = [
    ...online.effects,
    ...high.effects,
  ].filter((effect) => effect.type === "prefetch");

  assert.deepEqual(prefetchEffects.map(({ url }) => url), expectedPages);
});

test("only the five newest actions are retained", () => {
  let state = initialResourceManagerState;
  for (let index = 0; index < 4; index += 1) {
    state = transition("MEDIUM", false, state, index * 2 + 1).nextState;
    state = transition("LOW", true, state, index * 2 + 2).nextState;
  }

  assert.equal(state.actions.length, 5);
  assert.deepEqual(
    state.actions.map((action) => action.id),
    state.actions.slice(-5).map((action) => action.id),
  );
});

test("computeActions is pure and deterministic for identical inputs", () => {
  const state = {
    ...initialResourceManagerState,
    prefetched: [...initialResourceManagerState.prefetched],
    actions: [...initialResourceManagerState.actions],
  };
  const original = structuredClone(state);
  const first = transition("MEDIUM", true, state);
  const second = transition("MEDIUM", true, state);

  assert.deepEqual(first, second);
  assert.deepEqual(state, original);
});
