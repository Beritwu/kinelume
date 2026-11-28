// N05-07 Rendering & Export Test Harness — public module surface.
//
// Consumed via the `@motion/test-support/n05-e2e` subpath. It exports the
// end-to-end scenario constructor, the standard fixture builder and the
// artifact/frame-evidence collection tools so future nodes (N06 Verifier, N10
// integration closure) can reuse the N05 fixture style without re-deriving it
// (node §9). It exposes NO production interface.
export {
  N05_E2E_SUITE_ID,
  collectN05Evidence,
  recomputeFinalArtifactHash,
  runN05EndToEnd,
} from "./harness.js";
export type {
  N05EndToEndDirs,
  N05EndToEndResult,
  N05EndToEndScenario,
  N05EvidenceRecord,
} from "./harness.js";

export { seedN05Fixture, N05_E2E_CAPABILITY_ID, N05_E2E_CAPABILITY_VERSION } from "./fixture.js";
export type { N05E2EFixture, SeedN05FixtureOptions } from "./fixture.js";

export {
  N05_E2E_ASSET_FORMS,
  N05_E2E_ASSET_HASH,
  N05_E2E_COMPOSITION,
  N05_E2E_CONFIG,
  N05_E2E_PROJECT_ID,
  N05_E2E_RECORDED_AT,
  N05_E2E_RENDER_PARAMS,
  N05_E2E_RENDER_RANGE,
  N05_E2E_SEED,
  N05_E2E_SHOT_ID,
  N05_E2E_TOOLCHAIN,
  expectedPreferredRenderer,
  requirementForAssetForm,
} from "./config.js";
export type { N05E2EAssetForm } from "./config.js";

export {
  createHarnessCanvasAdapter,
  createHarnessRemotionAdapter,
  createHarnessRenderStep,
  HARNESS_CANVAS_ID,
  HARNESS_REMOTION_ID,
} from "./adapters.js";
export type {
  HarnessCanvasAdapter,
  HarnessFrameSink,
  HarnessRemotionAdapter,
} from "./adapters.js";

export {
  createHarnessExportInvoker,
  createHarnessKinocutTransport,
  createExportInvokerWithTransport,
} from "./export-invoker.js";
export type { HarnessExportInvoker, HarnessKinocutTransport } from "./export-invoker.js";

export { sha256OfBuffer } from "./artifacts.js";

export { extractN05FrameEvidenceViaKinocut } from "./frame-evidence.js";
export type { ExtractN05FrameOptions, N05ExtractedFrameEvidence } from "./frame-evidence.js";
