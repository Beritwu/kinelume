// M5-02 (RA-22) — Cross-Shot multi-shot recipe (pure validator + materializer).
//
// A cross-shot recipe expands one parameterized library entry into a
// deterministic ordered sequence of shots. It deliberately REUSES the existing
// sequence semantics: `transitionOut { toShotId, kind, overlapFrames }` from
// `../sequence/boundary.js` is the only legal boundary value, and the last shot
// must not declare one.
//
// PURE: no clock, no randomness, no project/CAS write. Same inputs always yield
// byte-identical plans with stable `groupId`/`instanceId`s and a dependency
// closure that preserves declaration order.

import {
  LIBRARY_DEPENDENCY_ROLES,
  LIBRARY_PARAMETER_TYPES,
  LibraryError,
  type LibraryDependencyRef,
  type LibraryDependencyRole,
  type LibraryParameterSlot,
  type LibraryParameterType,
  type LibraryScope,
} from "./contract.js";
import { validateLibraryParameterOverrides } from "./materialize.js";
import {
  TRANSITION_OUT_KINDS,
  validateTransitionOut,
  type TransitionOut,
} from "../sequence/boundary.js";

/* ------------------------------------------------------------------ contract */

/** One shot inside a cross-shot recipe. */
export interface CrossShotRecipeShot {
  readonly shotId: string;
  readonly durationFrames: number;
  readonly capabilities: readonly string[];
  /** Only legal on a shot that has a successor; the target must be that successor. */
  readonly transitionOut?: TransitionOut;
  /** Per-shot overrides of the recipe's declared parameter slots. */
  readonly parameters?: Readonly<Record<string, unknown>>;
  readonly dependencies?: readonly LibraryDependencyRef[];
}

/** The validated, closed-schema content of a cross-shot recipe. */
export interface CrossShotRecipeContent {
  readonly recipeId: string;
  readonly title?: string;
  readonly shots: readonly CrossShotRecipeShot[];
  readonly parameters?: readonly LibraryParameterSlot[];
  readonly dependencies?: readonly LibraryDependencyRef[];
}

/* --------------------------------------------------------------------- plan */

export interface CrossShotRecipeCapabilityInstance {
  readonly capabilityId: string;
  readonly instanceId: string;
}

export interface MaterializedCrossShot {
  readonly index: number;
  readonly shotId: string;
  readonly groupId: string;
  readonly instanceIds: readonly string[];
  readonly capabilities: readonly CrossShotRecipeCapabilityInstance[];
  readonly startFrame: number;
  readonly durationFrames: number;
  readonly endFrame: number;
  readonly transitionOut: TransitionOut | null;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly dependencies: readonly string[];
}

export interface CrossShotRecipePlan {
  readonly recipeId: string;
  readonly baseGroupId: string;
  readonly startFrame: number;
  readonly totalDurationFrames: number;
  readonly shots: readonly MaterializedCrossShot[];
  /** Deterministic dependency closure (content deps first, then shot deps). */
  readonly dependencies: readonly LibraryDependencyRef[];
}

/** Options for {@link materializeCrossShotRecipe}. */
export interface MaterializeCrossShotRecipeOptions {
  /** Stable base group id; each shot becomes `${baseGroupId}--${shotId}`. */
  readonly baseGroupId: string;
  readonly startFrame?: number;
}

/* ------------------------------------------------------------------- errors */

export const CROSS_SHOT_RECIPE_ERROR_CODES = [
  "INVALID_RECIPE",
  "INVALID_PARAMETER_OVERRIDE",
  "INVALID_BASE_GROUP_ID",
] as const;

export type CrossShotRecipeErrorCode = (typeof CROSS_SHOT_RECIPE_ERROR_CODES)[number];

export class CrossShotRecipeError extends Error {
  readonly code: CrossShotRecipeErrorCode;
  readonly issues: readonly CrossShotRecipeIssue[];

  constructor(
    code: CrossShotRecipeErrorCode,
    message: string,
    issues: readonly CrossShotRecipeIssue[] = [],
  ) {
    super(message);
    this.name = "CrossShotRecipeError";
    this.code = code;
    this.issues = issues;
  }
}

/* ---------------------------------------------------------------- validation */

