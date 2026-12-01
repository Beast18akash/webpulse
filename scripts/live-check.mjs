import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const PING_SAMPLE_COUNT = 30;
const PING_SAMPLE_INTERVAL_MS = 300;
const REQUEST_TIMEOUT_MS = 20_000;

function roundMs(value) {
  return Number(value.toFixed(1));
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function percentile(values, percentileValue) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.ceil(percentileValue * sorted.length) - 1];
}

function addCheck(result, name, passed, details = {}) {
  const { status: httpStatus, ...checkDetails } = details;
  result.checks.push({
    ...checkDetails,
    name,
    ...(typeof httpStatus === "number" ? { httpStatus } : {}),
    status: passed ? "PASS" : "FAIL",
  });
}

function responseHeaders(response) {
  return {
    cacheControl: response.headers.get("cache-control"),
    contentEncoding: response.headers.get("content-encoding"),
    server: response.headers.get("server"),
    xVercelCache: response.headers.get("x-vercel-cache"),
  };
}

async function request(baseUrl, path, init = {}) {
  const startedAt = performance.now();
  const response = await fetch(new URL(path, baseUrl), {
    ...init,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  return {
    response,
    ttfbMs: performance.now() - startedAt,
  };
}

function switchLinksFromHtml(html, baseUrl) {
  const links = [];
  const anchorPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;

  for (const match of html.matchAll(anchorPattern)) {
    const text = match[2].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    if (!text.includes("Switch to ")) {
      continue;
    }

    const href = match[1].match(/\bhref="([^"]*)"/i)?.[1];
    if (!href) {
      continue;
    }

    try {
      links.push({
        text,
        href: href.replaceAll("&amp;", "&"),
        origin: new URL(href.replaceAll("&amp;", "&"), baseUrl).origin,
      });
    } catch {
      links.push({ text, href, origin: null });
    }
  }

  return links;
}

async function checkSite(baseUrl, expectedProducts) {
  const result = {
    baseUrl: baseUrl.href,
    checks: [],
    home: {},
    pages: {},
    ping: {},
    products: {},
    checkout: {},
    mode: {},
  };

  const homeTimings = [];
  const homeStatuses = [];
  let html = "";
  let latestHomeResponse;
  let latestHtmlSize = null;
  const homeErrors = [];

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const { response, ttfbMs } = await request(baseUrl, "/");
      homeStatuses.push(response.status);
      homeTimings.push(ttfbMs);
      const body = await response.arrayBuffer();
      latestHtmlSize = body.byteLength;
      html = new TextDecoder().decode(body);
      latestHomeResponse = response;
    } catch (error) {
      homeStatuses.push(null);
      homeErrors.push(error instanceof Error ? error.message : String(error));
    }
  }

  const missingNames = expectedProducts
    .map((product) => product.name)
    .filter((name) => !html.includes(name));
  result.home = {
    requestStatuses: homeStatuses,
    htmlBytes: latestHtmlSize,
    ttfbMs: homeTimings.map(roundMs),
    medianTtfbMs: homeTimings.length ? roundMs(median(homeTimings)) : null,
    missingProductNames: missingNames,
    headers: latestHomeResponse ? responseHeaders(latestHomeResponse) : null,
    errors: homeErrors,
  };
  addCheck(
    result,
    "GET / returns 200 and contains all local product names",
    homeStatuses.length === 5 &&
      homeStatuses.every((status) => status === 200) &&
      missingNames.length === 0,
    {
      statuses: homeStatuses,
      productNamesFound: expectedProducts.length - missingNames.length,
      productNamesExpected: expectedProducts.length,
      htmlBytes: latestHtmlSize,
      medianTtfbMs: result.home.medianTtfbMs,
      errors: homeErrors,
    },
  );

  const product = expectedProducts[0];
  if (product) {
    try {
      const { response, ttfbMs } = await request(
        baseUrl,
        `/product/${encodeURIComponent(product.id)}`,
      );
      const body = await response.text();
      result.pages.product = {
        status: response.status,
        ttfbMs: roundMs(ttfbMs),
        containsProductName: body.includes(product.name),
      };
      addCheck(
        result,
        `GET /product/${product.id} returns 200`,
        response.status === 200 && body.includes(product.name),
        result.pages.product,
      );
    } catch (error) {
      result.pages.product = { error: error instanceof Error ? error.message : String(error) };
      addCheck(result, `GET /product/${product.id} returns 200`, false, result.pages.product);
    }
  }

  for (const [path, name, expectedStatus] of [
    ["/product/does-not-exist", "GET /product/does-not-exist returns 404", 404],
    ["/simulator", "GET /simulator returns 200", 200],
  ]) {
    try {
      const { response, ttfbMs } = await request(baseUrl, path);
      result.pages[path] = { status: response.status, ttfbMs: roundMs(ttfbMs) };
      addCheck(result, name, response.status === expectedStatus, result.pages[path]);
      await response.arrayBuffer();
    } catch (error) {
      result.pages[path] = { error: error instanceof Error ? error.message : String(error) };
      addCheck(result, name, false, result.pages[path]);
    }
  }

  const pingChecks = {};
  for (const method of ["GET", "HEAD"]) {
    try {
      const { response, ttfbMs } = await request(baseUrl, "/api/ping", { method });
      const body = method === "GET" ? await response.text() : "";
      const cacheControl = response.headers.get("cache-control");
      pingChecks[method] = {
        status: response.status,
        ttfbMs: roundMs(ttfbMs),
        cacheControl,
        body,
      };
      addCheck(
        result,
        `/api/ping ${method} returns 200 with no-store`,
        response.status === 200 && /no-store/i.test(cacheControl ?? ""),
        pingChecks[method],
      );
    } catch (error) {
      pingChecks[method] = { error: error instanceof Error ? error.message : String(error) };
      addCheck(result, `/api/ping ${method} returns 200 with no-store`, false, pingChecks[method]);
    }
  }

  const pingSamples = [];
  const pingStatuses = [];
  const pingErrors = [];
  const pingSamplingStartedAt = performance.now();
  for (let sampleIndex = 0; sampleIndex < PING_SAMPLE_COUNT; sampleIndex += 1) {
    const scheduledStart =
      pingSamplingStartedAt + sampleIndex * PING_SAMPLE_INTERVAL_MS;
    const waitMs = scheduledStart - performance.now();
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }

    try {
      const path = `/api/ping?live-check=${sampleIndex}-${Date.now()}`;
      const { response, ttfbMs } = await request(baseUrl, path, { method: "HEAD" });
      pingStatuses.push(response.status);
      if (response.status === 200) {
        pingSamples.push(ttfbMs);
      }
      await response.arrayBuffer();
    } catch (error) {
      pingStatuses.push(null);
      pingErrors.push(error instanceof Error ? error.message : String(error));
    }
  }

  result.ping = {
    attempts: PING_SAMPLE_COUNT,
    successfulResponses: pingSamples.length,
    statuses: pingStatuses,
    latencyMs: pingSamples.length
      ? {
          min: roundMs(Math.min(...pingSamples)),
          median: roundMs(median(pingSamples)),
          p95: roundMs(percentile(pingSamples, 0.95)),
          max: roundMs(Math.max(...pingSamples)),
        }
      : null,
    errors: pingErrors,
  };
  addCheck(
    result,
    "30 spaced HEAD /api/ping samples return 200",
    pingStatuses.length === PING_SAMPLE_COUNT &&
      pingStatuses.every((status) => status === 200),
    {
      attempts: PING_SAMPLE_COUNT,
      successfulResponses: pingSamples.length,
      latencyMs: result.ping.latencyMs,
      errors: pingErrors,
    },
  );

  try {
    const { response, ttfbMs } = await request(baseUrl, "/api/products");
    const body = await response.arrayBuffer();
    const encoding = response.headers.get("content-encoding");
    let items = [];
    let parseError = null;
    try {
      items = JSON.parse(new TextDecoder().decode(body));
    } catch (error) {
      parseError = error instanceof Error ? error.message : String(error);
    }

    result.products = {
      status: response.status,
      count: Array.isArray(items) ? items.length : null,
      payloadBytes: body.byteLength,
      contentEncoding: encoding,
      compressed: encoding !== null && encoding.toLowerCase() !== "identity",
      ttfbMs: roundMs(ttfbMs),
      parseError,
    };
    addCheck(
      result,
      "GET /api/products returns 10 items",
      response.status === 200 && Array.isArray(items) && items.length === 10,
      result.products,
    );
  } catch (error) {
    result.products = { error: error instanceof Error ? error.message : String(error) };
    addCheck(result, "GET /api/products returns 10 items", false, result.products);
  }

  const orderId = `live-check-${baseUrl.hostname}-${Date.now()}-${randomUUID()}`;
  const checkoutRequest = {
    orderId,
    items: [{ id: product?.id ?? "smartphone", quantity: 1 }],
    total: product?.price ?? 14999,
  };
  try {
    const confirmations = [];
    const statuses = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { response } = await request(baseUrl, "/api/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(checkoutRequest),
      });
      statuses.push(response.status);
      confirmations.push(await response.json());
    }
    const match =
      statuses.every((status) => status === 200) &&
      JSON.stringify(confirmations[0]) === JSON.stringify(confirmations[1]);
    result.checkout.idempotency = {
      statuses,
      confirmations,
      match,
      orderId,
    };
    addCheck(
      result,
      "Repeated checkout confirmations match",
      match,
      result.checkout.idempotency,
    );
  } catch (error) {
    result.checkout.idempotency = {
      error: error instanceof Error ? error.message : String(error),
      orderId,
    };
    addCheck(result, "Repeated checkout confirmations match", false, result.checkout.idempotency);
  }

  try {
    const { response } = await request(baseUrl, "/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "",
    });
    const body = await response.text();
    result.checkout.emptyBody = { status: response.status, body };
    addCheck(
      result,
      "POST /api/checkout with an empty body returns 400",
      response.status === 400,
      result.checkout.emptyBody,
    );
  } catch (error) {
    result.checkout.emptyBody = {
      error: error instanceof Error ? error.message : String(error),
    };
    addCheck(
      result,
      "POST /api/checkout with an empty body returns 400",
      false,
      result.checkout.emptyBody,
    );
  }

  const proLabel = html.includes("Pro build");
  const standardLabel = html.includes("Standard build");
  const expectedMode = baseUrl.hostname === "pulsecart-pro.vercel.app" ? "PRO" : "STANDARD";
  const otherSite =
    expectedMode === "PRO"
      ? "https://pulsecart-standard.vercel.app"
      : "https://pulsecart-pro.vercel.app";
  const switchLinks = switchLinksFromHtml(html, baseUrl);
  const linkPointsToOtherSite = switchLinks.some(
    (link) => link.origin === new URL(otherSite).origin,
  );
  const correctModeLabel =
    expectedMode === "PRO"
      ? proLabel && !standardLabel
      : standardLabel && !proLabel;
  result.mode = {
    expectedMode,
    proLabel,
    standardLabel,
    switchLinks,
    expectedOtherSite: otherSite,
    linkPointsToOtherSite,
  };
  addCheck(
    result,
    `Raw HTML shows the ${expectedMode} label`,
    correctModeLabel,
    result.mode,
  );
  addCheck(
    result,
    "Switch link points to the other live site",
    linkPointsToOtherSite,
    result.mode,
  );

  return result;
}

const input = process.argv[2];
if (!input) {
  console.error("Usage: node scripts/live-check.mjs <base-url>");
  process.exit(2);
}

let baseUrl;
try {
  baseUrl = new URL(input);
  if (!["http:", "https:"].includes(baseUrl.protocol)) {
    throw new Error("Base URL must use HTTP or HTTPS.");
  }
  baseUrl.pathname = "/";
  baseUrl.search = "";
  baseUrl.hash = "";
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
}

const expectedProducts = JSON.parse(
  await readFile(new URL("../data/products.json", import.meta.url), "utf8"),
);
const result = await checkSite(baseUrl, expectedProducts);
console.log(JSON.stringify(result, null, 2));
if (result.checks.some((check) => check.status === "FAIL")) {
  process.exitCode = 1;
}
