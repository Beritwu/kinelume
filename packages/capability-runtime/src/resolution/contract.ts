// Capability Resolution & Validation Contract (N03-04-capability-resolution-validation).
//
// Frozen by:
//   - docs/construction/ARCHITECTURE.md §2.2 AI-08 (Capability 接口契约: the
//     resolution/validation landing point of the Primitive/Pattern contract).
//   - docs/construction/ARCHITECTURE.md §7-1 (逐字): "以 `04` 的 B′ 边界契约 IR
//     为唯一 IR 所有权者；`05` 的 Capability 冲突裁决降级为 v1 **单写者约束**
//     （Core 串行化 Capability 调用），不引入可并发的冲突消解引擎。" This
//     contract intentionally exposes ONLY a strictly serialized batch entry: no
//     concurrent/parallel variant and no concurrency-resolution engine exists
//     (node doc §6/§8/§9).
//   - docs/construction/ARCHITECTURE.md §2.1 AI-02 (Core 单一真相 + 单写者): the
//     serialization here is the Capability-layer realization of that invariant.
//   - docs/research/motion-mcp-arch-review/05-capability-runtime-evaluation.md
//     §1.3 风险 C (background only): its candidate conflict-resolution mechanism
//     was DOWNGRADED by ARCHITECTURE.md §7-1 and is deliberately NOT implemented
//     here; §4.2 机制表「组合」row (single deterministic checker, no dynamic code).
//   - docs/construction/ARCHITECTURE.md §3 I-9 (DSL 禁 eval/exec) and §3 I-1
//     (任意代码执行通道默认不存在): no field of a `CapabilityInvocation` is ever
//     evaluated, interpreted, or used as code.
//
// Field alignment (HARD, node doc §6/§9): `CapabilityInvocation` below mirrors
// the frozen B′ IR entity `CapabilityInvocation`
// (packages/protocol/schema/capability-invocation.schema.json, frozen by
// N02-01-boundary-ir-schema) field-for-field. `capabilityId`/`version` are the
// same shapes compared by the N03-01 manifest and the N03-02/N03-03 registries.
// This package intentionally gains no dependency on `@motion/protocol`
// (package.json edits are limited to appending the `./resolution` export), so the
// alignment is by field name/shape and is asserted in this node's tests.

/**
 * The frozen B′ IR entity `CapabilityInvocation`.
 *
 * A persisted record that a typed capability family was invoked on a target,
 * with params, optional time binding, and optional seed. It contains no
 * expression/formula field and no executable payload; `params` values are typed
 * scalars/enums checked against the referenced capability's registered contract.
 */
export type CapabilitySeedPolicy = "legacy-index" | "instance-id-v1";

export interface CapabilityInvocation {
  /** Capability family id, e.g. `camera.move` / `transition`. Non-empty. */
  readonly capabilityId: string;
  /** Semantic version of the invoked family's interface. Non-empty. */
  readonly version: string;
  /** Stable invocation-instance identity, unique within a shot (A04). */
  readonly instanceId?: string;
  /** The recipe/style-pack application group that created this instance. */
  readonly groupId?: string;
  /** Versioned seed policy; omitted means the legacy policy. */
  readonly seedPolicy?: CapabilitySeedPolicy;
  /** Opaque name of a node/layer inside the renderer-native document. */
  readonly target?: string;
  /** Frozen per-family arguments; typed scalars/enums, never evaluated. */
  readonly params: Record<string, unknown>;
  /** Optional frame-domain time binding (`atFrame` is the only required key). */
  readonly time?: {
    readonly atFrame: number;
    readonly durationInFrames?: number;
    readonly easing?: {
      readonly type: string;
      readonly params?: readonly number[];
    };
  };
  /** Optional deterministic seed. */
  readonly seed?: number;
}

/** One resolution/validation problem, addressed to a precise location. */
export interface ValidationError {
  /** Location, e.g. `args.direction` or `capabilityId`. */
  readonly path: string;
  /** Human-readable, fail-closed diagnostic. */
  readonly message: string;
}

/** The resolving outcome of one `CapabilityInvocation`. */
export type ResolutionStatus = "resolved" | "rejected";

/**
 * Result of resolving one `CapabilityInvocation`.
 *
 * `resolvedKind` is present only when `status === "resolved"`; `errors` is
 * present only when `status === "rejected"` (fail-closed, node doc §9).
 */
export interface ResolutionResult {
  /** Deterministic id derived from the invocation (`capabilityId@version`). */
  readonly invocationId: string;
  /** `"resolved"` iff the invocation passed kind resolution and validation. */
  readonly status: ResolutionStatus;
  /** Structural kind of the resolved capability family. */
  readonly resolvedKind?: "primitive" | "pattern";
  /** Every problem found; present iff `status === "rejected"`. */
  readonly errors?: readonly ValidationError[];
}

/**
 * The single sanctioned write channel a resolver may use.
 *
 * This is a structural (duck-typed) subset of the N02-06 Project Command API
 * (`packages/core/src/commands/types.ts` `ProjectCommandApi`): the resolver
 * NEVER writes canonical Project state directly and NEVER imports
 * `@motion/project-store`. The caller (Core/N05/N08) passes the real
 * `createProjectCommandApi(connection)` result; because the method shape is
 * structurally assignable, no dependency on `@motion/core` is needed and no
 * inverted package dependency is introduced (`ARCHITECTURE.md` §2.1 AI-02, §9;
 * node doc §6.2/§7).
 */
export interface CapabilityWritePort {
  /**
   * Persist the resolved capability invocation list onto a Shot.
   *
   * The resolver calls this exactly once per accepted batch and not at all for a
   * rejected batch (all-or-nothing, node doc §6.3).
   */
  updateShot(input: {
    readonly shotId: string;
    readonly patch: { readonly capability: readonly CapabilityInvocation[] };
  }): Promise<unknown>;
}

/** Construction-time configuration for {@link CapabilityResolver}. */
export interface CapabilityResolverConfig {
  /** The N02-06 Project Command API (single write channel). */
  readonly writePort: CapabilityWritePort;
}

/**
 * The resolution surface.
 *
 * `resolveCapabilityInvocation` is pure (no write). `resolveBatchSerialized` is
 * the ONLY batch entry: it resolves a batch of invocations for one Shot in
 * strict arrival order and writes the whole batch through the injected
 * `CapabilityWritePort` only when every invocation resolves (fail-closed). There
 * is deliberately no concurrent or parallel batch variant (node doc §9).
 */
export interface CapabilityResolver {
  /** Resolve/validate one invocation. Pure; performs no write. */
  resolveCapabilityInvocation(invocation: CapabilityInvocation): ResolutionResult;
  /**
   * Resolve a batch for one Shot under strict per-Shot FIFO serialization.
   *
   * All invocations are resolved in order against the live capability
   * registries; if any is rejected, no write is performed and the batch is not
   * applied (all-or-nothing). Returns one `ResolutionResult` per input
   * invocation, in submission order.
   */
  resolveBatchSerialized(
    shotId: string,
    invocations: readonly CapabilityInvocation[],
  ): Promise<readonly ResolutionResult[]>;
}