export const CROSS_SHOT_RECIPE_ISSUE_CODES = [
  "CROSS_SHOT_NOT_OBJECT",
  "CROSS_SHOT_UNDECLARED_KEY",
  "CROSS_SHOT_INVALID_RECIPE_ID",
  "CROSS_SHOT_INVALID_SHOT",
  "CROSS_SHOT_DUPLICATE_SHOT_ID",
  "CROSS_SHOT_INVALID_DURATION",
  "CROSS_SHOT_INVALID_CAPABILITY",
  "CROSS_SHOT_INVALID_TRANSITION",
  "CROSS_SHOT_INVALID_PARAMETER",
  "CROSS_SHOT_INVALID_DEPENDENCY",
] as const;

export type CrossShotRecipeIssueCode = (typeof CROSS_SHOT_RECIPE_ISSUE_CODES)[number];

export interface CrossShotRecipeIssue {
  readonly path: string;
  readonly code: CrossShotRecipeIssueCode;
  readonly message: string;
}

export interface CrossShotRecipeValidation {
  readonly valid: boolean;
  readonly issues: readonly CrossShotRecipeIssue[];
}

const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const SCRIPT_LIKE =
  /<script|<\/script|javascript:|vbscript:|=>|\brequire\s*\(|\bfunction\s*\(|;\s*(?:rm|cat|curl|wget|sh|bash)\b/i;

const CONTENT_KEYS = new Set(["recipeId", "title", "shots", "parameters", "dependencies"]);
const SHOT_KEYS = new Set([
  "shotId",
  "durationFrames",
  "capabilities",
  "transitionOut",
  "parameters",
  "dependencies",
]);
const SLOT_KEYS = new Set([
  "name",
  "type",
  "required",
  "defaultValue",
  "enum",
  "min",
  "max",
  "description",
]);
const DEPENDENCY_KEYS = new Set(["ref", "scope", "role", "license", "byteSize", "mediaType"]);
const TRANSITION_KEYS = new Set(["toShotId", "kind", "overlapFrames"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeToken(value: unknown): value is string {
  return typeof value === "string" && value.length <= 200 && SAFE_TOKEN.test(value);
}

function isSafeText(value: unknown, maxLength: number): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maxLength &&
    !SCRIPT_LIKE.test(value)
  );
}

function pushUnknownKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  basePath: string,
  issues: CrossShotRecipeIssue[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      issues.push({
        path: `${basePath}.${key}`,
        code: "CROSS_SHOT_UNDECLARED_KEY",
        message: `${basePath}.${key} is not a declared key`,
      });
    }
  }
}

function validateScope(value: unknown, path: string, issues: CrossShotRecipeIssue[]): void {
  if (!isRecord(value)) {
    issues.push({
      path,
      code: "CROSS_SHOT_INVALID_DEPENDENCY",
      message: `${path} must be an object`,
    });
    return;
  }
  const kind = value["kind"];
  if (kind === "global") {
    for (const key of Object.keys(value)) {
      if (key !== "kind") {
        issues.push({
          path: `${path}.${key}`,
          code: "CROSS_SHOT_UNDECLARED_KEY",
          message: `${path}.${key} is not declared for a global scope`,
        });
      }
    }
    return;
  }
  if (kind === "workspace" || kind === "project") {
    const id = kind === "workspace" ? value["workspaceId"] : value["projectId"];
    if (!isSafeToken(id)) {
      issues.push({
        path,
        code: "CROSS_SHOT_INVALID_DEPENDENCY",
        message: `${path}.${kind === "workspace" ? "workspaceId" : "projectId"} must be a safe token`,
      });
    }
    for (const key of Object.keys(value)) {
      if (key !== "kind" && key !== (kind === "workspace" ? "workspaceId" : "projectId")) {
        issues.push({
          path: `${path}.${key}`,
          code: "CROSS_SHOT_UNDECLARED_KEY",
          message: `${path}.${key} is not declared for a ${kind} scope`,
        });
      }
    }
    return;
  }
  issues.push({
    path: `${path}.kind`,
    code: "CROSS_SHOT_INVALID_DEPENDENCY",
    message: `${path}.kind must be "global" | "workspace" | "project"`,
  });
}

