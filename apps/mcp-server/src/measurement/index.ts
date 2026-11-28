// @motion/mcp-server/measurement — FP12 app-level wiring.
//
// Binds the measurement producer (over the real kinocut transport) and the
// per-Shot-revision intent-manifest store into one seam, plus the operator intent
// flow. It adds no tool and holds no Project truth.
export {
  IntentManifestStoreError,
  createArtifactMeasurement,
} from "./wiring.js";
export type {
  ArtifactMeasurement,
  ArtifactMeasurementOptions,
  EvaluateShotArtifactInput,
} from "./wiring.js";
