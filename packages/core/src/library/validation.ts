// S1 — strict, fail-closed validation for Library V2 (and a compatibility reader
// for V1). Every rejection is structured with the exact path and a stable code so
// the caller can refuse BEFORE any project write.
//
// V2 is a closed schema: unknown kinds, unknown nested fields, wrong parameter
// types/domains, free-form code/script keys, unregistered capability ids and
// mismatched envelope-vs-payload facts are all refused. Declared-but-not-yet-
// executable kinds are reported as `LIBRARY_KIND_NOT_READY`, never treated as
// ready.
//
// V1 validation is deliberately lenient: existing V1 packages must keep decoding
// (see `v1.ts`), and a capability this build does not implement is a
// review/compatibility concern, not a reason to reject the old bytes.

import { BUILTIN_PRIMITIVES } from "@motion/capability-runtime";

import {
  isContentComponentId,
  isVcgComponentId,
  validateContentComponentParams,
  validateVcgComponentParams,
  VCG_BLEND_MODES,
} from "../frame-component/index.js";
import { getComponentDescriptor } from "../frame-component/index.js";
import type { ComponentDescriptor } from "../frame-component/index.js";
import { DIRECTOR_SKILL_CODES, DIRECTOR_SKILL_STAGES } from "../director-skills/contract.js";
import { isArtStyleAlgorithmId, validateArtStyleParams } from "../style-algorithms/contract.js";

import {
  LIBRARY_DEPENDENCY_ROLES,
  LIBRARY_MEDIA_KINDS,
  LIBRARY_PARAMETER_TYPES,
  LIBRARY_SELECTION_ASPECTS,
  LIBRARY_SELECTION_ORIGIN_TIERS,
  LIBRARY_SELECTION_TEMPOS,
  LIBRARY_V2_KINDS,
  LIBRARY_V2_KIND_STATUS,
  type LibraryPackagePayload,
  type LibraryPayloadV2,
  type LibraryPublicationEnvelope,
  type LibraryPublicationEnvelopeV2,
  type LibraryScope,
  type LibraryV2Kind,
} from "./contract.js";
import { canonicalLibraryJson, computeLibraryPayloadDigest } from "./digest.js";

export const LIBRARY_VALIDATION_CODES = [
  "LIBRARY_INVALID_PAYLOAD",
  "LIBRARY_INVALID_ENVELOPE",
  "LIBRARY_UNKNOWN_KIND",
  "LIBRARY_KIND_NOT_READY",
  "LIBRARY_UNKNOWN_FIELD",
  "LIBRARY_MISSING_FIELD",
  "LIBRARY_INVALID_FIELD_TYPE",
  "LIBRARY_INVALID_PARAMETER_TYPE",
  "LIBRARY_INVALID_PARAMETER_VALUE",
  "LIBRARY_SCRIPT_STRING",
  "LIBRARY_UNREGISTERED_COMPONENT",
  "LIBRARY_COMPONENT_VERSION_MISMATCH",
  "LIBRARY_INVALID_SCOPE",
  "LIBRARY_INVALID_DEPENDENCY",
  "LIBRARY_INVALID_REQUIRES",
  "LIBRARY_INVALID_CONTENT",
  "LIBRARY_MISMATCHED_FIELD",
  "LIBRARY_DIGEST_MISMATCH",
  "LIBRARY_INVALID_PROOF",
  "LIBRARY_DUPLICATE_ID",
  "LIBRARY_INVALID_METADATA",
  "LIBRARY_RESOURCE_LIMIT",
] as const;

export type LibraryValidationCode = (typeof LIBRARY_VALIDATION_CODES)[number];

export interface LibraryValidationIssue {
  readonly path: string;
  readonly code: LibraryValidationCode;
  readonly message: string;
}

export interface LibraryValidationResult {
  readonly valid: boolean;
  readonly issues: readonly LibraryValidationIssue[];
}

type AddIssue = (path: string, code: LibraryValidationCode, message: string) => void;

/**
 * Declared V2 resource ceilings (RA-25 / A18). A payload that exceeds any
 * ceiling is refused with `LIBRARY_RESOURCE_LIMIT` — it is never truncated into
 * a smaller asset that would pretend to be the original.
 */
export const LIBRARY_RESOURCE_LIMITS = Object.freeze({
  maxPayloadBytes: 1_048_576,
  maxDepth: 32,
  maxNodes: 20_000,
  maxDependencies: 512,
  maxParameters: 128,
  maxInstancesPerList: 256,
  maxMediaDimension: 16_384,
} as const);

/** Built-in execution primitives (camera.move / transition) accepted as instances. */
const BUILTIN_PRIMITIVE_BY_ID = new Map(
  BUILTIN_PRIMITIVES.map((primitive) => [primitive.id, primitive]),
);

/**
 * Fail-closed resource checks. `false` means the payload must not be interpreted
 * any further (a pathological tree can otherwise make later recursive walkers
 * overflow before they can report an issue).
 */
function checkResourceLimits(value: Record<string, unknown>, add: AddIssue): boolean {
  interface PendingNode {
    readonly node: unknown;
    readonly depth: number;
    readonly path: string;
  }
  const stack: PendingNode[] = [{ node: value, depth: 0, path: "" }];
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.depth > LIBRARY_RESOURCE_LIMITS.maxDepth) {
      add(
        current.path,
        "LIBRARY_RESOURCE_LIMIT",
        `payload nesting depth exceeds ${LIBRARY_RESOURCE_LIMITS.maxDepth}`,
      );
      return false;
    }
    nodes += 1;
    if (nodes > LIBRARY_RESOURCE_LIMITS.maxNodes) {
      add(
        "",
        "LIBRARY_RESOURCE_LIMIT",
        `payload node count exceeds ${LIBRARY_RESOURCE_LIMITS.maxNodes}`,
      );
      return false;
    }
    const node = current.node;
    if (Array.isArray(node)) {
      for (let index = 0; index < node.length; index += 1) {
        stack.push({
          node: node[index],
          depth: current.depth + 1,
          path: `${current.path}[${index}]`,
        });
      }
    } else if (isRecord(node)) {
      for (const [key, item] of Object.entries(node)) {
        if (item === undefined) continue;
        stack.push({
          node: item,
          depth: current.depth + 1,
          path: joinPath(current.path, key),
        });
      }
    }
  }

  // The canonical text is the exact bytes that will be hashed/stored, so its
  // length is the honest package-size measurement (no truncation).
  const bytes = new TextEncoder().encode(canonicalLibraryJson(value)).byteLength;
  if (bytes > LIBRARY_RESOURCE_LIMITS.maxPayloadBytes) {
    add(
      "",
      "LIBRARY_RESOURCE_LIMIT",
      `payload is ${bytes} bytes; the maximum is ${LIBRARY_RESOURCE_LIMITS.maxPayloadBytes}`,
    );
    return false;
  }

  const dependencies = value["dependencies"];
  if (
    Array.isArray(dependencies) &&
    dependencies.length > LIBRARY_RESOURCE_LIMITS.maxDependencies
  ) {
    add(
      "dependencies",
      "LIBRARY_RESOURCE_LIMIT",
      `dependency count ${dependencies.length} exceeds ${LIBRARY_RESOURCE_LIMITS.maxDependencies}`,
    );
    return false;
  }
  const parameters = value["parameters"];
  if (Array.isArray(parameters) && parameters.length > LIBRARY_RESOURCE_LIMITS.maxParameters) {
    add(
      "parameters",
      "LIBRARY_RESOURCE_LIMIT",
      `parameter count ${parameters.length} exceeds ${LIBRARY_RESOURCE_LIMITS.maxParameters}`,
    );
    return false;
  }
  const content = value["content"];
  if (isRecord(content)) {
    for (const key of ["instances", "starterInstances", "introInstances", "outroInstances"]) {
      const instances = content[key];
      if (
        Array.isArray(instances) &&
        instances.length > LIBRARY_RESOURCE_LIMITS.maxInstancesPerList
      ) {
        add(
          `content.${key}`,
          "LIBRARY_RESOURCE_LIMIT",
          `instance count ${instances.length} exceeds ${LIBRARY_RESOURCE_LIMITS.maxInstancesPerList}`,
        );
        return false;
      }
    }
  }
  return true;
}

const CAS_ADDRESS = /^sha256:[0-9a-f]{64}$/;
const LIBRARY_PIN_KEY =
  /^[a-z0-9][a-z0-9._-]{0,79}@[a-z0-9][a-z0-9._-]{0,79}@sha256:[0-9a-f]{64}$/i;
const FLAT_TOKEN = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
const BUILD_IDENTIFIER = /^v?\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const MEDIA_TYPE = /^[a-z]+\/[a-z0-9][a-z0-9.+-]*$/i;
const COLOR = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgb|rgba|hsl|hsla)\([^()]*\))$/i;
const EXTERNAL_SCHEME = /^(?:https?|wss?|ftp|file):\/\//i;
const PATH_LIKE = /(?:^|[^0-9a-z_])(?:\/|\\|\.\.\/|\.\.\\|[a-z]:[\\/])/i;
const SCRIPT_LIKE =
  /<script|<\/script|javascript:|=>|\brequire\s*\(|\bfunction\s*\(|;\s*(?:rm|cat|curl|wget|sh|bash)\b/i;

/** Object keys that would imply executable content. Such keys are never data. */
const EXECUTABLE_KEYS: ReadonlySet<string> = new Set([
  "script",
  "scripts",
  "scripttext",
  "eval",
  "exec",
  "function",
  "fn",
  "expression",
  "sourcecode",
  "javascript",
  "code",
  "import",
  "require",
  "onload",
  "onclick",
  "onerror",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function joinPath(base: string, key: string): string {
  return base.length === 0 ? key : `${base}.${key}`;
}

function isFlatToken(value: unknown): value is string {
  return typeof value === "string" && FLAT_TOKEN.test(value) && !value.includes("..");
}

function isCasAddress(value: unknown): value is string {
  return typeof value === "string" && CAS_ADDRESS.test(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function sameValue(left: unknown, right: unknown): boolean {
  return canonicalLibraryJson(left) === canonicalLibraryJson(right);
}

function checkExactKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  add: AddIssue,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) {
      add(
        joinPath(path, key),
        "LIBRARY_UNKNOWN_FIELD",
        `field ${JSON.stringify(key)} is not allowed here`,
      );
    }
  }
}

function checkString(
  value: unknown,
  path: string,
  add: AddIssue,
  options: { readonly allowEmpty?: boolean; readonly maxLength?: number } = {},
): value is string {
  if (typeof value !== "string") {
    add(path, "LIBRARY_INVALID_FIELD_TYPE", `${path} must be a string`);
    return false;
  }
  if (options.allowEmpty !== true && value.length === 0) {
    add(path, "LIBRARY_INVALID_FIELD_TYPE", `${path} must not be empty`);
    return false;
  }
  if (options.maxLength !== undefined && value.length > options.maxLength) {
    add(path, "LIBRARY_INVALID_FIELD_TYPE", `${path} exceeds the maximum length`);
    return false;
  }
  return true;
}

function checkStringArray(value: unknown, path: string, add: AddIssue): value is string[] {
  if (!Array.isArray(value)) {
    add(path, "LIBRARY_INVALID_FIELD_TYPE", `${path} must be an array of strings`);
    return false;
  }
  let ok = true;
  value.forEach((item, index) => {
    if (typeof item !== "string") {
      add(`${path}[${index}]`, "LIBRARY_INVALID_FIELD_TYPE", `${path}[${index}] must be a string`);
      ok = false;
    }
  });
  return ok;
}

/** Reject executable keys and non-JSON values anywhere in a pure-data payload. */
function scanForExecutableContent(value: unknown, path: string, add: AddIssue): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanForExecutableContent(item, `${path}[${index}]`, add));
    return;
  }
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      const itemPath = joinPath(path, key);
      if (EXECUTABLE_KEYS.has(key.toLowerCase())) {
        add(
          itemPath,
          "LIBRARY_SCRIPT_STRING",
          `${itemPath} is not allowed: data payloads carry no executable code`,
        );
      }
      scanForExecutableContent(item, itemPath, add);
    }
    return;
  }
  if (value === undefined || typeof value === "function" || typeof value === "symbol") {
    add(path, "LIBRARY_INVALID_FIELD_TYPE", `${path} must be JSON data, not ${typeof value}`);
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    add(path, "LIBRARY_INVALID_FIELD_TYPE", `${path} must be a finite number`);
  }
}