function validateDependency(
  value: unknown,
  path: string,
  issues: CrossShotRecipeIssue[],
): LibraryDependencyRef | null {
  if (!isRecord(value)) {
    issues.push({
      path,
      code: "CROSS_SHOT_INVALID_DEPENDENCY",
      message: `${path} must be an object`,
    });
    return null;
  }
  pushUnknownKeys(value, DEPENDENCY_KEYS, path, issues);
  const ref = value["ref"];
  const role = value["role"];
  const license = value["license"];
  const byteSize = value["byteSize"];
  const mediaType = value["mediaType"];
  if (!isSafeToken(ref)) {
    issues.push({
      path: `${path}.ref`,
      code: "CROSS_SHOT_INVALID_DEPENDENCY",
      message: `${path}.ref must be a safe non-empty token`,
    });
  }
  if (typeof role !== "string" || !(LIBRARY_DEPENDENCY_ROLES as readonly string[]).includes(role)) {
    issues.push({
      path: `${path}.role`,
      code: "CROSS_SHOT_INVALID_DEPENDENCY",
      message: `${path}.role must be one of ${LIBRARY_DEPENDENCY_ROLES.join(", ")}`,
    });
  }
  if (!isSafeText(license, 200)) {
    issues.push({
      path: `${path}.license`,
      code: "CROSS_SHOT_INVALID_DEPENDENCY",
      message: `${path}.license must be a non-empty safe string`,
    });
  }
  if (
    byteSize !== undefined &&
    (typeof byteSize !== "number" || !Number.isInteger(byteSize) || byteSize < 0)
  ) {
    issues.push({
      path: `${path}.byteSize`,
      code: "CROSS_SHOT_INVALID_DEPENDENCY",
      message: `${path}.byteSize must be a non-negative integer`,
    });
  }
  if (mediaType !== undefined && !isSafeText(mediaType, 120)) {
    issues.push({
      path: `${path}.mediaType`,
      code: "CROSS_SHOT_INVALID_DEPENDENCY",
      message: `${path}.mediaType must be a non-empty safe string`,
    });
  }
  validateScope(value["scope"], `${path}.scope`, issues);
  if (issues.some((issue) => issue.path === path || issue.path.startsWith(`${path}.`))) {
    return null;
  }
  return Object.freeze({
    ref: ref as string,
    scope: value["scope"] as LibraryScope,
    role: role as LibraryDependencyRole,
    license: license as string,
    ...(typeof byteSize === "number" ? { byteSize } : {}),
    ...(typeof mediaType === "string" ? { mediaType } : {}),
  });
}

function validateDependencies(
  value: unknown,
  path: string,
  issues: CrossShotRecipeIssue[],
): readonly LibraryDependencyRef[] {
  if (!Array.isArray(value)) {
    issues.push({
      path,
      code: "CROSS_SHOT_INVALID_DEPENDENCY",
      message: `${path} must be an array`,
    });
    return [];
  }
  const result: LibraryDependencyRef[] = [];
  value.forEach((entry, index) => {
    const parsed = validateDependency(entry, `${path}[${index}]`, issues);
    if (parsed !== null) result.push(parsed);
  });
  return Object.freeze(result);
}

