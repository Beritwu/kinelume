// S2 (VM-REQ-RUNTIME-ASSET-SEPARATION-001 A04/A06) — the pure Library
// materializer.
//
// `planLibraryMaterialization` is a PLAN step: it decodes an installed V1 or V2
// envelope into a complete, validated shot patch (multi-instance invocations,
// group/instance identity, dependency lock and source binding). It performs ZERO
// project/DB/CAS writes — the atomic application entry consumed by S4 is
// responsible for those.
//
// Rules implemented here:
//   * V2 (`recipe`, `style-pack`, `media`) AND V1 envelopes share one planner;
//   * every materialized invocation receives a unique, deterministic
//     `instanceId`, a shared `groupId` and `seedPolicy: "instance-id-v1"`;
//   * V2 parameter overrides are validated against the declared slot schema
//     (unknown names, wrong types, out-of-range values and script-like strings
//     fail closed BEFORE any write);
//   * layout/layer order/opacity/blendMode/time window/camera/transition/scene/
//     subtitle/audio references are preserved;
//   * the existing single-instance rules for `camera.move`, `transition` and
//     `motion.scene` are enforced against `existingCapabilities` and within the
//     recipe itself instead of silently overwriting.
import { BUILTIN_PRIMITIVES } from "@motion/capability-runtime";

import type { CapabilityInvocationEntity } from "../commands/types.js";
import { getComponentDescriptor } from "../frame-component/index.js";
import {
  LibraryError,
  type AnyLibraryPublicationEnvelope,
  type LibraryDependencyRef,
  type LibraryItemKind,
  type LibraryParameterSlot,
  type LibraryProvenance,
  type LibraryPublicationEnvelope,
  type LibraryRequires,
  type LibraryRequiresV2,
  type LibraryStylePackContent,
  type LibraryStylePackParameterBinding,
  type LibraryStylePackTemplate,
  type LibraryV2Kind,
  type MaterializeLibraryItemInput,
  type MaterializedLibraryPlan,
  type MaterializedLibraryResources,
  type MediaContent,
  type RecipeBindingSpec,
  type RecipeContent,
  type RecipeInstanceSpec,
  type RecipeTimelineSpec,
} from "./contract.js";
import { canonicalLibraryJson } from "./digest.js";
import { isLibraryEnvelopeV1, isLibraryEnvelopeV2 } from "./validation.js";

/* --------------------------------------------------------------- primitives */

const SCRIPT_LIKE =
  /<script|<\/script|javascript:|vbscript:|=>|\brequire\s*\(|\bfunction\s*\(|;\s*(?:rm|cat|curl|wget|sh|bash)\b/i;
const COLOR = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgb|rgba|hsl|hsla)\([^()]*\))$/i;
const CAS_ADDRESS = /^sha256:[0-9a-f]{64}$/;

/** The capabilities the existing single-instance rule covers (A04). */
const SINGLE_INSTANCE_CAPABILITIES = ["camera.move", "transition", "motion.scene"] as const;

