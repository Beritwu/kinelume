// VM-REQ-RUNTIME-ASSET-SEPARATION-001 (S1) — the unified, read-only component
// descriptor. A single derived fact source for every component registered inside
// the single Remotion host: the six `content.*` classes, the fourteen `vcg.*`
// operators and the low-level frame primitives (`canvas`/`p5`/`svg`/`gsap` and
// the `three.*` pack).
//
// Why this module exists (README A02, IMPLEMENTATION §3.1):
//   * parameter validation, the registry, UI controls, model explanations and
//     installation compatibility must consume ONE description instead of
//     re-deriving facts at each call site;
//   * a descriptor carries no executable source and no path/network reference
//     (I-1/I-2). It is pure data: what the component is, which version, which
//     parameters and resource roles it declares, and what determinism/feature
//     constraints it imposes;
//   * the set is derived from the REAL registered id/parameter tables
//     (`CONTENT_COMPONENT_*`, `VCG_COMPONENT_*`, `REGISTERED_COMPONENT_IDS`,
//     `THREE_COMPONENT_IDS`), so it cannot drift into a second registry.
//
// `PackHost` keeps its current role: it validates declarations and activates
// already-registered implementations. `pack-manifest/validation.ts` consults
// `getComponentDescriptor` for `hostBinding`, so a pack can only name a
// component this descriptor source knows.

import {
  CONTENT_COMPONENT_IDS,
  CONTENT_COMPONENT_PARAMETERS,
  CONTENT_COMPONENT_VERSION,
  CONTENT_MAX_DIMENSION,
  type ContentComponentId,
  type ContentComponentParameter,
} from "./content-components.js";
import {
  REGISTERED_COMPONENT_IDS,
  REGISTERED_COMPONENT_VERSION,
  THREE_COMPONENT_IDS,
  THREE_COMPONENT_VERSION,
} from "./component-registry.js";
import {
  VCG_COMPONENT_IDS,
  VCG_COMPONENT_PARAMETERS,
  VCG_COMPONENT_VERSION,
  type VcgComponentId,
} from "./vcg-components.js";

/** The build identity stamped on every descriptor produced by this module. */
export const COMPONENT_RUNTIME_BUILD = "motion-core@1";

/**
 * The minimum adapter build a component requires. Compatibility is evaluated by
 * `packages/core/src/library/compatibility.ts` with a real numeric/semver
 * comparison, never by string equality.
 */
export const COMPONENT_MIN_ADAPTER_BUILD = "1.0.0";

/** The kind of implementation a descriptor describes. */
export type ComponentDescriptorKind = "content" | "vcg" | "primitive" | "effect";

/**
 * A resource role a component consumes. `required` means a render cannot be
 * ready without the resource; `parameter` names the schema parameter that
 * carries the reference (a `sha256:` CAS address).
 */
export type ComponentResourceRole = "font" | "image" | "audio" | "scene" | "model";

export interface ComponentResourceRoleSpec {
  readonly role: ComponentResourceRole;
  readonly required: boolean;
  /** The parameter name carrying the resource reference. */
  readonly parameter: string;
}

/** The deterministic-evaluation constraints of a descriptor. */
export interface ComponentDeterminism {
  /** The only permitted clock source: the integer frame index. */
  readonly clockSource: "frame";
  /** True when reproducing the frame requires the render seed. */
  readonly requiresSeed: boolean;
  /** Components are always pure functions of (frame, seed, params). */
  readonly pureFrameEvaluation: true;
}

/** One declared parameter of a component (aligned with the real schema shape). */
export interface ComponentParameterSchema {
  readonly name: string;
  /** The FP08 scalar domain kind (never a code/script/expression kind). */
  readonly type: ContentComponentParameter["kind"];
  readonly required: boolean;
  readonly enumValues?: readonly string[];
  readonly defaultValue?: number | string | boolean;
  readonly min?: number;
  readonly max?: number;
  readonly maxLength?: number;
}

