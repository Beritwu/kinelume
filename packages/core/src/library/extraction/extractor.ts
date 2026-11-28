// S6 (VM-REQ-RUNTIME-ASSET-SEPARATION-001 A15/A07) — the automatic candidate
// extraction engine.
//
// Responsibilities:
//   * consume ONLY the archived run's frozen `resolved` + `result` CAS snapshots
//     and the immutable binding document recorded by the run — never live shot
//     tables (a reverted edit is simply absent from the frozen snapshot);
//   * reconstruct the COMPLETE multi-component composition (every invocation,
//     camera/transition, dependencies, provenance) instead of `capability[0]`;
//   * de-duplicate by content (`no-change`) without minting a duplicate version;
//   * persist a crash-safe checkpoint (payload + allocated version + digest)
//     BEFORE publishing, and resume from it after a crash (RA-17);
//   * verify a REAL proof (readable production evidence bytes) before install
//     (RA-12/RA-18) and fail closed on any scope promotion (RA-09).

import {
  createCasByteStore,
  createExtractionOutboxStore,
  createProductionStore,
  EXTRACTION_EXTRACTOR_BUILD,
  EXTRACTION_POLICY_VERSION,
  EXTRACTION_RESUMABLE_STATUSES,
  isCasHash,
  type ExtractionOutboxStore,
  type ExtractionOutboxTask,
  type ProductionAttemptRecord,
  type ProductionRunRecord,
} from "@motion/project-store";

import type { CapabilityInvocationEntity } from "../../commands/types.js";
import {
  getComponentDescriptor,
  type ComponentParameterSchema,
} from "../../frame-component/index.js";
import {
  LibraryError,
  LIBRARY_DEPENDENCY_ROLES,
  type AnyLibraryPublicationEnvelope,
  type LibraryDependencyRef,
  type LibraryHostCompatibility,
  type LibraryItemPin,
  type LibraryParameterSlot,
  type LibraryParameterType,
  type LibraryPayloadV2,
  type LibraryProvenance,
  type LibraryRequiresV2,
  type LibraryScope,
  type LibraryVisualQaProof,
  type LibraryViewerScope,
  type RecipeCameraSpec,
  type RecipeContent,
  type RecipeInstanceSpec,
  type RecipeTransitionSpec,
} from "../contract.js";
import { canonicalLibraryJson, computeLibraryPayloadDigest } from "../digest.js";
import { libraryPackageScope, type LocalAssetLibrary } from "../store.js";
import { verifyLibraryProof } from "../proof.js";
import type {
  ExtractionCheckpointV1,
  ExtractionTaskSummary,
  ProcessExtractionDeps,
} from "./contract.js";

