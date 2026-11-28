// M7-01 — deterministic three-stage selector pipeline.
//
// Stage 1 `filterSelectorCandidates`  — hard, fail-closed eligibility.
// Stage 2 `recallTopCandidates`       — deterministic lexical/domain/tag recall.
// Stage 3 `selectAssetWithPort`       — calibrated port decision or typed gap.

import { LIBRARY_SELECTION_ASPECTS } from "../library/contract.js";
import type { LibraryScope, LibraryViewerScope } from "../library/contract.js";

import {
  FRONTIER_PACK_AUTHORING_ACCEPTANCE_RULES,
  SelectorError,
  type ScoredCandidate,
  type SelectAssetWithPortOptions,
  type SelectorCandidate,
  type SelectorDecision,
  type SelectorGapRoute,
  type SelectorGapTicket,
  type SelectorMissingCapability,
  type SelectorPort,
  type SelectorQuery,
  type SelectorSlotRequirements,
  type SelectorStageStats,
} from "./contract.js";

const DEFAULT_CONFIDENCE_THRESHOLD = 0.65;
const DEFAULT_TOP_K = 15;

/* --------------------------------------------------------------- validation */

function assertNonNegativeInteger(value: unknown, name: string): void {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new SelectorError(
      "SELECTOR_INVALID_INPUT",
      `query.${name} must be a non-negative integer; got ${JSON.stringify(value)}`,
    );
  }
}