/**
 * The read-only description of one registered component.
 *
 * This is the shared fact source used by asset validation, installation
 * compatibility, UI controls and model-facing explanations. It deliberately
 * carries no source string: executable code never travels through asset data.
 */
export interface ComponentDescriptor {
  readonly capabilityId: string;
  readonly componentVersion: string;
  readonly kind: ComponentDescriptorKind;
  readonly parameterSchema: readonly ComponentParameterSchema[];
  /** The declared defaults of `parameterSchema` (partial: required slots have none). */
  readonly defaultParams: Readonly<Record<string, unknown>>;
  readonly resourceRoles: readonly ComponentResourceRoleSpec[];
  readonly determinism: ComponentDeterminism;
  /** Library asset schema versions this component can be referenced from. */
  readonly supportedAssetFormats: readonly string[];
  /** Explicit feature flags (e.g. `vector-scene-v1`, `character-rig-v1`). */
  readonly supportedFeatures: readonly string[];
  /** The controlled runtime build that implements this component. */
  readonly runtimeBuild: string;
  /** The minimum adapter build required to materialize this component. */
  readonly minAdapterBuild: string;
}

/**
 * Components whose rendered pixels depend on the render seed. Derived from the
 * renderer wiring: these operators pass `context.seed` into their deterministic
 * noise/dither evaluation. `vcg.character.rig` consumes its own seeded `seed`
 * parameter. Everything else is a pure function of (frame, params).
 */
const SEED_DEPENDENT_COMPONENT_IDS: ReadonlySet<string> = new Set([
  "vcg.character.rig",
  "vcg.material.glass",
  "vcg.material.liquid-sdf",
  "vcg.material.pbr-surface",
  "vcg.paper.illustrated",
  "vcg.particle.analytic2d",
  "vcg.post.cinematic-chain",
  "vcg.sdf.field2d",
  "vcg.water.surface",
  "vcg.art.cel-anime",
  "vcg.art.art-deco",
  "vcg.art.ukiyo-e",
]);

function optional<T>(value: T | undefined, apply: (value: T) => void): void {
  if (value !== undefined) apply(value);
}

function normalizeParameter(parameter: ContentComponentParameter): ComponentParameterSchema {
  const base = {
    name: parameter.name,
    type: parameter.kind,
    required: parameter.optional !== true,
    ...(parameter.enumValues !== undefined
      ? { enumValues: Object.freeze([...parameter.enumValues]) }
      : {}),
    ...(parameter.default !== undefined ? { defaultValue: parameter.default } : {}),
    ...(parameter.minimum !== undefined ? { min: parameter.minimum } : {}),
    ...(parameter.maximum !== undefined ? { max: parameter.maximum } : {}),
    ...(parameter.maxLength !== undefined ? { maxLength: parameter.maxLength } : {}),
  };
  return Object.freeze(base);
}

function defaultParamsOf(
  schema: readonly ContentComponentParameter[],
): Readonly<Record<string, unknown>> {
  const defaults: Record<string, unknown> = {};
  for (const parameter of schema) {
    optional(parameter.default, (value) => {
      defaults[parameter.name] = value;
    });
  }
  return Object.freeze(defaults);
}

function resourceRoleOf(parameterName: string, capabilityId: string): ComponentResourceRole {
  const name = parameterName.toLowerCase();
  if (name.includes("font")) return "font";
  if (name.includes("audio") || name.includes("voice") || name.includes("narration"))
    return "audio";
  if (name.includes("scene") || name.includes("sketch")) return "scene";
  if (name.includes("gltf") || name.includes("model")) return "model";
  if (capabilityId === "three.gltf" && name === "assethash") return "model";
  return "image";
}

function resourceRolesOf(
  capabilityId: string,
  schema: readonly ContentComponentParameter[],
): readonly ComponentResourceRoleSpec[] {
  const roles: ComponentResourceRoleSpec[] = [];
  for (const parameter of schema) {
    if (parameter.kind !== "cas-address") continue;
    roles.push(
      Object.freeze({
        role: resourceRoleOf(parameter.name, capabilityId),
        required: parameter.optional !== true,
        parameter: parameter.name,
      }),
    );
  }
  return Object.freeze(roles);
}

