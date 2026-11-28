// FP24-audio-mix-mux-measure — audio measurement rule constants.
//
// Authority: docs/construction/architecture-changes/ACR-FACTORY-FP24-001.md §6
// item 3 ("registered as program measurements with thresholds fixed by rule
// (AI-20)") and node doc FP24-audio-mix-mux-measure.md §6/§9.
//
// These are HUMAN-SET, deterministic rule constants, never model-generated
// (AI-20). They are the measurement-side projections a producer needs to turn a
// raw kinocut reading into a typed fact (for example the clip flag). The
// DECISION thresholds that can block a delivery (D10 loudness, D11 true peak,
// D7 A/V drift) still live in `@motion/verifier` and are supplied by the caller's
// target profile / spec; this module never sets a verifier gate threshold.
//
// Values are chosen to match kinocut's own measured defaults and the EBU R128 /
// streaming-loudness practice the pinned build reports (its `moviepy`/ebur128
// pipeline targets -16 LUFS for online video), and are recorded with their
// rationale in docs/construction/proof/FP24.md.

/** The loudness target the probe measurement is compared against, in LUFS. */
export const AUDIO_LOUDNESS_TARGET_LUFS = -16;

/** The symmetric loudness tolerance window around the target, in LU. */
export const AUDIO_LOUDNESS_TOLERANCE_LU = 2;

/** The true-peak ceiling a compliant master must stay below, in dBTP. */
export const AUDIO_TRUE_PEAK_MAX_DBTP = -1;

/**
 * The peak-level ceiling in dBFS at/above which a bin is considered clipped.
 *
 * A sample or bin peak at 0 dBFS is full scale; a small guard of 0.1 dB below
 * full scale catches inter-sample/rounding excursions without flagging ordinary
 * loud masters (this run measured a maximum bin level of -16.3 dBFS, so the
 * flag is not trivially true).
 */
export const AUDIO_CLIPPING_CEILING_DBFS = -0.1;

/** Every audio rule constant, for a single auditable hand-off to a caller. */
export const AUDIO_RULE_CONSTANTS = Object.freeze({
  loudnessTargetLufs: AUDIO_LOUDNESS_TARGET_LUFS,
  loudnessToleranceLu: AUDIO_LOUDNESS_TOLERANCE_LU,
  truePeakMaxDbtp: AUDIO_TRUE_PEAK_MAX_DBTP,
  clippingCeilingDbfs: AUDIO_CLIPPING_CEILING_DBFS,
} as const);
