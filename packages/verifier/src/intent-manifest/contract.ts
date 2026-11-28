// N06-04-intent-manifest-advisory-gating — Director intent manifest contracts.
//
// Sources of truth:
//   - docs/construction/ARCHITECTURE.md §2.4 AI-14 (check-registry entry) and
//     AI-15 (gate-strength discipline: only unambiguous spec violations and the
//     photosensitivity safety red line default to fail-closed; everything else is
//     advisory + intent whitelist).
//   - docs/research/motion-mcp-arch-review/13-verifier-evaluation.md §3.1 (D12
//     legitimate black/silence must be exemptible by a Director intent manifest),
//     §3.2 mitigation 1 (the exact manifest field names `holds`/`transitions`/
//     `handoffs`/`stylistic`), §5.2 (M9 = default advisory + intent whitelist,
//     fail-closed only when explicitly requested) and §9 (M9 needs an intent
//     whitelist data source before it may ever be fail-closed).
//   - Node doc docs/construction/N06-verification/N06-04-intent-manifest-advisory-gating.md
//     §6/§9/§10/§11.
//
// This module is pure data/type declarations plus the whitelist decision logic.
// It reads N06-01/N06-02/N06-03 result contracts but is read-only over them: it
// never mutates a measured `CheckRegistryEntry`, never re-measures, and performs
// no filesystem/process/network access (I-13 seam, the N06-02/N06-03 convention).
//
// The manifest is consumed here, not stored here: per node §8 no Verifier-local
// intent database is created. The declaration is carried by the N02 B′ IR
// Shot/Project layer; this package only defines the consumer-side read contract.

import type { CheckRegistryEntry } from "../registry/index.js";
import type {
  FrameRate,
  TimeSegment,
} from "../gates/delivery-container/contract.js";
import { DELIVERY_CHECK_IDS } from "../gates/delivery-container/contract.js";
import { MOTION_SAFETY_CHECK_IDS } from "../gates/motion-safety/contract.js";
import { MOTION_MEASUREMENT_CHECK_IDS } from "../measurement/motion/contract.js";
import { PERCEPTUAL_MEASUREMENT_CHECK_IDS } from "../measurement/perceptual/contract.js";

// ---------------------------------------------------------------------------
// IntentManifest (node §9) — the consumer-side read contract.
// ---------------------------------------------------------------------------

/** A deliberate hold / pause interval, exempting M9/D12 (node §6/§9). */
export interface IntentHold {
  /** First frame of the intentional hold (inclusive), 0-based. */
  readonly startFrame: number;
  /** Last frame of the intentional hold (inclusive), 0-based. */
  readonly endFrame: number;
  /** Optional human rationale; never used by the matching algorithm. */
  readonly reason?: string;
}

/** A deliberate hard cut / glitch transition, exempting M1/M2/M4/M5 (node §6/§9). */
export interface IntentTransition {
  readonly startFrame: number;
  readonly endFrame: number;
  /** Transition family label (e.g. `hard-cut`, `glitch`); advisory metadata. */
  readonly kind: string;
}

/** A declared shot hand-off point, checked by M6 (node §6/§9). */
export interface IntentHandoff {
  readonly frame: number;
  readonly fromShot: string;
  readonly toShot: string;
}

/**
 * One per-check intentional-acceptance entry (FP12, ACR-FACTORY-FP12-001 §6
 * item 2 / node §6 item 2).
 *
 * Where `exemptChecks` records only the check id, this entry records WHO accepted
 * the exception and WHY, so the gate can report `effectiveGate="intentional"`
 * instead of a silent pass. Naming a fail-closed check is rejected rather than
 * silently ignored (the same rule as `exemptChecks`).
 */
export interface IntentAcceptedCheck {
  /** A known advisory check id (never D1-D11/M8/M11). */
  readonly checkId: string;
  /** Reviewer identity (host/operator-supplied; never model-supplied). */
  readonly reviewer: string;
  /** Human rationale for accepting the exception. */
  readonly reason: string;
}

/**
 * Director intent manifest (node §9).
 *
 * `exemptChecks` is the explicit per-check exemption channel required by node
 * §6/§11.4 so a caller can attempt to exempt a specific check id; naming a
 * fail-closed check is rejected rather than silently ignored.
 */
