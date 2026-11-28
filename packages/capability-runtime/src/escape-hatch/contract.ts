// Engine Escape Hatch Contract (N03-06-engine-escape-hatch-contract).
//
// Frozen by:
//   - docs/construction/ARCHITECTURE.md §3 I-1 (任意代码执行通道默认不存在:
//     逃生口不进主工具表、对模型不可见、默认关闭; 若必须保留, 作为 app-only +
//     显式 opt-in + 独立进程).
//   - docs/construction/ARCHITECTURE.md §3 I-2 (Adapter 类型化封顶: 只暴露
//     预定义固定函数, 禁止代理任意代码入口).
//   - docs/construction/ARCHITECTURE.md §2.2 AI-08 (Capability 接口契约:
//     Primitive 签名/枚举域/单位; 禁止 create_* 黑盒全集) — this module is the
//     typed registration landing point for the Level-1 engine verbs.
//   - docs/construction/ARCHITECTURE.md §4 (B′ IR `EscapeHatch` 必须类型化、
//     无 inline code: 内容寻址文档 + 适配器解释).
//   - docs/research/motion-mcp-arch-review/05-capability-runtime-evaluation.md
//     §3.3 (缺失 Level 1 引擎逃生口归口) — this node declares Capability
//     Runtime to be the *caller/registrar* of escape hatches, never the
//     implementer of the engine call itself (execution belongs to N04/N05
//     renderer adapters).
//
// Field alignment (HARD, node doc §4/§9): the `rendererId` / `documentRef`
// fields are deliberately the same shape as the frozen B′ IR `EscapeHatch`
// entity (packages/protocol/schema/escape-hatch.schema.json, frozen by
// N02-01-boundary-ir-schema). `documentRef` is an opaque content-addressed
// handle and is NEVER interpreted here. This package must not redefine or widen
// the IR contract; it only declares its registration-side type against the same
// field shapes. As with N03-01, no cross-package import to `@motion/protocol`
// is created (node §7 restricts package.json edits) — alignment is by field
// name/shape and is asserted in this node's tests.
//
// No-inline-code guarantee: this contract has no field that can carry
// executable text (`code`/`script`/`inline`/`eval`/...). The validator rejects
// any unknown property outright, so a definition can never smuggle in a code
// channel (ARCHITECTURE.md §3 I-1/§4 I-9).

/**
 * The only escape-hatch visibility supported in v1.
 *
 * `I-1` requires escape hatches to be invisible to the model and off by
 * default. In the B′ vocabulary that is exactly `visibility: "app"`. The type
 * is a single literal on purpose: v1 has no model-visible escape hatch, and
 * widening this is an `I-1` revision that must go through an ACR (node §8/§12).
 */
export type EscapeHatchVisibility = "app";

/** The runtime-checkable constant form of {@link EscapeHatchVisibility}. */
export const ESCAPE_HATCH_VISIBILITY: EscapeHatchVisibility = "app";

/**
 * Renderer ids that may host an escape hatch in v1.
 *
 * Exactly the CORE / OPTIONAL / PLUGIN rows of `ARCHITECTURE.md` §5, using the
 * same id strings as the frozen IR `RendererBinding.rendererId` enum
 * (packages/protocol/schema/renderer-binding.schema.json, N02-01):
 *   - CORE:     canvas (Canvas/Skia), remotion, ffmpeg
 *   - OPTIONAL: hyperframes, svg (SVG/SMIL)
 *   - PLUGIN:   three (Three.js/WebGL)
 *
 * DEFER (`blender`, `manim`) and REJECT (WebGPU/PlayCanvas/Cesium/...) rows are
 * deliberately absent — pre-registering them would violate `CONSTRUCTION_RULES.md`
 * §8 「禁止孤立预建 DEFER/SEAM 项」 (node §8).
 */
export type V1RendererId =
  | "canvas"
  | "remotion"
  | "ffmpeg"
  | "hyperframes"
  | "svg"
  | "three";

/** The runtime-checkable form of {@link V1RendererId}. */
export const V1_RENDERER_IDS: readonly V1RendererId[] = Object.freeze([
  "canvas",
  "remotion",
  "ffmpeg",
  "hyperframes",
  "svg",
  "three",
]);

/**
 * Renderer ids that are explicitly frozen out of v1 as `DEFER`.
 *
 * These are named separately only so the validator can emit a precise
 * "belongs to v1 DEFER" diagnostic (node §10/§11 AC2) instead of a generic
 * "unknown renderer" message. Nothing may register against them.
 */
export type DeferredRendererId = "blender" | "manim";

/** The runtime-checkable form of {@link DeferredRendererId}. */
export const DEFERRED_RENDERER_IDS: readonly DeferredRendererId[] = Object.freeze([
  "blender",
  "manim",
]);

/**
 * The closed set of typed engine verbs an escape hatch may declare.
 *
 * These are fixed, parameterless engine verbs (`render` / `seek` / `still`) —
 * the typed `frame_set` + `render` shape required by
 * `docs/research/motion-mcp-round2/07-motion-tool-granularity.md` §3.1-2. A
 * freeform string is never a valid operation, which is what makes this a
 * *typed* escape hatch and not an `execute_*_code` channel (`I-1`/`I-2`).
 */
