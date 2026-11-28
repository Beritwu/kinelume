// FP52-motion-scene-evaluator migration 018-shot-scene-binding: the
// append-only Shot↔Scene binding table.
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-V2-SCENE-001.md
// and docs/construction/architecture-changes/ACR-SCENE-STUDIO-001.md.
import type { Migration } from "./types.js";

export const migration018ShotSceneBinding: Migration = {
  version: 18,
  name: "018-shot-scene-binding",
  sql: `
CREATE TABLE shot_scene_bindings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id),
  shot_id TEXT NOT NULL REFERENCES shots(id),
  revision_id TEXT NOT NULL REFERENCES project_revisions(revision_id),
  scene_ref TEXT NOT NULL REFERENCES cas_objects(content_hash),
  scene_version TEXT NOT NULL,
  scene_bytes INTEGER NOT NULL CHECK (scene_bytes > 0),
  created_at TEXT NOT NULL,
  CHECK (
    length(scene_ref) = 71
    AND substr(scene_ref, 1, 7) = 'sha256:'
    AND substr(scene_ref, 8) NOT GLOB '*[^0-9a-f]*'
  ),
  UNIQUE (project_id, shot_id, revision_id, scene_ref)
);

CREATE INDEX shot_scene_bindings_shot
  ON shot_scene_bindings (project_id, shot_id, revision_id);
`,
};
