// FP17-independent-review-channel — REAL stack end-to-end (REAL_MODEL-gated).
//
// Node §13/§10 and the run brief: at least one real-stack end-to-end — a real
// derived review image (FP13/FP14), reviewed by the REAL opencode-go
// `deepseek-v4-flash` model through the FP47 gateway (FP15 transport), producing
// a VisualFinding that is routed to an advisory registry entry. Gated by
// `REAL_MODEL=1`, so the default regression opens NO socket.
//
// The real model's "finding" is non-deterministic, so this suite asserts the
// STRUCTURE and the LINK only (evidence binding, FP47 call, advisory entry,
// routing), never what the model said. The deterministic-fixture end-to-end
// (`packages/core/src/review/review.test.ts`) proves the link logic.
//
// The review image is a real RGBA PNG produced by the verifier's real encoder
// and admitted through FP14, so the byte path (CAS → FP14 → FP15 → data-URI →
// model) is real end to end.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";
import {
  createCasByteStore,
  createEvidenceStore,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  getLatestRevision,
  openProjectStore,
  runMigrations,
  type CasByteStore,
  type EvidenceStore,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { createCostGovernanceApi, createCredentialAliasStore } from "@motion/core/cost";
import {
  REVIEW_RULE_VERSION,
  createCheckRegistry,
  encodeRgbaPng,
  type CheckRegistry,
} from "@motion/verifier";
import {
  createAuthoringContext,
  createProjectCommandApi,
  createReviewChannel,
  createReviewContext,
  type ProjectCommandApi,
  type ReviewImageMaterializeRequest,
  type ReviewImageMaterializer,
  type ReviewImagePayload,
  type ReviewModelPort,
  type ReviewModelRequest,
} from "@motion/core";

import { createReviewImageDeliverer } from "../../src/server/review-image.js";
import {
  OPENCODE_GO_MODEL_ID,
  OPENCODE_GO_PROVIDER_ID,
  buildOpencodeGoReviewRequestBody,
  createOpencodeGoGateway,
  parseOpencodeGoChatCompletion,
  prepareOpencodeGoSubscriptionApproval,
  type OpencodeGoGatewayHandle,
} from "../../src/providers/opencode-go.js";

const REAL_MODEL = process.env.REAL_MODEL === "1";
const PROJECT_ID = "proj-fp17-real";
const COMPOSITION = { width: 128, height: 72, fps: 30, durationInFrames: 90 };
const DOC_KIND = "remotion-composition";
const DOC_VERSION = "0.1.0";

interface RealStack {
  readonly tempDir: string;
  readonly connection: ProjectStoreConnection;
  readonly casRoot: string;
  readonly cas: CasByteStore;
  readonly evidenceStore: EvidenceStore;
  readonly commands: ProjectCommandApi;
  readonly handle: OpencodeGoGatewayHandle;
  readonly shotId: string;
  readonly baseRevisionId: string;
  readonly imageRef: string;
}

async function assemble(): Promise<RealStack> {
  const tempDir = mkdtempSync(join(tmpdir(), "motion-fp17-real-"));
  const casRoot = join(tempDir, "cas");
  mkdirSync(casRoot, { recursive: true });
  const connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);

  const commands = createProjectCommandApi(connection);
  await commands.createProject({ id: PROJECT_ID, composition: COMPOSITION, seed: 7 });

  const docRegistry = createRendererDocumentRegistry();
  docRegistry.register({
    rendererId: "remotion",
    kind: DOC_KIND,
    versions: [DOC_VERSION],
    validate: () => {},
  });
  const documents = createRendererDocumentStore(connection, casRoot, docRegistry);
  const executedDocumentRef = documents.putRendererDocument({
    projectId: PROJECT_ID,
    rendererId: "remotion",
    kind: DOC_KIND,
    version: DOC_VERSION,
    bytes: Buffer.from('{"composition":"fp17-real-doc"}', "utf8"),
    trustedSource: "host-authoring-seam",
  }).ref;

  const shotId = `${PROJECT_ID}:shot-1`;
  await commands.createShot({
    projectId: PROJECT_ID,
    id: shotId,
    order: 0,
    time: { startFrame: 0, durationInFrames: 90 },
    renderer: { rendererId: "remotion", document: { kind: DOC_KIND, ref: executedDocumentRef } },
    acceptance: [],
  });
  const baseRevisionId = (await commands.commitRevision({ projectId: PROJECT_ID })).revisionId;

  const evidenceStore = createEvidenceStore(connection, casRoot);
  const bytes = encodeRgbaPng(96, 54, new Uint8Array(96 * 54 * 4).fill(180));
  const imageRef = evidenceStore.putEvidence({
    projectId: PROJECT_ID,
    kind: "contact-sheet",
    bytes,
    binding: { revisionId: baseRevisionId, frameIndex: 0, executedDocumentRef, shotId },
    referenceEligible: true,
  }).ref;

  const cas = createCasByteStore(connection, casRoot);
  const cost = createCostGovernanceApi({ connection });
  const credentials = createCredentialAliasStore();
  const handle = createOpencodeGoGateway({
    connection,
    casRoot,
    cost,
    credentialStore: credentials,
    sessionId: `fp17-real-${Date.now()}`,
  });

  return {
    tempDir,
    connection,
    casRoot,
    cas,
    evidenceStore,
    commands,
    handle,
    shotId,
    baseRevisionId,
    imageRef,
  };
}

