// ACR-PACK-SCHEMA-002 — fail-closed Style Pack manifest validator.
//
// Rejects unknown keys, executable code fields (`I-1`/`I-2`), external network
// references (`I-6`), malformed CAS hashes (`AI-18`), and out-of-range control
// defaults before a Style Pack can enter the catalog or reach the MCP App View.

import {
  isContentComponentId,
  validateContentComponentParams,
} from "../frame-component/content-components.js";
import { isVcgComponentId, validateVcgComponentParams } from "../frame-component/vcg-components.js";
import {
  STYLE_PACK_CONTROL_KINDS,
  STYLE_PACK_TEMPOS,
  STYLE_PACK_TIERS,
  StylePackValidationError,
  type StylePackControlDescriptor,
  type StylePackManifest,
  type StylePackPalette,
  type StylePackValidationIssue,
  type StylePackValidationResult,
} from "./contract.js";

/** Forbidden code-bearing property names (`FP36` `CODE_FIELD_NAMES` parity). */
export const FORBIDDEN_STYLE_PACK_CODE_KEYS: ReadonlySet<string> = new Set([
  "code",
  "script",
  "src",
  "body",
  "html",
  "source",
  "module",
  "bundle",
  "handler",
  "eval",
  "function",
]);

const TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  "id",
  "version",
  "title",
  "summary",
  "tier",
  "tags",
  "palette",
  "typography",
  "motionProfile",
  "recommendedCapabilities",
  "controls",
  "templateCopy",
  "starterCapabilities",
  "previewFrames",
]);

const PALETTE_KEYS: ReadonlySet<string> = new Set([
  "background",
  "surface",
  "primary",
  "secondary",
  "accent",
  "text",
]);

const TYPOGRAPHY_KEYS: ReadonlySet<string> = new Set([
  "headingFamily",
  "bodyFamily",
  "monoFamily",
  "tabularNums",
]);

const MOTION_PROFILE_KEYS: ReadonlySet<string> = new Set([
  "tempo",
  "defaultEasing",
  "recommendedFps",
]);

const CONTROL_KEYS: ReadonlySet<string> = new Set([
  "id",
  "label",
  "kind",
  "capabilityId",
  "paramName",
  "defaultValue",
  "min",
  "max",
  "step",
  "options",
]);

const CAPABILITY_PRESET_KEYS: ReadonlySet<string> = new Set(["capabilityId", "version", "params"]);

const PACK_ID_PATTERN = /^sp-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const CAS_SHA256_PATTERN = /^sha256:[0-9a-f]{64}$/;
const CAPABILITY_ID_PATTERN = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/;
const EXTERNAL_URL_PATTERN =
  /(?:https?|wss?|ftp):\/\/|(?:^|[\s"'(=])(?:file|javascript|vbscript|data|blob):/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scanForbiddenRecursive(
  value: unknown,
  path: string,
  issues: StylePackValidationIssue[],
  allowCodeContentField = false,
): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (EXTERNAL_URL_PATTERN.test(trimmed) || trimmed.startsWith("//")) {
      issues.push({
        path,
        code: "STYLE_PACK_EXTERNAL_REFERENCE_FORBIDDEN",
        message: `external or URI reference ${JSON.stringify(value)} is forbidden in Style Pack data (I-6)`,
      });
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      scanForbiddenRecursive(item, `${path}[${index}]`, issues, allowCodeContentField);
    });
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    const childPath = `${path}.${key}`;
    if (FORBIDDEN_STYLE_PACK_CODE_KEYS.has(key)) {
      issues.push({
        path: childPath,
        code: "STYLE_PACK_CODE_FIELD_FORBIDDEN",
        message: `code-bearing property ${JSON.stringify(key)} is forbidden in Style Pack manifests (I-1/I-2)`,
      });
      continue;
    }
    scanForbiddenRecursive(child, childPath, issues, allowCodeContentField);
  }
}

function checkAllowedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  issues: StylePackValidationIssue[],
): void {
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_STYLE_PACK_CODE_KEYS.has(key)) {
      continue; // Already reported as STYLE_PACK_CODE_FIELD_FORBIDDEN.
    }
    if (!allowed.has(key)) {
      issues.push({
        path: `${path}.${key}`,
        code: "STYLE_PACK_UNKNOWN_FIELD",
        message: `unknown field ${JSON.stringify(key)} in ${path}`,
      });
    }
  }
}

function validatePalette(value: unknown, issues: StylePackValidationIssue[]): void {
  if (!isRecord(value)) {
    issues.push({
      path: "$.palette",
      code: "STYLE_PACK_INVALID_FIELD",
      message: "palette must be an object",
    });
    return;
  }
  checkAllowedKeys(value, PALETTE_KEYS, "$.palette", issues);
  for (const key of PALETTE_KEYS) {
    const color = value[key];
    if (typeof color !== "string" || !HEX_COLOR_PATTERN.test(color)) {
      issues.push({
        path: `$.palette.${key}`,
        code: "STYLE_PACK_INVALID_COLOR",
        message: `palette.${key} must be a 6-digit hex color (#rrggbb)`,
      });
    }
  }
}

function validateTemplateCopy(value: unknown, issues: StylePackValidationIssue[]): void {
  const path = "$.templateCopy";
  if (!isRecord(value)) {
    issues.push({
      path,
      code: "STYLE_PACK_INVALID_FIELD",
      message: "expected a bookend copy object",
    });
    return;
  }
  checkAllowedKeys(value, new Set(["intro", "outro"]), path, issues);
  for (const key of ["intro", "outro"]) {
    if (!Object.hasOwn(value, key)) continue;
    const copy = value[key];
    const fieldPath = path + "." + key;
    if (!isRecord(copy)) {
      issues.push({
        path: fieldPath,
        code: "STYLE_PACK_INVALID_FIELD",
        message: "expected template copy",
      });
      continue;
    }
    checkAllowedKeys(copy, new Set(["headline", "subhead"]), fieldPath, issues);
    const result = validateVcgComponentParams("vcg.type.kinetic", {
      width: 1280,
      height: 720,
      headline: "Title",
      ...copy,
    });
    for (const issue of result.issues) {
      issues.push({
        path: fieldPath + "." + issue.path,
        code: "STYLE_PACK_INVALID_FIELD",
        message: issue.message,
      });
    }
  }
}

