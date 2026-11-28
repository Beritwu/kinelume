// M4 (P4 + P5) — AC-15 (Cross-Project Production Promotion Loop) &
// AC-16 (CC0 Static SVG Source + Compiled PNG Derived Asset + Clean-Env Backup/Restore).
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createCasByteStore,
  createProductionStore,
  getProjectHead,
  openProjectStore,
  runMigrations,
} from "@motion/project-store";
import { afterEach, describe, expect, it } from "vitest";

import { CHARACTER_RIG_COMPONENT_ID, CHARACTER_RIG_FAMILY_V1 } from "../src/character/index.js";
import { createProjectCommandApi } from "../src/commands/index.js";
import {
  computeLibraryPayloadDigest,
  createLocalAssetLibrary,
  type LibraryPackagePayload,
  type LibraryPublicationEnvelope,
} from "../src/library/index.js";
import { runManagedProduction } from "../src/production-lifecycle/index.js";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex",
);
const CC0_SVG_SOURCE = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="24" fill="#38bdf8"/></svg>',
  "utf8",
);

describe("M4 (AC-15 & AC-16) — Cross-Project Promotion Loop, CC0 Static SVG/PNG & Clean Backup/Restore", () => {
  it("promotes a Project 1 production edit to v1.1.0, consumes it in Project 2 with full provenance, and survives clean backup/restore", async () => {
    const dir = makeTempDir("vm-m4-e2e-");
    const dbPath = join(dir, "store.sqlite");
    const casRoot = join(dir, "cas");
    const libRoot = join(dir, "library");

    const conn = openProjectStore(dbPath);
    runMigrations(conn);
    const cas = createCasByteStore(conn, casRoot);
    const lib = createLocalAssetLibrary(libRoot);
    const hostCompat = {
      adapters: [CHARACTER_RIG_COMPONENT_ID, "content.image"],
      rigFamilies: [CHARACTER_RIG_FAMILY_V1],
    };

    let run1Id = "";
    let run2Id = "";
    let svgRef = "";
    let pngRef = "";
    let v110Digest = "";

    try {
      const api = createProjectCommandApi(conn);
      const proj1 = await api.createProject({
        id: "proj-1",
        name: "Project 1 (Author)",
        composition: { width: 1280, height: 720, fps: 30, durationInFrames: 90 },
        seed: 1,
        capabilities: [],
        renderer: { id: "remotion", version: "4.0.533" },
      });
      const proj2 = await api.createProject({
        id: "proj-2",
        name: "Project 2 (Consumer)",
        composition: { width: 1280, height: 720, fps: 30, durationInFrames: 90 },
        seed: 2,
        capabilities: [],
        renderer: { id: "remotion", version: "4.0.533" },
      });

      // 1. Seed CC0 static SVG source + compiled PNG derived asset into CAS & Library (AC-16)
      svgRef = cas.putObject(CC0_SVG_SOURCE).contentHash;
      pngRef = cas.putObject(TINY_PNG).contentHash;
      expect(svgRef).not.toBe(pngRef);

      const staticPayload: LibraryPackagePayload = {
        schemaVersion: 1,
        capabilityId: "content.image",
        defaultParams: { assetHash: pngRef, fit: "contain" },
        dependencies: [
          { ref: svgRef, scope: { kind: "global" }, role: "svg-source", license: "CC0-1.0" },
          { ref: pngRef, scope: { kind: "global" }, role: "png-derived", license: "CC0-1.0" },
        ],
      };
      const staticDigest = computeLibraryPayloadDigest(staticPayload);
      lib.publishPackage({
        pin: { id: "open-peeps-badge", version: "1.0.0", digest: staticDigest },
        kind: "static-asset",
        title: "Open Peeps Badge (CC0)",
        description: "CC0 SVG source + compiled PNG derived asset",
        tags: ["static", "cc0"],
        scope: { kind: "global" },
        provenance: {
          sourceUrl: "https://www.openpeeps.com",
          upstreamRef: "cc0-v1",
          license: "CC0-1.0",
          attribution: "Pablo Stanley (CC0)",
          converterBuild: "vm-svg-png-1.0",
        },
        requires: { adapterId: "content.image" },
        payload: staticPayload,
        proof: {
          candidateDigest: staticDigest,
          passed: true,
          checks: ["decode:png", "visual-qa:poster"],
          verifiedAt: "2026-11-27T10:00:00.000Z",
        },
      });

      // 2. Publish initial character recipe v1.0.0 (`action: "wave"`)
      const v1Payload: LibraryPackagePayload = {
        schemaVersion: 1,
        capabilityId: CHARACTER_RIG_COMPONENT_ID,
        defaultParams: {
          rigFamily: CHARACTER_RIG_FAMILY_V1,
          look: "presenter-slate",
          action: "wave",
          accentColor: "#6366f1",
        },
        dependencies: [],
      };
      const v1Digest = computeLibraryPayloadDigest(v1Payload);
      const v1Env: LibraryPublicationEnvelope = {
        pin: { id: "presenter-explainer", version: "1.0.0", digest: v1Digest },
        kind: "character",
        title: "Presenter Explainer",
        description: "Single-rig presenter character",
        tags: ["character", "explainer"],
        scope: { kind: "global" },
        provenance: {
          sourceUrl: "https://github.com/Beritwu/Beritwu-video-master-src",
          upstreamRef: "m4-base",
          license: "MIT",
          attribution: "Video Master",
        },
        requires: { adapterId: CHARACTER_RIG_COMPONENT_ID, rigFamily: CHARACTER_RIG_FAMILY_V1 },
        payload: v1Payload,
        proof: {
          candidateDigest: v1Digest,
          passed: true,
          checks: ["determinism:random-access", "visual-qa:poster"],
          verifiedAt: "2026-11-27T10:00:00.000Z",
        },
      };
      lib.publishPackage(v1Env);
      lib.installPackage(v1Env.pin, hostCompat);

      // 3. Project 1 applies v1.0.0 with a parameterized edit (`action: "point"`, `#38bdf8`) & produces
      const plan1 = lib.materializeLibraryItem({
        projectId: proj1.id,
        targetShotId: "shot-p1",
        itemPin: v1Env.pin,
        parameters: { action: "point", accentColor: "#38bdf8" },
        expectedHeadRevisionId: getProjectHead(conn, proj1.id)!.revisionId,
      });
      const p1VideoRef = cas.putObject(new TextEncoder().encode("PROJ1-RENDER-MP4")).contentHash;
      const prod1 = await runManagedProduction(
        { connection: conn, casRoot },
        {
          projectId: proj1.id,
          operation: "shot_export",
          context: { callerScope: "workbench", requestToken: "p1-run-1" },
          requestPayload: { plan: plan1.validatedPatch },
          baseRevisionId: plan1.expectedHeadRevisionId,
        },
        {
          prepare: async () => ({
            resolvedSnapshot: {
              appliedParams: plan1.validatedPatch.params,
              sourcePin: plan1.sourceBinding.pin,
            },
          }),
          execute: async () => ({
            value: { deliverableRef: p1VideoRef },
            executedIdentity: { rigFamily: CHARACTER_RIG_FAMILY_V1 },
            resultManifest: { deliverableRef: p1VideoRef },
            receipt: {
              deliverableRef: p1VideoRef,
              sourcePin: plan1.sourceBinding.pin,
              acceptedParams: plan1.validatedPatch.params,
            },
            retentionEntries: [
              { objectRef: p1VideoRef, role: "deliverable", retentionClass: "required_original" },
              { objectRef: svgRef, role: "dependency", retentionClass: "required_original" },
              { objectRef: pngRef, role: "dependency", retentionClass: "required_original" },
            ],
          }),
        },
      );
      run1Id = prod1.run.runId;
      expect(prod1.run.archiveStatus).toBe("durable");

      // 4. User clicks "Save as Reusable Recipe" -> promotes Project 1's accepted edit to v1.1.0 (AC-15)
      const v110Payload: LibraryPackagePayload = {
        schemaVersion: 1,
        capabilityId: CHARACTER_RIG_COMPONENT_ID,
        defaultParams: plan1.validatedPatch.params,
        dependencies: [],
      };
      v110Digest = computeLibraryPayloadDigest(v110Payload);
      expect(v110Digest).not.toBe(v1Digest);
      const v110Env: LibraryPublicationEnvelope = {
        ...v1Env,
        pin: { id: "presenter-explainer", version: "1.1.0", digest: v110Digest },
        provenance: {
          ...v1Env.provenance,
          sourceRunId: run1Id,
        },
        payload: v110Payload,
        proof: {
          candidateDigest: v110Digest,
          passed: true,
          checks: ["determinism:random-access", "visual-qa:poster", "visual-qa:no-pops"],
          verifiedAt: "2026-11-27T10:05:00.000Z",
        },
      };
      lib.publishPackage(v110Env);
      const prodStore = createProductionStore(conn, casRoot);
      prodStore.updateReuseStatus({
        runId: run1Id,
        reuseStatus: "published",
        detail: { publishedPin: v110Env.pin },
      });

      // 5. Project 2 discovers v1.1.0, installs, materializes, and runs its own formal production
      const discovered = lib
        .listCatalog({ kind: "character" })
        .find((item) => item.pin.version === "1.1.0");
      expect(discovered).toBeDefined();
      lib.installPackage(discovered!.pin, hostCompat);
      const plan2 = lib.materializeLibraryItem({
        projectId: proj2.id,
        targetShotId: "shot-p2",
        itemPin: discovered!.pin,
        expectedHeadRevisionId: getProjectHead(conn, proj2.id)!.revisionId,
      });
      expect(plan2.validatedPatch.params["action"]).toBe("point");
      expect(plan2.validatedPatch.params["accentColor"]).toBe("#38bdf8");
      expect(plan2.sourceBinding.provenance.sourceRunId).toBe(run1Id);

      const p2VideoRef = cas.putObject(new TextEncoder().encode("PROJ2-RENDER-MP4")).contentHash;
      const prod2 = await runManagedProduction(
        { connection: conn, casRoot },
        {
          projectId: proj2.id,
          operation: "shot_export",
          context: { callerScope: "workbench", requestToken: "p2-run-1" },
          requestPayload: { plan: plan2.validatedPatch },
          baseRevisionId: plan2.expectedHeadRevisionId,
        },
        {
          prepare: async () => ({
            resolvedSnapshot: {
              appliedParams: plan2.validatedPatch.params,
              sourceBinding: plan2.sourceBinding,
            },
          }),
          execute: async () => ({
            value: { deliverableRef: p2VideoRef },
            executedIdentity: { rigFamily: CHARACTER_RIG_FAMILY_V1 },
            resultManifest: { deliverableRef: p2VideoRef },
            receipt: {
              deliverableRef: p2VideoRef,
              sourceBinding: plan2.sourceBinding,
            },
            retentionEntries: [
              { objectRef: p2VideoRef, role: "deliverable", retentionClass: "required_original" },
            ],
          }),
        },
      );
      run2Id = prod2.run.runId;
    } finally {
      conn.close();
    }

    // 6. Real clean-environment backup & restore (AC-16): copy DB + CAS to a brand new directory
    const restoredDir = makeTempDir("vm-m4-restored-");
    const restoredDb = join(restoredDir, "store.sqlite");
    const restoredCas = join(restoredDir, "cas");
    cpSync(dbPath, restoredDb);
    cpSync(casRoot, restoredCas, { recursive: true });

    const restoredConn = openProjectStore(restoredDb);
    try {
      const restoredStore = createProductionStore(restoredConn, restoredCas);
      const restoredCasStore = createCasByteStore(restoredConn, restoredCas);

      const r1 = restoredStore.getRunById(run1Id);
      const r2 = restoredStore.getRunById(run2Id);
      expect(r1?.reuseStatus).toBe("published");
      expect(r2?.archiveStatus).toBe("durable");

      // Trace Project 2 receipt -> v1.1.0 pin -> Project 1 run1Id (AC-15 full lineage!)
      const receipt2 = restoredStore.getRunReceipt(run2Id) as {
        receipt?: {
          sourceBinding?: { pin?: { digest?: string }; provenance?: { sourceRunId?: string } };
        };
      };
      expect(receipt2.receipt?.sourceBinding?.pin?.digest).toBe(v110Digest);
      expect(receipt2.receipt?.sourceBinding?.provenance?.sourceRunId).toBe(run1Id);

      // Verify CC0 SVG source and compiled PNG derived bytes are intact offline in restored CAS
      expect(Buffer.from(restoredCasStore.readObject(svgRef)).equals(CC0_SVG_SOURCE)).toBe(true);
      expect(Buffer.from(restoredCasStore.readObject(pngRef)).equals(TINY_PNG)).toBe(true);
    } finally {
      restoredConn.close();
    }
  });
});
