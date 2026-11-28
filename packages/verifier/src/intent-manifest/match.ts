// N06-04-intent-manifest-advisory-gating — whitelist matching + gating decisions.
//
// The gate is pure and deterministic. For each advisory measurement result it
// answers one question — "does the Director intent manifest declare this
// measured event to be intentional?" — and, on a hit, annotates the result as
// `exempted` WITHOUT touching the raw evidence (node §6: 记账, not 清除).
//
// It also implements the single controlled escalation of node §6/§10: M9 may be
// promoted from advisory to fail-closed only when the caller explicitly passes
// the anti-PPT flag AND no `holds` declaration covers the measured static
// segment. A declaration always wins over the flag.
//
// Safety: a fail-closed check (D1-D11/M8/M11) is never exemptible. The manifest's
// explicit `exemptChecks` channel naming one is rejected by validation before any
// decision is produced; the per-category table contains no fail-closed id either.
//
// This module is pure: no filesystem/process/network access (I-13 seam).

import {
  EXEMPTIBLE_BY_CATEGORY,
  FAIL_CLOSED_CHECK_IDS,
  STYLISTIC_TAG_EXEMPTIONS,
  type AdvisoryGateCandidate,
  type EffectiveGate,
  type GatingDecision,
  type GatingError,
  type IntentGatingInput,
  type IntentGatingResult,
  type IntentHold,
  type IntentManifest,
} from "./contract.js";
import type { FrameRate, TimeSegment } from "../gates/delivery-container/contract.js";
import { emptyIntentManifest, validateIntentManifest } from "./validate.js";

const FAIL_CLOSED_SET: ReadonlySet<string> = new Set(FAIL_CLOSED_CHECK_IDS);

function framesPerSecond(frameRate: FrameRate): number {
  return frameRate.numerator / frameRate.denominator;
}

function framesWithin(
  frames: readonly number[],
  startFrame: number,
  endFrame: number,
): boolean {
  return frames.some((frame) => frame >= startFrame && frame <= endFrame);
}

/** A hold matches a candidate when a triggering frame or segment falls inside it. */
function holdMatches(
  candidate: AdvisoryGateCandidate,
  hold: IntentHold,
  frameRate: FrameRate,
): boolean {
  if (framesWithin(candidate.frameRefs ?? [], hold.startFrame, hold.endFrame)) {
    return true;
  }
  const segments: readonly TimeSegment[] = candidate.segments ?? [];
  if (segments.length === 0) {
    return false;
  }
  const rate = framesPerSecond(frameRate);
  if (!(rate > 0)) {
    return false;
  }
  return segments.some((segment) => {
    const segmentStartFrame = Math.floor(segment.startSeconds * rate);
    const segmentEndFrame = Math.ceil(segment.endSeconds * rate);
    return hold.startFrame <= segmentEndFrame && segmentStartFrame <= hold.endFrame;
  });
}

function hasFlaggedEvidence(candidate: AdvisoryGateCandidate): boolean {
  return (candidate.frameRefs?.length ?? 0) > 0 || (candidate.segments?.length ?? 0) > 0;
}

interface Matched {
  readonly hit: boolean;
  readonly intentional: boolean;
  readonly labels: readonly string[];
}

/**
 * Match one candidate against the manifest, category by category.
 *
 * Only exemptible checks (advisory, not in the fail-closed subset) are matched;
 * a fail-closed entry is never hit even if a declaration overlaps its evidence.
 */
