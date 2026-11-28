// FP36-pack-manifest — fail-closed manifest validation (node document §6 items 1,
// 2 and 5, §10; ACR-FACTORY-FP36-001 §6 items 1 and 2).
//
// The validator is PURE: it reads no filesystem, opens no network, executes no
// code. It enforces, fail-closed and with a typed issue per problem:
//
//   * the closed schema (an unknown field, and especially an executable-code
//     field, is refused — I-1/I-2);
//   * a path that escapes the pack root, or that is a network reference, is
//     refused (I-3, I-7);
//   * every capability member carries an implementationStatus from the FP07
//     vocabulary and an `external` member carries a gateway reference AND a cost
//     class in addition to its check reference (ACR approval condition 4);
//   * a manifest claiming an implemented (`wired`/`external`) status without a
//     passing check reference is refused (node §6 item 2);
//   * the member content hash and the whole-manifest content hash are recomputed
//     and cross-checked (approval condition 3).
//
// The ToolHost-shaped part of a member is validated by delegating to the FP35
// `defineToolHostEntry` (the authoritative path), so this module does not
// re-implement or drift from the frozen entry rules.
import { getComponentDescriptor } from "../frame-component/index.js";
import { isCasHash } from "@motion/project-store";
import {
  TOOL_HOST_EFFECT_CLASSES,
  TOOL_HOST_FLAT_TOKEN,
  TOOL_HOST_INPUT_FIELD_TYPES,
  defineToolHostEntry,
  type ToolHostEntryDefinition,
} from "../toolhost/index.js";

import { computeMemberContentHash, computePackContentHash } from "./content-hash.js";
import {
  CapabilityPackError,
  PACK_IMPLEMENTATION_STATUSES,
  PACK_MANIFEST_SCHEMA_VERSION,
  isImplementedStatus,
  type CapabilityPackManifest,
  type PackManifestIssue,
  type PackManifestValidationResult,
} from "./contract.js";

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Field names that would smuggle executable code into a data manifest (I-1). */
const CODE_FIELD_NAMES: ReadonlySet<string> = new Set([
  "code",
  "script",
  "exec",
  "eval",
  "evaluate",
  "command",
  "cmd",
  "shell",
  "source",
  "src",
  "body",
  "html",
  "function",
  "fn",
  "module",
  "import",
  "require",
  "expression",
  "lambda",
]);

const MANIFEST_KEYS = [
  "schemaVersion",
  "packId",
  "version",
  "root",
  "licence",
  "tools",
  "components",
  "producers",
  "knowledge",
  "assets",
  "checks",
  "contentHash",
] as const;
const LICENCE_KEYS = ["name", "attribution", "note"] as const;
const REF_KEYS = ["id", "ref", "contentHash"] as const;
const MEMBER_KEYS = [
  "id",
  "kind",
  "version",
  "implementationStatus",
  "checks",
  "contentHash",
  "hostBinding",
  "inputSchema",
  "caps",
  "effectClass",
  "deterministic",
  "gatewayRef",
  "costClass",
] as const;
const CAPS_KEYS = ["maxBytes", "maxWallClockMs", "capabilities"] as const;
const FIELD_KEYS = ["name", "type", "required", "enumValues"] as const;

/** A `scheme://…`, `scheme:…` or protocol-relative `//…` reference (I-7). */
function looksLikeNetworkReference(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//");
}

/** A safe relative POSIX path: no absolute/drive/, `..`, backslash, scheme, or control char. */
function isSafeRelativePath(value: string): boolean {
  if (value.length === 0 || value.length > 512) return false;
  if (value.startsWith("/") || value.startsWith("~") || value.startsWith("\\")) return false;
  if (value.includes("\\") || value.includes("\0") || value.includes(":")) return false;
  if (value.includes("//")) return false;
  for (const char of value) {
    if (char.charCodeAt(0) < 0x20) return false;
  }
  for (const segment of value.split("/")) {
    if (segment === "" || segment === "." || segment === "..") return false;
  }
  return true;
}

