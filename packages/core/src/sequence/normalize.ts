// FP26-sequence-assembly-transitions — deterministic sequence normalization.
//
// Authority:
//   - ACR-FACTORY-FP26-001 (APPROVED 2026-10-15) §6 item 1 and owner decision (c)
//     ("overlap/gap tolerance is 0": overlaps and gaps are rejected; the ONLY
//     legal overlap is an explicit integer `transitionOut.overlapFrames`).
//   - docs/construction/VM-FACTORY-001/FP26-sequence-assembly-transitions.md
//     §6/§9/§10.
//
// `normalizeSequence` is a PURE, DETERMINISTIC function over already-stored
// Shots. It reads Project truth and returns an ordered list of spans (or a typed
// error); it NEVER writes and performs no data backfill (AI-02: a derived view,
// not a second truth). `Shot.order` is the authoritative order. Normalizing the
// same stored state twice yields the same result by construction.
//
// The strict decisions (tolerance 0, order-authoritative) are performed by the
// exported pure helpers {@link classifyBoundary} and {@link orderShots} so the
// node's counterexamples can be demonstrated by mutating exactly those knobs
// (a) relaxed tolerance and (b) insertion-order source) and observing the
// affected tests fail. Production always uses `gapToleranceFrames: 0`,
// `implicitOverlapFrames: 0`, `orderSource: "order"`.
import type { ProjectStoreConnection } from "@motion/project-store";

import { readProjectEntity } from "../commands/read-model.js";
import type { ShotEntity } from "../commands/types.js";
import { validateTransitionOut, type TransitionOut } from "./boundary.js";

/** Stable error codes emitted by {@link normalizeSequence}. */
export const SEQUENCE_ERROR_CODES = [
  "SEQUENCE_PROJECT_NOT_FOUND",
  "SEQUENCE_EMPTY",
  "SEQUENCE_DUPLICATE_ORDER",
  "SEQUENCE_BAD_ORDER",
  "SEQUENCE_TRANSITION_INVALID",
  "SEQUENCE_UNKNOWN_TRANSITION_KIND",
  "SEQUENCE_NON_INTEGER_OVERLAP",
  "SEQUENCE_NEGATIVE_OVERLAP",
  "SEQUENCE_OVERLAP_TOO_LARGE",
  "SEQUENCE_MISSING_TARGET",
  "SEQUENCE_SELF_TRANSITION",
  "SEQUENCE_CIRCULAR",
  "SEQUENCE_TRANSITION_NOT_SUCCESSOR",
  "SEQUENCE_OVERLAP_NOT_DECLARED",
  "SEQUENCE_OVERLAP_MISMATCH",
  "SEQUENCE_GAP",
] as const;

/** One member of {@link SEQUENCE_ERROR_CODES}. */
export type SequenceErrorCode = (typeof SEQUENCE_ERROR_CODES)[number];

/** One normalized shot span in the assembled delivery. */
export interface SequenceSpan {
  readonly shotId: string;
  readonly order: number;
  /** The Shot's authoritative frame span (from Project truth, unchanged). */
  readonly startFrame: number;
  readonly durationInFrames: number;
  readonly endFrame: number;
  /** The declared boundary transition, or `null`. */
  readonly transitionOut: TransitionOut | null;
  /** Frames shared with the successor (0 unless a transition declares one). */
  readonly overlapWithNextFrames: number;
  /** First frame of this span inside the assembled delivery. */
  readonly deliveryStartFrame: number;
  /** Frames this span contributes to the delivery (its own minus its overlap). */
  readonly deliveryFrameCount: number;
}

/** The normalized, deterministic sequence of a project. */
export interface NormalizedSequence {
  readonly projectId: string;
  readonly fps: number;
  /** Total delivery frames: `sum(durations) - sum(declared overlaps)`. */
  readonly totalFrames: number;
  readonly spans: readonly SequenceSpan[];
}

/** A successful normalization. */
export interface NormalizeSequenceOk {
  readonly ok: true;
  readonly sequence: NormalizedSequence;
}

