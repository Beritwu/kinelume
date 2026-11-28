// ACR-HOST-COMPOSITE-001 — build the FP36 Capability Pack manifest for the
// Mainline B `vcg.*` operator pack, so the composition root installs it through
// the FP36 pack host into the FP35 ToolHost registry alongside FP37 `content.*`.
//
// Adds no model-visible tool (`tools: []`, AI-04), no producer, and no schema.
import {
  computeMemberContentHash,
  computePackContentHash,
  type CapabilityPackManifest,
  type PackCheckRef,
  type PackComponentMember,
} from "@motion/core/pack-manifest";
import {
  VCG_COMPONENT_PACK,
  VCG_COMPONENT_PARAMETERS,
  VCG_COMPONENT_VERSION,
  type ContentComponentParameter,
  type VcgComponentId,
} from "@motion/core/frame-component";
import type { ToolHostInputField, ToolHostInputFieldType } from "@motion/core/toolhost";
import { sha256Prefixed } from "@motion/project-store";

/** Proving check referenced by the Mainline B VCG operator pack. */
export const VCG_COMPONENT_PACK_CHECK_ID = "mainline-b.vcg-components.frame-purity";
export const VCG_COMPONENT_PACK_CHECK_REF =
  "packages/renderer-native/src/host-style-packs.integration.test.ts";

const VCG_MAX_PARAMS_BYTES = 8 * 1024 * 1024;
const VCG_MAX_WALL_CLOCK_MS = 30_000;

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

function componentMember(id: VcgComponentId): PackComponentMember {
  const base = {
    kind: "component" as const,
    id,
    version: VCG_COMPONENT_VERSION,
    implementationStatus: "wired" as const,
    checks: [VCG_COMPONENT_PACK_CHECK_ID],
    hostBinding: id,
    inputSchema: { fields: VCG_COMPONENT_PARAMETERS[id].map(toInputField) },
    caps: {
      maxBytes: VCG_MAX_PARAMS_BYTES,
      maxWallClockMs: VCG_MAX_WALL_CLOCK_MS,
      capabilities: [id],
    },
    effectClass: "frame-pure" as const,
    deterministic: true,
  };
  return { ...base, contentHash: computeMemberContentHash(base) };
}

/**
 * Build the FP36 manifest for the Mainline B `vcg.*` operator pack.
 */
export function buildVcgComponentPackManifest(): CapabilityPackManifest {
  const components = VCG_COMPONENT_PACK.components.map((entry) => componentMember(entry.id));
  const check: PackCheckRef = {
    id: VCG_COMPONENT_PACK_CHECK_ID,
    ref: VCG_COMPONENT_PACK_CHECK_REF,
    contentHash: sha256Prefixed(VCG_COMPONENT_PACK_CHECK_REF),
  };
  const withoutHash = {
    schemaVersion: "0.1",
    packId: VCG_COMPONENT_PACK.packId,
    version: VCG_COMPONENT_PACK.version,
    root: "vcg-component-pack-v1",
    licence: {
      name: "VM-FACTORY-001 product-owned VCG operators",
      attribution: "Product-owned (Mainline B VCG operator pack v1); no third-party assets.",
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
