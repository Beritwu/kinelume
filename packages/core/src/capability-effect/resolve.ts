// FP07-capability-effect-seam — normalize and resolve invocations to effects.
//
// The seam function (ACR-FACTORY-FP07-001 §6 item 1): a normalized invocation
// (target, time, seed, params) becomes a render-time effect, dispatched through
// the renderer module registry. The support matrix is checked FIRST, so an
// unsupported capability × binding pair fails closed and names the pair before
// any frame is produced (ACR §6 item 2).
//
// Core reads only the normalized value it built and the opaque input contribution
// the module returns; it never reads a renderer's internals.
import { canonicalizeCapabilityParams, computeCapabilityParamsHash } from "@motion/project-store";

import type {
  CapabilityInvocationLike,
  EffectModule,
  NormalizedInvocation,
  NormalizedInvocationTime,
  RenderEffect,
  ResolvedCapabilityEffects,
  ResolveCapabilityEffectsInput,
} from "./contract.js";
import { UnsupportedCapabilityBindingError } from "./contract.js";
import { deriveCompatibilityInstanceId, resolveInvocationIdentity } from "./instance-seed.js";

/** Normalize an invocation's optional time binding into a fully-populated value. */
function normalizeTime(invocation: CapabilityInvocationLike): NormalizedInvocationTime {
  const time = invocation.time;
  const easing = time?.easing;
  return {
    atFrame: typeof time?.atFrame === "number" ? time.atFrame : 0,
    durationInFrames: typeof time?.durationInFrames === "number" ? time.durationInFrames : null,
    easing:
      easing === undefined
        ? null
        : {
            type: easing.type,
            params: Object.freeze([...(easing.params ?? [])]),
          },
  };
}

/**
 * Canonicalize an invocation's `params` into a key-order-stable plain object.
 *
 * FP48 (ACR-FACTORY-FP48-001 §6 item 3): the same parameters supplied with a
 * different JSON key order must produce the same pixels. This reuses the exact
 * canonicalizer behind `computeCapabilityParamsHash`
 * ({@link canonicalizeCapabilityParams}) so the document, the adapter
 * composition-cache key and the params hash all see one canonical key order.
 * Purely structural (I-1/I-9): a non-JSON value is refused by the canonicalizer.
 */
function canonicalParams(params: unknown): Readonly<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(canonicalizeCapabilityParams(params ?? {}));
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

/**
 * Normalize one persisted `CapabilityInvocation` into the seam input.
 *
 * `target` becomes `""` when absent; the time binding is fully populated; `seed`
 * becomes `null` when absent; `params` is canonicalized (key-order stable). No
 * field is evaluated or interpreted (I-1/I-9).
 */
export function normalizeInvocation(invocation: CapabilityInvocationLike): NormalizedInvocation {
  return {
    capabilityId: invocation.capabilityId,
    version: invocation.version,
    target: typeof invocation.target === "string" ? invocation.target : "",
    time: normalizeTime(invocation),
    seed: typeof invocation.seed === "number" ? invocation.seed : null,
    params: canonicalParams(invocation.params),
  };
}

/**
 * Resolve a shot's persisted invocations through the effect seam.
 *
 * For each invocation: normalize it, look up its `(capability, binding)` module,
 * and fail closed naming the pair when none is registered (before any frame).
 * The surviving effects are then materialized per module into one opaque input
 * contribution, and the canonical `params` hash of every effect is collected for
 * the AI-11 derived cache key.
 */
export function resolveCapabilityEffects(
  input: ResolveCapabilityEffectsInput,
): ResolvedCapabilityEffects {
  const { bindingId, registry } = input;
  const invocations = input.invocations ?? [];

  const effects: RenderEffect[] = [];
  const capabilityParamsHashes: string[] = [];
  // Modules in first-seen order, with the effects they own.
  const byModule = new Map<EffectModule, RenderEffect[]>();
  // Occurrence counters for legacy invocations that carry no `instanceId`, so
  // truly identical invocations get distinct-but-deterministic compatibility ids.
  const compatibilityOccurrences = new Map<string, number>();

  for (const invocation of invocations) {
    const normalized = normalizeInvocation(invocation);
    const module = registry.moduleFor(bindingId, normalized.capabilityId);
    if (module === undefined) {
      throw new UnsupportedCapabilityBindingError(normalized.capabilityId, bindingId);
    }
    // A deterministic compatibility id (S2 A04) rather than a per-render random
    // one: restarting reads the same invocation content and therefore the same id.
    const compatibilityBase =
      typeof invocation.instanceId === "string" && invocation.instanceId.length > 0
        ? null
        : deriveCompatibilityInstanceId(invocation);
    let occurrence = 0;
    if (compatibilityBase !== null) {
      occurrence = compatibilityOccurrences.get(compatibilityBase) ?? 0;
      compatibilityOccurrences.set(compatibilityBase, occurrence + 1);
    }
    const identity = resolveInvocationIdentity(invocation, {
      ...(typeof input.projectSeed === "number" ? { projectSeed: input.projectSeed } : {}),
      ...(typeof input.shotId === "string" ? { shotId: input.shotId } : {}),
      occurrence,
    });
    const effect: RenderEffect = Object.freeze({
      ...normalized,
      instanceId: identity.instanceId,
      ...(identity.groupId !== undefined ? { groupId: identity.groupId } : {}),
      seedPolicy: identity.seedPolicy,
      ...(identity.effectiveSeed !== undefined ? { effectiveSeed: identity.effectiveSeed } : {}),
      bindingId,
    });
    effects.push(effect);
    capabilityParamsHashes.push(computeCapabilityParamsHash(normalized.params));
    const owned = byModule.get(module);
    if (owned === undefined) {
      byModule.set(module, [effect]);
    } else {
      owned.push(effect);
    }
  }

  let inputProps: Record<string, unknown> = {};
  for (const [module, owned] of byModule) {
    inputProps = { ...inputProps, ...module.materialize(owned).inputProps };
  }

  return Object.freeze({
    bindingId,
    effects: Object.freeze([...effects]),
    inputProps: Object.freeze(inputProps),
    capabilityParamsHashes: Object.freeze([...capabilityParamsHashes]),
  });
}