export interface IntentManifest {
  /** Deliberate holds; exempt M9/D12 when a measured event falls inside. */
  readonly holds: readonly IntentHold[];
  /** Deliberate transitions; exempt M1/M2/M4/M5 when a measured frame falls inside. */
  readonly transitions: readonly IntentTransition[];
  /** Deliberate shot hand-offs; used to check M6. */
  readonly handoffs: readonly IntentHandoff[];
  /** Whole-shot/project style tags (e.g. `glitch`, `stop-motion`). */
  readonly stylistic: readonly string[];
  /**
   * Explicit check-id exemption requests. Each must name a known advisory check
   * (never D1-D11/M8/M11); otherwise the whole request is rejected (§6/§11.4).
   */
  readonly exemptChecks?: readonly string[];
  /**
   * Per-check intentional acceptances carrying reviewer + reason (FP12). An
   * entry here annotates the check as `intentional` for the exact Shot revision
   * the manifest is stored against; it is never inherited by another revision.
   */
  readonly acceptedChecks?: readonly IntentAcceptedCheck[];
}

// ---------------------------------------------------------------------------
// Exemption vocabulary.
// ---------------------------------------------------------------------------

/**
 * Which check ids each manifest category may exempt (node §6).
 *
 * Frozen as a table so the mapping is auditable and a reviewer can confirm no
 * fail-closed id appears on any right-hand side. `handoffs` targets M6 only
 * (node §6: M6 is cross-checked against declared hand-offs).
 */
export const EXEMPTIBLE_BY_CATEGORY = Object.freeze({
  holds: Object.freeze(["M9", "D12"]) as readonly string[],
  transitions: Object.freeze(["M1", "M2", "M4", "M5"]) as readonly string[],
  handoffs: Object.freeze(["M6"]) as readonly string[],
  stylistic: Object.freeze(["M2", "M4", "M10"]) as readonly string[],
});

/**
 * Recognized `stylistic` tags and the checks each globally exempts.
 *
 * A tag not present here exempts nothing (node §6/§8: no auto-exemption for an
 * unrecognized declaration). The union covers the node's named targets
 * M2/M4/M10 (`glitch`/`stop-motion` for stop-frame styles, `film-grain`/
 * `handheld` for temporal jitter); `glitch` additionally covers M5, consistent
 * with `13` §3.2 (M5 TELEPORT: "glitch/故障美学").
 */
export const STYLISTIC_TAG_EXEMPTIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  glitch: Object.freeze(["M2", "M4", "M5"]),
  "stop-motion": Object.freeze(["M2", "M4"]),
  "film-grain": Object.freeze(["M10"]),
  handheld: Object.freeze(["M10"]),
});

/**
 * The N06-02 fail-closed subset that no manifest may ever exempt (node §4/§6/§8;
 * AI-15). D1-D11 are the unambiguous delivery spec checks; M8/M11 are the
 * motion-safety line (M11 is the photosensitivity red line).
 *
 * D12/D13 and every Motion/Perceptual measurement check are deliberately absent:
 * they are advisory and therefore exemptible.
 */
export const FAIL_CLOSED_CHECK_IDS: readonly string[] = Object.freeze([
  "D1",
  "D2",
  "D3",
  "D4",
  "D5",
  "D6",
  "D7",
  "D8",
  "D9",
  "D10",
  "D11",
  "M8",
  "M11",
]);

/** Known advisory check ids (any check not in {@link FAIL_CLOSED_CHECK_IDS}). */
export const KNOWN_ADVISORY_CHECK_IDS: readonly string[] = Object.freeze(
  [
    ...DELIVERY_CHECK_IDS,
    ...MOTION_MEASUREMENT_CHECK_IDS,
    ...MOTION_SAFETY_CHECK_IDS,
    ...PERCEPTUAL_MEASUREMENT_CHECK_IDS,
  ].filter((id) => !FAIL_CLOSED_CHECK_IDS.includes(id)),
);

// ---------------------------------------------------------------------------
// Gating output contract (node §9).
// ---------------------------------------------------------------------------

/**
 * Effective gate strength of one decision.
 *
 * `exempted` is added to the AI-14 `CheckGate` vocabulary to annotate a
 * whitelist hit: the original `CheckRegistryEntry.gate` is never rewritten, the
 * exemption is appended only here (node §6/§9). Downstream (N07/N08) reads
 * `effectiveGate`, not `originalEntry.gate`, to decide whether to block.
 *
 * `intentional` (FP12) is the distinct value a per-check
 * {@link IntentAcceptedCheck} produces: the check was explicitly accepted by a
 * named reviewer with a reason, so the evaluation record reports an intentional
 * acceptance rather than a silently-passed check.
 */