const FLAT_TOKEN = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
const LAYOUT_KEYS = ["x", "y", "zIndex", "opacity", "blendMode"] as const;
const DEPENDENCY_ROLES = new Set<string>(LIBRARY_DEPENDENCY_ROLES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nowIso(deps: ProcessExtractionDeps): string {
  return new Date((deps.now ?? Date.now)()).toISOString();
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function readCasJson(byteStore: ReturnType<typeof createCasByteStore>, ref: string): unknown {
  const bytes = byteStore.readObject(ref);
  return JSON.parse(new TextDecoder("utf-8").decode(bytes)) as unknown;
}

function putCasJson(byteStore: ReturnType<typeof createCasByteStore>, value: unknown): string {
  const bytes = new TextEncoder().encode(canonicalLibraryJson(value));
  return byteStore.putObject(bytes).contentHash;
}

/* ------------------------------------------------- pure composition builders */

function sanitizeToken(value: string, fallback: string): string {
  const trimmed = value.trim();
  if (FLAT_TOKEN.test(trimmed) && !trimmed.includes("..")) return trimmed;
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 79);
  return slug.length > 0 && FLAT_TOKEN.test(slug) && !slug.includes("..") ? slug : fallback;
}

function slugSegment(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
  return slug.length > 0 ? slug : "item";
}

function logicalInstanceId(invocation: CapabilityInvocationEntity, index: number): string {
  const raw =
    typeof invocation.instanceId === "string" && invocation.instanceId.length > 0
      ? invocation.instanceId
      : `legacy-${index}-${slugSegment(invocation.capabilityId)}`;
  const groupId = invocation.groupId;
  if (typeof groupId === "string" && groupId.length > 0 && raw.startsWith(`${groupId}--`)) {
    return sanitizeToken(raw.slice(groupId.length + 2), `instance-${index}`);
  }
  return sanitizeToken(raw, `instance-${index}`);
}

function cameraFromInvocation(invocation: CapabilityInvocationEntity): RecipeCameraSpec | null {
  const direction = invocation.params["direction"];
  if (typeof direction !== "string" || direction.length === 0) return null;
  const atFrame = invocation.time?.atFrame;
  const paramsDuration = invocation.params["durationInFrames"];
  const durationInFrames =
    invocation.time?.durationInFrames ??
    (typeof paramsDuration === "number" ? paramsDuration : undefined);
  return {
    move: direction,
    ...(atFrame !== undefined ? { atFrame } : {}),
    ...(durationInFrames !== undefined ? { durationInFrames } : {}),
  };
}

function transitionFromInvocation(
  invocation: CapabilityInvocationEntity,
): RecipeTransitionSpec | null {
  const style = invocation.params["style"];
  const paramsDuration = invocation.params["durationInFrames"];
  const durationInFrames =
    invocation.time?.durationInFrames ??
    (typeof paramsDuration === "number" ? paramsDuration : undefined);
  return {
    ...(typeof style === "string" && style.length > 0 ? { type: style } : {}),
    ...(durationInFrames !== undefined ? { durationInFrames } : {}),
  };
}

/**
 * Rebuild the complete recipe composition from the frozen invocation list.
 * `camera.move`/`transition` become the recipe's declared camera/transition;
 * every other invocation becomes a stable instance preserving params, time,
 * seed, seedPolicy, target and layout. Returns `null` when there is no visual
 * instance to publish.
 */
export function buildRecipeContentFromInvocations(
  invocations: readonly CapabilityInvocationEntity[],
): RecipeContent | null {
  const instances: RecipeInstanceSpec[] = [];
  const usedInstanceIds = new Set<string>();
  let camera: RecipeCameraSpec | null = null;
  let transition: RecipeTransitionSpec | null = null;
  let index = 0;

  for (const invocation of invocations) {
    if (invocation.capabilityId === "camera.move") {
      if (camera === null) camera = cameraFromInvocation(invocation);
      continue;
    }
    if (invocation.capabilityId === "transition") {
      if (transition === null) transition = transitionFromInvocation(invocation);
      continue;
    }

    const params: Record<string, unknown> = { ...invocation.params };
    const layout: Record<string, unknown> = {};
    for (const key of LAYOUT_KEYS) {
      if (params[key] !== undefined) {
        layout[key] = params[key];
        delete params[key];
      }
    }

    let instanceId = logicalInstanceId(invocation, index);
    let suffix = 2;
    while (usedInstanceIds.has(instanceId)) {
      instanceId = `${logicalInstanceId(invocation, index)}-${suffix}`;
      suffix += 1;
    }
    usedInstanceIds.add(instanceId);

    const time = invocation.time;
    const spec: RecipeInstanceSpec = {
      instanceId,
      capabilityId: invocation.capabilityId,
      ...(typeof invocation.version === "string" && invocation.version.length > 0
        ? { componentVersion: invocation.version }
        : {}),
      params,
      ...(time !== undefined
        ? {
            time: {
              atFrame: time.atFrame,
              ...(time.durationInFrames !== undefined
                ? { durationInFrames: time.durationInFrames }
                : {}),
            },
          }
        : {}),
      ...(Object.keys(layout).length > 0 ? { layout } : {}),
      ...(invocation.seed !== undefined ? { seed: invocation.seed } : {}),
      ...(invocation.seedPolicy !== undefined ? { seedPolicy: invocation.seedPolicy } : {}),
      ...(invocation.target !== undefined ? { target: invocation.target } : {}),
    };
    instances.push(spec);
    index += 1;
  }

  if (instances.length === 0) return null;
  return {
    kind: "recipe",
    instances,
    ...(camera !== null ? { camera } : {}),
    ...(transition !== null ? { transition } : {}),
  };
}

function slotTypeFor(kind: ComponentParameterSchema["type"]): LibraryParameterType | null {
  switch (kind) {
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "enum":
      return "enum";
    case "cas-address":
      return "asset-ref";
    case "text":
    case "string":
      return "string";
    default:
      return null;
  }
}

interface SlotAccumulator {
  kind: ComponentParameterSchema["type"] | "conflict";
  value: unknown;
  values: Set<string>;
  enumValues?: readonly string[];
  min?: number;
  max?: number;
}

/**
 * Derive the declared parameter slots of an extracted recipe from the frozen
 * final values + the shared component descriptors. A slot is only declared when
 * every instance agrees on its value, so an override can never silently flatten
 * two same-capability instances that intentionally differ.
 */
export function deriveRecipeParameterSlots(
  instances: readonly RecipeInstanceSpec[],
): readonly LibraryParameterSlot[] {
  const byName = new Map<string, SlotAccumulator>();
  for (const spec of instances) {
    const descriptor = getComponentDescriptor(spec.capabilityId);
    if (descriptor === null) continue;
    for (const parameter of descriptor.parameterSchema) {
      const value = spec.params[parameter.name];
      let accumulator = byName.get(parameter.name);
      if (accumulator === undefined) {
        accumulator = { kind: parameter.type, value: undefined, values: new Set() };
        byName.set(parameter.name, accumulator);
      } else if (accumulator.kind !== parameter.type) {
        accumulator.kind = "conflict";
      }
      if (accumulator.enumValues === undefined && parameter.enumValues !== undefined) {
        accumulator.enumValues = parameter.enumValues;
      }
      if (accumulator.min === undefined && parameter.min !== undefined) {
        accumulator.min = parameter.min;
      }
      if (accumulator.max === undefined && parameter.max !== undefined) {
        accumulator.max = parameter.max;
      }
      if (value !== undefined) {
        accumulator.values.add(canonicalLibraryJson(value));
        if (accumulator.value === undefined) accumulator.value = value;
      }
    }
  }

  const slots: LibraryParameterSlot[] = [];
  for (const name of [...byName.keys()].sort()) {
    const accumulator = byName.get(name)!;
    if (accumulator.kind === "conflict") continue;
    if (accumulator.values.size === 0 || accumulator.values.size > 1) continue;
    const type = slotTypeFor(accumulator.kind);
    if (type === null) continue;
    if (
      type === "enum" &&
      (accumulator.enumValues === undefined || accumulator.enumValues.length === 0)
    ) {
      continue;
    }
    const slot: {
      name: string;
      type: LibraryParameterType;
      defaultValue?: number | string | boolean;
      enum?: readonly string[];
      min?: number;
      max?: number;
    } = { name, type };
    const value = accumulator.value;
    if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
      // Only attach a default that really matches the declared slot type.
      if (
        (type === "number" && typeof value === "number") ||
        (type === "boolean" && typeof value === "boolean") ||
        ((type === "string" || type === "color") && typeof value === "string") ||
        (type === "enum" && typeof value === "string") ||
        (type === "asset-ref" && typeof value === "string")
      ) {
        slot.defaultValue = value;
      }
    }
    if (type === "enum" && accumulator.enumValues !== undefined) {
      slot.enum = accumulator.enumValues;
    }
    if (type === "number") {
      if (accumulator.min !== undefined) slot.min = accumulator.min;
      if (accumulator.max !== undefined) slot.max = accumulator.max;
    }
    slots.push(Object.freeze(slot));
  }
  return Object.freeze(slots);
}

