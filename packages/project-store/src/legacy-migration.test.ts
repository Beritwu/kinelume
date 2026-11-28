// FP09-single-remotion-host — legacy Canvas binding migration tests
// (ACR-FACTORY-C-HOST-001 §6 item 3; node document §10/§11).
//
// Proves, on a real SQLite database (a copy of a v1 database holding a canvas
// binding):
//   * the legacy canvas row is readable BEFORE migration;
//   * the explicit migration converts it to remotion + a canvas-component
//     reference, makes a byte-verifiable backup, and records an audit row;
//   * the backup restores byte-for-byte;
//   * a corrupted backup aborts the migration and leaves the data unchanged;
//   * a NEW canvas write is refused fail-closed.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  LEGACY_RENDERER_WRITE_REJECTED,
  LegacyCanvasMigrationError,
  LegacyRendererWriteError,
  assertRendererBindingWritable,
  migrateLegacyCanvasBindings,
  openProjectStore,
  restoreLegacyCanvasBackup,
  runMigrations,
  type ProjectStoreConnection,
} from "./index.js";

const PROJECT_ID = "legacy-project";
const SHOT_ID = "legacy-project:shot-1";
const CANVAS_REF = `sha256:${"c".repeat(64)}`;
const COMPONENT_REF = `sha256:${"d".repeat(64)}`;
const TARGET = { kind: "canvas-component", ref: COMPONENT_REF, version: "1" };

let tempDir: string;

function sha256File(path: string): string {
  return `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
}

function dbPath(name: string): string {
  return join(tempDir, `${name}.sqlite`);
}

/** A v1 database (schema 10) with one project, one shot and one canvas binding. */
function seedLegacyDatabase(name: string): ProjectStoreConnection {
  const connection = openProjectStore(dbPath(name));
  runMigrations(connection);
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(PROJECT_ID, "0.1", JSON.stringify({ width: 64, height: 64, fps: 30, durationInFrames: 30 }), 7);
  connection.db
    .prepare(
      "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)",
    )
    .run(SHOT_ID, PROJECT_ID, 0, 0, 30);
  connection.db
    .prepare(
      "INSERT INTO renderer_bindings (shot_id, renderer_id, document_kind, document_ref, deterministic_json) " +
        "VALUES (?, ?, ?, ?, NULL)",
    )
    .run(SHOT_ID, "canvas", "canvas-scene", CANVAS_REF);
  return connection;
}

function bindingOf(connection: ProjectStoreConnection): {
  rendererId: string;
  documentKind: string;
  documentRef: string;
} {
  return connection.db
    .prepare(
      "SELECT renderer_id AS rendererId, document_kind AS documentKind, document_ref AS documentRef " +
        "FROM renderer_bindings WHERE shot_id = ?",
    )
    .get(SHOT_ID) as unknown as { rendererId: string; documentKind: string; documentRef: string };
}

function auditCount(connection: ProjectStoreConnection): number {
  const row = connection.db
    .prepare("SELECT COUNT(*) AS n FROM legacy_renderer_migrations")
    .get() as unknown as { n: number };
  return row.n;
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp09-legacy-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP09 §6 item 3 — legacy canvas binding migration", () => {
  it("reads the legacy canvas row BEFORE migration and refuses a NEW canvas write", () => {
    const connection = seedLegacyDatabase("readable");
    try {
      // Readable: the legacy binding is visible as canvas.
      expect(bindingOf(connection).rendererId).toBe("canvas");
      // Writable? No: a new canvas binding is refused fail-closed.
      expect(() => assertRendererBindingWritable("canvas")).toThrow(LegacyRendererWriteError);
      try {
        assertRendererBindingWritable("canvas");
      } catch (error) {
        expect((error as LegacyRendererWriteError).code).toBe(LEGACY_RENDERER_WRITE_REJECTED);
      }
      expect(() => assertRendererBindingWritable("remotion")).not.toThrow();
    } finally {
      connection.close();
    }
  });

  it("converts canvas to remotion + canvas-component with a byte-verifiable backup and audit row", () => {
    const connection = seedLegacyDatabase("convert");
    try {
      const report = migrateLegacyCanvasBindings({ connection, target: TARGET });
      expect(report.converted).toHaveLength(1);
      expect(report.converted[0]).toMatchObject({
        projectId: PROJECT_ID,
        shotId: SHOT_ID,
        fromRendererId: "canvas",
        toRendererId: "remotion",
        documentKind: "canvas-component",
        documentRef: COMPONENT_REF,
      });
      expect(report.verified).toBe(true);

      // The backup exists and its recorded hash matches the file on disk.
      expect(report.backupPath).not.toBeNull();
      if (report.backupPath === null) throw new Error("expected a backup path");
      expect(existsSync(report.backupPath)).toBe(true);
      expect(sha256File(report.backupPath)).toBe(report.backupSha256);

      // The converted binding reads back as remotion + canvas-component.
      const after = bindingOf(connection);
      expect(after.rendererId).toBe("remotion");
      expect(after.documentKind).toBe("canvas-component");
      expect(after.documentRef).toBe(COMPONENT_REF);
      expect(auditCount(connection)).toBe(1);

      // The backup restores byte-for-byte.
      const restored = join(tempDir, "restored.sqlite");
      restoreLegacyCanvasBackup(report.backupPath, restored);
      expect(sha256File(restored)).toBe(report.backupSha256);

      // A second run is a no-op: no canvas binding remains in scope.
      const second = migrateLegacyCanvasBindings({ connection, target: TARGET });
      expect(second.converted).toHaveLength(0);
      expect(second.backupPath).toBeNull();
    } finally {
      connection.close();
    }
  });

  it("aborts with data unchanged when the backup is corrupted", () => {
    const connection = seedLegacyDatabase("corrupt-backup");
    try {
      const before = bindingOf(connection);
      expect(() =>
        migrateLegacyCanvasBindings({
          connection,
          target: TARGET,
          // Test seam: a faulty copy writes garbage where the backup should be.
          copyFile: (_source, destination) => {
            writeFileSync(destination, Buffer.from("corrupted-backup-bytes"));
          },
        }),
      ).toThrow(LegacyCanvasMigrationError);

      // Data is unchanged: still a canvas binding, no audit row.
      expect(bindingOf(connection)).toEqual(before);
      expect(auditCount(connection)).toBe(0);
    } finally {
      connection.close();
    }
  });

  it("only converts the scoped project and leaves other projects untouched", () => {
    const connection = seedLegacyDatabase("scoped");
    try {
      const report = migrateLegacyCanvasBindings({
        connection,
        target: TARGET,
        projectId: "some-other-project",
      });
      expect(report.converted).toHaveLength(0);
      expect(report.backupPath).toBeNull();
      expect(bindingOf(connection).rendererId).toBe("canvas");
      expect(auditCount(connection)).toBe(0);
    } finally {
      connection.close();
    }
  });
});