/** The FP15 transport (caps) + FP14 binding (derived-only) materializer. */
function fp15Materializer(stack: RealStack): ReviewImageMaterializer {
  const deliverer = createReviewImageDeliverer({
    connection: stack.connection,
    evidenceStore: stack.evidenceStore,
  });
  return {
    async materialize(
      request: ReviewImageMaterializeRequest,
    ): Promise<readonly ReviewImagePayload[]> {
      const payloads: ReviewImagePayload[] = [];
      for (const ref of request.refs) {
        const resolved = stack.evidenceStore.resolveEvidence({
          projectId: request.projectId,
          ref,
          purpose: "review",
        });
        const delivery = await deliverer.deliverRequest({
          projectId: request.projectId,
          images: [
            {
              observationId: `obs-${ref.slice(-8)}`,
              revisionId: resolved.binding.revisionId,
              frameIndex: resolved.binding.frameIndex,
              evidenceRef: ref,
              sha256: ref,
              mime: "image/png",
            },
          ],
        });
        const block = delivery.content.find((entry) => entry.type === "image");
        if (block === undefined || block.type !== "image") {
          throw new Error("FP15 transport produced no image block");
        }
        payloads.push({
          evidenceRef: ref,
          sha256: ref,
          mime: block.mimeType,
          bytes: Buffer.from(block.data, "base64"),
          binding: resolved.binding,
        });
      }
      return payloads;
    },
  };
}

/** Parse the model's JSON report, falling back to a text-only finding. */
function parseFinding(text: string): {
  checkSource: "vlm";
  confidence: "clean" | "check" | "suspect";
  summary: string;
  paramPath?: string;
  correctedValue?: unknown;
} {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
      const confidence =
        parsed["confidence"] === "clean" || parsed["confidence"] === "suspect"
          ? (parsed["confidence"] as "clean" | "suspect")
          : "check";
      return {
        checkSource: "vlm",
        confidence,
        summary: typeof parsed["summary"] === "string" ? parsed["summary"] : text,
        ...(typeof parsed["paramPath"] === "string" && parsed["paramPath"].length > 0
          ? { paramPath: parsed["paramPath"] }
          : {}),
        ...("correctedValue" in parsed ? { correctedValue: parsed["correctedValue"] } : {}),
      };
    } catch {
      // fall through to the text-only finding
    }
  }
  return { checkSource: "vlm", confidence: "check", summary: text };
}