function assertSelectorQuery(query: SelectorQuery): void {
  if (typeof query.intent !== "string" || query.intent.trim().length === 0) {
    throw new SelectorError(
      "SELECTOR_INVALID_INPUT",
      "query.intent must be a non-empty, concrete description",
    );
  }
  if (!(LIBRARY_SELECTION_ASPECTS as readonly string[]).includes(query.aspect)) {
    throw new SelectorError(
      "SELECTOR_INVALID_INPUT",
      `query.aspect must be one of ${JSON.stringify(LIBRARY_SELECTION_ASPECTS)}`,
    );
  }
  assertNonNegativeInteger(query.targetFrames, "targetFrames");
  if (query.requiredTextSlots !== undefined) {
    assertNonNegativeInteger(query.requiredTextSlots, "requiredTextSlots");
  }
  if (query.headlineChars !== undefined) {
    assertNonNegativeInteger(query.headlineChars, "headlineChars");
  }
  if (query.dataItemCount !== undefined) {
    assertNonNegativeInteger(query.dataItemCount, "dataItemCount");
  }
  if (query.needsMediaSlot !== undefined && typeof query.needsMediaSlot !== "boolean") {
    throw new SelectorError("SELECTOR_INVALID_INPUT", "query.needsMediaSlot must be a boolean");
  }
  for (const [name, value] of [
    ["allowedLicenses", query.allowedLicenses],
    ["domains", query.domains],
    ["tags", query.tags],
  ] as const) {
    if (
      value !== undefined &&
      (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    ) {
      throw new SelectorError(
        "SELECTOR_INVALID_INPUT",
        `query.${name} must be an array of strings`,
      );
    }
  }
}

/* ---------------------------------------------------------------- stage 1 */

function isScopeVisible(
  scope: LibraryScope | undefined,
  viewer: LibraryViewerScope | undefined,
): boolean {
  if (scope === undefined || scope.kind === "global") return true;
  if (scope.kind === "workspace") return viewer?.workspaceId === scope.workspaceId;
  return viewer?.projectId === scope.projectId;
}

interface CandidateEligibility {
  readonly eligible: boolean;
  readonly reasons: readonly string[];
}

function evaluateCandidateEligibility(
  candidate: SelectorCandidate,
  query: SelectorQuery,
): CandidateEligibility {
  const reasons: string[] = [];
  if (candidate.ready !== true) reasons.push("candidate is not ready");

  const meta = candidate.selectionMeta;
  if (meta === undefined) {
    reasons.push("candidate declares no selection metadata");
  } else {
    if (!meta.supportedAspects.includes(query.aspect)) {
      reasons.push(`aspect ${query.aspect} is not in supportedAspects`);
    }
    const [minFrames, maxFrames] = meta.recommendedFrames;
    if (query.targetFrames < minFrames || query.targetFrames > maxFrames) {
      reasons.push(`targetFrames ${query.targetFrames} is outside [${minFrames}, ${maxFrames}]`);
    }
    if (
      query.requiredTextSlots !== undefined &&
      query.requiredTextSlots > meta.capacity.textSlots
    ) {
      reasons.push(
        `requiredTextSlots ${query.requiredTextSlots} exceeds capacity ${meta.capacity.textSlots}`,
      );
    }
    if (
      query.headlineChars !== undefined &&
      meta.capacity.maxHeadlineChars !== undefined &&
      query.headlineChars > meta.capacity.maxHeadlineChars
    ) {
      reasons.push(
        `headlineChars ${query.headlineChars} exceeds capacity ${meta.capacity.maxHeadlineChars}`,
      );
    }
    if (
      query.dataItemCount !== undefined &&
      meta.capacity.maxDataItems !== undefined &&
      query.dataItemCount > meta.capacity.maxDataItems
    ) {
      reasons.push(
        `dataItemCount ${query.dataItemCount} exceeds capacity ${meta.capacity.maxDataItems}`,
      );
    }
    if (query.needsMediaSlot === true && meta.capacity.acceptsMediaSlot !== true) {
      reasons.push("candidate does not accept a media slot");
    }
  }

  if (query.allowedLicenses !== undefined && query.allowedLicenses.length > 0) {
    if (candidate.license === undefined) {
      reasons.push("candidate declares no license");
    } else if (!query.allowedLicenses.includes(candidate.license)) {
      reasons.push(`license ${candidate.license} is not allowed`);
    }
  }

  if (!isScopeVisible(candidate.declaredScope, query.viewerScope)) {
    reasons.push("candidate is outside the viewer scope");
  }

  return { eligible: reasons.length === 0, reasons };
}

/**
 * Stage 1 — deterministic hard filter. Only `ready` items that declare
 * `selectionMeta`, satisfy aspect/frames/capacity/license and are visible in
 * the caller's scope survive. The filter never guesses missing facts.
 */
export function filterSelectorCandidates(
  candidates: readonly SelectorCandidate[],
  query: SelectorQuery,
): readonly SelectorCandidate[] {
  assertSelectorQuery(query);
  return Object.freeze(
    candidates.filter((candidate) => evaluateCandidateEligibility(candidate, query).eligible),
  );
}

/** Explain why one candidate would pass or fail Stage 1 (diagnostics/tests). */
export function explainSelectorCandidate(
  candidate: SelectorCandidate,
  query: SelectorQuery,
): CandidateEligibility {
  assertSelectorQuery(query);
  return evaluateCandidateEligibility(candidate, query);
}

/* ---------------------------------------------------------------- stage 2 */

/**
 * Tokenize Latin words and CJK/Kana/Hangul characters. Deterministic and
 * locale-independent: no stemming or locale tables are consulted.
 */
function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+|[㐀-鿿぀-ヿ가-힯]/g) ?? [];
}

function tokenSet(text: string): Set<string> {
  return new Set(tokenize(text));
}

function normalizedSet(values: readonly string[] | undefined): Set<string> {
  return new Set((values ?? []).map((value) => value.trim().toLowerCase()));
}

function overlapRatio(left: Set<string>, right: Set<string>): number {
  if (left.size === 0) return 0;
  let matches = 0;
  for (const value of left) if (right.has(value)) matches += 1;
  return matches / left.size;
}

/**
 * Stage-2 recall score. It blends lexical overlap with declared domain and tag
 * overlap, then subtracts a penalty for `negativeUseCases` that the intent
 * matches. The result is deterministic (rounded to 6 decimals).
 */
