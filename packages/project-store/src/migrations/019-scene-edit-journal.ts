// ACR-SCENE-STUDIO-001 (ST-06 / ST-08): Durable Scene edit journal, AI landing base
// tracking, per-shot layer epochs + redo stack, and opId idempotency receipts.
import type { Migration } from "./types.js";

export const migration019SceneEditJournal: Migration = {
  version: 19,
  name: "019-scene-edit-journal",
  sql: `
CREATE TABLE scene_edit_journal (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id),
  shot_id TEXT NOT NULL REFERENCES shots(id),
  composition_id TEXT NOT NULL,
  op_id TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('human', 'ai', 'system')),
  group_id TEXT NOT NULL,
  base_revision_id TEXT NOT NULL REFERENCES project_revisions(revision_id),
  result_revision_id TEXT NOT NULL REFERENCES project_revisions(revision_id),
  recs_json TEXT NOT NULL,
  epochs_json TEXT NOT NULL,
  overridden_json TEXT,
  undoes_op_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, op_id)
);

CREATE INDEX scene_edit_journal_shot_seq
  ON scene_edit_journal (project_id, shot_id, seq);

CREATE TABLE scene_ai_bases (
  project_id TEXT NOT NULL REFERENCES projects(id),
  shot_id TEXT NOT NULL REFERENCES shots(id),
  revision_id TEXT NOT NULL REFERENCES project_revisions(revision_id),
  scene_ref TEXT NOT NULL REFERENCES cas_objects(content_hash),
  updated_at TEXT NOT NULL,
  CHECK (
    length(scene_ref) = 71
    AND substr(scene_ref, 1, 7) = 'sha256:'
    AND substr(scene_ref, 8) NOT GLOB '*[^0-9a-f]*'
  ),
  PRIMARY KEY (project_id, shot_id)
);

CREATE TABLE scene_shot_state (
  project_id TEXT NOT NULL REFERENCES projects(id),
  shot_id TEXT NOT NULL REFERENCES shots(id),
  epochs_json TEXT NOT NULL,
  redo_stack_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, shot_id)
);

CREATE TABLE scene_op_receipts (
  project_id TEXT NOT NULL REFERENCES projects(id),
  op_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, op_id)
);
`,
};
