import type {
  SimulationResult,
  SimulationSideResult,
  SimulationTimelinePoint,
} from "./simulatorEngine";
import type { Risk } from "./dropPredictor";

export type SimulatorWinner = "standard" | "pro" | null;
export type ScoreboardRow = {
  key: string;
  label: string;
  standard: string;
  pro: string;
  winner: SimulatorWinner;
};

export type RiskTimelineSummary = {
  finalRisk: Risk;
  peakRisk: Risk;
  stillRecovering: boolean;
};

export type ChartTextPlacement = {
  text: string;
  xPx: number;
  yPx: number;
  leftPx: number;
  rightPx: number;
  topPx: number;
  bottomPx: number;
  textAnchor: "end" | "middle";
  fontSizePx: number;
};

export type ChartLabelLayout = {
  highLabel: ChartTextPlacement | null;
  offlineLabel: ChartTextPlacement | null;
  offlineNote: (Omit<ChartTextPlacement, "yPx" | "topPx" | "bottomPx"> & {
    bottomOffsetPx: number;
  }) | null;
};

type Direction = "lower" | "higher";

const RISK_LEVEL: Record<Risk, number> = {
  LOW: 0,
  MEDIUM: 1,
  HIGH: 2,
};

export function computeChartLabels({
  highAtMs,
  offlineStartMs,
  offlineEndMs,
  plotWidthPx,
  durationMs,
}: {
  highAtMs: number | null;
  offlineStartMs: number | null;
  offlineEndMs: number | null;
  plotWidthPx: number;
  durationMs: number;
}): ChartLabelLayout {
  if (
    !Number.isFinite(plotWidthPx) ||
    plotWidthPx < 0 ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0
  ) {
    throw new RangeError("Chart dimensions and duration must be valid.");
  }

  const toX = (tMs: number) =>
    Math.max(0, Math.min(plotWidthPx, (tMs / durationMs) * plotWidthPx));

  let highLabel: ChartTextPlacement | null = null;
  if (highAtMs !== null) {
    const text = `HIGH ${formatMs(highAtMs)}`;
    const lineX = toX(highAtMs);
    const rightPx = lineX - 6;
    const labelWidthPx = text.length * 6.5;
    const leftPx = rightPx - labelWidthPx;
    if (leftPx < 0) {
      throw new RangeError("The plot is too narrow to place the HIGH label.");
    }
    highLabel = {
      text,
      xPx: rightPx,
      yPx: 13,
      leftPx,
      rightPx,
      topPx: 1,
      bottomPx: 15,
      textAnchor: "end",
      fontSizePx: 11,
    };
  }

  let offlineLabel: ChartTextPlacement | null = null;
  let offlineNote: ChartLabelLayout["offlineNote"] = null;
  if (
    offlineStartMs !== null &&
    offlineEndMs !== null &&
    offlineEndMs > offlineStartMs
  ) {
    const bandLeftPx = toX(offlineStartMs);
    const bandRightPx = toX(offlineEndMs);
    const bandWidthPx = bandRightPx - bandLeftPx;
    const centerPx = bandLeftPx + bandWidthPx / 2;
    const paddingPx = Math.min(3, bandWidthPx / 4);
    const labelWidthPx = Math.min(42, bandWidthPx - paddingPx * 2);
    const labelFontSizePx = Math.min(10, labelWidthPx / 4.2);
    const noteWidthPx = Math.min(42, bandWidthPx - paddingPx * 2);
    const noteFontSizePx = noteWidthPx / 5.4;

    offlineLabel = {
      text: "Offline",
      xPx: centerPx,
      yPx: 31,
      leftPx: centerPx - labelWidthPx / 2,
      rightPx: centerPx + labelWidthPx / 2,
      topPx: 21,
      bottomPx: 35,
      textAnchor: "middle",
      fontSizePx: labelFontSizePx,
    };
    offlineNote = {
      text: "probes timed out",
      xPx: centerPx,
      leftPx: centerPx - noteWidthPx / 2,
      rightPx: centerPx + noteWidthPx / 2,
      bottomOffsetPx: 6,
      textAnchor: "middle",
      fontSizePx: noteFontSizePx,
    };
  }

  return { highLabel, offlineLabel, offlineNote };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    throw new RangeError("Byte count must be a non-negative finite number.");
  }
  return `${(bytes / 1024).toLocaleString("en-US", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })} KB`;
}

export function formatMs(milliseconds: number | null): string {
  if (milliseconds === null) {
    return "—";
  }
  if (!Number.isFinite(milliseconds) || milliseconds < 0) {
    throw new RangeError("Duration must be a non-negative finite number.");
  }
  return milliseconds < 1000
    ? `${Math.round(milliseconds)} ms`
    : `${(milliseconds / 1000).toFixed(1)} s`;
}

