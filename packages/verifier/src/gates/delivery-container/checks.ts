// N06-02-deterministic-delivery-qa-gate — D1-D13 check logic.
//
// Pure, deterministic comparison functions: no filesystem, no process, no
// network, no clock. Every input value is already measured by the caller's
// read-only probe (I-13); this module only classifies.
//
// Gate strength is fixed per check (AI-15, node §6):
//   D1-D9      fail-closed
//   D10/D11    fail-closed iff the matching target-platform-profile sub-target
//              is present, otherwise advisory
//   D12/D13    advisory (contractually, and never raised here)

import type { CheckConfidence, CheckGate } from "../../registry/index.js";
import type {
  CheckOutcome,
  DeliveryArtifactFacts,
  DeliveryCheckId,
  DeliveryExpectedSpec,
  GateDiagnostic,
  GateErrorClass,
  TargetPlatformProfile,
  VideoStreamSpec,
} from "./contract.js";

/** Floating-point tolerance for the exact-rational duration arithmetic. */
const EPS = 1e-9;

/** One frame's duration in seconds. */
function frameDurationSeconds(frameRate: { numerator: number; denominator: number }): number {
  return frameRate.denominator / frameRate.numerator;
}

/** Case-insensitive codec/profile comparison (containers report case loosely). */
function sameToken(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) {
    return a === b;
  }
  return a.toLowerCase() === b.toLowerCase();
}

/** Build a check outcome, keeping `errorClass` off the object when absent. */
function outcome(
  verdict: CheckOutcome["verdict"],
  confidence: CheckConfidence,
  gate: CheckGate,
  code: string,
  message: string,
  errorClass?: GateErrorClass,
): CheckOutcome {
  const diagnostic: GateDiagnostic = { code, message };
  return errorClass === undefined
    ? { verdict, confidence, gate, diagnostic }
    : { verdict, confidence, gate, errorClass, diagnostic };
}

function passClean(gate: CheckGate, code: string, message: string): CheckOutcome {
  return outcome("pass", "clean", gate, code, message);
}

function failClosed(
  gate: CheckGate,
  code: string,
  message: string,
  errorClass: GateErrorClass,
): CheckOutcome {
  return outcome("fail", "suspect", gate, code, message, errorClass);
}

function notApplicable(gate: CheckGate, code: string, message: string): CheckOutcome {
  return outcome("not-applicable", "n/a", gate, code, message);
}

/** Advisory flagged result: recorded (confidence `check`) but never blocking. */
function advisoryFlagged(code: string, message: string): CheckOutcome {
  return outcome("pass", "check", "advisory", code, message);
}

function sameFrameRate(
  a: { numerator: number; denominator: number },
  b: { numerator: number; denominator: number },
): boolean {
  return a.numerator * b.denominator === b.numerator * a.denominator;
}

function checkD1(facts: DeliveryArtifactFacts, spec: DeliveryExpectedSpec): CheckOutcome {
  const gate: CheckGate = "fail-closed";
  if (facts.width === spec.width && facts.height === spec.height) {
    return passClean(gate, "D1_OK", `resolution ${facts.width}x${facts.height} matches spec`);
  }
  return failClosed(
    gate,
    "D1_RESOLUTION_MISMATCH",
    `resolution ${facts.width}x${facts.height} != spec ${spec.width}x${spec.height}`,
    "render-deviation",
  );
}

function checkD2(facts: DeliveryArtifactFacts, spec: DeliveryExpectedSpec): CheckOutcome {
  const gate: CheckGate = "fail-closed";
  if (facts.frameRate === null) {
    return notApplicable(gate, "D2_UNMEASURED", "frame rate was not measured");
  }
  if (sameFrameRate(facts.frameRate, spec.frameRate)) {
    return passClean(
      gate,
      "D2_OK",
      `frame rate ${facts.frameRate.numerator}/${facts.frameRate.denominator} matches spec`,
    );
  }
  return failClosed(
    gate,
    "D2_FRAMERATE_MISMATCH",
    `frame rate ${facts.frameRate.numerator}/${facts.frameRate.denominator} != spec ${spec.frameRate.numerator}/${spec.frameRate.denominator}`,
    "render-deviation",
  );
}

