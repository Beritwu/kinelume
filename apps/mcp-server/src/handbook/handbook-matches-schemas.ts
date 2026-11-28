// FP39-master-handbook (DRAFT) — schema-drift check for the Master Handbook.
//
// Node document docs/construction/VM-FACTORY-001/FP39-master-handbook.md §9/§10:
// the handbook must be checked against the real schemas so drift fails a test.
// `handbookMatchesSchemas()` reads the handbook pages in `docs/handbook/`,
// extracts the machine-readable `handbook-tool` and `handbook-error-codes`
// blocks, and compares them with the authoritative sources:
//
//   * the frozen 9-tool surface `listTools()` (apps/mcp-server/src/tools);
//   * the real error-code vocabularies exported by `@motion/core` and
//     `@motion/export-ffmpeg`, plus the gateway / facade / project-command /
//     renderer-document code sets, each carrying its authoritative source path.
//
// Placement note (node §7): the check lives under `apps/mcp-server/src/handbook/`
// because it must import the authoritative `listTools()` that only the app owns;
// a `packages/*` location would require an illegal `packages -> apps` dependency.
// It is not re-exported from the package root, so it adds no production surface.
//
// The function is pure over its inputs: every precondition is passed in or read
// from disk, so the negative tests (a documented parameter deleted from a schema
// copy; a documented tool name absent from the tool list) exercise the exact same
// code path as the positive check.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CONTENT_COMPONENT_IDS,
  CONTENT_COMPONENT_ISSUE_CODES,
  CONTENT_COMPONENT_PARAMETERS,
  EXPORT_ORCHESTRATION_DIAGNOSTIC_CODES,
  RENDER_STEP_FAILURE_CODES,
  type ContentComponentParameter,
} from "@motion/core";
import { EXPORT_ERROR_CODES } from "@motion/export-ffmpeg";

import { TOOL_GROUPS, listTools, toolNamesInGroup, type ToolDescriptor } from "../tools/index.js";
import { REVIEW_IMAGE_LIMITS, REVIEW_IMAGE_MIME_TYPES } from "../server/review-image.js";

/** A machine-readable parameter entry parsed from a `handbook-tool` block. */
export interface DocumentedParam {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly minProperties?: number;
  readonly enum?: readonly string[];
  /** Nested property names, compared for object-typed params (e.g. `update_shot.patch`). */
  readonly properties?: readonly string[];
  readonly note?: string;
}

/** A machine-readable tool entry parsed from a `handbook-tool` block. */
export interface DocumentedTool {
  readonly name: string;
  readonly group: string;
  readonly purpose: string;
  readonly params: readonly DocumentedParam[];
}

/** One error-code vocabulary and the repository source that owns it. */
export interface ErrorCodeVocabulary {
  readonly source: string;
  readonly codes: readonly string[];
}

/**
 * Error-code vocabularies the 9 tools can surface, each bound to the file that
 * owns it. The two array-valued groups are imported from their real exports in
 * `realErrorCodeVocabularies()`; the four literal groups below are re-asserted
 * against their source files by the drift test, so a silent edit cannot rot them.
 */
export const TYPED_ERROR_CODE_SOURCES = {
  // The gateway codes are spread across errors.ts, invoke.ts and the security
  // admission boundary, so the source is the whole gateway directory.
  gateway: "apps/mcp-server/src/gateway",
  facade: "packages/core/src/agent-facade/errors.ts",
  command: "packages/core/src/commands/errors.ts",
  rendererDocument: "packages/project-store/src/renderer-documents/errors.ts",
  // FP15: the review-image transport's `TRANSPORT_*` / `EVIDENCE_*` vocabulary.
  reviewImage: "apps/mcp-server/src/server/review-image.ts",
  // FP37: the content-component parameter issue codes.
  contentComponents: "packages/core/src/frame-component/content-components.ts",
} as const;

