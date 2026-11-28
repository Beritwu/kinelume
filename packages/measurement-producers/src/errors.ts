// FP12-measurement-producers — structured producer failures.
//
// Authority: docs/construction/architecture-changes/ACR-FACTORY-FP12-001.md §6
// item 1 ("if a needed decode is impossible through kinocut 1.16.1 PR-599, that
// check stays `unavailable` with an explicit rationale") and node doc
// FP12-measurement-producers.md §6/§10/§11 ("kinocut unreachable ⇒ unavailable,
// not a pass").
//
// A producer NEVER invents a fact and NEVER degrades a measurement failure into
// a pass. Every failure is a structured value a caller maps to the `unavailable`
// coverage status for the affected checks.
import { ExportError } from "@motion/export-ffmpeg";

/** Stable machine-readable producer failure codes. */
export const MEASUREMENT_PRODUCER_ERROR_CODES = [
  "INVALID_REQUEST",
  "ARTIFACT_UNREADABLE",
  "CONTAINER_PROBE_FAILED",
  "FRAME_EXTRACTION_FAILED",
  "FRAME_COUNT_OVER_LIMIT",
  // FP24-audio-mix-mux-measure: the audio fact producer fails closed with a
  // distinct code when a required kinocut audio read cannot be reached.
  "AUDIO_MEASUREMENT_FAILED",
] as const;

/** Compile-time union derived from {@link MEASUREMENT_PRODUCER_ERROR_CODES}. */
export type MeasurementProducerErrorCode = (typeof MEASUREMENT_PRODUCER_ERROR_CODES)[number];

/** A single measurement-producer failure carrying a stable code. */
export class MeasurementProducerError extends Error {
  readonly code: MeasurementProducerErrorCode;
  /** The underlying exporter code (kinocut/`@motion/export-ffmpeg`), when nested. */
  readonly exportCode: string | null;

  constructor(
    code: MeasurementProducerErrorCode,
    message: string,
    options: { readonly cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "MeasurementProducerError";
    this.code = code;
    this.exportCode = options.cause instanceof ExportError ? options.cause.code : null;
  }
}

/** Wrap an unknown thrown value as a structured producer failure. */
export function asProducerError(
  code: MeasurementProducerErrorCode,
  context: string,
  error: unknown,
): MeasurementProducerError {
  if (error instanceof MeasurementProducerError) {
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  return new MeasurementProducerError(code, `${context}: ${message}`, { cause: error });
}
