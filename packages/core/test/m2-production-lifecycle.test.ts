// M2 (P1 + P2 Production Lifecycle & Reliable Retention) — AC-01..03, 06..09.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ProductionStoreError,
  collectUnreachableCas,
  computeCasReachability,
  createCasByteStore,
  createProductionStore,
  getProjectHead,
  openProjectStore,
  runMigrations,
} from "@motion/project-store";
import { afterEach, describe, expect, it } from "vitest";

import { createProjectCommandApi } from "../src/commands/index.js";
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

describe("M2 (P1/P2) — Unified Production Lifecycle, Idempotency, Retention Closure & Restart", () => {
  it("persists 4-stage snapshots, survives restart, passes CAS GC reachability, and isolates reuse axis", async () => {
    const dir = makeTempDir("vm-m2-prod-");
    const dbPath = join(dir, "store.sqlite");
    const casRoot = join(dir, "cas");

    const conn1 = openProjectStore(dbPath);
    runMigrations(conn1);

    let runId = "";
    let deliverableRef = "";
    let archiveManifestRef = "";
    try {
      const api = createProjectCommandApi(conn1);
      const project = await api.createProject({
        id: "proj-m2",
        name: "M2 Production",
        composition: { width: 1280, height: 720, fps: 30, durationInFrames: 90 },
        seed: 7,
        capabilities: [],
        renderer: { id: "remotion", version: "4.0.533" },
      });
      const head = getProjectHead(conn1, project.id)!.revisionId;
      const cas = createCasByteStore(conn1, casRoot);
      const videoBytes = new TextEncoder().encode("FAKE-MP4-DELIVERABLE-BYTES");
      deliverableRef = cas.putObject(videoBytes).contentHash;

      // 1. Successful managed production with explicit requestToken
      const outcome = await runManagedProduction(
        { connection: conn1, casRoot },
        {
          projectId: project.id,
          operation: "shot_export",
          context: { callerScope: "workbench", requestToken: "tok-001" },
          requestPayload: { shotId: "s1", quality: "high" },
          baseRevisionId: head,
        },
        {
          prepare: async () => ({
            resolvedSnapshot: { sfxCues: [{ kind: "keystroke", atFrame: 4 }], lockedFonts: true },
          }),
          execute: async () => ({
            value: { path: "/out/s1.mp4" },
            executedIdentity: { renderer: "remotion@4.0.533", hostDocDigest: "sha256:host" },
            resultManifest: { deliverableRef, bytes: videoBytes.byteLength },
            receipt: { shotId: "s1", deliverableRef },
            retentionEntries: [
              {
                objectRef: deliverableRef,
                role: "deliverable",
                retentionClass: "required_original",
              },
            ],
          }),
        },
      );

      expect(outcome.idempotentHit).toBe(false);
      expect(outcome.run.executionStatus).toBe("succeeded");
      expect(outcome.run.archiveStatus).toBe("durable");
      expect(outcome.run.reuseStatus).toBe("none");
      expect(outcome.run.requestedSnapshotRef).toBeTruthy();
      expect(outcome.run.resolvedSnapshotRef).toBeTruthy();
      expect(outcome.run.receiptRef).toBeTruthy();
      expect(outcome.run.archiveManifestRef).toBeTruthy();
      runId = outcome.run.runId;
      archiveManifestRef = outcome.run.archiveManifestRef!;

      // 2. Idempotent retry with same requestToken returns exact same runId (AC-02)
      const retry = await runManagedProduction(
        { connection: conn1, casRoot },
        {
          projectId: project.id,
          operation: "shot_export",
          context: { callerScope: "workbench", requestToken: "tok-001" },
          requestPayload: { shotId: "s1", quality: "high" },
          baseRevisionId: head,
        },
        {
          prepare: async () => {
            throw new Error("must not re-run prepare on idempotent hit");
          },
          execute: async () => {
            throw new Error("must not re-run execute on idempotent hit");
          },
        },
      );
      expect(retry.idempotentHit).toBe(true);
      expect(retry.run.runId).toBe(runId);

      // 3. Same requestToken with DIFFERENT payload throws IDEMPOTENCY_CONFLICT (AC-02)
      await expect(
        runManagedProduction(
          { connection: conn1, casRoot },
          {
            projectId: project.id,
            operation: "shot_export",
            context: { callerScope: "workbench", requestToken: "tok-001" },
            requestPayload: { shotId: "s1", quality: "draft" },
            baseRevisionId: head,
          },
          {
            prepare: async () => ({ resolvedSnapshot: {} }),
            execute: async () => {
              throw new Error("unreachable");
            },
          },
        ),
      ).rejects.toThrow(ProductionStoreError);

      // 4. Prepare failure archives cleanly without fabricating resolvedSnapshot (AC-01/03)
      const failed = await runManagedProduction(
        { connection: conn1, casRoot },
        {
          projectId: project.id,
          operation: "sequence_export",
          context: { callerScope: "workbench" },
          requestPayload: { shots: ["s1", "s2"] },
        },
        {
          prepare: async () => {
            throw new Error("tts synthesis unavailable");
          },
          execute: async () => {
            throw new Error("unreachable");
          },
        },
      );
      expect(failed.run.executionStatus).toBe("failed");
      expect(failed.run.archiveStatus).toBe("durable");
      expect(failed.run.resolvedSnapshotRef).toBeNull();
      expect(failed.run.failureReason).toContain("tts synthesis unavailable");

      // 5. Update independent reuse axis without mutating frozen archiveManifestRef (AC-09)
      const store1 = createProductionStore(conn1, casRoot);
      const promoted = store1.updateReuseStatus({ runId, reuseStatus: "candidate" });
      expect(promoted.reuseStatus).toBe("candidate");
      expect(promoted.archiveManifestRef).toBe(archiveManifestRef);

      // 6. Verify FP53 CAS reachability has ZERO unclassified columns on migration 022
      //    and retains deliverable + snapshots + receipt across GC (AC-07)
      const reach = computeCasReachability(conn1, {
        readObject: (h) => cas.readObject(h),
      });
      expect(reach.unclassifiedColumns).toEqual([]);
      const gcResult = await collectUnreachableCas(conn1, {
        casRoot,
        now: Date.now() + 8 * 24 * 60 * 60 * 1000,
      });
      expect(gcResult.deletedRefs).toEqual([]);
      expect(Buffer.from(cas.readObject(deliverableRef)).equals(Buffer.from(videoBytes))).toBe(
        true,
      );
    } finally {
      conn1.close();
    }

    // 7. Reopen DB after restart: run & full receipt remain readable and acyclic (AC-08)
    const conn2 = openProjectStore(dbPath);
    try {
      const store2 = createProductionStore(conn2, casRoot);
      const reloaded = store2.getRunById(runId);
      expect(reloaded).not.toBeNull();
      expect(reloaded!.archiveStatus).toBe("durable");
      expect(reloaded!.reuseStatus).toBe("candidate");

      const receipt = store2.getRunReceipt(runId);
      expect(receipt).not.toBeNull();
      expect(receipt!["runId"]).toBe(runId);
      // Unidirectional DAG: receipt must NOT contain archiveManifestRef
      expect(receipt!["archiveManifestRef"]).toBeUndefined();

      // 8. Simulate interrupted in-flight run and startup recovery (AC-06)
      const inFlight = store2.beginRun({
        projectId: "proj-m2",
        operation: "shot_export",
        callerScope: "workbench",
        requestPayload: { shotId: "s-crash" },
      });
      const recovered = store2.recoverInterruptedRuns();
      expect(recovered).toEqual([inFlight.run.runId]);
      expect(store2.getRunById(inFlight.run.runId)?.executionStatus).toBe("interrupted");
    } finally {
      conn2.close();
    }
  });
});
