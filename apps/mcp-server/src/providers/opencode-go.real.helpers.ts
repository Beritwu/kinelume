// FP15 (real-model step) — REAL_MODEL-only helpers for the live suite.
//
// This module is loaded by `opencode-go.real.integration.test.ts` (skipped unless
// REAL_MODEL=1). It assembles the real stack on a throwaway temp store (real
// SQLite + CAS + FP14 evidence store + FP31 cost governance + FP47 gateway) and
// drives the real opencode-go endpoint. It NEVER prints or records a credential
// value: the recording transport captures only the provider HTTP status and body
// text, and every FP31/CAS record carries the credential ALIAS only.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";

import {
  createCasByteStore,
  createEvidenceStore,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  openProjectStore,
  runMigrations,
  type CasByteStore,
  type EvidenceStore,
  type ProjectStoreConnection,
  type RendererDocumentValidator,
} from "@motion/project-store";
import { createCostGovernanceApi, createCredentialAliasStore, type CostGovernanceApi } from "@motion/core/cost";
import type { GatewayCallResult } from "@motion/core/gateway";
import type { AgentFacade } from "@motion/core/agent-facade";

import { createReviewImageDeliverer, type DeliveredImageIdentity } from "../server/review-image.js";
import { JsonRpcDispatcher } from "../server/jsonrpc.js";
import { serveStdioJsonRpc } from "../server/stdio.js";
import {
  OPENCODE_GO_MODEL_ID,
  OPENCODE_GO_PROVIDER_ID,
  createOpencodeGoGateway,
  parseOpencodeGoChatCompletion,
  prepareOpencodeGoSubscriptionApproval,
  type OpencodeGoGatewayHandle,
  type OpencodeGoImagePart,
} from "./opencode-go.js";
import {
  createRecordingTransport,
  probeChat,
  pngWithApproxBytes,
  tinyGif,
  tinyJpeg,
  tinyWebp,
  truecolorPng,
  type ProbeResult,
  type ProbeSession,
  type RecordingTransport,
} from "./opencode-go.measure.js";

const PROJECT = "proj-fp15-real";
const REVISION = "rev-fp15-real";
const SHOT = "shot-fp15-real";
const RENDERER_ID = "remotion";
const DOCUMENT_KIND = "remotion-composition";
const DOCUMENT_VERSION = "0.1.0";
const ACCEPT_ALL: RendererDocumentValidator = () => {};

/** The evidence directory of the FP15 node (repo-relative via import.meta.url). */
function evidenceDir(): string {
  return fileURLToPath(new URL("../../../../docs/construction/VM-FACTORY-001/", import.meta.url));
}

/** One delivered review-image model call. */
export interface DescribeReviewImageResult {
  readonly evidenceRef: string;
  readonly deliveredImage: DeliveredImageIdentity;
  readonly assistantText: string;
  readonly rawProviderStatus: number;
  readonly gateway: GatewayCallResult;
  readonly ledgerEntryId: string;
  readonly costEventMicros: number;
}

/** One axis measurement (raw probes plus the derived boundary). */
export interface AxisMeasurement {
  readonly axis: string;
  readonly largestAccepted: number | null;
  readonly firstRejected: number | null;
  readonly probes: readonly ProbeResult[];
}

/** One format acceptance probe. */
export interface FormatMeasurement {
  readonly mime: string;
  readonly bytes: number;
  readonly httpStatus: number | null;
  readonly accepted: boolean;
  readonly providerMessage: string | null;
}

/** The full image-limit measurement. */
export interface ImageLimitsMeasurement {
  readonly executedAt: string;
  readonly model: string;
  readonly count: AxisMeasurement;
  readonly perImageBytes: AxisMeasurement;
  readonly dimension: AxisMeasurement;
  readonly formats: readonly FormatMeasurement[];
}

/** The stdio frame round-trip measurement. */
export interface StdioFrameMeasurement {
  readonly executedAt: string;
  readonly ceilingTested: number;
  readonly largestAccepted: number | null;
  readonly firstRejected: number | null;
  readonly probes: readonly { readonly requestedBytes: number; readonly frameBytes: number | null }[];
}

/**
 * The real-stack harness. `create()` boots a temp store; `close()` tears it down.
 * All live calls go through the FP47 gateway (the single egress boundary).
 */
