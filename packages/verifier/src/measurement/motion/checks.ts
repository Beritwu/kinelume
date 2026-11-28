// N06-03-motion-qa-measurement-layer — M1-M7/M9/M10/M12 advisory check logic.
//
// Pure, deterministic classification over the injected motion series and the
// caller-measured static segments / word anchors. No filesystem, process,
// network or clock access (I-13 seam; the N06-02 convention).
//
// Every function returns `confidence` in {clean, check, suspect, n/a} only. It
// can never return a blocking verdict: the gate is fixed `advisory` by
// `MOTION_MEASUREMENT_GATE` and there is no fail-closed branch here (AI-15).

import type { CheckConfidence } from "../../registry/index.js";
import type { GateDiagnostic } from "../../gates/delivery-container/contract.js";
import { MOTION_THRESHOLDS, type MotionMeasurementFacts } from "./contract.js";
import {
  argMax,
  detrendResiduals,
  localMedian,
  neighborMax,
  neighborMin,
  prevWindowMax,
  roughness,
} from "./series.js";

/** Internal per-check outcome before it is shaped into a registry entry. */
export interface MotionOutcome {
  readonly confidence: CheckConfidence;
  readonly frameRefs: readonly number[];
  readonly numericEvidence: Readonly<Record<string, number>>;
  readonly diagnostic: GateDiagnostic;
  readonly overlapHints?: readonly string[];
}

function noSeries(code: string): MotionOutcome {
  return {
    confidence: "n/a",
    frameRefs: Object.freeze([]),
    numericEvidence: Object.freeze({}),
    diagnostic: { code, message: "per-frame motion series was not measured" },
  };
}

function clean(code: string, message: string, evidence: Record<string, number>): MotionOutcome {
  return {
    confidence: "clean",
    frameRefs: Object.freeze([]),
    numericEvidence: Object.freeze(evidence),
    diagnostic: { code, message },
  };
}

function flagged(
  confidence: CheckConfidence,
  code: string,
  message: string,
  frameRefs: readonly number[],
  evidence: Record<string, number>,
  overlapHints?: readonly string[],
): MotionOutcome {
  return overlapHints === undefined
    ? {
        confidence,
        frameRefs: Object.freeze([...frameRefs]),
        numericEvidence: Object.freeze(evidence),
        diagnostic: { code, message },
      }
    : {
        confidence,
        frameRefs: Object.freeze([...frameRefs]),
        numericEvidence: Object.freeze(evidence),
        diagnostic: { code, message },
        overlapHints: Object.freeze([...overlapHints]),
      };
}

function sameFrameIndex(list: readonly number[], value: number): boolean {
  return list.indexOf(value) !== -1;
}

/** M1 POP — one-frame motion spike (R2-05 §3 M1). */
export function checkM1(series: readonly number[] | null): MotionOutcome {
  const t = MOTION_THRESHOLDS;
  if (series === null) {
    return noSeries("M1_UNMEASURED");
  }
  const frames: number[] = [];
  let peak = 0;
  for (let i = 0; i < series.length; i += 1) {
    const motion = series[i] ?? 0;
    if (motion <= t.popAbs) {
      continue;
    }
    const baseline = localMedian(series, i, t.popMedianRadius, 1, 0);
    if (motion > t.popRatio * Math.max(baseline, t.popMedianFloor)) {
      frames.push(i);
      peak = Math.max(peak, motion);
    }
  }
  const evidence = {
    popAbs: t.popAbs,
    popRatio: t.popRatio,
    flaggedFrameCount: frames.length,
    peakMotion: peak,
  };
  if (frames.length === 0) {
    return clean("M1_OK", "no pop spike above the pop threshold", evidence);
  }
  return flagged(
    "suspect",
    "M1_POP",
    `${frames.length} pop frame(s); deliberate hard cuts are exemptible downstream (N06-04)`,
    frames,
    evidence,
    ["P6", "M11"],
  );
}