export function scoreSelectorRecall(candidate: SelectorCandidate, query: SelectorQuery): number {
  const queryTokens = tokenSet(query.intent);
  const meta = candidate.selectionMeta;
  const haystack = tokenSet(
    [
      candidate.title,
      candidate.description ?? "",
      (candidate.tags ?? []).join(" "),
      meta?.intentSummary ?? "",
      (meta?.domains ?? []).join(" "),
    ].join(" "),
  );

  const weighted: Array<{ readonly value: number; readonly weight: number }> = [
    { value: overlapRatio(queryTokens, haystack), weight: 0.7 },
  ];
  const queryDomains = normalizedSet(query.domains);
  if (queryDomains.size > 0) {
    weighted.push({
      value: overlapRatio(queryDomains, normalizedSet(meta?.domains)),
      weight: 0.2,
    });
  }
  const queryTags = normalizedSet(query.tags);
  if (queryTags.size > 0) {
    weighted.push({
      value: overlapRatio(queryTags, normalizedSet(candidate.tags)),
      weight: 0.1,
    });
  }

  let totalWeight = 0;
  let weightedSum = 0;
  for (const entry of weighted) {
    totalWeight += entry.weight;
    weightedSum += entry.value * entry.weight;
  }
  const base = totalWeight === 0 ? 0 : weightedSum / totalWeight;

  let negativePenalty = 0;
  for (const negative of meta?.negativeUseCases ?? []) {
    const negativeTokens = tokenSet(negative);
    if (negativeTokens.size > 0 && overlapRatio(negativeTokens, queryTokens) >= 0.6) {
      negativePenalty += 0.25;
    }
  }

  return Number(Math.max(-1, Math.min(1, base - Math.min(0.5, negativePenalty))).toFixed(6));
}

function comparePins(left: SelectorCandidate, right: SelectorCandidate): number {
  const a = left.pin;
  const b = right.pin;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  if (a.version !== b.version) return a.version < b.version ? -1 : 1;
  if (a.digest !== b.digest) return a.digest < b.digest ? -1 : 1;
  return 0;
}

/** `id@version@digest`, the stable identity used for port validation. */
export function selectorPinKey(candidate: SelectorCandidate): string {
  const { id, version, digest } = candidate.pin;
  return `${id}@${version}@${digest}`;
}

/**
 * Stage 2 — deterministic Top-K recall. Sort by score descending, then by pin
 * identity, so the same inputs always produce the same order.
 */
export function recallTopCandidates(
  filtered: readonly SelectorCandidate[],
  query: SelectorQuery,
  topK = DEFAULT_TOP_K,
): readonly SelectorCandidate[] {
  assertSelectorQuery(query);
  if (!Number.isInteger(topK) || topK <= 0) {
    throw new SelectorError(
      "SELECTOR_INVALID_INPUT",
      `topK must be a positive integer; got ${JSON.stringify(topK)}`,
    );
  }
  const ranked = filtered
    .map((candidate) => ({ candidate, score: scoreSelectorRecall(candidate, query) }))
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      return comparePins(left.candidate, right.candidate);
    })
    .slice(0, topK)
    .map((entry) => entry.candidate);
  return Object.freeze(ranked);
}

/* ---------------------------------------------------------------- stage 3 */

