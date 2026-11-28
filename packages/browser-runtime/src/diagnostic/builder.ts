// Construction helper for the Diagnostic Envelope contract (N04-04, node §6.2).
//
// Reduces adapter boilerplate and guarantees the required fields are neither
// omitted (TypeScript) nor malformed (runtime check). It intentionally does NOT
// map any native renderer signal: adapter-to-envelope mapping belongs to
// N04-05/N04-06 (Canvas) and N05-02 (Remotion).
import type { DiagnosticEnvelope } from "./contract.js";
import { isValidDiagnosticEnvelope } from "./validation.js";

/**
 * Input accepted by {@link createDiagnostic}.
 *
 * Equal in shape to {@link DiagnosticEnvelope}: `phase`, `severity`, `code` and
 * `message` are required by the type, the remaining fields are optional. It is
 * named separately so callers (adapters) depend on a builder input type that
 * can evolve independently of the envelope's nominal interface.
 */
export type DiagnosticInput = DiagnosticEnvelope;

/**
 * Construct a {@link DiagnosticEnvelope}, preserving optional fields verbatim.
 *
 * @param input - Required `phase`/`severity`/`code`/`message` plus any optional
 *   fields; TypeScript enforces the required ones at compile time.
 * @returns A fresh envelope. `source` and `rendererSpecific` are shallow-copied
 *   so the returned envelope does not alias the caller's nested objects.
 * @throws TypeError when the runtime shape is invalid (e.g. an `as`-cast caller
 *   omitted `message` or passed a non-enum `phase`).
 *
 * @remarks
 * The optional `rendererSpecific` payload is carried through unchanged on
 * serialization; this builder never introspects or prunes it (node §6.4).
 */
export function createDiagnostic(input: DiagnosticInput): DiagnosticEnvelope {
  const envelope: DiagnosticEnvelope = {
    phase: input.phase,
    severity: input.severity,
    code: input.code,
    message: input.message,
    ...(input.source !== undefined ? { source: { ...input.source } } : {}),
    ...(input.frame !== undefined ? { frame: input.frame } : {}),
    ...(input.stack !== undefined ? { stack: input.stack } : {}),
    ...(input.rendererSpecific !== undefined
      ? { rendererSpecific: { ...input.rendererSpecific } }
      : {}),
  };

  if (!isValidDiagnosticEnvelope(envelope)) {
    throw new TypeError(
      "createDiagnostic: input does not form a valid DiagnosticEnvelope",
    );
  }

  return envelope;
}
