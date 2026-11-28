// @motion/core — public surface.
//
// N02-06 introduces the minimal Project Command API: the single, serialized
// write channel for canonical Project state (ARCHITECTURE.md §2.1 AI-02, §9).
// Renderer packages in particular must go through this surface rather than
// touching `@motion/project-store` (enforced by the N01-06 dependency boundary
// rule C).
export {
  createProjectCommandApi,
  createProjectCommand,
  createShotCommand,
  updateShotCommand,
  commitRevisionCommand,
  commitRevisionIfHeadCommand,
  setProjectHeadIfHeadCommand,
  listShotsCommand,
  removeShotCommand,
} from "./commands/index.js";
export {
  CommandValidationError,
  ProjectNotFoundError,
  ProjectCommandError,
  RevisionNotFoundError,
  ShotNotFoundError,
  StaleRevisionError,
} from "./commands/errors.js";
export { createSerializeLock, getCommandLock } from "./serialize-lock.js";
export type { SerializeLock } from "./serialize-lock.js";
export type {
  AcceptanceRefEntity,
  AssetEntity,
  CapabilityInvocationEntity,
  CommitRevisionIfHeadInput,
  CommitRevisionInput,
  Composition,
  CreateProjectInput,
  CreateShotInput,
  EscapeHatchEntity,
  ListShotsInput,
  ProjectCommandApi,
  ProjectEntity,
  RemovedShot,
  RemoveShotInput,
  RendererBindingEntity,
  SetProjectHeadIfHeadInput,
  ShotEntity,
  ShotProvenance,
  ShotTime,
  UpdateShotInput,
  UpdateShotPatch,
} from "./commands/types.js";
export type { ProjectCommandName } from "./commands/errors.js";
// ACR-FACTORY-FP03-001 §6.4 — the Shot binding-history query (declared lineage).
export { readShotBindingHistory } from "./commands/read-model.js";
export type { ShotBindingHistoryEntry } from "./commands/read-model.js";

// N05-01 Renderer Adapter Interface: the unified `RendererAdapter` contract,
// re-exported on the main surface as well as via `@motion/core/renderer-adapter`.
// Renderer names/adapters are Core-internal and never appear in a model-visible
// tool schema (AI-04).
export * from "./renderer-adapter/index.js";

// N05-03 Deterministic Renderer Selection: the Core-internal deterministic rule
// table + Capability override + preferred/fallback, re-exported on the main
// surface as well as via `@motion/core/renderer-selection`. Renderer names are
// Core-internal and never appear in a model-visible tool schema (AI-04, §7-3).
// ACR-FACTORY-C-HOST-001 (FP09) redefines AI-09 (component/producer/pack target)
// and removes Canvas from the selectable set.
export * from "./renderer-selection/index.js";

// FP09-single-remotion-host — the frame-pure FrameComponent contract every
// component registered inside the single Remotion host must satisfy (virtual
// clock, seeded RNG, readiness gate, no network), re-exported on the main
// surface as well as via `@motion/core/frame-component`.
export * from "./frame-component/index.js";

// N05-06 Preview Session Contract: session-level semantics of `preview_mode` (the
// Core-side "S"/Session layer consumed by N08-03). Session state never holds
// Project truth (AI-02) and frame data never crosses a message boundary (AI-18).
export * from "./preview-session/index.js";

// N05-05 Atomic Export + Provenance Receipt: the orchestration that chains
// N05-03 selection → N05-01 render → N05-04 kinocut export → N02-05 provenance,
// publishing the final artifact atomically (AI-13). The N05-04 export seam is
// injected structurally so `@motion/core` stays free of concrete renderer/export
// imports (ARCHITECTURE.md §9).
export * from "./export-orchestration/index.js";

// FP29-derivatives-license-binding — `deriveAsset`, the frozen recipe registry
// and the `DerivationRunner` seam (ACR-FACTORY-FP29-001 §6 item 1; owner-approved
// interim ACR-FACTORY-FP29-002 option B). A library/host function only; the
// nine-tool surface is unchanged.
export * from "./derivation/index.js";

// FP26-sequence-assembly-transitions — deterministic sequence normalization,
// the cross-shot `transitionOut` boundary contract and the project-level
// assembly/export (`normalizeSequence` / `exportProject`). A derived view over
// stored Shots plus one delivery in the single host; no new model-visible tool.
export * from "./sequence/index.js";

// CORE-AGENT-FACADE-01 Core Application / Agent Facade (ACR-002 ruling point 4):
// the single Core-side seam the Gateway calls with `(tool input, SessionContext)`.
// It owns id minting, targetRef resolution, renderer selection, adapter
// injection, export orchestration and verifier facts, so the Gateway stays a
// pure translation layer (AI-02). Renderer names/adapters never cross this
// boundary as tool-visible state.
export * from "./agent-facade/index.js";

// N07-01 Repair Invariant Contract: the six unconditional Repair invariants
// (ARCHITECTURE.md §2.4 AI-16) as TypeScript types + a language-neutral JSON
// Schema + runtime enforcement with a distinguishable violation identifier.
// Shared by N07-02/N07-03/N07-04 and (SOFT) N08.
export * from "./repair/index.js";

// FP17-independent-review-channel — the Core-internal review channel: an
// independent-context review produces a VisualFinding (evidence, never truth)
// that is routed to an evidence-only ADVISORY registry entry and a bounded
// RepairProposal (AI-14/AI-15/AI-16). Never a model-visible tool.
export * from "./review/index.js";