/** Derive the V2 `requires` facts of an extracted recipe from its instances. */
export function deriveRecipeRequires(instances: readonly RecipeInstanceSpec[]): LibraryRequiresV2 {
  const componentVersions: Record<string, string> = {};
  let rigFamily: string | undefined;
  for (const spec of instances) {
    const version =
      spec.componentVersion ?? getComponentDescriptor(spec.capabilityId)?.componentVersion;
    if (version !== undefined) componentVersions[spec.capabilityId] = version;
    if (rigFamily === undefined && spec.capabilityId === "vcg.character.rig") {
      const candidate = spec.params["rigFamily"];
      if (typeof candidate === "string" && candidate.length > 0) rigFamily = candidate;
    }
  }
  return Object.freeze({
    adapterId: "remotion",
    schemaVersion: 2,
    componentVersions: Object.freeze(componentVersions),
    ...(rigFamily !== undefined ? { rigFamily } : {}),
  });
}

/* ----------------------------------------------------- version allocation */

function parseVersion(version: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (match === null) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function allocateNextVersion(versions: Iterable<string>): string {
  let best: [number, number, number] | null = null;
  for (const version of versions) {
    const parsed = parseVersion(version);
    if (parsed === null) continue;
    if (
      best === null ||
      parsed[0] > best[0] ||
      (parsed[0] === best[0] && parsed[1] > best[1]) ||
      (parsed[0] === best[0] && parsed[1] === best[1] && parsed[2] > best[2])
    ) {
      best = parsed;
    }
  }
  if (best === null) return "1.0.0";
  return `${best[0]}.${best[1] + 1}.0`;
}

function viewerScopeForScope(scope: LibraryScope): LibraryViewerScope {
  if (scope.kind === "project") return { projectId: scope.projectId };
  if (scope.kind === "workspace") return { workspaceId: scope.workspaceId };
  return {};
}

function versionsForId(library: LocalAssetLibrary, id: string): Set<string> {
  const versions = new Set<string>();
  for (const record of library.listInstallRecords()) {
    if (record.pin.id === id) versions.add(record.pin.version);
  }
  return versions;
}

/**
 * Allocate the next immutable version for `id` (`1.0.0` -> `1.1.0` -> `1.2.0`).
 * Existing versions are read from the persisted install facts AND every catalog
 * scope visible to the candidate, so a retry/restart cannot reuse a version that
 * is already bound to a different digest.
 */
export function allocateNextLibraryVersion(
  library: LocalAssetLibrary,
  id: string,
  viewerScope?: LibraryViewerScope,
): string {
  const versions = versionsForId(library, id);
  const scopes: LibraryViewerScope[] = [{}, ...(viewerScope !== undefined ? [viewerScope] : [])];
  for (const scope of scopes) {
    for (const envelope of library.listCatalog({ includeDeprecated: true, viewerScope: scope })) {
      if (envelope.pin.id === id) versions.add(envelope.pin.version);
    }
  }
  return allocateNextVersion(versions);
}

function findPinByDigest(
  library: LocalAssetLibrary,
  id: string,
  digest: string,
  viewerScope: LibraryViewerScope,
): LibraryItemPin | null {
  for (const record of library.listInstallRecords()) {
    if (record.pin.id === id && record.pin.digest === digest) return record.pin;
  }
  for (const envelope of library.listCatalog({ includeDeprecated: true, viewerScope })) {
    if (envelope.pin.id === id && envelope.pin.digest === digest) return envelope.pin;
  }
  return null;
}

/* ------------------------------------------------ frozen-fact extraction */

function normalizeScope(value: unknown): LibraryScope | null {
  if (!isRecord(value)) return null;
  if (value["kind"] === "global") return { kind: "global" };
  if (value["kind"] === "workspace" && typeof value["workspaceId"] === "string") {
    return { kind: "workspace", workspaceId: value["workspaceId"] };
  }
  if (value["kind"] === "project" && typeof value["projectId"] === "string") {
    return { kind: "project", projectId: value["projectId"] };
  }
  return null;
}

function normalizeDependencies(value: unknown): LibraryDependencyRef[] {
  if (!Array.isArray(value)) return [];
  const byRef = new Map<string, LibraryDependencyRef>();
  for (const item of value) {
    if (!isRecord(item) || typeof item["ref"] !== "string" || item["ref"].length === 0) continue;
    const ref = item["ref"];
    const scope = normalizeScope(item["scope"]) ?? { kind: "global" };
    const role =
      typeof item["role"] === "string" && DEPENDENCY_ROLES.has(item["role"])
        ? (item["role"] as LibraryDependencyRef["role"])
        : "asset";
    const license =
      typeof item["license"] === "string" && item["license"].length > 0
        ? item["license"]
        : "unknown";
    const byteSize = typeof item["byteSize"] === "number" ? item["byteSize"] : undefined;
    const mediaType =
      typeof item["mediaType"] === "string" && item["mediaType"].length > 0
        ? item["mediaType"]
        : undefined;
    byRef.set(ref, {
      ref,
      scope,
      role,
      license,
      ...(byteSize !== undefined ? { byteSize } : {}),
      ...(mediaType !== undefined ? { mediaType } : {}),
    });
  }
  return [...byRef.values()];
}

function normalizeInvocation(raw: unknown): CapabilityInvocationEntity | null {
  if (!isRecord(raw)) return null;
  const capabilityId = raw["capabilityId"];
  if (typeof capabilityId !== "string" || capabilityId.length === 0) return null;
  const params = isRecord(raw["params"]) ? { ...raw["params"] } : {};
  const time = raw["time"];
  const seedPolicy = raw["seedPolicy"];
  return {
    capabilityId,
    version: typeof raw["version"] === "string" ? raw["version"] : "1",
    ...(typeof raw["instanceId"] === "string" ? { instanceId: raw["instanceId"] } : {}),
    ...(typeof raw["groupId"] === "string" ? { groupId: raw["groupId"] } : {}),
    ...(seedPolicy === "legacy-index" || seedPolicy === "instance-id-v1" ? { seedPolicy } : {}),
    ...(typeof raw["target"] === "string" ? { target: raw["target"] } : {}),
    params,
    ...(isRecord(time) && typeof time["atFrame"] === "number"
      ? {
          time: {
            atFrame: Math.trunc(time["atFrame"]),
            ...(typeof time["durationInFrames"] === "number"
              ? { durationInFrames: Math.trunc(time["durationInFrames"]) }
              : {}),
          },
        }
      : {}),
    ...(typeof raw["seed"] === "number" ? { seed: raw["seed"] } : {}),
  };
}

function collectInvocations(resolved: Record<string, unknown>): CapabilityInvocationEntity[] {
  const direct = resolved["capability"] ?? resolved["invocations"];
  if (Array.isArray(direct)) {
    return direct
      .map(normalizeInvocation)
      .filter((value): value is CapabilityInvocationEntity => value !== null);
  }
  // Sequence plans carry one entry per shot. A single-shot composition is a
  // valid recipe source; a true multi-shot recipe is P2 and is not auto-minted.
  const shots = resolved["shots"];
  if (Array.isArray(shots) && shots.length === 1 && isRecord(shots[0])) {
    const capability = shots[0]["capability"];
    if (Array.isArray(capability)) {
      return capability
        .map(normalizeInvocation)
        .filter((value): value is CapabilityInvocationEntity => value !== null);
    }
  }
  return [];
}

interface SourceBindingFacts {
  readonly bindingRef: string | null;
  readonly pin: LibraryItemPin | null;
  readonly provenance: LibraryProvenance | null;
  readonly dependencies: readonly LibraryDependencyRef[];
  readonly scope: LibraryScope | undefined;
}

function readSourceBindingFacts(
  byteStore: ReturnType<typeof createCasByteStore>,
  library: LocalAssetLibrary,
  resolved: Record<string, unknown>,
  invocations: readonly CapabilityInvocationEntity[],
): SourceBindingFacts {
  const bindingRef = resolved["libraryBindingRef"];
  if (typeof bindingRef !== "string" || !isCasHash(bindingRef)) {
    return { bindingRef: null, pin: null, provenance: null, dependencies: [], scope: undefined };
  }

  let document: unknown;
  try {
    document = readCasJson(byteStore, bindingRef);
  } catch (error) {
    throw new LibraryError(
      "LIBRARY_INVALID_INPUT",
      `frozen library binding ${bindingRef} is unreadable: ${asError(error).message}`,
    );
  }
  if (
    !isRecord(document) ||
    document["schemaVersion"] !== 1 ||
    !Array.isArray(document["groups"])
  ) {
    throw new LibraryError(
      "LIBRARY_INVALID_INPUT",
      `frozen library binding ${bindingRef} is not a schemaVersion 1 binding document.`,
    );
  }

  const groups = document["groups"].filter(isRecord);
  const instanceIds = new Set(
    invocations
      .map((invocation) => invocation.instanceId)
      .filter((value): value is string => typeof value === "string"),
  );
  let group: Record<string, unknown> | undefined;
  let bestOverlap = -1;
  for (const candidate of groups) {
    const groupInstances = Array.isArray(candidate["instanceIds"])
      ? candidate["instanceIds"].filter((value): value is string => typeof value === "string")
      : [];
    const overlap = groupInstances.filter((value) => instanceIds.has(value)).length;
    if (group === undefined || overlap > bestOverlap) {
      group = candidate;
      bestOverlap = overlap;
    }
  }
  if (group === undefined) {
    return { bindingRef, pin: null, provenance: null, dependencies: [], scope: undefined };
  }

  const rawPin = group["pin"];
  const pin: LibraryItemPin | null =
    isRecord(rawPin) &&
    typeof rawPin["id"] === "string" &&
    typeof rawPin["version"] === "string" &&
    typeof rawPin["digest"] === "string"
      ? { id: rawPin["id"], version: rawPin["version"], digest: rawPin["digest"] }
      : null;

  const rawProvenance = group["provenance"];
  const provenance: LibraryProvenance | null =
    isRecord(rawProvenance) &&
    typeof rawProvenance["sourceUrl"] === "string" &&
    typeof rawProvenance["upstreamRef"] === "string" &&
    typeof rawProvenance["license"] === "string" &&
    typeof rawProvenance["attribution"] === "string"
      ? {
          sourceUrl: rawProvenance["sourceUrl"],
          upstreamRef: rawProvenance["upstreamRef"],
          license: rawProvenance["license"],
          attribution: rawProvenance["attribution"],
          ...(typeof rawProvenance["converterBuild"] === "string"
            ? { converterBuild: rawProvenance["converterBuild"] }
            : {}),
          ...(typeof rawProvenance["sourceRunId"] === "string"
            ? { sourceRunId: rawProvenance["sourceRunId"] }
            : {}),
          ...(typeof rawProvenance["sourceAttemptId"] === "string"
            ? { sourceAttemptId: rawProvenance["sourceAttemptId"] }
            : {}),
        }
      : null;

  const dependencyLock = group["dependencyLock"];
  const dependencies = isRecord(dependencyLock)
    ? normalizeDependencies(dependencyLock["dependencies"])
    : [];

  let scope: LibraryScope | undefined;
  if (pin !== null) {
    const record = library
      .listInstallRecords()
      .find(
        (candidate) =>
          candidate.pin.id === pin.id &&
          candidate.pin.version === pin.version &&
          candidate.pin.digest === pin.digest,
      );
    if (record !== undefined) {
      scope = record.scope;
    } else {
      const pkg = library.getPackage(pin);
      if (pkg !== null) scope = libraryPackageScope(pkg);
    }
  }

  return { bindingRef, pin, provenance, dependencies, scope };
}

function resolveProvenance(args: {
  readonly base: LibraryProvenance | null;
  readonly projectId: string;
  readonly shotId: string;
  readonly runId: string;
  readonly attemptId: string;
  readonly extractorBuild: string;
}): LibraryProvenance {
  // Preserving an existing `sourceRunId`/`sourceAttemptId` is what makes an
  // unchanged re-use of an auto-extracted pin digest-identical (`no-change`).
  const sourceRunId = args.base?.sourceRunId ?? args.runId;
  const sourceAttemptId = args.base?.sourceAttemptId ?? args.attemptId;
  if (args.base !== null) {
    return {
      sourceUrl: args.base.sourceUrl,
      upstreamRef: args.base.upstreamRef,
      license: args.base.license,
      attribution: args.base.attribution,
      ...(args.base.converterBuild !== undefined
        ? { converterBuild: args.base.converterBuild }
        : {}),
      sourceRunId,
      sourceAttemptId,
    };
  }
  return {
    sourceUrl: `project://${args.projectId}/shot/${args.shotId}`,
    upstreamRef: `run:${args.runId}`,
    license: "own-work",
    attribution: `Auto-extracted from production run ${args.runId}`,
    converterBuild: args.extractorBuild,
    sourceRunId,
    sourceAttemptId,
  };
}

function requiredScopeFromDependencies(
  dependencies: readonly LibraryDependencyRef[],
  projectId: string,
): LibraryScope {
  let scope: LibraryScope = { kind: "global" };
  for (const dependency of dependencies) {
    if (dependency.scope.kind === "global") continue;
    if (dependency.scope.kind === "project") {
      if (scope.kind === "global") {
        scope = dependency.scope;
      } else if (scope.kind !== "project" || scope.projectId !== dependency.scope.projectId) {
        throw new LibraryError(
          "LIBRARY_SCOPE_VIOLATION",
          `dependency ${dependency.ref} is project-scoped to ${dependency.scope.projectId}, which conflicts with the candidate scope ${scope.kind}.`,
        );
      }
      continue;
    }
    if (scope.kind === "global") {
      scope = dependency.scope;
    } else if (scope.kind !== "workspace" || scope.workspaceId !== dependency.scope.workspaceId) {
      throw new LibraryError(
        "LIBRARY_SCOPE_VIOLATION",
        `dependency ${dependency.ref} is workspace-scoped to ${dependency.scope.workspaceId}, which conflicts with the candidate scope ${scope.kind}.`,
      );
    }
  }
  // A project-scoped dependency that belongs to another project cannot be
  // consumed by this run's project at all.
  if (scope.kind === "project" && scope.projectId !== projectId) {
    throw new LibraryError(
      "LIBRARY_SCOPE_VIOLATION",
      `project-private dependency belongs to ${scope.projectId}, not the producing project ${projectId}.`,
    );
  }
  return scope;
}

function combineScopes(source: LibraryScope | undefined, required: LibraryScope): LibraryScope {
  if (source === undefined || source.kind === "global") return required;
  if (required.kind === "global") return source;
  if (
    source.kind === "project" &&
    required.kind === "project" &&
    source.projectId === required.projectId
  ) {
    return source;
  }
  if (
    source.kind === "workspace" &&
    required.kind === "workspace" &&
    source.workspaceId === required.workspaceId
  ) {
    return source;
  }
  throw new LibraryError(
    "LIBRARY_SCOPE_VIOLATION",
    `the source pin scope (${source.kind}) and the frozen dependency scope (${required.kind}) cannot be combined into one honest candidate scope.`,
  );
}

function resolveRequestedScope(
  requested: LibraryScope | undefined,
  safe: LibraryScope,
): LibraryScope {
  if (requested === undefined) return safe;
  if (safe.kind === "global") return requested;
  const same =
    (safe.kind === "project" &&
      requested.kind === "project" &&
      requested.projectId === safe.projectId) ||
    (safe.kind === "workspace" &&
      requested.kind === "workspace" &&
      requested.workspaceId === safe.workspaceId);
  if (!same) {
    throw new LibraryError(
      "LIBRARY_SCOPE_VIOLATION",
      `refusing to promote the extracted candidate from ${safe.kind} scope to ${requested.kind} scope: the frozen dependencies do not authorize it.`,
    );
  }
  return requested;
}

function logicalIdFor(sourcePin: LibraryItemPin | null, projectId: string, shotId: string): string {
  if (sourcePin !== null) return sourcePin.id;
  return `auto.${slugSegment(projectId)}.${slugSegment(shotId)}`;
}

function shotIdOf(resolved: Record<string, unknown>, run: ProductionRunRecord): string {
  const shotId = resolved["shotId"];
  if (typeof shotId === "string" && shotId.length > 0) return shotId;
  return run.runId;
}

/* ---------------------------------------------------------- evidence facts */

function readable(reader: (ref: string) => Uint8Array | null, ref: string): boolean {
  try {
    const bytes = reader(ref);
    return bytes !== null && bytes.byteLength > 0;
  } catch {
    return false;
  }
}

function collectEvidenceRefs(args: {
  readonly store: ReturnType<typeof createProductionStore>;
  readonly byteStore: ReturnType<typeof createCasByteStore>;
  readonly runId: string;
  readonly attempt: ProductionAttemptRecord;
  readonly result: Record<string, unknown>;
  readonly reader: (ref: string) => Uint8Array | null;
}): string[] {
  const evidence = new Set<string>();
  const deliverables = new Set<string>();
  const add = (target: Set<string>, value: unknown) => {
    if (typeof value !== "string" || !isCasHash(value)) return;
    if (!readable(args.reader, value)) return;
    target.add(value);
  };

  for (const entry of args.store.listRunRetentionRefs(args.runId)) {
    if (entry.retentionClass !== "required_original") continue;
    if (entry.role === "evidence") add(evidence, entry.objectRef);
    else if (entry.role === "deliverable") add(deliverables, entry.objectRef);
  }

  const resultEvidence = args.result["evidenceRefs"];
  if (Array.isArray(resultEvidence)) {
    for (const value of resultEvidence) add(evidence, value);
  }

  // The frozen result stage records its own closure. Reading it (instead of the
  // live shot) keeps the proof bound to what the archived run actually declared.
  const resultRetention = args.result["retentionEntries"];
  if (Array.isArray(resultRetention)) {
    for (const entry of resultRetention) {
      if (!isRecord(entry) || typeof entry["objectRef"] !== "string") continue;
      if (entry["role"] === "evidence") add(evidence, entry["objectRef"]);
      else if (entry["role"] === "deliverable") add(deliverables, entry["objectRef"]);
    }
  }

  const manifestRef = args.attempt.resultManifestRef;
  if (typeof manifestRef === "string" && isCasHash(manifestRef)) {
    try {
      const manifest = readCasJson(args.byteStore, manifestRef);
      if (isRecord(manifest)) {
        const manifestEvidence = manifest["evidenceRefs"];
        if (Array.isArray(manifestEvidence)) {
          for (const value of manifestEvidence) add(evidence, value);
        }
        add(deliverables, manifest["deliverableRef"]);
      }
    } catch {
      // The archive already verified the required closure; an unreadable
      // manifest only means no extra evidence candidate from this source.
    }
  }

  return [...(evidence.size > 0 ? evidence : deliverables)];
}

/* ------------------------------------------------------------ checkpoints */

function parseCheckpoint(raw: string): ExtractionCheckpointV1 {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new LibraryError(
      "LIBRARY_INVALID_INPUT",
      `extraction checkpoint is not JSON: ${asError(error).message}`,
    );
  }
  if (
    !isRecord(parsed) ||
    parsed["schemaVersion"] !== 1 ||
    typeof parsed["logicalId"] !== "string" ||
    typeof parsed["version"] !== "string" ||
    typeof parsed["digest"] !== "string" ||
    !isRecord(parsed["candidate"]) ||
    !isRecord(parsed["scope"]) ||
    !Array.isArray(parsed["evidenceRefs"])
  ) {
    throw new LibraryError("LIBRARY_INVALID_INPUT", "extraction checkpoint is malformed.");
  }
  return parsed as unknown as ExtractionCheckpointV1;
}

