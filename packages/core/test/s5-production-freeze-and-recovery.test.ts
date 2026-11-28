// S5 (VM-REQ-RUNTIME-ASSET-SEPARATION-001) — frozen four-stage production
// plans, attempt/lease fencing, full-closure archives and execution/archive
// separation. Covers RA-13..RA-17.
//
// These tests use the REAL SQLite store and REAL CAS bytes: deliverables,
// dependencies and plans are ordinary objects; a missing required object is
// simulated by deleting its canonical CAS file, and recovery is simulated by
// restoring those exact bytes (CAS is write-once, verify-on-read).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  ProductionStoreError,
  collectUnreachableCas,
  computeCanonicalCasPath,
  computeCasReachability,
  createCasByteStore,
  createProductionStore,
  getLatestRevision,
  getProjectHead,
  insertRevision,
  openProjectStore,
  runMigrations,
  type ProductionRetentionEntry,
  type ProjectStoreConnection,
} from "@motion/project-store";

import { createProjectCommandApi } from "../src/commands/index.js";
import {
  recoverManagedProductionArchive,
  retryManagedProduction,
  runManagedProduction,
} from "../src/production-lifecycle/index.js";

const PROJECT_ID = "proj-s5";
const SHOT_ID = "shot-s5";
const COMPOSITION = { width: 1280, height: 720, fps: 30, durationInFrames: 90 };
const DOC_REF = `sha256:${"1".repeat(64)}`;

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

interface Harness {
  readonly dir: string;
  readonly dbPath: string;
  readonly casRoot: string;
  readonly connection: ProjectStoreConnection;
  readonly cas: ReturnType<typeof createCasByteStore>;
  readonly head: string;
  readonly advanceHead: () => string;
  readonly addCas: (text: string) => string;
}

async function bootHarness(): Promise<Harness> {
  const dir = makeTempDir("vm-s5-prod-");
  const dbPath = join(dir, "store.sqlite");
  const casRoot = join(dir, "cas");
  const connection = openProjectStore(dbPath);
  runMigrations(connection);
  const api = createProjectCommandApi(connection);
  await api.createProject({ id: PROJECT_ID, composition: COMPOSITION, seed: 7 });
  await api.createShot({
    projectId: PROJECT_ID,
    id: SHOT_ID,
    order: 0,
    time: { startFrame: 0, durationInFrames: 90 },
    renderer: {
      rendererId: "remotion",
      document: { kind: "remotion-composition", ref: DOC_REF },
    },
    acceptance: [],
  });
  const cas = createCasByteStore(connection, casRoot);
  const addCas = (text: string): string =>
    cas.putObject(new TextEncoder().encode(text)).contentHash;
  const advanceHead = (): string => {
    const latest = getLatestRevision(connection, PROJECT_ID)!;
    const snapshot = structuredClone(latest.snapshot) as Record<string, unknown>;
    snapshot["seed"] = Number(snapshot["seed"] ?? 7) + 1;
    const revision = insertRevision(connection, {
      projectId: PROJECT_ID,
      snapshot,
      parentRevisionId: latest.revisionId,
    });
    return revision.revisionId;
  };
  return {
    dir,
    dbPath,
    casRoot,
    connection,
    cas,
    head: getProjectHead(connection, PROJECT_ID)!.revisionId,
    advanceHead,
    addCas,
  };
}

function missingRef(fill: string): string {
  return `sha256:${fill.repeat(64)}`;
}

