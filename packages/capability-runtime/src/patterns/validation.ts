// Pattern composition validation (N03-03-pattern-registry-composition).
//
// `validatePatternComposition` is the SINGLE deterministic checker that gates
// Pattern composition correctness (05-capability-runtime-evaluation.md §1.2
// 应对 3; node doc §6.2). It is used both at registration time (by
// `registerPatterns`) and at call time (by `validatePattern`). It is not
// duplicated per Pattern: there is exactly one composition-check code path, and
// it delegates parameter-contract checks to the N03-02
// `validatePrimitiveCall` instead of re-inventing primitive validation
// (`05` §1.5 风险 E 应对: 契约测试按 schema/参数契约，不逐条目).
//
// Pure and side-effect free: it reads the N03-02 primitive registry (a read-only
// lookup) and inspects only the values it is handed. No filesystem access, no
// dynamic loading, no code interpretation — no eval/exec/new Function and no
// code generation channel (`ARCHITECTURE.md` §3 I-1, §4 I-9; node doc §8).

import type { PrimitiveCallIssue } from "../primitives/index.js";
import {
  getPrimitive,
  validatePrimitiveCall,
} from "../primitives/index.js";
import type {
  PatternDefinition,
  PatternStep,
  PatternValidationIssue,
  PatternValidationResult,
} from "./contract.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return String(value);
  if (value === null) return "null";
  return typeof value;
}

/**
 * Parse an override key of the form `"<stepIndex>.<paramName>"`.
 *
 * Returns `undefined` when the key is not of that shape, so the caller can
 * report a precise, non-silent error.
 */
function parseOverrideKey(
  key: string,
): { stepIndex: number; paramName: string } | undefined {
  const dot = key.indexOf(".");
  if (dot <= 0 || dot === key.length - 1) {
    return undefined;
  }
  const stepPart = key.slice(0, dot);
  const paramName = key.slice(dot + 1);
  if (!/^\d+$/.test(stepPart) || paramName.length === 0) {
    return undefined;
  }
  return { stepIndex: Number(stepPart), paramName };
}

/** Validate frame-domain timing of one step; append any issues. */
function checkTiming(
  step: PatternStep,
  base: string,
  issues: PatternValidationIssue[],
): void {
  const timing = step.timing;
  if (!isRecord(timing)) {
    issues.push({
      path: `${base}.timing`,
      message: `${base}.timing must be an object with startFrame and durationInFrames`,
    });
    return;
  }
  const startFrame = timing["startFrame"];
  if (
    typeof startFrame !== "number" ||
    !Number.isSafeInteger(startFrame) ||
    startFrame < 0
  ) {
    issues.push({
      path: `${base}.timing.startFrame`,
      message: `${base}.timing.startFrame must be a safe integer >= 0 (frames), got ${describe(startFrame)}`,
    });
  }
  const durationInFrames = timing["durationInFrames"];
  if (
    typeof durationInFrames !== "number" ||
    !Number.isSafeInteger(durationInFrames) ||
    durationInFrames < 1
  ) {
    issues.push({
      path: `${base}.timing.durationInFrames`,
      message: `${base}.timing.durationInFrames must be a safe integer >= 1 (frames; IR CapabilityInvocation.time.durationInFrames), got ${describe(durationInFrames)}`,
    });
    return;
  }
}

/**
 * A frame-domain duration only participates in the single-duration alignment
 * check when it is a positive safe integer. Anything else — `0`, a fractional
 * value, `NaN`/`Infinity`, or a non-number — is NOT a valid duration and is
 * deliberately left to exactly one owner:
 *
 *   - an invalid `timing.durationInFrames` is reported by `checkTiming`;
 *   - an invalid EFFECTIVE `defaultParams`/override `durationInFrames` is
 *     reported by the N03-02 `validatePrimitiveCall` (unit `frames`,
 *     `integer >= 1`).
 *
 * `checkEffectiveDuration` therefore never turns one invalid value into a second
 * timing-mismatch diagnostic (N03-03-FIX-01-R2).
 */