function checkD3(facts: DeliveryArtifactFacts, spec: DeliveryExpectedSpec): CheckOutcome {
  const gate: CheckGate = "fail-closed";
  if (facts.frameCount === spec.frameCount) {
    return passClean(gate, "D3_OK", `frame count ${facts.frameCount} matches spec`);
  }
  return failClosed(
    gate,
    "D3_FRAMECOUNT_MISMATCH",
    `frame count ${facts.frameCount} != spec ${spec.frameCount}`,
    "render-deviation",
  );
}

function checkD4(facts: DeliveryArtifactFacts, spec: DeliveryExpectedSpec): CheckOutcome {
  const gate: CheckGate = "fail-closed";
  const expected: VideoStreamSpec = spec.video;
  const actual = facts.video;
  if (
    sameToken(actual.codec, expected.codec) &&
    (expected.profile === undefined || sameToken(actual.profile, expected.profile)) &&
    (expected.pixFmt === undefined || sameToken(actual.pixFmt, expected.pixFmt))
  ) {
    return passClean(gate, "D4_OK", `video codec ${actual.codec} matches spec`);
  }
  return failClosed(
    gate,
    "D4_CODEC_MISMATCH",
    `video codec/profile/pix_fmt ${actual.codec}/${actual.profile ?? "-"}/${actual.pixFmt ?? "-"} != spec ${expected.codec}/${expected.profile ?? "-"}/${expected.pixFmt ?? "-"}`,
    "render-deviation",
  );
}

function checkD5(facts: DeliveryArtifactFacts, spec: DeliveryExpectedSpec): CheckOutcome {
  const gate: CheckGate = "fail-closed";
  const count = facts.audioTracks.length;
  if (spec.audio.required && count === 0) {
    return failClosed(
      gate,
      "D5_AUDIO_TRACK_MISSING",
      "spec requires an audio track but none is present",
      "render-deviation",
    );
  }
  if (spec.audio.expectedTrackCount !== undefined && count !== spec.audio.expectedTrackCount) {
    return failClosed(
      gate,
      "D5_AUDIO_TRACK_COUNT_MISMATCH",
      `audio track count ${count} != spec ${spec.audio.expectedTrackCount}`,
      "render-deviation",
    );
  }
  return passClean(gate, "D5_OK", `audio track requirement satisfied (${count} track(s))`);
}

function checkD6(facts: DeliveryArtifactFacts, spec: DeliveryExpectedSpec): CheckOutcome {
  const gate: CheckGate = "fail-closed";
  const frameDuration = frameDurationSeconds(spec.frameRate);
  const impliedSpecDuration = spec.frameCount * frameDuration;

  // Spec self-consistency first: an internally contradictory spec is an input
  // problem and must not be reported as a render deviation (node §6 D6).
  if (Math.abs(spec.durationSeconds - impliedSpecDuration) > frameDuration + EPS) {
    return failClosed(
      gate,
      "D6_SPEC_CONTRADICTION",
      `spec is self-contradictory: duration ${spec.durationSeconds}s disagrees with frameCount/frameRate (${impliedSpecDuration}s) by more than one frame`,
      "spec-contradiction",
    );
  }

  const delta = Math.abs(facts.durationSeconds - spec.durationSeconds);
  if (delta > frameDuration + EPS) {
    return failClosed(
      gate,
      "D6_DURATION_DEVIATION",
      `artifact duration ${facts.durationSeconds}s deviates from spec ${spec.durationSeconds}s by ${delta}s (> one frame ${frameDuration}s)`,
      "render-deviation",
    );
  }
  return passClean(
    gate,
    "D6_OK",
    `artifact duration ${facts.durationSeconds}s within one frame of spec ${spec.durationSeconds}s`,
  );
}

