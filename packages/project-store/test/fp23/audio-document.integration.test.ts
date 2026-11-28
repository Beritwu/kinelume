// FP23-audio-document-model — real-SQLite integration evidence
// (ACR-FACTORY-FP23-001 section 6; node document section 10).
//
// Covers, on a real SQLite(WAL) store plus the real CAS byte store:
//   * round trip of an AudioDocument through storage and a reopen;
//   * migration 013 applied on a COPY of an existing (version-12) database;
//   * the invalid-document negatives never reach storage;
//   * an audio edit creates a distinct revision and an AI-16 head rollback
//     restores the earlier AudioDocument;
//   * a genuine cross-process read of the same database (gated behind AUDIO_E2E=1
//     so the default suite does not spawn processes; run separately per the run
//     prompt).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AudioDocumentError,
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  computeRevisionId,
  getAudioDocument,
  getAudioDocumentRef,
  getLatestRevision,
  insertRevision,
  openProjectStore,
  putAudioDocument,
  runMigrations,
  upsertProjectHead,
  type AudioDocument,
  type ProjectSnapshot,
  type ProjectStoreConnection,
} from "../../src/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHILD_SCRIPT = join(HERE, "audio-restart-child.mjs");
const E2E = process.env["AUDIO_E2E"] === "1";

const PROJECT_ID = "proj-fp23";
const REF_A = `sha256:${"a".repeat(64)}`;
const REF_B = `sha256:${"b".repeat(64)}`;
const LEGACY_REVISION_ID = `sha256:${"c".repeat(64)}`;

const SNAPSHOT: ProjectSnapshot = {
  schemaVersion: "0.1",
  id: PROJECT_ID,
  composition: { width: 1920, height: 1080, fps: 30, durationInFrames: 120 },
  seed: 42,
  assets: [],
  shots: [],
};

function documentWith(id: string, sourceRef: string): AudioDocument {
  return {
    schemaVersion: "0.1",
    tracks: [
      {
        id,
        kind: "narration",
        clips: [{ sourceRef, startFrame: 0, durationInFrames: 90, gain: 1 }],
      },
    ],
  };
}

let tempDir: string;
let casRoot: string;

function storePath(name: string): string {
  return join(tempDir, `${name}.sqlite`);
}