export const GATEWAY_ERROR_CODES = [
  "unknown-tool",
  "invalid-arguments",
  "unauthenticated",
  "anonymous-identity",
  "project-not-found",
  "stale-revision",
  "unknown-error",
] as const;

export const FACADE_ERROR_CODES = [
  "invalid-target-ref",
  "unsupported-input",
  "facade-target-not-found",
  "capability-family-unavailable",
  "renderer-unavailable",
  "capability-rejected",
] as const;

export const COMMAND_ERROR_CODES = [
  "validation_failed",
  "project_not_found",
  "shot_not_found",
  "stale-revision",
  "revision_not_found",
] as const;

export const RENDERER_DOCUMENT_ERROR_CODES = [
  "not-found",
  "hash-mismatch",
  "wrong-project",
  "wrong-kind-or-version",
  "unregistered-kind",
  "unsafe",
  "legacy-document",
  "membership-not-from-admission",
] as const;

/**
 * FP15 review-image transport codes (`ReviewImageTransportErrorCode`). The union
 * is a TypeScript type, so it is re-listed here as a runtime array and
 * source-referenced against `apps/mcp-server/src/server/review-image.ts` by the
 * drift test (an edit that drops a member from the owning file is caught).
 */
export const REVIEW_IMAGE_TRANSPORT_ERROR_CODES = [
  "TRANSPORT_INVALID_REQUEST",
  "TRANSPORT_COUNT_EXCEEDED",
  "TRANSPORT_BYTES_EXCEEDED",
  "TRANSPORT_TOTAL_BYTES_EXCEEDED",
  "TRANSPORT_FRAME_EXCEEDED",
  "TRANSPORT_MIME_NOT_ALLOWED",
  "TRANSPORT_MIME_MISMATCH",
  "TRANSPORT_DIMENSION_EXCEEDED",
  "TRANSPORT_DIMENSIONS_UNREADABLE",
  "TRANSPORT_QUALITY_OUT_OF_RANGE",
  "TRANSPORT_RAW_FRAME_REJECTED",
  "TRANSPORT_PATH_REJECTED",
  "TRANSPORT_URL_REJECTED",
  "TRANSPORT_RESOURCE_LINK_REJECTED",
  "TRANSPORT_BINDING_MISSING",
  "TRANSPORT_BINDING_MISMATCH",
  "TRANSPORT_HASH_MISMATCH",
  "TRANSPORT_DERIVE_UNAVAILABLE",
  "TRANSPORT_DERIVE_IDENTITY_NOT_NEW",
  "TRANSPORT_DERIVE_ADMISSION_FAILED",
  "TRANSPORT_STRUCTURED_CONTENT_CONFLICT",
  "EVIDENCE_MISSING",
  "EVIDENCE_TAMPERED",
  "EVIDENCE_EXPIRED",
  "EVIDENCE_INELIGIBLE",
] as const;

/** The default handbook directory, resolved from this module's location. */
export function defaultHandbookDirectory(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", "..", "..", "docs", "handbook");
}

/** Every error-code vocabulary the tools can surface, with its owning source. */
export function realErrorCodeVocabularies(): readonly ErrorCodeVocabulary[] {
  return [
    { source: TYPED_ERROR_CODE_SOURCES.gateway, codes: [...GATEWAY_ERROR_CODES] },
    { source: TYPED_ERROR_CODE_SOURCES.facade, codes: [...FACADE_ERROR_CODES] },
    { source: TYPED_ERROR_CODE_SOURCES.command, codes: [...COMMAND_ERROR_CODES] },
    {
      source: TYPED_ERROR_CODE_SOURCES.rendererDocument,
      codes: [...RENDERER_DOCUMENT_ERROR_CODES],
    },
    {
      source: "packages/core/src/export-orchestration/contract.ts",
      codes: [...EXPORT_ORCHESTRATION_DIAGNOSTIC_CODES],
    },
    {
      source: "packages/core/src/export-orchestration/render-step-error.ts",
      codes: [...RENDER_STEP_FAILURE_CODES],
    },
    { source: "packages/export-ffmpeg/src/errors.ts", codes: [...EXPORT_ERROR_CODES] },
    {
      source: TYPED_ERROR_CODE_SOURCES.reviewImage,
      codes: [...REVIEW_IMAGE_TRANSPORT_ERROR_CODES],
    },
    {
      source: TYPED_ERROR_CODE_SOURCES.contentComponents,
      codes: [...CONTENT_COMPONENT_ISSUE_CODES],
    },
  ];
}