function checkD7(facts: DeliveryArtifactFacts, spec: DeliveryExpectedSpec): CheckOutcome {
  const gate: CheckGate = "fail-closed";
  if (facts.audioTracks.length === 0) {
    return notApplicable(gate, "D7_NO_AUDIO", "no audio stream to drift against");
  }
  if (facts.videoDurationSeconds === null || facts.audioDurationSeconds === null) {
    return notApplicable(gate, "D7_UNMEASURED", "stream durations were not measured");
  }
  const frameDuration = frameDurationSeconds(spec.frameRate);
  const drift = Math.abs(facts.videoDurationSeconds - facts.audioDurationSeconds);
  if (drift > frameDuration + EPS) {
    return failClosed(
      gate,
      "D7_AV_DRIFT",
      `A/V stream duration drift ${drift}s exceeds one frame ${frameDuration}s`,
      "render-deviation",
    );
  }
  return passClean(
    gate,
    "D7_OK",
    `A/V stream duration drift ${drift}s within one frame ${frameDuration}s`,
  );
}

function checkD8(facts: DeliveryArtifactFacts): CheckOutcome {
  const gate: CheckGate = "fail-closed";
  const { integrity } = facts;
  if (!integrity.readable) {
    return failClosed(gate, "D8_UNREADABLE", "artifact is declared unreadable", "render-deviation");
  }
  if (integrity.sizeBytes <= 0) {
    return failClosed(
      gate,
      "D8_EMPTY",
      `artifact size ${integrity.sizeBytes} bytes is not positive`,
      "render-deviation",
    );
  }
  if (
    integrity.declaredSizeBytes !== undefined &&
    integrity.declaredSizeBytes !== integrity.sizeBytes
  ) {
    return failClosed(
      gate,
      "D8_SIZE_MISMATCH",
      `artifact size ${integrity.sizeBytes} != declared ${integrity.declaredSizeBytes}`,
      "render-deviation",
    );
  }
  return passClean(gate, "D8_OK", `artifact integrity ok (${integrity.sizeBytes} bytes)`);
}

function checkD9(facts: DeliveryArtifactFacts, spec: DeliveryExpectedSpec): CheckOutcome {
  const gate: CheckGate = "fail-closed";
  // D9 proves only same-build hash consistency; it is deliberately NOT a
  // cross-build/cross-machine guarantee (13 §3.1 D9 false-negative note).
  if (spec.expectedContentHash === undefined) {
    return notApplicable(
      gate,
      "D9_NO_PROVENANCE_HASH",
      "no provenance-recorded hash supplied; same-build consistency not checkable",
    );
  }
  if (facts.integrity.contentHash === spec.expectedContentHash) {
    return passClean(gate, "D9_OK", "artifact hash matches the provenance-recorded hash");
  }
  return failClosed(
    gate,
    "D9_HASH_MISMATCH",
    "artifact hash does not match the provenance-recorded hash",
    "render-deviation",
  );
}

function checkD10(
  facts: DeliveryArtifactFacts,
  target: TargetPlatformProfile | undefined,
): CheckOutcome {
  const loudness = target?.loudness;
  if (loudness === undefined) {
    const gate: CheckGate = "advisory";
    if (facts.loudnessLufs === null) {
      return notApplicable(gate, "D10_UNMEASURED", "loudness was not measured");
    }
    return passClean(
      gate,
      "D10_ADVISORY",
      `integrated loudness ${facts.loudnessLufs} LUFS recorded (advisory; no target platform profile)`,
    );
  }
  const gate: CheckGate = "fail-closed";
  if (facts.loudnessLufs === null) {
    return notApplicable(gate, "D10_UNMEASURED", "loudness was not measured");
  }
  const delta = Math.abs(facts.loudnessLufs - loudness.targetLufs);
  if (delta > loudness.toleranceLu + EPS) {
    return failClosed(
      gate,
      "D10_LOUDNESS_OUT_OF_RANGE",
      `integrated loudness ${facts.loudnessLufs} LUFS is ${delta} LU from target ${loudness.targetLufs} (tolerance ${loudness.toleranceLu})`,
      "render-deviation",
    );
  }
  return passClean(
    gate,
    "D10_OK",
    `integrated loudness ${facts.loudnessLufs} LUFS within ${loudness.toleranceLu} LU of target ${loudness.targetLufs}`,
  );
}

