// M7-01 — public `@motion/core/selector` entry.

export {
  FRONTIER_PACK_AUTHORING_ACCEPTANCE_RULES,
  SELECTOR_ERROR_CODES,
  SELECTOR_GAP_ROUTES,
  SelectorError,
} from "./contract.js";
export type {
  FrontierPackAuthoringAcceptanceRule,
  ScoredCandidate,
  SelectAssetWithPortOptions,
  SelectorCandidate,
  SelectorDecision,
  SelectorErrorCode,
  SelectorGapResult,
  SelectorGapRoute,
  SelectorGapTicket,
  SelectorMissingCapability,
  SelectorPort,
  SelectorQuery,
  SelectorSelectedResult,
  SelectorSlotRequirements,
  SelectorStageStats,
  SelectorTempo,
} from "./contract.js";
export {
  buildSelectorGapTicket,
  createLocalHeuristicSelectorPort,
  explainSelectorCandidate,
  filterSelectorCandidates,
  inferGapRoute,
  recallTopCandidates,
  scoreSelectorRecall,
  selectAssetWithPort,
  selectorPinKey,
} from "./pipeline.js";
export type { SelectorGapStageCounts } from "./pipeline.js";