function isFlatToken(value: unknown): value is string {
  return typeof value === "string" && TOOL_HOST_FLAT_TOKEN.test(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

class IssueBag {
  public readonly issues: PackManifestIssue[] = [];

  public add(path: string, code: PackManifestIssue["code"], message: string): void {
    this.issues.push({ path, code, message });
  }
}

function checkKeys(
  value: JsonObject,
  allowed: readonly string[],
  path: string,
  bag: IssueBag,
): void {
  for (const key of Object.keys(value)) {
    const keyPath = path === "" ? key : `${path}.${key}`;
    if (CODE_FIELD_NAMES.has(key)) {
      bag.add(
        keyPath,
        "PACK_CODE_FIELD_FORBIDDEN",
        `the field "${key}" is refused: a pack manifest is data only and never carries executable code (I-1, I-2).`,
      );
      continue;
    }
    if (!allowed.includes(key)) {
      bag.add(
        keyPath,
        "PACK_UNKNOWN_FIELD",
        `the field "${key}" is not part of a capability pack manifest (closed schema).`,
      );
    }
  }
}

/** Validate a `ref` string: network, escape and (optionally) pack-root containment. */
function checkRef(value: unknown, path: string, bag: IssueBag, withinRoot: string | null): void {
  if (typeof value !== "string" || value.length === 0) {
    bag.add(path, "PACK_INVALID_MANIFEST", `ref must be a non-empty string.`);
    return;
  }
  if (looksLikeNetworkReference(value)) {
    bag.add(
      path,
      "PACK_NETWORK_REFERENCE_FORBIDDEN",
      `ref ${JSON.stringify(value)} is a network reference; a pack never fetches over the network (I-7).`,
    );
    return;
  }
  if (!isSafeRelativePath(value)) {
    bag.add(
      path,
      "PACK_PATH_ESCAPE",
      `ref ${JSON.stringify(value)} is not a safe relative path (absolute, traversal or separator escape, I-3).`,
    );
    return;
  }
  if (withinRoot !== null && value !== withinRoot && !value.startsWith(`${withinRoot}/`)) {
    bag.add(
      path,
      "PACK_PATH_ESCAPE",
      `ref ${JSON.stringify(value)} escapes the pack root ${JSON.stringify(withinRoot)} (I-3).`,
    );
  }
}

function checkRefList(
  list: unknown,
  path: string,
  bag: IssueBag,
  withinRoot: string | null,
): string[] {
  if (!Array.isArray(list)) {
    bag.add(path, "PACK_INVALID_MANIFEST", `${path} must be an array of references.`);
    return [];
  }
  const ids: string[] = [];
  list.forEach((entry, index) => {
    const entryPath = `${path}[${index}]`;
    if (!isObject(entry)) {
      bag.add(entryPath, "PACK_INVALID_MANIFEST", `a reference must be an object.`);
      return;
    }
    checkKeys(entry, REF_KEYS, entryPath, bag);
    if (!isFlatToken(entry["id"])) {
      bag.add(`${entryPath}.id`, "PACK_INVALID_MANIFEST", `reference id must be a flat token.`);
    } else {
      ids.push(entry["id"]);
    }
    checkRef(entry["ref"], `${entryPath}.ref`, bag, withinRoot);
    if (!isCasHash(entry["contentHash"])) {
      bag.add(
        `${entryPath}.contentHash`,
        "PACK_INVALID_MANIFEST",
        `reference contentHash must be a "sha256:<64 lowercase hex>" handle.`,
      );
    }
  });
  return ids;
}

function checkToolHostDefinition(
  member: JsonObject,
  expectedKind: string,
  path: string,
  bag: IssueBag,
): void {
  if (isObject(member["caps"])) {
    checkKeys(member["caps"], CAPS_KEYS, `${path}.caps`, bag);
  }
  const schema = member["inputSchema"];
  if (isObject(schema) && Array.isArray(schema["fields"])) {
    (schema["fields"] as unknown[]).forEach((field, index) => {
      if (isObject(field)) {
        checkKeys(field, FIELD_KEYS, `${path}.inputSchema.fields[${index}]`, bag);
      }
    });
  }
  const definition: Record<string, unknown> = {
    id: member["id"],
    kind: expectedKind,
    version: member["version"],
    inputSchema: member["inputSchema"],
    caps: member["caps"],
    effectClass: member["effectClass"],
    outOfProcess: expectedKind === "producer",
    deterministic: member["deterministic"],
  };
  if (expectedKind === "component") {
    definition["hostBinding"] = member["hostBinding"];
  }
  try {
    defineToolHostEntry(definition as unknown as ToolHostEntryDefinition);
  } catch (error) {
    bag.add(path, "PACK_INVALID_MEMBER", (error as Error).message);
  }
  if (!(TOOL_HOST_EFFECT_CLASSES as readonly string[]).includes(String(member["effectClass"]))) {
    bag.add(
      `${path}.effectClass`,
      "PACK_INVALID_MEMBER",
      `effectClass must be one of ${JSON.stringify(TOOL_HOST_EFFECT_CLASSES)}.`,
    );
  }
  if (isObject(member["inputSchema"]) && Array.isArray(member["inputSchema"]["fields"])) {
    for (const field of member["inputSchema"]["fields"] as unknown[]) {
      if (
        isObject(field) &&
        !(TOOL_HOST_INPUT_FIELD_TYPES as readonly string[]).includes(String(field["type"]))
      ) {
        bag.add(
          `${path}.inputSchema.fields`,
          "PACK_INVALID_MEMBER",
          `input field type must be one of ${JSON.stringify(TOOL_HOST_INPUT_FIELD_TYPES)}.`,
        );
      }
    }
  }
}

function checkMember(
  member: unknown,
  expectedKind: "component" | "producer",
  path: string,
  bag: IssueBag,
): { id: string | null; status: string | null; checks: string[] } {
  if (!isObject(member)) {
    bag.add(path, "PACK_INVALID_MANIFEST", `a ${expectedKind} member must be an object.`);
    return { id: null, status: null, checks: [] };
  }
  checkKeys(member, MEMBER_KEYS, path, bag);

  if (!isFlatToken(member["id"])) {
    bag.add(`${path}.id`, "PACK_INVALID_MEMBER", `member id must be a flat token.`);
  }
  if (!isFlatToken(member["version"])) {
    bag.add(`${path}.version`, "PACK_INVALID_MEMBER", `member version must be a flat token.`);
  }
  if (member["kind"] !== expectedKind) {
    bag.add(
      `${path}.kind`,
      "PACK_INVALID_MEMBER",
      `a member declared in \`${expectedKind}s\` must have kind ${JSON.stringify(expectedKind)}.`,
    );
  }

  const status = member["implementationStatus"];
  if (
    typeof status !== "string" ||
    !(PACK_IMPLEMENTATION_STATUSES as readonly string[]).includes(status)
  ) {
    bag.add(
      `${path}.implementationStatus`,
      "PACK_UNKNOWN_STATUS",
      `implementationStatus must be one of the FP07 vocabulary ${JSON.stringify(PACK_IMPLEMENTATION_STATUSES)}.`,
    );
  }

  const checks = isStringArray(member["checks"]) ? [...member["checks"]] : [];
  if (!isStringArray(member["checks"])) {
    bag.add(`${path}.checks`, "PACK_INVALID_MEMBER", `checks must be an array of check ids.`);
  }

  if (!isCasHash(member["contentHash"])) {
    bag.add(
      `${path}.contentHash`,
      "PACK_INVALID_MEMBER",
      `member contentHash must be a "sha256:<64 lowercase hex>" handle.`,
    );
  }

  if (status === "external") {
    if (!isFlatToken(member["gatewayRef"])) {
      bag.add(
        `${path}.gatewayRef`,
        "PACK_INVALID_MEMBER",
        `an \`external\` member must declare a gateway reference (gatewayRef) in addition to its check reference.`,
      );
    }
    if (!isFlatToken(member["costClass"])) {
      bag.add(
        `${path}.costClass`,
        "PACK_INVALID_MEMBER",
        `an \`external\` member must declare a cost class (costClass) in addition to its check reference.`,
      );
    }
  }

  if (
    expectedKind === "component" &&
    (typeof member["hostBinding"] !== "string" ||
      getComponentDescriptor(member["hostBinding"]) === null)
  ) {
    bag.add(
      `${path}.hostBinding`,
      "PACK_COMPONENT_NOT_REGISTERED",
      `hostBinding must name a registered repository-owned frame component; got ${JSON.stringify(member["hostBinding"])}.`,
    );
  }

  checkToolHostDefinition(member, expectedKind, path, bag);

  return {
    id: typeof member["id"] === "string" ? member["id"] : null,
    status: typeof status === "string" ? status : null,
    checks,
  };
}

/**
 * Validate a candidate pack manifest. Fail-closed: a manifest with any issue
 * yields `valid: false` and a `null` manifest — it never partially loads.
 */
export function validatePackManifest(raw: unknown): PackManifestValidationResult {
  const bag = new IssueBag();
  if (!isObject(raw)) {
    bag.add("", "PACK_INVALID_MANIFEST", "a capability pack manifest must be a JSON object.");
    return { valid: false, manifest: null, issues: bag.issues };
  }

  checkKeys(raw, MANIFEST_KEYS, "", bag);

  if (raw["schemaVersion"] !== PACK_MANIFEST_SCHEMA_VERSION) {
    bag.add(
      "schemaVersion",
      "PACK_INVALID_MANIFEST",
      `schemaVersion must be ${JSON.stringify(PACK_MANIFEST_SCHEMA_VERSION)}.`,
    );
  }
  if (!isFlatToken(raw["packId"])) {
    bag.add("packId", "PACK_INVALID_MANIFEST", "packId must be a flat token.");
  }
  if (!isFlatToken(raw["version"])) {
    bag.add("version", "PACK_INVALID_MANIFEST", "version must be a flat token.");
  }

  const root =
    typeof raw["root"] === "string" && isSafeRelativePath(raw["root"]) ? raw["root"] : null;
  if (root === null) {
    bag.add(
      "root",
      "PACK_INVALID_MANIFEST",
      "root must be a safe relative path (the pack root directory, I-3).",
    );
  }

  const licence = raw["licence"];
  if (!isObject(licence)) {
    bag.add(
      "licence",
      "PACK_INVALID_LICENCE",
      "licence must be an object with name and attribution.",
    );
  } else {
    checkKeys(licence, LICENCE_KEYS, "licence", bag);
    if (typeof licence["name"] !== "string" || licence["name"].length === 0) {
      bag.add("licence.name", "PACK_INVALID_LICENCE", "licence.name must be a non-empty string.");
    }
    if (typeof licence["attribution"] !== "string" || licence["attribution"].length === 0) {
      bag.add(
        "licence.attribution",
        "PACK_INVALID_LICENCE",
        "licence.attribution must be a non-empty attribution string.",
      );
    }
    if (licence["note"] !== undefined && typeof licence["note"] !== "string") {
      bag.add(
        "licence.note",
        "PACK_INVALID_LICENCE",
        "licence.note must be a string when present.",
      );
    }
  }

  const tools = raw["tools"];
  if (!Array.isArray(tools)) {
    bag.add("tools", "PACK_INVALID_MANIFEST", "tools must be an array (empty in v1).");
  } else if (tools.length > 0) {
    bag.add(
      "tools",
      "PACK_TOOL_SURFACE_FORBIDDEN",
      "a pack may not declare a model-visible tool in v1: the 9-tool surface is frozen (AI-04) and pack management is app-side.",
    );
  }

  const checkIds = checkRefList(raw["checks"], "checks", bag, null);
  const checkIdSet = new Set(checkIds);
  checkRefList(raw["knowledge"], "knowledge", bag, root);
  checkRefList(raw["assets"], "assets", bag, root);

  const memberIds: string[] = [];
  const implementedWithoutCheck: string[] = [];
  const unresolved: Array<{ path: string; id: string }> = [];

  const components = Array.isArray(raw["components"]) ? raw["components"] : null;
  const producers = Array.isArray(raw["producers"]) ? raw["producers"] : null;
  if (components === null) {
    bag.add("components", "PACK_INVALID_MANIFEST", "components must be an array.");
  }
  if (producers === null) {
    bag.add("producers", "PACK_INVALID_MANIFEST", "producers must be an array.");
  }

  const memberLists: Array<{
    list: unknown[] | null;
    kind: "component" | "producer";
    key: string;
  }> = [
    { list: components, kind: "component", key: "components" },
    { list: producers, kind: "producer", key: "producers" },
  ];
  for (const { list, kind, key } of memberLists) {
    if (list === null) continue;
    list.forEach((member, index) => {
      const path = `${key}[${index}]`;
      const result = checkMember(member, kind, path, bag);
      if (result.id !== null) memberIds.push(result.id);
      if (result.status !== null && isImplementedStatus(result.status as never)) {
        if (result.checks.length === 0) implementedWithoutCheck.push(path);
        for (const checkId of result.checks) {
          if (!checkIdSet.has(checkId)) unresolved.push({ path, id: checkId });
        }
      }
      if (isObject(member)) {
        const declared = member["contentHash"];
        if (isCasHash(declared) && computeMemberContentHash(member) !== declared) {
          bag.add(
            `${path}.contentHash`,
            "PACK_MEMBER_HASH_MISMATCH",
            `the member content hash does not match its content (a member changed without updating its hash).`,
          );
        }
      }
    });
  }

  for (const path of implementedWithoutCheck) {
    bag.add(
      path,
      "PACK_IMPLEMENTED_WITHOUT_CHECK",
      "a member claiming an implemented (`wired`/`external`) status must reference a passing check.",
    );
  }
  for (const { path, id } of unresolved) {
    bag.add(
      path,
      "PACK_CHECK_NOT_FOUND",
      `the check reference ${JSON.stringify(id)} does not resolve to a declared check.`,
    );
  }

  const seen = new Set<string>();
  for (const id of memberIds) {
    if (seen.has(id)) {
      bag.add(
        "components",
        "PACK_DUPLICATE_MEMBER",
        `member id ${JSON.stringify(id)} is declared more than once.`,
      );
    }
    seen.add(id);
  }

  if (isCasHash(raw["contentHash"]) && computePackContentHash(raw) !== raw["contentHash"]) {
    bag.add(
      "contentHash",
      "PACK_CONTENT_HASH_MISMATCH",
      "the manifest content hash does not match its content (the manifest changed without updating its hash).",
    );
  } else if (!isCasHash(raw["contentHash"])) {
    bag.add(
      "contentHash",
      "PACK_INVALID_MANIFEST",
      `manifest contentHash must be a "sha256:<64 lowercase hex>" handle.`,
    );
  }

  if (bag.issues.length > 0) {
    return { valid: false, manifest: null, issues: bag.issues };
  }
  return { valid: true, manifest: raw as unknown as CapabilityPackManifest, issues: [] };
}

/**
 * Validate and fail closed: throws {@link CapabilityPackError} naming the issues
 * when the manifest is not admissible.
 */
export function assertPackManifest(raw: unknown): CapabilityPackManifest {
  const result = validatePackManifest(raw);
  if (!result.valid || result.manifest === null) {
    const summary = result.issues
      .map((issue) => `${issue.path || "<root>"}: ${issue.message}`)
      .join(" ");
    throw new CapabilityPackError(
      "PACK_INVALID_MANIFEST",
      `capability pack manifest is invalid: ${summary}`,
      result.issues,
    );
  }
  return result.manifest;
}