function checkD11(
  facts: DeliveryArtifactFacts,
  target: TargetPlatformProfile | undefined,
): CheckOutcome {
  const truePeak = target?.truePeak;
  if (truePeak === undefined) {
    return advisoryTruePeak(facts);
  }
  const gate: CheckGate = "fail-closed";
  if (facts.truePeakDbtp === null) {
    return notApplicable(gate, "D11_UNMEASURED", "true peak was not measured");
  }
  if (facts.truePeakDbtp > truePeak.maxDbtp + EPS) {
    return failClosed(
      gate,
      "D11_TRUE_PEAK_EXCEEDED",
      `true peak ${facts.truePeakDbtp} dBTP exceeds target max ${truePeak.maxDbtp} dBTP`,
      "render-deviation",
    );
  }
  return passClean(
    gate,
    "D11_OK",
    `true peak ${facts.truePeakDbtp} dBTP within target max ${truePeak.maxDbtp} dBTP`,
  );
}

/** D11 without a profile target is advisory only. */
function advisoryTruePeak(facts: DeliveryArtifactFacts): CheckOutcome {
  const gate: CheckGate = "advisory";
  if (facts.truePeakDbtp === null) {
    return notApplicable(gate, "D11_UNMEASURED", "true peak was not measured");
  }
  return passClean(
    gate,
    "D11_ADVISORY",
    `true peak ${facts.truePeakDbtp} dBTP recorded (advisory)`,
  );
}

function checkD12(facts: DeliveryArtifactFacts): CheckOutcome {
  // FP51: an unmeasured detector is `n/a`, never "no segment detected". A
  // measured segment is reported even when the other array is unmeasured.
  const silence = facts.silenceSegments;
  const black = facts.blackSegments;
  const segments = (silence?.length ?? 0) + (black?.length ?? 0);
  if (segments > 0) {
    return advisoryFlagged(
      "D12_SEGMENTS_PRESENT",
      `${segments} silence/black segment(s) detected; advisory only (lawful holds/blacks are exemptible downstream in N06-04)`,
    );
  }
  if (silence !== null && black !== null) {
    return passClean("advisory", "D12_OK", "no silence/black segment detected");
  }
  return notApplicable(
    "advisory",
    "D12_UNMEASURED",
    "silence/black segments were not measured by a producer",
  );
}

function checkD13(facts: DeliveryArtifactFacts): CheckOutcome {
  // FP51: `null` means no masking detector measured; an empty array is a
  // measured-empty result and only it may pass.
  if (facts.maskingWarnings === null) {
    return notApplicable(
      "advisory",
      "D13_UNMEASURED",
      "masking/delivery warnings were not measured by a producer",
    );
  }
  if (facts.maskingWarnings.length === 0) {
    return passClean("advisory", "D13_OK", "no masking/delivery warning measured");
  }
  return advisoryFlagged(
    "D13_WARNINGS_PRESENT",
    `${facts.maskingWarnings.length} masking/delivery warning(s) recorded; advisory only (style thresholds recalibrated downstream)`,
  );
}

/** Evaluate every D1-D13 check in id order. Pure and deterministic. */
export function evaluateDeliveryChecks(
  facts: DeliveryArtifactFacts,
  spec: DeliveryExpectedSpec,
  targetPlatformProfile: TargetPlatformProfile | undefined,
): readonly { readonly checkId: DeliveryCheckId; readonly outcome: CheckOutcome }[] {
  return [
    { checkId: "D1", outcome: checkD1(facts, spec) },
    { checkId: "D2", outcome: checkD2(facts, spec) },
    { checkId: "D3", outcome: checkD3(facts, spec) },
    { checkId: "D4", outcome: checkD4(facts, spec) },
    { checkId: "D5", outcome: checkD5(facts, spec) },
    { checkId: "D6", outcome: checkD6(facts, spec) },
    { checkId: "D7", outcome: checkD7(facts, spec) },
    { checkId: "D8", outcome: checkD8(facts) },
    { checkId: "D9", outcome: checkD9(facts, spec) },
    { checkId: "D10", outcome: checkD10(facts, targetPlatformProfile) },
    { checkId: "D11", outcome: checkD11(facts, targetPlatformProfile) },
    { checkId: "D12", outcome: checkD12(facts) },
    { checkId: "D13", outcome: checkD13(facts) },
  ];
}