/** The union of every real tool-returnable error code. */
export function realErrorCodes(): readonly string[] {
  const all = new Set<string>();
  for (const vocabulary of realErrorCodeVocabularies()) {
    for (const code of vocabulary.codes) {
      all.add(code);
    }
  }
  return [...all];
}

/** Extract the raw body of every ```` ```handbook-tool ```` fenced block. */
export function extractBlocks(text: string, infoString: string): readonly string[] {
  const pattern = new RegExp("```" + infoString + "\\r?\\n([\\s\\S]*?)```", "g");
  const bodies: string[] = [];
  let match = pattern.exec(text);
  while (match !== null) {
    bodies.push(match[1] ?? "");
    match = pattern.exec(text);
  }
  return bodies;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      return undefined;
    }
    out.push(item);
  }
  return out;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseParam(raw: unknown): DocumentedParam | undefined {
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  const name = record["name"];
  const type = record["type"];
  const required = record["required"];
  if (typeof name !== "string" || name.length === 0 || typeof type !== "string") {
    return undefined;
  }
  const param: {
    name: string;
    type: string;
    required: boolean;
    minimum?: number;
    maximum?: number;
    minLength?: number;
    minProperties?: number;
    enum?: readonly string[];
    properties?: readonly string[];
    note?: string;
  } = {
    name,
    type,
    required: required === true,
  };
  const minimum = optionalNumber(record["minimum"]);
  if (minimum !== undefined) {
    param.minimum = minimum;
  }
  const maximum = optionalNumber(record["maximum"]);
  if (maximum !== undefined) {
    param.maximum = maximum;
  }
  const minLength = optionalNumber(record["minLength"]);
  if (minLength !== undefined) {
    param.minLength = minLength;
  }
  const minProperties = optionalNumber(record["minProperties"]);
  if (minProperties !== undefined) {
    param.minProperties = minProperties;
  }
  const enumValues = asStringArray(record["enum"]);
  if (enumValues !== undefined) {
    param.enum = enumValues;
  }
  const properties = asStringArray(record["properties"]);
  if (properties !== undefined) {
    param.properties = properties;
  }
  if (typeof record["note"] === "string") {
    param.note = record["note"];
  }
  return param;
}

/** Parse one `handbook-tool` block body into a {@link DocumentedTool}. */
export function parseDocumentedTool(body: string): DocumentedTool {
  const parsed = JSON.parse(body) as unknown;
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("handbook-tool block is not a JSON object");
  }
  const record = parsed as Record<string, unknown>;
  const name = record["name"];
  const group = record["group"];
  const purpose = record["purpose"];
  const paramsRaw = record["params"];
  if (typeof name !== "string" || typeof group !== "string") {
    throw new Error("handbook-tool block is missing a string name/group");
  }
  if (!Array.isArray(paramsRaw)) {
    throw new Error(`handbook-tool ${name} has no params array`);
  }
  const params: DocumentedParam[] = [];
  for (const rawParam of paramsRaw) {
    const param = parseParam(rawParam);
    if (param === undefined) {
      throw new Error(`handbook-tool ${name} has a malformed parameter entry`);
    }
    params.push(param);
  }
  return {
    name,
    group,
    purpose: typeof purpose === "string" ? purpose : "",
    params,
  };
}

/** Parse every documented tool across a set of handbook markdown files. */
export function parseDocumentedTools(text: string): readonly DocumentedTool[] {
  const tools: DocumentedTool[] = [];
  for (const body of extractBlocks(text, "handbook-tool")) {
    tools.push(parseDocumentedTool(body));
  }
  return tools;
}

