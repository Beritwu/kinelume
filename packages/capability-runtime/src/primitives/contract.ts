// Primitive Registry Contract (N03-02-primitive-registry).
//
// Frozen by:
//   - docs/construction/ARCHITECTURE.md §2.2 AI-08 (Capability 接口契约: Primitive
//     签名/枚举域/单位; 禁止 create_* 黑盒全集). A Primitive is an INTERFACE, not
//     an implementation: this file describes renderer-independent atomic motion /
//     design verbs only.
//   - docs/research/motion-mcp-arch-review/05-capability-runtime-evaluation.md
//     §1.1 风险 A 应对 1 (按能力族 + 类型化枚举参数暴露, e.g.
//     `create_camera_move(direction)` with `direction ∈ {push,pull,orbit,dolly,
//     follow}`, never one entry per variant) and §4.3 (Primitive 是接口).
//   - docs/construction/ARCHITECTURE.md §3 I-9 (DSL 禁 eval/exec): parameter
//     types are a closed scalar set; no expression/eval string type exists.
//
// Field alignment (HARD, node doc §6): a `PrimitiveDefinition.id`/`.version`
// are the same family id / semantic version used by the frozen IR
// `CapabilityInvocation.capabilityId`/`.version`
// (packages/protocol/schema/capability-invocation.schema.json). Registration is
// routed through the N03-01 `CapabilityManifestEntry` (`kind: "primitive"`); the
// registry never infers or redefines those fields.

/**
 * The closed set of scalar types a Primitive parameter may declare.
 *
 * Deliberately excludes any "expression", "formula", "script" or free-typed
 * variant: motion parameters are typed scalars/enums, never evaluated code
 * (`ARCHITECTURE.md` §3 I-9; node doc §8).
 */
export type PrimitiveParameterType = "number" | "string" | "enum" | "boolean";

/** Runtime-checkable form of {@link PrimitiveParameterType}. */
export const PRIMITIVE_PARAMETER_TYPES: readonly PrimitiveParameterType[] = [
  "number",
  "string",
  "enum",
  "boolean",
];

/**
 * Closed unit vocabulary for dimensional parameters.
 *
 * Time is measured in `frames` only — the N02-01 B′ IR frame domain
 * (`CapabilityInvocation.time.durationInFrames` is an integer >= 1; see
 * `packages/protocol/schema/capability-invocation.schema.json`). Wall-clock
 * units (`seconds`, `ms`, `minutes`, ...) are intentionally NOT members and are
 * rejected by registration (`ARCHITECTURE.md` §2.2 AI-06 frame contract).
 */
export const PRIMITIVE_UNITS: readonly string[] = [
  "frames",
  "degrees",
  "radians",
  "pixels",
  "ratio",
];

/** Dimensional parameter unit name; must be a member of {@link PRIMITIVE_UNITS}. */
export type PrimitiveUnit = (typeof PRIMITIVE_UNITS)[number];

/**
 * One declared parameter of a Primitive family.
 *
 * All parameters are required on a call (there is no optional marker in v1);
 * every registered parameter must be supplied by `validatePrimitiveCall`.
 */
export interface PrimitiveParameter {
  /** Parameter name, unique within its Primitive definition. */
  readonly name: string;
  /** Scalar type; `"enum"` requires {@link enumValues}. */
  readonly type: PrimitiveParameterType;
  /**
   * Allowed values, required and non-empty when `type === "enum"`.
   *
   * This is the "枚举域" of `AI-08`: action variants belong here as values of a
   * single family, not as separate top-level Primitive ids.
   */
  readonly enumValues?: readonly string[];
  /**
   * Optional physical/semantic dimension, e.g. `"frames"`, `"degrees"`.
   *
   * When present it must be a member of {@link PRIMITIVE_UNITS} and the
   * parameter must be `type === "number"`.
   */
  readonly unit?: string;
  /**
   * Optional parameter (ACR-FACTORY-FP08-001 §6 item 4, MF002-14): a caller may
   * omit it. v1 declared every parameter required; FP08 admits `optional` so a
   * family can carry a value with a default instead of forcing the model to
   * supply it. An optional parameter MAY declare a {@link default}.
   */
  readonly optional?: boolean;
  /**
   * Value used when an optional parameter is omitted. Only allowed when
   * {@link optional} is `true`, and its type must match {@link type} (for an
   * `"enum"` it must be one of {@link enumValues}).
   */
  readonly default?: number | string | boolean;
  /**
   * Inclusive lower bound of a `"number"` parameter (closed numeric range,
   * ACR-FACTORY-FP08-001 §6 item 4). Only allowed on `type === "number"`.
   */
  readonly minimum?: number;
  /**
   * Inclusive upper bound of a `"number"` parameter. Only allowed on
   * `type === "number"` and must not be below {@link minimum}.
   */
  readonly maximum?: number;
}

/**
 * A renderer-independent Primitive family definition.
 *
 * This is the typed interface contract only. It contains no renderer binding and
 * no executable payload (`ARCHITECTURE.md` §2.2 AI-08; node doc §8).
 */
export interface PrimitiveDefinition {
  /** Capability family id, e.g. `camera.move` or `transition`. */
  readonly id: string;
  /** Semantic version of this family's interface. */
  readonly version: string;
  /** Declared parameters. */
  readonly parameters: readonly PrimitiveParameter[];
}

/** One registration problem, addressed to a precise location. */
export interface PrimitiveRegistrationIssue {
  /** Location, e.g. `defs[1].parameters[0].enumValues`. */
  readonly path: string;
  /** Human-readable, fail-closed diagnostic. */
  readonly message: string;
}

/**
 * Result of a registration attempt.
 *
 * Fail-closed: if any issue is found, `valid` is `false`, `registered` is empty,
 * and the in-memory registry is left unchanged — registration never partially
 * applies (mirrors the N03-01 manifest fail-closed semantics).
 */
export interface RegistrationResult {
  /** `true` iff every definition was accepted and written. */
  readonly valid: boolean;
  /** Definitions written to the registry; empty whenever `valid` is `false`. */
  readonly registered: readonly PrimitiveDefinition[];
  /** Every registration issue found; empty iff `valid` is `true`. */
  readonly issues: readonly PrimitiveRegistrationIssue[];
}

/** One parameter-validation problem, addressed to a precise location. */
export interface PrimitiveCallIssue {
  /** Location, e.g. `args.direction`. */
  readonly path: string;
  /** Human-readable, fail-closed diagnostic. */
  readonly message: string;
}

/**
 * Result of validating one Primitive call's actual arguments against a
 * registered definition's parameter contract.
 */
export interface PrimitiveCallValidationResult {
  /** `true` iff every argument satisfies the registered contract. */
  readonly valid: boolean;
  /** Every problem found; empty iff `valid` is `true`. */
  readonly issues: readonly PrimitiveCallIssue[];
}
