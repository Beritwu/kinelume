// FP29-derivatives-license-binding — `deriveAsset`, the single derivation entry
// (ACR-FACTORY-FP29-001 §6 item 1, §9; owner-approved interim ACR-FACTORY-FP29-002
// option B, 2026-10-17).
//
// HARD CONSTRAINTS (ACR-FACTORY-FP29-002 option B approval conditions):
//   * The input MUST be a `sha256:` handle of an asset ALREADY admitted to CAS by
//     the operator — never a URL, a path, or a model-supplied string. That is
//     refused at the entry with `DERIVE_INPUT_NOT_CAS_REF`.
//   * The source is brought into the workspace by FP28's VERIFIED-COPY materializer
//     (`materializeAsset`), the recipe runs through the EXISTING kinocut transport
//     (I-13: no FFmpeg anywhere else), and the derivative is written back through
//     FP28's `ingestAsset` (no second byte writer).
//   * The license/attribution is COPIED from the parent by copy, never inferred; a
//     parent with no license yields a derivative with no license (the existing
//     `delivery.license` gate then refuses to deliver it).
//   * The derivation does NOT run inside the FP30 AppContainer today (the interim
//     limitation); see the runner seam below. FP30-FIX-01 replaces the seam
//     implementation with `runIsolated` before FP32/FP33 deliver external content.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  MediaAssetError,
  computeContentHash,
  getProjectHead,
  ingestAsset,
  isCasHash,
  materializeAsset,
  readAsset,
  recordEdge,
  updateAssetDeclaration,
  type ProjectStoreConnection,
} from "@motion/project-store";

import type {
  DerivationInvocation,
  DerivationRecord,
  DerivationRunResult,
  DerivationRunner,
  DeriveAssetOptions,
  DeriveAssetRequest,
  DerivedAsset,
} from "./contract.js";
import { DerivationError } from "./errors.js";
import { getDerivationRecipe } from "./recipes.js";

const DEFAULT_TIMEOUT_MS = 600_000;
const DEFAULT_MAX_STDOUT_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_STDERR_BYTES = 4 * 1024 * 1024;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tryUnlink(path: string): void {
  try {
    if (existsSync(path)) rmSync(path, { force: true });
  } catch {
    // best-effort cleanup only
  }
}

/**
 * Run one recipe through the derivation runner seam.
 *
 * THE SEAM (I-13 / I-14). This is the ONLY place derivation reaches a decoder
 * process. Today `runner` is `createKinocutDerivationRunner` from
 * `@motion/export-ffmpeg` — the existing kinocut transport, under the I-4
 * byte/wall-clock/process-tree quotas ONLY (the owner-approved interim of
 * ACR-FACTORY-FP29-002 option B, deliberately NOT the FP30 AppContainer). The
 * FP30-FIX-01 corrective node (option A) replaces this single call with
 * `createIsolationHost(...).runIsolated(...)` and a host-configured, never
 * caller-supplied decoder runtime-root grant, so every recipe then decodes inside
 * the FP30 isolation gate. No caller changes when that swap happens.
 */
function runRecipe(
  runner: DerivationRunner,
  invocation: DerivationInvocation,
): Promise<DerivationRunResult> {
  return runner.run(invocation);
}

/**
 * Convert an operator-admitted CAS asset into a derivative, recording its AI-12
 * provenance chain. Fails closed with a {@link DerivationError} on any violation.
 */