/** Parse the union of every `handbook-error-codes` block (a JSON string array). */
export function parseDocumentedErrorCodes(text: string): readonly string[] {
  const codes = new Set<string>();
  for (const body of extractBlocks(text, "handbook-error-codes")) {
    const parsed = JSON.parse(body) as unknown;
    const list = asStringArray(parsed);
    if (list === undefined) {
      throw new Error("handbook-error-codes block is not a JSON string array");
    }
    for (const code of list) {
      codes.add(code);
    }
  }
  return [...codes];
}

/** Every `PENDING(FPxx)` marker found in the handbook text, de-duplicated. */
export function findPendingMarkers(text: string): readonly string[] {
  const markers = new Set<string>();
  const pattern = /PENDING\((FP\d{2})\)/g;
  let match = pattern.exec(text);
  while (match !== null) {
    markers.add(match[1] ?? "");
    match = pattern.exec(text);
  }
  return [...markers].sort();
}

// ---------------------------------------------------------------------------
// FP37 content components (the parameter tables in content-components.md)
// ---------------------------------------------------------------------------

/** One documented parameter of a content component. */
export interface DocumentedComponentParam {
  readonly name: string;
  readonly kind: string;
  readonly required: boolean;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly maxLength?: number;
  readonly default?: number | string | boolean;
  readonly enumValues?: readonly string[];
}

/** One documented content component (`handbook-component` block). */
export interface DocumentedComponent {
  readonly id: string;
  readonly version?: string;
  readonly params: readonly DocumentedComponentParam[];
}

function optionalScalar(value: unknown): number | string | boolean | undefined {
  return typeof value === "number" || typeof value === "string" || typeof value === "boolean"
    ? value
    : undefined;
}

function parseComponentParam(raw: unknown): DocumentedComponentParam | undefined {
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  const name = record["name"];
  const kind = record["kind"];
  if (typeof name !== "string" || name.length === 0 || typeof kind !== "string") {
    return undefined;
  }
  const param: {
    name: string;
    kind: string;
    required: boolean;
    minimum?: number;
    maximum?: number;
    maxLength?: number;
    default?: number | string | boolean;
    enumValues?: readonly string[];
  } = { name, kind, required: record["required"] === true };
  const minimum = optionalNumber(record["minimum"]);
  if (minimum !== undefined) param.minimum = minimum;
  const maximum = optionalNumber(record["maximum"]);
  if (maximum !== undefined) param.maximum = maximum;
  const maxLength = optionalNumber(record["maxLength"]);
  if (maxLength !== undefined) param.maxLength = maxLength;
  const defaultValue = optionalScalar(record["default"]);
  if (defaultValue !== undefined) param.default = defaultValue;
  const enumValues = asStringArray(record["enumValues"]);
  if (enumValues !== undefined) param.enumValues = enumValues;
  return param;
}

/** Parse one `handbook-component` block body into a {@link DocumentedComponent}. */
export function parseDocumentedComponent(body: string): DocumentedComponent {
  const parsed = JSON.parse(body) as unknown;
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("handbook-component block is not a JSON object");
  }
  const record = parsed as Record<string, unknown>;
  const id = record["id"];
  const paramsRaw = record["params"];
  if (typeof id !== "string" || id.length === 0) {
    throw new Error("handbook-component block is missing a string id");
  }
  if (!Array.isArray(paramsRaw)) {
    throw new Error(`handbook-component ${id} has no params array`);
  }
  const params: DocumentedComponentParam[] = [];
  for (const rawParam of paramsRaw) {
    const param = parseComponentParam(rawParam);
    if (param === undefined) {
      throw new Error(`handbook-component ${id} has a malformed parameter entry`);
    }
    params.push(param);
  }
  const component: { id: string; version?: string; params: DocumentedComponentParam[] } = {
    id,
    params,
  };
  if (typeof record["version"] === "string") component.version = record["version"];
  return component;
}