/** A typed normalization refusal. */
export interface NormalizeSequenceError {
  readonly ok: false;
  readonly code: SequenceErrorCode;
  readonly message: string;
}

/** The discriminated result of {@link normalizeSequence}. */
export type NormalizeSequenceResult = NormalizeSequenceOk | NormalizeSequenceError;

/**
 * Normalization knobs. Production NEVER overrides them; the defaults are the
 * frozen strict rule (tolerance 0, `order` authoritative). They exist only so
 * the node's counterexamples can be demonstrated against the real helpers.
 */
export interface NormalizeSequenceOptions {
  /** Extra frames of overlap tolerated without a declared `transitionOut`. */
  readonly implicitOverlapFrames?: number;
  /** Extra frames of gap tolerated. */
  readonly gapToleranceFrames?: number;
  /** Order source: the authoritative `order` field (production) or `insertion`. */
  readonly orderSource?: "order" | "insertion";
}

/** Resolves the strict production defaults. */
function withDefaults(options: NormalizeSequenceOptions): Required<NormalizeSequenceOptions> {
  return {
    implicitOverlapFrames: options.implicitOverlapFrames ?? 0,
    gapToleranceFrames: options.gapToleranceFrames ?? 0,
    orderSource: options.orderSource ?? "order",
  };
}

/**
 * Orders Shots by the authoritative `order` field (production) or by their
 * insertion (`rowid`) order. `readShotsForProject` returns rows ordered by
 * `order_index ASC, rowid ASC`, so the input array preserves the tiebreak; the
 * `insertion` source deliberately keeps that array order as-is.
 */
export function orderShots(
  shots: readonly ShotEntity[],
  orderSource: "order" | "insertion",
): ShotEntity[] {
  if (orderSource === "insertion") {
    return [...shots];
  }
  return [...shots].sort((a, b) => a.order - b.order);
}

/** The verdict of comparing one adjacent boundary against the declared rule. */
export type BoundaryClassification =
  | { readonly ok: true; readonly overlapFrames: number }
  | { readonly ok: false; readonly code: SequenceErrorCode; readonly message: string };

/**
 * Classify one adjacent boundary `A -> B`.
 *
 * `declaredOverlap` is `A.transitionOut?.overlapFrames` (or `null`). The strict
 * rule (tolerance 0): the exact frame arithmetic must hold, with the declared
 * overlap the ONLY legal overlap. `implicitOverlapFrames` / `gapToleranceFrames`
 * are the counterexample knobs and are 0 in production.
 */
export function classifyBoundary(input: {
  readonly prevShotId: string;
  readonly nextShotId: string;
  readonly prevStart: number;
  readonly prevDuration: number;
  readonly nextStart: number;
  readonly declaredOverlap: number | null;
  readonly implicitOverlapFrames: number;
  readonly gapToleranceFrames: number;
}): BoundaryClassification {
  const expectedNoOverlap = input.prevStart + input.prevDuration;
  const gap = input.nextStart - expectedNoOverlap;
  if (gap > input.gapToleranceFrames) {
    return {
      ok: false,
      code: "SEQUENCE_GAP",
      message:
        `gap of ${gap} frame(s) between ${input.prevShotId} and ${input.nextShotId} exceeds the ` +
        `gap tolerance of ${input.gapToleranceFrames} (only 0 is allowed in production).`,
    };
  }
  if (input.declaredOverlap === null) {
    // No declared transition: the only legal overlap is `implicitOverlapFrames`
    // (0 in production). Any real overlap is rejected, never resolved silently.
    if (gap < -input.implicitOverlapFrames) {
      return {
        ok: false,
        code: "SEQUENCE_OVERLAP_NOT_DECLARED",
        message:
          `${input.prevShotId} and ${input.nextShotId} overlap by ${-gap} frame(s) with no declared ` +
          `transitionOut; an implicit overlap is rejected (tolerance 0).`,
      };
    }
    return { ok: true, overlapFrames: 0 };
  }
  if (gap !== -input.declaredOverlap) {
    return {
      ok: false,
      code: "SEQUENCE_OVERLAP_MISMATCH",
      message:
        `${input.prevShotId}.transitionOut declares overlapFrames=${input.declaredOverlap} but the ` +
        `frame arithmetic gives overlap ${-gap} between ${input.prevShotId} and ${input.nextShotId}.`,
    };
  }
  return { ok: true, overlapFrames: input.declaredOverlap };
}