function validateParameters(
  value: unknown,
  path: string,
  issues: CrossShotRecipeIssue[],
): readonly LibraryParameterSlot[] {
  if (!Array.isArray(value)) {
    issues.push({
      path,
      code: "CROSS_SHOT_INVALID_PARAMETER",
      message: `${path} must be an array`,
    });
    return [];
  }
  const result: LibraryParameterSlot[] = [];
  const seen = new Set<string>();
  value.forEach((entry, index) => {
    const slotPath = `${path}[${index}]`;
    if (!isRecord(entry)) {
      issues.push({
        path: slotPath,
        code: "CROSS_SHOT_INVALID_PARAMETER",
        message: `${slotPath} must be an object`,
      });
      return;
    }
    pushUnknownKeys(entry, SLOT_KEYS, slotPath, issues);
    const name = entry["name"];
    const type = entry["type"];
    if (!isSafeToken(name)) {
      issues.push({
        path: `${slotPath}.name`,
        code: "CROSS_SHOT_INVALID_PARAMETER",
        message: `${slotPath}.name must be a safe token`,
      });
    } else if (seen.has(name)) {
      issues.push({
        path: `${slotPath}.name`,
        code: "CROSS_SHOT_INVALID_PARAMETER",
        message: `Duplicate parameter slot ${JSON.stringify(name)}`,
      });
    } else {
      seen.add(name);
    }
    if (
      typeof type !== "string" ||
      !(LIBRARY_PARAMETER_TYPES as readonly string[]).includes(type)
    ) {
      issues.push({
        path: `${slotPath}.type`,
        code: "CROSS_SHOT_INVALID_PARAMETER",
        message: `${slotPath}.type must be one of ${LIBRARY_PARAMETER_TYPES.join(", ")}`,
      });
    }
    const required = entry["required"];
    if (required !== undefined && typeof required !== "boolean") {
      issues.push({
        path: `${slotPath}.required`,
        code: "CROSS_SHOT_INVALID_PARAMETER",
        message: `${slotPath}.required must be a boolean`,
      });
    }
    const enumValues = entry["enum"];
    if (enumValues !== undefined) {
      if (!Array.isArray(enumValues) || enumValues.some((member) => typeof member !== "string")) {
        issues.push({
          path: `${slotPath}.enum`,
          code: "CROSS_SHOT_INVALID_PARAMETER",
          message: `${slotPath}.enum must be an array of strings`,
        });
      }
    }
    for (const bound of ["min", "max"] as const) {
      const boundValue = entry[bound];
      if (
        boundValue !== undefined &&
        (typeof boundValue !== "number" || !Number.isFinite(boundValue))
      ) {
        issues.push({
          path: `${slotPath}.${bound}`,
          code: "CROSS_SHOT_INVALID_PARAMETER",
          message: `${slotPath}.${bound} must be a finite number`,
        });
      }
    }
    const description = entry["description"];
    const validDescription = isSafeText(description, 400) ? description : undefined;
    if (description !== undefined && validDescription === undefined) {
      issues.push({
        path: `${slotPath}.description`,
        code: "CROSS_SHOT_INVALID_PARAMETER",
        message: `${slotPath}.description must be a non-empty safe string`,
      });
    }
    const defaultValue = entry["defaultValue"];
    const min = entry["min"];
    const max = entry["max"];
    result.push(
      Object.freeze({
        name: name as string,
        type: type as LibraryParameterType,
        ...(typeof required === "boolean" ? { required } : {}),
        ...(typeof defaultValue === "number" ||
        typeof defaultValue === "string" ||
        typeof defaultValue === "boolean"
          ? { defaultValue }
          : {}),
        ...(Array.isArray(enumValues)
          ? { enum: enumValues.filter((member): member is string => typeof member === "string") }
          : {}),
        ...(typeof min === "number" ? { min } : {}),
        ...(typeof max === "number" ? { max } : {}),
        ...(validDescription !== undefined ? { description: validDescription } : {}),
      }),
    );
  });
  return Object.freeze(result);
}

function validateShotParameters(
  value: unknown,
  path: string,
  slots: readonly LibraryParameterSlot[],
  issues: CrossShotRecipeIssue[],
): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    issues.push({
      path,
      code: "CROSS_SHOT_INVALID_PARAMETER",
      message: `${path} must be an object`,
    });
    return;
  }
  try {
    validateLibraryParameterOverrides(value, slots);
  } catch (error) {
    const message = error instanceof LibraryError ? error.message : "invalid shot parameters";
    issues.push({ path, code: "CROSS_SHOT_INVALID_PARAMETER", message });
  }
}

/**
 * Strict, closed-schema validation of a cross-shot recipe.
 *
 * Unknown keys at any level, duplicate shot ids, non-positive durations,
 * unknown transition kinds, malformed parameter slots/dependencies and
 * transition target mismatches all fail closed.
 */
