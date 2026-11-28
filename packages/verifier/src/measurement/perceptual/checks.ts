// N06-03-motion-qa-measurement-layer — P1/P2/P3/P5/P10 advisory check logic.
//
// Pure, deterministic classification over injected per-frame hashes and native
// metric values. No hashing, decoding, filesystem, process, network or clock
// access (the N06-02 measurement seam).
//
// The reference-comparison checks (P1/P2/P3) enforce ARCHITECTURE.md §7-7:
// a non-`reference_eligible` input is REFUSED with `confidence=n/a` and never
// silently skipped (node §8/§11.3). Every result is `gate=advisory` (AI-15).

import type { CheckConfidence } from "../../registry/index.js";
import type { GateDiagnostic } from "../../gates/delivery-container/contract.js";
import {
  PERCEPTUAL_DEFAULT_THRESHOLDS,
  type AudioCueSample,
  type PerceptualMeasurementFacts,
  type PerceptualThresholds,
} from "./contract.js";

/** Internal per-check outcome before it is shaped into a registry entry. */
export interface PerceptualOutcome {
  readonly confidence: CheckConfidence;
  readonly frameRefs: readonly number[];
  readonly numericEvidence: Readonly<Record<string, number>>;
  readonly diagnostic: GateDiagnostic;
  readonly referenceEligible?: boolean;
}

function base(
  confidence: CheckConfidence,
  code: string,
  message: string,
  frameRefs: readonly number[],
  evidence: Record<string, number>,
  referenceEligible?: boolean,
): PerceptualOutcome {
  const core = {
    confidence,
    frameRefs: Object.freeze([...frameRefs]),
    numericEvidence: Object.freeze(evidence),
    diagnostic: { code, message },
  };
  return referenceEligible === undefined ? core : { ...core, referenceEligible };
}

/** Refuse to compare a non-reference-eligible input (ARCHITECTURE.md §7-7). */
function refuseIneligible(checkId: string): PerceptualOutcome {
  return base(
    "n/a",
    `${checkId}_NOT_REFERENCE_ELIGIBLE`,
    "input is not reference_eligible; reference comparison refused (ARCHITECTURE.md §7-7), not silently skipped",
    [],
    { referenceEligible: 0 },
    false,
  );
}

/** P1 exact frame-hash regression (R2-05 §4 P1). */
export function checkP1(facts: PerceptualMeasurementFacts): PerceptualOutcome {
  if (!facts.referenceEligible) {
    return refuseIneligible("P1");
  }
  const reference = facts.referenceHashes;
  const candidate = facts.candidateHashes;
  if (reference === null || candidate === null) {
    return base(
      "n/a",
      "P1_UNMEASURED",
      "per-frame hashes were not supplied; nothing to compare",
      [],
      { referenceEligible: 1 },
      true,
    );
  }
  const common = Math.min(reference.length, candidate.length);
  const frames: number[] = [];
  for (let i = 0; i < common; i += 1) {
    if (reference[i] !== candidate[i]) {
      frames.push(i);
    }
  }
  const extra = Math.max(reference.length, candidate.length) - common;
  for (let i = common; i < common + extra; i += 1) {
    frames.push(i);
  }
  const evidence = {
    referenceEligible: 1,
    referenceFrameCount: reference.length,
    candidateFrameCount: candidate.length,
    comparedFrameCount: common,
    mismatchCount: frames.length,
  };
  if (frames.length === 0) {
    return base(
      "clean",
      "P1_OK",
      "every compared frame hash matches the reference",
      [],
      evidence,
      true,
    );
  }
  return base(
    "suspect",
    "P1_HASH_MISMATCH",
    `${frames.length} frame(s) differ from the same-build reference`,
    frames,
    evidence,
    true,
  );
}

/** P2 PSNR regression (R2-05 §4 P2). */
export function checkP2(
  facts: PerceptualMeasurementFacts,
  thresholds: PerceptualThresholds | undefined,
): PerceptualOutcome {
  if (!facts.referenceEligible) {
    return refuseIneligible("P2");
  }
  const samples = facts.psnrSamples;
  if (samples === null) {
    return base(
      "n/a",
      "P2_UNMEASURED",
      "PSNR samples were not measured",
      [],
      { referenceEligible: 1 },
      true,
    );
  }
  const thresholdDb = thresholds?.psnrDb ?? PERCEPTUAL_DEFAULT_THRESHOLDS.psnrDb;
  const frames: number[] = [];
  let minPsnr = Number.POSITIVE_INFINITY;
  for (const sample of samples) {
    minPsnr = Math.min(minPsnr, sample.psnrDb);
    if (sample.psnrDb < thresholdDb) {
      frames.push(sample.frame);
    }
  }
  const evidence = {
    referenceEligible: 1,
    sampleCount: samples.length,
    minPsnrDb: Number.isFinite(minPsnr) ? minPsnr : 0,
    thresholdDb,
    belowThresholdCount: frames.length,
  };
  if (frames.length === 0) {
    return base(
      "clean",
      "P2_OK",
      `PSNR within threshold ${thresholdDb} dB on all frames`,
      [],
      evidence,
      true,
    );
  }
  return base(
    "suspect",
    "P2_PSNR_BELOW_THRESHOLD",
    `${frames.length} frame(s) below PSNR threshold ${thresholdDb} dB`,
    frames,
    evidence,
    true,
  );
}