/** M2 STUTTER — a near-frozen frame between moving frames (R2-05 §3 M2). */
export function checkM2(series: readonly number[] | null): MotionOutcome {
  const t = MOTION_THRESHOLDS;
  if (series === null) {
    return noSeries("M2_UNMEASURED");
  }
  const frames: number[] = [];
  for (let i = 0; i < series.length; i += 1) {
    const motion = series[i] ?? 0;
    if (motion >= t.freezeEps) {
      continue;
    }
    const prev = series[i - 1];
    const next = series[i + 1];
    const neighbors = [prev, next].filter((value): value is number => value !== undefined);
    if (neighbors.length > 0 && neighbors.every((value) => value > t.moving)) {
      frames.push(i);
    }
  }
  const evidence = {
    freezeEps: t.freezeEps,
    moving: t.moving,
    flaggedFrameCount: frames.length,
  };
  if (frames.length === 0) {
    return clean("M2_OK", "no freeze-frame stutter detected", evidence);
  }
  return flagged(
    "suspect",
    "M2_STUTTER",
    `${frames.length} freeze-frame(s) between moving frames (stop-motion is exemptible downstream)`,
    frames,
    evidence,
  );
}

/** M3 HITCH — a 1-2 frame velocity collapse (R2-05 §3 M3). */
export function checkM3(series: readonly number[] | null): MotionOutcome {
  const t = MOTION_THRESHOLDS;
  if (series === null) {
    return noSeries("M3_UNMEASURED");
  }
  const frames: number[] = [];
  for (let i = 0; i < series.length; i += 1) {
    const motion = series[i] ?? 0;
    if (motion <= t.hitchFloor) {
      continue;
    }
    const around = neighborMin(series, i);
    if (around !== undefined && around > t.hitchAroundMin && motion < t.hitchRatio * around) {
      frames.push(i);
    }
  }
  const evidence = {
    hitchFloor: t.hitchFloor,
    hitchRatio: t.hitchRatio,
    hitchAroundMin: t.hitchAroundMin,
    flaggedFrameCount: frames.length,
  };
  if (frames.length === 0) {
    return clean("M3_OK", "no velocity collapse detected", evidence);
  }
  return flagged(
    "suspect",
    "M3_HITCH",
    `${frames.length} hitch frame(s) with a collapsed motion value between high-motion neighbours`,
    frames,
    evidence,
  );
}

/** M4 JERK — still-to-full-speed with no ease, or an abrupt stop (R2-05 §3 M4). */
export function checkM4(series: readonly number[] | null): MotionOutcome {
  const t = MOTION_THRESHOLDS;
  if (series === null) {
    return noSeries("M4_UNMEASURED");
  }
  const frames: number[] = [];
  for (let i = 0; i < series.length; i += 1) {
    const motion = series[i] ?? 0;
    if (motion <= t.jerkCell) {
      continue;
    }
    const prevMax = prevWindowMax(series, i, 2);
    const next = series[i + 1];
    const forward =
      prevMax !== undefined &&
      prevMax < t.jerkNeighborMax &&
      next !== undefined &&
      next > t.jerkNextRatio * motion;
    const abruptStop = next !== undefined && next < t.jerkNeighborMax;
    if (forward || abruptStop) {
      frames.push(i);
    }
  }
  const evidence = {
    jerkCell: t.jerkCell,
    jerkNeighborMax: t.jerkNeighborMax,
    jerkNextRatio: t.jerkNextRatio,
    flaggedFrameCount: frames.length,
  };
  if (frames.length === 0) {
    return clean("M4_OK", "no un-eased jerk detected", evidence);
  }
  return flagged(
    "suspect",
    "M4_JERK",
    `${frames.length} jerk frame(s) with no ease (stylistic snap is exemptible downstream)`,
    frames,
    evidence,
  );
}

/** M5 TELEPORT — local one-frame jump, excluded within hand-offs (R2-05 §3 M5). */
export function checkM5(
  series: readonly number[] | null,
  handoffs: readonly number[] | null,
): MotionOutcome {
  const t = MOTION_THRESHOLDS;
  if (series === null) {
    return noSeries("M5_UNMEASURED");
  }
  const frames: number[] = [];
  for (let i = 0; i < series.length; i += 1) {
    const motion = series[i] ?? 0;
    if (motion <= t.teleportCell) {
      continue;
    }
    const nb = neighborMax(series, i);
    if (nb === undefined || motion <= t.teleportRatio * Math.max(nb, 0)) {
      continue;
    }
    const inHandoff = handoffs !== null && handoffs.some((h) => Math.abs(i - h) <= 1);
    if (!inHandoff) {
      frames.push(i);
    }
  }
  const evidence = {
    teleportCell: t.teleportCell,
    teleportRatio: t.teleportRatio,
    flaggedFrameCount: frames.length,
  };
  if (frames.length === 0) {
    return clean("M5_OK", "no local teleport jump detected", evidence);
  }
  return flagged(
    "suspect",
    "M5_TELEPORT",
    `${frames.length} local jump frame(s); glitch aesthetics are exemptible downstream`,
    frames,
    evidence,
  );
}