export function validateCrossShotRecipe(recipe: unknown): CrossShotRecipeValidation {
  const issues: CrossShotRecipeIssue[] = [];
  if (!isRecord(recipe)) {
    return {
      valid: false,
      issues: Object.freeze([
        {
          path: "recipe",
          code: "CROSS_SHOT_NOT_OBJECT",
          message: "recipe must be a plain object",
        },
      ]),
    };
  }
  pushUnknownKeys(recipe, CONTENT_KEYS, "recipe", issues);

  const recipeId = recipe["recipeId"];
  if (!isSafeToken(recipeId)) {
    issues.push({
      path: "recipe.recipeId",
      code: "CROSS_SHOT_INVALID_RECIPE_ID",
      message: "recipe.recipeId must be a safe non-empty token",
    });
  }
  const title = recipe["title"];
  if (title !== undefined && !isSafeText(title, 200)) {
    issues.push({
      path: "recipe.title",
      code: "CROSS_SHOT_INVALID_RECIPE_ID",
      message: "recipe.title must be a non-empty safe string",
    });
  }

  const slots =
    recipe["parameters"] === undefined
      ? Object.freeze([] as LibraryParameterSlot[])
      : validateParameters(recipe["parameters"], "recipe.parameters", issues);
  if (recipe["dependencies"] !== undefined) {
    validateDependencies(recipe["dependencies"], "recipe.dependencies", issues);
  }

  const shots = recipe["shots"];
  if (!Array.isArray(shots) || shots.length === 0) {
    issues.push({
      path: "recipe.shots",
      code: "CROSS_SHOT_INVALID_SHOT",
      message: "recipe.shots must be a non-empty array",
    });
    return { valid: issues.length === 0, issues: Object.freeze(issues) };
  }

  const seen = new Set<string>();
  shots.forEach((shot, index) => {
    const shotPath = `recipe.shots[${index}]`;
    if (!isRecord(shot)) {
      issues.push({
        path: shotPath,
        code: "CROSS_SHOT_INVALID_SHOT",
        message: `${shotPath} must be an object`,
      });
      return;
    }
    pushUnknownKeys(shot, SHOT_KEYS, shotPath, issues);

    const shotId = shot["shotId"];
    if (!isSafeToken(shotId)) {
      issues.push({
        path: `${shotPath}.shotId`,
        code: "CROSS_SHOT_INVALID_SHOT",
        message: `${shotPath}.shotId must be a safe token`,
      });
    } else if (seen.has(shotId)) {
      issues.push({
        path: `${shotPath}.shotId`,
        code: "CROSS_SHOT_DUPLICATE_SHOT_ID",
        message: `Duplicate shotId ${JSON.stringify(shotId)}`,
      });
    } else {
      seen.add(shotId);
    }

    const duration = shot["durationFrames"];
    if (typeof duration !== "number" || !Number.isInteger(duration) || duration < 1) {
      issues.push({
        path: `${shotPath}.durationFrames`,
        code: "CROSS_SHOT_INVALID_DURATION",
        message: `${shotPath}.durationFrames must be an integer >= 1`,
      });
    }

    const capabilities = shot["capabilities"];
    if (!Array.isArray(capabilities) || capabilities.length === 0) {
      issues.push({
        path: `${shotPath}.capabilities`,
        code: "CROSS_SHOT_INVALID_CAPABILITY",
        message: `${shotPath}.capabilities must be a non-empty array`,
      });
    } else {
      capabilities.forEach((capability, capabilityIndex) => {
        if (!isSafeToken(capability)) {
          issues.push({
            path: `${shotPath}.capabilities[${capabilityIndex}]`,
            code: "CROSS_SHOT_INVALID_CAPABILITY",
            message: `${shotPath}.capabilities[${capabilityIndex}] must be a safe capability id`,
          });
        }
      });
    }

    const transition = shot["transitionOut"];
    const successor = shots[index + 1];
    if (transition !== undefined) {
      if (successor === undefined) {
        issues.push({
          path: `${shotPath}.transitionOut`,
          code: "CROSS_SHOT_INVALID_TRANSITION",
          message: `${shotPath}.transitionOut is illegal on the last shot`,
        });
      } else if (!isRecord(transition)) {
        issues.push({
          path: `${shotPath}.transitionOut`,
          code: "CROSS_SHOT_INVALID_TRANSITION",
          message: `${shotPath}.transitionOut must be an object`,
        });
      } else {
        pushUnknownKeys(transition, TRANSITION_KEYS, `${shotPath}.transitionOut`, issues);
        const verdict = validateTransitionOut(transition);
        if (!verdict.ok) {
          issues.push({
            path: `${shotPath}.transitionOut`,
            code: "CROSS_SHOT_INVALID_TRANSITION",
            message: verdict.message,
          });
        } else if (isRecord(successor) && verdict.value.toShotId !== successor["shotId"]) {
          issues.push({
            path: `${shotPath}.transitionOut.toShotId`,
            code: "CROSS_SHOT_INVALID_TRANSITION",
            message: `${shotPath}.transitionOut targets ${JSON.stringify(verdict.value.toShotId)} but its successor is ${JSON.stringify(successor["shotId"])}`,
          });
        }
      }
    }

    validateShotParameters(shot["parameters"], `${shotPath}.parameters`, slots, issues);
    if (shot["dependencies"] !== undefined) {
      validateDependencies(shot["dependencies"], `${shotPath}.dependencies`, issues);
    }
  });

  return { valid: issues.length === 0, issues: Object.freeze(issues) };
}