function checkScriptLike(value: string, path: string, add: AddIssue): void {
  if (SCRIPT_LIKE.test(value)) {
    add(path, "LIBRARY_SCRIPT_STRING", `${path} must not be a script/code string`);
  }
}

function checkNoPathLike(value: string, path: string, add: AddIssue): void {
  if (EXTERNAL_SCHEME.test(value) || value.startsWith("//") || PATH_LIKE.test(value)) {
    add(path, "LIBRARY_INVALID_PARAMETER_VALUE", `${path} must not be a path or network URL`);
  }
}

/* --------------------------------------------------------------- primitives */

function validateScope(value: unknown, path: string, add: AddIssue): value is LibraryScope {
  if (!isRecord(value)) {
    add(path, "LIBRARY_INVALID_SCOPE", `${path} must be a scope object`);
    return false;
  }
  const kind = value["kind"];
  if (kind === "global") {
    checkExactKeys(value, ["kind"], path, add);
    return true;
  }
  if (kind === "workspace") {
    checkExactKeys(value, ["kind", "workspaceId"], path, add);
    if (!isFlatToken(value["workspaceId"])) {
      add(`${path}.workspaceId`, "LIBRARY_INVALID_SCOPE", `${path}.workspaceId must be a token`);
      return false;
    }
    return true;
  }
  if (kind === "project") {
    checkExactKeys(value, ["kind", "projectId"], path, add);
    if (!isFlatToken(value["projectId"])) {
      add(`${path}.projectId`, "LIBRARY_INVALID_SCOPE", `${path}.projectId must be a token`);
      return false;
    }
    return true;
  }
  add(`${path}.kind`, "LIBRARY_INVALID_SCOPE", `${path}.kind must be global, workspace or project`);
  return false;
}

const PROVENANCE_KEYS = [
  "sourceUrl",
  "upstreamRef",
  "license",
  "attribution",
  "converterBuild",
  "sourceRunId",
  "sourceAttemptId",
] as const;

function validateProvenance(value: unknown, path: string, add: AddIssue): boolean {
  if (!isRecord(value)) {
    add(path, "LIBRARY_INVALID_FIELD_TYPE", `${path} must be a provenance object`);
    return false;
  }
  checkExactKeys(value, PROVENANCE_KEYS, path, add);
  let ok = true;
  for (const key of ["sourceUrl", "upstreamRef", "license", "attribution"] as const) {
    if (!checkString(value[key], `${path}.${key}`, add)) ok = false;
  }
  for (const key of ["converterBuild", "sourceRunId", "sourceAttemptId"] as const) {
    const item = value[key];
    if (item !== undefined && !checkString(item, `${path}.${key}`, add)) ok = false;
  }
  return ok;
}

function validateDependency(value: unknown, path: string, add: AddIssue): boolean {
  if (!isRecord(value)) {
    add(path, "LIBRARY_INVALID_DEPENDENCY", `${path} must be a dependency object`);
    return false;
  }
  checkExactKeys(value, ["ref", "scope", "role", "license", "byteSize", "mediaType"], path, add);
  let ok = true;
  const ref = value["ref"];
  if (typeof ref !== "string" || (!isCasAddress(ref) && !LIBRARY_PIN_KEY.test(ref))) {
    add(`${path}.ref`, "LIBRARY_INVALID_DEPENDENCY", `${path}.ref must be a CAS address or pin`);
    ok = false;
  }
  if (!validateScope(value["scope"], `${path}.scope`, add)) ok = false;
  if (
    typeof value["role"] !== "string" ||
    !(LIBRARY_DEPENDENCY_ROLES as readonly string[]).includes(value["role"])
  ) {
    add(
      `${path}.role`,
      "LIBRARY_INVALID_DEPENDENCY",
      `${path}.role must be one of ${JSON.stringify(LIBRARY_DEPENDENCY_ROLES)}`,
    );
    ok = false;
  }
  if (!checkString(value["license"], `${path}.license`, add)) ok = false;
  const byteSize = value["byteSize"];
  if (byteSize !== undefined && !isPositiveInteger(byteSize)) {
    add(
      `${path}.byteSize`,
      "LIBRARY_INVALID_DEPENDENCY",
      `${path}.byteSize must be a positive integer`,
    );
    ok = false;
  }
  const mediaType = value["mediaType"];
  if (mediaType !== undefined) {
    if (typeof mediaType !== "string" || !MEDIA_TYPE.test(mediaType)) {
      add(
        `${path}.mediaType`,
        "LIBRARY_INVALID_DEPENDENCY",
        `${path}.mediaType must be a MIME type`,
      );
      ok = false;
    }
  }
  return ok;
}

function validateRequiresV2(value: unknown, path: string, add: AddIssue): boolean {
  if (!isRecord(value)) {
    add(path, "LIBRARY_INVALID_REQUIRES", `${path} must be a requires object`);
    return false;
  }
  checkExactKeys(
    value,
    [
      "adapterId",
      "minAdapterBuild",
      "componentVersions",
      "rigFamily",
      "requiredFeatures",
      "schemaVersion",
    ],
    path,
    add,
  );
  let ok = true;
  if (!checkString(value["adapterId"], `${path}.adapterId`, add)) ok = false;
  const minAdapterBuild = value["minAdapterBuild"];
  if (minAdapterBuild !== undefined) {
    if (typeof minAdapterBuild !== "string" || !BUILD_IDENTIFIER.test(minAdapterBuild)) {
      add(
        `${path}.minAdapterBuild`,
        "LIBRARY_INVALID_REQUIRES",
        `${path}.minAdapterBuild must be a numeric/semver build string`,
      );
      ok = false;
    }
  }
  const componentVersions = value["componentVersions"];
  if (componentVersions !== undefined) {
    if (!isRecord(componentVersions)) {
      add(
        `${path}.componentVersions`,
        "LIBRARY_INVALID_REQUIRES",
        `${path}.componentVersions must be an object`,
      );
      ok = false;
    } else {
      for (const [capabilityId, version] of Object.entries(componentVersions)) {
        if (getComponentDescriptor(capabilityId) === null) {
          add(
            `${path}.componentVersions.${capabilityId}`,
            "LIBRARY_UNREGISTERED_COMPONENT",
            `${capabilityId} is not a registered component`,
          );
          ok = false;
        }
        if (typeof version !== "string" || !FLAT_TOKEN.test(version)) {
          add(
            `${path}.componentVersions.${capabilityId}`,
            "LIBRARY_INVALID_REQUIRES",
            `${path}.componentVersions.${capabilityId} must be a version token`,
          );
          ok = false;
        }
      }
    }
  }
  const rigFamily = value["rigFamily"];
  if (rigFamily !== undefined && !isFlatToken(rigFamily)) {
    add(`${path}.rigFamily`, "LIBRARY_INVALID_REQUIRES", `${path}.rigFamily must be a token`);
    ok = false;
  }
  const requiredFeatures = value["requiredFeatures"];
  if (requiredFeatures !== undefined) {
    if (!checkStringArray(requiredFeatures, `${path}.requiredFeatures`, add)) {
      ok = false;
    } else {
      requiredFeatures.forEach((feature, index) => {
        if (!isFlatToken(feature)) {
          add(
            `${path}.requiredFeatures[${index}]`,
            "LIBRARY_INVALID_REQUIRES",
            `${path}.requiredFeatures[${index}] must be a feature token`,
          );
          ok = false;
        }
      });
    }
  }
  const schemaVersion = value["schemaVersion"];
  if (schemaVersion !== undefined && !isPositiveInteger(schemaVersion)) {
    add(
      `${path}.schemaVersion`,
      "LIBRARY_INVALID_REQUIRES",
      `${path}.schemaVersion must be a positive integer`,
    );
    ok = false;
  }
  return ok;
}

const PARAMETER_SLOT_KEYS = [
  "name",
  "type",
  "required",
  "defaultValue",
  "enum",
  "min",
  "max",
  "description",
] as const;

function validateParameterSlot(value: unknown, path: string, add: AddIssue): boolean {
  if (!isRecord(value)) {
    add(path, "LIBRARY_INVALID_PARAMETER_VALUE", `${path} must be a parameter slot`);
    return false;
  }
  checkExactKeys(value, PARAMETER_SLOT_KEYS, path, add);
  let ok = true;
  if (!isFlatToken(value["name"])) {
    add(`${path}.name`, "LIBRARY_INVALID_PARAMETER_VALUE", `${path}.name must be a token`);
    ok = false;
  }
  const type = value["type"];
  if (typeof type !== "string" || !(LIBRARY_PARAMETER_TYPES as readonly string[]).includes(type)) {
    add(
      `${path}.type`,
      "LIBRARY_INVALID_PARAMETER_TYPE",
      `${path}.type must be one of ${JSON.stringify(LIBRARY_PARAMETER_TYPES)}`,
    );
    ok = false;
  }
  if (value["required"] !== undefined && typeof value["required"] !== "boolean") {
    add(`${path}.required`, "LIBRARY_INVALID_PARAMETER_VALUE", `${path}.required must be boolean`);
    ok = false;
  }
  const enumValues = value["enum"];
  if (type === "enum") {
    if (!checkStringArray(enumValues, `${path}.enum`, add)) {
      ok = false;
    } else if (enumValues.length === 0) {
      add(`${path}.enum`, "LIBRARY_INVALID_PARAMETER_VALUE", `${path}.enum must be non-empty`);
      ok = false;
    }
  } else if (enumValues !== undefined) {
    add(
      `${path}.enum`,
      "LIBRARY_INVALID_PARAMETER_VALUE",
      `${path}.enum is only valid for an enum parameter`,
    );
    ok = false;
  }
  const min = value["min"];
  const max = value["max"];
  if (min !== undefined && (typeof min !== "number" || !Number.isFinite(min))) {
    add(`${path}.min`, "LIBRARY_INVALID_PARAMETER_VALUE", `${path}.min must be a finite number`);
    ok = false;
  }
  if (max !== undefined && (typeof max !== "number" || !Number.isFinite(max))) {
    add(`${path}.max`, "LIBRARY_INVALID_PARAMETER_VALUE", `${path}.max must be a finite number`);
    ok = false;
  }
  if (typeof min === "number" && typeof max === "number" && min > max) {
    add(`${path}.min`, "LIBRARY_INVALID_PARAMETER_VALUE", `${path}.min must not exceed max`);
    ok = false;
  }
  if (type !== "number" && (min !== undefined || max !== undefined)) {
    add(
      `${path}.min`,
      "LIBRARY_INVALID_PARAMETER_VALUE",
      `${path}.min/max are only valid for a number parameter`,
    );
    ok = false;
  }
  const defaultValue = value["defaultValue"];
  if (defaultValue !== undefined && !defaultValueMatches(type, defaultValue, enumValues)) {
    add(
      `${path}.defaultValue`,
      "LIBRARY_INVALID_PARAMETER_TYPE",
      `${path}.defaultValue does not match type ${JSON.stringify(type)}`,
    );
    ok = false;
  }
  if (value["description"] !== undefined) {
    if (!checkString(value["description"], `${path}.description`, add)) ok = false;
  }
  return ok;
}