/** Parse every documented content component across a set of handbook files. */
export function parseDocumentedComponents(text: string): readonly DocumentedComponent[] {
  const components: DocumentedComponent[] = [];
  for (const body of extractBlocks(text, "handbook-component")) {
    components.push(parseDocumentedComponent(body));
  }
  return components;
}

/**
 * Compare documented content components with the real
 * `CONTENT_COMPONENT_PARAMETERS` schema. Pure; returns mismatch strings.
 */
export function compareComponents(
  documented: readonly DocumentedComponent[],
  real: Readonly<Record<string, readonly ContentComponentParameter[]>> = CONTENT_COMPONENT_PARAMETERS,
): string[] {
  const mismatches: string[] = [];
  const documentedIds = documented.map((component) => component.id);
  const realIds = Object.keys(real);
  for (const id of documentedIds) {
    if (!realIds.includes(id)) {
      mismatches.push(`documented component ${id} is not a registered content component`);
    }
  }
  for (const id of realIds) {
    if (!documentedIds.includes(id)) {
      mismatches.push(`registered content component ${id} is not documented in the handbook`);
    }
  }
  for (const component of documented) {
    const schema = real[component.id];
    if (schema === undefined) continue;
    const schemaNames = schema.map((param) => param.name);
    const documentedNames = component.params.map((param) => param.name);
    for (const name of documentedNames) {
      if (!schemaNames.includes(name)) {
        mismatches.push(`${component.id}.${name}: documented but absent from the component schema`);
      }
    }
    for (const name of schemaNames) {
      if (!documentedNames.includes(name)) {
        mismatches.push(`${component.id}.${name}: present in the component schema but not documented`);
      }
    }
    for (const param of component.params) {
      const schemaParam = schema.find((candidate) => candidate.name === param.name);
      if (schemaParam === undefined) continue;
      const prefix = `${component.id}.${param.name}`;
      if (schemaParam.kind !== param.kind) {
        mismatches.push(`${prefix}: kind documented as ${param.kind} but schema has ${schemaParam.kind}`);
      }
      const schemaRequired = schemaParam.optional !== true;
      if (schemaRequired !== param.required) {
        mismatches.push(
          `${prefix}: required documented as ${param.required} but schema says ${schemaRequired}`,
        );
      }
      const numericKeys: ReadonlyArray<"minimum" | "maximum" | "maxLength"> = [
        "minimum",
        "maximum",
        "maxLength",
      ];
      for (const key of numericKeys) {
        if (param[key] !== schemaParam[key]) {
          mismatches.push(
            `${prefix}: ${key} documented as ${String(param[key])} but schema has ${String(schemaParam[key])}`,
          );
        }
      }
      if (param.default !== schemaParam.default) {
        mismatches.push(
          `${prefix}: default documented as ${String(param.default)} but schema has ${String(schemaParam.default)}`,
        );
      }
      if (param.enumValues !== undefined || schemaParam.enumValues !== undefined) {
        const left = param.enumValues ?? [];
        const right = schemaParam.enumValues ?? [];
        if (!sameStringSet(left, right)) {
          mismatches.push(
            `${prefix}: enumValues documented [${sorted(left).join(",")}] but schema [${sorted(right).join(",")}]`,
          );
        }
      }
    }
  }
  return mismatches;
}

/** The registered FP37 content-component ids (the reverse side of the check). */
export function realContentComponentIds(): readonly string[] {
  return [...CONTENT_COMPONENT_IDS];
}

// ---------------------------------------------------------------------------
// FP15 review-image limits (the caps table in review-images.md)
// ---------------------------------------------------------------------------

