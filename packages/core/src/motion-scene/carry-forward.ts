// FP52 §6 item 6 (Q11 = B): carry scene bindings to the next head inside the
// Core commit commands' own transaction.
//
// The helper is deliberately NOT re-exported from `motion-scene/index.ts`: it
// imports the project-store binding primitive, and the generated host document
// must stay free of store code.
import type { ProjectStoreConnection } from "@motion/project-store";
import { copySceneBindingsToRevision, type SceneBindingPair } from "@motion/project-store";

import { MOTION_SCENE_SCENE_REF_PATTERN } from "./constants.js";
import { MOTION_SCENE_CAPABILITY_ID } from "./types.js";

interface MarkerInvocation {
  readonly capabilityId?: unknown;
  readonly params?: unknown;
}

interface SnapshotShot {
  readonly id?: unknown;
  readonly capability?: readonly MarkerInvocation[];
}

interface SnapshotShape {
  readonly shots?: readonly SnapshotShot[];
}

/**
 * Every valid `motion.scene` marker in the snapshot as a (shot, sceneRef) pair.
 * A malformed marker names no ref (the render refuses it fail-closed); it is not
 * a reason for the commit itself to fail. Duplicates collapse to one pair.
 */
export function sceneBindingPairsOfSnapshot(snapshot: unknown): SceneBindingPair[] {
  const shape = snapshot as SnapshotShape;
  const pairs = new Map<string, SceneBindingPair>();
  for (const shot of shape.shots ?? []) {
    if (typeof shot.id !== "string") {
      continue;
    }
    for (const invocation of shot.capability ?? []) {
      if (invocation.capabilityId !== MOTION_SCENE_CAPABILITY_ID) {
        continue;
      }
      const params = invocation.params;
      if (typeof params !== "object" || params === null) {
        continue;
      }
      const record = params as Record<string, unknown>;
      if (record.kind !== "scene-ref" || typeof record.sceneRef !== "string") {
        continue;
      }
      if (!MOTION_SCENE_SCENE_REF_PATTERN.test(record.sceneRef)) {
        continue;
      }
      pairs.set(`${shot.id}\u0000${record.sceneRef}`, {
        shotId: shot.id,
        sceneRef: record.sceneRef,
      });
    }
  }
  return [...pairs.values()];
}

/**
 * Copy the previous head's bindings for every marker in `snapshot` to
 * `toRevisionId`. A pair with no row at `fromRevisionId` is left unbound. Must be
 * called inside the commit transaction; a throw rolls back the revision, the
 * head move and every copied row together.
 */
export function carrySceneBindings(
  connection: ProjectStoreConnection,
  projectId: string,
  fromRevisionId: string | null,
  toRevisionId: string,
  snapshot: unknown,
): number {
  if (fromRevisionId === null) {
    return 0;
  }
  const pairs = sceneBindingPairsOfSnapshot(snapshot);
  if (pairs.length === 0) {
    return 0;
  }
  return copySceneBindingsToRevision(connection, projectId, fromRevisionId, toRevisionId, pairs);
}
