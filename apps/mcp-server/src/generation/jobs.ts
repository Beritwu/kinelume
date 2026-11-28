import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createCostGovernanceApi,
  createCredentialAliasStore,
  type PriceSourceInput,
} from "@motion/core/cost";
import {
  createExternalModelGateway,
  createNodeHttpTransport,
  type GatewayTransport,
} from "@motion/core/gateway";
import {
  createCasByteStore,
  canonicalizeCapabilityParams,
  ingestGeneratedAsset,
  type ProductionRetentionEntry,
  type ProductionStore,
  type ProjectStoreConnection,
} from "@motion/project-store";
import {
  FalQueueHttpError,
  FAL_ALIAS,
  FAL_MODELS,
  falRegistry,
  fetchOutput,
  getQueueJson,
  providerFor,
  submitTransport,
  type FalModel,
} from "./fal.js";
import {
  GOOGLE_FLOW_MODELS,
  googleFlowPortalUrl,
  googleFlowProviderFor,
  isGoogleFlowModel,
  type GoogleFlowModel,
} from "./google-flow.js";
import {
  runStudioWright,
  type StudioWrightGenerateRequest,
  type StudioWrightRunOptions,
} from "./studiowright.js";

export type GenerationKind = "image" | "video" | "audio";
export type GenerationModel = FalModel | GoogleFlowModel;

export interface GenerationBrief {
  readonly kind: GenerationKind;
  readonly model?: GenerationModel;
  readonly prompt: string;
  readonly seed?: number;
  readonly license: string;
  readonly attribution: string;
  readonly priceSource?: PriceSourceInput;
}
interface Job {
  job_id: string;
  kind: GenerationKind;
  model: GenerationModel;
  payload_ref: string;
  price_json: string;
  estimate_id: string;
  license: string;
  attribution: string;
  state: "ready" | "submitting" | "queued" | "unknown" | "failed" | "succeeded";
  submitted_at: number | null;
  recovered: number;
  remote_id: string | null;
  receipt_ref: string | null;
  gateway_provenance_ref: string | null;
  result_ref: string | null;
  asset_ref: string | null;
  error: string | null;
  production_run_id: string | null;
  attempt_id: string | null;
}

