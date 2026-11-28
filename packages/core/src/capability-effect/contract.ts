// FP07-capability-effect-seam — the capability effect seam contract.
//
// Authority:
//   - docs/construction/VM-FACTORY-001/FP07-capability-effect-seam.md §6
//     (required changes 1–2), §9 (interfaces).
//   - docs/construction/architecture-changes/ACR-FACTORY-FP07-001.md §6 items
//     1–2 (effect seam: a function from a normalized invocation (target, time,
//     seed, params) to a render-time effect, reaching the renderer through a
//     module-registry indirection; Core never reads renderer internals; a support
//     matrix (capability by binding) where an unsupported pair fails closed and
//     names the pair, BEFORE any frame is produced).
//   - docs/construction/ARCHITECTURE.md §2.2 AI-07/AI-08 (a `CapabilityInvocation`
//     is a typed boundary-contract entity: target/time/params/seed, never inline
//     motion model or executable payload) and §2.2 AI-09 (deterministic selection).
//
// What this module fixes:
//   * the NORMALIZED invocation — the target/time/seed/params of a persisted
//     `CapabilityInvocation` reduced to the renderer-neutral effect input;
//   * the RENDER EFFECT — a normalized invocation bound to a render binding;
//   * the EFFECT MODULE — the renderer-side unit registered in the module
//     registry that turns render effects into that renderer's own opaque input
//     contribution (e.g. Remotion `inputProps`). Core dispatches through the
//     module and NEVER reads a renderer's internals.
//
// This module contains no code evaluation, no `eval`/`exec`/`new Function` and no
// dynamic import (I-1/I-9): a normalized invocation is typed data only.
import type { CapabilityInvocationEntity } from "../commands/types.js";

/**
 * The structural shape of a persisted capability invocation the seam consumes.
 *
 * It is the frozen B′ IR `CapabilityInvocation`
 * (`packages/protocol/schema/capability-invocation.schema.json`, mirrored by
 * {@link CapabilityInvocationEntity}): `capabilityId`/`version` plus optional
 * `target`/`time`/`seed`. No expression/formula field exists.
 */
export type CapabilityInvocationLike = CapabilityInvocationEntity;

/**
 * Versioned per-invocation seed policy (A04).
 *
 * `legacy-index` is the behaviour that existed before S2 and is what an omitted
 * policy means; `instance-id-v1` derives the effective seed from
 * `(projectSeed, shotId, instanceId)` and is therefore invariant under the
 * ordering of other invocations in the same shot.
 */
export type InvocationSeedPolicy = "legacy-index" | "instance-id-v1";

/** A normalized invocation `time` binding (frame-domain only, AI-06). */
export interface NormalizedInvocationTime {
  readonly atFrame: number;
  readonly durationInFrames: number | null;
  readonly easing: {
    readonly type: string;
    readonly params: readonly number[];
  } | null;
}

/**
 * A normalized capability invocation — the effect seam input.
 *
 * `target` is normalized to `""` when the invocation carried none, and the time
 * binding is normalized to a fully-populated value so a module never branches on
 * `undefined`. `seed` is the invocation's own optional seed (distinct from the
 * project/render seed).
 */
export interface NormalizedInvocation {
  readonly capabilityId: string;
  readonly version: string;
  /** Opaque target node/layer name inside the renderer-native document; `""` when absent. */
  readonly target: string;
  /** The normalized frame-domain time binding. */
  readonly time: NormalizedInvocationTime;
  /** The invocation's own deterministic seed, or `null` when absent. */
  readonly seed: number | null;
  /**
   * Stable invocation-instance identity (A04). Always populated by
   * {@link import("./resolve.js").resolveCapabilityEffects}: an invocation that
   * predates S2 gets a deterministic compatibility id so a restart yields the
   * exact same identity (never a random id per render).
   */
  readonly instanceId?: string;
  /** Recipe/style-pack application group, when the invocation belongs to one. */
  readonly groupId?: string;
  /** The resolved versioned seed policy. */
  readonly seedPolicy?: InvocationSeedPolicy;
  /**
   * The effective per-instance seed. Explicit `seed` wins; otherwise an
   * `instance-id-v1` invocation derives it from `(projectSeed, shotId,
   * instanceId)`. `undefined` preserves the pre-S2 host fallback to the render
   * seed for legacy/incomplete context.
   */
  readonly effectiveSeed?: number;
  /** Frozen per-family params; typed scalars/enums, never evaluated. */
  readonly params: Readonly<Record<string, unknown>>;
}

/**
 * A render-time effect: a normalized invocation bound to a render binding.
 *
 * This is the value the effect seam produces and the module registry dispatches;
 * it is plain data (JSON-serializable) and carries no renderer type.
 */
export interface RenderEffect extends NormalizedInvocation {
  /** The render binding the effect targets (e.g. a renderer id such as `remotion`). */
  readonly bindingId: string;
}

