// Built-in static capability manifest (N03-01-capability-manifest-schema).
//
// This is the v1 registration landing point required by the manifest contract
// in ./contract.ts. It is deliberately BUILD-TIME STATIC DATA:
//   - a frozen in-source constant, not a file read from a writable path at
//     runtime, and not a remote fetch;
//   - no watcher, no hot reload, no dynamic loader (node doc §8; §10
//     regression test).
//
// Scope note (node doc §6/§8): this node fills NO real Primitive/Pattern
// business definitions (that is N03-02 / N03-03). The two entries below are
// the minimal self-check examples that let startup validation be exercised
// on both the accept and reject paths; later nodes replace/extend the list
// through this same static registration surface.

import type { CapabilityManifest } from "./contract.js";
import { defaultImplementationStatus } from "./implementation-status.js";

/**
 * The v1 built-in manifest.
 *
 * Contains exactly one `primitive` and one `pattern` self-check entry so that
 * the accept path (`entries.length === 2`) and the kind enum are both
 * demonstrable. `id`/`version` mirror the frozen IR
 * `CapabilityInvocation.capabilityId`/`version` shapes.
 *
 * FP07 sets the honest `implementationStatus` of each entry
 * ({@link defaultImplementationStatus}): the family FP07 wires through the
 * render-time effect seam is `wired`; a family that remains a contract
 * self-check sample is `sample`.
 */
export const BUILTIN_MANIFEST: CapabilityManifest = Object.freeze({
  schemaVersion: "0.1",
  entries: Object.freeze([
    Object.freeze({
      id: "camera.move",
      kind: "primitive",
      version: "1.0.0",
      definitionRef: "capability:primitive/camera.move",
      implementationStatus: defaultImplementationStatus("camera.move"),
    }),
    Object.freeze({
      id: "reveal.fade-in",
      kind: "pattern",
      version: "1.0.0",
      definitionRef: "capability:pattern/reveal.fade-in",
      implementationStatus: defaultImplementationStatus("reveal.fade-in"),
    }),
  ]),
});

/**
 * Load the static capability manifest.
 *
 * Returns the build-time frozen constant by reference — a pure accessor with
 * no filesystem, environment, or network side effects, and therefore no
 * hot-reload surface. N03-02 (Primitive registry) and N03-03 (Pattern
 * registry) call this at startup.
 */
export function loadManifest(): CapabilityManifest {
  return BUILTIN_MANIFEST;
}