const BUILTIN_PRIMITIVE_VERSIONS: ReadonlyMap<string, string> = new Map(
  BUILTIN_PRIMITIVES.map((primitive) => [primitive.id, primitive.version]),
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stableHashHex(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function safeSlug(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug.length > 0 ? slug : fallback;
}

/** The primitive version for a generated motion invocation (stable registry lookup). */
function primitiveVersion(capabilityId: string): string {
  return BUILTIN_PRIMITIVE_VERSIONS.get(capabilityId) ?? "1.0.0";
}

/** The registered component (or built-in primitive) version for a materialized instance. */
function componentVersionOf(spec: RecipeInstanceSpec): string {
  if (typeof spec.componentVersion === "string" && spec.componentVersion.length > 0) {
    return spec.componentVersion;
  }
  return (
    getComponentDescriptor(spec.capabilityId)?.componentVersion ??
    BUILTIN_PRIMITIVE_VERSIONS.get(spec.capabilityId) ??
    "1"
  );
}

/* ------------------------------------------------------- parameter overrides */

/**
 * Validate caller-supplied V2 parameter overrides against the declared slots.
 *
 * Fail-closed and write-free: unknown names, wrong types, out-of-range values,
 * unknown enum members, invalid colors/CAS addresses and script-like strings are
 * all refused with a typed `LibraryError` before any project write.
 */
export function validateLibraryParameterOverrides(
  overrides: Readonly<Record<string, unknown>> | undefined,
  slots: readonly LibraryParameterSlot[],
): Readonly<Record<string, unknown>> {
  if (overrides === undefined) {
    return Object.freeze({});
  }
  if (!isRecord(overrides)) {
    throw new LibraryError(
      "LIBRARY_INVALID_PARAMETER_OVERRIDE",
      "parameters must be a plain object of declared slot values",
    );
  }
  const byName = new Map(slots.map((slot) => [slot.name, slot]));
  const result: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(overrides)) {
    const slot = byName.get(name);
    if (slot === undefined) {
      throw new LibraryError(
        "LIBRARY_INVALID_PARAMETER_OVERRIDE",
        `Unknown parameter ${JSON.stringify(name)}; declared parameters are ${JSON.stringify(
          slots.map((candidate) => candidate.name),
        )}.`,
      );
    }
    switch (slot.type) {
      case "number": {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          throw new LibraryError(
            "LIBRARY_INVALID_PARAMETER_OVERRIDE",
            `Parameter ${JSON.stringify(name)} must be a finite number.`,
          );
        }
        if (slot.min !== undefined && value < slot.min) {
          throw new LibraryError(
            "LIBRARY_INVALID_PARAMETER_OVERRIDE",
            `Parameter ${JSON.stringify(name)} must be >= ${slot.min}.`,
          );
        }
        if (slot.max !== undefined && value > slot.max) {
          throw new LibraryError(
            "LIBRARY_INVALID_PARAMETER_OVERRIDE",
            `Parameter ${JSON.stringify(name)} must be <= ${slot.max}.`,
          );
        }
        break;
      }
      case "boolean": {
        if (typeof value !== "boolean") {
          throw new LibraryError(
            "LIBRARY_INVALID_PARAMETER_OVERRIDE",
            `Parameter ${JSON.stringify(name)} must be a boolean.`,
          );
        }
        break;
      }
      case "enum": {
        if (typeof value !== "string" || !(slot.enum ?? []).includes(value)) {
          throw new LibraryError(
            "LIBRARY_INVALID_PARAMETER_OVERRIDE",
            `Parameter ${JSON.stringify(name)} must be one of ${JSON.stringify(slot.enum ?? [])}.`,
          );
        }
        break;
      }
      case "color": {
        if (typeof value !== "string" || !COLOR.test(value)) {
          throw new LibraryError(
            "LIBRARY_INVALID_PARAMETER_OVERRIDE",
            `Parameter ${JSON.stringify(name)} must be a CSS color string.`,
          );
        }
        break;
      }
      case "asset-ref": {
        if (typeof value !== "string" || !CAS_ADDRESS.test(value)) {
          throw new LibraryError(
            "LIBRARY_INVALID_PARAMETER_OVERRIDE",
            `Parameter ${JSON.stringify(name)} must be a sha256 CAS address.`,
          );
        }
        break;
      }
      case "string": {
        if (typeof value !== "string") {
          throw new LibraryError(
            "LIBRARY_INVALID_PARAMETER_OVERRIDE",
            `Parameter ${JSON.stringify(name)} must be a string.`,
          );
        }
        if (SCRIPT_LIKE.test(value)) {
          throw new LibraryError(
            "LIBRARY_INVALID_PARAMETER_OVERRIDE",
            `Parameter ${JSON.stringify(name)} contains script-like content; parameters are typed data, never code.`,
          );
        }
        break;
      }
    }
    result[name] = value;
  }
  return Object.freeze(result);
}

/* ------------------------------------------------------------ instance build */