function defaultValueMatches(type: unknown, value: unknown, enumValues: unknown): boolean {
  switch (type) {
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "string":
    case "color":
      return typeof value === "string";
    case "enum":
      return typeof value === "string" && Array.isArray(enumValues) && enumValues.includes(value);
    case "asset-ref":
      return isCasAddress(value);
    default:
      return false;
  }
}

/* --------------------------------------------------------- component params */

function mapComponentIssueCode(code: string): LibraryValidationCode {
  if (code.includes("SCRIPT")) return "LIBRARY_SCRIPT_STRING";
  if (code.includes("TYPE")) return "LIBRARY_INVALID_PARAMETER_TYPE";
  if (code.includes("UNKNOWN_COMPONENT")) return "LIBRARY_UNREGISTERED_COMPONENT";
  return "LIBRARY_INVALID_PARAMETER_VALUE";
}

function appendComponentIssues(
  basePath: string,
  issues: readonly { readonly path: string; readonly code: string; readonly message: string }[],
  add: AddIssue,
): void {
  for (const issue of issues) {
    add(joinPath(basePath, issue.path), mapComponentIssueCode(issue.code), issue.message);
  }
}

function validateGenericParams(
  descriptor: ComponentDescriptor,
  value: unknown,
  path: string,
  add: AddIssue,
): void {
  if (!isRecord(value)) {
    add(path, "LIBRARY_INVALID_PARAMETER_TYPE", `${path} must be a plain object`);
    return;
  }
  const declared = new Set(descriptor.parameterSchema.map((parameter) => parameter.name));
  for (const key of Object.keys(value)) {
    if (!declared.has(key)) {
      add(
        joinPath(path, key),
        "LIBRARY_UNKNOWN_FIELD",
        `${joinPath(path, key)} is not a declared parameter of ${descriptor.capabilityId}`,
      );
    }
  }
  for (const parameter of descriptor.parameterSchema) {
    const item = value[parameter.name];
    const itemPath = joinPath(path, parameter.name);
    if (item === undefined) {
      if (parameter.required) {
        add(itemPath, "LIBRARY_MISSING_FIELD", `${itemPath} is required and is missing`);
      }
      continue;
    }
    switch (parameter.type) {
      case "number":
        if (typeof item !== "number" || !Number.isFinite(item)) {
          add(itemPath, "LIBRARY_INVALID_PARAMETER_TYPE", `${itemPath} must be a finite number`);
        } else {
          if (parameter.min !== undefined && item < parameter.min) {
            add(
              itemPath,
              "LIBRARY_INVALID_PARAMETER_VALUE",
              `${itemPath} must be >= ${parameter.min}`,
            );
          }
          if (parameter.max !== undefined && item > parameter.max) {
            add(
              itemPath,
              "LIBRARY_INVALID_PARAMETER_VALUE",
              `${itemPath} must be <= ${parameter.max}`,
            );
          }
        }
        break;
      case "boolean":
        if (typeof item !== "boolean") {
          add(itemPath, "LIBRARY_INVALID_PARAMETER_TYPE", `${itemPath} must be a boolean`);
        }
        break;
      case "enum":
        if (typeof item !== "string" || !(parameter.enumValues ?? []).includes(item)) {
          add(
            itemPath,
            "LIBRARY_INVALID_PARAMETER_VALUE",
            `${itemPath} must be one of ${JSON.stringify(parameter.enumValues ?? [])}`,
          );
        }
        break;
      case "cas-address":
        if (!isCasAddress(item)) {
          add(
            itemPath,
            "LIBRARY_INVALID_PARAMETER_VALUE",
            `${itemPath} must be a sha256 CAS address`,
          );
        }
        break;
      case "string":
        if (typeof item !== "string") {
          add(itemPath, "LIBRARY_INVALID_PARAMETER_TYPE", `${itemPath} must be a string`);
        } else {
          checkNoPathLike(item, itemPath, add);
          checkScriptLike(item, itemPath, add);
        }
        break;
      case "text":
        if (typeof item !== "string") {
          add(itemPath, "LIBRARY_INVALID_PARAMETER_TYPE", `${itemPath} must be a string`);
        } else if (parameter.maxLength !== undefined && item.length > parameter.maxLength) {
          add(
            itemPath,
            "LIBRARY_INVALID_PARAMETER_VALUE",
            `${itemPath} exceeds the maximum length`,
          );
        }
        break;
      case "structure":
        if (!isRecord(item) && !Array.isArray(item)) {
          add(itemPath, "LIBRARY_INVALID_PARAMETER_TYPE", `${itemPath} must be a structured value`);
        }
        scanForExecutableContent(item, itemPath, add);
        break;
    }
  }
}

function validatePrimitiveInstanceParams(
  primitive: (typeof BUILTIN_PRIMITIVES)[number],
  params: unknown,
  instancePath: string,
  add: AddIssue,
): void {
  const paramsPath = joinPath(instancePath, "params");
  if (!isRecord(params)) {
    add(paramsPath, "LIBRARY_INVALID_PARAMETER_TYPE", `${paramsPath} must be a plain object`);
    return;
  }
  const declared = new Set(primitive.parameters.map((parameter) => parameter.name));
  for (const key of Object.keys(params)) {
    if (!declared.has(key)) {
      add(
        joinPath(paramsPath, key),
        "LIBRARY_UNKNOWN_FIELD",
        `${joinPath(paramsPath, key)} is not a declared parameter of ${primitive.id}`,
      );
    }
  }
  for (const parameter of primitive.parameters) {
    const value = params[parameter.name];
    const itemPath = joinPath(paramsPath, parameter.name);
    if (value === undefined) {
      if (parameter.optional !== true) {
        add(itemPath, "LIBRARY_MISSING_FIELD", `${itemPath} is required and is missing`);
      }
      continue;
    }
    switch (parameter.type) {
      case "number":
        if (typeof value !== "number" || !Number.isFinite(value)) {
          add(itemPath, "LIBRARY_INVALID_PARAMETER_TYPE", `${itemPath} must be a finite number`);
        } else {
          if (parameter.minimum !== undefined && value < parameter.minimum) {
            add(
              itemPath,
              "LIBRARY_INVALID_PARAMETER_VALUE",
              `${itemPath} must be >= ${parameter.minimum}`,
            );
          }
          if (parameter.maximum !== undefined && value > parameter.maximum) {
            add(
              itemPath,
              "LIBRARY_INVALID_PARAMETER_VALUE",
              `${itemPath} must be <= ${parameter.maximum}`,
            );
          }
        }
        break;
      case "boolean":
        if (typeof value !== "boolean") {
          add(itemPath, "LIBRARY_INVALID_PARAMETER_TYPE", `${itemPath} must be a boolean`);
        }
        break;
      case "string":
        if (typeof value !== "string") {
          add(itemPath, "LIBRARY_INVALID_PARAMETER_TYPE", `${itemPath} must be a string`);
        }
        break;
      case "enum":
        if (typeof value !== "string" || !(parameter.enumValues ?? []).includes(value)) {
          add(
            itemPath,
            "LIBRARY_INVALID_PARAMETER_VALUE",
            `${itemPath} must be one of ${JSON.stringify(parameter.enumValues ?? [])}`,
          );
        }
        break;
    }
  }
}

function validateInstanceParams(
  descriptor: ComponentDescriptor,
  params: unknown,
  instancePath: string,
  add: AddIssue,
): void {
  const paramsPath = joinPath(instancePath, "params");
  if (!isRecord(params)) {
    add(paramsPath, "LIBRARY_INVALID_PARAMETER_TYPE", `${paramsPath} must be a plain object`);
    return;
  }
  if (isContentComponentId(descriptor.capabilityId)) {
    appendComponentIssues(
      instancePath,
      validateContentComponentParams(descriptor.capabilityId, params).issues,
      add,
    );
  } else if (isVcgComponentId(descriptor.capabilityId)) {
    appendComponentIssues(
      instancePath,
      validateVcgComponentParams(descriptor.capabilityId, params).issues,
      add,
    );
  } else {
    validateGenericParams(descriptor, params, paramsPath, add);
  }
  scanForExecutableContent(params, paramsPath, add);
}

/* ---------------------------------------------------------- content shapes */

const INSTANCE_KEYS = [
  "instanceId",
  "capabilityId",
  "componentVersion",
  "params",
  "time",
  "layout",
  "seed",
  "seedPolicy",
  "target",
] as const;
const LAYOUT_KEYS = ["x", "y", "zIndex", "opacity", "blendMode"] as const;