export const EFFECTIVE_GATES = ["fail-closed", "advisory", "none", "exempted", "intentional"] as const;

/** One member of {@link EFFECTIVE_GATES}. */
export type EffectiveGate = (typeof EFFECTIVE_GATES)[number];

/**
 * One gating decision (node §9 `GatingDecision`).
 *
 * `originalEntry` is the untouched N06-01 entry: the raw `confidence`/`gate`
 * evidence is preserved and only `whitelistHit`/`effectiveGate`/`matchedIntents`
 * are appended ("记账" not "清除", `13` §3.2).
 */
export interface GatingDecision {
  /** The check id, equal to `originalEntry.id`. */
  readonly checkId: string;
  /** The raw N06-02/N06-03 measurement entry, never mutated. */
  readonly originalEntry: CheckRegistryEntry;
  /** True iff a manifest declaration matched this check's evidence. */
  readonly whitelistHit: boolean;
  /**
   * True iff a per-check {@link IntentAcceptedCheck} accepted this check (FP12):
   * the reviewer + reason are recorded in {@link matchedIntents}. When true,
   * `effectiveGate` is `"intentional"`.
   */
  readonly intentional: boolean;
  /** Effective strength; `exempted`/`intentional` on a hit, else the original gate (M9 may promote). */
  readonly effectiveGate: EffectiveGate;
  /** Human-readable labels of the declarations that matched, for audit/evidence. */
  readonly matchedIntents: readonly string[];
}

/** Kind of gating rejection (node §6/§11.4). */
export const GATING_ERROR_CODES = [
  "manifest-invalid",
  "fail-closed-not-exemptible",
  "unknown-exempt-check",
] as const;

/** One member of {@link GATING_ERROR_CODES}. */
export type GatingErrorCode = (typeof GATING_ERROR_CODES)[number];

/** A single gating/validation problem, located by `path`. */
export interface GatingError {
  readonly code: GatingErrorCode;
  readonly path: string;
  readonly message: string;
}

/** Result of validating a candidate manifest. */
export interface IntentManifestValidationResult {
  readonly valid: boolean;
  /** The frozen normalized manifest, or `null` when invalid. */
  readonly manifest: IntentManifest | null;
  readonly errors: readonly GatingError[];
}

// ---------------------------------------------------------------------------
// Gating input contract.
// ---------------------------------------------------------------------------

/**
 * One advisory measurement result fed to the gate.
 *
 * `frameRefs` carries the triggering frames (N06-03 Motion/Perceptual results);
 * `segments` carries time segments (N06-02 D12/D13 silence/black segments). At
 * least one is required for a range-declaration match to be possible; a result
 * with neither can still be exempted by `exemptChecks` or a `stylistic` tag.
 */
export interface AdvisoryGateCandidate {
  /** The N06-01 registry entry produced by N06-02/N06-03. */
  readonly entry: CheckRegistryEntry;
  /** Triggering frames, when the measurement exposes them. */
  readonly frameRefs?: readonly number[];
  /** Triggering time segments, when the measurement is segment-based (D12/D13). */
  readonly segments?: readonly TimeSegment[];
}

/** Input to the intent whitelist gate (node §9). */
export interface IntentGatingInput {
  /** The declaration; `null` means no manifest at all (⇒ no exemption, node §6). */
  readonly manifest: IntentManifest | null;
  /** Frame rate, used to map D12/D13 second-based segments onto frame-range holds. */
  readonly frameRate: FrameRate;
  /** The advisory measurement results to annotate. */
  readonly advisoryResults: readonly AdvisoryGateCandidate[];
  /**
   * Explicit "anti-PPT gate" request (node §6/§10). Only when `true` *and* no
   * `holds` covers the M9 static segment may M9 be promoted to fail-closed.
   */
  readonly antiPptGate?: boolean;
}

/** The whole gating run. */
export interface IntentGatingResult {
  /** False when the request was rejected; then `decisions` is empty. */
  readonly valid: boolean;
  readonly decisions: readonly GatingDecision[];
  readonly errors: readonly GatingError[];
}
