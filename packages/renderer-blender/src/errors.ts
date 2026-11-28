// M3-01 Blender Cycles Renderer — structured errors.
//
// Every failure carries a stable machine-readable code and, where the failure
// originates at a renderable phase, an N04-04 DiagnosticEnvelope so consumers
// never have to parse the message string.

import { createDiagnostic, type DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";

/** Stable error codes emitted by the Blender renderer. */
export const BLENDER_ERROR_CODES = [
  "BLENDER_BINARY_NOT_FOUND",
  "BLENDER_INVALID_INPUT",
  "BLENDER_INVALID_CAMERA",
  "BLENDER_OUTPUT_PATH_REJECTED",
  "BLENDER_PROCESS_FAILED",
  "BLENDER_TIMEOUT",
  "BLENDER_CAPTURE_FAILED",
] as const;

/** Union of the stable Blender error codes. */
export type BlenderErrorCode = (typeof BLENDER_ERROR_CODES)[number];

/** Structured error raised anywhere in the Blender render pipeline. */
export class BlenderRendererError extends Error {
  readonly code: BlenderErrorCode;
  readonly diagnostic: DiagnosticEnvelope;

  constructor(
    code: BlenderErrorCode,
    message: string,
    options: { readonly cause?: unknown; readonly frame?: number } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "BlenderRendererError";
    this.code = code;
    // N04-04 only accepts a non-negative integer frame; a caller reporting an
    // out-of-range negative frame still gets its stable code, just no envelope
    // frame index.
    const diagnosticFrame =
      options.frame !== undefined && Number.isInteger(options.frame) && options.frame >= 0
        ? options.frame
        : undefined;
    this.diagnostic = createDiagnostic({
      phase: phaseForCode(code),
      severity: "error",
      code,
      message,
      ...(diagnosticFrame === undefined ? {} : { frame: diagnosticFrame }),
    });
  }
}

/** Map a stable code to the N04-04 phase it belongs to. */
function phaseForCode(
  code: BlenderErrorCode,
): "compile" | "asset" | "load" | "seek" | "capture" | "encode" {
  switch (code) {
    case "BLENDER_INVALID_INPUT":
    case "BLENDER_INVALID_CAMERA":
    case "BLENDER_BINARY_NOT_FOUND":
      return "compile";
    case "BLENDER_OUTPUT_PATH_REJECTED":
    case "BLENDER_PROCESS_FAILED":
    case "BLENDER_TIMEOUT":
    case "BLENDER_CAPTURE_FAILED":
      return "capture";
    default:
      return "capture";
  }
}