/** Apply declared bindings and schema-matching overrides without mutating content. */
function applyParameterBindings(
  instances: readonly RecipeInstanceSpec[],
  bindings: readonly RecipeBindingSpec[],
  overrides: Readonly<Record<string, unknown>>,
): readonly RecipeInstanceSpec[] {
  const working = instances.map((spec) => ({
    spec,
    params: { ...spec.params } as Record<string, unknown>,
  }));
  const byInstanceId = new Map(working.map((entry) => [entry.spec.instanceId, entry]));
  const consumed = new Set<string>();

  for (const binding of bindings) {
    if (!Object.prototype.hasOwnProperty.call(overrides, binding.slot)) {
      continue;
    }
    const target = byInstanceId.get(binding.instanceId);
    if (target === undefined) {
      throw new LibraryError(
        "LIBRARY_INVALID_INPUT",
        `Binding slot ${JSON.stringify(binding.slot)} names unknown instance ${JSON.stringify(binding.instanceId)}.`,
      );
    }
    const descriptor = getComponentDescriptor(target.spec.capabilityId);
    if (
      descriptor !== null &&
      !descriptor.parameterSchema.some((parameter) => parameter.name === binding.parameter)
    ) {
      throw new LibraryError(
        "LIBRARY_INVALID_INPUT",
        `Binding slot ${JSON.stringify(binding.slot)} maps to ${JSON.stringify(binding.parameter)}, ` +
          `which is not a declared parameter of ${binding.instanceId}'s capability ${JSON.stringify(
            target.spec.capabilityId,
          )}.`,
      );
    }
    target.params[binding.parameter] = overrides[binding.slot];
    consumed.add(binding.slot);
  }

  // A declared slot without an explicit binding maps to every instance whose
  // component schema declares a parameter of the same name (e.g. style-pack
  // `headline` -> `vcg.type.kinetic.headline`). Slots that map nowhere stay
  // brand-level values carried by sourceBinding.parameterOverrides.
  for (const [slot, value] of Object.entries(overrides)) {
    if (consumed.has(slot)) continue;
    for (const entry of working) {
      const descriptor = getComponentDescriptor(entry.spec.capabilityId);
      if (descriptor?.parameterSchema.some((parameter) => parameter.name === slot) === true) {
        entry.params[slot] = value;
      }
    }
  }

  return working.map((entry) => ({
    ...entry.spec,
    params: Object.freeze(entry.params),
  }));
}

function layoutParams(spec: RecipeInstanceSpec): Readonly<Record<string, unknown>> {
  const params: Record<string, unknown> = { ...spec.params };
  const layout = spec.layout;
  if (layout !== undefined) {
    for (const key of ["x", "y", "zIndex", "opacity", "blendMode"] as const) {
      const value = layout[key];
      if (value !== undefined) params[key] = value;
    }
  }
  return Object.freeze(params);
}

function buildRecipeInvocation(
  spec: RecipeInstanceSpec,
  groupId: string,
): CapabilityInvocationEntity {
  return Object.freeze({
    capabilityId: spec.capabilityId,
    version: componentVersionOf(spec),
    instanceId: `${groupId}--${spec.instanceId}`,
    groupId,
    seedPolicy: spec.seedPolicy ?? "instance-id-v1",
    ...(spec.target !== undefined ? { target: spec.target } : {}),
    ...(spec.time !== undefined
      ? {
          time: {
            atFrame: spec.time.atFrame,
            ...(spec.time.durationInFrames !== undefined
              ? { durationInFrames: spec.time.durationInFrames }
              : {}),
          },
        }
      : {}),
    ...(spec.seed !== undefined ? { seed: spec.seed } : {}),
    params: layoutParams(spec),
  });
}

function normalizeCameraDirection(move: string): string {
  switch (move) {
    case "push-in":
      return "push";
    case "pull-out":
      return "pull";
    default:
      return move;
  }
}

function normalizeTransitionStyle(type: string): string {
  const supported = new Set(["fade", "slide", "wipe", "dissolve", "iris", "blur-push"]);
  if (type === "crossfade") return "fade";
  return supported.has(type) ? type : "fade";
}

function buildCameraInvocation(
  camera: NonNullable<RecipeContent["camera"]>,
  timeline: RecipeTimelineSpec | undefined,
  groupId: string,
): CapabilityInvocationEntity | null {
  if (camera.move === undefined) return null;
  const atFrame = camera.atFrame ?? timeline?.startFrame ?? 0;
  const durationInFrames = camera.durationInFrames ?? timeline?.durationInFrames;
  return Object.freeze({
    capabilityId: "camera.move",
    version: primitiveVersion("camera.move"),
    instanceId: `${groupId}--camera`,
    groupId,
    seedPolicy: "instance-id-v1",
    ...(durationInFrames !== undefined
      ? { time: { atFrame, durationInFrames } }
      : { time: { atFrame } }),
    params: Object.freeze({
      direction: normalizeCameraDirection(camera.move),
      ...(durationInFrames !== undefined ? { durationInFrames } : {}),
    }),
  });
}

