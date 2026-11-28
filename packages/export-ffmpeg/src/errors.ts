// N05-04 FFmpeg On-Demand Export — structured errors.
//
// Every failure the client can surface carries a stable machine code and, where
// meaningful, a unified DiagnosticEnvelope (N04-04 shape) so the Verifier (N06)
// and N05-05 consume one diagnostic form rather than ad-hoc error strings.
import type { DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";

/** Stable machine-readable export failure codes. */
export const EXPORT_ERROR_CODES = [
  "INVALID_REQUEST",
  "PATH_REJECTED",
  "KINOCUT_TIMEOUT",
  "KINOCUT_OUTPUT_LIMIT",
  "KINOCUT_FAILED",
  "KINOCUT_MALFORMED_OUTPUT",
  "OUTPUT_UNREADABLE",
  "OUTPUT_EMPTY",
  "OUTPUT_INVALID",
  // FP05 artifact probe (ACR-FACTORY-FP05-001 / FIX-01): distinct fail-closed
  // codes so a caller can tell the version/capability gate from an unavailable
  // binary from unmeasurable facts. All are structured failures carrying no
  // fabricated facts.
  "KINOCUT_BUILD_UNSUPPORTED",
  "PROBE_UNAVAILABLE",
  "PROBE_FAILED",
  "PROBE_FRAME_COUNT_UNMEASURED",
  // FP13-inspection-evidence-artifacts (ACR-FACTORY-FP13-001 §6): frame
  // extraction and evidence generation fail closed with distinct codes.
  "FRAME_INDEX_OUT_OF_RANGE",
  "FRAME_EXTRACTION_FAILED",
  "EVIDENCE_DECODE_FAILED",
  "EVIDENCE_OUTPUT_LIMIT",
  // FP24-audio-mix-mux-measure (ACR-FACTORY-FP24-001 §6 items 2 and 4): the
  // typed mix+mux path fails closed when audio was declared but the produced
  // output carries no audio stream, and when an audio measurement cannot be
  // reached through kinocut.
  "AUDIO_STREAM_MISSING",
  "AUDIO_INPUT_MISSING",
  "AUDIO_MEASUREMENT_FAILED",
  // FP04-FIX-01 (ACR-FACTORY-FP04-FIX-01-R2 §6 item 4): v1 image-sequence
  // export supports integer rates in [1, 60] only. A non-integer or
  // out-of-range rate is a structured refusal before any encode.
  "IMAGE_SEQUENCE_FPS_UNSUPPORTED",
] as const;

/** Compile-time union derived from {@link EXPORT_ERROR_CODES}. */
export type ExportErrorCode = (typeof EXPORT_ERROR_CODES)[number];

/** Options accepted by {@link ExportError}. */
export interface ExportErrorOptions {
  readonly cause?: unknown;
  /** Unified diagnostic envelope, when the failure maps to one. */
  readonly diagnostic?: DiagnosticEnvelope;
}

/**
 * The single error type thrown by this package.
 *
 * Keeping one error class with a `code` discriminant means callers never have
 * to introspect message text, and never mistake a path-policy rejection for a
 * kinocut failure or vice versa.
 */
export class ExportError extends Error {
  readonly code: ExportErrorCode;
  readonly diagnostic: DiagnosticEnvelope | null;

  constructor(code: ExportErrorCode, message: string, options: ExportErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ExportError";
    this.code = code;
    this.diagnostic = options.diagnostic ?? null;
  }
}
