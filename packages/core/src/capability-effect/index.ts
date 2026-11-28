// @motion/core/capability-effect — FP07-capability-effect-seam public surface.
//
// The effect seam: a normalized invocation reaches the renderer through the
// renderer module registry; a published capability-by-binding support matrix
// fails closed, naming the pair, before any frame is produced (ACR-FACTORY-FP07-001
// §6 items 1–2).
export type {
  CapabilityBindingPair,
  CapabilityInvocationLike,
  EffectMaterialization,
  EffectModule,
  EffectModuleRegistry,
  InvocationSeedPolicy,
  NormalizedInvocation,
  NormalizedInvocationTime,
  RenderEffect,
  ResolvedCapabilityEffects,
  ResolveCapabilityEffectsInput,
  SupportMatrix,
} from "./contract.js";
export { UnsupportedCapabilityBindingError } from "./contract.js";
export {
  deriveCompatibilityInstanceId,
  deriveInstanceSeed,
  resolveInvocationIdentity,
  stableStringHash32,
  stableStringHashHex,
} from "./instance-seed.js";
export type {
  DeriveInstanceSeedInput,
  InvocationIdentityContext,
  ResolvedInvocationIdentity,
} from "./instance-seed.js";
export { createEffectModuleRegistry } from "./registry.js";
export { normalizeInvocation, resolveCapabilityEffects } from "./resolve.js";