// FP07-capability-effect-seam — the capability effect seam: a normalized
// invocation reaches the renderer through the renderer module registry, with a
// published capability-by-binding support matrix that fails closed naming the
// pair before any frame (ACR-FACTORY-FP07-001 §6 items 1–2). Also available via
// `@motion/core/capability-effect`.
export * from "./capability-effect/index.js";

// FP34-tts-provider (phase A) — the LOCAL narration operation behind the
// approved `synthesizeNarration` contract: a deterministic text normalizer, a
// repository voice registry, a fail-closed engine-pin verifier and the single
// engine runner seam (fake in phase A). Library/host code only; no new
// model-visible tool (ACR-FACTORY-FP34-002 §6).
export * from "./tts/index.js";

// FP49-production-audio-caption-wiring — the closed `narration.speak` carrier,
// its write-time validator, the pure `deriveNarrationDelivery` and the host-only
// narration delivery port (ACR-FACTORY-FP49-001 §6 items 1–4). Adds no tool and
// no schema field.
export * from "./narration-delivery/index.js";

// ACR-PACK-SCHEMA-002 — pure-data Style Pack manifests, bounded UI parameter
// control schemas, certified starter presets and graceful missing-pack fallback.
export * from "./style-pack/index.js";

// ACR-SCENE-STUDIO-001 / FP52 — closed `motion.scene` v1 capability constants and
// typed delivery/validation errors. Full browser-safe evaluator & Studio algebra
// live under `@motion/core/motion-scene` and `@motion/core/scene-studio`.
export {
  MOTION_SCENE_CAPABILITY_ID,
  MOTION_SCENE_CAPABILITY_VERSION,
  MotionSceneDeliveryError,
  MotionSceneError,
} from "./motion-scene/index.js";
export type {
  MotionScene,
  MotionSceneDeliveryErrorCode,
  MotionSceneErrorCode,
  SceneMarker,
  SceneReference,
} from "./motion-scene/index.js";
export {
  executeStudioSceneEdit,
  executeStudioSceneRedo,
  executeStudioSceneUndo,
  readStudioSceneState,
} from "./motion-scene/studio-commands.js";
export type {
  StudioConflictItem,
  StudioJournalSummary,
  StudioSceneMutationOutcome,
  StudioSceneStateSnapshot,
  StudioShotSummary,
} from "./motion-scene/studio-commands.js";
export { readCommittedProject } from "./commands/read-model.js";
export { resolveSceneMedia } from "./motion-scene/media-assets.js";

// Stage 4 — deterministic frame-synced procedural SFX synthesizer (48 kHz WAV).
export {
  PROCEDURAL_SFX_KINDS,
  deriveCodeWalkthroughSfxCues,
  encodeMonoWav16,
  renderSfxCueTrackWav,
  synthesizeSfxCue,
} from "./sfx/procedural-sfx.js";
export type {
  ProceduralSfxKind,
  RenderSfxTrackInput,
  RenderedSfxTrack,
  SfxCue,
} from "./sfx/procedural-sfx.js";
export {
  deriveTimelineSfxCues,
  prepareProceduralSfxAudio,
  shotHasProceduralSfx,
} from "./sfx/delivery.js";

// M2 + S5 (VM-REQ-PRODUCTION-ASSETS-001 P1/P2; VM-REQ-RUNTIME-ASSET-SEPARATION-001
// A13/A14): unified production lifecycle with frozen four-stage plans, attempt
// fencing and recoverable archives.
export {
  recoverManagedProductionArchive,
  retryManagedProduction,
  runManagedProduction,
} from "./production-lifecycle/index.js";
export type {
  InvocationContext,
  ManagedProductionDeps,
  ManagedProductionHooks,
  ManagedProductionOutcome,
} from "./production-lifecycle/index.js";

// M3 (VM-REQ-PRODUCTION-ASSETS-001 P3): local immutable versioned Asset Library.
export * from "./library/index.js";

// M4 (VM-REQ-PRODUCTION-ASSETS-001 P4): deterministic character rig contract.
export * from "./character/index.js";

// Universal pure-data vector animation socket (`vcg.vector.scene`).
export * from "./vector-scene/index.js";

// M4-01 (VM-REQ-ASSET-COMPILER-001): structured animated SVG/CSS asset compiler
// with an explicit conversion-fidelity report and capability-gap contract.
export * from "./asset-compiler/index.js";

// M4-02: deterministic spring/bounce physics baking and validated motion plans.
export * from "./motion-compiler/index.js";

// M5-01 (RA-21): three native procedural art algorithms and their six closed
// pure-data variants (2 per algorithm). Renderer-free contracts + validation.
export * from "./style-algorithms/index.js";

// M6-01: deterministic multi-language typography — CJK Kinsoku segmentation,
// slot auto-fit with structured overflow, responsive multi-aspect grids + Brand
// Kit lock, and locale-aware speech normalization / frame budgets.
export * from "./text-layout/index.js";

// M6-01: pure compact-macro compiler — curve/stagger/layout/word-cue aliases
// expand to the canonical shot payload (no second storage format).
export * from "./shorthand-dsl/index.js";

// M7-01: three-stage deterministic asset decision pipeline (hard filter →
// Top-K recall → calibrated `SelectorPort`) with typed gap routing when no
// library item clears the confidence threshold.
export * from "./selector/index.js";

// M7-01: the six global director skills (`S-01..S-06`) as structured, versioned
// packs plus stage-scoped prompt context for low-cost director models.
export * from "./director-skills/index.js";