function validateInstance(
  value: unknown,
  path: string,
  add: AddIssue,
  seenIds: Set<string>,
): boolean {
  if (!isRecord(value)) {
    add(path, "LIBRARY_INVALID_CONTENT", `${path} must be a recipe instance`);
    return false;
  }
  checkExactKeys(value, INSTANCE_KEYS, path, add);
  let ok = true;

  const instanceId = value["instanceId"];
  if (!isFlatToken(instanceId)) {
    add(`${path}.instanceId`, "LIBRARY_INVALID_CONTENT", `${path}.instanceId must be a token`);
    ok = false;
  } else if (seenIds.has(instanceId)) {
    add(
      `${path}.instanceId`,
      "LIBRARY_DUPLICATE_ID",
      `${path}.instanceId ${JSON.stringify(instanceId)} is duplicated`,
    );
    ok = false;
  } else {
    seenIds.add(instanceId);
  }

  const capabilityId = value["capabilityId"];
  const descriptor = typeof capabilityId === "string" ? getComponentDescriptor(capabilityId) : null;
  const primitive =
    typeof capabilityId === "string" ? (BUILTIN_PRIMITIVE_BY_ID.get(capabilityId) ?? null) : null;
  if (descriptor === null && primitive === null) {
    add(
      `${path}.capabilityId`,
      "LIBRARY_UNREGISTERED_COMPONENT",
      `${path}.capabilityId must name a registered component or built-in primitive; got ${JSON.stringify(capabilityId)}`,
    );
    ok = false;
  }

  const componentVersion = value["componentVersion"];
  if (componentVersion !== undefined) {
    if (typeof componentVersion !== "string") {
      add(
        `${path}.componentVersion`,
        "LIBRARY_INVALID_FIELD_TYPE",
        `${path}.componentVersion must be a string`,
      );
      ok = false;
    } else if (descriptor !== null && componentVersion !== descriptor.componentVersion) {
      add(
        `${path}.componentVersion`,
        "LIBRARY_COMPONENT_VERSION_MISMATCH",
        `${path}.componentVersion ${JSON.stringify(componentVersion)} does not match the registered version ${JSON.stringify(descriptor.componentVersion)}`,
      );
      ok = false;
    } else if (primitive !== null && componentVersion !== primitive.version) {
      add(
        `${path}.componentVersion`,
        "LIBRARY_COMPONENT_VERSION_MISMATCH",
        `${path}.componentVersion ${JSON.stringify(componentVersion)} does not match the primitive version ${JSON.stringify(primitive.version)}`,
      );
      ok = false;
    }
  }

  const params = value["params"];
  if (descriptor !== null) {
    validateInstanceParams(descriptor, params, path, add);
  } else if (primitive !== null) {
    validatePrimitiveInstanceParams(primitive, params, path, add);
  } else if (!isRecord(params)) {
    add(
      `${path}.params`,
      "LIBRARY_INVALID_PARAMETER_TYPE",
      `${path}.params must be a plain object`,
    );
    ok = false;
  }

  const time = value["time"];
  if (time !== undefined) {
    if (!isRecord(time)) {
      add(`${path}.time`, "LIBRARY_INVALID_CONTENT", `${path}.time must be an object`);
      ok = false;
    } else {
      checkExactKeys(time, ["atFrame", "durationInFrames"], `${path}.time`, add);
      if (
        typeof time["atFrame"] !== "number" ||
        !Number.isInteger(time["atFrame"]) ||
        time["atFrame"] < 0
      ) {
        add(
          `${path}.time.atFrame`,
          "LIBRARY_INVALID_CONTENT",
          `${path}.time.atFrame must be a non-negative integer`,
        );
        ok = false;
      }
      if (!isPositiveInteger(time["durationInFrames"])) {
        // `durationInFrames` is optional on a persisted invocation time; when
        // present it must be a positive integer.
        if (time["durationInFrames"] !== undefined) {
          add(
            `${path}.time.durationInFrames`,
            "LIBRARY_INVALID_CONTENT",
            `${path}.time.durationInFrames must be a positive integer`,
          );
          ok = false;
        }
      }
    }
  }

  const layout = value["layout"];
  if (layout !== undefined) {
    if (!isRecord(layout)) {
      add(`${path}.layout`, "LIBRARY_INVALID_CONTENT", `${path}.layout must be an object`);
      ok = false;
    } else {
      checkExactKeys(layout, LAYOUT_KEYS, `${path}.layout`, add);
      for (const key of ["x", "y", "zIndex", "opacity"] as const) {
        const item = layout[key];
        if (item !== undefined && (typeof item !== "number" || !Number.isFinite(item))) {
          add(
            `${path}.layout.${key}`,
            "LIBRARY_INVALID_CONTENT",
            `${path}.layout.${key} must be a finite number`,
          );
          ok = false;
        }
      }
      const blendMode = layout["blendMode"];
      if (
        blendMode !== undefined &&
        (typeof blendMode !== "string" ||
          !(VCG_BLEND_MODES as readonly string[]).includes(blendMode))
      ) {
        add(
          `${path}.layout.blendMode`,
          "LIBRARY_INVALID_CONTENT",
          `${path}.layout.blendMode must be one of ${JSON.stringify(VCG_BLEND_MODES)}`,
        );
        ok = false;
      }
    }
  }

  const seed = value["seed"];
  if (seed !== undefined && (typeof seed !== "number" || !Number.isInteger(seed) || seed < 0)) {
    add(`${path}.seed`, "LIBRARY_INVALID_CONTENT", `${path}.seed must be a non-negative integer`);
    ok = false;
  }

  const seedPolicy = value["seedPolicy"];
  if (
    seedPolicy !== undefined &&
    seedPolicy !== "legacy-index" &&
    seedPolicy !== "instance-id-v1"
  ) {
    add(
      `${path}.seedPolicy`,
      "LIBRARY_INVALID_CONTENT",
      `${path}.seedPolicy must be "legacy-index" or "instance-id-v1"`,
    );
    ok = false;
  }

  const target = value["target"];
  if (target !== undefined) {
    if (typeof target !== "string" || target.length === 0) {
      add(`${path}.target`, "LIBRARY_INVALID_CONTENT", `${path}.target must be a non-empty string`);
      ok = false;
    } else {
      checkScriptLike(target, `${path}.target`, add);
    }
  }

  return ok;
}

function validateInstanceList(
  value: unknown,
  path: string,
  add: AddIssue,
  seenIds: Set<string>,
  options: { readonly requireNonEmpty: boolean },
): boolean {
  if (!Array.isArray(value)) {
    add(path, "LIBRARY_INVALID_CONTENT", `${path} must be an array of recipe instances`);
    return false;
  }
  if (options.requireNonEmpty && value.length === 0) {
    add(path, "LIBRARY_INVALID_CONTENT", `${path} must contain at least one instance`);
    return false;
  }
  let ok = true;
  value.forEach((item, index) => {
    if (!validateInstance(item, `${path}[${index}]`, add, seenIds)) ok = false;
  });
  return ok;
}

function validateCasRef(value: unknown, path: string, add: AddIssue): boolean {
  if (!isCasAddress(value)) {
    add(path, "LIBRARY_INVALID_CONTENT", `${path} must be a sha256 CAS address`);
    return false;
  }
  return true;
}

function validateRecipeContent(
  content: Record<string, unknown>,
  path: string,
  add: AddIssue,
  parameterNames: ReadonlySet<string>,
): void {
  checkExactKeys(
    content,
    [
      "kind",
      "instances",
      "timeline",
      "camera",
      "transition",
      "sceneRef",
      "subtitleRef",
      "audioRef",
      "bindings",
    ],
    path,
    add,
  );
  const seenIds = new Set<string>();
  validateInstanceList(content["instances"], `${path}.instances`, add, seenIds, {
    requireNonEmpty: true,
  });

  const timeline = content["timeline"];
  if (timeline !== undefined) {
    if (!isRecord(timeline)) {
      add(`${path}.timeline`, "LIBRARY_INVALID_CONTENT", `${path}.timeline must be an object`);
    } else {
      checkExactKeys(timeline, ["startFrame", "durationInFrames"], `${path}.timeline`, add);
      for (const key of ["startFrame", "durationInFrames"] as const) {
        const item = timeline[key];
        if (
          item !== undefined &&
          (typeof item !== "number" || !Number.isInteger(item) || item < 0)
        ) {
          add(
            `${path}.timeline.${key}`,
            "LIBRARY_INVALID_CONTENT",
            `${path}.timeline.${key} must be a non-negative integer`,
          );
        }
      }
    }
  }

  const camera = content["camera"];
  if (camera !== undefined) {
    if (!isRecord(camera)) {
      add(`${path}.camera`, "LIBRARY_INVALID_CONTENT", `${path}.camera must be an object`);
    } else {
      checkExactKeys(camera, ["move", "atFrame", "durationInFrames"], `${path}.camera`, add);
      const move = camera["move"];
      if (move !== undefined && (typeof move !== "string" || move.length === 0)) {
        add(
          `${path}.camera.move`,
          "LIBRARY_INVALID_CONTENT",
          `${path}.camera.move must be a string`,
        );
      }
      for (const key of ["atFrame", "durationInFrames"] as const) {
        const item = camera[key];
        if (
          item !== undefined &&
          (typeof item !== "number" || !Number.isInteger(item) || item < 0)
        ) {
          add(
            `${path}.camera.${key}`,
            "LIBRARY_INVALID_CONTENT",
            `${path}.camera.${key} must be a non-negative integer`,
          );
        }
      }
    }
  }

  const transition = content["transition"];
  if (transition !== undefined) {
    if (!isRecord(transition)) {
      add(`${path}.transition`, "LIBRARY_INVALID_CONTENT", `${path}.transition must be an object`);
    } else {
      checkExactKeys(transition, ["type", "durationInFrames"], `${path}.transition`, add);
      if (
        transition["type"] !== undefined &&
        (typeof transition["type"] !== "string" || transition["type"].length === 0)
      ) {
        add(
          `${path}.transition.type`,
          "LIBRARY_INVALID_CONTENT",
          `${path}.transition.type must be a string`,
        );
      }
      const duration = transition["durationInFrames"];
      if (duration !== undefined && !isPositiveInteger(duration)) {
        add(
          `${path}.transition.durationInFrames`,
          "LIBRARY_INVALID_CONTENT",
          `${path}.transition.durationInFrames must be a positive integer`,
        );
      }
    }
  }

  for (const key of ["sceneRef", "subtitleRef", "audioRef"] as const) {
    const item = content[key];
    if (item !== undefined) validateCasRef(item, `${path}.${key}`, add);
  }

  const bindings = content["bindings"];
  if (bindings !== undefined) {
    if (!Array.isArray(bindings)) {
      add(`${path}.bindings`, "LIBRARY_INVALID_CONTENT", `${path}.bindings must be an array`);
    } else {
      bindings.forEach((binding, index) => {
        const bindingPath = `${path}.bindings[${index}]`;
        if (!isRecord(binding)) {
          add(bindingPath, "LIBRARY_INVALID_CONTENT", `${bindingPath} must be a binding`);
          return;
        }
        checkExactKeys(binding, ["slot", "instanceId", "parameter"], bindingPath, add);
        const slot = binding["slot"];
        if (!isFlatToken(slot) || !parameterNames.has(slot)) {
          add(
            `${bindingPath}.slot`,
            "LIBRARY_INVALID_CONTENT",
            `${bindingPath}.slot must name a declared parameter slot`,
          );
        }
        const instanceId = binding["instanceId"];
        if (!isFlatToken(instanceId) || !seenIds.has(instanceId)) {
          add(
            `${bindingPath}.instanceId`,
            "LIBRARY_INVALID_CONTENT",
            `${bindingPath}.instanceId must name an instance in this content`,
          );
        }
        if (!isFlatToken(binding["parameter"])) {
          add(
            `${bindingPath}.parameter`,
            "LIBRARY_INVALID_CONTENT",
            `${bindingPath}.parameter must be a token`,
          );
        }
      });
    }
  }
}