/** The review-model port: the REAL opencode-go call through the FP47 gateway. */
function opencodeGoModel(stack: RealStack, costEvents: { opId: string }[]): ReviewModelPort {
  return {
    async review(request: ReviewModelRequest) {
      stack.handle.assertAvailable();
      const body = buildOpencodeGoReviewRequestBody({
        prompt: request.prompt,
        images: request.images.map((image) => ({
          mimeType: image.mime,
          data: Buffer.from(image.bytes).toString("base64"),
        })),
      });
      const requestRef = stack.cas.putObject(body).contentHash;
      const opId = `fp17-real-${request.bundleRef.slice(-8)}-${costEvents.length}`;
      costEvents.push({ opId });
      const approval = await prepareOpencodeGoSubscriptionApproval(
        createCostGovernanceApi({ connection: stack.connection }),
        { projectId: request.projectId, logicalPaidOperationId: opId, payloadRef: requestRef },
      );
      const gateway = await stack.handle.gateway.callExternalModel({
        providerId: OPENCODE_GO_PROVIDER_ID,
        modelId: OPENCODE_GO_MODEL_ID,
        payloadRef: requestRef,
        budgetContext: {
          projectId: request.projectId,
          logicalPaidOperationId: opId,
          sessionId: request.sessionId,
          approvalId: approval.approvalId,
          priceSource: approval.priceSource,
        },
      });
      const outputBytes =
        gateway.outputRef === null ? new Uint8Array() : stack.cas.readObject(gateway.outputRef);
      const text = parseOpencodeGoChatCompletion(outputBytes).content ?? "";
      return parseFinding(text);
    },
  };
}

let stack: RealStack | undefined;

afterAll(() => {
  if (stack !== undefined) {
    try {
      stack.connection.close();
    } catch {
      // already closed
    }
    rmSync(stack.tempDir, { recursive: true, force: true });
  }
});

describe.skipIf(!REAL_MODEL)("FP17 — real stack (REAL_MODEL=1)", () => {
  it(
    "a real model reviews a real derived image and the finding routes to an advisory entry",
    { timeout: 300_000 },
    async () => {
      stack = await assemble();
      const registry: CheckRegistry = createCheckRegistry();
      const costEvents: { opId: string }[] = [];
      const channel = createReviewChannel({
        connection: stack.connection,
        commandApi: stack.commands,
        evidenceStore: stack.evidenceStore,
        casRoot: stack.casRoot,
        registry,
        model: opencodeGoModel(stack, costEvents),
        materializer: fp15Materializer(stack),
      });

      const bundle = channel.putBundle({
        evidenceRefs: [stack.imageRef],
        baselineRevision: { project_id: PROJECT_ID, revision_id: stack.baseRevisionId },
        ruleVersion: REVIEW_RULE_VERSION,
      });

      const { finding, reportRef } = await channel.runIndependentReview(
        createReviewContext(),
        createAuthoringContext("authoring:fp17-real"),
        bundle.bundleRef,
      );

      // Structure only: the real model's content is not asserted.
      expect(finding.checkSource).toBe("vlm");
      expect(finding.evidenceRefs).toEqual([stack.imageRef]);
      expect(finding.ruleVersion).toBe(REVIEW_RULE_VERSION);
      expect(channel.getReport(reportRef)).toContain("visual_finding_report");
      expect(costEvents).toHaveLength(1);

      const result = await channel.submitVisualFinding(bundle.bundleRef, finding);
      const entry = registry.get(result.registryEntryId);
      expect(entry?.gate).toBe("advisory");
      expect(entry?.measurement).toBe("vlm");
      expect(entry?.["evidence-ref"].casRef).toBe(stack.imageRef);
      expect(registry.query({ gate: "fail-closed" })).toEqual([]);
      expect(getLatestRevision(stack.connection, PROJECT_ID)?.revisionId).toBe(stack.baseRevisionId);
    },
  );
});
