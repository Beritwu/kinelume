// FP17-independent-review-channel — Core review channel tests (node §10/§11).
//
// Real SQLite + a real filesystem CAS root; the model and the image materializer
// are deterministic fixtures (the deterministic-fixture end-to-end the node
// requires, proving the LINK LOGIC: independent context → derived image →
// VisualFinding → advisory registry entry → bounded RepairProposal → new
// revision → re-observe → rollback). The real-model / real-render end-to-end is
// the `REAL_MODEL=1`-gated app suite.
//
// Negatives (node §10): missing baseline revision, stale revision, attempted
// fail-closed registration, iteration above the ceiling, and review from the
// authoring context are each rejected. The repair keeps all six AI-16
// invariants and the CAS head guard.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  computeContentHash,
  createEvidenceStore,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  getLatestRevision,
  openProjectStore,
  runMigrations,
  type EvidenceStore,
  type ProjectStoreConnection,
} from "@motion/project-store";
import {
  REVIEW_RULE_VERSION,
  createCheckRegistry,
  encodeRgbaPng,
  type CheckRegistry,
} from "@motion/verifier";
import {
  ReviewChannelError,
  createAuthoringContext,
  createEvidenceImageMaterializer,
  createProjectCommandApi,
  createReviewChannel,
  createReviewContext,
  rollback,
  type ProjectCommandApi,
  type ReviewChannel,
  type ReviewModelPort,
} from "@motion/core";

const PROJECT_ID = "proj-fp17";
const COMPOSITION = { width: 64, height: 64, fps: 30, durationInFrames: 90 };
const DOC_BYTES = Buffer.from('{"composition":"fp17-executed-document"}', "utf8");

let tempDir: string;
let casRoot: string;
let connection: ProjectStoreConnection;
let commands: ProjectCommandApi;
let evidenceStore: EvidenceStore;
let registry: CheckRegistry;
let channel: ReviewChannel;
let shotId: string;
let baseRevisionId: string;
let imageRef: string;

const model: ReviewModelPort = {
  async review(request) {
    if (request.images.length === 0) {
      throw new Error("the review model must receive at least one derived image");
    }
    return {
      checkSource: "vlm",
      confidence: "check",
      summary: "the shot duration does not match the intent (evidence only)",
      paramPath: "time.durationInFrames",
      correctedValue: 45,
      paramFamily: "time",
    };
  },
};

async function seed(): Promise<void> {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp17-review-"));
  casRoot = join(tempDir, "cas");
  const dbPath = join(tempDir, "store.sqlite");
  connection = openProjectStore(dbPath);
  runMigrations(connection);

  const docRegistry = createRendererDocumentRegistry();
  docRegistry.register({
    rendererId: "remotion",
    kind: "remotion-composition",
    versions: ["0.1.0"],
    validate: () => {},
  });
  const documents = createRendererDocumentStore(connection, casRoot, docRegistry);

  commands = createProjectCommandApi(connection);
  await commands.createProject({ id: PROJECT_ID, composition: COMPOSITION, seed: 7 });

  const admission = documents.putRendererDocument({
    projectId: PROJECT_ID,
    rendererId: "remotion",
    kind: "remotion-composition",
    version: "0.1.0",
    bytes: DOC_BYTES,
    trustedSource: "host-authoring-seam",
  });

  shotId = `${PROJECT_ID}:shot-1`;
  await commands.createShot({
    projectId: PROJECT_ID,
    id: shotId,
    order: 0,
    time: { startFrame: 0, durationInFrames: 90 },
    renderer: {
      rendererId: "remotion",
      document: { kind: "remotion-composition", ref: admission.ref },
    },
    acceptance: [],
  });
  const revision = await commands.commitRevision({ projectId: PROJECT_ID });
  baseRevisionId = revision.revisionId;

  evidenceStore = createEvidenceStore(connection, casRoot);
  const png = encodeRgbaPng(4, 4, new Uint8Array(4 * 4 * 4).fill(200));
  const record = evidenceStore.putEvidence({
    projectId: PROJECT_ID,
    kind: "still",
    bytes: png,
    binding: {
      revisionId: baseRevisionId,
      frameIndex: 0,
      executedDocumentRef: admission.ref,
      shotId,
    },
    referenceEligible: true,
  });
  imageRef = record.ref;

  registry = createCheckRegistry();
  channel = createReviewChannel({
    connection,
    commandApi: commands,
    evidenceStore,
    casRoot,
    registry,
    model,
    materializer: createEvidenceImageMaterializer(evidenceStore),
    now: () => "2026-10-16T00:00:00.000Z",
  });
}

