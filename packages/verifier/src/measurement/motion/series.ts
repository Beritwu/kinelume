// N06-03-motion-qa-measurement-layer — pure numeric helpers for the motion series.
//
// These are deterministic and allocation-light. They operate on the injected
// per-frame motion series; no clock, no randomness, no I/O.

/** Middle value of a numeric sample (average of the two middles when even). */
export function median(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  const lo = sorted[mid - 1] ?? 0;
  const hi = sorted[mid] ?? 0;
  return (lo + hi) / 2;
}

/**
 * Local median around `index` within `±radius`, excluding the frame itself and
 * its immediate neighbour (`index - excludeNeighbor`), so a one-frame pop does
 * not inflate its own baseline (R2-05 §3 M1: "局部中位半径 4，排除邻 1").
 *
 * Returns `fallback` when no samples remain.
 */
export function localMedian(
  series: readonly number[],
  index: number,
  radius: number,
  excludeNeighbor: number,
  fallback = 0,
): number {
  const from = Math.max(0, index - radius);
  const to = Math.min(series.length - 1, index + radius);
  const window: number[] = [];
  for (let i = from; i <= to; i += 1) {
    if (i === index || i === index - excludeNeighbor) {
      continue;
    }
    const value = series[i];
    if (value !== undefined) {
      window.push(value);
    }
  }
  return window.length === 0 ? fallback : median(window);
}

/** Largest existing neighbour value (previous/next), or `undefined` at a 1-frame series. */
export function neighborMax(series: readonly number[], index: number): number | undefined {
  const prev = series[index - 1];
  const next = series[index + 1];
  const candidates = [prev, next].filter((value): value is number => value !== undefined);
  return candidates.length === 0 ? undefined : Math.max(...candidates);
}

/** Smallest existing neighbour value (previous/next), or `undefined`. */
export function neighborMin(series: readonly number[], index: number): number | undefined {
  const prev = series[index - 1];
  const next = series[index + 1];
  const candidates = [prev, next].filter((value): value is number => value !== undefined);
  return candidates.length === 0 ? undefined : Math.min(...candidates);
}

/** Max of the previous `count` frames, or `undefined` when none exist. */
export function prevWindowMax(
  series: readonly number[],
  index: number,
  count: number,
): number | undefined {
  const values: number[] = [];
  for (let i = Math.max(0, index - count); i < index; i += 1) {
    const value = series[i];
    if (value !== undefined) {
      values.push(value);
    }
  }
  return values.length === 0 ? undefined : Math.max(...values);
}

/**
 * Motion roughness: `Σ|Δ²motion| / Σmotion` (R2-05 §3 M7), where `Δ²motion` is
 * the discrete second difference. `0` when the series carries no motion (avoids
 * a 0/0) or is too short to have a second difference.
 */
export function roughness(series: readonly number[]): number {
  let total = 0;
  let acceleration = 0;
  for (let i = 0; i < series.length; i += 1) {
    const value = series[i] ?? 0;
    total += value;
    if (i >= 2) {
      const prev = series[i - 1] ?? 0;
      const prevPrev = series[i - 2] ?? 0;
      acceleration += Math.abs(value - 2 * prev + prevPrev);
    }
  }
  if (total <= 0) {
    return 0;
  }
  return acceleration / total;
}

/** Index of the maximum value, or `-1` for an empty series. */
export function argMax(series: readonly number[]): number {
  let bestIndex = -1;
  let best = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < series.length; i += 1) {
    const value = series[i] ?? Number.NEGATIVE_INFINITY;
    if (value > best) {
      best = value;
      bestIndex = i;
    }
  }
  return bestIndex;
}

/**
 * Detrended residual magnitude per frame: `motion[i] - movingAverage(window)`.
 * Used by M10 (R2-05 §3: "去趋势残差"). `window` is clamped to at least 1.
 */
export function detrendResiduals(series: readonly number[], window: number): number[] {
  const half = Math.max(0, Math.floor(window / 2));
  const residuals: number[] = [];
  for (let i = 0; i < series.length; i += 1) {
    const from = Math.max(0, i - half);
    const to = Math.min(series.length - 1, i + half);
    let sum = 0;
    let count = 0;
    for (let j = from; j <= to; j += 1) {
      sum += series[j] ?? 0;
      count += 1;
    }
    const trend = count === 0 ? 0 : sum / count;
    residuals.push((series[i] ?? 0) - trend);
  }
  return residuals;
}
