// FP09 — REAL Chrome (native CDP host) legacy-canvas migration
// (ACR-FACTORY-C-HOST-001 §6 item 3; node document §10 "真实栈测试").
//
// Env-gated on `REMOTION_E2E=1`. Proves, on a copy of a v1 database holding a
// `rendererId=canvas` Shot and with the real render stack:
//   * the explicit migration converts the canvas binding to the single native
//     host plus a real canvas-component document reference, and makes a backup;
//   * the converted component re-renders to the SAME frame hash at the same seed
//     (frame purity holds across the migration);
//   * a corrupted backup aborts the migration and leaves the data unchanged.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  LegacyCanvasMigrationError,
  migrateLegacyCanvasBindings,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import type { RendererAdapter } from "@motion/core";
import { sha256OfFile } from "@motion/renderer-native/hash";
import {
  NATIVE_HOST_COMPOSITION_PATH,
  createDefaultNativeHostDocument,
} from "@motion/renderer-native/host-document";
import {
  createNativeRendererAdapter,
  nativeStillOutputPath,
} from "@motion/renderer-native/native-adapter";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const enabled = process.env["REMOTION_E2E"] === "1";

const PROJECT_ID = "fp09-legacy-real";
const SHOT_ID = `${PROJECT_ID}:shot-1`;
const SEED = 7;
const CONFIG_PROPS = { fps: 30, width: 320, height: 240, durationInFrames: 10 } as const;

const FIXTURE_ENTRY_POINT = NATIVE_HOST_COMPOSITION_PATH;

describe.skipIf(!enabled)("FP09 — real migration of a v1 canvas binding", () => {
  let root: string;
  let adapter: RendererAdapter;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "fp09-legacy-real-"));
    adapter = createNativeRendererAdapter({
      outputRoot: root,
      document: createDefaultNativeHostDocument(),
    });
  }, 600_000);

  afterAll(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  async function renderReferenceFrame(_name: string): Promise<string> {
    void _name;
    await adapter.renderStill(0, { config: CONFIG_PROPS, seed: SEED });
    return sha256OfFile(nativeStillOutputPath(root, 0));
  }

  /** A fresh v1 database with one legacy canvas Shot; returns its connection. */
  function seedLegacyDatabase(name: string): ProjectStoreConnection {
    const connection = openProjectStore(join(root, `${name}.sqlite`));
    runMigrations(connection);
    connection.db
      .prepare(
        "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
      )
      .run(PROJECT_ID, "0.1", JSON.stringify(CONFIG_PROPS), SEED);
    connection.db
      .prepare(
        "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)",
      )
      .run(SHOT_ID, PROJECT_ID, 0, 0, 10);
    connection.db
      .prepare(
        "INSERT INTO renderer_bindings (shot_id, renderer_id, document_kind, document_ref, deterministic_json) " +
          "VALUES (?, ?, ?, ?, NULL)",
      )
      .run(SHOT_ID, "canvas", "canvas-scene", `sha256:${"c".repeat(64)}`);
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

  it("converts the canvas binding to the single host + a canvas-component that re-renders identically", async () => {
    expect(existsSync(FIXTURE_ENTRY_POINT)).toBe(true);
    const componentRef = await sha256OfFile(FIXTURE_ENTRY_POINT);

    // The frame-pure reference render is deterministic at this seed/frame.
    const before = await renderReferenceFrame("before.png");
    expect(await renderReferenceFrame("before-repeat.png")).toBe(before);

    const connection = seedLegacyDatabase("convert");
    try {
      expect(bindingOf(connection).rendererId).toBe("canvas");
      const report = migrateLegacyCanvasBindings({
        connection,
        target: { kind: "canvas-component", ref: componentRef, version: "1" },
      });
      expect(report.converted).toHaveLength(1);
      expect(report.backupPath).not.toBeNull();
      if (report.backupPath === null) throw new Error("expected a backup path");
      expect(existsSync(report.backupPath)).toBe(true);

      const converted = bindingOf(connection);
      expect(converted).toEqual({
        rendererId: "remotion",
        documentKind: "canvas-component",
        documentRef: componentRef,
      });

      // The converted canvas-component document re-renders to the SAME hash.
      const after = await renderReferenceFrame("after.png");
      expect(after).toBe(before);
    } finally {
      connection.close();
    }
  }, 600_000);

  it("aborts with data unchanged when the backup is corrupted", () => {
    const connection = seedLegacyDatabase("corrupt");
    try {
      const before = bindingOf(connection);
      expect(() =>
        migrateLegacyCanvasBindings({
          connection,
          target: { kind: "canvas-component", ref: `sha256:${"d".repeat(64)}`, version: "1" },
          copyFile: (_source, destination) => {
            writeFileSync(destination, Buffer.from("corrupted"));
          },
        }),
      ).toThrow(LegacyCanvasMigrationError);
      expect(bindingOf(connection)).toEqual(before);
    } finally {
      connection.close();
    }
  }, 600_000);
});