/**
 * The renderer's own opaque input contribution for a set of effects.
 *
 * `inputProps` is produced by an {@link EffectModule} and is never inspected by
 * Core: it is forwarded unchanged to the renderer (the adapter merges it into the
 * renderer's input). This is the module-registry indirection that keeps Core from
 * reading renderer internals.
 */
export interface EffectMaterialization {
  readonly inputProps: Readonly<Record<string, unknown>>;
}

/**
 * A renderer-provided effect module, registered in the module registry.
 *
 * A module declares the render `bindingId` it serves and the capability families
 * it wires; the registry derives the capability-by-binding support matrix from
 * exactly those declarations, so the matrix can never drift from what is wired.
 */
export interface EffectModule {
  /** Stable module id (flat token, e.g. `remotion-capability-effect`). */
  readonly id: string;
  /** The render binding this module serves (e.g. `remotion`). */
  readonly bindingId: string;
  /** The capability family ids this module wires for {@link bindingId}. */
  readonly capabilityIds: readonly string[];
  /**
   * Materialize a non-empty set of effects into this renderer's own input
   * contribution. Pure and deterministic; never evaluates effect data as code.
   */
  materialize(effects: readonly RenderEffect[]): EffectMaterialization;
}

/** One supported capability × binding pair. */
export interface CapabilityBindingPair {
  readonly capabilityId: string;
  readonly bindingId: string;
}

/**
 * The published support matrix: which capability families are wired for which
 * render bindings. Derived from the registered modules.
 */
export interface SupportMatrix {
  /** True when `capabilityId` is wired for `bindingId`. */
  isSupported(capabilityId: string, bindingId: string): boolean;
  /** Every supported pair, in registration order. */
  pairs(): readonly CapabilityBindingPair[];
  /** The bindings that wire `capabilityId`, in registration order. */
  bindingsFor(capabilityId: string): readonly string[];
  /** The capability families wired for `bindingId`, in registration order. */
  capabilitiesFor(bindingId: string): readonly string[];
}

/** The renderer module registry: the single indirection between Core and renderers. */
export interface EffectModuleRegistry {
  /** Every registered module, in registration order. */
  readonly modules: readonly EffectModule[];
  /** The published capability-by-binding support matrix. */
  readonly supportMatrix: SupportMatrix;
  /** The module that wires `capabilityId` for `bindingId`, or `undefined`. */
  moduleFor(bindingId: string, capabilityId: string): EffectModule | undefined;
}

/**
 * Structured, fail-closed refusal of an unsupported capability × binding pair.
 *
 * It ALWAYS names the pair (the capability and the binding) so the refusal is
 * actionable; it is raised before any frame is produced.
 */
export class UnsupportedCapabilityBindingError extends Error {
  public readonly code = "CAPABILITY_EFFECT_UNSUPPORTED_BINDING";
  public readonly capabilityId: string;
  public readonly bindingId: string;

  public constructor(capabilityId: string, bindingId: string) {
    super(
      `CAPABILITY_EFFECT_UNSUPPORTED_BINDING: capability ${JSON.stringify(capabilityId)} is not ` +
        `wired for render binding ${JSON.stringify(bindingId)}; the pair ` +
        `(capability=${JSON.stringify(capabilityId)}, binding=${JSON.stringify(bindingId)}) is ` +
        `unsupported and the render is refused before any frame is produced.`,
    );
    this.name = "UnsupportedCapabilityBindingError";
    this.capabilityId = capabilityId;
    this.bindingId = bindingId;
  }
}

/** The result of resolving a shot's invocations through the effect seam. */
export interface ResolvedCapabilityEffects {
  /** The render binding the effects were resolved against. */
  readonly bindingId: string;
  /** The normalized render effects, in invocation order. */
  readonly effects: readonly RenderEffect[];
  /**
   * The module-produced opaque input contribution (empty when there were no
   * invocations). Forwarded unchanged to the renderer.
   */
  readonly inputProps: Readonly<Record<string, unknown>>;
  /**
   * The content-address hash of each effect's canonical `params`, in effect
   * order. Fed into the AI-11 derived cache key so the invocation changes the
   * key (ACR-FACTORY-FP07-001 §6 item 4).
   */
  readonly capabilityParamsHashes: readonly string[];
}

/** Input for {@link import("./resolve.js").resolveCapabilityEffects}. */
export interface ResolveCapabilityEffectsInput {
  /** The persisted invocations (may be absent/empty for a shot with none). */
  readonly invocations: readonly CapabilityInvocationLike[] | undefined;
  /** The render binding to resolve against. */
  readonly bindingId: string;
  /** The renderer module registry. */
  readonly registry: EffectModuleRegistry;
  /**
   * The owning project's seed, used by `instance-id-v1` to derive an effective
   * per-instance seed. When absent, only explicit seeds are honoured and the
   * legacy host fallback is preserved.
   */
  readonly projectSeed?: number;
  /** The owning shot id, used together with {@link projectSeed} for `instance-id-v1`. */
  readonly shotId?: string;
}
