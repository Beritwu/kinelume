// N02-04 CAS-lite content addressing — canonical TEXT for open JSON values.
//
// Node document §6.3 requires capability-call params to be canonicalized with the
// N02-03 normalizer before hashing ("复用 N02-03 的 canonical-serialize.ts 工具"),
// and §8 forbids editing any N02-03 delivered file. canonical-serialize.ts
// exports no standalone open-object canonicalizer, but it *does* expose the exact
// rule N02-01/N02-03 froze for open sub-objects: the recursive, lexicographic key
// ordering applied to `CapabilityInvocation.params`.
//
// This module therefore reuses `canonicalizeProjectSnapshot` through that frozen
// params path instead of reimplementing the ordering rule: the minimal wrapper
// below is shaped so the only emitted field carrying our value is `params`.
import { canonicalizeProjectSnapshot } from "../canonical-serialize.js";

interface ParamsWrapper {
  shots: Array<{ capability: Array<{ params?: unknown }> }>;
}

/**
 * Returns the canonical in-memory form of an open JSON value, applying the same
 * recursive lexicographic key ordering N02-03 applies to
 * `CapabilityInvocation.params`. Object keys are sorted deterministically; array
 * element order is preserved because it is semantically meaningful.
 */
export function canonicalizeOpenValue(value: unknown): unknown {
  const wrapperJson = canonicalizeProjectSnapshot({
    shots: [{ capability: [{ capabilityId: "", params: value }] }],
  });
  const wrapper = JSON.parse(wrapperJson) as ParamsWrapper;
  return wrapper.shots[0]?.capability[0]?.params;
}

/** {@link canonicalizeOpenValue} rendered as deterministic JSON text. */
export function canonicalizeOpenJson(value: unknown): string {
  return JSON.stringify(canonicalizeOpenValue(value));
}