export async function deriveAsset(
  connection: ProjectStoreConnection,
  casRoot: string,
  request: DeriveAssetRequest,
  options: DeriveAssetOptions = {},
): Promise<DerivedAsset> {
  // -- validate (never trust the caller) -------------------------------------
  if (typeof request.projectId !== "string" || request.projectId.length === 0) {
    throw new DerivationError("DERIVE_INVALID_REQUEST", "projectId must be a non-empty string.");
  }
  if (typeof request.workspace !== "string" || request.workspace.length === 0) {
    throw new DerivationError("DERIVE_INVALID_REQUEST", "workspace must be a non-empty path.");
  }
  if (request.params !== undefined && !isPlainObject(request.params)) {
    throw new DerivationError("DERIVE_INVALID_REQUEST", "params must be a plain object when present.");
  }
  // The input MUST be a CAS content handle. A URL, a filesystem path or any
  // model-supplied string is refused here, before any materialization (ACR
  // approval condition 3; node §8 "no URL or path input").
  if (!isCasHash(request.assetRef)) {
    throw new DerivationError(
      "DERIVE_INPUT_NOT_CAS_REF",
      `${JSON.stringify(request.assetRef)} is not a "sha256:<64 lowercase hex>" CAS handle; ` +
        "derivation accepts only assets already admitted to CAS, never a URL, a path or a " +
        "model-supplied string.",
    );
  }
  const recipe = getDerivationRecipe(request.recipeId);
  if (recipe === null) {
    throw new DerivationError(
      "DERIVE_UNKNOWN_RECIPE",
      `recipeId ${JSON.stringify(request.recipeId)} is not a frozen derivation recipe; ` +
        "refusing an operator-unvetted conversion.",
    );
  }

  const runner = options.runner;
  if (runner === undefined) {
    throw new DerivationError(
      "DERIVE_RUNNER_UNAVAILABLE",
      "no derivation runner seam was supplied; refusing to derive.",
    );
  }

  // The parent must be an admitted asset OF THIS PROJECT (cross-project and
  // unadmitted refs are refused). A `mediaType === null` row is a legacy
  // pre-FP28 registration with no verified bytes.
  const parent = readAsset(connection, request.projectId, request.assetRef);
  if (parent === null || parent.mediaType === null) {
    throw new DerivationError(
      "DERIVE_PARENT_NOT_ADMITTED",
      `no admitted asset ${request.assetRef} for project ${JSON.stringify(request.projectId)}; ` +
        "a derivative may only be built from an operator-admitted asset of its own project.",
    );
  }

  const createdAt = request.createdAt ?? new Date().toISOString();

  // -- materialize the source through FP28's verified copy (I-10) ------------
  let materialized;
  try {
    materialized = materializeAsset(
      connection,
      casRoot,
      {
        projectId: request.projectId,
        assetRef: request.assetRef,
        workspace: request.workspace,
      },
      options.allowedWorkspaceRoots !== undefined
        ? { allowedWorkspaceRoots: options.allowedWorkspaceRoots }
        : {},
    );
  } catch (error) {
    if (error instanceof MediaAssetError) throw error;
    throw new DerivationError(
      "DERIVE_PARENT_NOT_ADMITTED",
      `failed to materialize ${request.assetRef}: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
  // The hash of the copy ACTUALLY handed to the decoder (the extra receipt
  // field). The verified copy re-hashes to the parent's content address.
  const materializedSourceHash = computeContentHash(readFileSync(materialized.path));

  // -- run the recipe through the runner seam --------------------------------
  const workspace = dirname(materialized.path);
  const outputPath = join(
    workspace,
    `derive-${recipe.id.replace(/[^a-z0-9]+/gi, "-")}-${process.pid}-${randomBytes(6).toString("hex")}.${recipe.extension}`,
  );
  const invocation: DerivationInvocation = {
    operation: recipe.operation,
    inputPath: materialized.path,
    outputPath,
    format: recipe.format,
    ...(recipe.quality !== undefined ? { quality: recipe.quality } : {}),
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxStdoutBytes: options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES,
    maxStderrBytes: options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES,
  };

  let run: DerivationRunResult;
  try {
    run = await runRecipe(runner, invocation);
  } catch (error) {
    tryUnlink(outputPath);
    throw new DerivationError(
      "DERIVE_RUNNER_FAILED",
      `the derivation runner threw for recipe ${recipe.id}: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
  if (run.timedOut || run.exitCode !== 0) {
    tryUnlink(outputPath);
    throw new DerivationError(
      "DERIVE_RUNNER_FAILED",
      `recipe ${recipe.id} failed (exit ${run.exitCode}, timedOut=${run.timedOut}); ` +
        `decoder stderr: ${run.stderr.trim().slice(0, 512)}`,
    );
  }
  if (!existsSync(outputPath)) {
    throw new DerivationError(
      "DERIVE_OUTPUT_MISSING",
      `recipe ${recipe.id} reported success but produced no output at ${JSON.stringify(outputPath)}.`,
    );
  }

  // -- ingest the derivative through the SAME FP28 byte writer ---------------
  const outputBytes = readFileSync(outputPath);
  const outputHash = computeContentHash(outputBytes);
  // License/attribution are COPIED from the parent, never inferred; a parent with
  // no (or blank) declaration yields no declaration on the derivative.
  const license = parent.license !== null && parent.license.trim().length > 0 ? parent.license : undefined;
  const attribution =
    parent.attribution !== null && parent.attribution.trim().length > 0 ? parent.attribution : undefined;
  const record: DerivationRecord = {
    derivedFrom: request.assetRef,
    derivedRef: outputHash,
    recipeId: recipe.id,
    params: request.params ?? {},
    kinocutVersion: run.kinocutVersion,
    argv: run.argv,
    deterministic: recipe.deterministic,
    nondeterministic: !recipe.deterministic,
    materializedSourceHash,
    outputHash,
    ranAt: createdAt,
  };

  let ingested;
  try {
    ingested = ingestAsset(
      connection,
      casRoot,
      {
        projectId: request.projectId,
        source: outputPath,
        declaredKind: recipe.outputKind,
        declaredMimeType: recipe.outputMediaType,
        ...(license !== undefined ? { license } : {}),
        ...(attribution !== undefined ? { attribution } : {}),
        meta: { derivation: record },
        createdAt,
      },
      {
        allowedSourceRoots: [workspace],
        ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
        ...(options.maxWallClockMs !== undefined ? { maxWallClockMs: options.maxWallClockMs } : {}),
      },
    );
  } finally {
    tryUnlink(outputPath);
  }

  // FP30-FIX-01: when derivation runs inside the FP30 gate (the isolated
  // runner), the sandbox admits the derivative through FP28's `ingestAsset`
  // before the derivation caller sees it, and `ingestAsset` is idempotent by
  // content address — so the license-by-copy declaration and the derivation
  // record are persisted here (bytes/content address unchanged). On the
  // unisolated path this is a harmless re-assertion of the same declaration.
  updateAssetDeclaration(connection, {
    projectId: request.projectId,
    assetRef: outputHash,
    license: license ?? null,
    attribution: attribution ?? null,
    meta: { derivation: record },
  });

  if (ingested.ref !== outputHash) {
    throw new DerivationError(
      "DERIVE_OUTPUT_MISSING",
      `the ingested derivative (${ingested.ref}) does not match the produced bytes (${outputHash}).`,
    );
  }

  // -- AI-12 provenance edge: parent asset -> derivative asset ---------------
  const revisionId =
    request.revisionId ?? getProjectHead(connection, request.projectId)?.revisionId ?? null;
  if (revisionId === null) {
    throw new DerivationError(
      "DERIVE_NO_REVISION",
      `project ${JSON.stringify(request.projectId)} has no head revision to anchor the ` +
        "derivation provenance edge.",
    );
  }
  recordEdge(connection, {
    edgeKind: "data",
    fromNodeKind: "asset",
    fromNodeId: request.assetRef,
    toNodeKind: "asset",
    toNodeId: outputHash,
    revisionId,
    recordedAt: createdAt,
  });

  return {
    parentRef: request.assetRef,
    derivedRef: outputHash,
    projectId: request.projectId,
    recipeId: recipe.id,
    kind: recipe.outputKind,
    mediaType: ingested.mediaType,
    sizeBytes: ingested.sizeBytes,
    license: license ?? null,
    attribution: attribution ?? null,
    createdAt,
    created: ingested.created,
    record,
  };
}