export class OpenCodeGoImageDelivery {
  private constructor(
    private readonly tempDir: string,
    private readonly connection: ProjectStoreConnection,
    private readonly cas: CasByteStore,
    private readonly cost: CostGovernanceApi,
    private readonly evidenceStore: EvidenceStore,
    private readonly handle: OpencodeGoGatewayHandle,
    private readonly recording: RecordingTransport,
    private readonly sessionId: string,
    private readonly executedDocumentRef: string,
    private seq = 0,
  ) {}

  public static async create(): Promise<OpenCodeGoImageDelivery> {
    const tempDir = mkdtempSync(join(tmpdir(), "motion-fp15-real-"));
    const casRoot = join(tempDir, "cas");
    mkdirSync(casRoot, { recursive: true });
    const connection = openProjectStore(join(tempDir, "store.sqlite"));
    runMigrations(connection);
    connection.db
      .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
      .run(PROJECT, "0.1", "{}", 1);
    connection.db
      .prepare(
        "INSERT INTO project_revisions (revision_id, project_id, parent_revision_id, snapshot_json, created_at) " +
          "VALUES (?, ?, NULL, ?, ?)",
      )
      .run(REVISION, PROJECT, "{}", "2026-10-16T00:00:00.000Z");
    connection.db
      .prepare("INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)")
      .run(SHOT, PROJECT, 0, 0, 90);

    const registry = createRendererDocumentRegistry();
    registry.register({ rendererId: RENDERER_ID, kind: DOCUMENT_KIND, versions: [DOCUMENT_VERSION], validate: ACCEPT_ALL });
    const documents = createRendererDocumentStore(connection, casRoot, registry);
    const executedDocumentRef = documents.putRendererDocument({
      projectId: PROJECT,
      rendererId: RENDERER_ID,
      kind: DOCUMENT_KIND,
      version: DOCUMENT_VERSION,
      bytes: Buffer.from('{"composition":"fp15-real-doc"}', "utf8"),
      trustedSource: "host-authoring-seam",
    }).ref;

    const cas = createCasByteStore(connection, casRoot);
    const evidenceStore = createEvidenceStore(connection, casRoot);
    const cost = createCostGovernanceApi({ connection });
    const credentials = createCredentialAliasStore();
    const sessionId = `fp15-real-${Date.now()}`;
    const recording = createRecordingTransport(sessionId);
    const handle = createOpencodeGoGateway({
      connection,
      casRoot,
      cost,
      credentialStore: credentials,
      transport: recording.transport,
      sessionId,
    });
    if (!handle.credentialAvailable) {
      connection.close();
      rmSync(tempDir, { recursive: true, force: true });
      throw new Error(
        "REAL_MODEL=1 but no opencode-go credential is available (set OPENCODE_GO_API_KEY or configure ~/.local/share/opencode/auth.json).",
      );
    }
    return new OpenCodeGoImageDelivery(
      tempDir,
      connection,
      cas,
      cost,
      evidenceStore,
      handle,
      recording,
      sessionId,
      executedDocumentRef,
    );
  }

  /** The absolute path of one evidence artifact under the node's docs directory. */
  public evidencePath(name: string): string {
    return join(evidenceDir(), name);
  }

  /** (a) Deliver a stored review image and have the real model describe it. */
  public async describeReviewImage(): Promise<DescribeReviewImageResult> {
    const bytes = truecolorPng(96, 72, [210, 30, 30]);
    const evidenceRef = this.evidenceStore.putEvidence({
      projectId: PROJECT,
      kind: "contact-sheet",
      bytes,
      binding: { revisionId: REVISION, frameIndex: 7, executedDocumentRef: this.executedDocumentRef, shotId: SHOT },
      referenceEligible: true,
    }).ref;

    const deliverer = createReviewImageDeliverer({ connection: this.connection, evidenceStore: this.evidenceStore });
    const delivery = await deliverer.deliverRequest({
      projectId: PROJECT,
      images: [
        {
          observationId: "obs-fp15-real",
          revisionId: REVISION,
          frameIndex: 7,
          evidenceRef,
          sha256: evidenceRef,
          mime: "image/png",
        },
      ],
    });
    const imageBlock = delivery.content.find((block) => block.type === "image");
    if (imageBlock === undefined || imageBlock.type !== "image") {
      throw new Error("FP15 transport produced no image block");
    }
    const deliveredImage = delivery.images[0]!;
    assertDeliveredBindsEvidence(deliveredImage.sha256, evidenceRef);

    const body = encodeReviewBody([
      { type: "image", data: imageBlock.data, mimeType: imageBlock.mimeType },
    ]);

    const payloadRef = this.cas.putObject(body).contentHash;
    const opId = `fp15-real-${this.seq++}`;
    const approval = await prepareOpencodeGoSubscriptionApproval(this.cost, {
      projectId: PROJECT,
      logicalPaidOperationId: opId,
      payloadRef,
    });
    this.recording.clear();
    const gateway = await this.handle.gateway.callExternalModel({
      providerId: OPENCODE_GO_PROVIDER_ID,
      modelId: OPENCODE_GO_MODEL_ID,
      payloadRef,
      budgetContext: {
        projectId: PROJECT,
        logicalPaidOperationId: opId,
        sessionId: this.sessionId,
        approvalId: approval.approvalId,
        priceSource: approval.priceSource,
      },
    });
    const outputBytes = gateway.outputRef === null ? new Uint8Array() : this.cas.readObject(gateway.outputRef);
    const assistantText = parseOpencodeGoChatCompletion(outputBytes).content ?? "";
    const row = this.connection.db
      .prepare("SELECT amount_micros FROM cost_event WHERE logical_paid_operation_id = ?")
      .get(opId) as unknown as { amount_micros: number } | undefined;
    return {
      evidenceRef,
      deliveredImage,
      assistantText,
      rawProviderStatus: this.recording.last()?.status ?? 0,
      gateway,
      ledgerEntryId: gateway.ledgerEntryId ?? "",
      costEventMicros: row?.amount_micros ?? -1,
    };
  }

