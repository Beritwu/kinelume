// Resolution-side capability manifest assembly
// (N03-04-capability-resolution-validation).
//
// The resolver decides a `CapabilityInvocation`'s structural kind from a
// `CapabilityManifest` entry (`ARCHITECTURE.md` §2.2 AI-08; node doc §6.1), then
// delegates parameter-level checking to the N03-02 Primitive registry or the
// N03-03 Pattern registry. The registries are populated only through the N03-01
// manifest gate, so the manifest below is derived from exactly those registered
// families: it is the same static registration surface, assembled at call time
// rather than re-declared.
//
// This is build-time/static data with no filesystem, environment, or network
// side effects and no hot reload (`05-capability-runtime-evaluation.md` §4.2
// 「注册」row).

import type {
  CapabilityManifest,
  CapabilityManifestEntry,
} from "../manifest/index.js";
import { defaultImplementationStatus } from "../manifest/implementation-status.js";
import { getPrimitive, listPrimitiveIds } from "../primitives/index.js";
import { getPattern, listPatternIds } from "../patterns/index.js";

/**
 * Assemble the resolution manifest from the live registries.
 *
 * Each registered Primitive becomes one `kind: "primitive"` entry and each
 * registered Pattern one `kind: "pattern"` entry; `id`/`version` are taken from
 * the registered definition, so they match the frozen IR
 * `CapabilityInvocation.capabilityId`/`.version` shapes without any field
 * mapping. Pattern and Primitive share the capability id namespace; the
 * registries already forbid an id clash, so entry order (primitives first,
 * then patterns) is deterministic and never produces a duplicate key.
 */
export function buildResolutionManifest(): CapabilityManifest {
  const entries: CapabilityManifestEntry[] = [];

  for (const id of listPrimitiveIds()) {
    const definition = getPrimitive(id);
    if (definition === undefined) continue;
    entries.push({
      id,
      kind: "primitive",
      version: definition.version,
      definitionRef: `capability:primitive/${id}`,
      implementationStatus: defaultImplementationStatus(id),
    });
  }

  for (const id of listPatternIds()) {
    const definition = getPattern(id);
    if (definition === undefined) continue;
    entries.push({
      id,
      kind: "pattern",
      version: definition.version,
      definitionRef: `capability:pattern/${id}`,
      implementationStatus: defaultImplementationStatus(id),
    });
  }

  return { schemaVersion: "0.1", entries };
}

/**
 * Look up the manifest entry for a capability id.
 *
 * Returns `undefined` when the id is not a registered capability family — the
 * resolver treats that as a fail-closed rejection (node doc §11.2).
 */
export function findManifestEntry(
  manifest: CapabilityManifest,
  capabilityId: string,
): CapabilityManifestEntry | undefined {
  return manifest.entries.find((entry) => entry.id === capabilityId);
}