/**
 * Normalize the stored Shots of `projectId` into a deterministic ordered
 * sequence, or return a typed error. Pure: it never writes (no data backfill).
 */
export function normalizeSequence(
  connection: ProjectStoreConnection,
  projectId: string,
  options: NormalizeSequenceOptions = {},
): NormalizeSequenceResult {
  const opts = withDefaults(options);

  const project = readProjectEntity(connection, projectId);
  if (project === null) {
    return {
      ok: false,
      code: "SEQUENCE_PROJECT_NOT_FOUND",
      message: `Project ${JSON.stringify(projectId)} does not exist.`,
    };
  }
  if (project.shots.length === 0) {
    return {
      ok: false,
      code: "SEQUENCE_EMPTY",
      message: `Project ${JSON.stringify(projectId)} has no shots to assemble.`,
    };
  }

  // `order` is authoritative. Duplicate or negative orders make the sequence
  // undecidable and are rejected rather than tie-broken silently.
  const seenOrders = new Set<number>();
  for (const shot of project.shots) {
    if (!Number.isInteger(shot.order) || shot.order < 0) {
      return {
        ok: false,
        code: "SEQUENCE_BAD_ORDER",
        message: `Shot ${JSON.stringify(shot.id)} has a non-integer or negative order ${JSON.stringify(shot.order)}.`,
      };
    }
    if (seenOrders.has(shot.order)) {
      return {
        ok: false,
        code: "SEQUENCE_DUPLICATE_ORDER",
        message: `Two shots share order ${shot.order}; the sequence order is not unique.`,
      };
    }
    seenOrders.add(shot.order);
  }

  const ordered = orderShots(project.shots, opts.orderSource);
  const byId = new Map(ordered.map((shot) => [shot.id, shot]));

  // Validate every declared boundary's SHAPE first (kind closed set, integer
  // overlap), then its relations (target exists, no self, no cycle, successor).
  const transitions = new Map<string, TransitionOut>();
  for (const shot of ordered) {
    const raw = (shot as { transitionOut?: unknown }).transitionOut;
    if (raw === undefined) {
      continue;
    }
    const validated = validateTransitionOut(raw);
    if (!validated.ok) {
      return { ok: false, code: validated.code as SequenceErrorCode, message: validated.message };
    }
    const t = validated.value;
    if (t.toShotId === shot.id) {
      return {
        ok: false,
        code: "SEQUENCE_SELF_TRANSITION",
        message: `Shot ${JSON.stringify(shot.id)} declares a transition to itself.`,
      };
    }
    if (!byId.has(t.toShotId)) {
      return {
        ok: false,
        code: "SEQUENCE_MISSING_TARGET",
        message: `Shot ${JSON.stringify(shot.id)} declares a transition to missing shot ${JSON.stringify(t.toShotId)}.`,
      };
    }
    if (t.overlapFrames > shot.time.durationInFrames) {
      return {
        ok: false,
        code: "SEQUENCE_OVERLAP_TOO_LARGE",
        message: `Shot ${JSON.stringify(shot.id)} declares overlapFrames=${t.overlapFrames} larger than its duration ${shot.time.durationInFrames}.`,
      };
    }
    transitions.set(shot.id, t);
  }

  // Circular-transition detection over the declared from -> to graph. A cycle of
  // length >= 2 is rejected (a hand-crafted A -> B -> A is caught here even
  // before the successor/adjacency rule below).
  for (const start of ordered) {
    const path = new Set<string>([start.id]);
    let cursor = transitions.get(start.id)?.toShotId;
    while (cursor !== undefined) {
      if (path.has(cursor)) {
        return {
          ok: false,
          code: "SEQUENCE_CIRCULAR",
          message: `Circular transition detected starting at ${JSON.stringify(start.id)} (revisited ${JSON.stringify(cursor)}).`,
        };
      }
      path.add(cursor);
      cursor = transitions.get(cursor)?.toShotId;
    }
  }

  // A boundary may only hand off to the immediately following shot in `order`;
  // any other target is not a contiguous boundary of this sequence.
  for (let i = 0; i < ordered.length - 1; i += 1) {
    const shot = ordered[i] as ShotEntity;
    const next = ordered[i + 1] as ShotEntity;
    const t = transitions.get(shot.id);
    if (t !== undefined && t.toShotId !== next.id) {
      return {
        ok: false,
        code: "SEQUENCE_TRANSITION_NOT_SUCCESSOR",
        message: `Shot ${JSON.stringify(shot.id)}.transitionOut targets ${JSON.stringify(t.toShotId)} but its successor in order is ${JSON.stringify(next.id)}.`,
      };
    }
  }
  const last = ordered[ordered.length - 1] as ShotEntity;
  if (transitions.has(last.id)) {
    return {
      ok: false,
      code: "SEQUENCE_MISSING_TARGET",
      message: `The last shot ${JSON.stringify(last.id)} declares a transitionOut but has no successor.`,
    };
  }

  // Frame arithmetic, span by span. Tolerance 0: the declared overlap must equal
  // the actual overlap exactly, and no other overlap or gap is allowed.
  const spans: SequenceSpan[] = [];
  let totalFrames = 0;
  for (let i = 0; i < ordered.length; i += 1) {
    const shot = ordered[i] as ShotEntity;
    const t = transitions.get(shot.id) ?? null;
    let overlapWithNextFrames = 0;
    if (i < ordered.length - 1) {
      const next = ordered[i + 1] as ShotEntity;
      const classification = classifyBoundary({
        prevShotId: shot.id,
        nextShotId: next.id,
        prevStart: shot.time.startFrame,
        prevDuration: shot.time.durationInFrames,
        nextStart: next.time.startFrame,
        declaredOverlap: t === null ? null : t.overlapFrames,
        implicitOverlapFrames: opts.implicitOverlapFrames,
        gapToleranceFrames: opts.gapToleranceFrames,
      });
      if (!classification.ok) {
        return { ok: false, code: classification.code, message: classification.message };
      }
      overlapWithNextFrames = classification.overlapFrames;
    }
    // A shot must still contribute at least one exclusive frame after both the
    // overlap it inherits and the overlap it hands off (else the assembled
    // delivery would double-count frames).
    const incomingOverlap = i === 0 ? 0 : (spans[i - 1] as SequenceSpan).overlapWithNextFrames;
    if (incomingOverlap + overlapWithNextFrames >= shot.time.durationInFrames) {
      return {
        ok: false,
        code: "SEQUENCE_OVERLAP_TOO_LARGE",
        message:
          `Shot ${JSON.stringify(shot.id)} has incoming overlap ${incomingOverlap} + outgoing overlap ` +
          `${overlapWithNextFrames} >= its duration ${shot.time.durationInFrames}; no exclusive frame remains.`,
      };
    }
    const deliveryFrameCount = shot.time.durationInFrames - overlapWithNextFrames;
    spans.push({
      shotId: shot.id,
      order: shot.order,
      startFrame: shot.time.startFrame,
      durationInFrames: shot.time.durationInFrames,
      endFrame: shot.time.startFrame + shot.time.durationInFrames,
      transitionOut: t,
      overlapWithNextFrames,
      deliveryStartFrame: totalFrames,
      deliveryFrameCount,
    });
    totalFrames += deliveryFrameCount;
  }

  return {
    ok: true,
    sequence: { projectId, fps: project.composition.fps, totalFrames, spans },
  };
}