function putBundle() {
  return channel.putBundle({
    evidenceRefs: [imageRef],
    baselineRevision: { project_id: PROJECT_ID, revision_id: baseRevisionId },
    ruleVersion: REVIEW_RULE_VERSION,
  });
}

async function review(): Promise<ReturnType<ReviewChannel["runIndependentReview"]>> {
  const bundle = putBundle();
  return channel.runIndependentReview(createReviewContext(), createAuthoringContext("authoring:1"), bundle.bundleRef);
}

beforeEach(async () => {
  await seed();
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("§10 real path (deterministic fixture) — finding → advisory entry → bounded repair", () => {
  it("produces an advisory entry, a proposal and a new revision, and re-observes", async () => {
    const bundle = putBundle();
    const { finding, reportRef } = await channel.runIndependentReview(
      createReviewContext(),
      createAuthoringContext("authoring:1"),
      bundle.bundleRef,
    );
    expect(finding.checkSource).toBe("vlm");
    expect(finding.evidenceRefs).toEqual([imageRef]);
    // The report is persisted as evidence (content-addressed), never as truth.
    expect(channel.getReport(reportRef)).toContain("visual_finding_report");

    const result = await channel.submitVisualFinding(bundle.bundleRef, finding, {
      execute: true,
      acceptance: "accept",
      reverify: () => null,
    });

    expect(result.registryEntryId).toMatch(/^VF-/);
    const entry = registry.get(result.registryEntryId);
    expect(entry).toBeDefined();
    expect(entry?.gate).toBe("advisory");
    expect(entry?.measurement).toBe("vlm");
    expect(entry?.confidence).toBe("check");
    expect(entry?.["evidence-ref"].casRef).toBe(imageRef);

    expect(result.proposal).toBeDefined();
    expect(result.proposalId).toMatch(/^sha256:/);
    expect(result.proposal?.shot_scope).toBe("single-shot");
    expect(result.proposal?.predicted_diff[0]?.param_path).toBe("time.durationInFrames");

    expect(result.newRevision).toBeDefined();
    expect(result.newRevision?.revision_id).not.toBe(baseRevisionId);
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(
      result.newRevision?.revision_id,
    );

    // The repaired Shot changed — the observable a re-render would surface.
    const shots = await commands.listShots({ projectId: PROJECT_ID });
    expect(shots.find((shot) => shot.id === shotId)?.time.durationInFrames).toBe(45);

    // No gate state changes: the review added only an advisory entry.
    expect(registry.query({ gate: "fail-closed" })).toEqual([]);
    // The bounded loop executed exactly one round and re-observed to convergence.
    expect(result.repairLoop?.iterations_executed).toBe(1);
    expect(result.repairLoop?.terminated).toBe(false);
  });

  it("routes onto an existing advisory entry without registering a duplicate", async () => {
    const bundle = putBundle();
    const { finding } = await channel.runIndependentReview(
      createReviewContext(),
      createAuthoringContext("authoring:1"),
      bundle.bundleRef,
    );
    // Pre-register an advisory entry the finding routes to.
    registry.register([
      {
        id: "P1",
        "layer-tag": "perceptual",
        measurement: "program",
        gate: "advisory",
        confidence: "check",
        "evidence-ref": { casRef: imageRef },
      },
    ]);
    const routed = await channel.submitVisualFinding(bundle.bundleRef, {
      ...finding,
      advice: { checkId: "P1", confidence: "check" },
    });
    expect(routed.registryEntryId).toBe("P1");
    expect(routed.routedToExisting).toBe(true);
    expect(registry.size).toBe(1);
  });

  it("re-render changes frame hashes (A/B comparison) after the bounded repair", async () => {
    // A deterministic render model: the "re-render" of the shot is a pure
    // function of the shot's current duration and the current head revision —
    // exactly the inputs a real re-render consumes. Its per-frame hashes are the
    // A/B observable node §10 requires.
    const renderHashes = async (): Promise<readonly string[]> => {
      const shots = await commands.listShots({ projectId: PROJECT_ID });
      const shot = shots.find((entry) => entry.id === shotId);
      const head = getLatestRevision(connection, PROJECT_ID);
      const key = `${shot?.time.durationInFrames}:${head?.revisionId}`;
      return [0, 1, 2].map((frame) => computeContentHash(Buffer.from(`${key}:${frame}`, "utf8")));
    };

    const before = await renderHashes();
    const bundle = putBundle();
    const { finding } = await channel.runIndependentReview(
      createReviewContext(),
      createAuthoringContext("authoring:1"),
      bundle.bundleRef,
    );
    await channel.submitVisualFinding(bundle.bundleRef, finding, {
      execute: true,
      acceptance: "accept",
      reverify: () => null,
    });
    const after = await renderHashes();

    expect(after).not.toEqual(before);
    expect(after[0]).not.toBe(before[0]);
  });

  it("a finding without a located parameter changes no gate state and yields no proposal", async () => {
    const bundle = putBundle();
    const { finding } = await channel.runIndependentReview(
      createReviewContext(),
      createAuthoringContext("authoring:1"),
      bundle.bundleRef,
    );
    const result = await channel.submitVisualFinding(bundle.bundleRef, {
      ...finding,
      advice: { confidence: "suspect", summary: "no located parameter" },
    });
    expect(result.proposal).toBeUndefined();
    expect(registry.get(result.registryEntryId)?.gate).toBe("advisory");
    expect(registry.query({ gate: "fail-closed" })).toEqual([]);
  });
});

describe("§10 negatives", () => {
  it("rejects a finding with a missing baseline revision", async () => {
    const bundle = putBundle();
    const { finding } = await review();
    const { baselineRevision: _drop, ...withoutBaseline } = finding;
    void _drop;
    await expect(
      channel.submitVisualFinding(bundle.bundleRef, withoutBaseline as never),
    ).rejects.toMatchObject({ code: "invalid-visual-finding" });
  });

  it("rejects a finding whose baseline revision is absent from the store", async () => {
    const orphanBaseline = {
      project_id: "proj-fp17-empty",
      revision_id: `sha256:${"0".repeat(64)}`,
    };
    const orphan = channel.putBundle({
      evidenceRefs: [imageRef],
      baselineRevision: orphanBaseline,
      ruleVersion: REVIEW_RULE_VERSION,
    });
    const finding = {
      baselineRevision: orphanBaseline,
      evidenceRefs: [imageRef],
      checkSource: "vlm" as const,
      ruleVersion: REVIEW_RULE_VERSION,
    };
    await expect(channel.submitVisualFinding(orphan.bundleRef, finding)).rejects.toMatchObject({
      code: "baseline-revision-missing",
    });
  });

  it("rejects a stale finding after the head moved", async () => {
    const bundle = putBundle();
    const { finding } = await channel.runIndependentReview(
      createReviewContext(),
      createAuthoringContext("authoring:1"),
      bundle.bundleRef,
    );
    await channel.submitVisualFinding(bundle.bundleRef, finding, {
      execute: true,
      acceptance: "accept",
      reverify: () => null,
    });
    await expect(channel.submitVisualFinding(bundle.bundleRef, finding)).rejects.toMatchObject({
      code: "stale-revision",
    });
  });

  it("rejects an attempted fail-closed registration", async () => {
    const bundle = putBundle();
    const { finding } = await review();
    await expect(
      channel.submitVisualFinding(bundle.bundleRef, {
        ...finding,
        advice: {
          confidence: "check",
          paramPath: "time.durationInFrames",
          correctedValue: 45,
          gate: "fail-closed",
        },
      }),
    ).rejects.toMatchObject({ code: "fail-closed-forbidden" });
    expect(registry.query({ gate: "fail-closed" })).toEqual([]);
  });

  it("rejects a max_iterations above the frozen ceiling", async () => {
    const bundle = putBundle();
    const { finding } = await review();
    await expect(
      channel.submitVisualFinding(bundle.bundleRef, finding, {
        execute: true,
        acceptance: "accept",
        iterationPolicy: { max_iterations: 5, no_progress_detection: true },
        reverify: () => null,
      }),
    ).rejects.toMatchObject({ code: "invalid-iteration-policy" });
  });

  it("rejects a review run from the authoring context", async () => {
    const bundle = putBundle();
    const reviewCtx = createReviewContext();
    await expect(
      channel.runIndependentReview(reviewCtx, { contextId: reviewCtx.contextId }, bundle.bundleRef),
    ).rejects.toMatchObject({ code: "review-context-not-independent" });
    await expect(
      channel.runIndependentReview(
        { contextId: "review:shared", kind: "review", sharesTranscriptWithAuthoring: true },
        createAuthoringContext("authoring:1"),
        bundle.bundleRef,
      ),
    ).rejects.toMatchObject({ code: "review-context-not-independent" });
  });

  it("rejects a non-derived (reference-ineligible) review image", async () => {
    const png = encodeRgbaPng(2, 2, new Uint8Array(2 * 2 * 4).fill(10));
    const ineligible = evidenceStore.putEvidence({
      projectId: PROJECT_ID,
      kind: "still",
      bytes: png,
      binding: {
        revisionId: baseRevisionId,
        frameIndex: 1,
        executedDocumentRef: imageRefBindingDoc(),
        shotId,
      },
      referenceEligible: false,
    });
    const bundle = channel.putBundle({
      evidenceRefs: [ineligible.ref],
      baselineRevision: { project_id: PROJECT_ID, revision_id: baseRevisionId },
      ruleVersion: REVIEW_RULE_VERSION,
    });
    const { finding } = await review();
    await expect(
      channel.submitVisualFinding(bundle.bundleRef, { ...finding, evidenceRefs: [ineligible.ref] }),
    ).rejects.toMatchObject({ code: "evidence-ineligible" });
  });
});

describe("§10 rollback and AI-16 invariants", () => {
  it("a CAS-guarded rollback restores the previous head", async () => {
    const bundle = putBundle();
    const { finding } = await channel.runIndependentReview(
      createReviewContext(),
      createAuthoringContext("authoring:1"),
      bundle.bundleRef,
    );
    const result = await channel.submitVisualFinding(bundle.bundleRef, finding, {
      execute: true,
      acceptance: "accept",
      reverify: () => null,
    });
    expect(result.newRevision).toBeDefined();
    const proposal = result.proposal;
    expect(proposal).toBeDefined();
    await rollback(proposal!.rollback_point, {
      ports: { connection, commands },
      expectedHeadRevisionId: result.newRevision!.revision_id,
    });
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(baseRevisionId);
  });

  it("the channel refuses execution with no reverify port (re-observe is mandatory)", async () => {
    const bundle = putBundle();
    const { finding } = await review();
    await expect(
      channel.submitVisualFinding(bundle.bundleRef, finding, { execute: true, acceptance: "accept" }),
    ).rejects.toMatchObject({ code: "repair-refused" });
  });

  it("refuses to execute a non-fast-lane finding with no acceptance (AI-16 graded default)", async () => {
    const bundle = putBundle();
    const { finding } = await review();
    await expect(
      channel.submitVisualFinding(bundle.bundleRef, finding, { execute: true, reverify: () => null }),
    ).rejects.toMatchObject({ code: "repair-refused" });
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(baseRevisionId);
  });
});

/** The executed document ref used by the seeded evidence (read back from FP14). */
function imageRefBindingDoc(): string {
  const resolved = evidenceStore.resolveEvidence({ projectId: PROJECT_ID, ref: imageRef });
  return resolved.binding.executedDocumentRef;
}

describe("§10 ReviewChannelError is a typed, fail-closed refusal", () => {
  it("carries a machine-readable code", () => {
    const error = new ReviewChannelError("stale-revision", "stale");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("ReviewChannelError");
    expect(error.code).toBe("stale-revision");
  });
});
