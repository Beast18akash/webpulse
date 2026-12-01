export type Risk = "LOW" | "MEDIUM" | "HIGH";

export type PredictorState = {
  risk: Risk;
  badStreak: number;
  goodStreak: number;
  lastChangeAt: number;
};

export type Prediction = {
  risk: Risk;
  reason: string;
  etaSeconds?: number;
  next: PredictorState;
};

const MAX_SAMPLES = 6;
const TIMEOUT_LATENCY_MS = 3000;
const EWMA_ALPHA = 0.4;
const HIGH_LATENCY_THRESHOLD_MS = 400;
const MEDIUM_LATENCY_THRESHOLD_MS = 250;
const BAD_READING_LATEST_MS = 150;
const HIGH_TIMEOUT_STREAK = 2;
const STRONG_RISING_SLOPE_MS_PER_SAMPLE = 100;
const MODERATE_RISING_SLOPE_MS_PER_SAMPLE = 35;
const RISING_LATEST_MIN_MS = 150;
const BAD_READINGS_TO_RAISE = 2;
const GOOD_READINGS_TO_LOWER = 3;
const RISK_CHANGE_COOLDOWN_MS = 6000;
const DEFAULT_SAMPLE_INTERVAL_MS = 2000;
const CRITICAL_LATENCY_THRESHOLD_MS = 1000;

const RISK_LEVEL: Record<Risk, number> = {
  LOW: 0,
  MEDIUM: 1,
  HIGH: 2,
};

export function initialPredictorState(): PredictorState {
  return {
    risk: "LOW",
    badStreak: 0,
    goodStreak: 0,
    lastChangeAt: Number.NEGATIVE_INFINITY,
  };
}

function calculateEwma(readings: number[]): number {
  return readings.slice(1).reduce(
    (average, reading) => average * (1 - EWMA_ALPHA) + reading * EWMA_ALPHA,
    readings[0],
  );
}

function calculateSlope(readings: number[]): number {
  if (readings.length < 2) {
    return 0;
  }

  const meanIndex = (readings.length - 1) / 2;
  const meanLatency = readings.reduce((sum, value) => sum + value, 0) / readings.length;
  let numerator = 0;
  let denominator = 0;

  for (let index = 0; index < readings.length; index += 1) {
    const indexOffset = index - meanIndex;
    numerator += indexOffset * (readings[index] - meanLatency);
    denominator += indexOffset * indexOffset;
  }

  return denominator === 0 ? 0 : numerator / denominator;
}

function describeRisk(
  readings: number[],
  ewma: number,
  slope: number,
  consecutiveTimeouts: number,
  intervalMs: number,
): string {
  const first = readings[0];
  const latest = readings[readings.length - 1];
  const elapsedSeconds = ((readings.length - 1) * intervalMs) / 1000;

  if (consecutiveTimeouts >= HIGH_TIMEOUT_STREAK) {
    return `${consecutiveTimeouts} consecutive network timeouts were detected.`;
  }

  if (
    slope >= STRONG_RISING_SLOPE_MS_PER_SAMPLE &&
    latest > RISING_LATEST_MIN_MS
  ) {
    const factor = first > 0 ? latest / first : 0;
    const elapsedUnit = elapsedSeconds === 1 ? "second" : "seconds";
    return `Latency rose ${factor.toFixed(1)}x from ${Math.round(first)} ms to ${Math.round(latest)} ms over the last ${elapsedSeconds} ${elapsedUnit}.`;
  }

  if (ewma > HIGH_LATENCY_THRESHOLD_MS) {
    return `Average latency is ${Math.round(ewma)} ms, above the ${HIGH_LATENCY_THRESHOLD_MS} ms high-risk threshold.`;
  }

  if (ewma >= MEDIUM_LATENCY_THRESHOLD_MS) {
    return `Average latency is ${Math.round(ewma)} ms across the last ${readings.length} readings.`;
  }

  if (slope >= MODERATE_RISING_SLOPE_MS_PER_SAMPLE) {
    return `Latency is rising by about ${Math.round(slope)} ms per reading (latest ${Math.round(latest)} ms).`;
  }

  return `Latency is steady around ${Math.round(ewma)} ms.`;
}

function estimateEtaSeconds(
  latest: number,
  slope: number,
  intervalMs: number,
): number | undefined {
  if (slope <= 0) {
    return undefined;
  }

  const timeToCriticalMs =
    ((CRITICAL_LATENCY_THRESHOLD_MS - latest) / slope) * intervalMs;
  return Math.max(0, Math.ceil(timeToCriticalMs / 1000));
}

