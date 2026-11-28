// FP52 §6 item 14: the pure reachability query handed to FP53.
//
// A Scene ref is reachable when either a `shot_scene_bindings` row names it or a
// `motion.scene` marker names it in ANY revision snapshot or live capability row
// (across all projects, because `cas_objects` is global). This module only
// reads; it never deletes a CAS byte (Q14 = B; collection is FP53).
import type { ProjectStoreConnection } from "@motion/project-store";

import { MOTION_SCENE_CAPABILITY_ID } from "./types.js";

interface SnapshotShape {
  readonly shots?: readonly {
    readonly capability?: readonly {
      readonly capabilityId?: unknown;
      readonly params?: unknown;
    }[];
  }[];
}

function markerRef(params: unknown): string | null {
  if (typeof params !== "object" || params === null) {
    return null;
  }
  const record = params as Record<string, unknown>;
  return record.kind === "scene-ref" && typeof record.sceneRef === "string"
    ? record.sceneRef
    : null;
}

export function listReachableSceneRefs(connection: ProjectStoreConnection): string[] {
  const refs = new Set<string>();

  const bindingRows = connection.db
    .prepare("SELECT DISTINCT scene_ref FROM shot_scene_bindings")
    .all() as unknown as Array<{ scene_ref: string }>;
  for (const row of bindingRows) {
    refs.add(row.scene_ref);
  }

  const revisionRows = connection.db
    .prepare("SELECT snapshot_json FROM project_revisions")
    .all() as unknown as Array<{ snapshot_json: string }>;
  for (const row of revisionRows) {
    let snapshot: SnapshotShape;
    try {
      snapshot = JSON.parse(row.snapshot_json) as SnapshotShape;
    } catch {
      continue;
    }
    for (const shot of snapshot.shots ?? []) {
      for (const invocation of shot.capability ?? []) {
        if (invocation.capabilityId !== MOTION_SCENE_CAPABILITY_ID) {
          continue;
        }
        const ref = markerRef(invocation.params);
        if (ref !== null) {
          refs.add(ref);
        }
      }
    }
  }

  const liveRows = connection.db
    .prepare("SELECT params_json FROM capability_invocations WHERE capability_id = ?")
    .all(MOTION_SCENE_CAPABILITY_ID) as unknown as Array<{ params_json: string }>;
  for (const row of liveRows) {
    try {
      const ref = markerRef(JSON.parse(row.params_json) as unknown);
      if (ref !== null) {
        refs.add(ref);
      }
    } catch {
      // A malformed row names no ref; the render path refuses it separately.
    }
  }

  return [...refs].sort();
}
