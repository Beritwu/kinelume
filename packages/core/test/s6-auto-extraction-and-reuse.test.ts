// S6 (VM-REQ-RUNTIME-ASSET-SEPARATION-001 A15/A07) — automatic candidate
// extraction from a durable archive, crash-safe checkpoint resumption, real
// proof binding, no-change reuse and second-project consumption.
// Covers RA-17, RA-18 and RA-26.
//
// Everything below uses the REAL SQLite store, the REAL CAS byte store and the
// REAL LocalAssetLibrary: evidence is an actual CAS object, the proof verifier
// re-reads and re-hashes it, and Project B applies the exact pin through the
// model-visible `update_shot.patch.libraryItem` entry.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  createCasByteStore,
  createExtractionOutboxStore,
  createProductionStore,
  getProjectHead,
  openProjectStore,
  runMigrations,
  type ExtractionCheckpointV1,
  type ProjectStoreConnection,
} from "@motion/project-store";

import { createAgentFacade } from "../src/agent-facade/index.js";
import { createProjectCommandApi } from "../src/commands/index.js";
import {
  LibraryError,
  applyLibraryPlanIfHead,
  computeLibraryPayloadDigest,
  createLocalAssetLibrary,
  drainExtractionOutbox,
  processExtractionOutboxTask,
  verifyLibraryProof,
  type LibraryBindingDocument,
  type LibraryHostCompatibility,
  type LibraryItemPin,
  type LibraryPayloadV2,
  type LibraryProvenance,
  type LibraryScope,
  type ProcessExtractionDeps,
  type RecipeContent,
} from "../src/library/index.js";
import { runManagedProduction } from "../src/production-lifecycle/index.js";

const PROJECT_A = "proj-s6-a";
const PROJECT_B = "proj-s6-b";
const SHOT_A = "shot-s6-a";
const SHOT_B = "shot-s6-b";
const RECIPE_ID = "workspace.s6-explainer";
const COMPOSITION = { width: 1280, height: 720, fps: 30, durationInFrames: 90 };
const DOC_REF = `sha256:${"1".repeat(64)}`;
const COMPATIBLE_HOST: LibraryHostCompatibility = {
  adapters: ["remotion"],
  componentVersions: { "vcg.type.kinetic": "1", "content.image": "1" },
};
const INSTALLED_CONTENT_COMPONENTS = new Set(["vcg.type.kinetic", "content.image"]);

const PROVENANCE: LibraryProvenance = {
  sourceUrl: "https://example.com/s6-explainer",
  upstreamRef: "s6-base-commit",
  license: "MIT",
  attribution: "S6 base recipe",
};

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
  readonly casRoot: string;
  readonly connection: ProjectStoreConnection;
  readonly cas: ReturnType<typeof createCasByteStore>;
  readonly api: ReturnType<typeof createProjectCommandApi>;
  readonly library: ReturnType<typeof createLocalAssetLibrary>;
  readonly facade: ReturnType<typeof createAgentFacade>;
  readonly addCas: (text: string) => string;
  readonly headOf: (projectId: string) => string;
}

function makeRecipePayload(dependencyRef: string, dependencyScope: LibraryScope): LibraryPayloadV2 {
  const content: RecipeContent = {
    kind: "recipe",
    instances: [
      {
        instanceId: "headline-a",
        capabilityId: "vcg.type.kinetic",
        params: { width: 1280, height: 720, headline: "First headline" },
      },
      {
        instanceId: "headline-b",
        capabilityId: "vcg.type.kinetic",
        params: { width: 1280, height: 720, headline: "Second headline" },
      },
      {
        instanceId: "title",
        capabilityId: "vcg.type.kinetic",
        params: { width: 1280, height: 720, headline: "Demo title", subhead: "sub" },
      },
      {
        instanceId: "background",
        capabilityId: "content.image",
        params: { width: 1280, height: 720, assetHash: dependencyRef, fit: "cover" },
      },
    ],
    camera: { move: "push-in" },
    transition: { type: "fade", durationInFrames: 12 },
  };
  return {
    schemaVersion: 2,
    kind: "recipe",
    requires: { adapterId: "remotion", schemaVersion: 2 },
    dependencies: [
      {
        ref: dependencyRef,
        scope: dependencyScope,
        role: "image",
        license: "CC0-1.0",
        mediaType: "image/png",
      },
    ],
    parameters: [],
    content,
    provenance: PROVENANCE,
    declaredScope: dependencyScope.kind === "global" ? { kind: "global" } : dependencyScope,
  };
}