function classifyRisk(
  readings: number[],
  ewma: number,
  slope: number,
  consecutiveTimeouts: number,
): Risk {
  const latest = readings[readings.length - 1];

  if (
    ewma > HIGH_LATENCY_THRESHOLD_MS ||
    consecutiveTimeouts >= HIGH_TIMEOUT_STREAK ||
    (slope >= STRONG_RISING_SLOPE_MS_PER_SAMPLE &&
      latest > RISING_LATEST_MIN_MS)
  ) {
    return "HIGH";
  }

  if (
    ewma >= MEDIUM_LATENCY_THRESHOLD_MS ||
    slope >= MODERATE_RISING_SLOPE_MS_PER_SAMPLE
  ) {
    return "MEDIUM";
  }

  return "LOW";
}

export function predict(
  samples: Array<number | null>,
  prev: PredictorState,
  now: number,
  intervalMs = DEFAULT_SAMPLE_INTERVAL_MS,
): Prediction {
  const recentSamples = samples.slice(-MAX_SAMPLES);
  if (recentSamples.length === 0) {
    return {
      risk: prev.risk,
      reason: "Waiting for latency samples.",
      next: { ...prev },
    };
  }

  const readings = recentSamples.map((sample) =>
    sample === null
      ? TIMEOUT_LATENCY_MS
      : Number.isFinite(sample)
        ? Math.max(0, sample)
        : 0,
  );
  let consecutiveTimeouts = 0;
  for (let index = recentSamples.length - 1; index >= 0; index -= 1) {
    if (recentSamples[index] !== null) {
      break;
    }
    consecutiveTimeouts += 1;
  }

  const ewma = calculateEwma(readings);
  const slope = calculateSlope(readings);
  const observedRisk = classifyRisk(readings, ewma, slope, consecutiveTimeouts);
  const latestSample = recentSamples[recentSamples.length - 1];
  const latestIsBad =
    latestSample === null || latestSample > BAD_READING_LATEST_MS;
  const latestIsGood =
    latestSample !== null &&
    latestSample <
      (observedRisk === "LOW"
        ? MEDIUM_LATENCY_THRESHOLD_MS
        : HIGH_LATENCY_THRESHOLD_MS);
  let reason = describeRisk(
    readings,
    ewma,
    slope,
    consecutiveTimeouts,
    intervalMs,
  );

  let risk = prev.risk;
  let badStreak = 0;
  let goodStreak = 0;
  let lastChangeAt = prev.lastChangeAt;

  if (RISK_LEVEL[observedRisk] > RISK_LEVEL[prev.risk]) {
    if (latestIsBad) {
      badStreak = prev.badStreak + 1;
      if (badStreak >= BAD_READINGS_TO_RAISE) {
        risk = observedRisk;
        badStreak = 0;
        lastChangeAt = now;
      } else {
        reason += " Waiting for one more bad reading before raising risk.";
      }
    }
  } else if (RISK_LEVEL[observedRisk] < RISK_LEVEL[prev.risk]) {
    if (latestIsGood) {
      goodStreak = prev.goodStreak + 1;
      const cooldownFinished =
        now - prev.lastChangeAt >= RISK_CHANGE_COOLDOWN_MS;

      if (goodStreak >= GOOD_READINGS_TO_LOWER && cooldownFinished) {
        risk = observedRisk;
        goodStreak = 0;
        lastChangeAt = now;
      } else if (!cooldownFinished) {
        const remainingSeconds = Math.ceil(
          (RISK_CHANGE_COOLDOWN_MS - (now - prev.lastChangeAt)) / 1000,
        );
        reason += ` Risk changes are cooling down for ${remainingSeconds} more seconds.`;
      } else {
        const readingsNeeded = GOOD_READINGS_TO_LOWER - goodStreak;
        reason += ` Recovery needs ${readingsNeeded} more good reading${readingsNeeded === 1 ? "" : "s"} before lowering risk.`;
      }
    }
  }

  const etaSeconds =
    risk === "HIGH"
      ? estimateEtaSeconds(
          readings[readings.length - 1],
          slope,
          intervalMs,
        )
      : undefined;

  return {
    risk,
    reason,
    ...(etaSeconds === undefined ? {} : { etaSeconds }),
    next: { risk, badStreak, goodStreak, lastChangeAt },
  };
}
