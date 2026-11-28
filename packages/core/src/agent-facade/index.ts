// CORE-AGENT-FACADE-01 �?public `@motion/core/agent-facade` entry.
//
// Authorized by docs/construction/architecture-changes/ACR-002.md
// (`APPROVED WITH REVISED RESOLUTION`), ruling point 4. Consumers:
//   - N08-02 gateway command translation: `translate_<tool>(input, ctx)` becomes
//     a thin call into one of these facade operations; no business logic and no
//     Project truth live in the Gateway.
//   - N08-03 session/ups state model owns the `SessionContext` and the `set_time`
//     U-layer cursor.
//   - N08-06 gateway test harness drives end-to-end `create_shot`/`render`.
//
// The facade is also re-exported from the package root (`@motion/core`).
export {
  ArtifactProducerUnresolvedError,
  createAgentFacade,
  MeasurementArtifactMismatchError,
} from "./facade.js";
export type { ArtifactProducerUnresolvedReason } from "./facade.js";
export { resolveTargetRef } from "./target-ref.js";
export type { ResolvedTarget } from "./target-ref.js";
export { ASSET_GAP_KINDS } from "./contract.js";
export {
  CapabilityFamilyUnavailableError,
  CapabilityRejectedError,
  FacadeTargetNotFoundError,
  RendererUnavailableError,
  TargetRefError,
  UnsupportedFacadeInputError,
  TARGET_KINDS,
} from "./errors.js";
export type { TargetKind } from "./errors.js";
export type {
  AgentFacade,
  AgentFacadeConfig,
  ArtifactProbePort,
  ArtifactProbeRequest,
  ArtifactProbeResult,
  AssetGapAction,
  AssetGapKind,
  AssetGapTicket,
  CameraMoveToolInput,
  CapabilityWriteResult,
  CreateShotResult,
  CreateShotToolInput,
  DeliverySpecContext,
  DeliverySpecPolicy,
  FindRecipeResult,
  FindRecipeToolInput,
  HeadResult,
  LibraryItemPatchRequest,
  LibraryRecipeCandidate,
  ListShotsResult,
  ListShotsToolInput,
  MeasuredShotCheck,
  MeasuredShotEvaluation,
  MeasureShotArtifactPort,
  MeasureShotArtifactRequest,
  RenderToolInput,
  SessionContext,
  SetTimeResult,
  SetTimeToolInput,
  TransitionToolInput,
  UpdateShotResult,
  UpdateShotToolInput,
  UpdateShotToolPatch,
  ValidateToolInput,
} from "./contract.js";