export function winnerForMetric(
  standard: number | null,
  pro: number | null,
  direction: Direction,
): SimulatorWinner {
  if (standard === null || pro === null || standard === pro) {
    return null;
  }
  if (direction === "lower") {
    return standard < pro ? "standard" : "pro";
  }
  return standard > pro ? "standard" : "pro";
}

function countRow(
  key: string,
  label: string,
  standard: number,
  pro: number,
  direction: Direction,
): ScoreboardRow {
  return {
    key,
    label,
    standard: String(standard),
    pro: String(pro),
    winner: winnerForMetric(standard, pro, direction),
  };
}

function medianRow(
  key: string,
  label: string,
  standard: number | null,
  pro: number | null,
): ScoreboardRow {
  return {
    key,
    label,
    standard: formatMs(standard),
    pro: formatMs(pro),
    winner: winnerForMetric(standard, pro, "lower"),
  };
}

export function buildScoreboardRows(result: SimulationResult): ScoreboardRow[] {
  const { standard, pro } = result;
  const rows: ScoreboardRow[] = [
    medianRow(
      "all-median",
      "All-view median load (including failures)",
      standard.allViews.medianLoadMs,
      pro.allViews.medianLoadMs,
    ),
    medianRow(
      "degraded-median",
      "Degraded-window median load (including failures)",
      standard.degradedWindow.medianLoadMs,
      pro.degradedWindow.medianLoadMs,
    ),
    countRow(
      "all-failed",
      "All views failed",
      standard.allViews.failedViews,
      pro.allViews.failedViews,
      "lower",
    ),
    countRow(
      "all-completed",
      "All views completed",
      standard.allViews.completedViews,
      pro.allViews.completedViews,
      "higher",
    ),
    countRow(
      "degraded-failed",
      "Degraded-window views failed",
      standard.degradedWindow.failedViews,
      pro.degradedWindow.failedViews,
      "lower",
    ),
    countRow(
      "degraded-completed",
      "Degraded-window views completed",
      standard.degradedWindow.completedViews,
      pro.degradedWindow.completedViews,
      "higher",
    ),
    {
      key: "bytes",
      label: "Transferred (excluding probes)",
      standard: formatBytes(standard.bytesExcludingProbes),
      pro: formatBytes(pro.bytesExcludingProbes),
      winner: winnerForMetric(
        standard.bytesExcludingProbes,
        pro.bytesExcludingProbes,
        "lower",
      ),
    },
    {
      key: "probes",
      label: "Probe requests (reported separately)",
      standard: String(standard.probeRequests),
      pro: String(pro.probeRequests),
      winner: null,
    },
    countRow(
      "orders-saved",
      "Orders saved",
      standard.ordersSaved,
      pro.ordersSaved,
      "higher",
    ),
    countRow(
      "orders-lost",
      "Orders lost",
      standard.ordersLost,
      pro.ordersLost,
      "lower",
    ),
    {
      key: "lead-time",
      label: "HIGH lead time before offline",
      standard: "—",
      pro:
        pro.leadTimeSeconds === null
          ? "No HIGH prediction"
          : `${pro.leadTimeSeconds.toFixed(1)} s`,
      winner:
        pro.leadTimeSeconds !== null && pro.leadTimeSeconds > 0
          ? "pro"
          : null,
    },
  ];
  return rows;
}

export function simulatorStatusMessage(
  isRunning: boolean,
  result: SimulationResult | null,
): string {
  if (isRunning) {
    return "Simulation running. Live results are updating.";
  }
  return result
    ? "Simulation complete. Run again to repeat the test."
    : "Ready to run a 15-second simulated tunnel drop test.";
}

export function summarizeRiskTimeline(
  timeline: SimulationTimelinePoint[],
): RiskTimelineSummary {
  const finalPoint = timeline[timeline.length - 1];
  const peakRisk = timeline.reduce<Risk>(
    (peak, point) =>
      RISK_LEVEL[point.risk] > RISK_LEVEL[peak] ? point.risk : peak,
    "LOW",
  );
  const finalRisk = finalPoint?.risk ?? "LOW";

  return {
    finalRisk,
    peakRisk,
    stillRecovering: finalRisk !== "LOW" && finalPoint?.state === "4G",
  };
}

export function getOrderStatus(side: SimulationSideResult): string {
  if (side.finalOrderStatus === "synced" || side.finalOrderStatus === "confirmed") {
    return "Synced";
  }
  if (side.finalOrderStatus === "queued") {
    return "Saved offline";
  }
  if (side.finalOrderStatus === "lost" || side.finalOrderStatus === "failed") {
    return "LOST";
  }
  return "Pending";
}