function determinismOf(capabilityId: string): ComponentDeterminism {
  return Object.freeze({
    clockSource: "frame" as const,
    requiresSeed: SEED_DEPENDENT_COMPONENT_IDS.has(capabilityId),
    pureFrameEvaluation: true as const,
  });
}

function contentFeatures(): readonly string[] {
  return Object.freeze(["content-component-v1"]);
}

function vcgFeatures(capabilityId: string): readonly string[] {
  const features = ["vcg-operator-v1"];
  if (capabilityId === "vcg.vector.scene") features.push("vector-scene-v1");
  if (capabilityId === "vcg.character.rig") features.push("character-rig-v1");
  return Object.freeze(features);
}

function primitiveFeatures(capabilityId: string): readonly string[] {
  const features = ["frame-primitive-v1"];
  if (capabilityId === "canvas" || capabilityId === "p5") features.push("scene-source-v1");
  if (capabilityId.startsWith("three.")) features.push("three-js-v1");
  return Object.freeze(features);
}

function buildDescriptor(input: {
  readonly capabilityId: string;
  readonly componentVersion: string;
  readonly kind: ComponentDescriptorKind;
  readonly schema: readonly ContentComponentParameter[];
  readonly features: readonly string[];
}): ComponentDescriptor {
  return Object.freeze({
    capabilityId: input.capabilityId,
    componentVersion: input.componentVersion,
    kind: input.kind,
    parameterSchema: Object.freeze(input.schema.map(normalizeParameter)),
    defaultParams: defaultParamsOf(input.schema),
    resourceRoles: resourceRolesOf(input.capabilityId, input.schema),
    determinism: determinismOf(input.capabilityId),
    supportedAssetFormats: Object.freeze(["v1", "v2"]),
    supportedFeatures: input.features,
    runtimeBuild: COMPONENT_RUNTIME_BUILD,
    minAdapterBuild: COMPONENT_MIN_ADAPTER_BUILD,
  });
}

/* ------------------------------------------------ primitive parameter schemas */
//
// The primitives register typed props but no runtime parameter table. These
// schemas mirror the exported prop interfaces in `component-registry.ts`
// (`CanvasComponentProps`, `SvgComponentProps`, `ThreeSceneProps`, ...), so the
// descriptor stays aligned with the real contract rather than inventing a
// second vocabulary. Structure fields are typed nested data.

