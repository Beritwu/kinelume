// N05-03 Deterministic Renderer Selection — provenance edge write (node §6.5).
//
// Records the renderer selection as an N02-05 environment edge so a later audit
// can answer "why was this renderer chosen?" (AI-12). The edge encodes the
// *actually selected* renderer in `fromNodeId` (a `renderer_toolchain` node) and
// its version in `rendererVersion`, plus the toolchain version — exactly the
// fields N02-05 requires for an environment edge.
//
// This module only calls the frozen N02-05 `recordEdge` write boundary; it does
// not define or widen the provenance data model (node §8).

import {
  recordEdge,
  type ProjectStoreConnection,
  type ProvenanceEdge,
  type ProvenanceEdgeInput,
} from "@motion/project-store";

import type { RendererSelection } from "./contract.js";
import type { CompositionSelection } from "./contract.js";

/** Endpoint and revision binding needed to persist a selection edge. */
export interface RendererSelectionProvenanceEndpoints {
  /** Project revision the selection is recorded against (must exist; FK). */
  readonly revisionId: string;
  /** Opaque render-job id the selection feeds (owned by N05, no table yet). */
  readonly renderJobId: string;
  /** Toolchain version string (Node / Chromium / FFmpeg). */
  readonly toolchainVersion: string;
  /** Overridable for deterministic tests; defaults to now (ISO-8601). */
  readonly recordedAt?: string;
}

/**
 * Map a selection to an N02-05 environment-edge input.
 *
 * The `renderer_toolchain` endpoint id is the actual selected renderer id, so a
 * fallback downgrade is visible directly in the edge graph.
 *
 * @throws {Error} when the selection has no provenance (no-match selection).
 */
export function toRendererSelectionEdgeInput(
  selection: RendererSelection,
  endpoints: RendererSelectionProvenanceEndpoints,
): ProvenanceEdgeInput {
  const provenance = selection.selectionProvenance;
  if (provenance === null) {
    throw new Error(
      "Cannot record provenance for a selection without a selected renderer (no-match).",
    );
  }
  return {
    edgeKind: "environment",
    fromNodeKind: "renderer_toolchain",
    fromNodeId: provenance.selectedRendererId,
    toNodeKind: "render_job",
    toNodeId: endpoints.renderJobId,
    revisionId: endpoints.revisionId,
    rendererVersion: provenance.selectedRendererVersion,
    toolchainVersion: endpoints.toolchainVersion,
    ...(endpoints.recordedAt !== undefined ? { recordedAt: endpoints.recordedAt } : {}),
  };
}

/**
 * Persist a selection's provenance as an N02-05 environment edge.
 *
 * @returns the persisted {@link ProvenanceEdge} (with its id).
 */
export function recordRendererSelectionProvenance(
  connection: ProjectStoreConnection,
  selection: RendererSelection,
  endpoints: RendererSelectionProvenanceEndpoints,
): ProvenanceEdge {
  return recordEdge(connection, toRendererSelectionEdgeInput(selection, endpoints));
}

/**
 * Map a redefined AI-09 composition selection to an N02-05 environment-edge
 * input (ACR-FACTORY-C-HOST-001 §6 item 2: "the selection result still enters
 * CAS/provenance").
 *
 * The edge encodes the selected component/producer/pack in `fromNodeId`
 * (`<kind>:<id>`) and its version in `rendererVersion`, plus the toolchain
 * version — the same shape N02-05 requires for an environment edge, so the
 * redefinition reuses the existing provenance mechanism rather than widening it.
 *
 * @throws {Error} when the selection has no provenance (no-match selection).
 */
export function toCompositionSelectionEdgeInput(
  selection: CompositionSelection,
  endpoints: RendererSelectionProvenanceEndpoints,
): ProvenanceEdgeInput {
  const provenance = selection.selectionProvenance;
  if (provenance === null) {
    throw new Error(
      "Cannot record provenance for a composition selection without a target (no-match).",
    );
  }
  return {
    edgeKind: "environment",
    fromNodeKind: "renderer_toolchain",
    fromNodeId: `${provenance.targetKind}:${provenance.targetId}`,
    toNodeKind: "render_job",
    toNodeId: endpoints.renderJobId,
    revisionId: endpoints.revisionId,
    rendererVersion: provenance.targetVersion,
    toolchainVersion: endpoints.toolchainVersion,
    ...(endpoints.recordedAt !== undefined ? { recordedAt: endpoints.recordedAt } : {}),
  };
}

/**
 * Persist a redefined AI-09 composition selection's provenance as an N02-05
 * environment edge.
 *
 * @returns the persisted {@link ProvenanceEdge} (with its id).
 */
export function recordCompositionSelectionProvenance(
  connection: ProjectStoreConnection,
  selection: CompositionSelection,
  endpoints: RendererSelectionProvenanceEndpoints,
): ProvenanceEdge {
  return recordEdge(connection, toCompositionSelectionEdgeInput(selection, endpoints));
}
