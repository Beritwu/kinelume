// FP48-production-component-wiring — the FP36 pack manifest built from the FP37
// content-component pack (ACR-FACTORY-FP48-001 §6 item 5; FP48 node §10 items 7 and 11).
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  assertPackManifest,
  createCapabilityPackHost,
  CapabilityPackError,
} from "@motion/core/pack-manifest";
import { selectEntry } from "@motion/core/toolhost";
import {
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { describe, expect, it } from "vitest";

import {
  CONTENT_COMPONENT_PACK_CHECK_REF,
  buildContentComponentPackManifest,
} from "./content-component-pack.js";
import {
  CAPTION_BURN_IN_TOOLHOST_ID,
  buildCaptionBurnInToolHostEntry,
} from "./caption-burn-in-entry.js";

const CONTENT_IDS = [
  "content.code",
  "content.terminal",
  "content.chart",
  "content.architecture",
  "content.image",
  "content.css3d",
] as const;

describe("FP48 content-component pack manifest", () => {
  it("validates and declares six wired components with the proving check", () => {
    const manifest = assertPackManifest(buildContentComponentPackManifest());
    expect(manifest.packId).toBe("content-component-pack-v1");
    expect(manifest.tools).toEqual([]);
    expect(manifest.components.map((c) => c.id).sort()).toEqual([...CONTENT_IDS].sort());
    for (const component of manifest.components) {
      expect(component.implementationStatus).toBe("wired");
      expect(component.checks).toContain("fp48.production.content-components.frame-purity");
      expect(component.deterministic).toBe(true);
    }
    expect(manifest.checks.map((c) => c.ref)).toContain(CONTENT_COMPONENT_PACK_CHECK_REF);
  });

  it("installs through the FP36 pack host and lists six implemented components", () => {
    const host = createCapabilityPackHost();
    const receipt = host.installPack(buildContentComponentPackManifest());
    expect([...receipt.installedEntryIds].sort()).toEqual([...CONTENT_IDS].sort());
    const listed = host.listCapabilities().filter((c) => c.selectable);
    expect(listed.map((c) => c.id).sort()).toEqual([...CONTENT_IDS].sort());
    // Uninstall works when no revision references the components.
    expect(() => host.uninstallPack("content-component-pack-v1")).not.toThrow();
    expect(host.listCapabilities()).toEqual([]);
  });

  it("FP49 item 8: the burn-in caption component is a DIRECT FP35 entry (not a pack member) and is selectable", () => {
    const host = createCapabilityPackHost();
    const receipt = host.installPack(buildContentComponentPackManifest());
    expect(receipt.installedEntryIds).not.toContain(CAPTION_BURN_IN_TOOLHOST_ID);
    host.registry.registerEntry(buildCaptionBurnInToolHostEntry());
    expect(host.registry.has(CAPTION_BURN_IN_TOOLHOST_ID)).toBe(true);
    const selection = selectEntry(host.registry, { requiresCapability: CAPTION_BURN_IN_TOOLHOST_ID });
    expect(selection.matched).toBe(true);
    expect(selection.entryId).toBe(CAPTION_BURN_IN_TOOLHOST_ID);
  });

  it("FP48-AUDIT-004: refuses to uninstall while a render revision references a selected component", () => {
    const dir = mkdtempSync(join(tmpdir(), "fp48-pack-ref-"));
    const casRoot = join(dir, "cas");
    mkdirSync(casRoot, { recursive: true });
    let connection: ProjectStoreConnection | undefined;
    try {
      connection = openProjectStore(join(dir, "store.sqlite"));
      runMigrations(connection);
      const projectId = "proj-fp48-pack";
      const revisionId = "rev-fp48-pack";
      connection.db
        .prepare(
          "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
        )
        .run(projectId, "0.1", "{}", 7);
      connection.db
        .prepare(
          "INSERT INTO project_revisions " +
            "(revision_id, project_id, parent_revision_id, snapshot_json, created_at) " +
            "VALUES (?, ?, NULL, ?, ?)",
        )
        .run(revisionId, projectId, "{}", "2026-10-18T00:00:00.000Z");

      const host = createCapabilityPackHost({ connection });
      host.installPack(buildContentComponentPackManifest());

      // The production render path selects the mounted component and records the
      // FP35 selection provenance (CAS record + `renderer_toolchain` edge). This
      // is the exact call root.ts makes per rendered content layer.
      const selection = selectEntry(
        host.registry,
        { requiresCapability: "content.code" },
        {
          persist: {
            connection,
            casRoot,
            revisionId,
            renderJobId: `fp48-content:${projectId}:shot-1:content.code`,
            toolchainVersion: "node-test",
            recordedAt: "2026-10-18T00:00:00.000Z",
          },
        },
      );
      expect(selection.matched).toBe(true);
      expect(selection.provenanceRef).toMatch(/^sha256:[0-9a-f]{64}$/);

      let thrown: unknown = null;
      try {
        host.uninstallPack("content-component-pack-v1");
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(CapabilityPackError);
      expect((thrown as CapabilityPackError).code).toBe("PACK_REFERENCED_BY_REVISION");
      // Nothing was removed.
      expect(host.registry.has("content.code")).toBe(true);
      expect(host.installedPackIds()).toEqual(["content-component-pack-v1"]);
    } finally {
      connection?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