function validateLibraryStylePackContent(
  content: Record<string, unknown>,
  path: string,
  add: AddIssue,
  parameterNames: ReadonlySet<string>,
): void {
  checkExactKeys(
    content,
    [
      "kind",
      "packId",
      "palette",
      "typography",
      "starterInstances",
      "introInstances",
      "outroInstances",
      "brandSlots",
      "parameterBindings",
    ],
    path,
    add,
  );
  if (!isFlatToken(content["packId"])) {
    add(`${path}.packId`, "LIBRARY_INVALID_CONTENT", `${path}.packId must be a token`);
  }

  const palette = content["palette"];
  if (!isRecord(palette)) {
    add(`${path}.palette`, "LIBRARY_INVALID_CONTENT", `${path}.palette must be an object`);
  } else {
    for (const [slot, color] of Object.entries(palette)) {
      if (!isFlatToken(slot)) {
        add(
          `${path}.palette.${slot}`,
          "LIBRARY_INVALID_CONTENT",
          `${path}.palette.${slot} must be a token`,
        );
      }
      if (typeof color !== "string" || !COLOR.test(color)) {
        add(
          `${path}.palette.${slot}`,
          "LIBRARY_INVALID_CONTENT",
          `${path}.palette.${slot} must be a color string`,
        );
      }
    }
  }

  const typography = content["typography"];
  if (typography !== undefined) {
    if (!isRecord(typography)) {
      add(`${path}.typography`, "LIBRARY_INVALID_CONTENT", `${path}.typography must be an object`);
    } else {
      checkExactKeys(
        typography,
        ["headingFontRef", "bodyFontRef", "monoFontRef", "scale", "lineHeight"],
        `${path}.typography`,
        add,
      );
      for (const key of ["headingFontRef", "bodyFontRef", "monoFontRef"] as const) {
        const item = typography[key];
        if (item !== undefined) validateCasRef(item, `${path}.typography.${key}`, add);
      }
      for (const key of ["scale", "lineHeight"] as const) {
        const item = typography[key];
        if (
          item !== undefined &&
          (typeof item !== "number" || !Number.isFinite(item) || item <= 0)
        ) {
          add(
            `${path}.typography.${key}`,
            "LIBRARY_INVALID_CONTENT",
            `${path}.typography.${key} must be a positive number`,
          );
        }
      }
    }
  }

  const seenIds = new Set<string>();
  validateInstanceList(content["starterInstances"], `${path}.starterInstances`, add, seenIds, {
    requireNonEmpty: true,
  });
  const introInstances = content["introInstances"];
  if (introInstances !== undefined) {
    validateInstanceList(introInstances, `${path}.introInstances`, add, seenIds, {
      requireNonEmpty: false,
    });
  }
  const outroInstances = content["outroInstances"];
  if (outroInstances !== undefined) {
    validateInstanceList(outroInstances, `${path}.outroInstances`, add, seenIds, {
      requireNonEmpty: false,
    });
  }

  const brandSlots = content["brandSlots"];
  if (brandSlots !== undefined) {
    if (!Array.isArray(brandSlots)) {
      add(`${path}.brandSlots`, "LIBRARY_INVALID_CONTENT", `${path}.brandSlots must be an array`);
    } else {
      const seenSlots = new Set<string>();
      brandSlots.forEach((slot, index) => {
        const slotPath = `${path}.brandSlots[${index}]`;
        if (!isRecord(slot)) {
          add(slotPath, "LIBRARY_INVALID_CONTENT", `${slotPath} must be a brand slot`);
          return;
        }
        checkExactKeys(slot, ["slot", "type", "required"], slotPath, add);
        const name = slot["slot"];
        if (!isFlatToken(name)) {
          add(`${slotPath}.slot`, "LIBRARY_INVALID_CONTENT", `${slotPath}.slot must be a token`);
        } else if (seenSlots.has(name)) {
          add(
            `${slotPath}.slot`,
            "LIBRARY_DUPLICATE_ID",
            `${slotPath}.slot ${JSON.stringify(name)} is duplicated`,
          );
        } else {
          seenSlots.add(name);
        }
        if (slot["type"] !== "text" && slot["type"] !== "color" && slot["type"] !== "image") {
          add(
            `${slotPath}.type`,
            "LIBRARY_INVALID_CONTENT",
            `${slotPath}.type must be text, color or image`,
          );
        }
        if (slot["required"] !== undefined && typeof slot["required"] !== "boolean") {
          add(
            `${slotPath}.required`,
            "LIBRARY_INVALID_CONTENT",
            `${slotPath}.required must be boolean`,
          );
        }
      });
    }
  }

  const parameterBindings = content["parameterBindings"];
  if (parameterBindings !== undefined) {
    if (!Array.isArray(parameterBindings)) {
      add(
        `${path}.parameterBindings`,
        "LIBRARY_INVALID_CONTENT",
        `${path}.parameterBindings must be an array`,
      );
    } else {
      const seenSlots = new Set<string>();
      parameterBindings.forEach((binding, index) => {
        const bindingPath = `${path}.parameterBindings[${index}]`;
        if (!isRecord(binding)) {
          add(bindingPath, "LIBRARY_INVALID_CONTENT", `${bindingPath} must be a binding`);
          return;
        }
        checkExactKeys(binding, ["slot", "parameter"], bindingPath, add);
        const slot = binding["slot"];
        if (!isFlatToken(slot) || !parameterNames.has(slot)) {
          add(
            `${bindingPath}.slot`,
            "LIBRARY_INVALID_CONTENT",
            `${bindingPath}.slot must name a declared parameter slot`,
          );
        } else if (seenSlots.has(slot)) {
          add(
            `${bindingPath}.slot`,
            "LIBRARY_DUPLICATE_ID",
            `${bindingPath}.slot ${JSON.stringify(slot)} is duplicated`,
          );
        } else {
          seenSlots.add(slot);
        }
        if (!isFlatToken(binding["parameter"])) {
          add(
            `${bindingPath}.parameter`,
            "LIBRARY_INVALID_CONTENT",
            `${bindingPath}.parameter must be a token`,
          );
        }
      });
    }
  }
}

const ALGORITHMIC_STYLE_PACK_KEYS = [
  "kind",
  "packId",
  "algorithmId",
  "variantId",
  "label",
  "palette",
  "data",
  "starterInstances",
] as const;

/**
 * Validate a pure-data algorithmic StylePack (`vcg.art.*`) fail-closed. It has
 * NO fabricated `starterInstances`; the closed `data` object is validated with
 * the authoritative art-style schema so unknown keys, bad ranges and unsafe text
 * are all rejected here.
 */
function validateAlgorithmicStylePackContent(
  content: Record<string, unknown>,
  path: string,
  add: AddIssue,
): void {
  checkExactKeys(content, ALGORITHMIC_STYLE_PACK_KEYS, path, add);

  if (!isFlatToken(content["packId"])) {
    add(`${path}.packId`, "LIBRARY_INVALID_CONTENT", `${path}.packId must be a token`);
  }
  if (!isFlatToken(content["variantId"])) {
    add(`${path}.variantId`, "LIBRARY_INVALID_CONTENT", `${path}.variantId must be a token`);
  }
  if (
    isFlatToken(content["packId"]) &&
    isFlatToken(content["variantId"]) &&
    content["packId"] !== content["variantId"]
  ) {
    add(
      `${path}.packId`,
      "LIBRARY_MISMATCHED_FIELD",
      `${path}.packId must equal ${path}.variantId for an algorithmic style pack`,
    );
  }
  checkString(content["label"], `${path}.label`, add);

  const algorithmId = content["algorithmId"];
  if (!isArtStyleAlgorithmId(algorithmId)) {
    add(
      `${path}.algorithmId`,
      "LIBRARY_INVALID_CONTENT",
      `${path}.algorithmId must name a registered native art algorithm`,
    );
  }

  const palette = content["palette"];
  if (!isRecord(palette)) {
    add(`${path}.palette`, "LIBRARY_INVALID_CONTENT", `${path}.palette must be an object`);
  } else {
    for (const [slot, color] of Object.entries(palette)) {
      if (!isFlatToken(slot)) {
        add(
          `${path}.palette.${slot}`,
          "LIBRARY_INVALID_CONTENT",
          `${path}.palette.${slot} must be a token`,
        );
      }
      if (typeof color !== "string" || !COLOR.test(color)) {
        add(
          `${path}.palette.${slot}`,
          "LIBRARY_INVALID_CONTENT",
          `${path}.palette.${slot} must be a color string`,
        );
      }
    }
  }

  const data = content["data"];
  if (!isRecord(data)) {
    add(`${path}.data`, "LIBRARY_INVALID_CONTENT", `${path}.data must be an object`);
  } else if (isArtStyleAlgorithmId(algorithmId)) {
    const art = validateArtStyleParams(algorithmId, data);
    for (const issue of art.issues) {
      add(joinPath(`${path}.data`, issue.path), "LIBRARY_INVALID_PARAMETER_VALUE", issue.message);
    }
    if (isRecord(palette) && isRecord(data["palette"]) && !sameValue(palette, data["palette"])) {
      add(
        `${path}.palette`,
        "LIBRARY_MISMATCHED_FIELD",
        `${path}.palette must equal ${path}.data.palette`,
      );
    }
  }

  const starterInstances = content["starterInstances"];
  if (starterInstances !== undefined) {
    if (!Array.isArray(starterInstances)) {
      add(
        `${path}.starterInstances`,
        "LIBRARY_INVALID_CONTENT",
        `${path}.starterInstances must be an array when present`,
      );
    } else if (starterInstances.length > 0) {
      add(
        `${path}.starterInstances`,
        "LIBRARY_INVALID_CONTENT",
        `${path}.starterInstances must be empty: an algorithmic style pack fabricates no instances`,
      );
    }
  }
}

/** Dispatch the two legitimate StylePack content shapes. */
function validateStylePackContent(
  content: Record<string, unknown>,
  path: string,
  add: AddIssue,
  parameterNames: ReadonlySet<string>,
): void {
  if (content["algorithmId"] !== undefined) {
    validateAlgorithmicStylePackContent(content, path, add);
  } else {
    validateLibraryStylePackContent(content, path, add, parameterNames);
  }
}

const ENVIRONMENT_CONTENT_KEYS = [
  "kind",
  "engine",
  "stagePackId",
  "stage",
  "descriptorVersion",
  "defaultSamples",
  "pbr",
  "cameraPresets",
  "blenderSelectionMeta",
] as const;

const ENVIRONMENT_PBR_KEYS = ["roughness", "metallic", "transmission"] as const;

const ENVIRONMENT_SELECTION_KEYS = [
  "intentSummary",
  "domains",
  "supportedAspects",
  "recommendedFrames",
  "tempo",
  "negativeUseCases",
] as const;

function validateUnitNumber(value: unknown, path: string, add: AddIssue): boolean {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    add(path, "LIBRARY_INVALID_CONTENT", `${path} must be a number in [0, 1]`);
    return false;
  }
  return true;
}