  /** (b) Binary-search the model's image count / byte / dimension / format limits. */
  public async measureImageLimits(): Promise<ImageLimitsMeasurement> {
    const session = this.probeSession();
    const count = await this.searchAxis(session, "count", 1, 651, (n) =>
      this.probeImages(session, "count", Array.from({ length: n }, () => truecolorPng(48, 48)), 48, 48, n),
    );
    const perImageBytes = await this.searchAxis(session, "perImageBytes", 1024, 34 * 1024 * 1024, (target) => {
      const png = pngWithApproxBytes(target);
      return this.probeImages(session, "perImageBytes", [png], 64, 64, 1);
    });
    const dimension = await this.searchAxis(session, "dimension", 64, 16384, (width) =>
      this.probeImages(session, "dimension", [truecolorPng(width, 64)], width, 64, 1),
    );
    const formats: FormatMeasurement[] = [];
    const formatSamples: readonly { mime: string; bytes: Uint8Array }[] = [
      { mime: "image/png", bytes: truecolorPng(64, 64) },
      { mime: "image/jpeg", bytes: tinyJpeg() },
      { mime: "image/webp", bytes: tinyWebp() },
      { mime: "image/gif", bytes: tinyGif() },
    ];
    for (const sample of formatSamples) {
      const probe = await this.probeImages(session, `format:${sample.mime}`, [sample.bytes], 0, 0, 1);
      formats.push({
        mime: sample.mime,
        bytes: sample.bytes.byteLength,
        httpStatus: probe.httpStatus,
        accepted: probe.accepted,
        providerMessage: probe.providerMessage,
      });
    }
    return {
      executedAt: new Date().toISOString(),
      model: OPENCODE_GO_MODEL_ID,
      count,
      perImageBytes,
      dimension,
      formats,
    };
  }

  private probeSession(): ProbeSession {
    return {
      handle: this.handle,
      projectId: PROJECT,
      sessionId: this.sessionId,
      cas: this.cas,
      cost: this.cost,
      recording: this.recording,
      seq: () => this.seq++,
    };
  }

  private async probeImages(
    session: ProbeSession,
    label: string,
    images: readonly Uint8Array[],
    width: number,
    height: number,
    count: number,
  ): Promise<ProbeResult> {
    const parts: OpencodeGoImagePart[] = images.map((bytes) => ({
      mimeType: "image/png",
      data: Buffer.from(bytes).toString("base64"),
    }));
    // Non-PNG format samples carry their own MIME; detect by label.
    if (label.startsWith("format:")) {
      const mime = label.slice("format:".length);
      const only = images[0]!;
      return probeChat(session, {
        label,
        images: [{ mimeType: mime, data: Buffer.from(only).toString("base64") }],
        requestMeta: { count: 1, perImageBytes: only.byteLength, width: 0, height: 0, mime },
      });
    }
    const perImageBytes = images.length === 0 ? 0 : images[0]!.byteLength;
    return probeChat(session, {
      label,
      images: parts,
      requestMeta: { count, perImageBytes, width, height, mime: "image/png" },
    });
  }