/** M6 HANDOFF-JUMP — needs the plan's hand-off points; no plan ⇒ n/a (node §6). */
export function checkM6(
  series: readonly number[] | null,
  handoffs: readonly number[] | null,
): MotionOutcome {
  const t = MOTION_THRESHOLDS;
  if (series === null) {
    return noSeries("M6_UNMEASURED");
  }
  if (handoffs === null) {
    return {
      confidence: "n/a",
      frameRefs: Object.freeze([]),
      numericEvidence: Object.freeze({ handoffPlanSupplied: 0 }),
      diagnostic: {
        code: "M6_NO_HANDOFF_PLAN",
        message: "no hand-offs plan supplied; hand-off jump cannot be judged (confidence=n/a)",
      },
    };
  }
  const frames: number[] = [];
  for (const handoff of handoffs) {
    for (let j = handoff - 1; j <= handoff + 1; j += 1) {
      const motion = series[j];
      if (motion === undefined || sameFrameIndex(frames, j)) {
        continue;
      }
      const nb = neighborMax(series, j);
      if (motion > t.handoffMotion && (nb === undefined || nb < t.handoffNeighborMax)) {
        frames.push(j);
      }
    }
  }
  frames.sort((a, b) => a - b);
  const evidence = {
    handoffPlanSupplied: 1,
    handoffCount: handoffs.length,
    handoffMotion: t.handoffMotion,
    flaggedFrameCount: frames.length,
  };
  if (frames.length === 0) {
    return clean("M6_OK", "no hand-off jump detected around the declared hand-offs", evidence);
  }
  return flagged(
    "suspect",
    "M6_HANDOFF_JUMP",
    `${frames.length} hand-off jump frame(s) near the declared hand-offs`,
    frames,
    evidence,
  );
}

/** M7 roughness / peak motion frame — `check` when roughness exceeds its threshold. */
export function checkM7(series: readonly number[] | null): MotionOutcome {
  const t = MOTION_THRESHOLDS;
  if (series === null) {
    return noSeries("M7_UNMEASURED");
  }
  const value = roughness(series);
  const peakFrame = argMax(series);
  const peakMotion = peakFrame >= 0 ? (series[peakFrame] ?? 0) : 0;
  const evidence = {
    roughness: value,
    roughnessThreshold: t.roughnessCheck,
    peakFrame,
    peakMotion,
  };
  const frames = peakFrame >= 0 ? [peakFrame] : [];
  if (value > t.roughnessCheck) {
    return flagged(
      "check",
      "M7_ROUGHNESS_HIGH",
      `motion roughness ${value.toFixed(4)} exceeds ${t.roughnessCheck}; advisory only`,
      frames,
      evidence,
    );
  }
  return clean(
    "M7_OK",
    `motion roughness ${value.toFixed(4)} within ${t.roughnessCheck}`,
    evidence,
  );
}

/** M9 static segments (anti-PPT) — advisory, never a FAIL (node §6/§11.5). */
export function checkM9(facts: MotionMeasurementFacts): MotionOutcome {
  const t = MOTION_THRESHOLDS;
  const segments = facts.staticSegments;
  if (segments === null) {
    return {
      confidence: "n/a",
      frameRefs: Object.freeze([]),
      numericEvidence: Object.freeze({}),
      diagnostic: { code: "M9_UNMEASURED", message: "static segments were not measured" },
    };
  }
  const fps = facts.frameRate.numerator / facts.frameRate.denominator;
  const longSegments = segments.filter(
    (segment) => segment.endSeconds - segment.startSeconds >= t.staticMinSeconds,
  );
  const frames = longSegments.map((segment) =>
    fps > 0 ? Math.round(segment.startSeconds * fps) : 0,
  );
  let longest = 0;
  for (const segment of segments) {
    longest = Math.max(longest, segment.endSeconds - segment.startSeconds);
  }
  const evidence = {
    segmentCount: segments.length,
    longSegmentCount: longSegments.length,
    staticMinSeconds: t.staticMinSeconds,
    longestSegmentSeconds: longest,
  };
  if (longSegments.length === 0) {
    return clean("M9_OK", "no static segment at or above the anti-PPT threshold", evidence);
  }
  return flagged(
    "check",
    "M9_STATIC_SEGMENT",
    `${longSegments.length} static segment(s) >= ${t.staticMinSeconds}s; intentional holds are exemptible downstream (advisory, not a FAIL)`,
    frames,
    evidence,
  );
}

