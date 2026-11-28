// FP50-command-layer-fixes §6 item 4 (B4b) — the single-instance capability
// family rule.
//
// The composition draws only the FIRST invocation of some in-shot families
// (`firstEffectOf` is `effects.find`), so a second invocation of such a family is
// silently dead. This module names the closed set of those families and provides
// the two internal helpers the Agent Facade uses to make a repeated call
// deterministic:
//
//   * `replaceFamilyInvocation` — a tool call (`camera_move` / `transition`)
//     REPLACES the existing invocation of the same capability id in place, so the
//     batch handed to the resolver never contains two of a family and the array
//     position is preserved; every other invocation is passed through unchanged.
//   * `assertSingleInstanceFamilies` — a `patch.capability` carrying two or more
//     invocations of one single-instance family is refused before any write with a
//     typed `CommandValidationError` (`CAPABILITY_FAMILY_DUPLICATE`).
//
// `content.*`, `narration.speak` and every other id are multi-instance and are
// untouched. Not exported from the package root (internal to the facade).
import { CommandValidationError } from "../commands/errors.js";
import type { CapabilityInvocationEntity } from "../commands/types.js";

/**
 * The in-shot capability families that are SINGLE-INSTANCE: a Shot carries at
 * most one invocation of each, because the composition draws only the first.
 */
export const SINGLE_INSTANCE_CAPABILITY_FAMILIES = ["camera.move", "transition"] as const;

const SINGLE_INSTANCE_FAMILY_SET: ReadonlySet<string> = new Set(
  SINGLE_INSTANCE_CAPABILITY_FAMILIES,
);

/** True when `capabilityId` names a single-instance family. */
export function isSingleInstanceFamily(capabilityId: string): boolean {
  return SINGLE_INSTANCE_FAMILY_SET.has(capabilityId);
}

/**
 * Refuse (before any write) a `patch.capability` that carries two or more
 * invocations of one single-instance family. Issue paths name every offending
 * array index as a JSON pointer (`/capability/<i>`), in the FP48
 * `CONTENT_PARAM_*` refusal style.
 */
export function assertSingleInstanceFamilies(
  capability: readonly CapabilityInvocationEntity[] | undefined,
): void {
  if (capability === undefined) {
    return;
  }
  const indicesByFamily = new Map<string, number[]>();
  capability.forEach((invocation, index) => {
    if (!isSingleInstanceFamily(invocation.capabilityId)) {
      return;
    }
    const indices = indicesByFamily.get(invocation.capabilityId);
    if (indices === undefined) {
      indicesByFamily.set(invocation.capabilityId, [index]);
    } else {
      indices.push(index);
    }
  });
  const issues: string[] = [];
  for (const [capabilityId, indices] of indicesByFamily) {
    if (indices.length < 2) {
      continue;
    }
    for (const index of indices) {
      issues.push(
        `/capability/${index}: CAPABILITY_FAMILY_DUPLICATE: ${capabilityId} is a ` +
          `single-instance family and appears ${indices.length} times; a shot may carry at most ` +
          "one invocation of it",
      );
    }
  }
  if (issues.length > 0) {
    throw new CommandValidationError("updateShot", issues);
  }
}

/**
 * Return `current` with the invocation of the same capability id REPLACED in
 * place by `invocation` (position preserved, every other entry untouched), or
 * `invocation` appended when the family is absent. Used by the `camera_move` /
 * `transition` tools so a repeated call replaces rather than duplicates.
 */
export function replaceFamilyInvocation(
  current: readonly CapabilityInvocationEntity[],
  invocation: CapabilityInvocationEntity,
): CapabilityInvocationEntity[] {
  const index = current.findIndex(
    (existing) => existing.capabilityId === invocation.capabilityId,
  );
  if (index === -1) {
    return [...current, invocation];
  }
  const next = [...current];
  next[index] = invocation;
  return next;
}