/* --------------------------------------------------------------- materialize */

function assertValidRecipe(recipe: unknown): CrossShotRecipeContent {
  const validation = validateCrossShotRecipe(recipe);
  if (!validation.valid) {
    const first = validation.issues[0];
    throw new CrossShotRecipeError(
      "INVALID_RECIPE",
      first === undefined
        ? "Invalid cross-shot recipe."
        : `${first.path} (${first.code}): ${first.message}`,
      validation.issues,
    );
  }
  return recipe as CrossShotRecipeContent;
}

function dedupeDependencies(
  groups: readonly (readonly LibraryDependencyRef[])[],
): readonly LibraryDependencyRef[] {
  const seen = new Set<string>();
  const result: LibraryDependencyRef[] = [];
  for (const group of groups) {
    for (const dependency of group) {
      if (seen.has(dependency.ref)) continue;
      seen.add(dependency.ref);
      result.push(dependency);
    }
  }
  return Object.freeze(result);
}

/**
 * Expand one validated cross-shot recipe into a deterministic shot plan.
 *
 * Preserves shot order, per-shot duration, `transitionOut`, parameter slots and
 * dependency declaration order. Parameter overrides are validated against the
 * declared slots before any shot is produced (no partial plan on failure).
 */
export function materializeCrossShotRecipe(
  recipe: unknown,
  paramOverrides: Readonly<Record<string, unknown>>,
  options: MaterializeCrossShotRecipeOptions,
): CrossShotRecipePlan {
  const content = assertValidRecipe(recipe);
  if (!isSafeToken(options.baseGroupId)) {
    throw new CrossShotRecipeError(
      "INVALID_BASE_GROUP_ID",
      `baseGroupId must be a safe non-empty token; got ${JSON.stringify(options.baseGroupId)}.`,
    );
  }
  const startFrame = options.startFrame ?? 0;
  if (!Number.isInteger(startFrame) || startFrame < 0) {
    throw new CrossShotRecipeError(
      "INVALID_BASE_GROUP_ID",
      `startFrame must be a non-negative integer; got ${JSON.stringify(options.startFrame)}.`,
    );
  }
  const slots = content.parameters ?? [];
  let overrides: Readonly<Record<string, unknown>>;
  try {
    overrides = validateLibraryParameterOverrides(paramOverrides, slots);
  } catch (error) {
    throw new CrossShotRecipeError(
      "INVALID_PARAMETER_OVERRIDE",
      error instanceof LibraryError ? error.message : "Invalid parameter overrides.",
    );
  }

  let cursor = startFrame;
  const shots: MaterializedCrossShot[] = content.shots.map((shot, index) => {
    const groupId = `${options.baseGroupId}--${shot.shotId}`;
    const capabilities = Object.freeze(
      shot.capabilities.map((capabilityId, capabilityIndex) =>
        Object.freeze({
          capabilityId,
          instanceId: `${groupId}--${capabilityIndex}`,
        }),
      ),
    );
    const parameters = Object.freeze({
      ...(shot.parameters ?? {}),
      ...overrides,
    });
    const start = cursor;
    cursor += shot.durationFrames;
    return Object.freeze({
      index,
      shotId: shot.shotId,
      groupId,
      instanceIds: Object.freeze(capabilities.map((capability) => capability.instanceId)),
      capabilities,
      startFrame: start,
      durationFrames: shot.durationFrames,
      endFrame: start + shot.durationFrames,
      transitionOut: shot.transitionOut ?? null,
      parameters,
      dependencies: Object.freeze((shot.dependencies ?? []).map((dependency) => dependency.ref)),
    });
  });

  const dependencies = dedupeDependencies([
    content.dependencies ?? [],
    ...content.shots.map((shot) => shot.dependencies ?? []),
  ]);

  return Object.freeze({
    recipeId: content.recipeId,
    baseGroupId: options.baseGroupId,
    startFrame,
    totalDurationFrames: cursor - startFrame,
    shots: Object.freeze(shots),
    dependencies,
  });
}

// Keep the closed transition vocabulary discoverable from this module.
export { TRANSITION_OUT_KINDS };
