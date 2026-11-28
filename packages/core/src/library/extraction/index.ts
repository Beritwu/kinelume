export {
  allocateNextLibraryVersion,
  buildRecipeContentFromInvocations,
  deriveRecipeParameterSlots,
  deriveRecipeRequires,
  drainExtractionOutbox,
  processExtractionOutboxTask,
} from "./extractor.js";
export type {
  ExtractionCheckpointV1,
  ExtractionDependency,
  ExtractionHooks,
  ExtractionProvenance,
  ExtractionTaskSummary,
  NormalizedExtractionInvocation,
  ProcessExtractionDeps,
  RecipeCompositionParts,
} from "./contract.js";
