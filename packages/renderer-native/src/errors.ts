// M1-01 Native Chrome CDP Renderer — structured errors.
//
// Every failure carries a stable machine-readable code and, where the failure
// originated at a renderable phase, an N04-04 DiagnosticEnvelope so consumers
// never have to parse the message string.

import { createDiagnostic, type DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";

/** Stable error codes emitted by the native renderer. */
export const NATIVE_ERROR_CODES = [
  "NATIVE_CHROME_NOT_FOUND",
  "NATIVE_CHROME_LAUNCH_FAILED",
  "NATIVE_CDP_PROTOCOL_ERROR",
  "NATIVE_CDP_TIMEOUT",
  "NATIVE_INVALID_CONFIG",
  "NATIVE_FRAME_OUT_OF_RANGE",
  "NATIVE_RANGE_TOO_LARGE",
  "NATIVE_DOCUMENT_REQUIRED",
  "NATIVE_DOCUMENT_KIND_MISMATCH",
  "NATIVE_BUNDLE_FAILED",
  "NATIVE_READINESS_FAILED",
  "NATIVE_CAPTURE_FAILED",
  "NATIVE_DIMENSION_MISMATCH",
  "NATIVE_OUTPUT_PATH_REJECTED",
  "NATIVE_TEMP_FAILED",
  "NATIVE_DISK_HEADROOM",
] as const;

/** Union of the stable native error codes. */
export type NativeErrorCode = (typeof NATIVE_ERROR_CODES)[number];

/** Structured error raised anywhere in the native render pipeline. */
export class NativeRendererError extends Error {
  readonly code: NativeErrorCode;
  readonly diagnostic: DiagnosticEnvelope;

  constructor(
    code: NativeErrorCode,
    message: string,
    options: { readonly cause?: unknown; readonly frame?: number } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "NativeRendererError";
    this.code = code;
    this.diagnostic = createDiagnostic({
      phase: phaseForCode(code),
      severity: "error",
      code,
      message,
      ...(options.frame === undefined ? {} : { frame: options.frame }),
    });
  }
}

/** Map a stable code to the N04-04 phase it belongs to. */
function phaseForCode(
  code: NativeErrorCode,
): "compile" | "asset" | "load" | "seek" | "capture" | "encode" {
  switch (code) {
    case "NATIVE_BUNDLE_FAILED":
    case "NATIVE_INVALID_CONFIG":
    case "NATIVE_DOCUMENT_REQUIRED":
    case "NATIVE_DOCUMENT_KIND_MISMATCH":
      return "compile";
    case "NATIVE_READINESS_FAILED":
      return "load";
    case "NATIVE_FRAME_OUT_OF_RANGE":
    case "NATIVE_RANGE_TOO_LARGE":
      return "seek";
    case "NATIVE_DISK_HEADROOM":
    case "NATIVE_TEMP_FAILED":
    case "NATIVE_OUTPUT_PATH_REJECTED":
      return "capture";
    default:
      return "capture";
  }
}