function openMigrated(name: string): ProjectStoreConnection {
  const connection = openProjectStore(storePath(name));
  runMigrations(connection);
  connection.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(PROJECT_ID, "0.1", "{}", 42);
  return connection;
}

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof AudioDocumentError) {
      return error.code;
    }
    throw error;
  }
  throw new Error("expected the call to throw AudioDocumentError");
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp23-audio-"));
  casRoot = join(tempDir, "cas");
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP23 AudioDocument store (real SQLite + real CAS bytes)", () => {
  it("round-trips a document through storage and a reopen, resolving the same ref on the revision", () => {
    const path = storePath("roundtrip");
    let connection = openMigrated("roundtrip");
    const document = documentWith("narration-1", REF_A);
    const admission = putAudioDocument(connection, casRoot, { projectId: PROJECT_ID, document });
    expect(admission.ref).toMatch(/^sha256:[0-9a-f]{64}$/);

    const revision = insertRevision(connection, {
      projectId: PROJECT_ID,
      snapshot: SNAPSHOT,
      audioDocumentRef: admission.ref,
    });
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(revision.revisionId);

    const resolved = getAudioDocument(connection, casRoot, {
      projectId: PROJECT_ID,
      revisionId: revision.revisionId,
    });
    expect(resolved.ref).toBe(admission.ref);
    expect(resolved.document).toEqual(document);
    connection.close();

    // Reopen the same on-disk database: the ref still resolves to identical content.
    connection = openProjectStore(path);
    try {
      const restarted = runMigrations(connection);
      expect(restarted.applied).toEqual([]);
      const again = getAudioDocument(connection, casRoot, {
        projectId: PROJECT_ID,
        revisionId: revision.revisionId,
      });
      expect(again.ref).toBe(admission.ref);
      expect(again.document).toEqual(document);
    } finally {
      connection.close();
    }
  });

  it("applies migration 013 on a copy of an existing version-12 database, preserving rows", () => {
    const sourcePath = storePath("existing-v10");
    const existing = openProjectStore(sourcePath);
    try {
      const legacy = runMigrations(
        existing,
        MIGRATIONS.filter((migration) => migration.version <= 12),
      );
      expect(legacy.toVersion).toBe(12);
      existing.db
        .prepare(
          "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
        )
        .run(PROJECT_ID, "0.1", "{}", 42);
      // A pre-existing revision written before the column existed (raw SQL: the
      // version-12 schema has no audio_document_ref column yet).
      existing.db
        .prepare(
          "INSERT INTO project_revisions " +
            "(revision_id, project_id, parent_revision_id, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(LEGACY_REVISION_ID, PROJECT_ID, null, "{}", "2026-01-01T00:00:00.000Z");
    } finally {
      existing.close();
    }

    const copyPath = storePath("copy-v10");
    copyFileSync(sourcePath, copyPath);

    const copy = openProjectStore(copyPath);
    try {
      const upgraded = runMigrations(copy);
      expect(upgraded.fromVersion).toBe(12);
      expect(upgraded.toVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(LATEST_SCHEMA_VERSION).toBe(27);
      expect(upgraded.applied).toEqual([
        "013-audio-document-revision",
        "014-asset-schema-media-cas",
        "015-shot-boundary-transition",
        "016-caption-track-revision",
        "017-shot-media-binding",
        "018-shot-scene-binding",
        "019-scene-edit-journal",
        "020-brand-kits",
        "021-generation-jobs",
        "022-production-runs",
        "generation-jobs-audio",
        "library-installations",
        "025-shot-library-bindings",
        "026-production-fencing-and-stages",
        "027-extraction-outbox",
      ]);

      const columns = (
        copy.db.prepare("PRAGMA table_info(project_revisions)").all() as unknown as Array<{
          name: string;
        }>
      ).map((row) => row.name);
      expect(columns).toContain("audio_document_ref");

      // The pre-existing revision is untouched and references no audio document.
      expect(getAudioDocumentRef(copy, PROJECT_ID, LEGACY_REVISION_ID)).toBeNull();
      const projectRow = copy.db.prepare("SELECT id FROM projects WHERE id = ?").get(PROJECT_ID) as
        { id: string } | undefined;
      expect(projectRow?.id).toBe(PROJECT_ID);
    } finally {
      copy.close();
    }
  });

  it("rejects every invalid document before any byte is stored", () => {
    const connection = openMigrated("negatives");
    try {
      const countObjects = (): number =>
        (connection.db.prepare("SELECT COUNT(*) AS n FROM cas_objects").get() as { n: number }).n;

      const cases: Array<{ readonly doc: unknown; readonly code: string }> = [
        {
          doc: {
            schemaVersion: "0.1",
            tracks: [{ id: "t", kind: "speech", clips: [] }],
          },
          code: "unknown-track-kind",
        },
        {
          doc: {
            schemaVersion: "0.1",
            tracks: [
              {
                id: "t",
                kind: "music",
                clips: [{ sourceRef: REF_A, startFrame: 0, durationInFrames: -5, gain: 1 }],
              },
            ],
          },
          code: "invalid-duration",
        },
        {
          doc: {
            schemaVersion: "0.1",
            tracks: [
              {
                id: "t",
                kind: "music",
                clips: [{ sourceRef: "asset-1", startFrame: 0, durationInFrames: 5, gain: 1 }],
              },
            ],
          },
          code: "unknown-asset-ref",
        },
        {
          doc: {
            schemaVersion: "0.1",
            tracks: [
              {
                id: "t",
                kind: "effect",
                clips: [
                  { sourceRef: REF_A, startFrame: 0, durationInFrames: 30, gain: 1 },
                  { sourceRef: REF_B, startFrame: 10, durationInFrames: 30, gain: 1 },
                ],
              },
            ],
          },
          code: "overlapping-clips",
        },
        {
          doc: {
            schemaVersion: "0.1",
            tracks: [{ id: "t * 2", kind: "music", clips: [] }],
          },
          code: "expression-string",
        },
      ];

      for (const testCase of cases) {
        expect(
          codeOf(() =>
            putAudioDocument(connection, casRoot, {
              projectId: PROJECT_ID,
              document: testCase.doc,
            }),
          ),
        ).toBe(testCase.code);
      }
      expect(countObjects()).toBe(0);
    } finally {
      connection.close();
    }
  });

  it("rejects an oversized document without storing bytes", () => {
    const connection = openMigrated("oversized");
    try {
      const document = documentWith("narration-1", REF_A);
      expect(
        codeOf(() =>
          putAudioDocument(
            connection,
            casRoot,
            { projectId: PROJECT_ID, document },
            { maxDocumentBytes: 16 },
          ),
        ),
      ).toBe("oversized");
      const objects = (
        connection.db.prepare("SELECT COUNT(*) AS n FROM cas_objects").get() as { n: number }
      ).n;
      expect(objects).toBe(0);
    } finally {
      connection.close();
    }
  });

  it("treats an audio edit as a new revision and restores the earlier document on an AI-16 rollback", () => {
    const connection = openMigrated("rollback");
    try {
      const docA = documentWith("narration-1", REF_A);
      const docB = documentWith("narration-1", REF_B);
      const refA = putAudioDocument(connection, casRoot, {
        projectId: PROJECT_ID,
        document: docA,
      }).ref;
      const refB = putAudioDocument(connection, casRoot, {
        projectId: PROJECT_ID,
        document: docB,
      }).ref;

      const revA = insertRevision(connection, {
        projectId: PROJECT_ID,
        snapshot: SNAPSHOT,
        audioDocumentRef: refA,
      });
      const revB = insertRevision(connection, {
        projectId: PROJECT_ID,
        snapshot: SNAPSHOT,
        parentRevisionId: revA.revisionId,
        audioDocumentRef: refB,
      });

      // Same Project + Shots snapshot, different audio document: distinct revisions.
      expect(revA.revisionId).not.toBe(revB.revisionId);
      expect(revA.revisionId).toBe(computeRevisionId(SNAPSHOT, refA));
      expect(getAudioDocumentRef(connection, PROJECT_ID, revA.revisionId)).toBe(refA);
      expect(getAudioDocumentRef(connection, PROJECT_ID, revB.revisionId)).toBe(refB);

      expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(revB.revisionId);
      expect(
        getAudioDocument(connection, casRoot, {
          projectId: PROJECT_ID,
          revisionId: revB.revisionId,
        }).document,
      ).toEqual(docB);

      // AI-16 rollback is a single head-pointer move (no reverse replay).
      upsertProjectHead(connection, { projectId: PROJECT_ID, revisionId: revA.revisionId });
      const head = getLatestRevision(connection, PROJECT_ID);
      expect(head?.revisionId).toBe(revA.revisionId);
      expect(
        getAudioDocument(connection, casRoot, {
          projectId: PROJECT_ID,
          revisionId: head!.revisionId,
        }).document,
      ).toEqual(docA);
    } finally {
      connection.close();
    }
  });

  it("fails closed when a revision references no audio document or does not exist", () => {
    const connection = openMigrated("missing");
    try {
      const revision = insertRevision(connection, { projectId: PROJECT_ID, snapshot: SNAPSHOT });
      expect(getAudioDocumentRef(connection, PROJECT_ID, revision.revisionId)).toBeNull();
      expect(
        codeOf(() =>
          getAudioDocument(connection, casRoot, {
            projectId: PROJECT_ID,
            revisionId: revision.revisionId,
          }),
        ),
      ).toBe("no-audio-document");
      expect(
        codeOf(() =>
          getAudioDocument(connection, casRoot, {
            projectId: PROJECT_ID,
            revisionId: `sha256:${"f".repeat(64)}`,
          }),
        ),
      ).toBe("revision-not-found");
    } finally {
      connection.close();
    }
  });
});

describe.skipIf(!E2E)("FP23 AudioDocument cross-process restart (AUDIO_E2E=1)", () => {
  it("a separate process re-reads the same database and re-hashes the stored document", () => {
    const connection = openMigrated("cross-process");
    const document = documentWith("narration-1", REF_A);
    const admission = putAudioDocument(connection, casRoot, { projectId: PROJECT_ID, document });
    const revision = insertRevision(connection, {
      projectId: PROJECT_ID,
      snapshot: SNAPSHOT,
      audioDocumentRef: admission.ref,
    });
    connection.close();

    const stdout = execFileSync(
      process.execPath,
      [CHILD_SCRIPT, storePath("cross-process"), casRoot, revision.revisionId],
      { encoding: "utf8" },
    );
    const observed = JSON.parse(stdout) as {
      projectId: string;
      ref: string;
      sizeBytes: number;
      recomputed: string;
      document: string;
    };
    expect(observed.projectId).toBe(PROJECT_ID);
    expect(observed.ref).toBe(admission.ref);
    expect(observed.recomputed).toBe(admission.ref);
    expect(observed.sizeBytes).toBe(admission.sizeBytes);
    expect(JSON.parse(observed.document)).toEqual(document);
  });
});