/** P3 SSIM/VMAF regression (R2-05 §4 P3). */
export function checkP3(
  facts: PerceptualMeasurementFacts,
  thresholds: PerceptualThresholds | undefined,
): PerceptualOutcome {
  if (!facts.referenceEligible) {
    return refuseIneligible("P3");
  }
  const samples = facts.ssimVmafSamples;
  if (samples === null) {
    return base(
      "n/a",
      "P3_UNMEASURED",
      "SSIM/VMAF samples were not measured",
      [],
      { referenceEligible: 1 },
      true,
    );
  }
  const thresholdSsim = thresholds?.ssim ?? PERCEPTUAL_DEFAULT_THRESHOLDS.ssim;
  const thresholdVmaf = thresholds?.vmaf ?? PERCEPTUAL_DEFAULT_THRESHOLDS.vmaf;
  const frames: number[] = [];
  let minSsim = Number.POSITIVE_INFINITY;
  let minVmaf = Number.POSITIVE_INFINITY;
  let compared = 0;
  for (const sample of samples) {
    const hasSsim = sample.ssim !== undefined;
    const hasVmaf = sample.vmaf !== undefined;
    if (!hasSsim && !hasVmaf) {
      continue;
    }
    compared += 1;
    if (sample.ssim !== undefined) {
      minSsim = Math.min(minSsim, sample.ssim);
    }
    if (sample.vmaf !== undefined) {
      minVmaf = Math.min(minVmaf, sample.vmaf);
    }
    const belowSsim = sample.ssim !== undefined && sample.ssim < thresholdSsim;
    const belowVmaf = sample.vmaf !== undefined && sample.vmaf < thresholdVmaf;
    if (belowSsim || belowVmaf) {
      frames.push(sample.frame);
    }
  }
  const evidence = {
    referenceEligible: 1,
    sampleCount: samples.length,
    comparedSampleCount: compared,
    minSsim: Number.isFinite(minSsim) ? minSsim : 0,
    minVmaf: Number.isFinite(minVmaf) ? minVmaf : 0,
    thresholdSsim,
    thresholdVmaf,
    belowThresholdCount: frames.length,
  };
  if (frames.length === 0) {
    return base(
      "clean",
      "P3_OK",
      "SSIM/VMAF within thresholds on all compared frames",
      [],
      evidence,
      true,
    );
  }
  return base(
    "suspect",
    "P3_SSIM_VMAF_BELOW_THRESHOLD",
    `${frames.length} frame(s) below the SSIM/VMAF thresholds`,
    frames,
    evidence,
    true,
  );
}

/** P5 luma consistency — advisory always, never the original fail-closed design. */
export function checkP5(
  facts: PerceptualMeasurementFacts,
  thresholds: PerceptualThresholds | undefined,
): PerceptualOutcome {
  const spread = facts.lumaSpread;
  if (spread === null) {
    return base("n/a", "P5_UNMEASURED", "luma spread was not measured", [], {});
  }
  const threshold = thresholds?.lumaSpread ?? PERCEPTUAL_DEFAULT_THRESHOLDS.lumaSpread;
  const evidence = { lumaSpread: spread, thresholdLumaSpread: threshold };
  if (spread > threshold) {
    return base(
      "check",
      "P5_LUMA_SPREAD_HIGH",
      `luma spread ${spread} exceeds ${threshold}; intentional dark/high-contrast looks are exemptible downstream (advisory, not fail-closed)`,
      [],
      evidence,
    );
  }
  return base("clean", "P5_OK", `luma spread ${spread} within ${threshold}`, [], evidence);
}

/** P10 SFX presence / masking grading — advisory. */
export function checkP10(
  facts: PerceptualMeasurementFacts,
  thresholds: PerceptualThresholds | undefined,
): PerceptualOutcome {
  const cues: readonly AudioCueSample[] | null = facts.audioCues;
  if (cues === null) {
    return base("n/a", "P10_UNMEASURED", "audio cue samples were not measured", [], {});
  }
  const presenceDb = thresholds?.audioPresenceDb ?? PERCEPTUAL_DEFAULT_THRESHOLDS.audioPresenceDb;
  const frames: number[] = [];
  let missing = 0;
  let masked = 0;
  for (const cue of cues) {
    const isMissing = cue.peakDb < presenceDb;
    if (isMissing) {
      missing += 1;
    }
    if (cue.masked) {
      masked += 1;
    }
    if (isMissing || cue.masked) {
      frames.push(cue.frame);
    }
  }
  const evidence = {
    cueCount: cues.length,
    presenceThresholdDb: presenceDb,
    missingCueCount: missing,
    maskedCueCount: masked,
    flaggedCueCount: frames.length,
  };
  if (frames.length === 0) {
    return base("clean", "P10_OK", "all audio cues are present and unmasked", [], evidence);
  }
  return base(
    "check",
    "P10_SFX_PRESENCE_OR_MASKING",
    `${frames.length} cue(s) missing (< ${presenceDb} dBFS) or masked; intentional quiet passages are exemptible downstream`,
    frames,
    evidence,
  );
}