function isPositiveSafeIntegerDuration(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

/**
 * Enforce a single unambiguous duration for one step (node doc §6.2/§14):
 * the EFFECTIVE `durationInFrames` after merging `defaultParams` with the
 * whitelisted overrides must agree with the frame-domain `timing`. The default
 * params and any override are therefore checked on the SAME merged value, so an
 * override that silently changes the effective duration is refused instead of
 * bypassing the timing consistency gate.
 *
 * Both sides must be positive safe integers: invalid values are owned by
 * `checkTiming` / `validatePrimitiveCall` (see
 * {@link isPositiveSafeIntegerDuration}), so this check emits at most one
 * timing-mismatch diagnostic and never duplicates an invalid-value diagnostic.
 */
function checkEffectiveDuration(
  timing: unknown,
  merged: Readonly<Record<string, unknown>>,
  base: string,
  issues: PatternValidationIssue[],
): void {
  const effectiveDuration = merged["durationInFrames"];
  if (!isPositiveSafeIntegerDuration(effectiveDuration)) {
    return;
  }
  const timingDuration = isRecord(timing)
    ? timing["durationInFrames"]
    : undefined;
  if (!isPositiveSafeIntegerDuration(timingDuration)) {
    return;
  }
  if (effectiveDuration !== timingDuration) {
    issues.push({
      path: `${base}.timing.durationInFrames`,
      message:
        `${base}.timing.durationInFrames (${timingDuration}) must equal the effective ` +
        `${base}.defaultParams.durationInFrames after overrides (${describe(effectiveDuration)}) when present`,
    });
  }
}

/**
 * The single deterministic Pattern composition checker.
 *
 * Checks, in order:
 *   1. every `steps[i].order` is a safe integer >= 0 and unique within the
 *      Pattern (no duplicate ordering);
 *   2. every `steps[i].timing` is frame-domain consistent: non-negative
 *      `startFrame`, `durationInFrames` >= 1, and — once defaults and any
 *      whitelisted overrides are merged — the EFFECTIVE
 *      `durationInFrames` agrees with `timing.durationInFrames` when present
 *      (a single unambiguous duration; node doc §6.2/§14);
 *   3. every `steps[i].primitiveId` is registered in the N03-02 Primitive
 *      registry (a missing id is reported by name);
 *   4. every override key is an `"<stepIndex>.<paramName>"` key listed in the
 *      Pattern's `overridePoints` WHITELIST. An override of a non-whitelisted
 *      field is a hard error — never silently dropped and never silently
 *      applied (node doc §8);
 *   5. the merged arguments (`defaultParams` plus the whitelisted, applied
 *      overrides) pass the N03-02 `validatePrimitiveCall` for that step's
 *      Primitive. Type/enum/unit validation is therefore delegated to the
 *      Primitive layer rather than re-implemented here.
 *
 * Returns `{ valid: true, issues: [] }` only when every step and override
 * conforms. `overrides` keys are `"<stepIndex>.<paramName>"` strings.
 */
export function validatePatternComposition(
  definition: PatternDefinition,
  overrides?: Readonly<Record<string, unknown>>,
): PatternValidationResult {
  const issues: PatternValidationIssue[] = [];

  if (!Array.isArray(definition.steps)) {
    return {
      valid: false,
      issues: [
        {
          path: "steps",
          message: "pattern.steps must be an array of PatternStep",
        },
      ],
    };
  }

  const overridePoints = new Set(definition.overridePoints ?? []);
  const appliedOverrides = new Map<number, Record<string, unknown>>();

  if (overrides !== undefined) {
    if (!isRecord(overrides)) {
      issues.push({
        path: "overrides",
        message: "overrides must be a plain object keyed \"<stepIndex>.<paramName>\"",
      });
    } else {
      for (const key of Object.keys(overrides)) {
        const parsed = parseOverrideKey(key);
        if (parsed === undefined) {
          issues.push({
            path: `overrides.${key}`,
            message: `overrides.${key} must be keyed "<stepIndex>.<paramName>"`,
          });
          continue;
        }
        if (!overridePoints.has(key)) {
          issues.push({
            path: `overrides.${key}`,
            message:
              `override "${key}" is not an allowed override point of pattern "${definition.id}". ` +
              `Unlisted fields cannot be overridden; allowed override points: ` +
              `[${[...overridePoints].map((p) => JSON.stringify(p)).join(", ")}]`,
          });
          continue;
        }
        if (parsed.stepIndex >= definition.steps.length) {
          issues.push({
            path: `overrides.${key}`,
            message: `override "${key}" refers to step ${parsed.stepIndex}, which does not exist`,
          });
          continue;
        }
        let bucket = appliedOverrides.get(parsed.stepIndex);
        if (bucket === undefined) {
          bucket = {};
          appliedOverrides.set(parsed.stepIndex, bucket);
        }
        bucket[parsed.paramName] = overrides[key];
      }
    }
  }

  const seenOrders = new Set<number>();
  definition.steps.forEach((step: PatternStep, index: number) => {
    const base = `steps[${index}]`;

    const order = step.order;
    if (
      typeof order !== "number" ||
      !Number.isSafeInteger(order) ||
      order < 0
    ) {
      issues.push({
        path: `${base}.order`,
        message: `${base}.order must be a safe integer >= 0, got ${describe(order)}`,
      });
    } else if (seenOrders.has(order)) {
      issues.push({
        path: `${base}.order`,
        message: `${base}.order duplicates order ${order}; every Pattern step must have a unique order`,
      });
    } else {
      seenOrders.add(order);
    }

    checkTiming(step, base, issues);

    const definitionForPrimitive = getPrimitive(step.primitiveId);
    if (definitionForPrimitive === undefined) {
      issues.push({
        path: `${base}.primitiveId`,
        message: `primitive "${step.primitiveId}" is not registered in the Primitive registry (N03-02); a Pattern may only reference registered primitiveId values`,
      });
      return;
    }

    const merged: Record<string, unknown> = {
      ...(step.defaultParams ?? {}),
    };
    const applied = appliedOverrides.get(index);
    if (applied !== undefined) {
      for (const paramName of Object.keys(applied)) {
        merged[paramName] = applied[paramName];
      }
    }

    checkEffectiveDuration(step.timing, merged, base, issues);

    const callResult = validatePrimitiveCall(step.primitiveId, merged);
    for (const issue of callResult.issues as readonly PrimitiveCallIssue[]) {
      issues.push({
        path: `${base}.${issue.path}`,
        message: issue.message,
      });
    }
  });

  if (issues.length > 0) {
    return { valid: false, issues: Object.freeze(issues) };
  }
  return { valid: true, issues: Object.freeze([]) };
}