function buildTransitionInvocation(
  transition: NonNullable<RecipeContent["transition"]>,
  timeline: RecipeTimelineSpec | undefined,
  groupId: string,
): CapabilityInvocationEntity {
  const durationInFrames = transition.durationInFrames;
  return Object.freeze({
    capabilityId: "transition",
    version: primitiveVersion("transition"),
    instanceId: `${groupId}--transition`,
    groupId,
    seedPolicy: "instance-id-v1",
    ...(durationInFrames !== undefined
      ? { time: { atFrame: timeline?.startFrame ?? 0, durationInFrames } }
      : {}),
    params: Object.freeze({
      ...(transition.type !== undefined
        ? { style: normalizeTransitionStyle(transition.type) }
        : { style: "fade" }),
      ...(durationInFrames !== undefined ? { durationInFrames } : {}),
    }),
  });
}

/* ----------------------------------------------------------- conflict checks */

function assertSingleInstanceConflicts(
  invocations: readonly CapabilityInvocationEntity[],
  input: MaterializeLibraryItemInput,
  mode: MaterializedLibraryPlan["mode"],
  targetGroupId: string | undefined,
): void {
  for (const capabilityId of SINGLE_INSTANCE_CAPABILITIES) {
    const materialized = invocations.filter(
      (invocation) => invocation.capabilityId === capabilityId,
    );
    if (materialized.length > 1) {
      throw new LibraryError(
        "LIBRARY_INSTANCE_CONFLICT",
        `The plan declares ${materialized.length} ${capabilityId} instances (${materialized
          .map((invocation) => invocation.instanceId ?? "<no-instanceId>")
          .join(", ")}); this capability keeps its existing single-instance constraint.`,
      );
    }
  }

  if (mode === "replace-shot") {
    return;
  }
  const existing = input.existingCapabilities ?? [];
  const relevant =
    mode === "replace-group" && targetGroupId !== undefined
      ? existing.filter((invocation) => invocation.groupId !== targetGroupId)
      : existing;
  for (const capabilityId of SINGLE_INSTANCE_CAPABILITIES) {
    const incoming = invocations.find((invocation) => invocation.capabilityId === capabilityId);
    if (incoming === undefined) continue;
    const conflict = relevant.find((invocation) => invocation.capabilityId === capabilityId);
    if (conflict !== undefined) {
      throw new LibraryError(
        "LIBRARY_INSTANCE_CONFLICT",
        `Cannot ${mode} ${capabilityId} instance ${JSON.stringify(
          incoming.instanceId ?? "<no-instanceId>",
        )}: the target shot already carries ${capabilityId} instance ${JSON.stringify(
          conflict.instanceId ?? "<untracked legacy invocation>",
        )}${conflict.groupId !== undefined ? ` in group ${JSON.stringify(conflict.groupId)}` : ""}. ` +
          `Replace that group or shot explicitly instead of silently overwriting it.`,
      );
    }
  }
}

/* --------------------------------------------------------------- group/model */

function resolveMode(input: MaterializeLibraryItemInput): MaterializedLibraryPlan["mode"] {
  if (input.mode !== undefined) {
    if (input.mode === "replace-group" && input.targetGroupId === undefined) {
      throw new LibraryError(
        "LIBRARY_INVALID_INPUT",
        'mode "replace-group" requires a targetGroupId; append preserves prior groups.',
      );
    }
    return input.mode;
  }
  return input.targetGroupId !== undefined ? "replace-group" : "append";
}

function deriveGroupId(
  envelope: AnyLibraryPublicationEnvelope,
  input: MaterializeLibraryItemInput,
  mode: MaterializedLibraryPlan["mode"],
  template: LibraryStylePackTemplate,
  parameters: Readonly<Record<string, unknown>>,
): string {
  const key = canonicalLibraryJson({
    pin: envelope.pin,
    shotId: input.targetShotId,
    mode,
    targetGroupId: input.targetGroupId ?? null,
    template,
    parameters,
  });
  return `grp-${safeSlug(envelope.pin.id, "asset")}-${stableHashHex(key)}`;
}

function provenanceOf(envelope: AnyLibraryPublicationEnvelope): LibraryProvenance {
  if (isLibraryEnvelopeV2(envelope)) return envelope.provenance ?? envelope.payload.provenance;
  return envelope.provenance;
}

function dependenciesOf(envelope: AnyLibraryPublicationEnvelope): readonly LibraryDependencyRef[] {
  return envelope.payload.dependencies;
}

/* ------------------------------------------------------------------ planning */