/** Validate one Blender environment stage-pack content block (closed schema). */
function validateEnvironmentContent(
  content: Record<string, unknown>,
  path: string,
  add: AddIssue,
): void {
  checkExactKeys(content, ENVIRONMENT_CONTENT_KEYS, path, add);

  if (content["engine"] !== "blender") {
    add(
      `${path}.engine`,
      "LIBRARY_INVALID_CONTENT",
      `${path}.engine must be "blender" for an environment payload`,
    );
  }
  if (!isFlatToken(content["stagePackId"])) {
    add(`${path}.stagePackId`, "LIBRARY_INVALID_CONTENT", `${path}.stagePackId must be a token`);
  }
  if (!isFlatToken(content["stage"])) {
    add(`${path}.stage`, "LIBRARY_INVALID_CONTENT", `${path}.stage must be a token`);
  }
  const descriptorVersion = content["descriptorVersion"];
  if (typeof descriptorVersion !== "string" || !BUILD_IDENTIFIER.test(descriptorVersion)) {
    add(
      `${path}.descriptorVersion`,
      "LIBRARY_INVALID_CONTENT",
      `${path}.descriptorVersion must be a build identifier`,
    );
  }
  if (!isPositiveInteger(content["defaultSamples"])) {
    add(
      `${path}.defaultSamples`,
      "LIBRARY_INVALID_CONTENT",
      `${path}.defaultSamples must be a positive integer`,
    );
  }

  const pbr = content["pbr"];
  if (!isRecord(pbr)) {
    add(`${path}.pbr`, "LIBRARY_INVALID_CONTENT", `${path}.pbr must be an object`);
  } else {
    checkExactKeys(pbr, ENVIRONMENT_PBR_KEYS, `${path}.pbr`, add);
    for (const key of ENVIRONMENT_PBR_KEYS) {
      validateUnitNumber(pbr[key], `${path}.pbr.${key}`, add);
    }
  }

  const cameraPresets = content["cameraPresets"];
  const cameraListValid = checkStringArray(cameraPresets, `${path}.cameraPresets`, add);
  if (cameraListValid && Array.isArray(cameraPresets) && cameraPresets.length === 0) {
    add(
      `${path}.cameraPresets`,
      "LIBRARY_INVALID_CONTENT",
      `${path}.cameraPresets must not be empty`,
    );
  }

  const selection = content["blenderSelectionMeta"];
  if (selection !== undefined) {
    if (!isRecord(selection)) {
      add(
        `${path}.blenderSelectionMeta`,
        "LIBRARY_INVALID_CONTENT",
        `${path}.blenderSelectionMeta must be an object`,
      );
    } else {
      const selectionPath = `${path}.blenderSelectionMeta`;
      checkExactKeys(selection, ENVIRONMENT_SELECTION_KEYS, selectionPath, add);
      checkString(selection["intentSummary"], `${selectionPath}.intentSummary`, add);
      checkStringArray(selection["domains"], `${selectionPath}.domains`, add);
      checkStringArray(selection["supportedAspects"], `${selectionPath}.supportedAspects`, add);
      const frames = selection["recommendedFrames"];
      if (!isRecord(frames)) {
        add(
          `${selectionPath}.recommendedFrames`,
          "LIBRARY_INVALID_CONTENT",
          `${selectionPath}.recommendedFrames must be an object`,
        );
      } else {
        checkExactKeys(frames, ["min", "max"], `${selectionPath}.recommendedFrames`, add);
        const min = frames["min"];
        const max = frames["max"];
        if (!isNonNegativeInteger(min) || !isNonNegativeInteger(max)) {
          add(
            `${selectionPath}.recommendedFrames`,
            "LIBRARY_INVALID_CONTENT",
            `${selectionPath}.recommendedFrames must be non-negative integers`,
          );
        } else if (min > max) {
          add(
            `${selectionPath}.recommendedFrames`,
            "LIBRARY_INVALID_CONTENT",
            `${selectionPath}.recommendedFrames.min must be <= max`,
          );
        }
      }
      checkString(selection["tempo"], `${selectionPath}.tempo`, add);
      checkStringArray(selection["negativeUseCases"], `${selectionPath}.negativeUseCases`, add);
    }
  }
}

const SKILL_CONTENT_KEYS = [
  "kind",
  "skillCode",
  "stage",
  "version",
  "title",
  "summary",
  "rules",
  "antiSlopChecks",
  "numericBudgets",
] as const;

function validateSkillRule(value: unknown, path: string, add: AddIssue): void {
  if (!isRecord(value)) {
    add(path, "LIBRARY_INVALID_CONTENT", `${path} must be a rule object`);
    return;
  }
  checkExactKeys(value, ["id", "rule", "rationale"], path, add);
  if (!isFlatToken(value["id"])) {
    add(`${path}.id`, "LIBRARY_INVALID_CONTENT", `${path}.id must be a token`);
  }
  checkString(value["rule"], `${path}.rule`, add);
  if (value["rationale"] !== undefined) {
    checkString(value["rationale"], `${path}.rationale`, add);
  }
}

function validateSkillAntiSlop(value: unknown, path: string, add: AddIssue): void {
  if (!isRecord(value)) {
    add(path, "LIBRARY_INVALID_CONTENT", `${path} must be an anti-slop check`);
    return;
  }
  checkExactKeys(value, ["id", "check", "failWhen"], path, add);
  if (!isFlatToken(value["id"])) {
    add(`${path}.id`, "LIBRARY_INVALID_CONTENT", `${path}.id must be a token`);
  }
  checkString(value["check"], `${path}.check`, add);
  checkString(value["failWhen"], `${path}.failWhen`, add);
}

function validateSkillBudget(value: unknown, path: string, add: AddIssue): void {
  if (!isRecord(value)) {
    add(path, "LIBRARY_INVALID_CONTENT", `${path} must be a numeric budget`);
    return;
  }
  checkExactKeys(value, ["key", "value", "unit", "description"], path, add);
  if (!isFlatToken(value["key"])) {
    add(`${path}.key`, "LIBRARY_INVALID_CONTENT", `${path}.key must be a token`);
  }
  const budget = value["value"];
  if (typeof budget !== "number" || !Number.isFinite(budget)) {
    add(`${path}.value`, "LIBRARY_INVALID_CONTENT", `${path}.value must be a finite number`);
  }
  checkString(value["unit"], `${path}.unit`, add);
  checkString(value["description"], `${path}.description`, add);
}

/** Validate one Director Skill content block (closed schema). */
function validateDirectorSkillContent(
  content: Record<string, unknown>,
  path: string,
  add: AddIssue,
): void {
  checkExactKeys(content, SKILL_CONTENT_KEYS, path, add);

  const skillCode = content["skillCode"];
  if (
    typeof skillCode !== "string" ||
    !(DIRECTOR_SKILL_CODES as readonly string[]).includes(skillCode)
  ) {
    add(
      `${path}.skillCode`,
      "LIBRARY_INVALID_CONTENT",
      `${path}.skillCode must be one of ${JSON.stringify(DIRECTOR_SKILL_CODES)}`,
    );
  }
  const stage = content["stage"];
  if (typeof stage !== "string" || !(DIRECTOR_SKILL_STAGES as readonly string[]).includes(stage)) {
    add(
      `${path}.stage`,
      "LIBRARY_INVALID_CONTENT",
      `${path}.stage must be one of ${JSON.stringify(DIRECTOR_SKILL_STAGES)}`,
    );
  }
  if (!isFlatToken(content["version"])) {
    add(`${path}.version`, "LIBRARY_INVALID_CONTENT", `${path}.version must be a token`);
  }
  checkString(content["title"], `${path}.title`, add);
  checkString(content["summary"], `${path}.summary`, add);

  for (const [key, validate] of [
    ["rules", validateSkillRule],
    ["antiSlopChecks", validateSkillAntiSlop],
    ["numericBudgets", validateSkillBudget],
  ] as const) {
    const list = content[key];
    if (!Array.isArray(list)) {
      add(`${path}.${key}`, "LIBRARY_INVALID_CONTENT", `${path}.${key} must be an array`);
      continue;
    }
    if (list.length === 0) {
      add(`${path}.${key}`, "LIBRARY_INVALID_CONTENT", `${path}.${key} must not be empty`);
    }
    list.forEach((item, index) => validate(item, `${path}.${key}[${index}]`, add));
  }
}

function validateMediaContent(content: Record<string, unknown>, path: string, add: AddIssue): void {
  checkExactKeys(
    content,
    ["kind", "mediaKind", "assetRef", "mediaType", "byteSize", "durationFrames", "width", "height"],
    path,
    add,
  );
  const mediaKind = content["mediaKind"];
  if (
    typeof mediaKind !== "string" ||
    !(LIBRARY_MEDIA_KINDS as readonly string[]).includes(mediaKind)
  ) {
    add(
      `${path}.mediaKind`,
      "LIBRARY_INVALID_CONTENT",
      `${path}.mediaKind must be one of ${JSON.stringify(LIBRARY_MEDIA_KINDS)}`,
    );
  }
  validateCasRef(content["assetRef"], `${path}.assetRef`, add);
  const mediaType = content["mediaType"];
  if (typeof mediaType !== "string" || !MEDIA_TYPE.test(mediaType)) {
    add(`${path}.mediaType`, "LIBRARY_INVALID_CONTENT", `${path}.mediaType must be a MIME type`);
  } else if (typeof mediaKind === "string" && !mediaTypeMatches(mediaKind, mediaType)) {
    add(
      `${path}.mediaType`,
      "LIBRARY_INVALID_CONTENT",
      `${path}.mediaType ${JSON.stringify(mediaType)} does not match mediaKind ${JSON.stringify(mediaKind)}`,
    );
  }
  const byteSize = content["byteSize"];
  if (byteSize !== undefined && !isPositiveInteger(byteSize)) {
    add(
      `${path}.byteSize`,
      "LIBRARY_INVALID_CONTENT",
      `${path}.byteSize must be a positive integer`,
    );
  }
  const durationFrames = content["durationFrames"];
  if (durationFrames !== undefined && !isPositiveInteger(durationFrames)) {
    add(
      `${path}.durationFrames`,
      "LIBRARY_INVALID_CONTENT",
      `${path}.durationFrames must be a positive integer`,
    );
  }
  for (const key of ["width", "height"] as const) {
    const item = content[key];
    if (item !== undefined && !isPositiveInteger(item)) {
      add(`${path}.${key}`, "LIBRARY_INVALID_CONTENT", `${path}.${key} must be a positive integer`);
    } else if (typeof item === "number" && item > LIBRARY_RESOURCE_LIMITS.maxMediaDimension) {
      add(
        `${path}.${key}`,
        "LIBRARY_RESOURCE_LIMIT",
        `${path}.${key} ${item} exceeds the maximum decoded dimension ${LIBRARY_RESOURCE_LIMITS.maxMediaDimension}`,
      );
    }
  }
}

function mediaTypeMatches(mediaKind: string, mediaType: string): boolean {
  switch (mediaKind) {
    case "image":
      return /^image\//i.test(mediaType);
    case "video":
      return /^video\//i.test(mediaType);
    case "audio":
      return /^audio\//i.test(mediaType);
    case "font":
      return /^(?:font\/|application\/(?:font|x-font))/i.test(mediaType);
    default:
      return false;
  }
}

function validateContentV2(
  kind: LibraryV2Kind,
  content: unknown,
  path: string,
  add: AddIssue,
  parameterNames: ReadonlySet<string>,
): void {
  if (!isRecord(content)) {
    add(path, "LIBRARY_INVALID_CONTENT", `${path} must be a content object`);
    return;
  }
  if (content["kind"] !== kind) {
    add(
      `${path}.kind`,
      "LIBRARY_MISMATCHED_FIELD",
      `${path}.kind ${JSON.stringify(content["kind"])} must equal payload.kind ${JSON.stringify(kind)}`,
    );
  }
  if (kind === "recipe") {
    validateRecipeContent(content, path, add, parameterNames);
  } else if (kind === "style-pack") {
    validateStylePackContent(content, path, add, parameterNames);
  } else if (kind === "environment") {
    validateEnvironmentContent(content, path, add);
  } else if (kind === "skill") {
    validateDirectorSkillContent(content, path, add);
  } else if (kind === "media") {
    validateMediaContent(content, path, add);
  }
}

/* ---------------------------------------------------------- payload / envelope */

