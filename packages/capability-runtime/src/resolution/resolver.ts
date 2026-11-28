// Capability resolver factory (N03-04-capability-resolution-validation).
//
// `createCapabilityResolver` binds the pure resolution logic (./resolve.ts) to
// the single sanctioned write channel (a {@link CapabilityWritePort}, structurally
// the N02-06 Project Command API) and to a per-Shot strict FIFO queue
// (./serialize.ts).
//
// Single-writer constraint (docs/construction/ARCHITECTURE.md §7-1): Core
// serializes all Capability calls. `resolveBatchSerialized` is the ONLY batch
// entry; there is deliberately no concurrent or parallel variant and no
// concurrency-resolution engine (node doc §6/§8/§9). A batch for one Shot is
// resolved and written without interleaving due to the per-Shot queue key.
//
// All-or-nothing (node doc §6.3): the batch is validated first; if any
// invocation is rejected, NO write is performed, so no partial Project state is
// produced (ARCHITECTURE.md §2.1 AI-02 single truth). Writes go exclusively
// through the injected port — this module never touches
// `@motion/project-store` (node doc §6.2/§8).

import type {
  CapabilityInvocation,
  CapabilityResolver,
  CapabilityResolverConfig,
  ResolutionResult,
  ValidationError,
} from "./contract.js";
import { buildResolutionManifest } from "./manifest.js";
import {
  deriveInvocationId,
  resolveCapabilityInvocation,
  resolveInvocationAgainstManifest,
} from "./resolve.js";
import { createSerialQueue } from "./serialize.js";

const ABORT_ERROR: ValidationError = Object.freeze({
  path: "batch",
  message:
    "batch aborted before this invocation was resolved: an earlier invocation " +
    "was rejected and the batch is fail-closed (no partial write)",
});

/**
 * Create a capability resolver.
 *
 * The returned resolver's `resolveCapabilityInvocation` is pure.
 * `resolveBatchSerialized(shotId, invocations)` runs strictly serialized per
 * `shotId` and writes the accepted batch through `writePort` exactly once.
 */
export function createCapabilityResolver(
  config: CapabilityResolverConfig,
): CapabilityResolver {
  const writePort = config.writePort;
  const runExclusive = createSerialQueue();

  return {
    resolveCapabilityInvocation,

    resolveBatchSerialized(
      shotId: string,
      invocations: readonly CapabilityInvocation[],
    ): Promise<readonly ResolutionResult[]> {
      return runExclusive(shotId, async () => {
        const manifest = buildResolutionManifest();
        const results: ResolutionResult[] = [];
        let rejected = false;

        for (const [index, invocation] of invocations.entries()) {
          if (rejected) {
            results.push(
              Object.freeze({
                invocationId: deriveInvocationId(invocation, index),
                status: "rejected" as const,
                errors: Object.freeze([ABORT_ERROR]),
              }),
            );
            continue;
          }

          const result = resolveInvocationAgainstManifest(
            invocation,
            deriveInvocationId(invocation, index),
            manifest,
          );
          results.push(result);
          if (result.status === "rejected") {
            rejected = true;
          }
        }

        if (!rejected && invocations.length > 0) {
          await writePort.updateShot({
            shotId,
            patch: { capability: invocations },
          });
        }

        return Object.freeze(results);
      });
    },
  };
}