const PRIMITIVE_PARAMETERS: Readonly<Record<string, readonly ContentComponentParameter[]>> =
  Object.freeze({
    canvas: [
      { name: "sceneSourceHash", kind: "cas-address" },
      { name: "width", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
      { name: "height", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
      { name: "background", kind: "string", optional: true },
    ],
    p5: [
      { name: "sketchSourceHash", kind: "cas-address" },
      { name: "width", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
      { name: "height", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
      { name: "background", kind: "string", optional: true },
    ],
    svg: [
      { name: "width", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
      { name: "height", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
      { name: "background", kind: "string", optional: true },
      { name: "shapes", kind: "structure" },
    ],
    gsap: [
      { name: "width", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
      { name: "height", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
      { name: "background", kind: "string", optional: true },
      { name: "color", kind: "string", optional: true },
      { name: "size", kind: "number", optional: true },
      { name: "tweens", kind: "structure" },
    ],
    "three.scene": [
      { name: "width", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
      { name: "height", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
      { name: "background", kind: "string" },
      { name: "camera", kind: "structure" },
      { name: "lights", kind: "structure" },
      { name: "meshes", kind: "structure" },
      { name: "gltf", kind: "structure" },
      { name: "assetsLoaded", kind: "boolean", optional: true, default: true },
      { name: "expectedRenderer", kind: "string", optional: true },
      { name: "allowSoftwareRenderer", kind: "boolean", optional: true, default: false },
    ],
    "three.camera": [
      { name: "fov", kind: "number" },
      { name: "near", kind: "number" },
      { name: "far", kind: "number" },
      { name: "position", kind: "structure" },
      { name: "lookAt", kind: "structure" },
    ],
    "three.light": [
      { name: "kind", kind: "enum", enumValues: ["ambient", "directional", "point"] },
      { name: "color", kind: "string" },
      { name: "intensity", kind: "number" },
      { name: "position", kind: "structure", optional: true },
    ],
    "three.mesh": [
      { name: "kind", kind: "enum", enumValues: ["box", "sphere", "plane", "cone", "torus"] },
      { name: "color", kind: "string" },
      { name: "size", kind: "number" },
      { name: "position", kind: "structure" },
      { name: "rotation", kind: "structure", optional: true },
      { name: "spinPerSecond", kind: "number", optional: true },
    ],
    "three.gltf": [
      { name: "assetHash", kind: "cas-address" },
      { name: "position", kind: "structure", optional: true },
      { name: "spinPerSecond", kind: "number", optional: true },
      { name: "color", kind: "string", optional: true },
      { name: "textureHash", kind: "cas-address", optional: true },
    ],
  });

function primitiveSchema(capabilityId: string): readonly ContentComponentParameter[] {
  return PRIMITIVE_PARAMETERS[capabilityId] ?? [];
}

/* --------------------------------------------------------------- the registry */

function describeContent(capabilityId: ContentComponentId): ComponentDescriptor {
  return buildDescriptor({
    capabilityId,
    componentVersion: CONTENT_COMPONENT_VERSION,
    kind: "content",
    schema: CONTENT_COMPONENT_PARAMETERS[capabilityId],
    features: contentFeatures(),
  });
}

function describeVcg(capabilityId: VcgComponentId): ComponentDescriptor {
  return buildDescriptor({
    capabilityId,
    componentVersion: VCG_COMPONENT_VERSION,
    kind: "vcg",
    schema: VCG_COMPONENT_PARAMETERS[capabilityId],
    features: vcgFeatures(capabilityId),
  });
}

function describePrimitive(capabilityId: string, componentVersion: string): ComponentDescriptor {
  return buildDescriptor({
    capabilityId,
    componentVersion,
    kind: "primitive",
    schema: primitiveSchema(capabilityId),
    features: primitiveFeatures(capabilityId),
  });
}

/**
 * The complete descriptor list, derived from the real registered id tables. The
 * order is content, VCG, then primitives, so callers can present a stable order.
 */
const COMPONENT_DESCRIPTOR_LIST: readonly ComponentDescriptor[] = Object.freeze([
  ...CONTENT_COMPONENT_IDS.map(describeContent),
  ...VCG_COMPONENT_IDS.map(describeVcg),
  ...REGISTERED_COMPONENT_IDS.map((id) => describePrimitive(id, REGISTERED_COMPONENT_VERSION)),
  ...THREE_COMPONENT_IDS.map((id) => describePrimitive(id, THREE_COMPONENT_VERSION)),
]);

const COMPONENT_DESCRIPTORS_BY_ID: ReadonlyMap<string, ComponentDescriptor> = new Map(
  COMPONENT_DESCRIPTOR_LIST.map((descriptor) => [descriptor.capabilityId, descriptor]),
);

/** Look up one registered component descriptor, or `null` when unregistered. */
export function getComponentDescriptor(capabilityId: string): ComponentDescriptor | null {
  return COMPONENT_DESCRIPTORS_BY_ID.get(capabilityId) ?? null;
}

/** Every registered component descriptor (read-only, stable order). */
export function listComponentDescriptors(): readonly ComponentDescriptor[] {
  return COMPONENT_DESCRIPTOR_LIST;
}

/** True when `capabilityId` names a component registered inside the host. */
export function isRegisteredComponent(capabilityId: string): boolean {
  return COMPONENT_DESCRIPTORS_BY_ID.has(capabilityId);
}