const SELECTION_META_KEYS = [
  "intentSummary",
  "domains",
  "supportedAspects",
  "recommendedFrames",
  "capacity",
  "tempo",
  "negativeUseCases",
  "originTier",
] as const;

const SELECTION_CAPACITY_KEYS = [
  "textSlots",
  "maxHeadlineChars",
  "maxDataItems",
  "acceptsMediaSlot",
] as const;

/**
 * Summaries that carry no selection signal. A payload that says nothing more
 * than this cannot be routed honestly, so it is refused fail-closed (M7-01).
 */
const BOILERPLATE_INTENT_SUMMARIES = new Set([
  "community svg",
  "community svg asset",
  "svg",
  "asset",
  "template",
  "placeholder",
  "n/a",
  "none",
  "todo",
]);

function checkNonNegativeInteger(value: unknown, path: string, add: AddIssue): value is number {
  if (!isNonNegativeInteger(value)) {
    add(path, "LIBRARY_INVALID_FIELD_TYPE", `${path} must be a non-negative integer`);
    return false;
  }
  return true;
}

/**
 * Closed-schema validation of one `selectionMeta` object (M7-01 / A01). Unknown
 * top-level or `capacity` keys, empty/boilerplate summaries, unknown aspects/
 * tempo/origin tiers, inverted frame ranges and non-integer counts are refused.
 */
function checkSelectionMeta(value: unknown, path: string, add: AddIssue): boolean {
  if (!isRecord(value)) {
    add(path, "LIBRARY_INVALID_FIELD_TYPE", `${path} must be a selection metadata object`);
    return false;
  }
  checkExactKeys(value, SELECTION_META_KEYS, path, add);
  let ok = true;

  const summary = value["intentSummary"];
  if (typeof summary !== "string" || summary.trim().length === 0) {
    add(
      `${path}.intentSummary`,
      "LIBRARY_INVALID_FIELD_TYPE",
      `${path}.intentSummary must be a non-empty, concrete description`,
    );
    ok = false;
  } else if (BOILERPLATE_INTENT_SUMMARIES.has(summary.trim().toLowerCase())) {
    add(
      `${path}.intentSummary`,
      "LIBRARY_INVALID_FIELD_TYPE",
      `${path}.intentSummary must not be boilerplate (${JSON.stringify(summary)})`,
    );
    ok = false;
  }

  const domains = value["domains"];
  if (!checkStringArray(domains, `${path}.domains`, add)) {
    ok = false;
  } else {
    if (domains.length === 0) {
      add(`${path}.domains`, "LIBRARY_INVALID_FIELD_TYPE", `${path}.domains must not be empty`);
      ok = false;
    }
    domains.forEach((domain, index) => {
      if (domain.trim().length === 0) {
        add(
          `${path}.domains[${index}]`,
          "LIBRARY_INVALID_FIELD_TYPE",
          `${path}.domains[${index}] must not be empty`,
        );
        ok = false;
      }
    });
  }

  const aspects = value["supportedAspects"];
  if (!Array.isArray(aspects)) {
    add(
      `${path}.supportedAspects`,
      "LIBRARY_INVALID_FIELD_TYPE",
      `${path}.supportedAspects must be an array`,
    );
    ok = false;
  } else {
    if (aspects.length === 0) {
      add(
        `${path}.supportedAspects`,
        "LIBRARY_INVALID_FIELD_TYPE",
        `${path}.supportedAspects must not be empty`,
      );
      ok = false;
    }
    const seenAspects = new Set<string>();
    aspects.forEach((aspect, index) => {
      if (
        typeof aspect !== "string" ||
        !(LIBRARY_SELECTION_ASPECTS as readonly string[]).includes(aspect)
      ) {
        add(
          `${path}.supportedAspects[${index}]`,
          "LIBRARY_INVALID_FIELD_TYPE",
          `${path}.supportedAspects[${index}] must be one of ${JSON.stringify(
            LIBRARY_SELECTION_ASPECTS,
          )}`,
        );
        ok = false;
      } else if (seenAspects.has(aspect)) {
        add(
          `${path}.supportedAspects[${index}]`,
          "LIBRARY_DUPLICATE_ID",
          `${path}.supportedAspects[${index}] ${JSON.stringify(aspect)} is duplicated`,
        );
        ok = false;
      } else {
        seenAspects.add(aspect);
      }
    });
  }

  const frames = value["recommendedFrames"];
  if (!Array.isArray(frames) || frames.length !== 2) {
    add(
      `${path}.recommendedFrames`,
      "LIBRARY_INVALID_FIELD_TYPE",
      `${path}.recommendedFrames must be a [minFrames, maxFrames] pair`,
    );
    ok = false;
  } else {
    const minOk = checkNonNegativeInteger(frames[0], `${path}.recommendedFrames[0]`, add);
    const maxOk = checkNonNegativeInteger(frames[1], `${path}.recommendedFrames[1]`, add);
    if (!minOk || !maxOk) {
      ok = false;
    } else if (frames[0] > frames[1]) {
      add(
        `${path}.recommendedFrames`,
        "LIBRARY_INVALID_FIELD_TYPE",
        `${path}.recommendedFrames[0] must be <= ${path}.recommendedFrames[1]`,
      );
      ok = false;
    }
  }

  const capacity = value["capacity"];
  if (!isRecord(capacity)) {
    add(`${path}.capacity`, "LIBRARY_INVALID_FIELD_TYPE", `${path}.capacity must be an object`);
    ok = false;
  } else {
    checkExactKeys(capacity, SELECTION_CAPACITY_KEYS, `${path}.capacity`, add);
    if (!checkNonNegativeInteger(capacity["textSlots"], `${path}.capacity.textSlots`, add)) {
      ok = false;
    }
    for (const key of ["maxHeadlineChars", "maxDataItems"] as const) {
      const item = capacity[key];
      if (item !== undefined && !checkNonNegativeInteger(item, `${path}.capacity.${key}`, add)) {
        ok = false;
      }
    }
    const acceptsMediaSlot = capacity["acceptsMediaSlot"];
    if (acceptsMediaSlot !== undefined && typeof acceptsMediaSlot !== "boolean") {
      add(
        `${path}.capacity.acceptsMediaSlot`,
        "LIBRARY_INVALID_FIELD_TYPE",
        `${path}.capacity.acceptsMediaSlot must be a boolean`,
      );
      ok = false;
    }
  }

  const tempo = value["tempo"];
  if (
    typeof tempo !== "string" ||
    !(LIBRARY_SELECTION_TEMPOS as readonly string[]).includes(tempo)
  ) {
    add(
      `${path}.tempo`,
      "LIBRARY_INVALID_FIELD_TYPE",
      `${path}.tempo must be one of ${JSON.stringify(LIBRARY_SELECTION_TEMPOS)}`,
    );
    ok = false;
  }

  if (!checkStringArray(value["negativeUseCases"], `${path}.negativeUseCases`, add)) {
    ok = false;
  }

  const originTier = value["originTier"];
  if (
    typeof originTier !== "string" ||
    !(LIBRARY_SELECTION_ORIGIN_TIERS as readonly string[]).includes(originTier)
  ) {
    add(
      `${path}.originTier`,
      "LIBRARY_INVALID_FIELD_TYPE",
      `${path}.originTier must be one of ${JSON.stringify(LIBRARY_SELECTION_ORIGIN_TIERS)}`,
    );
    ok = false;
  }

  return ok;
}

/**
 * Validate a standalone `selectionMeta` object. Exposed so pack authors and the
 * selector can reject a bad envelope before publication.
 */
export function validateLibrarySelectionMeta(
  value: unknown,
  path = "selectionMeta",
): LibraryValidationResult {
  const issues: LibraryValidationIssue[] = [];
  const add: AddIssue = (issuePath, code, message) => {
    issues.push(Object.freeze({ path: issuePath, code, message }));
  };
  checkSelectionMeta(value, path, add);
  return Object.freeze({ valid: issues.length === 0, issues: Object.freeze(issues) });
}

const V2_PAYLOAD_KEYS = [
  "schemaVersion",
  "kind",
  "requires",
  "dependencies",
  "parameters",
  "content",
  "provenance",
  "declaredScope",
  "selectionMeta",
  "metadata",
] as const;

/** Strict, fail-closed validation of one V2 payload. */
export function validateLibraryPayloadV2(value: unknown): LibraryValidationResult {
  const issues: LibraryValidationIssue[] = [];
  const add: AddIssue = (path, code, message) => {
    issues.push(Object.freeze({ path, code, message }));
  };

  if (!isRecord(value)) {
    add("", "LIBRARY_INVALID_PAYLOAD", "payload must be an object");
    return Object.freeze({ valid: false, issues: Object.freeze(issues) });
  }
  if (!checkResourceLimits(value, add)) {
    return Object.freeze({ valid: false, issues: Object.freeze(issues) });
  }
  checkExactKeys(value, V2_PAYLOAD_KEYS, "", add);
  if (value["schemaVersion"] !== 2) {
    add("schemaVersion", "LIBRARY_INVALID_PAYLOAD", "payload.schemaVersion must be 2");
  }

  const kindValue = value["kind"];
  let kind: LibraryV2Kind | null = null;
  if (
    typeof kindValue !== "string" ||
    !(LIBRARY_V2_KINDS as readonly string[]).includes(kindValue)
  ) {
    add(
      "kind",
      "LIBRARY_UNKNOWN_KIND",
      `kind must be one of ${JSON.stringify(LIBRARY_V2_KINDS)}; got ${JSON.stringify(kindValue)}`,
    );
  } else {
    kind = kindValue as LibraryV2Kind;
    const status = LIBRARY_V2_KIND_STATUS[kind];
    if (!status.ready) {
      add(
        "kind",
        "LIBRARY_KIND_NOT_READY",
        `kind ${JSON.stringify(kind)} is not ready: ${status.reason}`,
      );
    }
  }

  validateRequiresV2(value["requires"], "requires", add);

  const dependencies = value["dependencies"];
  if (!Array.isArray(dependencies)) {
    add("dependencies", "LIBRARY_INVALID_DEPENDENCY", "dependencies must be an array");
  } else {
    dependencies.forEach((dependency, index) => {
      validateDependency(dependency, `dependencies[${index}]`, add);
    });
  }

  const parameters = value["parameters"];
  const parameterNames = new Set<string>();
  if (!Array.isArray(parameters)) {
    add("parameters", "LIBRARY_INVALID_PARAMETER_VALUE", "parameters must be an array");
  } else {
    parameters.forEach((parameter, index) => {
      const parameterPath = `parameters[${index}]`;
      validateParameterSlot(parameter, parameterPath, add);
      if (isRecord(parameter) && isFlatToken(parameter["name"])) {
        if (parameterNames.has(parameter["name"])) {
          add(
            `${parameterPath}.name`,
            "LIBRARY_DUPLICATE_ID",
            `${parameterPath}.name ${JSON.stringify(parameter["name"])} is duplicated`,
          );
        } else {
          parameterNames.add(parameter["name"]);
        }
      }
    });
  }

  if (kind !== null) {
    validateContentV2(kind, value["content"], "content", add, parameterNames);
  }

  validateProvenance(value["provenance"], "provenance", add);
  validateScope(value["declaredScope"], "declaredScope", add);

  const metadata = value["metadata"];
  if (metadata !== undefined && !isRecord(metadata)) {
    add("metadata", "LIBRARY_INVALID_METADATA", "metadata must be an object when present");
  }

  const selectionMeta = value["selectionMeta"];
  if (selectionMeta !== undefined) {
    checkSelectionMeta(selectionMeta, "selectionMeta", add);
  }

  scanForExecutableContent(value, "", add);

  return Object.freeze({ valid: issues.length === 0, issues: Object.freeze(issues) });
}