export type EscapeHatchOperation = "render" | "seek" | "still";

/**
 * Per-renderer operation allow-list.
 *
 * The operation enum is a closed set *per renderer* (node §9): an operation is
 * only valid for a renderer if it appears here. `ffmpeg` and `svg` expose the
 * single `render` verb; the frame-capable renderers additionally expose `seek`
 * and (for still export) `still`. No renderer exposes a freeform or scripting
 * verb.
 */
export const ESCAPE_HATCH_OPERATIONS_BY_RENDERER: Readonly<
  Record<V1RendererId, readonly EscapeHatchOperation[]>
> = Object.freeze({
  canvas: Object.freeze(["render", "seek"] as const),
  remotion: Object.freeze(["render", "seek", "still"] as const),
  ffmpeg: Object.freeze(["render"] as const),
  hyperframes: Object.freeze(["render", "seek"] as const),
  svg: Object.freeze(["render"] as const),
  three: Object.freeze(["render", "seek"] as const),
});

/**
 * The content-addressed shape of `documentRef`, byte-for-byte the same pattern
 * as the frozen IR `EscapeHatch.documentRef`
 * (packages/protocol/schema/escape-hatch.schema.json).
 */
export const ESCAPE_HATCH_DOCUMENT_REF_PATTERN = /^sha256:[0-9a-f]{64}$/;

/**
 * A single registered engine escape hatch: a renderer id plus a typed engine
 * verb and an optional opaque content-addressed document handle.
 *
 * There is deliberately no `code`/`script`/`inline`/`args`/`params` field. The
 * validator additionally rejects any unknown property, so the type cannot be
 * widened at runtime into a code channel.
 */
export interface EscapeHatchDefinition {
  /**
   * Renderer that owns this escape hatch.
   *
   * Typed as `string` to mirror node §9's interface; the runtime validator
   * requires membership in {@link V1_RENDERER_IDS}.
   */
  readonly rendererId: string;
  /**
   * Fixed engine verb, not a freeform string.
   *
   * Typed as `string` to mirror node §9's interface; the runtime validator
   * requires membership in
   * {@link ESCAPE_HATCH_OPERATIONS_BY_RENDERER}`[rendererId]`.
   */
  readonly operation: string;
  /**
   * Optional opaque content-addressed handle to the renderer-native document,
   * identical in shape to the frozen IR `EscapeHatch.documentRef`. Never
   * dereferenced or interpreted by this module.
   */
  readonly documentRef?: string;
  /**
   * Fixed `"app"` in v1 — invisible to the model and off by default (`I-1`).
   */
  readonly visibility: EscapeHatchVisibility;
}

/** One validation problem, addressed to a precise location. */
export interface EscapeHatchValidationIssue {
  /** JSON-pointer-ish location, e.g. `definition.operation`. */
  readonly path: string;
  /** Human-readable, fail-closed diagnostic. */
  readonly message: string;
}

/** Result of validating one {@link EscapeHatchDefinition}. */
export interface EscapeHatchValidationResult {
  /** `true` iff the definition passed every check. */
  readonly valid: boolean;
  /** Every issue found; empty iff `valid` is `true`. */
  readonly issues: readonly EscapeHatchValidationIssue[];
}

/** One rejected definition within a registration batch. */
export interface EscapeHatchRejection {
  /** Position of the rejected definition in the submitted batch. */
  readonly index: number;
  /** The rejected definition, echoed for diagnostics. */
  readonly definition: EscapeHatchDefinition;
  /** Every issue found for this definition. */
  readonly issues: readonly EscapeHatchValidationIssue[];
}

/**
 * Result of a registration batch.
 *
 * Fail-closed (node §6.3, mirroring the manifest's no-partial-load rule): if
 * any submitted definition is invalid, `ok` is `false` and `registered` is
 * empty — a batch never partially registers. Only a fully valid batch exposes
 * its definitions and makes them visible through `listEscapeHatches()`.
 */
export interface RegistrationResult {
  /** `true` iff every definition in the batch was accepted. */
  readonly ok: boolean;
  /** Definitions that became registered; empty whenever `ok` is `false`. */
  readonly registered: readonly EscapeHatchDefinition[];
  /** Definitions that were refused; empty iff `ok` is `true`. */
  readonly rejected: readonly EscapeHatchRejection[];
}

/**
 * The minimal self-check escape-hatch declaration (node §6.4).
 *
 * It exists only to prove the contract shape is usable. It does NOT take
 * effect by itself: to become visible it must be passed to
 * `registerEscapeHatches`, preserving the "single registration entry" rule
 * (node §8) — nothing is hardcoded into the live registry.
 */
export const BUILTIN_ESCAPE_HATCHES: readonly EscapeHatchDefinition[] =
  Object.freeze([
    Object.freeze({
      rendererId: "remotion",
      operation: "render",
      visibility: ESCAPE_HATCH_VISIBILITY,
    }),
  ]);