/** M10 temporal jitter — detrended residual count, downgraded on noisy source (R2-05 §3 M10). */
export function checkM10(facts: MotionMeasurementFacts): MotionOutcome {
  const t = MOTION_THRESHOLDS;
  const series = facts.motionSeries;
  if (series === null) {
    return noSeries("M10_UNMEASURED");
  }
  const fps = facts.frameRate.numerator / facts.frameRate.denominator;
  const window = Math.max(3, Math.round(fps / 2));
  const residuals = detrendResiduals(series, window);
  const frames: number[] = [];
  for (let i = 0; i < residuals.length; i += 1) {
    if (Math.abs(residuals[i] ?? 0) > t.jitterResidual) {
      frames.push(i);
    }
  }
  const noiseRatio = facts.sourceNoiseRatio ?? 0;
  const evidence = {
    jitterResidual: t.jitterResidual,
    jitterMinFrames: t.jitterMinFrames,
    windowFrames: window,
    jitterFrameCount: frames.length,
    sourceNoiseRatio: noiseRatio,
    noiseDowngradeThreshold: t.jitterNoiseDowngrade,
  };
  if (frames.length < t.jitterMinFrames) {
    return clean(
      "M10_OK",
      `jitter residual exceeded on ${frames.length} frame(s), below the ${t.jitterMinFrames} threshold`,
      evidence,
    );
  }
  if (noiseRatio >= t.jitterNoiseDowngrade) {
    return clean(
      "M10_NOISY_SOURCE_DOWNGRADED",
      `jitter residual exceeded on ${frames.length} frame(s) but source noise ratio ${noiseRatio} >= ${t.jitterNoiseDowngrade}; downgraded`,
      evidence,
    );
  }
  return flagged(
    "check",
    "M10_TEMPORAL_JITTER",
    `jitter residual exceeded on ${frames.length} frame(s) (threshold ${t.jitterMinFrames}); advisory only`,
    frames,
    evidence,
  );
}

/** M12 word landing / shot-out protection band (R2-05 §3 M12). */
export function checkM12(facts: MotionMeasurementFacts): MotionOutcome {
  const t = MOTION_THRESHOLDS;
  const anchors = facts.wordAnchors;
  if (anchors === null) {
    return {
      confidence: "n/a",
      frameRefs: Object.freeze([]),
      numericEvidence: Object.freeze({}),
      diagnostic: { code: "M12_UNMEASURED", message: "word-level anchors were not supplied" },
    };
  }
  let maxDelta = 0;
  let minMargin = Number.POSITIVE_INFINITY;
  const severe: number[] = [];
  const moderate: number[] = [];
  for (const anchor of anchors) {
    const delta = Math.abs(anchor.anchorSeconds - anchor.wordStartSeconds);
    const margin = anchor.shotOutSeconds - anchor.anchorSeconds;
    maxDelta = Math.max(maxDelta, delta);
    minMargin = Math.min(minMargin, margin);
    if (delta > t.wordToleranceRelaxed || margin < t.wordShotOutMargin) {
      severe.push(anchor.frame);
    } else if (delta > t.wordTolerance) {
      moderate.push(anchor.frame);
    }
  }
  const evidence = {
    anchorCount: anchors.length,
    maxDeltaSeconds: maxDelta,
    minShotOutMarginSeconds: Number.isFinite(minMargin) ? minMargin : 0,
    wordTolerance: t.wordTolerance,
    wordToleranceRelaxed: t.wordToleranceRelaxed,
    wordShotOutMargin: t.wordShotOutMargin,
  };
  if (severe.length > 0) {
    return flagged(
      "suspect",
      "M12_WORD_LANDING_OFF",
      `${severe.length} anchor(s) beyond the relaxed tolerance or inside the shot-out protection band`,
      [...severe, ...moderate],
      evidence,
    );
  }
  if (moderate.length > 0) {
    return flagged(
      "check",
      "M12_WORD_LANDING_LOOSE",
      `${moderate.length} anchor(s) between the strict and relaxed word-landing tolerance`,
      moderate,
      evidence,
    );
  }
  return clean("M12_OK", "all word anchors land on their word within tolerance", evidence);
}