/** The documented `handbook-review-image-limits` block. */
export interface DocumentedReviewImageLimits {
  readonly mimeTypes?: readonly string[];
  readonly maxImagesPerCall?: number;
  readonly maxImageBytes?: number;
  readonly maxTotalBytes?: number;
  readonly maxDimensionPx?: number;
  readonly minQuality?: number;
  readonly maxQuality?: number;
  readonly maxStdioFrameBytes?: number;
}

/** Parse the single `handbook-review-image-limits` block, or `undefined`. */
export function parseDocumentedReviewImageLimits(
  text: string,
): DocumentedReviewImageLimits | undefined {
  const bodies = extractBlocks(text, "handbook-review-image-limits");
  const first = bodies[0];
  if (first === undefined) {
    return undefined;
  }
  const parsed = JSON.parse(first) as unknown;
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("handbook-review-image-limits block is not a JSON object");
  }
  return parsed as DocumentedReviewImageLimits;
}

/** Compare documented review-image caps with the real `REVIEW_IMAGE_LIMITS`. */
export function compareReviewImageLimits(
  documented: DocumentedReviewImageLimits | undefined,
  limits: typeof REVIEW_IMAGE_LIMITS = REVIEW_IMAGE_LIMITS,
  mimeTypes: readonly string[] = REVIEW_IMAGE_MIME_TYPES,
): string[] {
  if (documented === undefined) {
    return ["no handbook-review-image-limits block found in the handbook"];
  }
  const mismatches: string[] = [];
  const numericKeys: ReadonlyArray<keyof DocumentedReviewImageLimits & keyof typeof REVIEW_IMAGE_LIMITS> =
    [
      "maxImagesPerCall",
      "maxImageBytes",
      "maxTotalBytes",
      "maxDimensionPx",
      "minQuality",
      "maxQuality",
      "maxStdioFrameBytes",
    ];
  for (const key of numericKeys) {
    if (documented[key] !== limits[key]) {
      mismatches.push(
        `review-image ${key} documented as ${String(documented[key])} but REVIEW_IMAGE_LIMITS has ${limits[key]}`,
      );
    }
  }
  const documentedMime = documented.mimeTypes ?? [];
  if (!sameStringSet(documentedMime, mimeTypes)) {
    mismatches.push(
      `review-image mimeTypes documented [${sorted(documentedMime).join(",")}] but REVIEW_IMAGE_MIME_TYPES [${sorted(mimeTypes).join(",")}]`,
    );
  }
  return mismatches;
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return sorted(left).join("\u0000") === sorted(right).join("\u0000");
}

function schemaProperty(
  schema: Record<string, unknown>,
  name: string,
): Record<string, unknown> | undefined {
  const properties = schema["properties"];
  if (typeof properties !== "object" || properties === null) {
    return undefined;
  }
  const prop = (properties as Record<string, unknown>)[name];
  return typeof prop === "object" && prop !== null ? (prop as Record<string, unknown>) : undefined;
}

function requiredNames(schema: Record<string, unknown>): string[] {
  const required = asStringArray(schema["required"]);
  return required ?? [];
}