function validateControl(value: unknown, index: number, issues: StylePackValidationIssue[]): void {
  const path = `$.controls[${index}]`;
  if (!isRecord(value)) {
    issues.push({
      path,
      code: "STYLE_PACK_INVALID_FIELD",
      message: "control descriptor must be an object",
    });
    return;
  }
  checkAllowedKeys(value, CONTROL_KEYS, path, issues);
  const c = value as Partial<StylePackControlDescriptor>;
  if (typeof c.id !== "string" || c.id.trim().length === 0) {
    issues.push({ path: `${path}.id`, code: "STYLE_PACK_INVALID_FIELD", message: "id required" });
  }
  if (typeof c.label !== "string" || c.label.trim().length === 0) {
    issues.push({
      path: `${path}.label`,
      code: "STYLE_PACK_INVALID_FIELD",
      message: "label required",
    });
  }
  if (
    typeof c.kind !== "string" ||
    !(STYLE_PACK_CONTROL_KINDS as readonly string[]).includes(c.kind)
  ) {
    issues.push({
      path: `${path}.kind`,
      code: "STYLE_PACK_INVALID_FIELD",
      message: `kind must be one of ${STYLE_PACK_CONTROL_KINDS.join(", ")}`,
    });
    return;
  }
  if (typeof c.capabilityId !== "string" || !CAPABILITY_ID_PATTERN.test(c.capabilityId)) {
    issues.push({
      path: `${path}.capabilityId`,
      code: "STYLE_PACK_INVALID_FIELD",
      message: "capabilityId must be a valid dotted capability identifier",
    });
  }
  if (typeof c.paramName !== "string" || c.paramName.trim().length === 0) {
    issues.push({
      path: `${path}.paramName`,
      code: "STYLE_PACK_INVALID_FIELD",
      message: "paramName must be a non-empty string",
    });
  }

  switch (c.kind) {
    case "slider": {
      if (
        typeof c.min !== "number" ||
        !Number.isFinite(c.min) ||
        typeof c.max !== "number" ||
        !Number.isFinite(c.max) ||
        c.min >= c.max
      ) {
        issues.push({
          path: `${path}.min`,
          code: "STYLE_PACK_CONTROL_OUT_OF_RANGE",
          message: "slider requires finite min < max",
        });
      } else if (
        typeof c.defaultValue !== "number" ||
        !Number.isFinite(c.defaultValue) ||
        c.defaultValue < c.min ||
        c.defaultValue > c.max
      ) {
        issues.push({
          path: `${path}.defaultValue`,
          code: "STYLE_PACK_CONTROL_OUT_OF_RANGE",
          message: `slider defaultValue must lie within [${c.min}, ${c.max}]`,
        });
      }
      if (
        c.step !== undefined &&
        (typeof c.step !== "number" || !Number.isFinite(c.step) || c.step <= 0)
      ) {
        issues.push({
          path: `${path}.step`,
          code: "STYLE_PACK_CONTROL_OUT_OF_RANGE",
          message: "slider step must be a positive number",
        });
      }
      break;
    }
    case "select": {
      if (
        !Array.isArray(c.options) ||
        c.options.length === 0 ||
        c.options.some((opt) => typeof opt !== "string" || opt.length === 0)
      ) {
        issues.push({
          path: `${path}.options`,
          code: "STYLE_PACK_INVALID_FIELD",
          message: "select control requires a non-empty options string array",
        });
      } else if (typeof c.defaultValue !== "string" || !c.options.includes(c.defaultValue)) {
        issues.push({
          path: `${path}.defaultValue`,
          code: "STYLE_PACK_CONTROL_OUT_OF_RANGE",
          message: "select defaultValue must be a member of options",
        });
      }
      break;
    }
    case "color": {
      if (typeof c.defaultValue !== "string" || !HEX_COLOR_PATTERN.test(c.defaultValue)) {
        issues.push({
          path: `${path}.defaultValue`,
          code: "STYLE_PACK_INVALID_COLOR",
          message: "color control defaultValue must be #rrggbb",
        });
      }
      break;
    }
    case "toggle": {
      if (typeof c.defaultValue !== "boolean") {
        issues.push({
          path: `${path}.defaultValue`,
          code: "STYLE_PACK_INVALID_FIELD",
          message: "toggle control defaultValue must be boolean",
        });
      }
      break;
    }
    case "text": {
      if (typeof c.defaultValue !== "string" || c.defaultValue.length > 200) {
        issues.push({
          path: `${path}.defaultValue`,
          code: "STYLE_PACK_INVALID_FIELD",
          message: "text control defaultValue must be a string (<= 200 chars)",
        });
      }
      break;
    }
  }
}

