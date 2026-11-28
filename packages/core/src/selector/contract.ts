// M7-01 — `SelectorPort` three-stage asset decision contract.
//
// The selector is intentionally renderer-free and pure data in / pure data out.
// Stage 1 applies hard, honest eligibility filters, Stage 2 recalls a
// deterministic Top-K set, and Stage 3 asks a pluggable `SelectorPort` for
// calibrated probabilities. A low-confidence (or empty) decision never invents
// an asset: it emits a typed gap ticket that routes the missing capability to
// AIGC media generation or the 4-rule Frontier Pack Authoring Work Order.

import type {
  LibraryItemKind,
  LibraryItemPin,
  LibraryScope,
  LibrarySelectionAspect,
  LibrarySelectionMeta,
  LibrarySelectionTempo,
  LibraryV2Kind,
  LibraryViewerScope,
} from "../library/contract.js";

/** The caller's asset intent for one shot slot. */
export interface SelectorQuery {
  /** Concrete description of what the shot must show. */
  readonly intent: string;
  readonly aspect: LibrarySelectionAspect;
  /** Inclusive target duration in frames. */
  readonly targetFrames: number;
  readonly requiredTextSlots?: number;
  readonly headlineChars?: number;
  readonly dataItemCount?: number;
  readonly needsMediaSlot?: boolean;
  /** When present (non-empty), the candidate license must be in this list. */
  readonly allowedLicenses?: readonly string[];
  /** The caller's project/workspace view for declared-scope visibility. */
  readonly viewerScope?: LibraryViewerScope;
  /** Optional intent domains used for Stage-2 recall. */
  readonly domains?: readonly string[];
  /** Optional intent tags used for Stage-2 recall. */
  readonly tags?: readonly string[];
}

/**
 * One scope-visible library candidate. `selectionMeta` is required for honest
 * eligibility: an item that declares no selection metadata is filtered out in
 * Stage 1 rather than guessed at.
 */
export interface SelectorCandidate {
  readonly pin: LibraryItemPin;
  readonly kind: LibraryItemKind | LibraryV2Kind;
  readonly title: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly ready: boolean;
  /** SPDX-ish license identifier used by the `allowedLicenses` hard filter. */
  readonly license?: string;
  readonly declaredScope?: LibraryScope;
  readonly selectionMeta?: LibrarySelectionMeta;
}

/** One candidate scored by a `SelectorPort` with a calibrated probability. */
export interface ScoredCandidate {
  readonly candidate: SelectorCandidate;
  /** Calibrated probability `p ∈ [0, 1]`. */
  readonly probability: number;
}

/**
 * Host-injectable reranker seam (Jev or any discriminative model). It receives
 * only the already-hard-filtered, recalled Top-K candidates and MUST return
 * probabilities in `[0, 1]` for candidates from that set.
 */
export interface SelectorPort {
  scoreCandidates(
    query: SelectorQuery,
    topCandidates: readonly SelectorCandidate[],
  ): Promise<readonly ScoredCandidate[]>;
}

/** Deterministic per-stage counts reported with every decision. */
export interface SelectorStageStats {
  readonly totalCandidates: number;
  readonly afterStage1: number;
  readonly afterStage2: number;
  readonly scored: number;
  readonly maxProbability: number;
  readonly confidenceThreshold: number;
}

export const SELECTOR_GAP_ROUTES = ["aigc-media", "frontier-pack-authoring"] as const;

export type SelectorGapRoute = (typeof SELECTOR_GAP_ROUTES)[number];

/** One acceptance rule a Frontier Pack Authoring Work Order must satisfy. */
export interface FrontierPackAuthoringAcceptanceRule {
  readonly id: string;
  readonly rule: string;
}

/**
 * The 4-rule acceptance checklist attached to every gap ticket. Procedural
 * effect/layout gaps route here; the same checklist keeps AIGC media honest.
 */
export const FRONTIER_PACK_AUTHORING_ACCEPTANCE_RULES: readonly FrontierPackAuthoringAcceptanceRule[] =
  Object.freeze([
    Object.freeze({
      id: "FPA-01",
      rule: "Pure-data, closed-schema package: the pack is a deterministic Library V2 payload with typed slots and no executable code, external paths or network access.",
    }),
    Object.freeze({
      id: "FPA-02",
      rule: "Real visual-QA proof: the pack renders a non-empty frame at every declared aspect/target frame and publishes a LibraryVisualQaProof referencing immutable evidence bytes.",
    }),
    Object.freeze({
      id: "FPA-03",
      rule: "Honest selection metadata: selectionMeta declares intentSummary, domains, supportedAspects, recommendedFrames, capacity, tempo, negativeUseCases and originTier that match the requested gap exactly.",
    }),
    Object.freeze({
      id: "FPA-04",
      rule: "Deterministic replay and licensed provenance: regeneration is byte-identical (same pin digest), provenance carries a real license/attribution, and tests prove Stage-1 eligibility, Stage-2 recall, Stage-3 selection and the fail-closed ready gate.",
    }),
  ]);

/** The slot facts the missing capability must satisfy. */
export interface SelectorSlotRequirements {
  readonly textSlots: number;
  readonly headlineChars?: number;
  readonly dataItemCount?: number;
  readonly needsMediaSlot: boolean;
}

/** The requested capability the library could not satisfy. */
export interface SelectorMissingCapability {
  readonly summary: string;
  readonly intent: string;
  readonly aspect: LibrarySelectionAspect;
  readonly targetFrames: number;
  readonly domains: readonly string[];
  readonly reasons: readonly string[];
}

/**
 * A typed gap. It never names a fake pin: it states what was missing, where the
 * work must go, the exact slot requirements and the acceptance checklist.
 */
export interface SelectorGapTicket {
  readonly status: "asset-gap";
  readonly gapRoute: SelectorGapRoute;
  readonly gapRouteReason: string;
  readonly missingCapability: SelectorMissingCapability;
  readonly slotRequirements: SelectorSlotRequirements;
  readonly requiredOutputs: readonly string[];
  readonly acceptanceChecklist: readonly FrontierPackAuthoringAcceptanceRule[];
}

export interface SelectorSelectedResult {
  readonly decision: "selected";
  readonly pin: LibraryItemPin;
  readonly confidence: number;
  readonly ranked: readonly ScoredCandidate[];
  readonly stageStats: SelectorStageStats;
}

export interface SelectorGapResult {
  readonly decision: "gap";
  readonly confidence: number;
  readonly ranked: readonly ScoredCandidate[];
  readonly stageStats: SelectorStageStats;
  readonly gapTicket: SelectorGapTicket;
}

export type SelectorDecision = SelectorSelectedResult | SelectorGapResult;

export interface SelectAssetWithPortOptions {
  /** Minimum top probability for a `selected` decision. Defaults to `0.65`. */
  readonly confidenceThreshold?: number;
  /** Stage-2 recall size. Defaults to `15`. */
  readonly topK?: number;
}

export const SELECTOR_ERROR_CODES = [
  "SELECTOR_INVALID_INPUT",
  "SELECTOR_INVALID_PROBABILITY",
  "SELECTOR_PORT_VIOLATION",
] as const;

export type SelectorErrorCode = (typeof SELECTOR_ERROR_CODES)[number];

export class SelectorError extends Error {
  readonly code: SelectorErrorCode;

  constructor(code: SelectorErrorCode, message: string) {
    super(message);
    this.name = "SelectorError";
    this.code = code;
  }
}

/** Editorial tempo is carried for recall/ranking transparency. */
export type SelectorTempo = LibrarySelectionTempo;
