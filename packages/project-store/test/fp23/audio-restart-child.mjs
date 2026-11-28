// FP23-audio-document-model — cross-process restart reader.
//
// Plain JavaScript (no TypeScript import); it opens the SQLite file a different
// process wrote, reads the AudioDocument reference off the named revision row,
// reads the CAS object bytes from disk, re-hashes them, and prints the observed
// facts as JSON. Importing nothing from the workspace keeps this a genuine
// separate-process check of on-disk durability, not a re-run of the same code.
//
// Usage: node audio-restart-child.mjs <dbPath> <casRoot> <revisionId>
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [dbPath, casRoot, revisionId] = process.argv.slice(2);

function emit(payload) {
  process.stdout.write(JSON.stringify(payload));
}

const db = new DatabaseSync(dbPath, { readOnly: true });
try {
  const revision = db
    .prepare("SELECT project_id, audio_document_ref FROM project_revisions WHERE revision_id = ?")
    .get(revisionId);
  if (revision === undefined) {
    emit({ error: "revision-not-found" });
    process.exit(2);
  }
  const ref = revision.audio_document_ref;
  if (ref === null) {
    emit({ error: "no-audio-document" });
    process.exit(3);
  }
  const object = db
    .prepare("SELECT size_bytes, fs_relative_path FROM cas_objects WHERE content_hash = ?")
    .get(ref);
  if (object === undefined) {
    emit({ error: "cas-object-missing" });
    process.exit(4);
  }
  const bytes = readFileSync(join(casRoot, object.fs_relative_path));
  const recomputed = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  emit({
    projectId: revision.project_id,
    ref,
    sizeBytes: object.size_bytes,
    recomputed,
    document: bytes.toString("utf8"),
  });
} finally {
  db.close();
}