/** Validate an untrusted candidate against {@link StylePackManifest}. */
export function validateStylePackManifest(candidate: unknown): StylePackValidationResult {
  const issues: StylePackValidationIssue[] = [];
  if (!isRecord(candidate)) {
    return {
      valid: false,
      issues: Object.freeze([
        {
          path: "$",
          code: "STYLE_PACK_NOT_OBJECT",
          message: "StylePackManifest must be a plain object",
        },
      ]),
    };
  }

  scanForbiddenRecursive(candidate, "$", issues);
  checkAllowedKeys(candidate, TOP_LEVEL_KEYS, "$", issues);

  if (typeof candidate["id"] !== "string" || !PACK_ID_PATTERN.test(candidate["id"])) {
    issues.push({
      path: "$.id",
      code: "STYLE_PACK_INVALID_ID",
      message: "id must match /^sp-[a-z0-9]+(?:-[a-z0-9]+)*$/",
    });
  }
  if (typeof candidate["version"] !== "string" || candidate["version"].trim().length === 0) {
    issues.push({
      path: "$.version",
      code: "STYLE_PACK_INVALID_FIELD",
      message: "version must be a non-empty string",
    });
  }
  if (typeof candidate["title"] !== "string" || candidate["title"].trim().length === 0) {
    issues.push({
      path: "$.title",
      code: "STYLE_PACK_INVALID_FIELD",
      message: "title must be a non-empty string",
    });
  }
  if (typeof candidate["summary"] !== "string" || candidate["summary"].trim().length === 0) {
    issues.push({
      path: "$.summary",
      code: "STYLE_PACK_INVALID_FIELD",
      message: "summary must be a non-empty string",
    });
  }
  if (
    typeof candidate["tier"] !== "string" ||
    !(STYLE_PACK_TIERS as readonly string[]).includes(candidate["tier"])
  ) {
    issues.push({
      path: "$.tier",
      code: "STYLE_PACK_INVALID_FIELD",
      message: `tier must be one of ${STYLE_PACK_TIERS.join(", ")}`,
    });
  }
  if (
    !Array.isArray(candidate["tags"]) ||
    candidate["tags"].some((tag) => typeof tag !== "string" || tag.trim().length === 0)
  ) {
    issues.push({
      path: "$.tags",
      code: "STYLE_PACK_INVALID_FIELD",
      message: "tags must be an array of non-empty strings",
    });
  }

  validatePalette(candidate["palette"], issues);
  if (candidate["templateCopy"] !== undefined) {
    validateTemplateCopy(candidate["templateCopy"], issues);
  }

  const typo = candidate["typography"];
  if (!isRecord(typo)) {
    issues.push({
      path: "$.typography",
      code: "STYLE_PACK_INVALID_FIELD",
      message: "typography must be an object",
    });
  } else {
    checkAllowedKeys(typo, TYPOGRAPHY_KEYS, "$.typography", issues);
    for (const k of ["headingFamily", "bodyFamily", "monoFamily"] as const) {
      if (typeof typo[k] !== "string" || typo[k].trim().length === 0) {
        issues.push({
          path: `$.typography.${k}`,
          code: "STYLE_PACK_INVALID_FIELD",
          message: `typography.${k} must be a non-empty string`,
        });
      }
    }
    if (typeof typo["tabularNums"] !== "boolean") {
      issues.push({
        path: "$.typography.tabularNums",
        code: "STYLE_PACK_INVALID_FIELD",
        message: "typography.tabularNums must be a boolean",
      });
    }
  }

  const motion = candidate["motionProfile"];
  if (!isRecord(motion)) {
    issues.push({
      path: "$.motionProfile",
      code: "STYLE_PACK_INVALID_FIELD",
      message: "motionProfile must be an object",
    });
  } else {
    checkAllowedKeys(motion, MOTION_PROFILE_KEYS, "$.motionProfile", issues);
    if (
      typeof motion["tempo"] !== "string" ||
      !(STYLE_PACK_TEMPOS as readonly string[]).includes(motion["tempo"])
    ) {
      issues.push({
        path: "$.motionProfile.tempo",
        code: "STYLE_PACK_INVALID_FIELD",
        message: `motionProfile.tempo must be one of ${STYLE_PACK_TEMPOS.join(", ")}`,
      });
    }
    if (
      typeof motion["defaultEasing"] !== "string" ||
      !["linear", "ease-in", "ease-out", "ease-in-out"].includes(motion["defaultEasing"])
    ) {
      issues.push({
        path: "$.motionProfile.defaultEasing",
        code: "STYLE_PACK_INVALID_FIELD",
        message: "motionProfile.defaultEasing must be a valid easing curve",
      });
    }
    if (![24, 30, 60].includes(motion["recommendedFps"] as number)) {
      issues.push({
        path: "$.motionProfile.recommendedFps",
        code: "STYLE_PACK_INVALID_FIELD",
        message: "motionProfile.recommendedFps must be 24, 30, or 60",
      });
    }
  }

  if (
    !Array.isArray(candidate["recommendedCapabilities"]) ||
    candidate["recommendedCapabilities"].length === 0 ||
    candidate["recommendedCapabilities"].some(
      (id) => typeof id !== "string" || !CAPABILITY_ID_PATTERN.test(id),
    )
  ) {
    issues.push({
      path: "$.recommendedCapabilities",
      code: "STYLE_PACK_INVALID_FIELD",
      message: "recommendedCapabilities must be a non-empty list of capability ids",
    });
  }

  if (!Array.isArray(candidate["controls"])) {
    issues.push({
      path: "$.controls",
      code: "STYLE_PACK_INVALID_FIELD",
      message: "controls must be an array",
    });
  } else {
    candidate["controls"].forEach((ctrl, idx) => validateControl(ctrl, idx, issues));
  }

  if (
    !Array.isArray(candidate["starterCapabilities"]) ||
    candidate["starterCapabilities"].length === 0
  ) {
    issues.push({
      path: "$.starterCapabilities",
      code: "STYLE_PACK_INVALID_FIELD",
      message: "starterCapabilities must be a non-empty array",
    });
  } else {
    candidate["starterCapabilities"].forEach((preset, idx) => {
      const pPath = `$.starterCapabilities[${idx}]`;
      if (!isRecord(preset)) {
        issues.push({
          path: pPath,
          code: "STYLE_PACK_INVALID_FIELD",
          message: "starter capability preset must be an object",
        });
        return;
      }
      checkAllowedKeys(preset, CAPABILITY_PRESET_KEYS, pPath, issues);
      if (
        typeof preset["capabilityId"] !== "string" ||
        !CAPABILITY_ID_PATTERN.test(preset["capabilityId"])
      ) {
        issues.push({
          path: `${pPath}.capabilityId`,
          code: "STYLE_PACK_INVALID_FIELD",
          message: "capabilityId must be a dotted identifier",
        });
      }
      if (typeof preset["version"] !== "string" || preset["version"].trim().length === 0) {
        issues.push({
          path: `${pPath}.version`,
          code: "STYLE_PACK_INVALID_FIELD",
          message: "version must be a non-empty string",
        });
      }
      if (!isRecord(preset["params"])) {
        issues.push({
          path: `${pPath}.params`,
          code: "STYLE_PACK_INVALID_FIELD",
          message: "params must be an object",
        });
      } else if (typeof preset["capabilityId"] === "string") {
        const capId = preset["capabilityId"];
        if (isContentComponentId(capId)) {
          const check = validateContentComponentParams(capId, preset["params"]);
          for (const issue of check.issues) {
            issues.push({
              path: `${pPath}.${issue.path}`,
              code: "STYLE_PACK_INVALID_FIELD",
              message: `${capId}: ${issue.message}`,
            });
          }
        } else if (isVcgComponentId(capId)) {
          const check = validateVcgComponentParams(capId, preset["params"]);
          for (const issue of check.issues) {
            issues.push({
              path: `${pPath}.${issue.path}`,
              code: "STYLE_PACK_INVALID_FIELD",
              message: `${capId}: ${issue.message}`,
            });
          }
        }
      }
    });
  }

  if (
    !Array.isArray(candidate["previewFrames"]) ||
    candidate["previewFrames"].some(
      (hash) => typeof hash !== "string" || !CAS_SHA256_PATTERN.test(hash),
    )
  ) {
    issues.push({
      path: "$.previewFrames",
      code: "STYLE_PACK_INVALID_HASH",
      message: "previewFrames must be an array of sha256:<64-hex> CAS digests",
    });
  }

  return {
    valid: issues.length === 0,
    issues: Object.freeze(issues),
  };
}

/** Fail-closed assertion wrapper over {@link validateStylePackManifest}. */
export function assertValidStylePackManifest(candidate: unknown): StylePackManifest {
  const result = validateStylePackManifest(candidate);
  if (!result.valid) {
    throw new StylePackValidationError(result.issues);
  }
  return candidate as StylePackManifest;
}

/** Neutral fallback palette when an uninstalled pack is referenced (`11` §5.4). */
export const NEUTRAL_FALLBACK_PALETTE: StylePackPalette = Object.freeze({
  background: "#111827",
  surface: "#1f2937",
  primary: "#60a5fa",
  secondary: "#94a3b8",
  accent: "#38bdf8",
  text: "#f8fafc",
});
