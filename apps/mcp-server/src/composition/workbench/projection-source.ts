// FP18-mcp-app-workbench-ui + ACR-MCP-APP-A4 — the Core projection read seam.
import {
  listBuiltinStylePacks,
  readCommittedProject,
  resolveStylePackStatus,
  type StylePackManifest,
} from "@motion/core";
import {
  getProjectHead,
  listBrandAssets,
  listBrandKits,
  listEvidenceEntries,
  listRevisionHistory,
} from "@motion/project-store";
import { isUnknownLicense } from "@motion/verifier";
import type {
  WorkbenchEvidenceProjection,
  WorkbenchFindingProjection,
  WorkbenchProjection,
  WorkbenchRevisionSummary,
  WorkbenchShotProjection,
  WorkbenchStylePackProjection,
} from "@motion/mcp-app";

import type { CoreWorkbenchSourceDeps, WorkbenchProjectionSource } from "./contract.js";

function shotLabel(shotId: string): string {
  const separator = shotId.lastIndexOf(":");
  return separator === -1 ? shotId : shotId.slice(separator + 1);
}

/** Project pure-data Style Pack manifests into truth-free View summaries. */
export function projectStylePacks(
  catalog: readonly StylePackManifest[],
): readonly WorkbenchStylePackProjection[] {
  return catalog.map((pack) => ({
    id: pack.id,
    version: pack.version,
    title: pack.title,
    summary: pack.summary,
    tier: pack.tier,
    tags: [...pack.tags],
    palette: { ...pack.palette },
    recommendedCapabilities: [...pack.recommendedCapabilities],
    controls: pack.controls.map((c) => ({
      id: c.id,
      label: c.label,
      kind: c.kind,
      capabilityId: c.capabilityId,
      paramName: c.paramName,
      defaultValue: c.defaultValue,
      ...(c.min !== undefined ? { min: c.min } : {}),
      ...(c.max !== undefined ? { max: c.max } : {}),
      ...(c.step !== undefined ? { step: c.step } : {}),
      ...(c.options !== undefined ? { options: [...c.options] } : {}),
    })),
    previewFrames: [...pack.previewFrames],
  }));
}

/**
 * Build the production projection source over the runtime's read-only Core handles.
 */
export function createCoreWorkbenchSource(
  deps: CoreWorkbenchSourceDeps,
): WorkbenchProjectionSource {
  return {
    async read(projectId: string): Promise<WorkbenchProjection> {
      const head = getProjectHead(deps.connection, projectId);
      const headRevisionId = head === null ? "" : head.revisionId;
      const historyRows = listRevisionHistory(deps.connection, projectId);
      const revisionCount = historyRows.length;
      const catalog = deps.stylePackCatalog ?? listBuiltinStylePacks();
      const shotPacks = deps.shotStylePacks?.();

      const shots =
        readCommittedProject(deps.connection, projectId)?.shots ??
        (await deps.commandApi.listShots({ projectId }));
      const shotProjections: readonly WorkbenchShotProjection[] = shots.map((shot) => {
        const packId = shot.styleBinding?.packId ?? shotPacks?.get(shot.id) ?? null;
        const packStatus = packId !== null ? resolveStylePackStatus(packId, catalog).status : null;
        return {
          id: shot.id,
          label: shotLabel(shot.id),
          order: shot.order,
          startFrame: shot.time.startFrame,
          durationFrames: shot.time.durationInFrames,
          rendererId: shot.renderer.rendererId,
          capabilityCount: shot.capability?.length ?? 0,
          capabilities: (shot.capability ?? []).map((inv) => ({
            capabilityId: inv.capabilityId,
            version: inv.version,
            params: { ...inv.params },
          })),
          ...(packId !== null ? { stylePackId: packId, stylePackStatus: packStatus } : {}),
        };
      });

      const evidence: readonly WorkbenchEvidenceProjection[] = listEvidenceEntries(
        deps.connection,
        projectId,
        100,
      ).map((entry) => ({
        ref: entry.ref,
        kind: entry.kind,
        referenceEligible: entry.referenceEligible,
        revisionId: entry.binding.revisionId,
        shotId: entry.binding.shotId ?? null,
        frameIndex: entry.binding.frameIndex,
        createdAt: entry.createdAt,
      }));

      const findings: readonly WorkbenchFindingProjection[] = deps.registry.list().map((check) => ({
        id: check.id,
        layerTag: check["layer-tag"],
        measurement: check.measurement,
        gate: check.gate,
        confidence: check.confidence,
        evidenceRef: check["evidence-ref"].note ?? check["evidence-ref"].casRef,
      }));

      const revisionHistory: readonly WorkbenchRevisionSummary[] = historyRows.map((row) => ({
        revisionId: row.revisionId,
        parentRevisionId: row.parentRevisionId,
        createdAt: row.createdAt,
      }));

      const preview = deps.latestPreview?.();

      return {
        revision: headRevisionId,
        status: {
          projectId,
          headRevisionId,
          revisionCount,
          shotCount: shots.length,
          toolCount: deps.toolCount(),
          adapterCount: deps.adapterCount(),
          previewAvailable: deps.previewAvailable(),
        },
        shots: shotProjections,
        evidence,
        findings,
        stylePacks: projectStylePacks(catalog),
        brandKits: listBrandKits(deps.connection, projectId).map(({ id, definition }) => ({
          id,
          name: definition.name,
        })),
        brandAssets: listBrandAssets(deps.connection, projectId)
          .filter(
            (a) =>
              !isUnknownLicense(a.license) &&
              a.mediaType !== null &&
              /^(?:image\/(?:png|jpeg|webp|gif)|font\/(?:woff2?|otf|ttf))$/.test(a.mediaType),
          )
          .map((a) => ({
            id: a.id,
            label:
              typeof a.meta?.["displayName"] === "string"
                ? a.meta["displayName"]
                : (a.source?.ref ?? a.id),
            role: a.kind === "font" ? "font" : "logo",
          })),
        revisionHistory,
        ...(preview !== undefined ? { preview } : {}),
      };
    },
  };
}
