// N05-01 Renderer Adapter Interface — the unified renderer adapter contract.
//
// Sources of truth:
//   - Node doc docs/construction/N05-rendering-export/N05-01-renderer-adapter-interface.md
//     §6 (Required Changes), §7 (Allowed Files), §8 (Forbidden Changes), §9 (Interfaces).
//   - docs/construction/ARCHITECTURE.md §2.2 AI-06 (unified frame contract:
//     `frame=f(t)` + `seek` + `seed`; adapters carry `preview_mode` and
//     `reference_eligible`) and §2.2 AI-09 (deterministic renderer selection
//     needs a uniformly comparable capability declaration).
//   - docs/research/motion-mcp-arch-review/08-renderer-scope-classification.md
//     §0.2/§1.3 (v1 CORE renderers are Canvas/Skia + a single HTML/component
//     backend defaulting to Remotion; Canvas determinism is "pure function +
//     seed + fixed backend + headless per-frame capture").
//   - docs/research/motion-mcp-arch-review/12-preview-final-parity.md §6.2 FB-1
//     (the `preview_mode` enum is frozen as
//     `same_pipeline_lowq` / `same_backend_lowres` / `approximate_live`, plus a
//     `reference_eligible: bool`) and FB-4 (only `reference_eligible=true`
//     inputs are accepted by Perceptual/Motion QA).
//
// This module fixes the CONTRACT only. It defines no Remotion rendering logic
// (N05-02), no deterministic selection rules (N05-03) and no FFmpeg call
// (N05-04). Concrete adapter implementations satisfy this interface from their
// own packages; `@motion/core` never imports a concrete renderer package
// (ARCHITECTURE.md §9).
//
// N04 primitives are REUSED, never redefined (node §8): frame addressing is the
// N04-01 `FrameClockConfig`; the seed type is N04-02's `SeededRandom["seed"]`;
// asset references/resolvers are N04-03; diagnostics are N04-04. The output
// shape references the N02-01 `RendererBinding` entity
// (`packages/protocol/schema/renderer-binding.schema.json`, mirrored by
// `RendererBindingEntity` in ../commands/types.js).

