// FP48-production-component-wiring — build the FP36 Capability Pack manifest for
// the FP37 content-component pack, so the composition root can install it
// through the FP36 pack host into the FP35 ToolHost registry
// (ACR-FACTORY-FP48-001 §6 item 5).
//
// `CONTENT_COMPONENT_PACK` (packages/core/src/frame-component/content-components.ts)
// is the plain FP37 data a pack consumes; this module is the app-side assembly
// glue that turns it into a validated `CapabilityPackManifest`. It adds no tool
// (the manifest `tools` list stays empty, AI-04), no producer and no schema.
import {
  computeMemberContentHash,
  computePackContentHash,
  type CapabilityPackManifest,
  type PackCheckRef,
  type PackComponentMember,
} from "@motion/core/pack-manifest";
import {
  CONTENT_COMPONENT_PACK,
  CONTENT_COMPONENT_PARAMETERS,
  CONTENT_COMPONENT_VERSION,
  type ContentComponentId,
  type ContentComponentParameter,
} from "@motion/core/frame-component";
import type { ToolHostInputField, ToolHostInputFieldType } from "@motion/core/toolhost";
import { sha256Prefixed } from "@motion/project-store";

/** The single FP48 proving check this pack references. */
export const CONTENT_COMPONENT_PACK_CHECK_ID = "fp48.production.content-components.frame-purity";
export const CONTENT_COMPONENT_PACK_CHECK_REF =
  "apps/mcp-server/test/integration/fp48-production-components.real.test.ts";

/** The per-layer serialized-params ceiling the pack advertises (matches the facade). */
const CONTENT_MAX_PARAMS_BYTES = 8 * 1024 * 1024;
const CONTENT_MAX_WALL_CLOCK_MS = 30_000;

/** Map an FP37 parameter domain entry onto a ToolHost input field. */
function toInputField(parameter: ContentComponentParameter): ToolHostInputField {
  const type: ToolHostInputFieldType =
    parameter.kind === "enum"
      ? "enum"
      : parameter.kind === "cas-address"
        ? "cas-ref"
        : parameter.kind === "number"
          ? "number"
          : parameter.kind === "boolean"
            ? "boolean"
            : "string";
  return {
    name: parameter.name,
    type,
    ...(parameter.optional === true ? {} : { required: true }),
    ...(parameter.kind === "enum" && parameter.enumValues !== undefined
      ? { enumValues: parameter.enumValues }
      : {}),
  };
}

/** One FP37 content component as a pack component member. */
function componentMember(id: ContentComponentId): PackComponentMember {
  const base = {
    kind: "component" as const,
    id,
    version: CONTENT_COMPONENT_VERSION,
    implementationStatus: "wired" as const,
    checks: [CONTENT_COMPONENT_PACK_CHECK_ID],
    hostBinding: id,
    inputSchema: { fields: CONTENT_COMPONENT_PARAMETERS[id].map(toInputField) },
    caps: {
      maxBytes: CONTENT_MAX_PARAMS_BYTES,
      maxWallClockMs: CONTENT_MAX_WALL_CLOCK_MS,
      capabilities: [id],
    },
    effectClass: "frame-pure" as const,
    deterministic: true,
  };
  return { ...base, contentHash: computeMemberContentHash(base) };
}

/**
 * Build the FP36 manifest for the FP37 content-component pack. Deterministic:
 * the same inputs yield byte-identical content hashes.
 */
export function buildContentComponentPackManifest(): CapabilityPackManifest {
  const components = CONTENT_COMPONENT_PACK.components.map((entry) =>
    componentMember(entry.id),
  );
  const check: PackCheckRef = {
    id: CONTENT_COMPONENT_PACK_CHECK_ID,
    ref: CONTENT_COMPONENT_PACK_CHECK_REF,
    contentHash: sha256Prefixed(CONTENT_COMPONENT_PACK_CHECK_REF),
  };
  const withoutHash = {
    schemaVersion: "0.1",
    packId: CONTENT_COMPONENT_PACK.packId,
    version: CONTENT_COMPONENT_PACK.version,
    root: "content-component-pack-v1",
    licence: {
      name: "VM-FACTORY-001 product-owned content components",
      attribution: "Product-owned (FP37 content component pack v1); no third-party assets.",
    },
    tools: [] as const,
    components,
    producers: [] as const,
    knowledge: [] as const,
    assets: [] as const,
    checks: [check],
  };
  return { ...withoutHash, contentHash: computePackContentHash(withoutHash) };
}
