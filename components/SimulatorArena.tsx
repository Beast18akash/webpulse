"use client";

import { useState } from "react";
import imageSizes from "../data/image-sizes.json";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  usePlotArea,
  useXAxisScale,
} from "recharts";
import {
  runSimulation,
  type SimulationProgressSide,
  type SimulationProgressSnapshot,
  type SimulationResult,
  type SimulationTileStatus,
  type SimulatorSide,
  type SimulationTimelinePoint,
} from "../lib/simulatorEngine";
import { getCondition } from "../lib/simulatedNetwork";
import {
  buildScoreboardRows,
  computeChartLabels,
  formatBytes,
  formatMs,
  getOrderStatus,
  simulatorStatusMessage,
  summarizeRiskTimeline,
  type RiskTimelineSummary,
} from "../lib/simulatorView";

type ArenaProduct = {
  id: string;
  name: string;
  hdImage: string;
  liteImage: string;
};

type SimulatorArenaProps = {
  products: ArenaProduct[];
};

type ProgressSide = SimulationProgressSide | null;

const SIMULATOR_SEED = 20_261_202;
const SIMULATION_DURATION_MS = 15_000;
const IMAGE_SIZE_ENTRIES = new Map(Object.entries(imageSizes));
const TOTAL_HD_IMAGE_BYTES = Object.values(imageSizes).reduce(
  (total, sizes) => total + sizes.hd,
  0,
);
const TOTAL_LITE_IMAGE_BYTES = Object.values(imageSizes).reduce(
  (total, sizes) => total + sizes.lite,
  0,
);

const TILE_STATUS_CLASSES: Record<SimulationTileStatus | "Not started", string> = {
  "HD loaded": "bg-blue-100 text-blue-950",
  "Lite loaded": "bg-teal-100 text-teal-950",
  Loading: "bg-amber-100 text-amber-950",
  Failed: "bg-red-100 text-red-950",
  "Not started": "bg-stone-100 text-stone-800",
};

const NETWORK_STATE_CLASSES = {
  "4G": "bg-emerald-100 text-emerald-950",
  WORSENING: "bg-amber-100 text-amber-950",
  VERY_SLOW: "bg-orange-100 text-orange-950",
  OFFLINE: "bg-red-100 text-red-950",
} as const;

const NETWORK_STATE_COLORS = {
  "4G": "bg-emerald-200",
  WORSENING: "bg-amber-200",
  VERY_SLOW: "bg-orange-200",
  OFFLINE: "bg-red-200",
} as const;

function createSyntheticFetch() {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), "https://pulsecart-simulator.test");
    if (url.pathname === "/api/ping" && init?.method === "HEAD") {
      return new Response(null, { status: 200 });
    }

    let size: number;
    if (url.pathname === "/api/checkout") {
      size = 100;
    } else if (
      url.pathname === "/api/products" ||
      url.pathname.startsWith("/api/products/")
    ) {
      size = 2657;
    } else if (url.pathname.startsWith("/product/")) {
      size = 256;
    } else if (url.pathname.startsWith("/products/")) {
      const imagePath = /^\/products\/([^/]+)-(hd|lite)\.jpg$/.exec(
        url.pathname,
      );
      if (!imagePath) {
        throw new Error(`Unknown simulator image path: ${url.pathname}`);
      }
      const productSizes = IMAGE_SIZE_ENTRIES.get(imagePath[1]);
      if (!productSizes) {
        throw new Error(`Missing simulator image sizes for ${imagePath[1]}`);
      }
      size = productSizes[imagePath[2] === "lite" ? "lite" : "hd"];
    } else {
      size = 0;
    }
    return new Response(new Uint8Array(size), { status: 200 });
  };
}

function getOfflineStartMs(): number {
  for (let tMs = 0; tMs <= SIMULATION_DURATION_MS; tMs += 100) {
    if (getCondition(tMs).state === "OFFLINE") {
      return tMs;
    }
  }
  return SIMULATION_DURATION_MS;
}

const OFFLINE_START_MS = getOfflineStartMs();

