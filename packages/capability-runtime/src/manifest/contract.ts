// Capability Manifest Contract (N03-01-capability-manifest-schema).
//
// Frozen by:
//   - docs/construction/ARCHITECTURE.md §2.2 AI-08 (Capability 接口契约:
//     Primitive 签名/枚举域/单位 + Pattern schema 与受限覆盖; 禁止 create_*
//     黑盒全集) — the manifest is the registration landing point of that contract.
//   - docs/research/motion-mcp-arch-review/05-capability-runtime-evaluation.md
//     §4.2 「注册」row: 静态清单 (manifest) + 启动时校验; 不做运行时动态插件热加载.
//   - docs/construction/ARCHITECTURE.md §3 I-1 (任意代码执行通道默认不存在)
//     and I-2 (Adapter 类型化封顶): manifest entries are typed declarations,
//     never executable code fragments.
//
// Field alignment (HARD, node doc §4/§9): `CapabilityManifestEntry.id` and
// `.version` are deliberately identical in shape to the frozen
// `CapabilityInvocation` IR entity fields `capabilityId` and `version`
// (packages/protocol/schema/capability-invocation.schema.json, frozen by
// N02-01-boundary-ir-schema). N03-04 resolution compares them without any
// field mapping. This package must not redefine or widen the IR contract; it
// only declares its own registration-side types against the same names/shapes.
// Note: `capability-runtime/package.json` intentionally gains no dependency on
// `@motion/protocol` (node §7 restricts package.json edits to appending
// `exports`), so the alignment is by field name/shape and is asserted in this
// node's tests, not by a cross-package import.

/**
 * The closed set of capability kinds a manifest entry may declare.
 *
 * The v1 registration surface is exactly two structural kinds — a `primitive`
 * (renderer-independent atomic motion/design verb) and a `pattern`
 * (declarative composition data). `ShotRecipe` knowledge is intentionally NOT
 * a manifest `kind` here: per
 * `docs/research/motion-mcp-arch-review/05-capability-runtime-evaluation.md`
 * §4.2, recipes are retrieval data, not registered executable entries.
 */
export type CapabilityKind = "primitive" | "pattern";

/** The runtime-checkable form of {@link CapabilityKind}. */
export const CAPABILITY_KINDS: readonly CapabilityKind[] = [
  "primitive",
  "pattern",
];

/**
 * Honest implementation state of a capability family (FP07-capability-effect-seam;
 * ACR-FACTORY-FP07-001 §6 item 3 — the ACR-MF002-16 honesty fix).
 *
 * - `sample`: a contract self-check sample. The family is registered and
 *   resolvable, but its invocation is not consumed by any effect module, so a
 *   production assembly MAY refuse it.
 * - `wired`: the family is wired through a render-time effect module (FP07's
 *   effect seam), so its invocation measurably affects the rendered output.
 * - `external`: the family is backed by an out-of-process producer / external
 *   model (later FP nodes); not a v1 CORE in-process capability.
 *
 * This field is a production-assembly fact. It is NEVER exposed through a
 * model-visible tool or schema (ACR-FACTORY-FP07-001 approval condition: it is
 * production-assembly use only, so no FP01 tool-surface change is triggered).
 */
export type CapabilityImplementationStatus = "sample" | "wired" | "external";

/** The runtime-checkable form of {@link CapabilityImplementationStatus}. */
export const CAPABILITY_IMPLEMENTATION_STATUSES: readonly CapabilityImplementationStatus[] = [
  "sample",
  "wired",
  "external",
];

/**
 * A single registered capability family in the static manifest.
 *
 * This is an index record only. `definitionRef` is an opaque INTERNAL
 * reference to where the capability's typed definition lives (e.g.
 * `capability:primitive/camera.move`); it is never a string that may be handed
 * to a code-execution primitive (`ARCHITECTURE.md` §3 I-1, §4 I-9).
 */
export interface CapabilityManifestEntry {
  /**
   * Capability family id, e.g. `camera.move`.
   *
   * Same shape/namespace as the frozen IR field
   * `CapabilityInvocation.capabilityId` (non-empty string).
   */
  readonly id: string;
  /** Structural kind: `primitive` or `pattern`. */
  readonly kind: CapabilityKind;
  /**
   * Semantic version of this family's typed interface.
   *
   * Same shape as the frozen IR field `CapabilityInvocation.version`.
   */
  readonly version: string;
  /** Internal, non-executable reference to the typed definition. */
  readonly definitionRef: string;
  /**
   * Honest implementation state of the family (FP07; see
   * {@link CapabilityImplementationStatus}). A production assembly MAY refuse a
   * `sample` family ({@link import("./production-admission.js").admitProductionCapabilities}).
   */
  readonly implementationStatus: CapabilityImplementationStatus;
}

/**
 * A complete static capability manifest: schema version plus entry list.
 *
 * The manifest is build-time static data. It is NOT a runtime plugin
 * descriptor: nothing in this contract permits hot reload, filesystem
 * scanning, remote fetch, or partial (fault-tolerant) loading.
 */
export interface CapabilityManifest {
  /**
   * Manifest schema version. Follows the IR `schemaVersion` convention (a
   * short dotted string such as `0.1`), mirroring
   * `packages/protocol/schema/project.schema.json`.
   */
  readonly schemaVersion: string;
  /** The registered capability entries. */
  readonly entries: readonly CapabilityManifestEntry[];
}

/** One startup-validation problem, addressed to a precise location. */
export interface ManifestValidationIssue {
  /** JSON-pointer-ish location, e.g. `entries[1].version`. */
  readonly path: string;
  /** Human-readable, fail-closed diagnostic. */
  readonly message: string;
}

/**
 * Result of startup validation.
 *
 * Fail-closed semantics (`ARCHITECTURE.md` §2.2 AI-08; node doc §6/§12): if
 * any issue is found, `valid` is `false` and `entries` is empty — a manifest
 * never partially loads. Only a fully valid manifest exposes its entries.
 */
export interface ManifestValidationResult {
  /** `true` iff every entry and container field passed validation. */
  readonly valid: boolean;
  /** Validated entries; empty whenever `valid` is `false`. */
  readonly entries: readonly CapabilityManifestEntry[];
  /** Every issue found; empty iff `valid` is `true`. */
  readonly issues: readonly ManifestValidationIssue[];
}