describe("S5 — frozen production plan, attempt fencing and full-closure recovery (RA-13..RA-17)", () => {
  it("persists requested/resolved/executed/result and executes the frozen plan after head advance (RA-13/RA-14)", async () => {
    const h = await bootHarness();
    try {
      const deliverableRef = h.addCas("S5-SHOT-MP4-BYTES");
      const dependencyRef = h.addCas("S5-LOCKED-FONT-BYTES");
      const libraryBindingRef = h.addCas("S5-LIBRARY-BINDING-DOC");
      const frozenCapability = {
        capabilityId: "vcg.vector.scene",
        version: "1.0.0",
        instanceId: "inst-title",
        groupId: "grp-demo",
        seedPolicy: "instance-id-v1",
        params: { headline: "frozen" },
        time: { atFrame: 0, durationInFrames: 90 },
        seed: 42,
      };

      let consumedPlan: Readonly<Record<string, unknown>> | undefined;
      let executeCount = 0;

      const outcome = await runManagedProduction(
        { connection: h.connection, casRoot: h.casRoot },
        {
          projectId: PROJECT_ID,
          operation: "shot_export",
          context: { callerScope: "s5-test", requestToken: "s5-freeze-token" },
          requestPayload: { shotId: SHOT_ID, revisionId: h.head },
          baseRevisionId: h.head,
        },
        {
          prepare: async () => {
            const plan = {
              schemaVersion: 1,
              planKind: "shot_export",
              projectId: PROJECT_ID,
              shotId: SHOT_ID,
              revisionId: h.head,
              capability: [frozenCapability],
              libraryBindingRef,
              audioDocumentRef: null,
              hostBuild: "host-build-s5",
            };
            // Mutate the live head AFTER the plan was frozen but BEFORE execute.
            h.advanceHead();
            expect(getProjectHead(h.connection, PROJECT_ID)!.revisionId).not.toBe(h.head);
            return {
              resolvedSnapshot: plan,
              requiredDependencies: [
                {
                  objectRef: dependencyRef,
                  role: "dependency",
                  retentionClass: "required_original",
                },
                {
                  objectRef: libraryBindingRef,
                  role: "dependency",
                  retentionClass: "required_original",
                },
              ] satisfies ProductionRetentionEntry[],
            };
          },
          execute: async (plan) => {
            executeCount += 1;
            consumedPlan = plan;
            return {
              value: { path: "/out/s5.mp4" },
              executedIdentity: {
                renderer: "remotion@4.0.533",
                hostBuild: "host-build-s5",
                revisionId: h.head,
              },
              resultManifest: { deliverableRef, bytes: 18 },
              receipt: { shotId: SHOT_ID, deliverableRef, libraryBindingRef },
              retentionEntries: [
                {
                  objectRef: deliverableRef,
                  role: "deliverable",
                  retentionClass: "required_original",
                },
                {
                  objectRef: dependencyRef,
                  role: "dependency",
                  retentionClass: "required_original",
                },
                {
                  objectRef: libraryBindingRef,
                  role: "dependency",
                  retentionClass: "required_original",
                },
              ],
            };
          },
        },
      );

      expect(executeCount).toBe(1);
      expect(outcome.error).toBeUndefined();
      expect(outcome.archiveError).toBeUndefined();
      expect(outcome.run.executionStatus).toBe("succeeded");
      expect(outcome.run.archiveStatus).toBe("durable");

      // The executor received the exact frozen object, not a re-resolution
      // against the moved head.
      expect(consumedPlan).toBeDefined();
      expect(consumedPlan!["revisionId"]).toBe(h.head);
      expect(consumedPlan!["capability"]).toEqual([frozenCapability]);

      const attempt = outcome.attempt;
      expect(attempt.stage).toBe("archived");
      expect(attempt.requestedRef).toBeTruthy();
      expect(attempt.resolvedRef).toBeTruthy();
      expect(attempt.executedRef).toBeTruthy();
      expect(attempt.resultRef).toBeTruthy();
      expect(attempt.retentionManifestRef).toBeTruthy();
      expect(attempt.workerLeaseId).toBeTruthy();
      expect(outcome.run.activeAttemptId).toBe(attempt.attemptId);
      expect(outcome.run.executedRef).toBeTruthy();
      expect(outcome.run.retentionManifestRef).toBeTruthy();

      // The resolved plan stored in CAS is the frozen plan itself.
      const resolvedBytes = h.cas.readObject(outcome.run.resolvedSnapshotRef!);
      const resolved = JSON.parse(new TextDecoder().decode(resolvedBytes)) as {
        resolved: { revisionId?: string; capability?: unknown[] };
      };
      expect(resolved.resolved.revisionId).toBe(h.head);
      expect(resolved.resolved.capability).toEqual([frozenCapability]);

      // The retention manifest lists the real closure.
      const manifestBytes = h.cas.readObject(outcome.run.retentionManifestRef!);
      const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as {
        closure: { objectRef: string }[];
      };
      const closureRefs = manifest.closure.map((entry) => entry.objectRef);
      expect(closureRefs).toContain(deliverableRef);
      expect(closureRefs).toContain(dependencyRef);
      expect(closureRefs).toContain(libraryBindingRef);

      // Terminal replay is idempotent.
      const store = createProductionStore(h.connection, h.casRoot);
      const reArchived = store.archiveRun({ runId: outcome.run.runId });
      expect(reArchived.archiveStatus).toBe("durable");
    } finally {
      h.connection.close();
    }
  });

  it("replays by token after head advance, rejects a changed request, fences retries and stale workers (RA-15)", async () => {
    const h = await bootHarness();
    try {
      const deliverableRef = h.addCas("S5-RETRY-MP4");
      const requestPayload = { shotId: SHOT_ID, mode: "high" };
      const runOnce = () =>
        runManagedProduction(
          { connection: h.connection, casRoot: h.casRoot },
          {
            projectId: PROJECT_ID,
            operation: "shot_export",
            context: { callerScope: "s5-test", requestToken: "s5-replay-token" },
            requestPayload,
            baseRevisionId: h.head,
          },
          {
            prepare: async () => ({ resolvedSnapshot: { shotId: SHOT_ID, revisionId: h.head } }),
            execute: async () => ({
              value: "done",
              executedIdentity: { renderer: "remotion@4.0.533" },
              resultManifest: { deliverableRef },
              receipt: { deliverableRef },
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

      const first = await runOnce();
      expect(first.run.executionStatus).toBe("succeeded");

      // Advance the head, then replay the same token + request.
      h.advanceHead();
      expect(getProjectHead(h.connection, PROJECT_ID)!.revisionId).not.toBe(h.head);
      let replayedPrepare = 0;
      const replay = await runManagedProduction(
        { connection: h.connection, casRoot: h.casRoot },
        {
          projectId: PROJECT_ID,
          operation: "shot_export",
          context: { callerScope: "s5-test", requestToken: "s5-replay-token" },
          requestPayload,
          baseRevisionId: h.head,
        },
        {
          prepare: async () => {
            replayedPrepare += 1;
            return { resolvedSnapshot: {} };
          },
          execute: async () => {
            throw new Error("must not re-execute a replayed run");
          },
        },
      );
      expect(replay.idempotentHit).toBe(true);
      expect(replay.run.runId).toBe(first.run.runId);
      expect(replayedPrepare).toBe(0);

      // Same token, different request => fail closed.
      await expect(
        runManagedProduction(
          { connection: h.connection, casRoot: h.casRoot },
          {
            projectId: PROJECT_ID,
            operation: "shot_export",
            context: { callerScope: "s5-test", requestToken: "s5-replay-token" },
            requestPayload: { shotId: SHOT_ID, mode: "draft" },
            baseRevisionId: h.head,
          },
          {
            prepare: async () => ({ resolvedSnapshot: {} }),
            execute: async () => {
              throw new Error("unreachable");
            },
          },
        ),
      ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });

      // A retry appends a NEW attempt with its own lease; the old attempt rows
      // and stage refs are preserved verbatim.
      const store = createProductionStore(h.connection, h.casRoot);
      const before = store.getAttemptById(first.attempt.attemptId)!;
      const second = store.startRetryAttempt(first.run.runId);
      expect(second.attemptNumber).toBe(2);
      expect(second.attemptId).not.toBe(before.attemptId);
      expect(second.workerLeaseId).not.toBe(before.workerLeaseId);
      expect(store.getRunById(first.run.runId)!.activeAttemptId).toBe(second.attemptId);
      expect(store.getAttemptById(before.attemptId)).toMatchObject({
        resolvedRef: before.resolvedRef,
        executedRef: before.executedRef,
        resultRef: before.resultRef,
        retentionManifestRef: before.retentionManifestRef,
      });

      // The old (now stale) attempt cannot complete or archive the run.
      expect(() =>
        store.recordResultStage({
          runId: first.run.runId,
          attemptId: before.attemptId,
          executionStatus: "succeeded",
        }),
      ).toThrowError(ProductionStoreError);
      try {
        store.archiveRun({ runId: first.run.runId, attemptId: before.attemptId });
        throw new Error("expected stale attempt rejection");
      } catch (error) {
        expect(error).toBeInstanceOf(ProductionStoreError);
        expect((error as ProductionStoreError).code).toBe("STALE_ATTEMPT");
      }

      // A wrong worker lease on the active attempt is also fenced out.
      try {
        store.recordResolvedStage({
          runId: first.run.runId,
          attemptId: second.attemptId,
          resolvedSnapshot: { attempt: 2 },
          workerLeaseId: "wrk_wrong_lease",
        });
        throw new Error("expected stale lease rejection");
      } catch (error) {
        expect(error).toBeInstanceOf(ProductionStoreError);
        expect((error as ProductionStoreError).code).toBe("STALE_ATTEMPT");
      }

      // The active attempt with the right lease advances normally.
      const retried = await retryManagedProduction(
        { connection: h.connection, casRoot: h.casRoot, store },
        { runId: first.run.runId },
        {
          prepare: async () => ({ resolvedSnapshot: { attempt: 2 } }),
          execute: async () => ({
            value: "retried",
            executedIdentity: { renderer: "remotion@4.0.533", attempt: 2 },
            resultManifest: { deliverableRef },
            receipt: { deliverableRef, attempt: 2 },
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
      // `retryManagedProduction` begins its own third attempt; the second
      // attempt (manually created above without a completed lease handoff) is
      // preserved and the third completes the run.
      expect(retried.run.executionStatus).toBe("succeeded");
      expect(retried.run.archiveStatus).toBe("durable");
      expect(store.listRunAttempts(first.run.runId)).toHaveLength(3);
      expect(store.getAttemptById(before.attemptId)).toMatchObject({
        resolvedRef: before.resolvedRef,
        executedRef: before.executedRef,
        resultRef: before.resultRef,
      });
    } finally {
      h.connection.close();
    }
  });

  it("refuses a durable archive when a required output objects is missing (RA-16)", async () => {
    const h = await bootHarness();
    try {
      const deliverableRef = h.addCas("S5-PRESENT-MP4");
      const vanishedRef = h.addCas("S5-OUTPUT-THAT-VANISHES");
      // Remove the declared required output from CAS: the archive must fail and
      // must NOT downgrade the successful execution into a render failure.
      rmSync(join(h.casRoot, computeCanonicalCasPath(vanishedRef)));

      const outcome = await runManagedProduction(
        { connection: h.connection, casRoot: h.casRoot },
        {
          projectId: PROJECT_ID,
          operation: "shot_export",
          context: { callerScope: "s5-test", requestToken: "s5-missing-output" },
          requestPayload: { shotId: SHOT_ID },
        },
        {
          prepare: async () => ({ resolvedSnapshot: { shotId: SHOT_ID } }),
          execute: async () => ({
            value: "rendered",
            executedIdentity: { renderer: "remotion@4.0.533" },
            resultManifest: { deliverableRef },
            receipt: { deliverableRef },
            retentionEntries: [
              {
                objectRef: deliverableRef,
                role: "deliverable",
                retentionClass: "required_original",
              },
              { objectRef: vanishedRef, role: "evidence", retentionClass: "required_original" },
            ],
          }),
        },
      );

      expect(outcome.value).toBe("rendered");
      expect(outcome.error).toBeUndefined();
      expect(outcome.archiveError).toBeInstanceOf(ProductionStoreError);
      expect(outcome.run.executionStatus).toBe("succeeded");
      expect(outcome.run.archiveStatus).toBe("pending-recovery");
      expect(outcome.run.archiveManifestRef).toBeNull();
    } finally {
      h.connection.close();
    }
  });

  it("refuses execution when a resolved dependency has no bytes, and keeps the declared closure (RA-16)", async () => {
    const h = await bootHarness();
    try {
      const missingFontRef = missingRef("a");
      let executeCount = 0;
      const outcome = await runManagedProduction(
        { connection: h.connection, casRoot: h.casRoot },
        {
          projectId: PROJECT_ID,
          operation: "shot_export",
          context: { callerScope: "s5-test", requestToken: "s5-missing-font" },
          requestPayload: { shotId: SHOT_ID },
        },
        {
          prepare: async () => ({
            resolvedSnapshot: { shotId: SHOT_ID, fonts: [missingFontRef] },
            requiredDependencies: [
              {
                objectRef: missingFontRef,
                role: "dependency",
                retentionClass: "required_original",
              },
            ],
          }),
          execute: async () => {
            executeCount += 1;
            throw new Error("execution must not start without declared dependencies");
          },
        },
      );

      expect(executeCount).toBe(0);
      expect(outcome.error?.message).toContain("missing or unreadable");
      expect(outcome.run.executionStatus).toBe("failed");
      // The declared closure still contains the missing font, so the archive
      // cannot be called durable.
      expect(outcome.run.archiveStatus).toBe("pending-recovery");
    } finally {
      h.connection.close();
    }
  });

  it("keeps a succeeded render on the execution axis and recovers the archive without re-executing (RA-16/RA-17)", async () => {
    const h = await bootHarness();
    try {
      const deliverableRef = h.addCas("S5-RECOVERABLE-MP4");
      const recoverableBytes = new TextEncoder().encode("S5-RECOVERABLE-FONT");
      const recoverableRef = h.cas.putObject(recoverableBytes).contentHash;
      let executeCount = 0;

      const outcome = await runManagedProduction(
        { connection: h.connection, casRoot: h.casRoot },
        {
          projectId: PROJECT_ID,
          operation: "shot_export",
          context: { callerScope: "s5-test", requestToken: "s5-archive-recovery" },
          requestPayload: { shotId: SHOT_ID },
        },
        {
          prepare: async () => ({
            resolvedSnapshot: { shotId: SHOT_ID, fonts: [recoverableRef] },
            requiredDependencies: [
              {
                objectRef: recoverableRef,
                role: "dependency",
                retentionClass: "required_original",
              },
            ],
          }),
          execute: async () => {
            executeCount += 1;
            // Fault window: the render succeeded, but the CAS object is
            // unavailable when the archive verifies the closure.
            rmSync(join(h.casRoot, computeCanonicalCasPath(recoverableRef)));
            return {
              value: { deliverableRef },
              executedIdentity: { renderer: "remotion@4.0.533" },
              resultManifest: { deliverableRef },
              receipt: { deliverableRef },
              retentionEntries: [
                {
                  objectRef: deliverableRef,
                  role: "deliverable",
                  retentionClass: "required_original",
                },
              ],
            };
          },
        },
      );

      expect(executeCount).toBe(1);
      expect(outcome.value).toEqual({ deliverableRef });
      expect(outcome.error).toBeUndefined();
      expect(outcome.archiveError).toBeInstanceOf(ProductionStoreError);
      expect(outcome.run.executionStatus).toBe("succeeded");
      expect(outcome.run.archiveStatus).toBe("pending-recovery");

      // Restore the exact bytes, then finish the archive WITHOUT re-rendering.
      writeFileSync(join(h.casRoot, computeCanonicalCasPath(recoverableRef)), recoverableBytes);
      const recovered = recoverManagedProductionArchive(
        { connection: h.connection, casRoot: h.casRoot },
        outcome.run.runId,
      );
      expect(recovered.executionStatus).toBe("succeeded");
      expect(recovered.archiveStatus).toBe("durable");
      expect(recovered.retentionManifestRef).toBeTruthy();
      expect(executeCount).toBe(1);

      // Recovery is idempotent.
      const again = recoverManagedProductionArchive(
        { connection: h.connection, casRoot: h.casRoot },
        outcome.run.runId,
      );
      expect(again.archiveStatus).toBe("durable");
      expect(executeCount).toBe(1);
    } finally {
      h.connection.close();
    }
  });

  it("keeps the retained closure reachable across CAS GC and has no unclassified holder columns (RA-16)", async () => {
    const h = await bootHarness();
    try {
      const deliverableRef = h.addCas("S5-GC-MP4");
      const fontRef = h.addCas("S5-GC-FONT");
      const outcome = await runManagedProduction(
        { connection: h.connection, casRoot: h.casRoot },
        {
          projectId: PROJECT_ID,
          operation: "sequence_export",
          context: { callerScope: "s5-test", requestToken: "s5-gc-token" },
          requestPayload: { shotIds: [SHOT_ID] },
        },
        {
          prepare: async () => ({
            resolvedSnapshot: { projectId: PROJECT_ID, shots: [SHOT_ID] },
            requiredDependencies: [
              { objectRef: fontRef, role: "dependency", retentionClass: "required_original" },
            ],
          }),
          execute: async () => ({
            value: "ok",
            executedIdentity: { renderer: "remotion@4.0.533" },
            resultManifest: { deliverableRef },
            receipt: { deliverableRef },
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
      expect(outcome.run.archiveStatus).toBe("durable");

      const reach = computeCasReachability(h.connection, {
        readObject: (hash) => h.cas.readObject(hash),
      });
      expect(reach.unclassifiedColumns).toEqual([]);

      const gc = await collectUnreachableCas(h.connection, {
        casRoot: h.casRoot,
        now: Date.now() + 8 * 24 * 60 * 60 * 1000,
      });
      expect(gc.deletedRefs).not.toContain(deliverableRef);
      expect(gc.deletedRefs).not.toContain(fontRef);
      expect(Buffer.from(h.cas.readObject(deliverableRef)).toString("utf8")).toBe("S5-GC-MP4");
      expect(Buffer.from(h.cas.readObject(fontRef)).toString("utf8")).toBe("S5-GC-FONT");
    } finally {
      h.connection.close();
    }
  });

  it("supports a standalone media_generation operation with its own four stages (RA-13/RA-17)", async () => {
    const h = await bootHarness();
    try {
      const payloadRef = h.addCas('{"prompt":"s5 media"}');
      const assetRef = h.addCas("S5-GENERATED-IMAGE");
      const store = createProductionStore(h.connection, h.casRoot);
      const begun = store.beginRun({
        projectId: PROJECT_ID,
        operation: "media_generation",
        callerScope: "generation-service",
        requestToken: "generation:job-s5",
        requestPayload: { jobId: "job-s5", payloadRef },
      });
      expect(begun.run.operation).toBe("media_generation");
      store.recordResolvedStage({
        runId: begun.run.runId,
        attemptId: begun.attempt.attemptId,
        resolvedSnapshot: {
          operation: "media_generation",
          payloadRef,
          model: "google-flow/imagen",
        },
        requiredDependencies: [
          { objectRef: payloadRef, role: "dependency", retentionClass: "required_original" },
        ],
      });
      store.recordExecutedStage({
        runId: begun.run.runId,
        attemptId: begun.attempt.attemptId,
        executedIdentity: { provider: "google-flow", jobId: "job-s5" },
      });
      store.recordResultStage({
        runId: begun.run.runId,
        attemptId: begun.attempt.attemptId,
        executionStatus: "succeeded",
        resultManifest: { assetRef },
        receipt: { jobId: "job-s5", assetRef },
        retentionEntries: [
          { objectRef: assetRef, role: "deliverable", retentionClass: "required_original" },
        ],
      });
      const archived = store.archiveRun({
        runId: begun.run.runId,
        attemptId: begun.attempt.attemptId,
      });
      expect(archived.operation).toBe("media_generation");
      expect(archived.executionStatus).toBe("succeeded");
      expect(archived.archiveStatus).toBe("durable");
      expect(store.getAttemptById(begun.attempt.attemptId)).toMatchObject({
        requestedRef: expect.any(String),
        resolvedRef: expect.any(String),
        executedRef: expect.any(String),
        resultRef: expect.any(String),
        retentionManifestRef: expect.any(String),
      });

      // The job row can point at its producing run/attempt.
      h.connection.db
        .prepare(
          "INSERT INTO generation_jobs(project_id,job_id,kind,model,payload_ref,price_json,estimate_id,license,attribution,state,production_run_id,attempt_id) " +
            "VALUES(?,?,?,?,?,?,?,?,?,'succeeded',?,?)",
        )
        .run(
          PROJECT_ID,
          "job-s5",
          "image",
          "google-flow/imagen",
          payloadRef,
          "{}",
          "subscription:test:job-s5",
          "own-work",
          "S5",
          begun.run.runId,
          begun.attempt.attemptId,
        );
      const row = h.connection.db
        .prepare("SELECT production_run_id, attempt_id FROM generation_jobs WHERE job_id=?")
        .get("job-s5") as { production_run_id: string; attempt_id: string };
      expect(row.production_run_id).toBe(begun.run.runId);
      expect(row.attempt_id).toBe(begun.attempt.attemptId);
      expect(store.getRunById(row.production_run_id)?.executionStatus).toBe("succeeded");
    } finally {
      h.connection.close();
    }
  });
});