const V2_ENVELOPE_KEYS = [
  "pin",
  "kind",
  "title",
  "description",
  "tags",
  "scope",
  "provenance",
  "requires",
  "payload",
  "proof",
  "deprecated",
] as const;

function validatePin(value: unknown, path: string, add: AddIssue): boolean {
  if (!isRecord(value)) {
    add(path, "LIBRARY_INVALID_ENVELOPE", `${path} must be a pin object`);
    return false;
  }
  checkExactKeys(value, ["id", "version", "digest"], path, add);
  let ok = true;
  if (!isFlatToken(value["id"])) {
    add(`${path}.id`, "LIBRARY_INVALID_ENVELOPE", `${path}.id must be a token`);
    ok = false;
  }
  if (!isFlatToken(value["version"])) {
    add(`${path}.version`, "LIBRARY_INVALID_ENVELOPE", `${path}.version must be a token`);
    ok = false;
  }
  if (!isCasAddress(value["digest"])) {
    add(`${path}.digest`, "LIBRARY_INVALID_ENVELOPE", `${path}.digest must be a sha256 digest`);
    ok = false;
  }
  return ok;
}

function validateProof(
  value: unknown,
  path: string,
  expectedDigest: string | null,
  add: AddIssue,
): void {
  if (!isRecord(value)) {
    add(path, "LIBRARY_INVALID_PROOF", `${path} must be a proof object`);
    return;
  }
  checkExactKeys(
    value,
    ["candidateDigest", "passed", "checks", "verifiedAt", "evidenceRefs"],
    path,
    add,
  );
  const candidateDigest = value["candidateDigest"];
  if (!isCasAddress(candidateDigest)) {
    add(
      `${path}.candidateDigest`,
      "LIBRARY_INVALID_PROOF",
      `${path}.candidateDigest must be a sha256 digest`,
    );
  } else if (expectedDigest !== null && candidateDigest !== expectedDigest) {
    add(
      `${path}.candidateDigest`,
      "LIBRARY_INVALID_PROOF",
      `${path}.candidateDigest does not match the payload digest`,
    );
  }
  if (typeof value["passed"] !== "boolean") {
    add(`${path}.passed`, "LIBRARY_INVALID_PROOF", `${path}.passed must be boolean`);
  }
  checkStringArray(value["checks"], `${path}.checks`, add);
  if (typeof value["verifiedAt"] !== "string" || Number.isNaN(Date.parse(value["verifiedAt"]))) {
    add(
      `${path}.verifiedAt`,
      "LIBRARY_INVALID_PROOF",
      `${path}.verifiedAt must be an ISO timestamp`,
    );
  }
  const evidenceRefs = value["evidenceRefs"];
  if (evidenceRefs !== undefined) {
    if (!checkStringArray(evidenceRefs, `${path}.evidenceRefs`, add)) return;
    evidenceRefs.forEach((ref, index) => {
      if (!isCasAddress(ref) && !LIBRARY_PIN_KEY.test(ref)) {
        add(
          `${path}.evidenceRefs[${index}]`,
          "LIBRARY_INVALID_PROOF",
          `${path}.evidenceRefs[${index}] must be a CAS address or pin`,
        );
      }
    });
  }
}

function validateDeprecated(value: unknown, path: string, add: AddIssue): void {
  if (!isRecord(value)) {
    add(path, "LIBRARY_INVALID_ENVELOPE", `${path} must be an object`);
    return;
  }
  checkExactKeys(value, ["reason", "replacementPin"], path, add);
  checkString(value["reason"], `${path}.reason`, add);
  if (value["replacementPin"] !== undefined) {
    validatePin(value["replacementPin"], `${path}.replacementPin`, add);
  }
}

/** Strict validation of one V2 publication envelope (payload + envelope facts). */
export function validateLibraryEnvelopeV2(value: unknown): LibraryValidationResult {
  const issues: LibraryValidationIssue[] = [];
  const add: AddIssue = (path, code, message) => {
    issues.push(Object.freeze({ path, code, message }));
  };

  if (!isRecord(value)) {
    add("", "LIBRARY_INVALID_ENVELOPE", "envelope must be an object");
    return Object.freeze({ valid: false, issues: Object.freeze(issues) });
  }
  checkExactKeys(value, V2_ENVELOPE_KEYS, "", add);
  validatePin(value["pin"], "pin", add);
  checkString(value["title"], "title", add);
  checkString(value["description"], "description", add, { allowEmpty: true });
  checkStringArray(value["tags"], "tags", add);

  const payloadResult = validateLibraryPayloadV2(value["payload"]);
  for (const issue of payloadResult.issues) {
    add(issue.path.length === 0 ? "payload" : `payload.${issue.path}`, issue.code, issue.message);
  }

  const payload = isRecord(value["payload"]) ? value["payload"] : null;
  if (payload !== null) {
    if (typeof value["kind"] !== "string" || value["kind"] !== payload["kind"]) {
      add("kind", "LIBRARY_MISMATCHED_FIELD", "envelope.kind must equal payload.kind");
    }
    if (value["scope"] !== undefined && !sameValue(value["scope"], payload["declaredScope"])) {
      add("scope", "LIBRARY_MISMATCHED_FIELD", "envelope.scope must equal payload.declaredScope");
    }
    if (
      value["provenance"] !== undefined &&
      !sameValue(value["provenance"], payload["provenance"])
    ) {
      add(
        "provenance",
        "LIBRARY_MISMATCHED_FIELD",
        "envelope.provenance must equal payload.provenance",
      );
    }
    if (value["requires"] !== undefined && !sameValue(value["requires"], payload["requires"])) {
      add("requires", "LIBRARY_MISMATCHED_FIELD", "envelope.requires must equal payload.requires");
    }
  }

  if (value["scope"] !== undefined) validateScope(value["scope"], "scope", add);
  if (value["provenance"] !== undefined) {
    validateProvenance(value["provenance"], "provenance", add);
  }
  if (value["requires"] !== undefined) validateRequiresV2(value["requires"], "requires", add);

  const pin = value["pin"];
  const digest = isRecord(pin) && typeof pin["digest"] === "string" ? pin["digest"] : null;
  if (payload !== null) {
    const computed = computeLibraryPayloadDigest(payload);
    if (digest !== null && digest !== computed) {
      add(
        "pin.digest",
        "LIBRARY_DIGEST_MISMATCH",
        `pin.digest ${JSON.stringify(digest)} does not match the payload digest ${JSON.stringify(computed)}`,
      );
    }
  }

  if (value["proof"] !== undefined) {
    validateProof(value["proof"], "proof", digest, add);
  }
  if (value["deprecated"] !== undefined) {
    validateDeprecated(value["deprecated"], "deprecated", add);
  }

  return Object.freeze({ valid: issues.length === 0, issues: Object.freeze(issues) });
}

/**
 * Lenient V1 payload validation: required V1 fields and types only. Unknown
 * capability ids are a compatibility/review concern, not an invalid old byte.
 */
export function validateLibraryPayloadV1(value: unknown): LibraryValidationResult {
  const issues: LibraryValidationIssue[] = [];
  const add: AddIssue = (path, code, message) => {
    issues.push(Object.freeze({ path, code, message }));
  };
  if (!isRecord(value)) {
    add("", "LIBRARY_INVALID_PAYLOAD", "payload must be an object");
    return Object.freeze({ valid: false, issues: Object.freeze(issues) });
  }
  if (value["schemaVersion"] !== 1) {
    add("schemaVersion", "LIBRARY_INVALID_PAYLOAD", "payload.schemaVersion must be 1");
  }
  checkString(value["capabilityId"], "capabilityId", add);
  if (!isRecord(value["defaultParams"])) {
    add("defaultParams", "LIBRARY_INVALID_PARAMETER_TYPE", "defaultParams must be an object");
  }
  const dependencies = value["dependencies"];
  if (!Array.isArray(dependencies)) {
    add("dependencies", "LIBRARY_INVALID_DEPENDENCY", "dependencies must be an array");
  }
  if (value["metadata"] !== undefined && !isRecord(value["metadata"])) {
    add("metadata", "LIBRARY_INVALID_METADATA", "metadata must be an object when present");
  }
  return Object.freeze({ valid: issues.length === 0, issues: Object.freeze(issues) });
}

/** Dispatch payload validation by `schemaVersion`. */
export function validateLibraryPayload(value: unknown): LibraryValidationResult {
  if (isRecord(value) && value["schemaVersion"] === 2) return validateLibraryPayloadV2(value);
  if (isRecord(value) && value["schemaVersion"] === 1) return validateLibraryPayloadV1(value);
  const issue: LibraryValidationIssue = Object.freeze({
    path: "schemaVersion",
    code: "LIBRARY_INVALID_PAYLOAD",
    message: "payload.schemaVersion must be 1 or 2",
  });
  return Object.freeze({ valid: false, issues: Object.freeze([issue]) });
}

/** True when `value` carries a V2 payload. */
export function isLibraryPayloadV2(value: unknown): value is LibraryPayloadV2 {
  return isRecord(value) && value["schemaVersion"] === 2;
}

/** True when `value` is a V2 publication envelope. */
export function isLibraryEnvelopeV2(value: unknown): value is LibraryPublicationEnvelopeV2 {
  return isRecord(value) && isRecord(value["payload"]) && value["payload"]["schemaVersion"] === 2;
}

/** True when `value` is a V1 publication envelope. */
export function isLibraryEnvelopeV1(value: unknown): value is LibraryPublicationEnvelope {
  return isRecord(value) && isRecord(value["payload"]) && value["payload"]["schemaVersion"] === 1;
}

/** True when `value` is a V1 payload (the frozen single-capability shape). */
export function isLibraryPayloadV1(value: unknown): value is LibraryPackagePayload {
  return isRecord(value) && value["schemaVersion"] === 1;
}

/** Dispatch envelope validation by payload version. */
export function validateLibraryEnvelope(value: unknown): LibraryValidationResult {
  if (isLibraryEnvelopeV2(value)) return validateLibraryEnvelopeV2(value);
  if (isLibraryEnvelopeV1(value)) {
    const issues: LibraryValidationIssue[] = [];
    const add: AddIssue = (path, code, message) => {
      issues.push(Object.freeze({ path, code, message }));
    };
    validatePin(value["pin"], "pin", add);
    const payloadIssues = validateLibraryPayloadV1(value["payload"]);
    for (const issue of payloadIssues.issues) {
      add(`payload.${issue.path}`, issue.code, issue.message);
    }
    return Object.freeze({ valid: issues.length === 0, issues: Object.freeze(issues) });
  }
  const issue: LibraryValidationIssue = Object.freeze({
    path: "payload.schemaVersion",
    code: "LIBRARY_INVALID_ENVELOPE",
    message: "envelope.payload.schemaVersion must be 1 or 2",
  });
  return Object.freeze({ valid: false, issues: Object.freeze([issue]) });
}