function matchCandidate(
  entry: { readonly id: string; readonly gate: string },
  candidate: AdvisoryGateCandidate,
  manifest: IntentManifest | null,
  frameRate: FrameRate,
): Matched {
  const labels: string[] = [];
  const exemptible = entry.gate !== "fail-closed" && !FAIL_CLOSED_SET.has(entry.id);
  if (!exemptible || manifest === null) {
    return { hit: false, intentional: false, labels };
  }

  // FP12: a per-check intentional acceptance (reviewer + reason) marks the check
  // `intentional` and wins over the range/stylistic channels.
  const acceptance = manifest.acceptedChecks?.find((item) => item.checkId === entry.id);
  if (acceptance !== undefined) {
    labels.push(`acceptedChecks:${acceptance.checkId} (reviewer=${acceptance.reviewer}; reason=${acceptance.reason})`);
    return { hit: true, intentional: true, labels };
  }

  if (manifest.exemptChecks?.includes(entry.id)) {
    labels.push("exemptChecks");
  }

  if (EXEMPTIBLE_BY_CATEGORY.holds.includes(entry.id)) {
    manifest.holds.forEach((hold, index) => {
      if (holdMatches(candidate, hold, frameRate)) {
        labels.push(`holds[${index}]`);
      }
    });
  }

  if (EXEMPTIBLE_BY_CATEGORY.transitions.includes(entry.id)) {
    const frames = candidate.frameRefs ?? [];
    manifest.transitions.forEach((transition, index) => {
      if (framesWithin(frames, transition.startFrame, transition.endFrame)) {
        labels.push(`transitions[${index}]`);
      }
    });
  }

  if (EXEMPTIBLE_BY_CATEGORY.handoffs.includes(entry.id)) {
    const frames = candidate.frameRefs ?? [];
    manifest.handoffs.forEach((handoff, index) => {
      if (frames.some((frame) => Math.abs(frame - handoff.frame) <= 1)) {
        labels.push(`handoffs[${index}]`);
      }
    });
  }

  if (EXEMPTIBLE_BY_CATEGORY.stylistic.includes(entry.id)) {
    for (const tag of manifest.stylistic) {
      const targets = STYLISTIC_TAG_EXEMPTIONS[tag];
      if (targets !== undefined && targets.includes(entry.id)) {
        labels.push(`stylistic:${tag}`);
      }
    }
  }

  return { hit: labels.length > 0, intentional: false, labels };
}

function decide(
  candidate: AdvisoryGateCandidate,
  manifest: IntentManifest | null,
  frameRate: FrameRate,
  antiPptGate: boolean,
): GatingDecision {
  const entry = candidate.entry;
  const matched = matchCandidate(entry, candidate, manifest, frameRate);

  let effectiveGate: EffectiveGate = entry.gate;
  if (matched.hit) {
    effectiveGate = matched.intentional ? "intentional" : "exempted";
  } else if (
    entry.id === "M9" &&
    antiPptGate &&
    entry.gate === "advisory" &&
    hasFlaggedEvidence(candidate)
  ) {
    // Node §6/§10/§11.3: explicit anti-PPT request + no covering `holds`
    // (no hit) => promote this M9 verdict to fail-closed. Without the flag, or
    // without a measured static segment, M9 stays advisory.
    effectiveGate = "fail-closed";
  }

  return Object.freeze({
    checkId: entry.id,
    originalEntry: entry,
    whitelistHit: matched.hit,
    intentional: matched.intentional,
    effectiveGate,
    matchedIntents: Object.freeze([...matched.labels]),
  });
}

/**
 * Evaluate the intent whitelist gate over advisory measurement results.
 *
 * Returns decisions annotated with `whitelistHit`/`effectiveGate`; the original
 * entries are carried through untouched. If the manifest is invalid OR names a
 * fail-closed check in `exemptChecks`, the whole request is rejected: `valid` is
 * `false`, `decisions` is empty, and `errors` explains why (node §6/§11.4).
 */
export function evaluateIntentGating(input: IntentGatingInput): IntentGatingResult {
  const validation =
    input.manifest === null
      ? { valid: true as const, manifest: emptyIntentManifest(), errors: [] as readonly GatingError[] }
      : validateIntentManifest(input.manifest);

  if (!validation.valid || validation.manifest === null) {
    return {
      valid: false,
      decisions: Object.freeze([]),
      errors: validation.errors,
    };
  }

  const manifest = validation.manifest;
  const antiPptGate = input.antiPptGate === true;
  const decisions = input.advisoryResults.map((candidate) =>
    decide(candidate, manifest, input.frameRate, antiPptGate),
  );

  return {
    valid: true,
    decisions: Object.freeze(decisions),
    errors: Object.freeze([]),
  };
}
