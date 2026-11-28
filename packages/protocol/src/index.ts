// @motion/protocol — public TypeScript aggregate for the B' boundary-contract IR.
//
// The single source of truth is the JSON Schema set under ../schema/*.schema.json.
// N02-01 fills those 8 files verbatim from
// docs/research/motion-mcp-arch-review/04-motion-ir-evaluation.md §5 and re-exports
// each schema object here as a typed handle so downstream packages (@motion/core,
// @motion/project-store, @motion/verifier) can validate against the same contract
// without deep-importing package internals. Generated TypeScript value/validator
// types remain a build output under ./generated/ (see README.md).
//
// This package declares no dependency on @motion/core or any renderer package
// (docs/construction/ARCHITECTURE.md §9).
import projectSchema from "../schema/project.schema.json" with { type: "json" };
import assetSchema from "../schema/asset.schema.json" with { type: "json" };
import shotSchema from "../schema/shot.schema.json" with { type: "json" };
import rendererBindingSchema from "../schema/renderer-binding.schema.json" with { type: "json" };
import capabilityInvocationSchema from "../schema/capability-invocation.schema.json" with { type: "json" };
import easingSchema from "../schema/easing.schema.json" with { type: "json" };
import acceptanceRefSchema from "../schema/acceptance-ref.schema.json" with { type: "json" };
import escapeHatchSchema from "../schema/escape-hatch.schema.json" with { type: "json" };

export const ProjectSchema = projectSchema;
export const AssetSchema = assetSchema;
export const ShotSchema = shotSchema;
export const RendererBindingSchema = rendererBindingSchema;
export const CapabilityInvocationSchema = capabilityInvocationSchema;
export const EasingSchema = easingSchema;
export const AcceptanceRefSchema = acceptanceRefSchema;
export const EscapeHatchSchema = escapeHatchSchema;

export type Project = typeof projectSchema;
export type Asset = typeof assetSchema;
export type Shot = typeof shotSchema;
export type RendererBinding = typeof rendererBindingSchema;
export type CapabilityInvocation = typeof capabilityInvocationSchema;
export type Easing = typeof easingSchema;
export type AcceptanceRef = typeof acceptanceRefSchema;
export type EscapeHatch = typeof escapeHatchSchema;