function compareParam(
  toolName: string,
  documented: DocumentedParam,
  schema: Record<string, unknown>,
  mismatches: string[],
): void {
  const prop = schemaProperty(schema, documented.name);
  if (prop === undefined) {
    mismatches.push(`${toolName}.${documented.name}: documented but absent from the input schema`);
    return;
  }
  const schemaType = prop["type"];
  if (schemaType !== documented.type) {
    mismatches.push(
      `${toolName}.${documented.name}: type documented as ${documented.type} but schema has ${String(schemaType)}`,
    );
  }
  const documentedRequired = documented.required;
  const schemaRequired = requiredNames(schema).includes(documented.name);
  if (documentedRequired !== schemaRequired) {
    mismatches.push(
      `${toolName}.${documented.name}: required documented as ${documentedRequired} but schema says ${schemaRequired}`,
    );
  }
  const numericKeys: Array<
    keyof DocumentedParam & ("minimum" | "maximum" | "minLength" | "minProperties")
  > = ["minimum", "maximum", "minLength", "minProperties"];
  for (const key of numericKeys) {
    const documentedValue = documented[key];
    const schemaValue = optionalNumber(prop[key]);
    if (documentedValue !== schemaValue) {
      mismatches.push(
        `${toolName}.${documented.name}: ${key} documented as ${String(documentedValue)} but schema has ${String(schemaValue)}`,
      );
    }
  }
  const documentedEnum = documented.enum;
  const schemaEnum = asStringArray(prop["enum"]);
  if (documentedEnum !== undefined || schemaEnum !== undefined) {
    const left = documentedEnum ?? [];
    const right = schemaEnum ?? [];
    if (!sameStringSet(left, right)) {
      mismatches.push(
        `${toolName}.${documented.name}: enum documented [${sorted(left).join(",")}] but schema [${sorted(right).join(",")}]`,
      );
    }
  }
  const documentedProperties = documented.properties;
  if (documentedProperties !== undefined) {
    const schemaProperties = prop["properties"];
    const names =
      typeof schemaProperties === "object" && schemaProperties !== null
        ? Object.keys(schemaProperties as Record<string, unknown>)
        : [];
    if (!sameStringSet(documentedProperties, names)) {
      mismatches.push(
        `${toolName}.${documented.name}: nested properties documented [${sorted(documentedProperties).join(",")}] but schema [${sorted(names).join(",")}]`,
      );
    }
  }
}

/**
 * Compare a documented tool surface with the real frozen tool descriptors.
 *
 * Pure: `groupOf` maps a tool name to its frozen group; `defs` is the real
 * `listTools()` (or a modified copy in a test).
 */
export function compareTools(
  documented: readonly DocumentedTool[],
  defs: readonly ToolDescriptor[],
  groupOf: (name: string) => string | undefined,
): string[] {
  const mismatches: string[] = [];
  const documentedNames = documented.map((tool) => tool.name);
  const actualNames = defs.map((tool) => tool.name);
  for (const name of documentedNames) {
    if (!actualNames.includes(name)) {
      mismatches.push(`documented tool ${name} is not in the frozen tool list`);
    }
  }
  for (const name of actualNames) {
    if (!documentedNames.includes(name)) {
      mismatches.push(`frozen tool ${name} is not documented in the handbook`);
    }
  }
  for (const tool of documented) {
    const descriptor = defs.find((candidate) => candidate.name === tool.name);
    if (descriptor === undefined) {
      continue;
    }
    const documentedGroup = tool.group;
    const actualGroup = groupOf(tool.name);
    if (documentedGroup !== actualGroup) {
      mismatches.push(
        `${tool.name}: group documented as ${documentedGroup} but the frozen group is ${String(actualGroup)}`,
      );
    }
    const schema = descriptor.inputSchema;
    const schemaParamNames =
      typeof schema["properties"] === "object" && schema["properties"] !== null
        ? Object.keys(schema["properties"] as Record<string, unknown>)
        : [];
    const documentedParamNames = tool.params.map((param) => param.name);
    for (const name of documentedParamNames) {
      if (!schemaParamNames.includes(name)) {
        mismatches.push(`${tool.name}.${name}: documented but absent from the input schema`);
      }
    }
    for (const name of schemaParamNames) {
      if (!documentedParamNames.includes(name)) {
        mismatches.push(`${tool.name}.${name}: present in the input schema but not documented`);
      }
    }
    for (const param of tool.params) {
      compareParam(tool.name, param, schema, mismatches);
    }
  }
  return mismatches;
}

/** Options for {@link handbookMatchesSchemas}. */
export interface HandbookMatchOptions {
  readonly handbookDir?: string;
  readonly defs?: readonly ToolDescriptor[];
  readonly codeVocabularies?: readonly ErrorCodeVocabulary[];
  /** The real content-component schema (default {@link CONTENT_COMPONENT_PARAMETERS}). */
  readonly components?: Readonly<Record<string, readonly ContentComponentParameter[]>>;
  /** The real review-image caps (default {@link REVIEW_IMAGE_LIMITS}). */
  readonly reviewImageLimits?: typeof REVIEW_IMAGE_LIMITS;
  /** When true (the FINAL handbook), any PENDING marker is a mismatch. */
  readonly requireNoPending?: boolean;
  /** PENDING node ids permitted in the DRAFT (default: FP08, FP13, FP15, FP37). */
  readonly allowedPending?: readonly string[];
}