function clampProbability(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * Deterministic local baseline port. It converts Stage-2 recall scores into
 * clamped probabilities. Hosts can swap in Jev or any calibrated reranker by
 * implementing `SelectorPort`.
 */
export function createLocalHeuristicSelectorPort(): SelectorPort {
  return {
    async scoreCandidates(
      query: SelectorQuery,
      topCandidates: readonly SelectorCandidate[],
    ): Promise<readonly ScoredCandidate[]> {
      assertSelectorQuery(query);
      return Object.freeze(
        topCandidates.map((candidate) =>
          Object.freeze({
            candidate,
            probability: clampProbability(scoreSelectorRecall(candidate, query)),
          }),
        ),
      );
    },
  };
}

async function scoreWithPort(
  port: SelectorPort,
  query: SelectorQuery,
  recalled: readonly SelectorCandidate[],
): Promise<readonly ScoredCandidate[]> {
  const scored = await port.scoreCandidates(query, recalled);
  if (!Array.isArray(scored)) {
    throw new SelectorError("SELECTOR_PORT_VIOLATION", "SelectorPort must return an array");
  }
  const recalledKeys = new Set(recalled.map((candidate) => selectorPinKey(candidate)));
  const seen = new Set<string>();
  const validated: ScoredCandidate[] = [];
  for (const entry of scored) {
    if (typeof entry !== "object" || entry === null || !("candidate" in entry)) {
      throw new SelectorError(
        "SELECTOR_PORT_VIOLATION",
        "SelectorPort returned an entry without a candidate",
      );
    }
    const key = selectorPinKey(entry.candidate);
    if (!recalledKeys.has(key)) {
      throw new SelectorError(
        "SELECTOR_PORT_VIOLATION",
        `SelectorPort scored a candidate that was not recalled: ${key}`,
      );
    }
    if (seen.has(key)) {
      throw new SelectorError(
        "SELECTOR_PORT_VIOLATION",
        `SelectorPort returned duplicate scores for ${key}`,
      );
    }
    seen.add(key);
    const probability = entry.probability;
    if (typeof probability !== "number" || !Number.isFinite(probability)) {
      throw new SelectorError(
        "SELECTOR_INVALID_PROBABILITY",
        `SelectorPort must return finite probabilities; got ${JSON.stringify(probability)} for ${key}`,
      );
    }
    if (probability < 0 || probability > 1) {
      throw new SelectorError(
        "SELECTOR_INVALID_PROBABILITY",
        `SelectorPort probability must be in [0, 1]; got ${probability} for ${key}`,
      );
    }
    validated.push(Object.freeze({ candidate: entry.candidate, probability }));
  }
  validated.sort((left, right) => {
    if (right.probability !== left.probability) return right.probability - left.probability;
    return comparePins(left.candidate, right.candidate);
  });
  return Object.freeze(validated);
}

const AIGC_MEDIA_HINTS = [
  "photoreal",
  "photorealistic",
  "photo",
  "b-roll",
  "broll",
  "footage",
  "video clip",
  "live action",
  "stock",
  "portrait",
  "real world",
  "audio",
  "voice",
  "narration",
  "music",
  "soundtrack",
  "sfx",
  "sound effect",
] as const;

/**
 * Route a gap honestly: photoreal B-roll/audio gaps go to AIGC media generation
 * (`StudioWright / fal.ai`), everything procedural/layout goes to the 4-rule
 * Frontier Pack Authoring Work Order.
 */
export function inferGapRoute(query: SelectorQuery): SelectorGapRoute {
  if (query.needsMediaSlot === true) return "aigc-media";
  const haystack = [query.intent, ...(query.domains ?? []), ...(query.tags ?? [])]
    .join(" ")
    .toLowerCase();
  return AIGC_MEDIA_HINTS.some((hint) => haystack.includes(hint))
    ? "aigc-media"
    : "frontier-pack-authoring";
}

function requiredOutputsFor(route: SelectorGapRoute): readonly string[] {
  return route === "aigc-media"
    ? Object.freeze(["image/png", "image/jpeg", "video/mp4", "audio/wav"])
    : Object.freeze(["vcg.vector.scene", "recipe", "style-pack"]);
}

export interface SelectorGapStageCounts {
  readonly afterStage1: number;
  readonly afterStage2: number;
  readonly confidenceThreshold: number;
}

/**
 * Build the typed gap ticket. Reasons are explicit so the host (and the user)
 * knows whether filtering removed everything, recall was empty, or the port was
 * simply not confident enough.
 */
export function buildSelectorGapTicket(
  query: SelectorQuery,
  ranked: readonly ScoredCandidate[],
  stageCounts: SelectorGapStageCounts,
): SelectorGapTicket {
  const reasons: string[] = [];
  if (stageCounts.afterStage1 === 0) {
    reasons.push("no candidate survived Stage-1 hard filtering");
  } else if (stageCounts.afterStage2 === 0) {
    reasons.push("no candidate survived Stage-2 recall");
  } else if (ranked.length === 0) {
    reasons.push("the SelectorPort returned no scored candidates");
  } else {
    reasons.push(
      `top calibrated probability ${ranked[0]!.probability.toFixed(3)} is below the ${stageCounts.confidenceThreshold} threshold`,
    );
  }

  const gapRoute = inferGapRoute(query);
  const best = ranked[0];
  const summary =
    best === undefined
      ? `No library item satisfies "${query.intent}" (${query.aspect}, ${query.targetFrames} frames).`
      : `No library item confidently satisfies "${query.intent}" (${query.aspect}, ${query.targetFrames} frames); best candidate ${selectorPinKey(
          best.candidate,
        )} scored ${best.probability.toFixed(3)}.`;

  const missingCapability: SelectorMissingCapability = Object.freeze({
    summary,
    intent: query.intent,
    aspect: query.aspect,
    targetFrames: query.targetFrames,
    domains: Object.freeze([...(query.domains ?? [])]),
    reasons: Object.freeze(reasons),
  });

  const slotRequirements: SelectorSlotRequirements = Object.freeze({
    textSlots: query.requiredTextSlots ?? 0,
    ...(query.headlineChars !== undefined ? { headlineChars: query.headlineChars } : {}),
    ...(query.dataItemCount !== undefined ? { dataItemCount: query.dataItemCount } : {}),
    needsMediaSlot: query.needsMediaSlot === true,
  });

  const gapRouteReason =
    gapRoute === "aigc-media"
      ? "Photorealistic B-roll/audio gaps route to AIGC media generation (StudioWright / fal.ai)."
      : "Procedural effect/layout/capability gaps route to the 4-rule Frontier Pack Authoring Work Order.";

  return Object.freeze({
    status: "asset-gap",
    gapRoute,
    gapRouteReason,
    missingCapability,
    slotRequirements,
    requiredOutputs: requiredOutputsFor(gapRoute),
    acceptanceChecklist: FRONTIER_PACK_AUTHORING_ACCEPTANCE_RULES,
  });
}

/**
 * Stage 3 — run the three-stage pipeline and either lock one winning pin or
 * emit a typed gap ticket. Probabilities returned by the port are validated
 * before any decision is made.
 */
export async function selectAssetWithPort(
  candidates: readonly SelectorCandidate[],
  query: SelectorQuery,
  port: SelectorPort,
  options: SelectAssetWithPortOptions = {},
): Promise<SelectorDecision> {
  assertSelectorQuery(query);
  const confidenceThreshold = options.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD;
  if (
    typeof confidenceThreshold !== "number" ||
    !Number.isFinite(confidenceThreshold) ||
    confidenceThreshold < 0 ||
    confidenceThreshold > 1
  ) {
    throw new SelectorError(
      "SELECTOR_INVALID_INPUT",
      `confidenceThreshold must be in [0, 1]; got ${JSON.stringify(confidenceThreshold)}`,
    );
  }
  const topK = options.topK ?? DEFAULT_TOP_K;

  const afterStage1 = filterSelectorCandidates(candidates, query);
  const afterStage2 = recallTopCandidates(afterStage1, query, topK);
  const ranked =
    afterStage2.length === 0
      ? Object.freeze([] as ScoredCandidate[])
      : await scoreWithPort(port, query, afterStage2);

  const maxProbability =
    ranked.length === 0 ? 0 : Math.max(...ranked.map((entry) => entry.probability));

  const stageStats: SelectorStageStats = Object.freeze({
    totalCandidates: candidates.length,
    afterStage1: afterStage1.length,
    afterStage2: afterStage2.length,
    scored: ranked.length,
    maxProbability,
    confidenceThreshold,
  });

  if (ranked.length > 0 && maxProbability >= confidenceThreshold) {
    const winner = ranked[0]!;
    return Object.freeze({
      decision: "selected",
      pin: winner.candidate.pin,
      confidence: maxProbability,
      ranked,
      stageStats,
    });
  }

  const gapTicket = buildSelectorGapTicket(query, ranked, {
    afterStage1: afterStage1.length,
    afterStage2: afterStage2.length,
    confidenceThreshold,
  });
  return Object.freeze({
    decision: "gap",
    confidence: maxProbability,
    ranked,
    stageStats,
    gapTicket,
  });
}
