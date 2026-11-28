// FP28-asset-schema-media-cas — cross-process restart reader.
//
// Plain JavaScript (no TypeScript import); it opens the SQLite file a different
// process wrote, reads the extended Asset row for a project + content hash, reads
// the CAS object bytes from disk, re-hashes them, and prints the observed facts as
// JSON. Importing nothing from the workspace keeps this a genuine separate-process
// check of on-disk durability, not a re-run of the same code.
//
// Usage: node media-restart-child.mjs <dbPath> <casRoot> <projectId> <ref>
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [dbPath, casRoot, projectId, ref] = process.argv.slice(2);

function emit(payload) {
  process.stdout.write(JSON.stringify(payload));
}

const db = new DatabaseSync(dbPath, { readOnly: true });
try {
  const asset = db
    .prepare("SELECT project_id, kind, media_type, size_bytes FROM assets WHERE project_id = ? AND id = ?")
    .get(projectId, ref);
  if (asset === undefined) {
    emit({ error: "asset-not-found" });
    process.exit(2);
  }
  const object = db
    .prepare("SELECT size_bytes, fs_relative_path FROM cas_objects WHERE content_hash = ?")
    .get(ref);
  if (object === undefined) {
    emit({ error: "cas-object-missing" });
    process.exit(3);
  }
  const bytes = readFileSync(join(casRoot, object.fs_relative_path));
  const recomputed = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  emit({
    projectId: asset.project_id,
    ref,
    sizeBytes: object.size_bytes,
    recomputed,
    mediaType: asset.media_type,
  });
} finally {
  db.close();
}
