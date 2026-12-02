import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { getStrategy, normalizeKey, shouldHandle } = require("../public/sw.js");
const origin = "https://pulsecart.example";

function request(path, options = {}) {
  const url = new URL(path, origin);
  return {
    request: {
      method: options.method ?? "GET",
      mode: options.mode ?? "cors",
      headers: new Headers(options.headers),
      url: url.href,
    },
    url,
  };
}

test("RSC cache keys strip the _rsc query and use the shared rsc key", () => {
  const { url } = request("/product/smartphone?_rsc=abc&keep=1");
  assert.equal(
    normalizeKey(url, true),
    `${origin}/product/smartphone?rsc`,
  );
});

test("API, non-GET, cross-origin, and range requests are not handled", () => {
  const api = request("/api/ping");
  assert.equal(shouldHandle(api.request, api.url, origin), false);

  const post = request("/", { method: "POST" });
  assert.equal(shouldHandle(post.request, post.url, origin), false);

  const crossOrigin = request("https://other.example/simulator");
  assert.equal(shouldHandle(crossOrigin.request, crossOrigin.url, origin), false);

  const range = request("/products/smartphone-hd.jpg", {
    headers: { Range: "bytes=0-10" },
  });
  assert.equal(shouldHandle(range.request, range.url, origin), false);
});

test("static assets and product JPEGs use their cache-first caches", async () => {
  const staticAsset = request("/_next/static/chunks/app.js");
  assert.equal(
    getStrategy(staticAsset.request, staticAsset.url),
    "cache-first-static",
  );

  const image = request("/products/smartphone-hd.jpg");
  assert.equal(
    getStrategy(image.request, image.url),
    "cache-first-images",
  );
  const workerSource = await readFile(
    new URL("../public/sw.js", import.meta.url),
    "utf8",
  );
  assert.match(workerSource, /const CACHE_VERSION = "v2"/);
});

test("RSC requests and normal navigations use network-first", () => {
  const rsc = request("/product/smartphone?_rsc=abc");
  assert.equal(getStrategy(rsc.request, rsc.url), "network-first");

  const navigation = request("/product/smartphone", { mode: "navigate" });
  assert.equal(
    getStrategy(navigation.request, navigation.url),
    "network-first",
  );
});
