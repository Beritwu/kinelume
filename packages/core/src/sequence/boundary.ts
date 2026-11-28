// FP26-sequence-assembly-transitions — the Shot boundary contract.
//
// Authority:
//   - ACR-FACTORY-FP26-001 (APPROVED 2026-10-15) §6 item 3 and the owner
//     decisions (a)/(b)/(c) recorded in its approval block.
//   - docs/construction/VM-FACTORY-001/FP26-sequence-assembly-transitions.md §9.
//
// A cross-shot transition is a field on the OUTGOING Shot's boundary,
// `transitionOut {toShotId, kind, overlapFrames}`. It is deliberately NOT an
// independent entity (owner decision (a): the frozen 8-entity set is unchanged)
// and it deliberately does NOT reuse the in-shot `transition` capability
// vocabulary (owner decision (b): the in-shot capability keeps its current
// meaning and `transitionOut` kinds are NEW names — see {@link TRANSITION_OUT_KINDS}).
//
// `overlapFrames` is the ONLY legal overlap in a sequence (owner decision (c)):
// it must be an integer; every other overlap and every gap is rejected by
// `normalizeSequence` (see ./normalize.js).

/** The closed set of `transitionOut` kinds.
 *
 * These are NEW names, distinct from the in-shot `transition` capability's
 * `["fade","slide","wipe","dissolve"]` vocabulary (owner decision (b)); nothing
 * is repurposed. Each kind is realised by the frame-pure transition component in
 * ./transition-component.js.
 */
export const TRANSITION_OUT_KINDS = ["crossfade", "push-left", "whip-pan"] as const;

/** One member of {@link TRANSITION_OUT_KINDS}. */
export type TransitionOutKind = (typeof TRANSITION_OUT_KINDS)[number];

/**
 * A cross-shot transition declared on the boundary that leaves a Shot.
 *
 * `toShotId` names the successor Shot the boundary hands off to; `overlapFrames`
 * is the number of frames the two Shots share (an integer >= 1) and is the only
 * legal overlap in a normalized sequence.
 */
export interface TransitionOut {
  readonly toShotId: string;
  readonly kind: TransitionOutKind;
  readonly overlapFrames: number;
}

/** A structural validation verdict for one `transitionOut` value. */
export type TransitionOutValidation =
  | { readonly ok: true; readonly value: TransitionOut }
  | { readonly ok: false; readonly code: string; readonly message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Structurally validate and normalise one `transitionOut` boundary value read
 * from storage. Only the shape is checked here; target existence, adjacency,
 * cycles and the sequence-wide overlap/gap rule belong to `normalizeSequence`.
 */
export function validateTransitionOut(value: unknown): TransitionOutValidation {
  if (!isRecord(value)) {
    return { ok: false, code: "SEQUENCE_TRANSITION_INVALID", message: "transitionOut must be an object." };
  }
  const toShotId = value["toShotId"];
  if (typeof toShotId !== "string" || toShotId.length === 0) {
    return {
      ok: false,
      code: "SEQUENCE_TRANSITION_INVALID",
      message: "transitionOut.toShotId must be a non-empty string.",
    };
  }
  const kind = value["kind"];
  if (typeof kind !== "string" || !(TRANSITION_OUT_KINDS as readonly string[]).includes(kind)) {
    return {
      ok: false,
      code: "SEQUENCE_UNKNOWN_TRANSITION_KIND",
      message: `transitionOut.kind must be one of ${TRANSITION_OUT_KINDS.join(", ")}; got ${JSON.stringify(kind)}.`,
    };
  }
  const overlapFrames = value["overlapFrames"];
  if (typeof overlapFrames !== "number" || !Number.isInteger(overlapFrames)) {
    return {
      ok: false,
      code: "SEQUENCE_NON_INTEGER_OVERLAP",
      message: `transitionOut.overlapFrames must be an integer; got ${JSON.stringify(overlapFrames)}.`,
    };
  }
  if (overlapFrames < 1) {
    return {
      ok: false,
      code: "SEQUENCE_NEGATIVE_OVERLAP",
      message: `transitionOut.overlapFrames must be >= 1; got ${overlapFrames}.`,
    };
  }
  return { ok: true, value: { toShotId, kind: kind as TransitionOutKind, overlapFrames } };
}
