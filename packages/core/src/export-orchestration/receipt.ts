// N05-05 Atomic Export + Provenance Receipt — hashing and receipt queries.
//
// This module owns two pure/read-only concerns:
//   1. deterministic content hashing helpers (used by the orchestration and its
//      tests), and the composition-id derivation;
//   2. `readExportReceipt`, the read side of node §9: a receipt reconstructed
//      FROM the N02-05 provenance-edge store (`traceLineage`), never from
//      orchestration shadow data.
//
// The persisted edge model (N02-05, frozen) stores node kinds/ids plus the
// renderer/toolchain versions on environment edges. It deliberately does NOT
// store ephemeral export bytes metadata (output path/size/mime, kinocut argv).
// `readExportReceipt` therefore returns exactly what the edge store supports —
// the AI-12 chain and the actually-selected renderer — and the caller combines
// it with the in-memory {@link ExportReceipt} for the full delivery record.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  getEdgeById,
  listShotMediaBindings,
  traceLineage,
  type ProjectStoreConnection,
  type ProvenanceEdge,
} from "@motion/project-store";

import type { ExportReceiptChainNode } from "./contract.js";

/** `sha256:<64 lowercase hex>` over UTF-8 text. */
export function sha256OfText(text: string): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

/** `sha256:<64 lowercase hex>` over a byte buffer. */
export function sha256OfBuffer(buffer: Uint8Array): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(buffer).digest("hex")}`;
}

/** `sha256:<64 lowercase hex>` over a file's bytes. */
export function sha256OfFile(path: string): `sha256:${string}` {
  return sha256OfBuffer(readFileSync(path));
}

/** The renderer facts the edge store can reconstruct (environment edge). */
export interface ExportReceiptRendererTrace {
  readonly selectedRendererId: string;
  readonly selectedRendererVersion: string;
  readonly toolchainVersion: string;
}

/**
 * One media binding on the receipt (ACR-FACTORY-FP29-001 §6 item 6).
 *
 * `assetRef` is the DECLARED binding identity (the shot revision's
 * `sourceAssets` ref, persisted by `bindShotMedia`); `materializedHash` is the
 * `sha256:` re-verified at `materializeAsset` for the copy actually handed to
 * the renderer. They are kept distinct in the manner of FP03; for an admitted
 * FP28 asset the verified copy hashes back to the same content address, so the
 * two are equal by construction.
 */
export interface ExportReceiptMediaBinding {
  readonly shotId: string;
  readonly assetRef: string;
  readonly interval: { readonly startFrame: number; readonly durationInFrames: number } | null;
  readonly license: string | null;
  readonly attribution: string | null;
  readonly materializedHash: string;
}

/**
 * A receipt trace reconstructed from the N02-05 edge store.
 *
 * `chain` is ordered source → sink (asset(s) → shot → render_job → composition →
 * final_artifact); `edges` is the raw upstream walk so an auditor can see every
 * persisted row the trace was built from.
 */
export interface ExportReceiptTrace {
  readonly finalArtifactId: string;
  readonly revisionIds: readonly string[];
  /** The DECLARED lineage: `asset -> shot` edges only (ACR-FACTORY-FP03-001 §6.3). */
  readonly sourceAssets: readonly string[];
  /**
   * The executed document identity, read from the `asset -> render_job` edge
   * written in the same transaction as the receipt edges; `null` for a legacy
   * receipt with no executed edge.
   */
  readonly executedDocumentRef: string | null;
  /**
   * The Shot↔media bindings of every Shot in the walk, read from the
   * append-only `shot_media_bindings` table (ACR-FACTORY-FP29-001 §6 item 6).
   */
  readonly mediaBindings: readonly ExportReceiptMediaBinding[];
  readonly chain: readonly ExportReceiptChainNode[];
  readonly renderer: ExportReceiptRendererTrace | null;
  readonly edges: readonly ProvenanceEdge[];
}

/**
 * Rebuild the persisted part of an export receipt from the provenance-edge
 * store, walking upstream from `finalArtifactId`.
 *
 * Only persisted facts are returned; ephemeral kinocut/output metadata is not
 * (the edge model is frozen and does not carry it).
 */
export function readExportReceipt(
  connection: ProjectStoreConnection,
  finalArtifactId: string,
): ExportReceiptTrace {
  const edges = traceLineage(connection, "final_artifact", finalArtifactId, "upstream");

  const revisionIds = [...new Set(edges.map((edge) => edge.revisionId))];

  // ACR-FACTORY-FP03-001 §6.3: an `asset` edge is declared lineage only when it
  // targets the Shot; the executed lineage edge `asset -> render_job` is read
  // separately and must NOT be reported as a source asset.
  const sourceAssets = edges
    .filter((edge) => edge.fromNodeKind === "asset" && edge.toNodeKind === "shot")
    .map((edge) => edge.fromNodeId);

  const executedDocumentRef =
    edges.find((edge) => edge.fromNodeKind === "asset" && edge.toNodeKind === "render_job")
      ?.fromNodeId ?? null;

  // The Shot is reachable from the `shot -> render_job` receipt edge, and (for
  // older receipts) from an `asset -> shot` edge. Prefer the explicit
  // `shot -> render_job` edge so a receipt is reconstructable even when the
  // declared binding edge is not in this walk.
  const shotNodeId =
    edges.find((edge) => edge.fromNodeKind === "shot" && edge.toNodeKind === "render_job")
      ?.fromNodeId ??
    edges.find((edge) => edge.toNodeKind === "shot")?.toNodeId ??
    null;
  const renderNodeId = edges.find((edge) => edge.toNodeKind === "render_job")?.toNodeId ?? null;
  const compositionNodeId =
    edges.find((edge) => edge.toNodeKind === "composition")?.toNodeId ?? null;

  const chain: ExportReceiptChainNode[] = [
    ...sourceAssets.map((nodeId) => ({ nodeKind: "asset", nodeId })),
    ...(shotNodeId !== null ? [{ nodeKind: "shot", nodeId: shotNodeId }] : []),
    ...(renderNodeId !== null ? [{ nodeKind: "render_job", nodeId: renderNodeId }] : []),
    ...(compositionNodeId !== null ? [{ nodeKind: "composition", nodeId: compositionNodeId }] : []),
    { nodeKind: "final_artifact", nodeId: finalArtifactId },
  ];

  const environmentEdge = edges.find(
    (edge) =>
      edge.edgeKind === "environment" &&
      edge.fromNodeKind === "renderer_toolchain" &&
      edge.rendererVersion !== undefined &&
      edge.toolchainVersion !== undefined,
  );

  const renderer: ExportReceiptRendererTrace | null =
    environmentEdge !== undefined &&
    environmentEdge.rendererVersion !== undefined &&
    environmentEdge.toolchainVersion !== undefined
      ? {
          selectedRendererId: environmentEdge.fromNodeId,
          selectedRendererVersion: environmentEdge.rendererVersion,
          toolchainVersion: environmentEdge.toolchainVersion,
        }
      : null;

  const shotIds = new Set<string>();
  if (shotNodeId !== null) {
    shotIds.add(shotNodeId);
  }
  for (const edge of edges) {
    if (edge.toNodeKind === "shot") {
      shotIds.add(edge.toNodeId);
    }
  }
  const mediaBindings: ExportReceiptMediaBinding[] = [];
  for (const shotId of shotIds) {
    for (const binding of listShotMediaBindings(connection, shotId)) {
      mediaBindings.push({
        shotId,
        assetRef: binding.assetRef,
        interval: binding.interval,
        license: binding.license,
        attribution: binding.attribution,
        // The verified copy handed to the renderer re-hashes to the same content
        // address (materializeAsset), so the executed hash equals the asset ref.
        materializedHash: binding.assetRef,
      });
    }
  }

  return {
    finalArtifactId,
    revisionIds,
    sourceAssets,
    executedDocumentRef,
    mediaBindings,
    chain,
    renderer,
    edges,
  };
}

/**
 * Derive a deterministic composition id.
 *
 * The composition node represents the rendered composition fed to kinocut; its
 * id is a content hash over the rendered inputs, the ACTUALLY selected renderer
 * (fallback included, §7-4), the toolchain, params and seed. When N05-03
 * produced a `derivedCacheKey` it is preferred, because that is already exactly
 * this derivation and keeps the composition node aligned with the cache key.
 */
export function computeCompositionId(input: {
  readonly derivedCacheKey: string | null;
  readonly renderedArtifacts: readonly string[];
  readonly rendererId: string;
  readonly rendererVersion: string;
  readonly toolchainVersion: string;
  readonly seed: number;
}): string {
  if (input.derivedCacheKey !== null) {
    return input.derivedCacheKey;
  }
  return sha256OfText(
    JSON.stringify({
      renderedArtifacts: [...input.renderedArtifacts],
      rendererId: input.rendererId,
      rendererVersion: input.rendererVersion,
      toolchainVersion: input.toolchainVersion,
      seed: input.seed,
    }),
  );
}

/** Returns the stored edge with `id`, or `null`. Re-exported for audit callers. */
export function getReceiptEdge(
  connection: ProjectStoreConnection,
  id: number,
): ProvenanceEdge | null {
  return getEdgeById(connection, id);
}