/** The structured drift report returned by {@link handbookMatchesSchemas}. */
export interface HandbookMatchReport {
  readonly ok: boolean;
  readonly mismatches: readonly string[];
  readonly documentedTools: readonly string[];
  readonly actualTools: readonly string[];
  readonly documentedComponents: readonly string[];
  readonly actualComponents: readonly string[];
  readonly documentedErrorCodes: readonly string[];
  readonly missingErrorCodes: readonly string[];
  readonly pendingMarkers: readonly string[];
}

function readHandbookText(handbookDir: string): string {
  const parts: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        parts.push(readFileSync(path, "utf8"));
      }
    }
  };
  walk(handbookDir);
  return parts.join("\n");
}

/**
 * The node §9 check: does the handbook's documented surface match the real
 * schemas? Returns `{ ok, mismatches }` — never throws on a mismatch.
 */
export function handbookMatchesSchemas(options: HandbookMatchOptions = {}): HandbookMatchReport {
  const handbookDir = options.handbookDir ?? defaultHandbookDirectory();
  const defs = options.defs ?? listTools();
  const vocabularies = options.codeVocabularies ?? realErrorCodeVocabularies();
  const allowedPending = options.allowedPending ?? ["FP08", "FP13", "FP15", "FP37"];
  const requireNoPending = options.requireNoPending ?? false;

  const text = readHandbookText(handbookDir);
  const documented = parseDocumentedTools(text);

  const groupOf = (name: string): string | undefined => {
    for (const group of TOOL_GROUPS) {
      if (toolNamesInGroup(group).includes(name)) {
        return group;
      }
    }
    return undefined;
  };

  const mismatches: string[] = compareTools(documented, defs, groupOf);

  const documentedComponents = parseDocumentedComponents(text);
  mismatches.push(...compareComponents(documentedComponents, options.components));

  const documentedLimits = parseDocumentedReviewImageLimits(text);
  mismatches.push(...compareReviewImageLimits(documentedLimits, options.reviewImageLimits));

  const documentedErrorCodes = parseDocumentedErrorCodes(text);
  const missingErrorCodes: string[] = [];
  for (const vocabulary of vocabularies) {
    for (const code of vocabulary.codes) {
      if (!documentedErrorCodes.includes(code)) {
        const detail = `${code} (${vocabulary.source})`;
        if (!missingErrorCodes.includes(detail)) {
          missingErrorCodes.push(detail);
        }
      }
    }
  }
  for (const detail of missingErrorCodes) {
    mismatches.push(`error code not documented in the handbook error page: ${detail}`);
  }

  const pendingMarkers = findPendingMarkers(text);
  if (requireNoPending && pendingMarkers.length > 0) {
    mismatches.push(`final handbook still contains PENDING markers: ${pendingMarkers.join(", ")}`);
  }
  for (const marker of pendingMarkers) {
    if (!allowedPending.includes(marker)) {
      mismatches.push(
        `PENDING marker ${marker} names a node that is not a declared unfinished dependency (allowed: ${allowedPending.join(", ")})`,
      );
    }
  }

  return {
    ok: mismatches.length === 0,
    mismatches,
    documentedTools: documented.map((tool) => tool.name),
    actualTools: defs.map((tool) => tool.name),
    documentedComponents: documentedComponents.map((component) => component.id),
    actualComponents: Object.keys(options.components ?? CONTENT_COMPONENT_PARAMETERS),
    documentedErrorCodes,
    missingErrorCodes,
    pendingMarkers,
  };
}
