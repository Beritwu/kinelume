// Pattern Registry + Composition Contract (N03-03-pattern-registry-composition).
//
// Frozen by:
//   - docs/construction/ARCHITECTURE.md §2.2 AI-08 (Capability 接口契约:
//     Primitive 签名/枚举域/单位 + Pattern schema 与受限覆盖; 禁止 create_*
//     黑盒全集). A Pattern is DECLARATIVE DATA, not a code path: it is a
//     structured record of Primitive invocations, never a function or an
//     executable fragment.
//   - docs/research/motion-mcp-arch-review/05-capability-runtime-evaluation.md
//     §1.2 风险 B 应对 1 (Pattern 不是枚举对象而是数据 schema), 应对 3 (组合
//     正确性由单一确定性校验器保证), §1.1 应对 2 (上层覆盖参数必须是白名单
//     关键项，不是下层参数透传全集), §4.2 机制表「组合」行 (声明式数据 +
//     单一确定性校验器; 不做动态代码生成).
//   - docs/construction/ARCHITECTURE.md §3 I-1 / §4 I-9: no eval/exec/new
//     Function and no dynamic code generation channel. `defaultParams` values are
//     typed scalars; any unknown field or function-valued payload is refused.
//
// Field alignment (HARD, node doc §7/§9): a `PatternDefinition.id`/`.version`
// follow the same id/SemVer conventions as the N03-01 manifest entries and the
// frozen IR `CapabilityInvocation.capabilityId`/`.version`; registration is
// routed through the N03-01 manifest (`kind: "pattern"`). The registry never
// bypasses the manifest.
//
// A `PatternStep.timing` is frame-domain only (`startFrame` /
// `durationInFrames`), consistent with `ARCHITECTURE.md` §2.2 AI-06 and the
// frozen IR `CapabilityInvocation.time.durationInFrames` (integer >= 1).

/**
 * Frame-domain timing of one Pattern step, relative to the Pattern's start.
 *
 * Units are frames only — there is no wall-clock field (`AI-06`). `startFrame`
 * is a non-negative integer offset; `durationInFrames` is a safe integer >= 1
 * (the IR `CapabilityInvocation.time.durationInFrames` boundary).
 */
export interface PatternTiming {
  /** Offset from the Pattern start, in frames. Safe integer >= 0. */
  readonly startFrame: number;
  /** Duration of the step, in frames. Safe integer >= 1. */
  readonly durationInFrames: number;
}

/**
 * One ordered step of a Pattern: a Primitive id, its position, its timing, and
 * its default argument values.
 *
 * `defaultParams` is data only. Every key is validated against the referenced
 * Primitive's declared parameter contract by the single deterministic
 * composition checker; unknown keys (including any executable payload such as
 * `code`) are refused, never evaluated.
 */
export interface PatternStep {
  /** Capability family id of the invoked Primitive, e.g. `camera.move`. */
  readonly primitiveId: string;
  /** Step position; unique within a Pattern's `steps`. Safe integer >= 0. */
  readonly order: number;
  /** Frame-domain timing relative to the Pattern start. */
  readonly timing: PatternTiming;
  /** Default arguments for this step's Primitive invocation. Data only. */
  readonly defaultParams: Readonly<Record<string, unknown>>;
}

/**
 * A Pattern: declarative composition data — an ordered Primitive invocation
 * sequence plus timing, default arguments, and a WHITELIST of overridable
 * fields.
 *
 * This is not an enumerable object type and carries no executable payload: the
 * correctness of any composition is decided by the single deterministic
 * `validatePattern` checker, never by bespoke per-Pattern logic and never by
 * dynamic code generation (`05` §1.2 风险 B; node doc §8).
 */
export interface PatternDefinition {
  /** Pattern identifier, e.g. `camera.push-transition`. */
  readonly id: string;
  /** Semantic version of this Pattern's data. */
  readonly version: string;
  /** Ordered Primitive invocation sequence. Non-empty. */
  readonly steps: readonly PatternStep[];
  /**
   * WHITELIST of overridable fields, keyed `"<stepIndex>.<paramName>"`.
   *
   * Only fields listed here may be overridden by a caller. Any override of an
   * unlisted field is an explicit error, never a silent pass-through (`05`
   * §1.1 应对 2; node doc §8).
   */
  readonly overridePoints: readonly string[];
}

/** One Pattern registration problem, addressed to a precise location. */
export interface PatternRegistrationIssue {
  /** Location, e.g. `defs[1].steps[0].primitiveId`. */
  readonly path: string;
  /** Human-readable, fail-closed diagnostic. */
  readonly message: string;
}

/**
 * Result of a Pattern registration attempt.
 *
 * Fail-closed: if any issue is found, `valid` is `false`, `registered` is empty,
 * and the in-memory registry is left unchanged — registration never partially
 * applies (mirrors the N03-01 manifest and N03-02 Primitive semantics).
 */
export interface PatternRegistrationResult {
  /** `true` iff every definition was accepted and written. */
  readonly valid: boolean;
  /** Definitions written to the registry; empty whenever `valid` is `false`. */
  readonly registered: readonly PatternDefinition[];
  /** Every registration issue found; empty iff `valid` is `true`. */
  readonly issues: readonly PatternRegistrationIssue[];
}

/** One composition-validation problem, addressed to a precise location. */
export interface PatternValidationIssue {
  /** Location, e.g. `steps[0].args.direction` or `overrides.1.durationInFrames`. */
  readonly path: string;
  /** Human-readable, fail-closed diagnostic. */
  readonly message: string;
}

/**
 * Result of validating one Pattern composition (with optional overrides) against
 * every referenced Primitive's registered contract.
 */
export interface PatternValidationResult {
  /** `true` iff every step and override satisfies the composition contract. */
  readonly valid: boolean;
  /** Every problem found; empty iff `valid` is `true`. */
  readonly issues: readonly PatternValidationIssue[];
}

// The node doc §9 interface names these result types `RegistrationResult` and
// `ValidationResult`. Aliases are provided so that name is reachable from the
// `@motion/capability-runtime/patterns` subpath without colliding with the
// Primitive registry's identically named types at the package root (the root
// aggregate intentionally does not re-export this submodule).
export type RegistrationResult = PatternRegistrationResult;
export type ValidationResult = PatternValidationResult;