interface PlannedInvocations {
  readonly invocations: readonly CapabilityInvocationEntity[];
  readonly resources?: MaterializedLibraryResources;
  /** Carrier used for `validatedPatch` when no invocation is materialized. */
  readonly carrier?: { readonly capabilityId: string; readonly params: Record<string, unknown> };
}

function planRecipe(
  content: RecipeContent,
  groupId: string,
  overrides: Readonly<Record<string, unknown>>,
  input: MaterializeLibraryItemInput,
  mode: MaterializedLibraryPlan["mode"],
  targetGroupId: string | undefined,
): PlannedInvocations {
  const bound = applyParameterBindings(content.instances, content.bindings ?? [], overrides);
  const invocations: CapabilityInvocationEntity[] = bound.map((spec) =>
    buildRecipeInvocation(spec, groupId),
  );
  if (content.camera !== undefined) {
    const camera = buildCameraInvocation(content.camera, content.timeline, groupId);
    if (camera !== null) invocations.push(camera);
  }
  if (content.transition !== undefined) {
    invocations.push(buildTransitionInvocation(content.transition, content.timeline, groupId));
  }
  assertSingleInstanceConflicts(invocations, input, mode, targetGroupId);

  const resources: MaterializedLibraryResources = Object.freeze({
    ...(content.sceneRef !== undefined ? { sceneRef: content.sceneRef } : {}),
    ...(content.subtitleRef !== undefined ? { subtitleRef: content.subtitleRef } : {}),
    ...(content.audioRef !== undefined ? { audioRef: content.audioRef } : {}),
  });
  return { invocations: Object.freeze(invocations), resources };
}

function stylePackInstances(
  content: LibraryStylePackContent,
  template: LibraryStylePackTemplate,
): readonly RecipeInstanceSpec[] {
  if (template === "intro") {
    return content.introInstances ?? content.starterInstances;
  }
  if (template === "outro") {
    return content.outroInstances ?? content.starterInstances;
  }
  return content.starterInstances;
}

/**
 * Apply style-pack slot overrides across the selected template's instances.
 *
 * Explicit `parameterBindings` (e.g. `accent` -> `accentColor`) map one slot
 * onto every instance that declares the target parameter; unmapped slots keep
 * the historical same-name behaviour (`headline`/`subhead`/`logoAssetHash`).
 */
function applyStylePackParameterBindings(
  instances: readonly RecipeInstanceSpec[],
  overrides: Readonly<Record<string, unknown>>,
  bindings: readonly LibraryStylePackParameterBinding[],
): readonly RecipeInstanceSpec[] {
  if (Object.keys(overrides).length === 0) return instances;
  const working = instances.map((spec) => ({
    spec,
    params: { ...spec.params } as Record<string, unknown>,
  }));
  const mappedSlots = new Set(bindings.map((binding) => binding.slot));

  for (const binding of bindings) {
    if (!Object.prototype.hasOwnProperty.call(overrides, binding.slot)) continue;
    const value = overrides[binding.slot];
    for (const entry of working) {
      const descriptor = getComponentDescriptor(entry.spec.capabilityId);
      if (
        descriptor?.parameterSchema.some((parameter) => parameter.name === binding.parameter) ===
        true
      ) {
        entry.params[binding.parameter] = value;
      }
    }
  }

  for (const [slot, value] of Object.entries(overrides)) {
    if (mappedSlots.has(slot)) continue;
    for (const entry of working) {
      const descriptor = getComponentDescriptor(entry.spec.capabilityId);
      if (descriptor?.parameterSchema.some((parameter) => parameter.name === slot) === true) {
        entry.params[slot] = value;
      }
    }
  }

  return working.map((entry) => ({
    ...entry.spec,
    params: Object.freeze(entry.params),
  }));
}

function planStylePack(
  content: LibraryStylePackContent,
  groupId: string,
  overrides: Readonly<Record<string, unknown>>,
  input: MaterializeLibraryItemInput,
  mode: MaterializedLibraryPlan["mode"],
  targetGroupId: string | undefined,
  template: LibraryStylePackTemplate,
): PlannedInvocations {
  const bound = applyStylePackParameterBindings(
    stylePackInstances(content, template),
    overrides,
    content.parameterBindings ?? [],
  );
  const invocations = bound.map((spec) => buildRecipeInvocation(spec, groupId));
  assertSingleInstanceConflicts(invocations, input, mode, targetGroupId);
  return { invocations: Object.freeze(invocations) };
}

