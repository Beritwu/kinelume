// FP07-capability-effect-seam — the renderer module registry.
//
// The registry is the single indirection through which a normalized invocation
// reaches a renderer (ACR-FACTORY-FP07-001 §6 item 1). Modules are supplied by
// the composition root (a renderer package exports its own module); Core only
// indexes them and dispatches through the module interface, so it never reads a
// renderer's internals.
//
// The capability-by-binding SUPPORT MATRIX (ACR §6 item 2) is DERIVED from the
// registered modules: a pair is supported iff some module declares it. The matrix
// therefore cannot drift from what is actually wired.
import type {
  CapabilityBindingPair,
  EffectModule,
  EffectModuleRegistry,
  SupportMatrix,
} from "./contract.js";

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * Build a fail-closed renderer module registry from renderer-provided modules.
 *
 * Construction refuses a malformed module (missing id/bindingId/capabilityIds or
 * a non-function `materialize`) and a duplicate `(bindingId, capabilityId)` pair
 * (two modules claiming the same wiring would make the matrix ambiguous), so a
 * registry is either fully coherent or not created at all.
 */
export function createEffectModuleRegistry(
  modules: readonly EffectModule[],
): EffectModuleRegistry {
  const moduleList: EffectModule[] = [...modules];
  const byPair = new Map<string, EffectModule>();
  const pairs: CapabilityBindingPair[] = [];
  const bindingsByCapability = new Map<string, string[]>();
  const capabilitiesByBinding = new Map<string, string[]>();

  const pairKey = (bindingId: string, capabilityId: string): string => `${bindingId}\u0000${capabilityId}`;

  for (const module of moduleList) {
    if (
      typeof module !== "object" ||
      module === null ||
      !isNonEmptyString(module.id) ||
      !isNonEmptyString(module.bindingId) ||
      !Array.isArray(module.capabilityIds) ||
      typeof module.materialize !== "function"
    ) {
      throw new TypeError(
        `effect module is malformed: ${JSON.stringify({ id: module?.id, bindingId: module?.bindingId })}`,
      );
    }
    const seenHere = new Set<string>();
    for (const capabilityId of module.capabilityIds) {
      if (!isNonEmptyString(capabilityId)) {
        throw new TypeError(
          `effect module ${JSON.stringify(module.id)} declares an empty capability id`,
        );
      }
      if (seenHere.has(capabilityId)) {
        throw new TypeError(
          `effect module ${JSON.stringify(module.id)} declares capability ${JSON.stringify(capabilityId)} twice`,
        );
      }
      seenHere.add(capabilityId);

      const key = pairKey(module.bindingId, capabilityId);
      if (byPair.has(key)) {
        throw new TypeError(
          `capability ${JSON.stringify(capabilityId)} is wired for binding ${JSON.stringify(module.bindingId)} by more than one effect module`,
        );
      }
      byPair.set(key, module);
      pairs.push({ capabilityId, bindingId: module.bindingId });

      const bindings = bindingsByCapability.get(capabilityId);
      if (bindings === undefined) {
        bindingsByCapability.set(capabilityId, [module.bindingId]);
      } else {
        bindings.push(module.bindingId);
      }
      const capabilities = capabilitiesByBinding.get(module.bindingId);
      if (capabilities === undefined) {
        capabilitiesByBinding.set(module.bindingId, [capabilityId]);
      } else {
        capabilities.push(capabilityId);
      }
    }
  }

  const supportMatrix: SupportMatrix = Object.freeze({
    isSupported(capabilityId: string, bindingId: string): boolean {
      return byPair.has(pairKey(bindingId, capabilityId));
    },
    pairs(): readonly CapabilityBindingPair[] {
      return Object.freeze(pairs.map((pair) => Object.freeze({ ...pair })));
    },
    bindingsFor(capabilityId: string): readonly string[] {
      return Object.freeze([...(bindingsByCapability.get(capabilityId) ?? [])]);
    },
    capabilitiesFor(bindingId: string): readonly string[] {
      return Object.freeze([...(capabilitiesByBinding.get(bindingId) ?? [])]);
    },
  });

  const frozenModules = Object.freeze([...moduleList]);
  return Object.freeze({
    modules: frozenModules,
    supportMatrix,
    moduleFor(bindingId: string, capabilityId: string): EffectModule | undefined {
      return byPair.get(pairKey(bindingId, capabilityId));
    },
  });
}
