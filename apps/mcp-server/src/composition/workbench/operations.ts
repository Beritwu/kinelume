// FP18-mcp-app-workbench-ui + ACR-MCP-APP-A4 — the app-only Core operation dispatcher.
import { getPrimitive, validatePrimitiveCall } from "@motion/capability-runtime";
import {
  CONTENT_COMPONENT_PARAMETERS,
  CONTENT_COMPONENT_VERSION,
  CHARACTER_RIG_FAMILY_V1,
  CommandValidationError,
  ProjectCommandError,
  RevisionNotFoundError,
  StaleRevisionError,
  VCG_COMPONENT_PARAMETERS,
  VCG_COMPONENT_VERSION,
  applyLibraryPlanIfHead,
  allocateNextLibraryVersion,
  assessLibraryProof,
  buildRecipeContentFromInvocations,
  computeLibraryPayloadDigest,
  deriveRecipeParameterSlots,
  deriveRecipeRequires,
  formatLibraryPinKey,
  getStylePackById,
  importVectorAssetToLibrary,
  instantiateStylePack,
  isContentComponentId,
  isLibraryEnvelopeV2,
  isVcgComponentId,
  listBuiltinStylePacks,
  syncRemoteLibraryFromIndex,
  validateContentComponentParams,
  validateVcgComponentParams,
  type AnyLibraryPublicationEnvelope,
  type CapabilityInvocationEntity,
  type LibraryBindingDocument,
  type LibraryDependencyRef,
  type LibraryItemKind,
  type LibraryItemPin,
  type LibraryPackagePayload,
  type LibraryPayloadV2,
  type LibraryProvenance,
  type LibraryScope,
  type PreviewOutcome,
  type ShotEntity,
} from "@motion/core";
import {
  ALL_WORKBENCH_METHOD_SET,
  ASSET_LIBRARY_OPERATION_METHODS,
  DEFAULT_REMOTE_LIBRARY_INDEX_URL,
  DIRECTOR_OPERATION_METHODS,
  SCENE_STUDIO_OPERATION_METHODS,
  WORKBENCH_OPERATION_METHODS,
  WorkbenchOperationError,
  parseAdjustParameterRequest,
  parseApplyLibraryItemRequest,
  parseApplyStylePackRequest,
  parseGenerateMediaRequest,
  parseGetProjectionRequest,
  parseInstallLibraryItemRequest,
  parseListLibraryRequest,
  parseListStylePacksRequest,
  parsePreviewShotRequest,
  parseSaveLibraryRecipeRequest,
  parseSwitchRevisionRequest,
  parseSyncRemoteLibraryRequest,
  parseValidateShotRequest,
  type AdjustParameterResult,
  type ApplyStylePackResult,
  type ListStylePacksResult,
  type PreviewShotResult,
  type SwitchRevisionResult,
  type ValidateShotResult,
  type WorkbenchPreviewProjection,
  type WorkbenchProjection,
} from "@motion/mcp-app";
import {
  brandKitId,
  createCasByteStore,
  getProjectHead,
  getRevision,
  listBrandKits,
  readAsset,
  type BrandKitDefinition,
} from "@motion/project-store";
import { isUnknownLicense } from "@motion/verifier";

import type { WorkbenchDispatcher, WorkbenchOperationsDeps } from "./contract.js";
import { projectStylePacks } from "./projection-source.js";
import { createSceneStudioHandlers } from "./scene-studio-ops.js";
import { importLocalAsset } from "./import-local-asset.js";
import { createGenerationService } from "../../generation/jobs.js";

interface CapabilityTarget {
  readonly familyId: string;
  readonly version: string;
  readonly index: number;
  readonly params: Readonly<Record<string, unknown>>;
}

function capabilityDeclaresParameter(capabilityId: string, paramName: string): boolean {
  const primitive = getPrimitive(capabilityId);
  if (primitive !== undefined) {
    return primitive.parameters.some((p) => p.name === paramName);
  }
  if (isContentComponentId(capabilityId)) {
    const schema = CONTENT_COMPONENT_PARAMETERS[capabilityId];
    return schema.some((p) => p.name === paramName);
  }
  if (isVcgComponentId(capabilityId)) {
    const schema = VCG_COMPONENT_PARAMETERS[capabilityId];
    return schema.some((p) => p.name === paramName);
  }
  return false;
}

function targetCapability(
  shot: ShotEntity,
  capabilityParam: string,
  explicitCapabilityId?: string,
): CapabilityTarget {
  const invocations = shot.capability ?? [];
  if (invocations.length === 0) {
    throw new WorkbenchOperationError(
      "capability-not-found",
      `shot ${JSON.stringify(shot.id)} declares no capability invocation to adjust`,
    );
  }

  if (explicitCapabilityId !== undefined) {
    const idx = invocations.findIndex((inv) => inv.capabilityId === explicitCapabilityId);
    if (idx === -1) {
      throw new WorkbenchOperationError(
        "capability-not-found",
        `shot ${JSON.stringify(shot.id)} carries no invocation of ${JSON.stringify(explicitCapabilityId)}`,
      );
    }
    const found = invocations[idx]!;
    return {
      familyId: found.capabilityId,
      version: found.version,
      index: idx,
      params: found.params,
    };
  }

  for (let index = 0; index < invocations.length; index += 1) {
    const inv = invocations[index]!;
    if (capabilityDeclaresParameter(inv.capabilityId, capabilityParam)) {
      return {
        familyId: inv.capabilityId,
        version: inv.version,
        index,
        params: inv.params,
      };
    }
  }

  const first = invocations[0]!;
  return {
    familyId: first.capabilityId,
    version: first.version,
    index: 0,
    params: first.params,
  };
}