  /** Binary-search the largest accepted value of one axis (monotone assumption). */
  private async searchAxis(
    session: ProbeSession,
    axis: string,
    lo: number,
    hi: number,
    test: (value: number) => Promise<ProbeResult>,
  ): Promise<AxisMeasurement> {
    const probes: ProbeResult[] = [];
    const cache = new Map<number, Promise<ProbeResult>>();
    const run = (value: number): Promise<ProbeResult> => {
      const cached = cache.get(value);
      if (cached !== undefined) return cached;
      const promise = test(value).then((result) => {
        probes.push(result);
        return result;
      });
      cache.set(value, promise);
      return promise;
    };
    const loOk = (await run(lo)).accepted;
    if (!loOk) {
      return { axis, largestAccepted: null, firstRejected: lo, probes };
    }
    if ((await run(hi)).accepted) {
      return { axis, largestAccepted: hi, firstRejected: null, probes };
    }
    let good = lo;
    let bad = hi;
    while (bad - good > 1) {
      const mid = Math.floor((good + bad) / 2);
      if ((await run(mid)).accepted) {
        good = mid;
      } else {
        bad = mid;
      }
    }
    return { axis, largestAccepted: good, firstRejected: bad, probes };
  }

  public close(): void {
    try {
      this.connection.close();
    } catch {
      /* already closed */
    }
    rmSync(this.tempDir, { recursive: true, force: true });
  }
}

/** Builds the OpenAI chat-completions body from FP15-delivered image blocks. */
function encodeReviewBody(images: readonly { type: "image"; data: string; mimeType: string }[]): Uint8Array {
  const content: unknown[] = [
    { type: "text", text: "Describe this review image in one short sentence. If you can see it, name the dominant color." },
  ];
  for (const image of images) {
    content.push({ type: "image_url", image_url: { url: `data:${image.mimeType};base64,${image.data}`, detail: "low" } });
  }
  return new TextEncoder().encode(
    JSON.stringify({ model: OPENCODE_GO_MODEL_ID, stream: false, messages: [{ role: "user", content }] }),
  );
}

/** Keeps the scan honest: the delivered identity must bind the stored evidence. */
function assertDeliveredBindsEvidence(deliveredSha: string, evidenceRef: string): void {
  if (deliveredSha !== evidenceRef) {
    throw new Error(`delivered image ${deliveredSha} does not bind the stored evidence ${evidenceRef}`);
  }
}

/** (c) Measure the host stdio transport's frame round-trip ceiling. */
export async function measureStdioFrameCeiling(): Promise<StdioFrameMeasurement> {
  const ceilingTested = 128 * 1024 * 1024;
  const probes: { requestedBytes: number; frameBytes: number | null }[] = [];

  async function roundTrips(payloadBytes: number): Promise<boolean> {
    const facade = {
      readSessionHead: () => REVISION,
      listShots: async () => ({ filler: "x".repeat(payloadBytes) }),
    } as unknown as AgentFacade;
    const dispatcher = new JsonRpcDispatcher({
      facade,
      contextForCall: () => ({ projectId: PROJECT, headRevisionId: REVISION }),
      serverInfo: { name: "@motion/mcp-server", version: "measure" },
    });
    const input = new PassThrough();
    const output = new PassThrough();
    const frames: string[] = [];
    let buffer = "";
    output.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let index = buffer.indexOf("\n");
      while (index !== -1) {
        frames.push(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
      }
    });
    const server = serveStdioJsonRpc({ dispatcher, input, output });
    try {
      input.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_shots", arguments: {} } })}\n`,
      );
      const deadline = Date.now() + 60_000;
      while (frames.length === 0) {
        if (Date.now() > deadline) {
          probes.push({ requestedBytes: payloadBytes, frameBytes: null });
          return false;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const frame = frames[0] ?? "";
      probes.push({ requestedBytes: payloadBytes, frameBytes: frame.length });
      try {
        JSON.parse(frame);
      } catch {
        return false;
      }
      return frame.length >= payloadBytes;
    } finally {
      server.stop();
    }
  }

  if (await roundTrips(ceilingTested)) {
    return { executedAt: new Date().toISOString(), ceilingTested, largestAccepted: ceilingTested, firstRejected: null, probes };
  }
  let good = 1024;
  let bad = ceilingTested;
  while (bad - good > Math.max(1024, Math.floor(good / 4))) {
    const mid = Math.floor((good + bad) / 2);
    if (await roundTrips(mid)) {
      good = mid;
    } else {
      bad = mid;
    }
  }
  return { executedAt: new Date().toISOString(), ceilingTested, largestAccepted: good, firstRejected: bad, probes };
}
