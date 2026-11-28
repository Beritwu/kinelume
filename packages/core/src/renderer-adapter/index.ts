// N05-01 Renderer Adapter Interface — public `@motion/core/renderer-adapter` entry.
//
// Consumers:
//   - N05-02 (Remotion adapter) implements `RendererAdapter`.
//   - N05-03 (deterministic renderer selection) reads `AdapterCapabilities`.
//   - N05-07 (rendering/export test harness) drives adapters through this shape.
// Renderer names and adapter details are Core-internal concepts and must never
// appear in any model-visible tool schema (AI-04, ARCHITECTURE.md §7-3).

export {
  CONTENT_HASH_PATTERN,
  DEFAULT_PREVIEW_MODE,
  PREVIEW_MODES,
  createRendererBindingFromAdapter,
  isAdapterOutput,
  isContentHash,
  isFramesOutput,
  isStillOutput,
  isVideoOutput,
  referenceEligibleFor,
} from "./contract.js";
export type {
  AdapterCapabilities,
  AdapterOutput,
  AdapterOutputBase,
  AdapterRenderParams,
  AdapterSeed,
  AdapterVideoParams,
  ContentHash,
  CoreDocumentHandle,
  FrameSequenceEntry,
  FramesAdapterOutput,
  PreviewMode,
  RendererAdapter,
  StillAdapterOutput,
  VideoAdapterOutput,
} from "./contract.js";
export {
  ADAPTER_MODE_OUTPUT_KIND,
  RENDERER_ADAPTER_NOT_KIND_ENFORCED,
  RENDERER_ADAPTER_OUTPUT_KIND_MISMATCH,
  RendererAdapterConformanceError,
  RendererAdapterEnforcementError,
  RendererAdapterOutputKindError,
  assertAdapterCapabilitiesMatchImplementation,
  assertAdapterOutputKind,
  assertRendererAdapterConformance,
  capabilityMismatches,
  checkRendererAdapterConformance,
  expectedOutputKindFor,
  implementedCapabilities,
  isKindEnforcedAdapter,
  isRendererAdapter,
  resolveRendererAdapter,
  validatePreviewMode,
} from "./conformance.js";
export type {
  AdapterCapabilityMismatch,
  AdapterConformanceResult,
  AdapterMode,
} from "./conformance.js";

// FP22-farm-quota-gpu-policy: the renderer-neutral GL/software backend posture
// carried in adapter metadata and merged into the AI-11 key's existing `params`
// slot (ACR-FACTORY-FP22-001 §6 item 5).
export {
  BACKEND_FINGERPRINT_PATTERN,
  BACKEND_POSTURE_PARAM_KEYS,
  GL_BACKENDS,
  assertBackendPosture,
  backendPostureParams,
  isBackendFingerprint,
  isBackendPosture,
  isGlBackend,
  referenceEligibleForBackend,
  withBackendPosture,
} from "./backend-posture.js";
export type { BackendPosture, GlBackend } from "./backend-posture.js";