function validateEditedCapabilityParams(
  familyId: string,
  capabilityParam: string,
  nextParams: Record<string, unknown>,
): { readonly canonicalVersion: string } {
  const primitive = getPrimitive(familyId);
  if (primitive !== undefined) {
    const validation = validatePrimitiveCall(familyId, nextParams);
    if (!validation.valid) {
      throw new WorkbenchOperationError(
        "out-of-domain-parameter",
        `${familyId}.${capabilityParam} is out of domain: ${validation.issues
          .map((issue) => issue.message)
          .join("; ")}`,
      );
    }
    return { canonicalVersion: primitive.version };
  }

  if (isContentComponentId(familyId)) {
    const schema = CONTENT_COMPONENT_PARAMETERS[familyId];
    if (!schema.some((p) => p.name === capabilityParam)) {
      throw new WorkbenchOperationError(
        "out-of-domain-parameter",
        `${familyId}.${capabilityParam} is not a declared parameter of ${familyId}`,
      );
    }
    const validation = validateContentComponentParams(familyId, nextParams);
    if (!validation.valid) {
      throw new WorkbenchOperationError(
        "out-of-domain-parameter",
        `${familyId}.${capabilityParam} is out of domain: ${validation.issues
          .map((issue) => issue.message)
          .join("; ")}`,
      );
    }
    return { canonicalVersion: CONTENT_COMPONENT_VERSION };
  }

  if (isVcgComponentId(familyId)) {
    const schema = VCG_COMPONENT_PARAMETERS[familyId];
    if (!schema.some((p) => p.name === capabilityParam)) {
      throw new WorkbenchOperationError(
        "out-of-domain-parameter",
        `${familyId}.${capabilityParam} is not a declared parameter of ${familyId}`,
      );
    }
    const validation = validateVcgComponentParams(familyId, nextParams);
    if (!validation.valid) {
      throw new WorkbenchOperationError(
        "out-of-domain-parameter",
        `${familyId}.${capabilityParam} is out of domain: ${validation.issues
          .map((issue) => issue.message)
          .join("; ")}`,
      );
    }
    return { canonicalVersion: VCG_COMPONENT_VERSION };
  }

  throw new WorkbenchOperationError(
    "capability-not-found",
    `capability family ${JSON.stringify(familyId)} is not registered`,
  );
}

function requireWorkspaceProject(requested: string, workspace: string): void {
  if (requested !== workspace) {
    throw new WorkbenchOperationError(
      "invalid-request",
      `the Workbench is scoped to project ${JSON.stringify(workspace)}; ` +
        `refusing ${JSON.stringify(requested)} (AI-02)`,
    );
  }
}

function mapCoreError(error: unknown): never {
  if (error instanceof StaleRevisionError) {
    throw new WorkbenchOperationError("stale-revision", error.message);
  }
  if (error instanceof CommandValidationError) {
    throw new WorkbenchOperationError("out-of-domain-parameter", error.message);
  }
  if (error instanceof RevisionNotFoundError) {
    throw new WorkbenchOperationError("invalid-request", error.message);
  }
  if (error instanceof ProjectCommandError) {
    throw new WorkbenchOperationError("operation-failed", error.message);
  }
  throw error;
}

async function runShotPreview(
  deps: WorkbenchOperationsDeps,
  projectId: string,
  headRevisionId: string,
  shotId: string,
): Promise<{
  readonly previewFrameHash: string | null;
  readonly frameCount: number;
  readonly previewError?: string;
}> {
  const outcome = await deps.facade.renderTarget(
    { projectId, headRevisionId },
    { targetRef: `shot:${shotId}`, mode: "preview" },
  );
  let previewFrameHash: string | null = null;
  let frameCount = 0;
  let previewError: string | undefined;
  const isPreviewOutcome = (outcome as { mode?: unknown }).mode === "preview";
  if (isPreviewOutcome && outcome.ok === true) {
    const previewResult = outcome as Extract<PreviewOutcome, { ok: true }>;
    frameCount = previewResult.frameCount;
    if (previewResult.frames.length > 0) {
      const frame = previewResult.frames[0]!;
      previewFrameHash = frame.contentHash;
      const preview: WorkbenchPreviewProjection = {
        sessionId: previewResult.sessionId,
        revisionId: previewResult.revisionId,
        frameContentHash: frame.contentHash,
        frameCount: previewResult.frameCount,
        referenceEligible: false,
      };
      deps.recordPreview?.(preview);
    }
  } else if (isPreviewOutcome) {
    const failure = outcome as Extract<PreviewOutcome, { ok: false }>;
    const detail = failure.diagnostics.map((d) => d.message).join(" | ");
    previewError = detail.length > 0 ? `${failure.reason}: ${detail}` : failure.reason;
    deps.recordPreviewFailure?.(failure.reason);
  }
  return {
    previewFrameHash,
    frameCount,
    ...(previewError !== undefined ? { previewError } : {}),
  };
}

/**
 * Project the V1/V2 envelope facts the Workbench catalog needs. V2 mirrors are
 * optional display data; the payload is the authoritative fact source.
 *
 * The proof verdict here is only a DECLARATION: `verified` is never derived from
 * the package bytes. Persisted install records (when present) override it with
 * the real local verification verdict.
 */
function libraryCatalogFacts(envelope: AnyLibraryPublicationEnvelope): {
  readonly license: string;
  readonly scope: LibraryScope;
  readonly verificationStatus: "unverified" | "legacy-boolean" | "declared";
} {
  const schemaVersion: 1 | 2 = isLibraryEnvelopeV2(envelope) ? 2 : 1;
  if (isLibraryEnvelopeV2(envelope)) {
    return {
      license: (envelope.provenance ?? envelope.payload.provenance).license,
      scope: envelope.scope ?? envelope.payload.declaredScope,
      verificationStatus: assessLibraryProof(envelope.proof, schemaVersion).status,
    };
  }
  return {
    license: envelope.provenance.license,
    scope: envelope.scope,
    // A V1 boolean is a legacy declaration, not an executed visual-QA pass.
    verificationStatus: assessLibraryProof(envelope.proof, schemaVersion).status,
  };
}