function summaryFromTask(
  task: ExtractionOutboxTask,
  fallbackReason?: string,
): ExtractionTaskSummary {
  let pin: LibraryItemPin | undefined;
  if (task.candidatePinJson !== null) {
    try {
      const parsed = JSON.parse(task.candidatePinJson) as unknown;
      if (
        isRecord(parsed) &&
        typeof parsed["id"] === "string" &&
        typeof parsed["version"] === "string" &&
        typeof parsed["digest"] === "string"
      ) {
        pin = { id: parsed["id"], version: parsed["version"], digest: parsed["digest"] };
      }
    } catch {
      pin = undefined;
    }
  }
  return {
    taskId: task.taskId,
    runId: task.runId,
    attemptId: task.attemptId,
    status: task.status,
    published: task.status === "published",
    noChange: task.status === "no-change",
    ...(pin !== undefined ? { pin } : {}),
    ...(task.candidateDigest !== null ? { digest: task.candidateDigest } : {}),
    ...(task.error !== null
      ? { reason: task.error }
      : fallbackReason !== undefined
        ? { reason: fallbackReason }
        : {}),
  };
}

function markDiagnosticOnly(
  outbox: ExtractionOutboxStore,
  task: ExtractionOutboxTask,
  reason: string,
): ExtractionTaskSummary {
  outbox.updateTask(task.taskId, { status: "diagnostic-only", error: reason });
  return summaryFromTask({ ...task, status: "diagnostic-only", error: reason });
}

