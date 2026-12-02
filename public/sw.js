const CACHE_VERSION = "v2";
const PAGE_CACHE = `pulsecart-pages-${CACHE_VERSION}`;
const STATIC_CACHE = `pulsecart-static-${CACHE_VERSION}`;
const IMAGE_CACHE = `pulsecart-images-${CACHE_VERSION}`;
const CURRENT_CACHES = [PAGE_CACHE, STATIC_CACHE, IMAGE_CACHE];
const NETWORK_TIMEOUT_MS = 3000;
const NETWORK_TIMEOUT = Symbol("network-timeout");

function isRscRequest(request, url) {
  return request.headers.get("RSC") === "1" || url.searchParams.has("_rsc");
}

function normalizeKey(url, isRsc) {
  const normalized = new URL(url.href);
  if (isRsc) {
    normalized.search = "?rsc";
  }
  normalized.hash = "";
  return normalized.href;
}

function getStrategy(request, url) {
  if (url.pathname.startsWith("/_next/static/")) {
    return "cache-first-static";
  }
  if (/^\/products\/.*\.jpg$/i.test(url.pathname)) {
    return "cache-first-images";
  }
  if (isRscRequest(request, url) || request.mode === "navigate") {
    return "network-first";
  }
  return null;
}

function shouldHandle(request, url, origin) {
  const workerOrigin =
    origin ?? (typeof self === "undefined" ? url.origin : self.location.origin);
  return (
    request.method === "GET" &&
    url.origin === workerOrigin &&
    !request.headers.has("Range") &&
    !url.pathname.startsWith("/api/") &&
    getStrategy(request, url) !== null
  );
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { getStrategy, isRscRequest, normalizeKey, shouldHandle };
}

if (typeof self !== "undefined") {
  self.addEventListener("install", (event) => {
    // Update this list whenever product IDs change.
    const precacheUrls = [
      "/",
      "/simulator",
      "/offline.html",
      "/product/smartphone",
      "/product/wireless-earbuds",
      "/product/bluetooth-speaker",
      "/product/power-bank",
      "/product/smart-watch",
      "/product/basmati-rice",
      "/product/whole-wheat-atta",
      "/product/sunflower-oil",
      "/product/assam-tea",
      "/product/digestive-biscuits",
    ];

    event.waitUntil(
      caches
        .open(PAGE_CACHE)
        .then((cache) =>
          Promise.allSettled(precacheUrls.map((url) => cache.add(url))),
        )
        .then(() => self.skipWaiting()),
    );
  });

  self.addEventListener("activate", (event) => {
    event.waitUntil(
      caches
        .keys()
        .then((cacheNames) =>
          Promise.all(
            cacheNames
              .filter((cacheName) => !CURRENT_CACHES.includes(cacheName))
              .map((cacheName) => caches.delete(cacheName)),
          ),
        )
        .then(() => self.clients.claim()),
    );
  });

  async function cacheSuccessfulResponse(cache, key, response, event) {
    if (response.status === 200 && !response.redirected) {
      const cacheWrite = cache.put(key, response.clone());
      event.waitUntil(
        cacheWrite.catch((error) => {
          console.error("Could not cache a response.", error);
        }),
      );
    }
    return response;
  }

  async function cacheFirst(request, cacheName) {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(request);
    if (cached) {
      return cached;
    }

    const response = await fetch(request);
    if (response.status === 200 && !response.redirected) {
      await cache.put(request, response.clone());
    }
    return response;
  }

  async function offlineResponse(request, key, isRsc) {
    if (isRsc) {
      return Response.error();
    }

    const cache = await caches.open(PAGE_CACHE);
    const samePage = await cache.match(key);
    if (samePage) {
      return samePage;
    }
    return (await cache.match("/offline.html")) ?? Response.error();
  }

  async function networkFirst(event, request, url, isRsc) {
    const cache = await caches.open(PAGE_CACHE);
    const key = normalizeKey(url, isRsc);
    const cached = await cache.match(key);
    const network = fetch(request).then((response) =>
      cacheSuccessfulResponse(cache, key, response, event),
    );

    let timeoutId;
    const timeout = new Promise((resolve) => {
      timeoutId = setTimeout(
        () => resolve(NETWORK_TIMEOUT),
        NETWORK_TIMEOUT_MS,
      );
    });

    try {
      const result = await Promise.race([network, timeout]);
      if (result !== NETWORK_TIMEOUT) {
        clearTimeout(timeoutId);
        return result;
      }

      if (cached) {
        event.waitUntil(
          network.catch(() => {
            // A stale cached page remains usable if the refresh fails.
          }),
        );
        return cached;
      }

      return await network;
    } catch {
      clearTimeout(timeoutId);
      return cached ?? offlineResponse(request, key, isRsc);
    }
  }

  self.addEventListener("fetch", (event) => {
    const request = event.request;
    const url = new URL(request.url);
    if (!shouldHandle(request, url, self.location.origin)) {
      return;
    }

    const strategy = getStrategy(request, url);
    if (strategy === "cache-first-static") {
      event.respondWith(cacheFirst(request, STATIC_CACHE));
    } else if (strategy === "cache-first-images") {
      event.respondWith(cacheFirst(request, IMAGE_CACHE));
    } else {
      event.respondWith(
        networkFirst(event, request, url, isRscRequest(request, url)),
      );
    }
  });
}