function planMedia(
  content: MediaContent,
  groupId: string,
  mode: MaterializedLibraryPlan["mode"],
  targetGroupId: string | undefined,
  input: MaterializeLibraryItemInput,
): PlannedInvocations {
  const resources: MaterializedLibraryResources = Object.freeze({
    mediaRef: content.assetRef,
    mediaKind: content.mediaKind,
    mediaType: content.mediaType,
  });
  if (content.mediaKind === "image") {
    const descriptor = getComponentDescriptor("content.image");
    const invocation: CapabilityInvocationEntity = Object.freeze({
      capabilityId: "content.image",
      version: descriptor?.componentVersion ?? "1",
      instanceId: `${groupId}--media`,
      groupId,
      seedPolicy: "instance-id-v1",
      params: Object.freeze({
        width: content.width ?? 1280,
        height: content.height ?? 720,
        assetHash: content.assetRef,
        fit: "contain",
      }),
    });
    assertSingleInstanceConflicts([invocation], input, mode, targetGroupId);
    return { invocations: Object.freeze([invocation]), resources };
  }
  // Audio/video/font media are resource bindings, not visual capability layers.
  return {
    invocations: Object.freeze([]),
    resources,
    carrier: {
      capabilityId: `media.${content.mediaKind}`,
      params: { assetRef: content.assetRef, mediaType: content.mediaType },
    },
  };
}

function buildPlan(
  envelope: AnyLibraryPublicationEnvelope,
  input: MaterializeLibraryItemInput,
): MaterializedLibraryPlan {
  const mode = resolveMode(input);
  const parameters = input.parameters ?? {};
  const isV2 = isLibraryEnvelopeV2(envelope);
  const template: LibraryStylePackTemplate = input.template ?? "starter";

  if (isV2) {
    const payload = envelope.payload;
    const overrides = validateLibraryParameterOverrides(parameters, payload.parameters);
    const groupId = deriveGroupId(envelope, input, mode, template, overrides);
    let planned: PlannedInvocations;
    if (payload.kind === "recipe") {
      planned = planRecipe(
        payload.content as RecipeContent,
        groupId,
        overrides,
        input,
        mode,
        input.targetGroupId,
      );
    } else if (payload.kind === "style-pack") {
      planned = planStylePack(
        payload.content as LibraryStylePackContent,
        groupId,
        overrides,
        input,
        mode,
        input.targetGroupId,
        template,
      );
    } else if (payload.kind === "media") {
      planned = planMedia(
        payload.content as MediaContent,
        groupId,
        mode,
        input.targetGroupId,
        input,
      );
    } else {
      throw new LibraryError(
        "LIBRARY_KIND_NOT_READY",
        `Kind ${JSON.stringify(payload.kind)} cannot be materialized in P0.`,
      );
    }
    return assemblePlan(
      envelope,
      input,
      mode,
      template,
      groupId,
      overrides,
      planned,
      payload.kind,
      payload.requires,
    );
  }

  if (!isLibraryEnvelopeV1(envelope)) {
    throw new LibraryError("LIBRARY_INVALID_INPUT", "Unknown library schema version.");
  }
  return buildV1Plan(envelope, input, mode, template);
}