/* ------------------------------------------------------------- worker core */

function runExtraction(
  deps: ProcessExtractionDeps,
  outbox: ExtractionOutboxStore,
  task: ExtractionOutboxTask,
): ExtractionTaskSummary {
  const store = createProductionStore(deps.connection, deps.casRoot);
  const run = store.getRunById(task.runId);
  const attempt = store.getAttemptById(task.attemptId);

  let checkpointPersisted = task.checkpointJson !== null;

  try {
    if (run === null || attempt === null) {
      throw new LibraryError(
        "LIBRARY_NOT_FOUND",
        `production run ${task.runId} or attempt ${task.attemptId} no longer exists.`,
      );
    }

    // Failed/cancelled/interrupted runs are archived for diagnosis only. They are
    // never turned into a recommended visual asset (RA-26).
    if (run.executionStatus !== "succeeded") {
      return markDiagnosticOnly(
        outbox,
        task,
        `production execution status is ${run.executionStatus}; the durable archive is retained for diagnostics only.`,
      );
    }

    if (task.status === "pending") {
      outbox.updateTask(task.taskId, { status: "extracting" });
    }

    const byteStore = createCasByteStore(deps.connection, deps.casRoot);
    const reader: (ref: string) => Uint8Array | null =
      deps.readCasObject ??
      ((ref) => {
        try {
          return byteStore.readObject(ref);
        } catch {
          return null;
        }
      });

    let checkpoint: ExtractionCheckpointV1 | null =
      task.checkpointJson !== null ? parseCheckpoint(task.checkpointJson) : null;

    if (checkpoint !== null) {
      const actualDigest = computeLibraryPayloadDigest(checkpoint.candidate);
      if (actualDigest !== checkpoint.digest) {
        throw new LibraryError(
          "LIBRARY_DIGEST_MISMATCH",
          `extraction checkpoint digest ${checkpoint.digest} does not match the persisted candidate payload ${actualDigest}.`,
        );
      }
      checkpointPersisted = true;
    }

    if (checkpoint === null) {
      const resolvedRef =
        attempt.resolvedRef ?? attempt.resolvedSnapshotRef ?? run.resolvedSnapshotRef;
      if (resolvedRef === null) {
        throw new LibraryError(
          "LIBRARY_INVALID_INPUT",
          `production run ${task.runId} has no frozen resolved plan to extract.`,
        );
      }
      const record = readCasJson(byteStore, resolvedRef);
      const resolved =
        isRecord(record) && isRecord(record["resolved"])
          ? (record["resolved"] as Record<string, unknown>)
          : isRecord(record)
            ? record
            : {};
      const invocations = collectInvocations(resolved);
      const content = buildRecipeContentFromInvocations(invocations);
      if (content === null) {
        return markDiagnosticOnly(
          outbox,
          task,
          "the frozen production plan carries no visual component invocations to publish.",
        );
      }

      const source = readSourceBindingFacts(byteStore, deps.assetLibrary, resolved, invocations);
      const frozenDependencies = normalizeDependencies(resolved["dependencies"]);
      const dependencies = frozenDependencies.length > 0 ? frozenDependencies : source.dependencies;

      const requiredScope = requiredScopeFromDependencies(dependencies, run.projectId);
      const declaredScope = combineScopes(source.scope, requiredScope);
      const scope = resolveRequestedScope(deps.requestedScope, declaredScope);

      const extractorBuild = deps.extractorBuild ?? EXTRACTION_EXTRACTOR_BUILD;
      const policyVersion = deps.policyVersion ?? EXTRACTION_POLICY_VERSION;
      const provenance = resolveProvenance({
        base: source.provenance,
        projectId: run.projectId,
        shotId: shotIdOf(resolved, run),
        runId: run.runId,
        attemptId: attempt.attemptId,
        extractorBuild,
      });
      const logicalId = logicalIdFor(source.pin, run.projectId, shotIdOf(resolved, run));
      const payload: LibraryPayloadV2 = {
        schemaVersion: 2,
        kind: "recipe",
        requires: deriveRecipeRequires(content.instances),
        dependencies,
        parameters: deriveRecipeParameterSlots(content.instances),
        content,
        provenance,
        declaredScope: scope,
        metadata: { extractorBuild, policyVersion },
      };
      const digest = computeLibraryPayloadDigest(payload);

      // RA-26: identical frozen content reuses the existing pin; no duplicate
      // version is minted and no second proof is produced.
      const existingPin = findPinByDigest(
        deps.assetLibrary,
        logicalId,
        digest,
        viewerScopeForScope(scope),
      );
      if (existingPin !== null) {
        outbox.updateTask(task.taskId, {
          status: "no-change",
          candidatePinJson: canonicalLibraryJson(existingPin),
          candidateDigest: digest,
          error: null,
        });
        store.updateReuseStatus({
          runId: run.runId,
          reuseStatus: "no-change",
          detail: { pin: existingPin, taskId: task.taskId },
        });
        return {
          taskId: task.taskId,
          runId: run.runId,
          attemptId: attempt.attemptId,
          status: "no-change",
          published: false,
          noChange: true,
          pin: existingPin,
          digest,
          sourceLibraryBindingRef: source.bindingRef,
          evidenceRefs: [],
        };
      }

      // The frozen result-stage snapshot is the second archived fact the worker
      // may consume; it is never the live shot.
      let resultSnapshot: Record<string, unknown> = {};
      if (attempt.resultRef !== null) {
        try {
          const parsed = readCasJson(byteStore, attempt.resultRef);
          if (isRecord(parsed)) resultSnapshot = parsed;
        } catch {
          resultSnapshot = {};
        }
      }
      const evidenceRefs = collectEvidenceRefs({
        store,
        byteStore,
        runId: run.runId,
        attempt,
        result: resultSnapshot,
        reader,
      });
      if (evidenceRefs.length === 0) {
        throw new LibraryError(
          "LIBRARY_PROOF_INVALID",
          `production run ${run.runId} has no readable evidence object to bind the candidate proof to.`,
        );
      }

      const version = allocateNextLibraryVersion(
        deps.assetLibrary,
        logicalId,
        viewerScopeForScope(scope),
      );
      checkpoint = {
        schemaVersion: 1,
        logicalId,
        version,
        digest,
        scope,
        candidate: payload,
        evidenceRefs,
        sourceRunId: provenance.sourceRunId ?? run.runId,
        sourceAttemptId: provenance.sourceAttemptId ?? attempt.attemptId,
        sourceLibraryBindingRef: source.bindingRef,
        extractorBuild,
        policyVersion,
        createdAt: nowIso(deps),
      };
      // Checkpoint FIRST, then publish: a crash after this row is durable resumes
      // with exactly this version/digest instead of allocating another one.
      outbox.updateTask(task.taskId, {
        status: "verifying",
        checkpointJson: canonicalLibraryJson(checkpoint),
        candidatePinJson: canonicalLibraryJson({
          id: checkpoint.logicalId,
          version: checkpoint.version,
          digest: checkpoint.digest,
        }),
        candidateDigest: checkpoint.digest,
        error: null,
      });
      checkpointPersisted = true;
    }

    deps.hooks?.beforePublish?.(checkpoint);

    const pin: LibraryItemPin = {
      id: checkpoint.logicalId,
      version: checkpoint.version,
      digest: checkpoint.digest,
    };
    const proofRef = putCasJson(byteStore, {
      kind: "library.extraction-proof",
      candidateDigest: checkpoint.digest,
      evidenceRefs: checkpoint.evidenceRefs,
      sourceRunId: checkpoint.sourceRunId,
      sourceAttemptId: checkpoint.sourceAttemptId,
      sourceLibraryBindingRef: checkpoint.sourceLibraryBindingRef,
      extractorBuild: checkpoint.extractorBuild,
      policyVersion: checkpoint.policyVersion,
      verifiedAt: checkpoint.createdAt,
    });

    const proof: LibraryVisualQaProof = {
      candidateDigest: checkpoint.digest,
      passed: true,
      checks: [
        "extracted-from-frozen-production-plan",
        `source-run:${checkpoint.sourceRunId}`,
        `source-attempt:${checkpoint.sourceAttemptId}`,
        ...(checkpoint.sourceLibraryBindingRef !== null
          ? [`source-library-binding:${checkpoint.sourceLibraryBindingRef}`]
          : []),
      ],
      verifiedAt: checkpoint.createdAt,
      evidenceRefs: checkpoint.evidenceRefs,
    };
    const envelope = {
      pin,
      kind: "recipe" as const,
      title: `${checkpoint.logicalId} (auto candidate)`,
      description: `Auto-extracted from production run ${checkpoint.sourceRunId} attempt ${checkpoint.sourceAttemptId}.`,
      tags: ["auto-extracted", "candidate", "recipe"],
      payload: checkpoint.candidate,
      proof,
    } satisfies AnyLibraryPublicationEnvelope;

    // RA-12/RA-18: a proof only counts when the referenced production evidence
    // bytes are actually readable and hash-match.
    const verdict = verifyLibraryProof(envelope, { readObject: reader });
    if (!verdict.verified) {
      throw new LibraryError(
        "LIBRARY_PROOF_INVALID",
        `extracted candidate proof did not verify: ${verdict.reason}`,
      );
    }

    deps.assetLibrary.publishPackage(envelope);
    // The candidate was extracted from a run this host actually executed, so the
    // exact component versions are known. Declare them unless the caller passes a
    // concrete host version (which still wins and can fail closed on a mismatch).
    const requiredComponentVersions = checkpoint.candidate.requires.componentVersions ?? {};
    const hostCompatibility: LibraryHostCompatibility = {
      adapters: deps.hostCompatibility?.adapters ?? ["remotion"],
      rigFamilies: deps.hostCompatibility?.rigFamilies ?? [],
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
    const installed = deps.assetLibrary.installPackage(
      pin,
      hostCompatibility,
      viewerScopeForScope(checkpoint.scope),
      { requireVerifiedProof: true, readCasObject: reader },
    );

    deps.hooks?.beforeAcknowledge?.(checkpoint, installed);

    outbox.updateTask(task.taskId, {
      status: "published",
      checkpointJson: canonicalLibraryJson(checkpoint),
      candidatePinJson: canonicalLibraryJson(pin),
      candidateDigest: checkpoint.digest,
      proofRef,
      error: null,
    });
    store.updateReuseStatus({
      runId: run.runId,
      reuseStatus: "published",
      detail: {
        pin,
        taskId: task.taskId,
        evidenceRefs: checkpoint.evidenceRefs,
        proofRef,
      },
    });
    try {
      deps.onLibraryItemInstalled?.(installed);
    } catch {
      // `find_recipe` for V2 reads the catalog directly; a legacy-registry hook
      // failure must never roll back an already-published exact pin.
    }

    return {
      taskId: task.taskId,
      runId: run.runId,
      attemptId: attempt.attemptId,
      status: "published",
      published: true,
      noChange: false,
      pin,
      digest: checkpoint.digest,
      envelope: installed,
      evidenceRefs: checkpoint.evidenceRefs,
      sourceLibraryBindingRef: checkpoint.sourceLibraryBindingRef,
    };
  } catch (error) {
    // Pre-checkpoint failures are terminal; post-checkpoint failures stay
    // resumable as `verifying` (this is exactly the crash-before-ack window).
    if (!checkpointPersisted && task.status !== "diagnostic-only") {
      try {
        outbox.updateTask(task.taskId, {
          status: "failed",
          error: asError(error).message,
        });
      } catch {
        // Preserve the actionable extraction error.
      }
    }
    throw error;
  }
}

/**
 * Process one persistent outbox task. Terminal tasks are returned idempotently;
 * failures before a checkpoint move the row to `failed`, while failures after
 * the checkpoint leave it resumable so a retry finishes with the SAME pin.
 */
export function processExtractionOutboxTask(
  deps: ProcessExtractionDeps,
  taskId: string,
): ExtractionTaskSummary {
  if (!taskId) {
    throw new LibraryError("LIBRARY_INVALID_INPUT", "taskId is required.");
  }
  const outbox = createExtractionOutboxStore(deps.connection);
  const task = outbox.getTask(taskId);
  if (task === null) {
    throw new LibraryError("LIBRARY_NOT_FOUND", `extraction outbox task ${taskId} does not exist.`);
  }
  if (!EXTRACTION_RESUMABLE_STATUSES.includes(task.status)) {
    return summaryFromTask(task);
  }
  return runExtraction(deps, outbox, task);
}

/**
 * Drain every resumable extraction task. A failure in one task never prevents
 * another task from being attempted; the failed task stays inspectable.
 */
export function drainExtractionOutbox(
  deps: ProcessExtractionDeps,
): readonly ExtractionTaskSummary[] {
  const outbox = createExtractionOutboxStore(deps.connection);
  const tasks = outbox.listTasks({ statuses: EXTRACTION_RESUMABLE_STATUSES });
  const results: ExtractionTaskSummary[] = [];
  for (const task of tasks) {
    try {
      results.push(processExtractionOutboxTask(deps, task.taskId));
    } catch (error) {
      const current = outbox.getTask(task.taskId);
      if (current !== null) {
        results.push(summaryFromTask(current, asError(error).message));
      }
    }
  }
  return Object.freeze(results);
}