export function createGenerationService(
  connection: ProjectStoreConnection,
  casRoot: string,
  projectId: string,
  key?: string,
  transport: GatewayTransport = createNodeHttpTransport(),
  productionStore?: ProductionStore,
) {
  if (!connection.db.prepare("SELECT 1 FROM projects WHERE id=?").get(projectId))
    throw new Error("Project not found");
  const cost = createCostGovernanceApi({ connection }),
    cas = createCasByteStore(connection, casRoot);
  const credentials = createCredentialAliasStore();
  if (key) credentials.put(FAL_ALIAS, key);
  const gateway = createExternalModelGateway({
    connection,
    casRoot,
    cost,
    credentialStore: credentials,
    registry: falRegistry,
    transport: submitTransport(transport),
  });
  const select = connection.db.prepare(
    "SELECT * FROM generation_jobs WHERE project_id=? AND job_id=?",
  );
  function status(id: string): Job {
    const job = select.get(projectId, id) as unknown as Job | undefined;
    if (!job) throw new Error("Generation job not found");
    return job;
  }
  function operation(id: string) {
    return (
      "fal-generation-" +
      createHash("sha256")
        .update(JSON.stringify([projectId, id]))
        .digest("hex")
    );
  }

  // S5 (RA-13/RA-17): standalone media generation is a formal production run.
  // The run and its `requested`/`resolved` stages are persisted BEFORE any
  // external submission or StudioWright execution; the finished media later
  // records `executed`/`result` and the full retention closure on that run.
  const linkProductionRun = connection.db.prepare(
    "UPDATE generation_jobs SET production_run_id=?, attempt_id=? WHERE project_id=? AND job_id=?",
  );

  function ensureProductionRun(id: string): Job {
    const job = status(id);
    if (productionStore === undefined || job.production_run_id !== null) return job;
    const provider = isGoogleFlowModel(job.model)
      ? googleFlowProviderFor(job.model)
      : providerFor(job.model);
    const jobPayload = JSON.parse(
      Buffer.from(cas.readObject(job.payload_ref)).toString("utf8"),
    ) as { prompt?: string; seed?: number };
    const begun = productionStore.beginRun({
      projectId,
      operation: "media_generation",
      callerScope: "generation-service",
      requestToken: `generation:${id}`,
      requestPayload: {
        jobId: id,
        kind: job.kind,
        model: job.model,
        payloadRef: job.payload_ref,
        priceJson: job.price_json,
        license: job.license,
        attribution: job.attribution,
      },
    });
    const runId = begun.run.runId;
    const attemptId = begun.attempt.attemptId;
    if (begun.idempotentHit && begun.run.executionStatus !== "preparing") {
      // A previous prepare already resolved this run; only restore the link.
      linkProductionRun.run(runId, attemptId, projectId, id);
      return status(id);
    }
    try {
      productionStore.recordResolvedStage({
        runId,
        attemptId,
        resolvedSnapshot: {
          schemaVersion: 1,
          kind: "media_generation.resolved-plan",
          operation: "media_generation",
          projectId,
          jobId: id,
          mediaKind: job.kind,
          model: job.model,
          provider,
          payloadRef: job.payload_ref,
          promptRef: job.payload_ref,
          seed: jobPayload.seed ?? null,
          portalUrl: isGoogleFlowModel(job.model) ? googleFlowPortalUrl(job.model) : null,
          priceRef: job.price_json,
          license: job.license,
          attribution: job.attribution,
          hostBuild: "generation-service@1",
        },
        requiredDependencies: [
          { objectRef: job.payload_ref, role: "dependency", retentionClass: "required_original" },
        ],
      });
    } catch (error) {
      connection.db
        .prepare(
          "UPDATE generation_jobs SET state='failed',error=? WHERE project_id=? AND job_id=? AND state IN ('ready','queued')",
        )
        .run(
          `production-run-failed: ${error instanceof Error ? error.message : String(error)}`,
          projectId,
          id,
        );
      throw error;
    }
    linkProductionRun.run(runId, attemptId, projectId, id);
    return status(id);
  }

  function generationRetention(job: Job, assetRef: string, resultRef: string | null) {
    const entries: ProductionRetentionEntry[] = [
      { objectRef: assetRef, role: "deliverable", retentionClass: "required_original" },
      { objectRef: job.payload_ref, role: "dependency", retentionClass: "required_original" },
    ];
    if (resultRef !== null && resultRef !== assetRef) {
      entries.push({ objectRef: resultRef, role: "evidence", retentionClass: "required_original" });
    }
    if (job.receipt_ref !== null) {
      entries.push({
        objectRef: job.receipt_ref,
        role: "evidence",
        retentionClass: "required_original",
      });
    }
    return entries;
  }

  /** Record `executed` + `result` + archive for a successfully produced media object. */
  function recordGenerationSuccess(
    job: Job,
    fields: {
      readonly assetRef: string;
      readonly resultRef: string | null;
      readonly executedIdentity: Readonly<Record<string, unknown>>;
      readonly resultManifest: Readonly<Record<string, unknown>>;
      readonly receipt: Readonly<Record<string, unknown>>;
    },
  ): void {
    if (
      productionStore === undefined ||
      job.production_run_id === null ||
      job.attempt_id === null
    ) {
      return;
    }
    const runId = job.production_run_id;
    const attemptId = job.attempt_id;
    productionStore.recordExecutedStage({
      runId,
      attemptId,
      executedIdentity: fields.executedIdentity,
    });
    productionStore.recordResultStage({
      runId,
      attemptId,
      executionStatus: "succeeded",
      executedIdentity: fields.executedIdentity,
      resultManifest: fields.resultManifest,
      receipt: fields.receipt,
      retentionEntries: generationRetention(job, fields.assetRef, fields.resultRef),
    });
    try {
      productionStore.archiveRun({ runId, attemptId });
    } catch {
      // Execution succeeded; the archive axis is now pending-recovery and can be
      // finished later. Never turn a produced media object into a failure.
    }
  }

  /** Record a terminal provider failure without touching any prior attempt facts. */
  function recordGenerationFailure(job: Job, reason: string): void {
    if (
      productionStore === undefined ||
      job.production_run_id === null ||
      job.attempt_id === null
    ) {
      return;
    }
    const run = productionStore.getRunById(job.production_run_id);
    if (run === null || run.archiveStatus === "durable") return;
    try {
      productionStore.recordResultStage({
        runId: job.production_run_id,
        attemptId: job.attempt_id,
        executionStatus: "failed",
        failureReason: reason,
      });
      productionStore.archiveRun({ runId: job.production_run_id, attemptId: job.attempt_id });
    } catch {
      // A failed generation plus an archive fault stays failed + pending-recovery.
    }
  }
  async function prepare(id: string, brief: GenerationBrief) {
    if (
      !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
      !["image", "video", "audio"].includes(brief.kind) ||
      typeof brief.prompt !== "string" ||
      !brief.prompt.trim() ||
      brief.prompt.length > 8192 ||
      typeof brief.license !== "string" ||
      !brief.license.trim() ||
      typeof brief.attribution !== "string" ||
      !brief.attribution.trim() ||
      (brief.seed !== undefined &&
        (!Number.isSafeInteger(brief.seed) || brief.seed < 0 || brief.seed > 2147483647))
    )
      throw new Error("Invalid generation brief");
    const model: GenerationModel =
      brief.model ??
      (brief.kind === "audio"
        ? "google-flow-music/lyria"
        : key
          ? brief.kind === "image"
            ? "fal-ai/flux/schnell"
            : "fal-ai/ltx-2.3/text-to-video"
          : brief.kind === "image"
            ? "google-flow/imagen"
            : "google-flow/veo");

    const isFlow = isGoogleFlowModel(model);
    if (isFlow) {
      if (GOOGLE_FLOW_MODELS[model] !== brief.kind) {
        throw new Error("Unregistered model for this media kind");
      }
    } else if (!Object.hasOwn(FAL_MODELS, model) || FAL_MODELS[model] !== brief.kind) {
      throw new Error("Unregistered model for this media kind");
    }
    if (model === "fal-ai/ltx-2.3/text-to-video" && brief.seed !== undefined)
      throw new Error("This model does not accept a seed");

    const payload = {
      prompt: brief.prompt,
      ...(brief.seed !== undefined ? { seed: brief.seed } : {}),
      ...(isFlow ? { portalUrl: googleFlowPortalUrl(model) } : {}),
    };
    const payloadRef = cas.putObject(
      Buffer.from(canonicalizeCapabilityParams(payload)),
    ).contentHash;
    const effectivePriceSource = isFlow
      ? (brief.priceSource ??
        ({ kind: "google-membership", usd: 0 } as unknown as PriceSourceInput))
      : brief.priceSource;
    if (!effectivePriceSource) {
      throw new Error("priceSource is required for paid fal.ai generation briefs");
    }
    const priceJson = canonicalizeCapabilityParams(effectivePriceSource);
    const existing = select.get(projectId, id) as unknown as Job | undefined;
    if (
      existing &&
      (existing.model !== model ||
        existing.payload_ref !== payloadRef ||
        existing.price_json !== priceJson ||
        existing.license !== brief.license ||
        existing.attribution !== brief.attribution)
    )
      throw new Error("Job ID already identifies a different brief");
    if (existing) return ensureProductionRun(id);

    if (isFlow) {
      const estimateId = `subscription:${googleFlowProviderFor(model)}:${id}`;
      connection.db
        .prepare(
          "INSERT INTO generation_jobs(project_id,job_id,kind,model,payload_ref,price_json,estimate_id,license,attribution,state,remote_id) VALUES(?,?,?,?,?,?,?,?,?,'queued',?)",
        )
        .run(
          projectId,
          id,
          brief.kind,
          model,
          payloadRef,
          priceJson,
          estimateId,
          brief.license,
          brief.attribution,
          googleFlowPortalUrl(model),
        );
      return ensureProductionRun(id);
    }

    const providerId = providerFor(model);
    const estimate = await cost.estimatePaidRequest({
      projectId,
      logicalPaidOperationId: operation(id),
      provider: providerId,
      model,
      requestPayload: { providerId, modelId: model, payloadRef },
      credentialAlias: FAL_ALIAS,
      priceSource: effectivePriceSource,
    });
    connection.db
      .prepare(
        "INSERT INTO generation_jobs(project_id,job_id,kind,model,payload_ref,price_json,estimate_id,license,attribution,state) VALUES(?,?,?,?,?,?,?,?,?,'ready') ON CONFLICT(project_id,job_id) DO NOTHING",
      )
      .run(
        projectId,
        id,
        brief.kind,
        model,
        payloadRef,
        priceJson,
        estimate.estimateId,
        brief.license,
        brief.attribution,
      );
    const saved = status(id);
    if (
      saved.estimate_id !== estimate.estimateId ||
      saved.license !== brief.license ||
      saved.attribution !== brief.attribution
    )
      throw new Error("Concurrent generation job conflict");
    return ensureProductionRun(id);
  }
  async function submit(id: string, approvalId: string) {
    const job = status(id);
    if (isGoogleFlowModel(job.model)) {
      throw new Error(
        `Google Flow / Flow Music model ${job.model} uses your Google membership via ${googleFlowPortalUrl(job.model)}; import the downloaded file with fulfillLocal().`,
      );
    }
    const falModel: FalModel = job.model;
    if (job.state !== "ready") return job;
    if (!key) throw new Error("FAL_KEY is required to submit");
    const claimed = connection.db
      .prepare(
        "UPDATE generation_jobs SET state='submitting',submitted_at=?,error=NULL WHERE project_id=? AND job_id=? AND state='ready'",
      )
      .run(Date.now(), projectId, id);
    if (!claimed.changes) return status(id);
    const result = await gateway.callExternalModel({
      providerId: providerFor(falModel),
      modelId: falModel,
      payloadRef: job.payload_ref,
      budgetContext: {
        projectId,
        sessionId: "local-generation",
        logicalPaidOperationId: operation(id),
        approvalId,
        priceSource: JSON.parse(job.price_json),
      },
    });
    let remote: string | null = null;
    let next: Job["state"] = "unknown";
    if (result.status === "SUCCEEDED" && result.outputRef) {
      remote = JSON.parse(
        Buffer.from(cas.readObject(result.outputRef)).toString("utf8"),
      ).request_id;
      next = "queued";
    } else if (result.status === "REFUSED" && !result.receiptRef) next = "ready";
    else if (result.status === "FAILED_DEFINITE" || result.status === "REFUSED") next = "failed";
    connection.db
      .prepare(
        "UPDATE generation_jobs SET state=?,remote_id=?,receipt_ref=?,gateway_provenance_ref=?,result_ref=?,error=? WHERE project_id=? AND job_id=? AND state='submitting'",
      )
      .run(
        next,
        remote,
        result.receiptRef,
        result.provenanceRef,
        result.outputRef,
        result.failure?.code ?? null,
        projectId,
        id,
      );
    const updated = status(id);
    if (next === "failed") {
      recordGenerationFailure(updated, result.failure?.code ?? "provider_failure");
    }
    return updated;
  }
  async function refresh(id: string) {
    const job = status(id);
    if (isGoogleFlowModel(job.model)) {
      throw new Error(
        `Google Flow / Flow Music model ${job.model} uses your Google membership via ${googleFlowPortalUrl(job.model)}; import the downloaded file with fulfillLocal().`,
      );
    }
    const falModel: FalModel = job.model;
    if (job.state !== "queued") return job;
    if (!key || !job.remote_id) throw new Error("FAL_KEY and confirmed queue ID required");
    const progress = await getQueueJson(transport, falModel, job.remote_id, "status", key);
    if (progress.request_id !== undefined && progress.request_id !== job.remote_id)
      throw new Error("Queue identity mismatch");
    if (progress.status === "IN_QUEUE" || progress.status === "IN_PROGRESS") return job;
    if (progress.error || progress.status === "FAILED") {
      connection.db
        .prepare(
          "UPDATE generation_jobs SET state='failed',error='provider_failure' WHERE project_id=? AND job_id=? AND state='queued'",
        )
        .run(projectId, id);
      const failedJob = status(id);
      recordGenerationFailure(failedJob, "provider_failure");
      return failedJob;
    }
    if (progress.status !== "COMPLETED") throw new Error("Unknown fal queue status");
    let result;
    try {
      result = await getQueueJson(transport, falModel, job.remote_id, "result", key);
    } catch (error) {
      if (error instanceof FalQueueHttpError && error.status === 422) {
        connection.db
          .prepare(
            "UPDATE generation_jobs SET state='failed',error='provider_rejected_result' WHERE project_id=? AND job_id=? AND state='queued'",
          )
          .run(projectId, id);
        const failedJob = status(id);
        recordGenerationFailure(failedJob, "provider_rejected_result");
        return failedJob;
      }
      throw error;
    }
    const bytes = await fetchOutput(transport, falModel, result);
    const hash = "sha256:" + createHash("sha256").update(bytes).digest("hex");
    const provenanceRef = cas.putObject(
      Buffer.from(
        canonicalizeCapabilityParams({
          kind: "generated-media",
          provider: "fal",
          projectId,
          jobId: id,
          model: job.model,
          requestId: job.remote_id,
          operatorRecovered: job.recovered === 1,
          requestRef: job.payload_ref,
          gatewayReceipt: job.receipt_ref,
          gatewayProvenance: job.gateway_provenance_ref,
          assetRef: hash,
          license: job.license,
          attribution: job.attribution,
        }),
      ),
    ).contentHash;
    const asset = ingestGeneratedAsset(connection, casRoot, {
      projectId,
      bytes,
      declaredKind: job.kind,
      provenanceRef,
      license: job.license,
      attribution: job.attribution,
    });
    connection.db
      .prepare(
        "UPDATE generation_jobs SET state='succeeded',asset_ref=?,result_ref=?,error=NULL WHERE project_id=? AND job_id=? AND state='queued'",
      )
      .run(asset.ref, provenanceRef, projectId, id);
    const succeeded = status(id);
    recordGenerationSuccess(succeeded, {
      assetRef: asset.ref,
      resultRef: provenanceRef,
      executedIdentity: {
        provider: "fal",
        model: job.model,
        jobId: id,
        requestId: job.remote_id,
        recovered: job.recovered === 1,
      },
      resultManifest: { assetRef: asset.ref, resultRef: provenanceRef, mediaKind: job.kind },
      receipt: {
        provider: "fal",
        jobId: id,
        model: job.model,
        requestId: job.remote_id,
        assetRef: asset.ref,
        license: job.license,
        attribution: job.attribution,
      },
    });
    return succeeded;
  }
  async function recover(id: string, remoteId: string) {
    const job = status(id);
    if (isGoogleFlowModel(job.model)) {
      throw new Error(
        `Google Flow / Flow Music model ${job.model} uses your Google membership via ${googleFlowPortalUrl(job.model)}; import the downloaded file with fulfillLocal().`,
      );
    }
    const falModel: FalModel = job.model;
    if (job.state !== "unknown" && job.state !== "submitting")
      throw new Error("Recovery is only for an unconfirmed submission");
    if (job.state === "submitting" && Date.now() - (job.submitted_at ?? 0) < 120_000)
      throw new Error("Submission is still in flight");
    if (!key) throw new Error("FAL_KEY is required to verify the request");
    const receipt = await getQueueJson(transport, falModel, remoteId, "status", key);
    if (receipt.request_id !== remoteId)
      throw new Error("fal could not verify the supplied queue ID");
    connection.db
      .prepare(
        "UPDATE generation_jobs SET state='queued',remote_id=?,recovered=1,error=NULL WHERE project_id=? AND job_id=? AND state IN ('unknown','submitting')",
      )
      .run(remoteId, projectId, id);
    return status(id);
  }
  /**
   * Fulfill a Google Flow / Flow Music subscription generation job by ingesting
   * the user's downloaded image/video/audio bytes into CAS with full provenance.
   */
  function fulfillLocal(id: string, bytes: Uint8Array): Job {
    const job = status(id);
    if (!isGoogleFlowModel(job.model)) {
      throw new Error(`fulfillLocal is only for Google Flow / Flow Music jobs, got ${job.model}`);
    }
    if (job.state === "succeeded") return job;
    if (bytes.length === 0) {
      throw new Error("Downloaded Google Flow / Flow Music file is empty");
    }
    const hash = "sha256:" + createHash("sha256").update(bytes).digest("hex");
    const provenanceRef = cas.putObject(
      Buffer.from(
        canonicalizeCapabilityParams({
          kind: "generated-media",
          provider: googleFlowProviderFor(job.model),
          projectId,
          jobId: id,
          model: job.model,
          portalUrl: googleFlowPortalUrl(job.model),
          requestRef: job.payload_ref,
          assetRef: hash,
          license: job.license,
          attribution: job.attribution,
        }),
      ),
    ).contentHash;
    const asset = ingestGeneratedAsset(connection, casRoot, {
      projectId,
      bytes,
      declaredKind: job.kind,
      provenanceRef,
      license: job.license,
      attribution: job.attribution,
    });
    connection.db
      .prepare(
        "UPDATE generation_jobs SET state='succeeded',asset_ref=?,result_ref=?,error=NULL WHERE project_id=? AND job_id=?",
      )
      .run(asset.ref, provenanceRef, projectId, id);
    const succeeded = status(id);
    recordGenerationSuccess(succeeded, {
      assetRef: asset.ref,
      resultRef: provenanceRef,
      executedIdentity: {
        provider: googleFlowProviderFor(job.model),
        model: job.model,
        jobId: id,
        portalUrl: googleFlowPortalUrl(job.model),
      },
      resultManifest: { assetRef: asset.ref, resultRef: provenanceRef, mediaKind: job.kind },
      receipt: {
        provider: googleFlowProviderFor(job.model),
        jobId: id,
        model: job.model,
        portalUrl: googleFlowPortalUrl(job.model),
        assetRef: asset.ref,
        license: job.license,
        attribution: job.attribution,
      },
    });
    return succeeded;
  }

  /**
   * Execute a prepared Google Flow / Flow Music job via StudioWright (`sw` CLI),
   * driving the user's own signed-in Chrome profile, then ingest the generated
   * file directly into CAS with full provenance.
   */
  async function generateWithStudioWright(
    id: string,
    options?: Omit<StudioWrightGenerateRequest, "kind" | "prompt" | "outDir"> &
      StudioWrightRunOptions,
  ) {
    const job = status(id);
    if (!isGoogleFlowModel(job.model)) {
      throw new Error(
        `generateWithStudioWright is only for Google Flow / Flow Music jobs, got ${job.model}`,
      );
    }
    const payloadRaw = JSON.parse(
      Buffer.from(cas.readObject(job.payload_ref)).toString("utf8"),
    ) as {
      prompt?: string;
      seed?: number;
    };
    const prompt = payloadRaw.prompt ?? "";
    const outDir = mkdtempSync(join(tmpdir(), "vm-studiowright-"));
    try {
      const seedValue = options?.seed ?? payloadRaw.seed;
      const result = await runStudioWright(
        {
          kind: job.kind,
          prompt,
          outDir,
          ...(options?.model !== undefined ? { model: options.model } : {}),
          ...(options?.aspect !== undefined ? { aspect: options.aspect } : {}),
          ...(options?.size !== undefined ? { size: options.size } : {}),
          ...(options?.resolution !== undefined ? { resolution: options.resolution } : {}),
          ...(options?.durationSec !== undefined ? { durationSec: options.durationSec } : {}),
          ...(options?.bpm !== undefined ? { bpm: options.bpm } : {}),
          ...(options?.length !== undefined ? { length: options.length } : {}),
          ...(options?.format !== undefined ? { format: options.format } : {}),
          ...(seedValue !== undefined ? { seed: seedValue } : {}),
          ...(options?.maxCredits !== undefined ? { maxCredits: options.maxCredits } : {}),
          ...(options?.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
        },
        {
          ...(options?.binary !== undefined ? { binary: options.binary } : {}),
          ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
          ...(options?.runner !== undefined ? { runner: options.runner } : {}),
        },
      );
      if (result.dryRun) {
        return {
          job,
          dryRun: true as const,
          ...(result.credits !== undefined ? { credits: result.credits } : {}),
          rawJson: result.rawJson,
          command: result.command,
        };
      }
      const primaryFile = result.files[0];
      if (!primaryFile) {
        throw new Error("StudioWright returned no generated media file");
      }
      const bytes = readFileSync(primaryFile);
      const fulfilled = fulfillLocal(id, bytes);
      return {
        job: fulfilled,
        dryRun: false as const,
        assetRef: fulfilled.asset_ref,
        fileName: primaryFile.split("/").pop() ?? primaryFile,
        ...(result.credits !== undefined ? { credits: result.credits } : {}),
        rawJson: result.rawJson,
        command: result.command,
      };
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }

  function listJobs(): readonly Job[] {
    return connection.db
      .prepare("SELECT * FROM generation_jobs WHERE project_id=? ORDER BY rowid DESC")
      .all(projectId) as unknown as Job[];
  }

  return {
    prepare,
    submit,
    refresh,
    status,
    recover,
    fulfillLocal,
    generateWithStudioWright,
    listJobs,
  };
}