/**
 * Build the app-only operation dispatcher (`FP18` + `ACR-MCP-APP-A4`).
 */
export function createWorkbenchDispatcher(deps: WorkbenchOperationsDeps): WorkbenchDispatcher {
  const catalog = deps.stylePackCatalog ?? listBuiltinStylePacks();
  const sceneStudio = createSceneStudioHandlers(deps);

  async function getProjection(params: unknown): Promise<WorkbenchProjection> {
    const request = parseGetProjectionRequest(params);
    requireWorkspaceProject(request.projectId, deps.projectId);
    return deps.source.read(request.projectId);
  }

  async function switchRevision(params: unknown): Promise<SwitchRevisionResult> {
    const request = parseSwitchRevisionRequest(params);
    requireWorkspaceProject(request.projectId, deps.projectId);
    try {
      const head = await deps.commandApi.setProjectHeadIfHead({
        projectId: request.projectId,
        expectedHeadRevisionId: request.expectedHead,
        targetRevisionId: request.revision,
      });
      return { projectId: request.projectId, headRevisionId: head.revisionId };
    } catch (error) {
      mapCoreError(error);
    }
  }

  async function adjustParameter(params: unknown): Promise<AdjustParameterResult> {
    const request = parseAdjustParameterRequest(params);
    requireWorkspaceProject(request.projectId, deps.projectId);
    const shots = await deps.commandApi.listShots({ projectId: request.projectId });
    const shot = shots.find((candidate) => candidate.id === request.shotId);
    if (shot === undefined) {
      throw new WorkbenchOperationError(
        "invalid-request",
        `no shot ${JSON.stringify(request.shotId)} in project ${JSON.stringify(request.projectId)}`,
      );
    }
    const target = targetCapability(shot, request.capabilityParam, request.capabilityId);
    const nextParams: Record<string, unknown> = {
      ...target.params,
      [request.capabilityParam]: request.value,
    };
    const { canonicalVersion } = validateEditedCapabilityParams(
      target.familyId,
      request.capabilityParam,
      nextParams,
    );

    const invocations = shot.capability ?? [];
    const nextCapability = invocations.map((invocation, index) =>
      index === target.index
        ? { ...invocation, version: canonicalVersion, params: nextParams }
        : invocation,
    );

    let updated;
    try {
      updated = await deps.facade.updateShot(
        { projectId: request.projectId, headRevisionId: request.expectedHead },
        { shotId: request.shotId, op: "patch", patch: { capability: nextCapability } },
      );
    } catch (error) {
      mapCoreError(error);
    }
    const headRevisionId = updated.headRevisionId;
    const preview = await runShotPreview(deps, request.projectId, headRevisionId, request.shotId);

    return {
      projectId: request.projectId,
      shotId: request.shotId,
      headRevisionId,
      capabilityParam: request.capabilityParam,
      previewFrameHash: preview.previewFrameHash,
      ...(preview.previewError !== undefined ? { previewError: preview.previewError } : {}),
    };
  }

  async function listStylePacks(params: unknown): Promise<ListStylePacksResult> {
    const request = parseListStylePacksRequest(params);
    if (request.projectId !== undefined) {
      requireWorkspaceProject(request.projectId, deps.projectId);
    }
    return { stylePacks: projectStylePacks(catalog) };
  }

  async function applyStylePack(params: unknown): Promise<ApplyStylePackResult> {
    const request = parseApplyStylePackRequest(params);
    requireWorkspaceProject(request.projectId, deps.projectId);
    const pack = getStylePackById(request.packId, catalog);
    if (pack === undefined) {
      throw new WorkbenchOperationError(
        "style-pack-not-found",
        `Style Pack ${JSON.stringify(request.packId)} is not installed (STYLE_PACK_NOT_INSTALLED)`,
      );
    }
    const shots = await deps.commandApi.listShots({ projectId: request.projectId });
    const shot = shots.find((candidate) => candidate.id === request.shotId);
    if (shot === undefined) {
      throw new WorkbenchOperationError(
        "invalid-request",
        `no shot ${JSON.stringify(request.shotId)} in project ${JSON.stringify(request.projectId)}`,
      );
    }

    const headPtr = getProjectHead(deps.connection, request.projectId);
    const headRev = headPtr !== null ? getRevision(deps.connection, headPtr.revisionId) : null;
    const comp = (
      headRev?.snapshot as
        { readonly composition?: { readonly width?: number; readonly height?: number } } | undefined
    )?.composition;
    const targetWidth = typeof comp?.width === "number" && comp.width > 0 ? comp.width : 1280;
    const targetHeight = typeof comp?.height === "number" && comp.height > 0 ? comp.height : 720;

    let brand: BrandKitDefinition | undefined;
    if (request.brandKitId !== undefined) {
      brand = listBrandKits(deps.connection, request.projectId).find(
        (kit) => kit.id === request.brandKitId,
      )?.definition;
      if (brand === undefined)
        throw new WorkbenchOperationError("invalid-request", "Unknown brand kit in this project");
    } else if (request.brandName !== undefined) {
      brand = {
        name: request.brandName,
        palette: {
          ...request.palette,
          ...(request.accent === undefined ? {} : { accent: request.accent }),
        },
        ...(request.logoAssetHash === undefined ? {} : { logoAssetHash: request.logoAssetHash }),
        ...(request.fontAssetHash === undefined ? {} : { fontAssetHash: request.fontAssetHash }),
      };
    }
    for (const [role, hash] of [
      ["logo", brand?.logoAssetHash],
      ["font", brand?.fontAssetHash],
    ] as const) {
      if (hash === undefined) continue;
      const asset = readAsset(deps.connection, request.projectId, hash);
      const mime = asset?.mediaType ?? "";
      const admitted =
        role === "font"
          ? asset?.kind === "font" && /^font\/(woff2?|ttf|otf)$/.test(mime)
          : (asset?.kind === "brand" || asset?.kind === "image") &&
            /^image\/(png|jpeg|gif|webp)$/.test(mime);
      if (!admitted || isUnknownLicense(asset?.license ?? null)) {
        throw new WorkbenchOperationError(
          "invalid-request",
          `Select a licensed project ${role} asset`,
        );
      }
    }
    const presets = instantiateStylePack(pack, {
      ...(request.template === undefined ? {} : { template: request.template }),
      values: {
        ...(request.headline === undefined ? {} : { headline: request.headline }),
        ...(request.subhead === undefined ? {} : { subhead: request.subhead }),
      },
      palette: {
        ...brand?.palette,
        ...(request.accent === undefined ? {} : { accent: request.accent }),
      },
      ...(brand?.logoAssetHash === undefined ? {} : { logoAssetHash: brand.logoAssetHash }),
      ...(brand?.fontAssetHash === undefined ? {} : { fontAssetHash: brand.fontAssetHash }),
    });

    // Adapt 1280x720 reference starter presets to the project's composition dimensions and shot duration.
    const sx = targetWidth / 1280;
    const sy = targetHeight / 720;
    const sMin = Math.min(sx, sy);
    const needsScale = targetWidth !== 1280 || targetHeight !== 720;
    const nextCapability: readonly CapabilityInvocationEntity[] = presets.map((preset) => {
      const params: Record<string, unknown> = { ...preset.params };
      if (
        (preset.capabilityId === "transition" || preset.capabilityId === "camera.move") &&
        typeof params["durationInFrames"] === "number"
      ) {
        params["durationInFrames"] = Math.max(
          1,
          Math.min(params["durationInFrames"], shot.time.durationInFrames),
        );
      }
      if (
        needsScale &&
        (preset.capabilityId.startsWith("content.") || preset.capabilityId.startsWith("vcg."))
      ) {
        if (typeof params["x"] === "number") {
          params["x"] = Math.round(params["x"] * sx);
        }
        if (typeof params["y"] === "number") {
          params["y"] = Math.round(params["y"] * sy);
        }
        if (typeof params["width"] === "number") {
          params["width"] = Math.max(16, Math.round(params["width"] * sx));
        }
        if (typeof params["height"] === "number") {
          params["height"] = Math.max(16, Math.round(params["height"] * sy));
        }
        if (typeof params["fontSize"] === "number") {
          params["fontSize"] = Math.max(10, Math.round(params["fontSize"] * sMin));
        }
        if (typeof params["strokeWidth"] === "number") {
          params["strokeWidth"] = Math.max(1, Math.round(params["strokeWidth"] * sMin * 10) / 10);
        }
        if (preset.capabilityId === "content.architecture" && Array.isArray(params["nodes"])) {
          params["nodes"] = (params["nodes"] as Record<string, unknown>[]).map((node) => ({
            ...node,
            x: Math.round(Number(node["x"] ?? 0) * sx),
            y: Math.round(Number(node["y"] ?? 0) * sy),
            width: Math.max(24, Math.round(Number(node["width"] ?? 80) * sx)),
            height: Math.max(24, Math.round(Number(node["height"] ?? 40) * sy)),
          }));
        }
      }
      return {
        capabilityId: preset.capabilityId,
        version: preset.version,
        params,
      };
    });

    let updated;
    try {
      updated = await deps.facade.updateShot(
        { projectId: request.projectId, headRevisionId: request.expectedHead },
        {
          shotId: request.shotId,
          op: "patch",
          patch: {
            capability: nextCapability,
            styleBinding: {
              packId: pack.id,
              ...(request.template === undefined ? {} : { template: request.template }),
              ...(brand === undefined ? {} : { brand }),
            },
          },
        },
      );
    } catch (error) {
      mapCoreError(error);
    }

    deps.recordShotStylePack?.(request.shotId, pack.id);
    const headRevisionId = updated.headRevisionId;
    const preview = await runShotPreview(deps, request.projectId, headRevisionId, request.shotId);

    return {
      projectId: request.projectId,
      shotId: request.shotId,
      packId: pack.id,
      headRevisionId,
      appliedCapabilities: nextCapability.map((c) => c.capabilityId),
      ...(brand === undefined ? {} : { brandKit: { id: brandKitId(brand), name: brand.name } }),
      previewFrameHash: preview.previewFrameHash,
      ...(preview.previewError !== undefined ? { previewError: preview.previewError } : {}),
    };
  }

  async function previewShot(params: unknown): Promise<PreviewShotResult> {
    const request = parsePreviewShotRequest(params);
    requireWorkspaceProject(request.projectId, deps.projectId);
    const head = getProjectHead(deps.connection, request.projectId);
    const revisionId = head?.revisionId ?? "";
    const preview = await runShotPreview(deps, request.projectId, revisionId, request.shotId);
    return {
      projectId: request.projectId,
      shotId: request.shotId,
      revisionId,
      previewFrameHash: preview.previewFrameHash,
      frameCount: preview.frameCount,
      ...(preview.previewError !== undefined ? { previewError: preview.previewError } : {}),
    };
  }

  async function validateShot(params: unknown): Promise<ValidateShotResult> {
    const request = parseValidateShotRequest(params);
    requireWorkspaceProject(request.projectId, deps.projectId);
    const head = getProjectHead(deps.connection, request.projectId);
    const headRevisionId = head?.revisionId ?? "";
    try {
      const result = await deps.facade.validateTarget(
        { projectId: request.projectId, headRevisionId },
        { targetRef: `shot:${request.shotId}` },
      );
      const ok = result.verdict === "pass";
      return {
        projectId: request.projectId,
        shotId: request.shotId,
        ok,
        summary: `Verifier verdict=${result.verdict} across ${result.entries.length} check(s) for ${request.shotId}`,
      };
    } catch (error) {
      throw new WorkbenchOperationError(
        "operation-failed",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  const DEFAULT_HOST_COMPATIBILITY = Object.freeze({
    adapters: ["remotion"],
    rigFamilies: [CHARACTER_RIG_FAMILY_V1],
  });

  function parsePinString(pin: string): LibraryItemPin {
    const firstAt = pin.indexOf("@");
    const secondAt = firstAt === -1 ? -1 : pin.indexOf("@", firstAt + 1);
    if (firstAt <= 0 || secondAt <= firstAt + 1 || secondAt >= pin.length - 1) {
      throw new WorkbenchOperationError(
        "invalid-request",
        `library pin must have format "id@version@sha256:...", got ${JSON.stringify(pin)}`,
      );
    }
    return {
      id: pin.slice(0, firstAt),
      version: pin.slice(firstAt + 1, secondAt),
      digest: pin.slice(secondAt + 1),
    };
  }

  function requireAssetLibrary() {
    if (deps.assetLibrary === undefined) {
      throw new WorkbenchOperationError(
        "operation-failed",
        "Local Asset Library is not configured on this runtime.",
      );
    }
    return deps.assetLibrary;
  }

  async function listLibrary(params: unknown) {
    const request = parseListLibraryRequest(params);
    requireWorkspaceProject(request.projectId, deps.projectId);
    const library = requireAssetLibrary();
    const viewerScope = { projectId: request.projectId, workspaceId: "default" };
    const catalog = library.listCatalog({
      viewerScope,
      includeDeprecated: true,
      ...(request.kind !== undefined ? { kind: request.kind as LibraryItemKind } : {}),
      ...(request.query !== undefined ? { query: request.query } : {}),
    });
    const installedPins = new Set(library.listInstalled().map((e) => formatLibraryPinKey(e.pin)));
    // The persisted install/verification facts are the single honest source for
    // the UI. A catalog entry without a record is merely `discovered`.
    const installRecords = new Map(
      library.listInstallRecords({ viewerScope }).map((record) => [record.pinKey, record]),
    );
    const recentRuns =
      deps.productionStore !== undefined
        ? deps.productionStore.listProjectRuns(request.projectId, 12)
        : [];
    return {
      projectId: request.projectId,
      items: catalog.map((entry) => {
        const facts = libraryCatalogFacts(entry);
        const pinKey = formatLibraryPinKey(entry.pin);
        const record = installRecords.get(pinKey);
        const installStatus =
          entry.deprecated !== undefined ? "deprecated" : (record?.status ?? "discovered");
        const verificationStatus = record?.verificationStatus ?? facts.verificationStatus;
        return {
          pin: pinKey,
          id: entry.pin.id,
          version: entry.pin.version,
          digest: entry.pin.digest,
          kind: entry.kind,
          title: entry.title,
          description: entry.description,
          license: facts.license,
          scope: facts.scope,
          installed: installedPins.has(pinKey),
          installStatus,
          verificationStatus,
          // A pass badge requires the real, persisted verification verdict.
          visualQaPassed: verificationStatus === "verified",
          ...(entry.deprecated !== undefined ? { deprecated: true } : {}),
        };
      }),
      recentRuns: recentRuns.map((run) => {
        const recoveryPending =
          run.archiveStatus === "pending-recovery" || run.archiveStatus === "recoverable";
        const candidatePending = run.reuseStatus === "candidate" || run.reuseStatus === "validated";
        return {
          runId: run.runId,
          operation: run.operation,
          executionStatus: run.executionStatus,
          archiveStatus: run.archiveStatus,
          reuseStatus: run.reuseStatus,
          createdAt: run.createdAt,
          canPromoteToRecipe:
            run.executionStatus === "succeeded" && run.archiveStatus === "durable",
          archiveRecoveryPending: recoveryPending,
          candidatePendingValidation: candidatePending,
          publishedReusable: run.reuseStatus === "published",
        };
      }),
    };
  }

  async function installLibraryItem(params: unknown) {
    const request = parseInstallLibraryItemRequest(params);
    requireWorkspaceProject(request.projectId, deps.projectId);
    const library = requireAssetLibrary();
    try {
      const manifestRaw = request.manifest;
      const id = typeof manifestRaw["id"] === "string" ? manifestRaw["id"] : "custom.item";
      const version = typeof manifestRaw["version"] === "string" ? manifestRaw["version"] : "1.0.0";
      const title = typeof manifestRaw["title"] === "string" ? manifestRaw["title"] : id;
      const description =
        typeof manifestRaw["description"] === "string" ? manifestRaw["description"] : "";
      const tags = Array.isArray(manifestRaw["tags"])
        ? manifestRaw["tags"].filter((t): t is string => typeof t === "string")
        : [];
      const scope =
        manifestRaw["scope"] === "global"
          ? ({ kind: "global" } as const)
          : manifestRaw["scope"] === "workspace"
            ? ({ kind: "workspace", workspaceId: "default" } as const)
            : ({ kind: "project", projectId: request.projectId } as const);
      const license =
        typeof manifestRaw["license"] === "string" ? manifestRaw["license"] : "own-work";
      const kind = (
        typeof manifestRaw["kind"] === "string" ? manifestRaw["kind"] : "recipe"
      ) as LibraryItemKind;

      // Direct MCP App SVG upload/paste path: sanitize server-side into pure-data `vcg.vector.scene`.
      if (request.svgMarkup !== undefined) {
        const imported = importVectorAssetToLibrary(library, {
          id,
          version,
          kind,
          title,
          description: description || `Sanitized vector scene asset (${title})`,
          tags: tags.length > 0 ? tags : ["vector-scene", "storybook"],
          scope,
          provenance: {
            sourceUrl: "mcp-app://workbench/svg-upload",
            upstreamRef: `${id}@${version}`,
            license,
            attribution: `Imported via MCP App Asset Library (${license})`,
          },
          svgMarkup: request.svgMarkup,
          ...(request.sanitizeOptions !== undefined
            ? { sanitizeOptions: request.sanitizeOptions }
            : {}),
          hostCompatibility: DEFAULT_HOST_COMPATIBILITY,
        });
        deps.onLibraryItemInstalled?.(imported.envelope);
        return {
          projectId: request.projectId,
          pin: formatLibraryPinKey(imported.envelope.pin),
          installed: true,
          strippedTags: imported.strippedTags,
          envelope: imported.envelope,
        };
      }

      const payload = request.payload as unknown as LibraryPackagePayload;
      const digest = computeLibraryPayloadDigest(payload);
      const pin: LibraryItemPin = { id, version, digest };
      const existing = library.getPackage(pin);
      if (existing === null) {
        library.publishPackage({
          pin,
          kind,
          title,
          description,
          tags,
          scope,
          provenance: {
            sourceUrl: "local://workbench",
            upstreamRef: `${id}@${version}`,
            license,
            attribution: "Video Master Local Asset Library",
          },
          requires: {
            adapterId: "remotion",
            ...(payload.capabilityId === "vcg.character.rig"
              ? { rigFamily: CHARACTER_RIG_FAMILY_V1 }
              : {}),
          },
          payload,
          proof: {
            candidateDigest: digest,
            passed: true,
            checks: ["workbench-install"],
            verifiedAt: new Date().toISOString(),
          },
        });
      }
      const installed = library.installPackage(pin, DEFAULT_HOST_COMPATIBILITY, {
        projectId: request.projectId,
        workspaceId: "default",
      });
      deps.onLibraryItemInstalled?.(installed);
      return {
        projectId: request.projectId,
        pin: formatLibraryPinKey(installed.pin),
        installed: true,
        envelope: installed,
      };
    } catch (error) {
      throw new WorkbenchOperationError(
        "operation-failed",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  async function applyLibraryItem(params: unknown) {
    const request = parseApplyLibraryItemRequest(params);
    requireWorkspaceProject(request.projectId, deps.projectId);
    const library = requireAssetLibrary();
    if (deps.sceneCasRoot === undefined) {
      throw new WorkbenchOperationError(
        "operation-failed",
        "this runtime has no host CAS root configured; a library binding document cannot be stored.",
      );
    }
    try {
      const itemPin = parsePinString(request.pin);
      // S4 (RA-06): the Workbench and the model-visible `update_shot.patch.libraryItem`
      // path share this EXACT Core atomic entry. There is no `filter(capabilityId
      // !== ...)` overwrite and no separate updateShot + commitRevision pair.
      const application = await applyLibraryPlanIfHead(
        {
          connection: deps.connection,
          assetLibrary: library,
          casRoot: deps.sceneCasRoot,
        },
        {
          projectId: request.projectId,
          targetShotId: request.shotId,
          itemPin,
          expectedHeadRevisionId: request.expectedHead,
          ...(request.parameters !== undefined ? { parameters: request.parameters } : {}),
          ...(request.mode !== undefined ? { mode: request.mode } : {}),
          ...(request.targetGroupId !== undefined ? { targetGroupId: request.targetGroupId } : {}),
          ...(request.template !== undefined ? { template: request.template } : {}),
          ...(request.applicationToken !== undefined
            ? { applicationToken: request.applicationToken }
            : {}),
          viewerScope: { projectId: request.projectId, workspaceId: "default" },
        },
      );
      const shots = await deps.commandApi.listShots({ projectId: request.projectId });
      const appliedShot = shots.find((shot) => shot.id === request.shotId);
      const appliedInvocation = (appliedShot?.capability ?? []).find(
        (invocation) => invocation.groupId === application.groupId,
      );
      return {
        projectId: request.projectId,
        shotId: request.shotId,
        appliedPin: request.pin,
        capabilityId: appliedInvocation?.capabilityId ?? null,
        groupId: application.groupId,
        instanceIds: application.instanceIds,
        libraryBindingRef: application.libraryBindingRef,
        headRevisionId: application.headRevisionId,
        idempotent: application.idempotent,
      };
    } catch (error) {
      if (error instanceof WorkbenchOperationError) throw error;
      if (error instanceof StaleRevisionError) {
        throw new WorkbenchOperationError("stale-revision", error.message);
      }
      throw new WorkbenchOperationError(
        "operation-failed",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  async function saveLibraryRecipe(params: unknown) {
    const request = parseSaveLibraryRecipeRequest(params);
    requireWorkspaceProject(request.projectId, deps.projectId);
    const library = requireAssetLibrary();
    try {
      const shots = await deps.commandApi.listShots({ projectId: request.projectId });
      const shot = shots.find((s) => s.id === request.shotId);
      if (shot === undefined) {
        throw new WorkbenchOperationError(
          "operation-failed",
          `shot ${JSON.stringify(request.shotId)} not found`,
        );
      }
      const invocations = shot.capability ?? [];
      const content = buildRecipeContentFromInvocations(invocations);
      if (content === null) {
        throw new WorkbenchOperationError(
          "capability-not-found",
          `shot ${JSON.stringify(request.shotId)} has no capability invocation to save as a recipe`,
        );
      }

      // S6: preserve the FULL multi-component composition. The immutable binding
      // document (when present) is the source of the dependency closure and
      // provenance; the old `shot.capability[0]` truncation is gone.
      const bindingGroups = (() => {
        const ref = shot.libraryBindingRef;
        if (ref === undefined || deps.sceneCasRoot === undefined) return [];
        try {
          const bytes = createCasByteStore(deps.connection, deps.sceneCasRoot).readObject(ref);
          const document = JSON.parse(
            new TextDecoder("utf-8").decode(bytes),
          ) as Partial<LibraryBindingDocument>;
          return document.schemaVersion === 1 && Array.isArray(document.groups)
            ? document.groups
            : [];
        } catch {
          return [];
        }
      })();

      const dependencies: LibraryDependencyRef[] = [];
      const seenDependencyRefs = new Set<string>();
      for (const group of bindingGroups) {
        for (const dependency of group.dependencyLock.dependencies) {
          if (seenDependencyRefs.has(dependency.ref)) continue;
          seenDependencyRefs.add(dependency.ref);
          dependencies.push(dependency);
        }
      }

      const baseProvenance = bindingGroups[0]?.provenance;
      const provenance: LibraryProvenance =
        baseProvenance !== undefined
          ? {
              ...baseProvenance,
              ...(request.runId !== undefined && baseProvenance.sourceRunId === undefined
                ? { sourceRunId: request.runId }
                : {}),
            }
          : {
              sourceUrl: `project://${request.projectId}/shot/${shot.id}`,
              upstreamRef: `shot:${shot.id}`,
              license: "own-work",
              attribution: `Saved from ${request.projectId}/${shot.id}`,
              ...(request.runId !== undefined ? { sourceRunId: request.runId } : {}),
            };
      const scope: LibraryScope =
        request.scope === "workspace"
          ? { kind: "workspace", workspaceId: "default" }
          : { kind: "project", projectId: request.projectId };
      const payload: LibraryPayloadV2 = {
        schemaVersion: 2,
        kind: "recipe",
        requires: deriveRecipeRequires(content.instances),
        dependencies,
        parameters: deriveRecipeParameterSlots(content.instances),
        content,
        provenance,
        declaredScope: scope,
        metadata: {
          sourceShotId: shot.id,
          durationInFrames: shot.time.durationInFrames,
          ...(request.runId !== undefined ? { sourceRunId: request.runId } : {}),
          bindingGroupCount: bindingGroups.length,
        },
      };
      const digest = computeLibraryPayloadDigest(payload);
      const safeId =
        request.id ??
        `recipe.${
          request.title
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, "-")
            .replace(/^-+|-+$/g, "") || "saved"
        }`;
      const existingPin = library
        .listInstallRecords()
        .find((record) => record.pin.id === safeId && record.pin.digest === digest);
      const pin: LibraryItemPin =
        existingPin !== undefined
          ? existingPin.pin
          : {
              id: safeId,
              version: allocateNextLibraryVersion(library, safeId, {
                projectId: request.projectId,
                workspaceId: "default",
              }),
              digest,
            };
      if (library.getPackage(pin) === null) {
        library.publishPackage({
          pin,
          kind: "recipe",
          title: request.title,
          description:
            request.description ??
            `Promoted multi-component recipe from shot ${shot.id} (${content.instances.length} instances).`,
          tags: request.tags ?? [
            content.instances[0]?.capabilityId ?? "recipe",
            "promoted-recipe",
            "multi-component",
          ],
          payload,
          proof: {
            candidateDigest: digest,
            passed: true,
            checks: ["manual-shot-recipe-promotion"],
            verifiedAt: new Date().toISOString(),
          },
        });
      }
      // A multi-component V2 recipe declares the exact component versions it was
      // built from. The host that materialized these invocations really has those
      // versions, so declare them here (an explicit host override still wins and
      // can therefore fail closed on a genuine mismatch).
      const requiredComponentVersions = payload.requires.componentVersions ?? {};
      const effectiveHostCompatibility = {
        adapters: deps.hostCompatibility?.adapters ?? DEFAULT_HOST_COMPATIBILITY.adapters,
        rigFamilies: deps.hostCompatibility?.rigFamilies ?? DEFAULT_HOST_COMPATIBILITY.rigFamilies,
        ...(deps.hostCompatibility?.adapterBuild !== undefined
          ? { adapterBuild: deps.hostCompatibility.adapterBuild }
          : {}),
        componentVersions: {
          ...requiredComponentVersions,
          ...(deps.hostCompatibility?.componentVersions ?? {}),
        },
        ...(deps.hostCompatibility?.features !== undefined
          ? { features: deps.hostCompatibility.features }
          : {}),
      };
      const installed = library.installPackage(pin, effectiveHostCompatibility, {
        projectId: request.projectId,
        workspaceId: "default",
      });
      if (request.runId !== undefined && deps.productionStore !== undefined) {
        deps.productionStore.updateReuseStatus({
          runId: request.runId,
          reuseStatus: "published",
        });
      }
      deps.onLibraryItemInstalled?.(installed);
      return {
        projectId: request.projectId,
        shotId: request.shotId,
        pin: formatLibraryPinKey(installed.pin),
        envelope: installed,
      };
    } catch (error) {
      if (error instanceof WorkbenchOperationError) throw error;
      throw new WorkbenchOperationError(
        "operation-failed",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  async function generateMedia(params: unknown) {
    const request = parseGenerateMediaRequest(params);
    requireWorkspaceProject(request.projectId, deps.projectId);
    if (!deps.sceneCasRoot) {
      throw new WorkbenchOperationError(
        "operation-failed",
        "CAS storage root is not configured on this runtime.",
      );
    }
    try {
      const generation = createGenerationService(
        deps.connection,
        deps.sceneCasRoot,
        request.projectId,
        undefined,
        undefined,
        deps.productionStore,
      );
      const jobId = `sw-${request.kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const model =
        request.kind === "image"
          ? "google-flow/imagen"
          : request.kind === "video"
            ? "google-flow/veo"
            : "google-flow-music/lyria";
      await generation.prepare(jobId, {
        kind: request.kind,
        model,
        prompt: request.prompt,
        license: request.license ?? "own-work",
        attribution:
          request.attribution ??
          (request.kind === "audio"
            ? "Google Flow Music via StudioWright"
            : "Google Flow via StudioWright"),
      });
      const result = await generation.generateWithStudioWright(jobId, {
        ...(request.model !== undefined ? { model: request.model } : {}),
        ...(request.aspect !== undefined ? { aspect: request.aspect } : {}),
        ...(request.size !== undefined ? { size: request.size } : {}),
        ...(request.resolution !== undefined ? { resolution: request.resolution } : {}),
        ...(request.durationSec !== undefined ? { durationSec: request.durationSec } : {}),
        ...(request.bpm !== undefined ? { bpm: request.bpm } : {}),
        ...(request.length !== undefined ? { length: request.length } : {}),
        ...(request.maxCredits !== undefined ? { maxCredits: request.maxCredits } : {}),
        ...(request.dryRun !== undefined ? { dryRun: request.dryRun } : {}),
        ...(deps.studioWrightRunner !== undefined ? { runner: deps.studioWrightRunner } : {}),
      });
      return {
        projectId: request.projectId,
        jobId,
        kind: request.kind,
        model,
        dryRun: result.dryRun,
        assetRef: result.dryRun ? null : result.assetRef,
        ...(result.credits !== undefined ? { credits: result.credits } : {}),
        command: result.command,
      };
    } catch (error) {
      if (error instanceof WorkbenchOperationError) throw error;
      throw new WorkbenchOperationError(
        "operation-failed",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  async function syncRemoteLibrary(params: unknown) {
    const request = parseSyncRemoteLibraryRequest(params);
    requireWorkspaceProject(request.projectId, deps.projectId);
    const library = requireAssetLibrary();
    const indexUrl = request.indexUrl ?? DEFAULT_REMOTE_LIBRARY_INDEX_URL;
    const fetchFn = deps.remoteFetch ?? globalThis.fetch;

    try {
      // S3/RA-10: one shared Core installer/synchronizer. It verifies the index
      // pin against the downloaded envelope, preserves publisher metadata, checks
      // the dependency closure, and never fabricates a visual proof.
      const result = await syncRemoteLibraryFromIndex({
        library,
        indexUrl,
        projectId: request.projectId,
        viewerScope: { projectId: request.projectId, workspaceId: "default" },
        fetch: fetchFn,
        hostCompatibility: deps.hostCompatibility ?? DEFAULT_HOST_COMPATIBILITY,
        ...(request.category !== undefined ? { category: request.category } : {}),
        ...(request.limit !== undefined ? { limit: request.limit } : {}),
        ...(deps.readCasObject !== undefined ? { readObject: deps.readCasObject } : {}),
        ...(deps.hasCasObject !== undefined ? { hasCasObject: deps.hasCasObject } : {}),
        ...(deps.onLibraryItemInstalled !== undefined
          ? { onInstalled: deps.onLibraryItemInstalled }
          : {}),
      });
      return {
        projectId: request.projectId,
        ...result,
      };
    } catch (error) {
      if (error instanceof WorkbenchOperationError) throw error;
      throw new WorkbenchOperationError(
        "operation-failed",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  return {
    handles(method: string): boolean {
      return ALL_WORKBENCH_METHOD_SET.includes(method);
    },

    async handle(method: string, params: unknown): Promise<unknown> {
      switch (method) {
        case WORKBENCH_OPERATION_METHODS.getProjection:
          return getProjection(params);
        case WORKBENCH_OPERATION_METHODS.switchRevision:
          return switchRevision(params);
        case WORKBENCH_OPERATION_METHODS.adjustParameter:
          return adjustParameter(params);
        case DIRECTOR_OPERATION_METHODS.listStylePacks:
          return listStylePacks(params);
        case DIRECTOR_OPERATION_METHODS.applyStylePack:
          return applyStylePack(params);
        case DIRECTOR_OPERATION_METHODS.importBrandAsset:
        case DIRECTOR_OPERATION_METHODS.importClipAsset:
          return importLocalAsset(
            deps.connection,
            deps.projectId,
            deps.sceneCasRoot,
            method,
            params,
          );
        case DIRECTOR_OPERATION_METHODS.previewShot:
          return previewShot(params);
        case DIRECTOR_OPERATION_METHODS.validateShot:
          return validateShot(params);
        case SCENE_STUDIO_OPERATION_METHODS.sceneGet:
          return sceneStudio.sceneGet(params);
        case SCENE_STUDIO_OPERATION_METHODS.sceneEdit:
          return sceneStudio.sceneEdit(params);
        case SCENE_STUDIO_OPERATION_METHODS.sceneUndo:
          return sceneStudio.sceneUndo(params);
        case SCENE_STUDIO_OPERATION_METHODS.sceneRedo:
          return sceneStudio.sceneRedo(params);
        case SCENE_STUDIO_OPERATION_METHODS.sceneFrame:
          return sceneStudio.sceneFrame(params);
        case ASSET_LIBRARY_OPERATION_METHODS.listLibrary:
          return listLibrary(params);
        case ASSET_LIBRARY_OPERATION_METHODS.installLibraryItem:
          return installLibraryItem(params);
        case ASSET_LIBRARY_OPERATION_METHODS.applyLibraryItem:
          return applyLibraryItem(params);
        case ASSET_LIBRARY_OPERATION_METHODS.saveLibraryRecipe:
          return saveLibraryRecipe(params);
        case ASSET_LIBRARY_OPERATION_METHODS.generateMedia:
          return generateMedia(params);
        case ASSET_LIBRARY_OPERATION_METHODS.syncRemoteLibrary:
          return syncRemoteLibrary(params);
        default:
          throw new WorkbenchOperationError(
            "invalid-request",
            `unknown Workbench operation ${JSON.stringify(method)}`,
          );
      }
    },
  };
}