import type { AssetReference, AssetResolver } from "@motion/browser-runtime/asset-reference";
import type { DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import type { SeededRandom } from "@motion/browser-runtime/seeded-random";

import type { RendererBindingEntity } from "../commands/types.js";
import type { BackendPosture } from "./backend-posture.js";

/**
 * The frozen `preview_mode` enum from
 * `docs/research/motion-mcp-arch-review/12-preview-final-parity.md` §6.2 FB-1.
 *
 * - `same_pipeline_lowq` (default): preview is the same deterministic pipeline
 *   at lower quality — parity holds, usable as a Verifier reference.
 * - `same_backend_lowres`: preview uses the same backend/render core at lower
 *   resolution — parity holds, usable as a Verifier reference.
 * - `approximate_live`: an interactive approximation (GPU/3D, live viewport) —
 *   never a QA baseline (FB-4).
 */
export const PREVIEW_MODES = [
  "same_pipeline_lowq",
  "same_backend_lowres",
  "approximate_live",
] as const;

/** Compile-time union derived from {@link PREVIEW_MODES}. */
export type PreviewMode = (typeof PREVIEW_MODES)[number];

/** The v1 default preview mode (`same_pipeline_lowq`, `12` §6.2 FB-1). */
export const DEFAULT_PREVIEW_MODE: PreviewMode = "same_pipeline_lowq";

/**
 * Contract-level semantic of `reference_eligible` (AI-06, `12` §6.2 FB-4).
 *
 * A rendered output is reference-eligible when preview and final share the same
 * render core and backend, so the Verifier's Perceptual/Motion QA may compare
 * against it. `approximate_live` output exists only for interaction and is never
 * a QA baseline. This is the output FIELD's semantics; the session-level
 * eligibility interface and the concrete P1–P3 comparison algorithm belong to
 * N05-06 and N06 respectively and are NOT implemented here.
 */
export function referenceEligibleFor(previewMode: PreviewMode): boolean {
  return previewMode !== "approximate_live";
}

/** The seed type, reused verbatim from N04-02 (`SeededRandom["seed"]`). */
export type AdapterSeed = SeededRandom["seed"];

/** Canonical content-addressed reference form (ARCHITECTURE.md §2.3 AI-11). */
export type ContentHash = `sha256:${string}`;

/** Runtime pattern for {@link ContentHash} (`sha256:<64 lowercase hex>`). */
export const CONTENT_HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;

/** True when `value` is a canonical `sha256:<hex>` content hash. */
export function isContentHash(value: unknown): value is ContentHash {
  return typeof value === "string" && CONTENT_HASH_PATTERN.test(value);
}

/**
 * Uniformly comparable capability declaration (node §6, AI-09).
 *
 * Each boolean MUST equal whether the adapter actually implements the
 * corresponding output mode; the conformance helpers in ./conformance.js
 * enforce this so N05-03's selection rules can trust the declaration.
 *
 * - `still`  ↔ the adapter implements `renderStill`.
 * - `range`  ↔ the adapter implements `renderRange`.
 * - `video`  ↔ the adapter implements `renderVideo` (native video output; the
 *   Canvas adapter declares `false` because video encoding is N05-04).
 */
export interface AdapterCapabilities {
  readonly still: boolean;
  readonly range: boolean;
  readonly video: boolean;
}

/**
 * A Core-controlled handle to a resolved, materialized renderer document
 * (ACR-FACTORY-FP04-001 §6 item 2).
 *
 * This is the document-driven execution seam: the renderer binding declares
 * `{ref, kind}` (AI-07), Core resolves the admitted bytes through FP02 and
 * materializes them into a directory Core owns, and ONLY this handle is handed
 * to the adapter. `entryPoint` is an absolute path to the materialized entry
 * file inside that Core-owned directory — never a CAS path, never a path a
 * model supplied (I-1/I-2/I-3). `version` is the admitted document version.
 *
 * An adapter that is not constructor-bound to a composition requires
 * `params.document` and fails closed with a structured error when it is absent.
 * An adapter that is constructor-bound (existing tests / the harness) ignores
 * it and keeps its unchanged conformance behaviour.
 */
export interface CoreDocumentHandle {
  /** The admitted document's content-addressed `sha256:` ref (AI-07/AI-11). */
  readonly ref: ContentHash;
  /** The document kind (e.g. `remotion-composition`). */
  readonly kind: string;
  /** The admitted document version (e.g. `1`). */
  readonly version: string;
  /** Absolute path to the materialized entry file inside a Core-owned directory. */
  readonly entryPoint: string;
}

/**
 * Inputs shared by `renderStill`/`renderRange`.
 *
 * `config` is the N04-01 `FrameClockConfig`; adapters derive `t = frame / fps`
 * and perform `seek` through the N04-01 Frame Clock contract — this interface
 * does not redefine frame addressing. `seed` is the explicit N04-02 seed;
 * `assets`/`assetResolver` are the N04-03 reference/resolution pair. No frame
 * bytes cross this boundary (AI-05/AI-18): outputs carry content hashes only.
 *
 * `document` is the optional Core-controlled handle (ACR-FACTORY-FP04-001 §6
 * item 2) that turns an adapter into a document-driven executor without
 * constructor binding. It is additive: existing callers that omit it keep the
 * exact prior behaviour.
 */
export interface AdapterRenderParams {
  /** Fixed framing/clock configuration (N04-01, reused, not redefined). */
  readonly config: FrameClockConfig;
  /** Explicit PRNG seed (N04-02 semantics). Required for determinism. */
  readonly seed: AdapterSeed;
  /** Preview vs final mode; defaults to {@link DEFAULT_PREVIEW_MODE}. */
  readonly preview_mode?: PreviewMode;
  /** Content-addressed assets, keyed by scene-local id (N04-03). */
  readonly assets?: ReadonlyMap<string, AssetReference>;
  /** Resolver mapping each reference to a loadable form (N04-03). */
  readonly assetResolver?: AssetResolver;
  /**
   * Optional Core-controlled, already-materialized document handle
   * (ACR-FACTORY-FP04-001 §6 item 2). Required by an adapter with no
   * constructor composition; ignored by a constructor-bound adapter.
   */
  readonly document?: CoreDocumentHandle;
  /**
   * Optional renderer-neutral capability-effect input contribution
   * (ACR-FACTORY-FP07-001 §6 item 1).
   *
   * It is produced by the renderer's own effect module through the Core effect
   * seam ({@link import("../capability-effect/index.js").resolveCapabilityEffects})
   * and is opaque to Core: the adapter merges it unchanged into the renderer's
   * input (e.g. Remotion `inputProps`). Additive: a call that omits it keeps the
   * exact prior behaviour.
   */
  readonly effectInputProps?: Readonly<Record<string, unknown>>;
}

/** Inputs for the optional `renderVideo` method. */
export interface AdapterVideoParams extends AdapterRenderParams {
  /** Inclusive first frame of the video. */
  readonly startFrame: number;
  /** Exclusive last frame of the video (half-open interval). */
  readonly endFrame: number;
}

/**
 * Fields carried by every {@link AdapterOutput} variant.
 *
 * `rendererId`/`rendererVersion` are the metadata N05-03 feeds into the CAS
 * derived key and provenance (ARCHITECTURE.md §2.3 AI-11, §7-4); the actual
 * fallback renderer must be recorded too. `preview_mode`/`reference_eligible`
 * are the AI-06 fields. `diagnostics` consumes the N04-04 envelope verbatim.
 */
export interface AdapterOutputBase {
  readonly rendererId: string;
  readonly rendererVersion: string;
  readonly preview_mode: PreviewMode;
  readonly reference_eligible: boolean;
  /**
   * The recorded GL/software backend posture (ACR-FACTORY-FP22-001 §6 item 5).
   *
   * Additive and optional: an adapter that does not render through a GL backend
   * (e.g. the read-only Canvas conformance wrapper) omits it, and every existing
   * consumer keeps its exact prior behaviour. When present it carries the
   * `{glBackend, backendFingerprint}` the render was produced with; the same
   * posture is merged into the AI-11 derived cache key through the existing
   * `params` slot ({@link import("./backend-posture.js").withBackendPosture}).
   */
  readonly backend?: BackendPosture;
  /** N04-04 diagnostic envelopes produced while rendering this output. */
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** A single content-addressed still frame. */
export interface StillAdapterOutput extends AdapterOutputBase {
  readonly kind: "still";
  readonly frame: number;
  readonly contentHash: ContentHash;
  readonly format: string;
}

/** One entry of a rendered frame sequence (no bytes, hash only). */
export interface FrameSequenceEntry {
  readonly frame: number;
  readonly contentHash: ContentHash;
  readonly format: string;
  /** Per-frame diagnostics (e.g. an individually failed frame). */
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** A rendered frame sequence over a half-open `[startFrame, endFrame)` range. */
export interface FramesAdapterOutput extends AdapterOutputBase {
  readonly kind: "frames";
  readonly startFrame: number;
  readonly endFrame: number;
  readonly frames: readonly FrameSequenceEntry[];
}

/** A natively produced video artifact, referenced by content hash. */
export interface VideoAdapterOutput extends AdapterOutputBase {
  readonly kind: "video";
  readonly startFrame: number;
  readonly endFrame: number;
  readonly contentHash: ContentHash;
  readonly format: string;
}

/**
 * Discriminated union of the three output forms (node §6.2).
 *
 * Every variant carries a `sha256:` content-addressed reference rather than raw
 * bytes, following the N04-03 asset-reference handoff (AI-05/AI-18).
 */
export type AdapterOutput = StillAdapterOutput | FramesAdapterOutput | VideoAdapterOutput;

/**
 * The unified Renderer adapter contract (node §6.1).
 *
 * This is the single common contract for `packages/renderer-canvas` (wrapped by
 * N05-01's conformance layer) and `packages/renderer-remotion` (N05-02). Future
 * renderers that pass the CORE swap gate or a PLUGIN enablement must implement
 * this same interface; this node deliberately ships no placeholder
 * implementation for any not-yet-built renderer (node §8, ARCHITECTURE.md §5).
 *
 * `renderStill`/`renderRange` are required by node §6.1. `renderVideo` is the
 * optional third method implied by node §6's "at least" wording and required by
 * Acceptance Criterion 3 (each capability boolean must map to a real method);
 * it is intentionally async because native renderers (Canvas/N04-05/06,
 * Remotion) are asynchronous.
 *
 * Each method's declared return type is the EXACT {@link AdapterOutput} variant
 * it must produce — `renderStill` → {@link StillAdapterOutput}, `renderRange` →
 * {@link FramesAdapterOutput}, `renderVideo` → {@link VideoAdapterOutput} — not
 * the broad {@link AdapterOutput} union. This binds method/mode to output form
 * (node §6.1/§6.2, §11 AC1/AC3 "形态对应"): the compiler rejects an adapter whose
 * `renderStill` resolves to a `frames`/`video` output, or whose `renderRange`
 * resolves to a `still`/`video` output. The runtime counterpart for adapters
 * received across an untyped (JS/plugin) boundary is the mandatory access entry
 * {@link ./conformance.js resolveRendererAdapter}; a raw adapter that did not pass
 * through it is rejected by {@link ./conformance.js assertRendererAdapterConformance}.
 */
export interface RendererAdapter {
  readonly rendererId: string;
  readonly rendererVersion: string;
  readonly capabilities: AdapterCapabilities;
  renderStill(frame: number, params: AdapterRenderParams): Promise<StillAdapterOutput>;
  renderRange(
    startFrame: number,
    endFrame: number,
    params: AdapterRenderParams,
  ): Promise<FramesAdapterOutput>;
  renderVideo?(params: AdapterVideoParams): Promise<VideoAdapterOutput>;
}

/** Narrowing helper for the `still` variant. */
export function isStillOutput(output: AdapterOutput): output is StillAdapterOutput {
  return output.kind === "still";
}

/** Narrowing helper for the `frames` variant. */
export function isFramesOutput(output: AdapterOutput): output is FramesAdapterOutput {
  return output.kind === "frames";
}

/** Narrowing helper for the `video` variant. */
export function isVideoOutput(output: AdapterOutput): output is VideoAdapterOutput {
  return output.kind === "video";
}

/**
 * Structural validation for an {@link AdapterOutput}.
 *
 * Checks the discriminant plus the AI-06 fields (`preview_mode`,
 * `reference_eligible`) and the content-addressed reference of each variant.
 * Used by tests and by N05-03/N05-07 consumers that receive an output across an
 * untyped boundary.
 */
export function isAdapterOutput(value: unknown): value is AdapterOutput {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.rendererId !== "string" ||
    typeof candidate.rendererVersion !== "string" ||
    !PREVIEW_MODES.includes(candidate.preview_mode as PreviewMode) ||
    typeof candidate.reference_eligible !== "boolean" ||
    !Array.isArray(candidate.diagnostics)
  ) {
    return false;
  }
  switch (candidate.kind) {
    case "still":
      return (
        typeof candidate.frame === "number" &&
        isContentHash(candidate.contentHash) &&
        typeof candidate.format === "string"
      );
    case "frames":
      return (
        typeof candidate.startFrame === "number" &&
        typeof candidate.endFrame === "number" &&
        Array.isArray(candidate.frames) &&
        candidate.frames.every((entry) => {
          if (typeof entry !== "object" || entry === null) return false;
          const frame = entry as Record<string, unknown>;
          return (
            typeof frame.frame === "number" &&
            isContentHash(frame.contentHash) &&
            typeof frame.format === "string" &&
            Array.isArray(frame.diagnostics)
          );
        })
      );
    case "video":
      return (
        typeof candidate.startFrame === "number" &&
        typeof candidate.endFrame === "number" &&
        isContentHash(candidate.contentHash) &&
        typeof candidate.format === "string"
      );
    default:
      return false;
  }
}

/**
 * Build the N02-01 `RendererBinding` entity that references this adapter.
 *
 * The output artifacts produced by {@link RendererAdapter} are referenced by
 * `document.ref` (an opaque `sha256:` handle); the adapter's identity becomes
 * `rendererId` (node §3, AI-07, ARCHITECTURE.md §4). This is the explicit,
 * type-safe linkage between the N05 adapter outputs and the frozen B′ IR entity
 * defined by N02-01, so adapter output is a structured artifact and never
 * inlined code.
 */
export function createRendererBindingFromAdapter(
  adapter: Pick<RendererAdapter, "rendererId">,
  document: { readonly kind: string; readonly ref: ContentHash },
  deterministic?: RendererBindingEntity["deterministic"],
): RendererBindingEntity {
  return {
    rendererId: adapter.rendererId,
    document: { kind: document.kind, ref: document.ref },
    ...(deterministic !== undefined ? { deterministic } : {}),
  };
}
