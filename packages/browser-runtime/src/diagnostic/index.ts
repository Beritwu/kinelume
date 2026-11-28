/**
 * N04-04 Diagnostic Envelope — public `@motion/browser-runtime/diagnostic` entry.
 *
 * Adapters (N04-05/06 Canvas, N05-02 Remotion) import the envelope type and
 * `createDiagnostic` from here to report render-time errors/warnings in one
 * unified shape; the Verifier (N06) consumes the same shape. Consuming code
 * must not read `rendererSpecific` for decisions (node §6.4 / §9).
 */
export type {
  DiagnosticEnvelope,
  DiagnosticPhase,
  DiagnosticSeverity,
  DiagnosticSource,
} from "./contract.js";
export { createDiagnostic } from "./builder.js";
export type { DiagnosticInput } from "./builder.js";
export { isValidDiagnosticEnvelope } from "./validation.js";