function getLeadTimeMessage(highRiskAtMs: number | null): string {
  if (highRiskAtMs === null) {
    return "HIGH has not been raised yet.";
  }
  const leadSeconds = (OFFLINE_START_MS - highRiskAtMs) / 1000;
  if (leadSeconds > 0) {
    return `HIGH raised ${leadSeconds.toFixed(1)} s before offline.`;
  }
  if (leadSeconds < 0) {
    return `HIGH raised ${Math.abs(leadSeconds).toFixed(1)} s after offline.`;
  }
  return "HIGH raised as offline started.";
}

function getTileLabel(status: SimulationTileStatus | "Not started"): string {
  return status;
}

function SimulatorPanel({
  sideName,
  progress,
  orderStatus,
  products,
  networkState,
  isPro,
  highRiskAtMs,
  riskSummary,
}: {
  sideName: SimulatorSide;
  progress: ProgressSide;
  orderStatus: string;
  products: ArenaProduct[];
  networkState: keyof typeof NETWORK_STATE_CLASSES;
  isPro: boolean;
  highRiskAtMs: number | null;
  riskSummary: RiskTimelineSummary | null;
}) {
  const title = sideName === "standard" ? "STANDARD" : "PRO";
  const productStatuses = new Map(
    progress?.products.map(({ id, status }) => [id, status]) ?? [],
  );
  const requests = progress?.requests ?? 0;
  const failedUserRequests = progress?.failedUserRequests ?? 0;
  const bytesExcludingProbes = progress?.bytesExcludingProbes ?? 0;

  return (
    <section
      aria-labelledby={`${sideName}-panel-title`}
      className="min-w-0 rounded-2xl border border-stone-300 bg-white p-4 shadow-sm sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id={`${sideName}-panel-title`}
          className="text-lg font-black tracking-wide text-stone-950"
        >
          {title}
        </h2>
        <span
          className={`rounded-full px-3 py-1 text-xs font-bold ${NETWORK_STATE_CLASSES[networkState]}`}
        >
          Network: {networkState}
        </span>
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2">
        <div className="rounded-xl bg-stone-100 p-2.5">
          <p className="text-[11px] font-semibold text-stone-700">
            Requests
          </p>
          <p className="mt-1 text-lg font-bold tabular-nums text-stone-950">
            {requests}
          </p>
        </div>
        <div className="rounded-xl bg-stone-100 p-2.5">
          <p className="text-[11px] font-semibold text-stone-700">
            Failed user
          </p>
          <p className="mt-1 text-lg font-bold tabular-nums text-stone-950">
            {failedUserRequests}
          </p>
        </div>
        <div className="rounded-xl bg-stone-100 p-2.5">
          <p className="text-[11px] font-semibold text-stone-700">
            Data (KB)
          </p>
          <p className="mt-1 break-all text-sm font-bold tabular-nums text-stone-950">
            {formatBytes(bytesExcludingProbes).replace(" KB", "")}
          </p>
        </div>
      </div>

      <div className="mt-4">
        <h3 className="text-sm font-bold text-stone-900">Product tiles</h3>
        <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {products.map((product) => {
            const status =
              productStatuses.get(product.id) ?? "Not started";
            return (
              <li
                key={product.id}
                className="min-w-0 rounded-xl border border-stone-200 p-2"
              >
                <p className="truncate text-xs font-semibold text-stone-900">
                  {product.name}
                </p>
                <span
                  className={`mt-2 inline-flex max-w-full rounded-full px-2 py-1 text-[10px] font-bold ${TILE_STATUS_CLASSES[status]}`}
                >
                  {getTileLabel(status)}
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="mt-4 rounded-xl border border-stone-200 p-3">
        <p className="text-sm font-semibold text-stone-800">
          Checkout order:{" "}
          <span
            className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-bold ${
              orderStatus === "LOST"
                ? "border-red-200 bg-red-50 text-red-700"
                : orderStatus === "Synced"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : "border-stone-300 bg-stone-100 text-stone-800"
            }`}
          >
            {orderStatus}
          </span>
        </p>
      </div>

      {isPro && (
        <div className="mt-4 rounded-xl border border-indigo-300 bg-indigo-50 p-3">
          <p className="text-sm font-bold text-indigo-950">
            {riskSummary
              ? `Risk at end of run: ${riskSummary.finalRisk}`
              : `Current risk: ${progress?.risk ?? "LOW"}`}
          </p>
          {riskSummary?.stillRecovering && (
            <p className="mt-1 text-sm font-bold text-indigo-950">
              Still recovering.
            </p>
          )}
          {riskSummary && (
            <p className="mt-1 text-sm font-semibold text-indigo-950">
              Peak risk: {riskSummary.peakRisk}
            </p>
          )}
          <p className="mt-1 text-xs leading-5 text-indigo-950">
            {progress?.riskReason ?? "Waiting for the first network probe."}
          </p>
          <p className="mt-2 text-sm font-semibold text-indigo-950">
            {getLeadTimeMessage(highRiskAtMs)}
          </p>
        </div>
      )}
    </section>
  );
}

function TimelineStrip({
  elapsedMs,
}: {
  elapsedMs: number;
}) {
  const segmentCount = 30;
  const markerPosition = Math.max(
    0,
    Math.min(100, (elapsedMs / SIMULATION_DURATION_MS) * 100),
  );

  return (
    <section
      aria-label="Network state timeline from zero to fifteen seconds"
      className="rounded-2xl border border-stone-300 bg-white p-4 shadow-sm sm:p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-bold text-stone-950">15-second network timeline</h2>
        <p className="text-sm tabular-nums text-stone-800">
          {formatMs(elapsedMs)}
        </p>
      </div>
      <div className="relative mt-3">
        <div className="flex h-5 overflow-hidden rounded-full border border-stone-400">
          {Array.from({ length: segmentCount }, (_, index) => {
            const tMs = (index / segmentCount) * SIMULATION_DURATION_MS;
            const state = getCondition(tMs).state;
            return (
              <span
                key={index}
                aria-label={`${state} at ${formatMs(tMs)}`}
                title={`${state} at ${formatMs(tMs)}`}
                className={`h-full flex-1 ${NETWORK_STATE_COLORS[state]}`}
              />
            );
          })}
        </div>
        <span
          aria-label={`Current timeline position: ${formatMs(elapsedMs)}`}
          className="absolute -top-1 h-7 w-1 -translate-x-1/2 rounded-full bg-stone-950"
          style={{ left: `${markerPosition}%` }}
        />
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-xs font-semibold text-stone-900">
        {(Object.keys(NETWORK_STATE_CLASSES) as Array<
          keyof typeof NETWORK_STATE_CLASSES
        >).map((state) => (
          <span key={state} className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={`h-3 w-3 rounded-sm border border-stone-500 ${NETWORK_STATE_COLORS[state]}`}
            />
            {state}
          </span>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-[11px] text-stone-700">
        <span>0 s</span>
        <span>15 s</span>
      </div>
    </section>
  );
}

function findOfflineWindow(timeline: SimulationTimelinePoint[]) {
  const startIndex = timeline.findIndex(({ state }) => state === "OFFLINE");
  if (startIndex < 0) {
    return null;
  }

  const startMs = timeline[startIndex].tMs;
  const endMs =
    timeline
      .slice(startIndex + 1)
      .find(({ state }) => state !== "OFFLINE")?.tMs ??
    timeline[timeline.length - 1]?.tMs;

  return endMs !== undefined && endMs > startMs ? { startMs, endMs } : null;
}

function ChartLabels({
  highAtMs,
  offlineStartMs,
  offlineEndMs,
  durationMs,
}: {
  highAtMs: number | null;
  offlineStartMs: number | null;
  offlineEndMs: number | null;
  durationMs: number;
}) {
  const plotArea = usePlotArea();
  const xScale = useXAxisScale();
  if (!plotArea || !xScale || plotArea.width <= 0 || plotArea.height < 40) {
    return null;
  }

  const labels = computeChartLabels({
    highAtMs,
    offlineStartMs,
    offlineEndMs,
    plotWidthPx: plotArea.width,
    durationMs,
  });
  const offlineStartX =
    offlineStartMs === null ? undefined : xScale(offlineStartMs / 1000);
  const offlineEndX =
    offlineEndMs === null ? undefined : xScale(offlineEndMs / 1000);
  const offlineCenterX =
    offlineStartX !== undefined && offlineEndX !== undefined
      ? (offlineStartX + offlineEndX) / 2
      : null;

  return (
    <>
      {labels.highLabel && (
        <text
          x={plotArea.x + labels.highLabel.xPx}
          y={plotArea.y + labels.highLabel.yPx}
          textAnchor={labels.highLabel.textAnchor}
          fill="#581c87"
          fontSize={labels.highLabel.fontSizePx}
          fontWeight="bold"
        >
          {labels.highLabel.text}
        </text>
      )}
      {labels.offlineLabel &&
        labels.offlineNote &&
        offlineCenterX !== null && (
        <>
          <text
            x={offlineCenterX}
            y={plotArea.y + labels.offlineLabel.yPx}
            textAnchor={labels.offlineLabel.textAnchor}
            fill="#7f1d1d"
            fontSize={labels.offlineLabel.fontSizePx}
            fontWeight="bold"
          >
            {labels.offlineLabel.text}
          </text>
          <text
            aria-label={labels.offlineNote.text}
            x={offlineCenterX}
            y={
              plotArea.y +
              plotArea.height -
              labels.offlineNote.bottomOffsetPx
            }
            textAnchor={labels.offlineNote.textAnchor}
            fill="#7f1d1d"
            fontSize={labels.offlineNote.fontSizePx}
            fontWeight="bold"
          >
            <tspan
              x={offlineCenterX}
              dy={-labels.offlineNote.fontSizePx * 1.1}
            >
              probes
            </tspan>
            <tspan
              x={offlineCenterX}
              dy={labels.offlineNote.fontSizePx * 1.1}
            >
              timed out
            </tspan>
          </text>
        </>
      )}
    </>
  );
}

function ResultsSection({ result }: { result: SimulationResult }) {
  const rows = buildScoreboardRows(result);
  const chartData = result.pro.timeline.map(({ tMs, latencyMs }) => ({
    seconds: tMs / 1000,
    latencyMs,
  }));
  const offlineWindow = findOfflineWindow(result.standard.timeline);
  const durationMs =
    result.standard.timeline[result.standard.timeline.length - 1]?.tMs ?? 0;
  const highRiskAt = result.pro.highRiskAtMs;
  const highLeadSeconds =
    highRiskAt !== null && offlineWindow
      ? (offlineWindow.startMs - highRiskAt) / 1000
      : null;

  return (
    <section className="space-y-5" aria-labelledby="results-title">
      <div>
        <h2 id="results-title" className="text-2xl font-black text-stone-950">
          Results
        </h2>
        <p className="mt-1 text-sm text-stone-800">
          Values below are calculated from the completed simulation result.
        </p>
      </div>

      <div className="overflow-hidden rounded-2xl border border-stone-300 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full table-fixed text-left text-xs sm:text-sm">
            <thead className="bg-stone-100 text-stone-950">
              <tr>
                <th scope="col" className="w-[52%] px-3 py-3 font-bold sm:px-4">
                  Measure
                </th>
                <th scope="col" className="w-[24%] px-2 py-3 font-bold sm:px-4">
                  Standard
                </th>
                <th scope="col" className="w-[24%] px-2 py-3 font-bold sm:px-4">
                  Pro
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200">
              {rows.map((row) => (
                <tr key={row.key} className="text-stone-900">
                  <th
                    scope="row"
                    className="break-words px-3 py-3 font-semibold sm:px-4"
                  >
                    {row.label}
                  </th>
                  <td
                    className={`break-words px-2 py-3 tabular-nums sm:px-4 ${
                      row.winner === "standard"
                        ? "bg-emerald-50 font-bold text-emerald-950"
                        : ""
                    }`}
                  >
                    {row.standard}
                  </td>
                  <td
                    className={`break-words px-2 py-3 tabular-nums sm:px-4 ${
                      row.winner === "pro"
                        ? "bg-emerald-50 font-bold text-emerald-950"
                        : ""
                    }`}
                  >
                    {row.pro}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <section
        aria-labelledby="latency-title"
        className="rounded-2xl border border-stone-300 bg-white p-4 shadow-sm sm:p-5"
      >
        <h3 id="latency-title" className="font-bold text-stone-950">
          Pro probe latency over time
        </h3>
        <div className="mt-3 h-64 min-w-0">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 16, right: 12, bottom: 4, left: 0 }}>
              <CartesianGrid stroke="#d6d3d1" strokeDasharray="3 3" />
              <XAxis
                dataKey="seconds"
                type="number"
                domain={[0, durationMs / 1000]}
                tick={{ fill: "#292524", fontSize: 12 }}
                tickFormatter={(value: number) => `${value}s`}
              />
              <YAxis
                width={56}
                tick={{ fill: "#292524", fontSize: 12 }}
                tickFormatter={(value: number) => `${value}ms`}
              />
              {offlineWindow && (
                <ReferenceArea
                  x1={offlineWindow.startMs / 1000}
                  x2={offlineWindow.endMs / 1000}
                  fill="#fecaca"
                  fillOpacity={0.6}
                  stroke="none"
                />
              )}
              <Tooltip
                labelFormatter={(value) => `${value} seconds`}
                formatter={(value) =>
                  value === null || value === undefined
                    ? ["Timeout", "Latency"]
                    : [`${value} ms`, "Latency"]
                }
              />
              <Line
                type="linear"
                dataKey="latencyMs"
                name="Latency"
                stroke="#1d4ed8"
                strokeWidth={3}
                dot={{ r: 3, fill: "#1d4ed8" }}
                connectNulls={false}
                isAnimationActive={false}
              />
              {highRiskAt !== null && (
                <ReferenceLine
                  x={highRiskAt / 1000}
                  stroke="#7e22ce"
                  strokeDasharray="5 4"
                />
              )}
              <ChartLabels
                highAtMs={highRiskAt}
                offlineStartMs={offlineWindow?.startMs ?? null}
                offlineEndMs={offlineWindow?.endMs ?? null}
                durationMs={durationMs}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-xs font-semibold text-stone-900">
          <span className="inline-flex items-center gap-2">
            <span aria-hidden="true" className="h-0.5 w-5 bg-blue-700" />
            Measured Pro probe latency
          </span>
          {highRiskAt !== null && (
            <span className="inline-flex items-center gap-2">
              <span
                aria-hidden="true"
                className="h-0.5 w-5 border-t-2 border-dashed border-purple-800"
              />
              HIGH raised at {formatMs(highRiskAt)}
            </span>
          )}
          {offlineWindow && (
            <span className="inline-flex items-center gap-2">
              <span
                aria-hidden="true"
                className="h-3 w-3 shrink-0 rounded-sm border border-red-800 bg-red-200"
              />
              Offline {formatMs(offlineWindow.startMs)} to{" "}
              {formatMs(offlineWindow.endMs)}
            </span>
          )}
        </div>
        <p className="mt-3 text-sm font-medium text-stone-900">
          {highLeadSeconds === null
            ? "Pro did not raise HIGH before the connection dropped."
            : highLeadSeconds > 0
              ? `Pro raised HIGH ${highLeadSeconds.toFixed(1)} s before the connection dropped.`
              : highLeadSeconds < 0
                ? `Pro raised HIGH ${Math.abs(highLeadSeconds).toFixed(1)} s after the connection dropped.`
                : "Pro raised HIGH as the connection dropped."}
        </p>
      </section>

      <p className="text-sm leading-6 text-stone-800">
        Simulated network and fixed seed. Image sizes are the real sizes of this
        project&apos;s photos. Real DevTools throttling results are in the README.
      </p>
    </section>
  );
}

export default function SimulatorArena({ products }: SimulatorArenaProps) {
  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgress] = useState<SimulationProgressSnapshot | null>(
    null,
  );
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function runTunnelTest() {
    if (isRunning) {
      return;
    }
    setIsRunning(true);
    setProgress(null);
    setResult(null);
    setErrorMessage(null);

    try {
      const simulationProducts = products.map(
        ({ id, hdImage, liteImage }) => ({ id, hdImage, liteImage }),
      );
      const simulationResult = await runSimulation({
        seed: SIMULATOR_SEED,
        probePolicy: "real",
        baseFetch: createSyntheticFetch(),
        sleep: (milliseconds) =>
          new Promise<void>((resolve) => setTimeout(resolve, milliseconds)),
        scenario: { products: simulationProducts },
        onProgress: setProgress,
      });
      setResult(simulationResult);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setIsRunning(false);
    }
  }

  const elapsedMs = Math.min(
    progress?.elapsedMs ?? 0,
    progress?.durationMs ?? SIMULATION_DURATION_MS,
  );
  const networkState = progress?.networkState ?? "4G";
  const standardResult = result?.standard ?? null;
  const proResult = result?.pro ?? null;
  const standardProgress = progress?.standard ?? null;
  const proProgress = progress?.pro ?? null;
  const standardOrder =
    standardProgress?.orderStatus ??
    (standardResult ? getOrderStatus(standardResult) : "Pending");
  const proOrder =
    proProgress?.orderStatus ??
    (proResult ? getOrderStatus(proResult) : "Pending");
  const highRiskAtMs =
    proProgress?.highRiskAtMs ?? proResult?.highRiskAtMs ?? null;
  const riskSummary = result
    ? summarizeRiskTimeline(result.pro.timeline)
    : null;

  return (
    <div className="space-y-6">
      <header className="space-y-3">
        <p className="text-xs font-bold uppercase tracking-[0.2em] text-indigo-800">
          PulseCart Lab
        </p>
        <h1 className="text-3xl font-black tracking-tight text-stone-950 sm:text-4xl">
          Tunnel drop simulator
        </h1>
        <p className="max-w-3xl leading-7 text-stone-800">
          Compare the same synthetic connection drop in Standard and Pro. This
          isolated run uses simulated requests only; it does not contact the
          store, service worker, or offline storage.
        </p>
      </header>

      <div className="flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={runTunnelTest}
          disabled={isRunning}
          className="min-h-12 rounded-xl bg-indigo-800 px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-indigo-900 focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-indigo-700 disabled:cursor-not-allowed disabled:bg-stone-600"
        >
          {isRunning
            ? "Running 15-second test…"
            : result
              ? "Run again"
              : "Run 15-second tunnel drop test"}
        </button>
        <p
          aria-live="polite"
          role="status"
          className="text-sm font-semibold text-stone-900"
        >
          {errorMessage
            ? `Simulation failed: ${errorMessage}`
            : simulatorStatusMessage(isRunning, result)}
        </p>
      </div>

      <details
        aria-label="Simulation assumptions"
        className="rounded-xl border border-stone-300 bg-stone-100 p-4 text-sm leading-6 text-stone-900"
      >
        <summary className="cursor-pointer font-bold text-stone-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-700">
          Assumptions &amp; methodology
        </summary>
        <p className="mt-2">
          Image response bodies use the real project photo file sizes (total HD{" "}
          {formatBytes(TOTAL_HD_IMAGE_BYTES)}; total lite{" "}
          {formatBytes(TOTAL_LITE_IMAGE_BYTES)}). Other synthetic response
          bodies: products JSON 2,657 bytes; product page 256 bytes; checkout
          confirmation 100 bytes. The seed and simulated scenario are fixed.
        </p>
      </details>

      <TimelineStrip elapsedMs={elapsedMs} />

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <SimulatorPanel
          sideName="standard"
          progress={standardProgress}
          orderStatus={standardOrder}
          products={products}
          networkState={networkState}
          isPro={false}
          highRiskAtMs={null}
          riskSummary={null}
        />
        <SimulatorPanel
          sideName="pro"
          progress={proProgress}
          orderStatus={proOrder}
          products={products}
          networkState={networkState}
          isPro
          highRiskAtMs={highRiskAtMs}
          riskSummary={riskSummary}
        />
      </div>

      {result ? (
        <ResultsSection result={result} />
      ) : (
        <p className="rounded-xl border border-dashed border-stone-400 bg-white p-5 text-sm text-stone-800">
          The scoreboard and latency chart will appear after the simulation
          finishes.
        </p>
      )}
    </div>
  );
}