function assemblePlan(
  envelope: AnyLibraryPublicationEnvelope,
  input: MaterializeLibraryItemInput,
  mode: MaterializedLibraryPlan["mode"],
  template: LibraryStylePackTemplate,
  groupId: string,
  overrides: Readonly<Record<string, unknown>>,
  planned: PlannedInvocations,
  kind: LibraryItemKind | LibraryV2Kind,
  requires: LibraryRequires | LibraryRequiresV2,
): MaterializedLibraryPlan {
  const invocations = planned.invocations;
  const instanceIds = Object.freeze(
    invocations
      .map((invocation) => invocation.instanceId)
      .filter((instanceId): instanceId is string => typeof instanceId === "string"),
  );
  const componentVersions: Record<string, string> = {};
  for (const invocation of invocations) {
    componentVersions[invocation.capabilityId] = invocation.version;
  }
  const adapterId = requires.adapterId ?? "unpinned";
  // `minAdapterBuild` is a requirement, not a verified build: only an explicit
  // `hostBuild` may be recorded as the executed runtime build.
  const runtimeBuild = input.hostBuild ?? "runtime:unpinned";
  const primary = invocations[0];
  const validatedPatch =
    primary !== undefined
      ? Object.freeze({ capabilityId: primary.capabilityId, params: primary.params })
      : Object.freeze({
          capabilityId: planned.carrier?.capabilityId ?? `media.${kind}`,
          params: Object.freeze(planned.carrier?.params ?? {}),
        });

  return Object.freeze({
    projectId: input.projectId,
    targetShotId: input.targetShotId,
    expectedHeadRevisionId: input.expectedHeadRevisionId,
    kind,
    mode,
    ...(input.targetGroupId !== undefined ? { targetGroupId: input.targetGroupId } : {}),
    groupId,
    instanceIds,
    invocations,
    validatedPatch,
    ...(planned.resources !== undefined ? { resources: planned.resources } : {}),
    dependencyLock: Object.freeze({
      pin: envelope.pin,
      dependencies: dependenciesOf(envelope),
      componentVersions: Object.freeze(componentVersions),
      runtimeBuild,
      adapterId,
    }),
    sourceBinding: Object.freeze({
      pin: envelope.pin,
      provenance: provenanceOf(envelope),
      groupId,
      parameterOverrides: overrides,
      instanceIds,
    }),
    previewInputs: Object.freeze({
      shotId: input.targetShotId,
      kind,
      mode,
      groupId,
      template,
      parameters: overrides,
      instanceIds,
      invocations,
      ...(planned.resources !== undefined ? { resources: planned.resources } : {}),
    }),
  });
}

function buildV1Plan(
  envelope: LibraryPublicationEnvelope,
  input: MaterializeLibraryItemInput,
  mode: MaterializedLibraryPlan["mode"],
  template: LibraryStylePackTemplate,
): MaterializedLibraryPlan {
  const parameters = (input.parameters ?? {}) as Readonly<Record<string, unknown>>;
  // V1 semantics stay frozen: shallow merge, no slot schema (V1 never had one).
  const mergedParams: Record<string, unknown> = {
    ...envelope.payload.defaultParams,
    ...parameters,
  };
  const version = getComponentDescriptor(envelope.payload.capabilityId)?.componentVersion ?? "1";
  const groupId = deriveGroupId(envelope, input, mode, template, parameters);
  const invocation: CapabilityInvocationEntity = Object.freeze({
    capabilityId: envelope.payload.capabilityId,
    version,
    instanceId: `${groupId}--legacy-instance-0`,
    groupId,
    seedPolicy: "instance-id-v1",
    params: Object.freeze(mergedParams),
  });
  const adapterId = envelope.requires.adapterId ?? "unpinned";
  return Object.freeze({
    projectId: input.projectId,
    targetShotId: input.targetShotId,
    expectedHeadRevisionId: input.expectedHeadRevisionId,
    kind: envelope.kind,
    mode,
    ...(input.targetGroupId !== undefined ? { targetGroupId: input.targetGroupId } : {}),
    groupId,
    instanceIds: Object.freeze([invocation.instanceId!]),
    invocations: Object.freeze([invocation]),
    validatedPatch: Object.freeze({
      capabilityId: envelope.payload.capabilityId,
      params: Object.freeze(mergedParams),
    }),
    dependencyLock: Object.freeze({
      pin: envelope.pin,
      dependencies: envelope.payload.dependencies,
      componentVersions: Object.freeze({ [envelope.payload.capabilityId]: version }),
      runtimeBuild: input.hostBuild ?? "runtime:unpinned",
      adapterId,
    }),
    sourceBinding: Object.freeze({
      pin: envelope.pin,
      provenance: envelope.provenance,
      groupId,
      parameterOverrides: Object.freeze(parameters),
      instanceIds: Object.freeze([invocation.instanceId!]),
    }),
    previewInputs: Object.freeze({
      shotId: input.targetShotId,
      kind: envelope.kind,
      mode,
      groupId,
      capabilityId: envelope.payload.capabilityId,
      params: Object.freeze(mergedParams),
      parameters: Object.freeze(parameters),
      instanceIds: Object.freeze([invocation.instanceId!]),
      invocations: Object.freeze([invocation]),
    }),
  });
}

/**
 * Plan the materialization of one installed V1 or V2 library item.
 *
 * PURE: no project/DB/CAS write, no wall clock, no randomness. The returned
 * plan is the complete input S4 applies atomically.
 */
export function planLibraryMaterialization(
  envelope: AnyLibraryPublicationEnvelope,
  input: MaterializeLibraryItemInput,
): MaterializedLibraryPlan {
  return buildPlan(envelope, input);
}