async function bootHarness(): Promise<Harness> {
  const dir = makeTempDir("vm-s6-extract-");
  const casRoot = join(dir, "cas");
  const connection = openProjectStore(join(dir, "store.sqlite"));
  runMigrations(connection);
  const api = createProjectCommandApi(connection);
  await api.createProject({ id: PROJECT_A, composition: COMPOSITION, seed: 7 });
  await api.createShot({
    projectId: PROJECT_A,
    id: SHOT_A,
    order: 0,
    time: { startFrame: 0, durationInFrames: 90 },
    renderer: {
      rendererId: "remotion",
      document: { kind: "remotion-composition", ref: DOC_REF },
    },
    acceptance: [],
  });
  await api.createProject({ id: PROJECT_B, composition: COMPOSITION, seed: 9 });
  await api.createShot({
    projectId: PROJECT_B,
    id: SHOT_B,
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
  const readCasObject = (ref: string): Uint8Array | null => {
    try {
      return cas.readObject(ref);
    } catch {
      return null;
    }
  };
  const library = createLocalAssetLibrary(join(dir, "library"), {
    connection,
    hostCompatibility: COMPATIBLE_HOST,
    readCasObject,
    hasCasObject: (ref) => readCasObject(ref) !== null,
  });
  const facade = createAgentFacade({
    connection,
    commandApi: api,
    contentComponentAllowList: INSTALLED_CONTENT_COMPONENTS,
    library: { assetLibrary: library, casRoot, viewerScope: { workspaceId: "default" } },
  });
  const headOf = (projectId: string): string => getProjectHead(connection, projectId)!.revisionId;
  return { casRoot, connection, cas, api, library, facade, addCas, headOf };
}

function publishAndInstall(
  harness: Harness,
  payload: LibraryPayloadV2,
  options: {
    readonly id: string;
    readonly version?: string;
    readonly viewerScope: { readonly projectId?: string; readonly workspaceId?: string };
  },
): LibraryItemPin {
  const digest = computeLibraryPayloadDigest(payload);
  const pin: LibraryItemPin = {
    id: options.id,
    version: options.version ?? "1.0.0",
    digest,
  };
  harness.library.publishPackage({
    pin,
    kind: "recipe",
    title: "S6 explainer",
    description: "S6 multi-component test recipe",
    tags: ["s6", "recipe"],
    payload,
    proof: {
      candidateDigest: digest,
      passed: true,
      checks: ["s6-test-declaration"],
      verifiedAt: new Date().toISOString(),
    },
  });
  harness.library.installPackage(pin, COMPATIBLE_HOST, options.viewerScope);
  return pin;
}

/** Build the exact frozen plan a real export would persist from the live shot. */
async function frozenPlanForShot(
  harness: Harness,
  args: {
    readonly projectId: string;
    readonly shotId: string;
    readonly revisionId: string;
    readonly dependencies: LibraryPayloadV2["dependencies"];
  },
): Promise<Readonly<Record<string, unknown>>> {
  const shots = await harness.api.listShots({ projectId: args.projectId });
  const shot = shots.find((candidate) => candidate.id === args.shotId);
  if (shot === undefined) throw new Error(`shot ${args.shotId} not found`);
  return {
    schemaVersion: 1,
    planKind: "shot_export",
    projectId: args.projectId,
    shotId: args.shotId,
    revisionId: args.revisionId,
    composition: { ...COMPOSITION },
    projectSeed: args.projectId === PROJECT_A ? 7 : 9,
    time: { ...shot.time },
    renderer: {
      rendererId: shot.renderer.rendererId,
      documentRef: shot.renderer.document.ref,
    },
    libraryBindingRef: shot.libraryBindingRef ?? null,
    capability: (shot.capability ?? []).map((invocation) => ({
      capabilityId: invocation.capabilityId,
      version: invocation.version,
      instanceId: invocation.instanceId ?? null,
      groupId: invocation.groupId ?? null,
      seedPolicy: invocation.seedPolicy ?? "legacy-index",
      target: invocation.target ?? null,
      params: invocation.params,
      time: invocation.time ?? null,
      seed: invocation.seed ?? null,
    })),
    dependencies: args.dependencies,
    hostBuild: "s6-test-host",
  };
}

function extractionDeps(
  harness: Harness,
  overrides: Partial<ProcessExtractionDeps> = {},
): ProcessExtractionDeps {
  return {
    connection: harness.connection,
    casRoot: harness.casRoot,
    assetLibrary: harness.library,
    hostCompatibility: COMPATIBLE_HOST,
    ...overrides,
  };
}

describe("S6 — automatic candidate extraction, checkpoint recovery and second-project reuse (RA-17/RA-18/RA-26)", () => {
  it("extracts a new multi-component pin, proves it from real evidence, and Project B consumes it via update_shot.patch.libraryItem", async () => {
    const h = await bootHarness();
    try {
      const imageRef = h.addCas("S6-IMAGE-DEPENDENCY");
      const initialPayload = makeRecipePayload(imageRef, { kind: "global" });
      const initialPin = publishAndInstall(h, initialPayload, {
        id: RECIPE_ID,
        viewerScope: {},
      });

      // 1) Project A applies the full recipe through the model entry.
      let sessionA = { projectId: PROJECT_A, headRevisionId: h.headOf(PROJECT_A) };
      const applied = await h.facade.updateShot(sessionA, {
        shotId: SHOT_A,
        patch: { libraryItem: { pin: initialPin, mode: "append" } },
      });
      expect(applied.libraryApplication?.appliedPin.version).toBe("1.0.0");
      expect(applied.libraryApplication?.instanceIds).toHaveLength(6); // 4 + camera + transition
      sessionA = { projectId: PROJECT_A, headRevisionId: applied.headRevisionId };

      // 2) Accept one edit and fully revert another edit.
      const currentAfterApply = (await h.api.listShots({ projectId: PROJECT_A })).find(
        (shot) => shot.id === SHOT_A,
      )!;
      const accepted = currentAfterApply.capability!.map((invocation) =>
        invocation.instanceId?.endsWith("--headline-a") === true
          ? { ...invocation, params: { ...invocation.params, headline: "Accepted headline" } }
          : invocation,
      );
      const acceptedResult = await h.facade.updateShot(sessionA, {
        shotId: SHOT_A,
        patch: { capability: accepted },
      });
      sessionA = { projectId: PROJECT_A, headRevisionId: acceptedResult.headRevisionId };

      const currentAfterAccepted = (await h.api.listShots({ projectId: PROJECT_A })).find(
        (shot) => shot.id === SHOT_A,
      )!;
      const temporarilyEdited = currentAfterAccepted.capability!.map((invocation) =>
        invocation.instanceId?.endsWith("--headline-b") === true
          ? {
              ...invocation,
              params: { ...invocation.params, headline: "Temporary reverted headline" },
            }
          : invocation,
      );
      const temporaryResult = await h.facade.updateShot(sessionA, {
        shotId: SHOT_A,
        patch: { capability: temporarilyEdited },
      });
      sessionA = { projectId: PROJECT_A, headRevisionId: temporaryResult.headRevisionId };

      const currentAfterTemporary = (await h.api.listShots({ projectId: PROJECT_A })).find(
        (shot) => shot.id === SHOT_A,
      )!;
      const reverted = currentAfterTemporary.capability!.map((invocation) =>
        invocation.instanceId?.endsWith("--headline-b") === true
          ? { ...invocation, params: { ...invocation.params, headline: "Second headline" } }
          : invocation,
      );
      const revertedResult = await h.facade.updateShot(sessionA, {
        shotId: SHOT_A,
        patch: { capability: reverted },
      });
      sessionA = { projectId: PROJECT_A, headRevisionId: revertedResult.headRevisionId };

      // 3) Execute + durably archive a production run. No manual save button.
      const deliverableRef = h.addCas("S6-A-DELIVERABLE-MP4");
      const evidenceRef = h.addCas("S6-A-EVIDENCE-FRAME");
      const frozenA = await frozenPlanForShot(h, {
        projectId: PROJECT_A,
        shotId: SHOT_A,
        revisionId: sessionA.headRevisionId,
        dependencies: initialPayload.dependencies,
      });
      const outcomeA = await runManagedProduction(
        { connection: h.connection, casRoot: h.casRoot },
        {
          projectId: PROJECT_A,
          operation: "shot_export",
          context: { callerScope: "s6-test", requestToken: "s6-run-a" },
          requestPayload: { shotId: SHOT_A, revisionId: sessionA.headRevisionId },
          baseRevisionId: sessionA.headRevisionId,
        },
        {
          prepare: async () => ({ resolvedSnapshot: frozenA }),
          execute: async () => ({
            value: { path: "/out/s6-a.mp4" },
            executedIdentity: { renderer: "remotion@test", hostBuild: "s6-test-host" },
            resultManifest: { deliverableRef, evidenceRefs: [evidenceRef] },
            receipt: {
              shotId: SHOT_A,
              deliverableRef,
              evidenceRefs: [evidenceRef],
              libraryBindingRef: frozenA["libraryBindingRef"],
            },
            retentionEntries: [
              {
                objectRef: deliverableRef,
                role: "deliverable",
                retentionClass: "required_original",
              },
              { objectRef: evidenceRef, role: "evidence", retentionClass: "required_original" },
            ],
          }),
        },
      );
      expect(outcomeA.run.executionStatus).toBe("succeeded");
      expect(outcomeA.run.archiveStatus).toBe("durable");

      const outbox = createExtractionOutboxStore(h.connection);
      const taskA = outbox.listTasks({ runId: outcomeA.run.runId });
      expect(taskA).toHaveLength(1);
      expect(taskA[0]!.status).toBe("pending");

      // 4) The durable archive alone triggers extraction.
      const installedIds: string[] = [];
      const drained = drainExtractionOutbox(
        extractionDeps(h, {
          onLibraryItemInstalled: (envelope) => {
            installedIds.push(`${envelope.pin.id}@${envelope.pin.version}`);
          },
        }),
      );
      const candidateA = drained.find((result) => result.runId === outcomeA.run.runId)!;
      expect(candidateA.status).toBe("published");
      expect(candidateA.published).toBe(true);
      expect(candidateA.pin?.id).toBe(RECIPE_ID);
      expect(candidateA.pin?.version).toBe("1.1.0");
      expect(candidateA.pin?.digest).not.toBe(initialPin.digest);
      expect(installedIds).toContain(`${RECIPE_ID}@1.1.0`);

      const envelope = candidateA.envelope!;
      const candidatePayload = envelope.payload as LibraryPayloadV2;
      const candidateContent = candidatePayload.content as RecipeContent;
      expect(candidateContent.instances).toHaveLength(4);
      expect(
        candidateContent.instances.find((spec) => spec.instanceId === "headline-a")!.params[
          "headline"
        ],
      ).toBe("Accepted headline");
      expect(
        candidateContent.instances.find((spec) => spec.instanceId === "headline-b")!.params[
          "headline"
        ],
      ).toBe("Second headline");
      expect(JSON.stringify(candidateContent)).not.toContain("Temporary reverted headline");
      expect(candidateContent.camera?.move).toBe("push");
      expect(candidateContent.transition?.type).toBe("fade");
      expect(candidatePayload.dependencies.map((dependency) => dependency.ref)).toContain(imageRef);
      expect(candidatePayload.provenance.sourceRunId).toBe(outcomeA.run.runId);
      expect(candidatePayload.provenance.sourceAttemptId).toBe(outcomeA.attempt.attemptId);
      expect(candidateA.sourceLibraryBindingRef).toBe(frozenA["libraryBindingRef"]);

      // The proof is bound to real, readable CAS evidence.
      expect(envelope.proof?.evidenceRefs).toContain(evidenceRef);
      const verdict = verifyLibraryProof(envelope, {
        readObject: (ref) => h.cas.readObject(ref),
      });
      expect(verdict.status).toBe("verified");
      expect(verdict.verified).toBe(true);

      const installRecord = h.library.getInstallRecord(candidateA.pin!);
      expect(installRecord?.status).toBe("ready");
      expect(installRecord?.verificationStatus).toBe("verified");
      expect(
        createProductionStore(h.connection, h.casRoot).getRunById(outcomeA.run.runId)!.reuseStatus,
      ).toBe("published");
      expect(outbox.getTask(taskA[0]!.taskId)!.status).toBe("published");
      expect(outbox.getTask(taskA[0]!.taskId)!.proofRef).toBeTruthy();

      // 5) Project B discovers the EXACT new pin through `find_recipe`.
      const sessionB = { projectId: PROJECT_B, headRevisionId: h.headOf(PROJECT_B) };
      const found = await h.facade.findRecipe(sessionB, { query: RECIPE_ID });
      const candidateB = (found.libraryItems ?? []).find(
        (item) => item.pin.id === RECIPE_ID && item.pin.version === "1.1.0",
      );
      expect(candidateB).toBeDefined();
      expect(candidateB!.status).toBe("ready");
      expect(candidateB!.pin.digest).toBe(candidateA.pin!.digest);

      // 6) Project B applies it through the standard model protocol.
      const appliedB = await h.facade.updateShot(sessionB, {
        shotId: SHOT_B,
        patch: { libraryItem: { pin: candidateB!.pin, mode: "append" } },
      });
      expect(appliedB.libraryApplication?.appliedPin.version).toBe("1.1.0");
      expect(appliedB.libraryApplication?.instanceIds).toHaveLength(6);

      const shotB = (await h.api.listShots({ projectId: PROJECT_B })).find(
        (shot) => shot.id === SHOT_B,
      )!;
      expect(shotB.libraryBindingRef).toBeTruthy();
      const bindingB = JSON.parse(
        new TextDecoder("utf-8").decode(h.cas.readObject(shotB.libraryBindingRef!)),
      ) as LibraryBindingDocument;
      const groupB = bindingB.groups.find((group) => group.pin.version === "1.1.0")!;
      expect(groupB.provenance.sourceRunId).toBe(outcomeA.run.runId);
      expect(groupB.provenance.sourceAttemptId).toBe(outcomeA.attempt.attemptId);

      // 7) Project B runs its own production referencing A's pin + run.
      const bDeliverable = h.addCas("S6-B-DELIVERABLE-MP4");
      const bEvidence = h.addCas("S6-B-EVIDENCE-FRAME");
      const frozenB = await frozenPlanForShot(h, {
        projectId: PROJECT_B,
        shotId: SHOT_B,
        revisionId: appliedB.headRevisionId,
        dependencies: candidatePayload.dependencies,
      });
      const outcomeB = await runManagedProduction(
        { connection: h.connection, casRoot: h.casRoot },
        {
          projectId: PROJECT_B,
          operation: "shot_export",
          context: { callerScope: "s6-test", requestToken: "s6-run-b" },
          requestPayload: { shotId: SHOT_B, revisionId: appliedB.headRevisionId },
          baseRevisionId: appliedB.headRevisionId,
        },
        {
          prepare: async () => ({ resolvedSnapshot: frozenB }),
          execute: async () => ({
            value: { path: "/out/s6-b.mp4" },
            executedIdentity: { renderer: "remotion@test", hostBuild: "s6-test-host" },
            resultManifest: {
              deliverableRef: bDeliverable,
              evidenceRefs: [bEvidence],
              librarySourceRunId: outcomeA.run.runId,
            },
            receipt: {
              shotId: SHOT_B,
              deliverableRef: bDeliverable,
              appliedLibraryPin: candidateB!.pin,
              librarySourceRunId: outcomeA.run.runId,
            },
            retentionEntries: [
              {
                objectRef: bDeliverable,
                role: "deliverable",
                retentionClass: "required_original",
              },
              { objectRef: bEvidence, role: "evidence", retentionClass: "required_original" },
            ],
          }),
        },
      );
      expect(outcomeB.run.archiveStatus).toBe("durable");
      const store = createProductionStore(h.connection, h.casRoot);
      const receiptB = store.getRunReceipt(outcomeB.run.runId)!;
      expect((receiptB["receipt"] as Record<string, unknown>)["librarySourceRunId"]).toBe(
        outcomeA.run.runId,
      );
      const resolvedB = (
        JSON.parse(
          new TextDecoder("utf-8").decode(h.cas.readObject(outcomeB.run.resolvedSnapshotRef!)),
        ) as { resolved: Record<string, unknown> }
      ).resolved;
      expect(resolvedB["libraryBindingRef"]).toBe(shotB.libraryBindingRef);

      // 8) An unchanged second production is `no-change`: no 1.2.0 is minted.
      const drainB = drainExtractionOutbox(extractionDeps(h));
      const noChange = drainB.find((result) => result.runId === outcomeB.run.runId)!;
      expect(noChange.status).toBe("no-change");
      expect(noChange.noChange).toBe(true);
      expect(noChange.published).toBe(false);
      expect(noChange.pin).toEqual(candidateA.pin);
      expect(outbox.listTasks({ runId: outcomeB.run.runId })[0]!.status).toBe("no-change");
      expect(store.getRunById(outcomeB.run.runId)!.reuseStatus).toBe("no-change");

      const versions = h.library
        .listCatalog({ includeDeprecated: true })
        .filter((entry) => entry.pin.id === RECIPE_ID)
        .map((entry) => entry.pin.version)
        .sort();
      expect(versions).toEqual(["1.0.0", "1.1.0"]);
      expect(versions).not.toContain("1.2.0");
    } finally {
      h.connection.close();
    }
  });

  it("keeps a failed production diagnostic-only and never publishes a visual asset (RA-26)", async () => {
    const h = await bootHarness();
    try {
      const frozen = await frozenPlanForShot(h, {
        projectId: PROJECT_A,
        shotId: SHOT_A,
        revisionId: h.headOf(PROJECT_A),
        dependencies: [],
      });
      const outcome = await runManagedProduction(
        { connection: h.connection, casRoot: h.casRoot },
        {
          projectId: PROJECT_A,
          operation: "shot_export",
          context: { callerScope: "s6-test", requestToken: "s6-run-failed" },
          requestPayload: { shotId: SHOT_A },
          baseRevisionId: h.headOf(PROJECT_A),
        },
        {
          prepare: async () => ({ resolvedSnapshot: frozen }),
          execute: async () => {
            throw new Error("renderer exploded");
          },
        },
      );
      expect(outcome.run.executionStatus).toBe("failed");
      expect(outcome.run.archiveStatus).toBe("durable");

      const outbox = createExtractionOutboxStore(h.connection);
      const task = outbox.listTasks({ runId: outcome.run.runId })[0]!;
      expect(task.status).toBe("diagnostic-only");

      const catalogBefore = h.library.listCatalog({ includeDeprecated: true }).length;
      const summary = processExtractionOutboxTask(extractionDeps(h), task.taskId);
      expect(summary.status).toBe("diagnostic-only");
      expect(summary.published).toBe(false);
      expect(summary.noChange).toBe(false);
      expect(h.library.listCatalog({ includeDeprecated: true }).length).toBe(catalogBefore);
      expect(
        createProductionStore(h.connection, h.casRoot).getRunById(outcome.run.runId)!.reuseStatus,
      ).not.toBe("published");
    } finally {
      h.connection.close();
    }
  });

  it("resumes from the persisted checkpoint after a crash before acknowledgement (RA-17)", async () => {
    const h = await bootHarness();
    try {
      const imageRef = h.addCas("S6-CRASH-IMAGE");
      const payload = makeRecipePayload(imageRef, { kind: "global" });
      const initialPin = publishAndInstall(h, payload, { id: RECIPE_ID, viewerScope: {} });
      const applied = await h.facade.updateShot(
        { projectId: PROJECT_A, headRevisionId: h.headOf(PROJECT_A) },
        { shotId: SHOT_A, patch: { libraryItem: { pin: initialPin, mode: "append" } } },
      );
      const deliverableRef = h.addCas("S6-CRASH-MP4");
      const evidenceRef = h.addCas("S6-CRASH-EVIDENCE");
      const frozen = await frozenPlanForShot(h, {
        projectId: PROJECT_A,
        shotId: SHOT_A,
        revisionId: applied.headRevisionId,
        dependencies: payload.dependencies,
      });
      const outcome = await runManagedProduction(
        { connection: h.connection, casRoot: h.casRoot },
        {
          projectId: PROJECT_A,
          operation: "shot_export",
          context: { callerScope: "s6-test", requestToken: "s6-run-crash" },
          requestPayload: { shotId: SHOT_A },
          baseRevisionId: applied.headRevisionId,
        },
        {
          prepare: async () => ({ resolvedSnapshot: frozen }),
          execute: async () => ({
            value: "ok",
            executedIdentity: { renderer: "remotion@test" },
            resultManifest: { deliverableRef },
            receipt: { deliverableRef },
            retentionEntries: [
              {
                objectRef: deliverableRef,
                role: "deliverable",
                retentionClass: "required_original",
              },
              { objectRef: evidenceRef, role: "evidence", retentionClass: "required_original" },
            ],
          }),
        },
      );
      expect(outcome.run.archiveStatus).toBe("durable");

      const outbox = createExtractionOutboxStore(h.connection);
      const task = outbox.listTasks({ runId: outcome.run.runId })[0]!;

      let crashed = false;
      expect(() =>
        processExtractionOutboxTask(
          extractionDeps(h, {
            hooks: {
              beforeAcknowledge: () => {
                if (!crashed) {
                  crashed = true;
                  throw new Error("simulated crash before acknowledgement");
                }
              },
            },
          }),
          task.taskId,
        ),
      ).toThrow(/simulated crash/);
      expect(crashed).toBe(true);

      const stuck = outbox.getTask(task.taskId)!;
      expect(stuck.status).toBe("verifying");
      expect(stuck.checkpointJson).toBeTruthy();
      const checkpoint = JSON.parse(stuck.checkpointJson!) as ExtractionCheckpointV1;
      expect(checkpoint.version).toBe("1.1.0");
      const firstPin: LibraryItemPin = {
        id: checkpoint.logicalId,
        version: checkpoint.version,
        digest: checkpoint.digest,
      };
      // The crash happened AFTER the package was written: the exact bytes exist.
      expect(h.library.getPackage(firstPin)).not.toBeNull();

      // Retrying resumes from the checkpoint and completes the SAME pin.
      const retried = processExtractionOutboxTask(extractionDeps(h), task.taskId);
      expect(retried.status).toBe("published");
      expect(retried.pin).toEqual(firstPin);
      expect(outbox.getTask(task.taskId)!.status).toBe("published");
      const versions = h.library
        .listCatalog({ includeDeprecated: true })
        .filter((entry) => entry.pin.id === RECIPE_ID)
        .map((entry) => entry.pin.version)
        .sort();
      expect(versions).toEqual(["1.0.0", "1.1.0"]);
    } finally {
      h.connection.close();
    }
  });

  it("refuses to promote a candidate with a project-private dependency to global (RA-09/RA-26)", async () => {
    const h = await bootHarness();
    try {
      const imageRef = h.addCas("S6-PRIVATE-IMAGE");
      const privateScope: LibraryScope = { kind: "project", projectId: PROJECT_A };
      const payload = makeRecipePayload(imageRef, privateScope);
      const initialPin = publishAndInstall(h, payload, {
        id: RECIPE_ID,
        viewerScope: { projectId: PROJECT_A },
      });
      const applied = await applyLibraryPlanIfHead(
        { connection: h.connection, assetLibrary: h.library, casRoot: h.casRoot },
        {
          projectId: PROJECT_A,
          targetShotId: SHOT_A,
          itemPin: initialPin,
          expectedHeadRevisionId: h.headOf(PROJECT_A),
          viewerScope: { projectId: PROJECT_A },
        },
      );
      const deliverableRef = h.addCas("S6-PRIVATE-MP4");
      const evidenceRef = h.addCas("S6-PRIVATE-EVIDENCE");
      const frozen = await frozenPlanForShot(h, {
        projectId: PROJECT_A,
        shotId: SHOT_A,
        revisionId: applied.headRevisionId,
        dependencies: payload.dependencies,
      });
      const outcome = await runManagedProduction(
        { connection: h.connection, casRoot: h.casRoot },
        {
          projectId: PROJECT_A,
          operation: "shot_export",
          context: { callerScope: "s6-test", requestToken: "s6-run-private" },
          requestPayload: { shotId: SHOT_A },
          baseRevisionId: applied.headRevisionId,
        },
        {
          prepare: async () => ({ resolvedSnapshot: frozen }),
          execute: async () => ({
            value: "ok",
            executedIdentity: { renderer: "remotion@test" },
            resultManifest: { deliverableRef },
            receipt: { deliverableRef },
            retentionEntries: [
              {
                objectRef: deliverableRef,
                role: "deliverable",
                retentionClass: "required_original",
              },
              { objectRef: evidenceRef, role: "evidence", retentionClass: "required_original" },
            ],
          }),
        },
      );
      expect(outcome.run.archiveStatus).toBe("durable");
      const outbox = createExtractionOutboxStore(h.connection);
      const task = outbox.listTasks({ runId: outcome.run.runId })[0]!;

      let thrown: unknown;
      try {
        processExtractionOutboxTask(
          extractionDeps(h, { requestedScope: { kind: "global" } }),
          task.taskId,
        );
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(LibraryError);
      expect((thrown as LibraryError).code).toBe("LIBRARY_SCOPE_VIOLATION");
      expect(outbox.getTask(task.taskId)!.status).toBe("failed");
      const promoted = h.library
        .listCatalog({ includeDeprecated: true })
        .find((entry) => entry.pin.id === RECIPE_ID && entry.pin.version === "1.1.0");
      expect(promoted).toBeUndefined();
    } finally {
      h.connection.close();
    }
  });
});
