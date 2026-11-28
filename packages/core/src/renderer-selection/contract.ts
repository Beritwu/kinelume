// N05-03 Deterministic Renderer Selection — frozen types.
//
// Sources of truth:
//   - Node doc docs/construction/N05-rendering-export/N05-03-deterministic-renderer-selection.md
//     §6 (Required Changes), §7 (Allowed Files), §8 (Forbidden Changes),
//     §9 (Interfaces), §10 (Tests Required), §11 (Acceptance Criteria).
//   - docs/construction/ARCHITECTURE.md §2.2 AI-09 (deterministic renderer
//     selection: requirement signal -> rule table + capability override +
//     fallback; the selection result enters CAS/provenance) and §7-4 (the
//     renderer that *actually* executed — including a fallback — must enter the
//     derived cache key, or the cache mis-hits).
//   - docs/research/motion-mcp-arch-review/07-renderer-router-evaluation.md
//     §2.1/§2.2/§2.3/§5.1 (v1 freezes: deterministic rule table as the main
//     form, a capability override mouth, and preferred+fallback; the runtime
//     intelligent router is REJECTED).
//   - docs/research/motion-mcp-arch-review/08-renderer-scope-classification.md
//     §0.2 (v1 CORE set is Canvas/Skia + a single HTML/component backend
//     defaulting to Remotion).
//
// This module fixes the CONTRACT only. It contains no model call, no
// probability/scoring, and no learning component: the rule table is a pure
// function of the structured requirement (node §8, ARCHITECTURE.md §8).
//
// Scope note (node §6.6/§8): the output candidate value domain is hardcoded to
// the two implemented v1 CORE renderers. No branch is reserved for any
// not-yet-built renderer, and the runtime intelligent router is not built here.

import type { DerivedRenderedInputs } from "@motion/project-store";

import type { AdapterOutput, RendererAdapter } from "../renderer-adapter/index.js";

/**
 * The v1 CORE renderer ids this node may ever select.
 *
 * ACR-FACTORY-C-HOST-001 (FP09) collapses the composition host to ONE value:
 * Remotion is the single browser composition host. Canvas is no longer a
 * selectable renderer; it survives only as a read-only, historical renderer id
 * ({@link LEGACY_RENDERER_IDS}) for existing Shots, which an explicit migration
 * converts (see `@motion/project-store` legacy migration). Hardcoded and closed
 * on purpose: adding a renderer here is a CORE swap-gate decision that must go
 * through the architecture, not a local edit.
 */
export const CORE_RENDERER_IDS = ["remotion"] as const;

/** One member of {@link CORE_RENDERER_IDS}. */
export type CoreRendererId = (typeof CORE_RENDERER_IDS)[number];

/**
 * Historical, read-only renderer ids (ACR-FACTORY-C-HOST-001 §6 item 3).
 *
 * `canvas` is kept ONLY so an existing `rendererId=canvas` Shot binding stays
 * readable and its render identity remains visible in provenance. It is NEVER
 * selectable and NEVER writable: new canvas writes are refused and the selector
 * never chooses a canvas render path.
 */
export const LEGACY_RENDERER_IDS = ["canvas"] as const;

/** One member of {@link LEGACY_RENDERER_IDS}. */
export type HistoricalRendererId = (typeof LEGACY_RENDERER_IDS)[number];

/** Runtime membership test for {@link CoreRendererId}. */
export function isCoreRendererId(value: unknown): value is CoreRendererId {
  return typeof value === "string" && (CORE_RENDERER_IDS as readonly string[]).includes(value);
}

/** Runtime membership test for the read-only historical renderer ids. */
export function isLegacyRendererId(value: unknown): value is HistoricalRendererId {
  return typeof value === "string" && (LEGACY_RENDERER_IDS as readonly string[]).includes(value);
}

/**
 * The single composition host id (ACR-FACTORY-C-HOST-001 §6 item 1).
 *
 * The host is what actually renders; the deterministic selection (AI-09,
 * redefined) chooses a COMPONENT, PRODUCER or CAPABILITY PACK on top of it.
 */
export const CORE_HOST_ID = "remotion";

/**
 * The kinds of composition target the redefined AI-09 selects among
 * (ACR-FACTORY-C-HOST-001 §6 item 2).
 *
 *   * `component`       — a frame-pure component registered inside the host
 *                         (Canvas component, p5/SVG/GSAP, Three.js pack entry).
 *   * `producer`        — an out-of-process producer (e.g. Manim, an external
 *                         model) that emits frames the host pairs.
 *   * `capability-pack` — a named pack of components/producers.
 */
export const COMPOSITION_TARGET_KINDS = ["component", "producer", "capability-pack"] as const;

/** One member of {@link COMPOSITION_TARGET_KINDS}. */
export type CompositionTargetKind = (typeof COMPOSITION_TARGET_KINDS)[number];

/**
 * A deterministic selection target: the thing AI-09 now chooses INSTEAD of a
 * renderer. Its `id`/`version` are the component/producer/pack identity recorded
 * in provenance; the host is implicit ({@link CORE_HOST_ID}).
 */
export interface CompositionTarget {
  readonly kind: CompositionTargetKind;
  /** Flat identity token of the component/producer/pack (e.g. `canvas-component`). */
  readonly id: string;
  /** Target version (governs the AI-11 derived cache key together with the host). */
  readonly version: string;
}

/**
 * The structured requirement signal for the redefined AI-09 (ACR §6 item 2).
 *
 * It extends the renderer-era {@link RendererRequirement} shape (kept for the
 * host adapter selection) with the two target hints a recipe/override may name.
 * It stays a structured value, never a natural-language brief, so the rule table
 * remains a pure deterministic function.
 */
export interface CompositionRequirement extends RendererRequirement {
  /** Named out-of-process producer (e.g. an externally described producer id). */
  readonly producer?: string;
  /** Named capability pack id. */
  readonly capabilityPack?: string;
}

/**
 * An explicit Capability/Recipe override of the deterministic composition target
 * (the redefined AI-09's override mouth). Validated against
 * {@link COMPOSITION_TARGET_KINDS}; an out-of-scope target is refused with an
 * explicit diagnostic.
 */
export interface CompositionTargetOverride {
  readonly target: CompositionTarget;
  /** Optional opaque provenance note naming the declaring capability/recipe. */
  readonly source?: string;
}

/** Stable diagnostic codes emitted by the redefined composition selection. */
export const COMPOSITION_SELECTION_DIAGNOSTIC_CODES = [
  "COMPOSITION_SELECTION_NO_MATCH",
  "COMPOSITION_SELECTION_INVALID_OVERRIDE",
] as const;

/** One member of {@link COMPOSITION_SELECTION_DIAGNOSTIC_CODES}. */
export type CompositionSelectionDiagnosticCode =
  (typeof COMPOSITION_SELECTION_DIAGNOSTIC_CODES)[number];

/** A composition-selection diagnostic (a selection fact, not a render signal). */
export interface CompositionSelectionDiagnostic {
  readonly severity: "error" | "warning" | "info";
  readonly code: string;
  readonly message: string;
}

/** Pure rule-table output of the redefined AI-09. */
export interface CompositionPlan {
  readonly matched: boolean;
  readonly target: CompositionTarget | null;
  /** True when a valid override won over the rule table default. */
  readonly overrideApplied: boolean;
  readonly diagnostics: readonly CompositionSelectionDiagnostic[];
}

/**
 * Provenance of one composition-target selection: the host identity plus the
 * selected component/producer/pack identity. Recorded as an environment edge
 * (AI-12) so a later audit can answer "why this component/producer/pack?".
 */
export interface CompositionSelectionProvenance {
  readonly hostId: string;
  readonly hostVersion: string;
  readonly targetKind: CompositionTargetKind;
  readonly targetId: string;
  readonly targetVersion: string;
  readonly capabilityOverrideApplied: boolean;
}

/** Inputs for the AI-11 derived cache key of a component/producer/pack render. */
export interface CompositionDerivedInputs {
  readonly renderedInputs: DerivedRenderedInputs;
  /** Toolchain version string (Node / Chromium / FFmpeg). */
  readonly toolchainVersion: string;
  /** Render parameters: fps / dimensions / frame range / codec / quality. */
  readonly params: Record<string, unknown>;
  /** Seed used by the render. */
  readonly seed: number;
}

/** Options for `selectCompositionTarget`. */
export interface CompositionSelectionOptions {
  /** Explicit Capability/Recipe override of the rule-table default. */
  readonly override?: CompositionTargetOverride;
  /** The host id; defaults to {@link CORE_HOST_ID}. */
  readonly hostId?: string;
  /** The host version (e.g. the pinned Remotion version). */
  readonly hostVersion?: string;
  /** Optional AI-11 derived-cache-key inputs; enables `derivedCacheKey`. */
  readonly derivedInputs?: CompositionDerivedInputs;
}

/** The full redefined selection result. */
export interface CompositionSelection {
  readonly matched: boolean;
  readonly target: CompositionTarget | null;
  readonly hostId: string;
  readonly hostVersion: string;
  readonly selectionProvenance: CompositionSelectionProvenance | null;
  /** `sha256:<hex>` over the AI-11 key, or `null` when not requested. */
  readonly derivedCacheKey: string | null;
  readonly diagnostics: readonly CompositionSelectionDiagnostic[];
}

/**
 * The structured asset-form signal dimension (node §6.1).
 *
 * Only the dimensions that distinguish the two v1 CORE renderers are modelled:
 * procedural 2D / vector content is a Canvas candidate, while component/HTML
 * content is a Remotion candidate. `3d` is a recognised form with NO v1 CORE
 * rule, so it produces an explicit no-match diagnostic rather than a silent
 * default (node §10).
 */
export const ASSET_FORMS = ["vector", "procedural-2d", "component", "3d"] as const;

/** One member of {@link ASSET_FORMS}. */
export type AssetForm = (typeof ASSET_FORMS)[number];

/**
 * A structured requirement signal (node §6.1).
 *
 * This is deliberately NOT a natural-language brief and NOT a style name: it is
 * a structured value so the rule table can be a pure, deterministic function.
 * `isPreview` is carried because node §6.1 requires it in the signal, but in v1
 * it does not change routing — preview and final share the same pipeline
 * (ARCHITECTURE.md §2.2 AI-06 / AI-09).
 */
export interface RendererRequirement {
  /** Primary asset form signal. */
  readonly assetForm: AssetForm;
  /** True when the shot must be rendered through a React component tree. */
  readonly requiresReactComponent?: boolean;
  /** True when this is an interactive preview request rather than a final render. */
  readonly isPreview?: boolean;
}

/**
 * An explicit renderer declaration from a Capability/Recipe (node §6.3, §9).
 *
 * The field is named `renderer` (matching node §11 AC2) and its value is
 * validated against {@link CORE_RENDERER_IDS}; an out-of-scope declaration is
 * refused with an explicit diagnostic instead of being silently ignored or
 * coerced. This is supplied as an explicit typed input, so no N03 schema is
 * extended or redefined (node §12).
 */
export interface CapabilityRendererOverride {
  /** Declared renderer id, e.g. `"canvas"` or `"remotion"`. */
  readonly renderer: string;
  /** Optional opaque provenance note naming the declaring capability/recipe. */
  readonly source?: string;
}

/**
 * A selection-level diagnostic.
 *
 * Distinct from the N04-04 render-time {@link import("@motion/browser-runtime/diagnostic").DiagnosticEnvelope}:
 * this reports a *selection* fact (no rule match, invalid override, candidate
 * failure), not a render-phase signal. It is the observable hook N09 can use to
 * audit rule coverage later; the >20% trigger logic itself is NOT implemented
 * here (node §10, `07` §5.2).
 */
export interface RendererSelectionDiagnostic {
  readonly severity: "error" | "warning" | "info";
  /** Stable machine-readable code, e.g. `RENDERER_SELECTION_NO_MATCH`. */
  readonly code: string;
  readonly message: string;
}

/** Stable diagnostic codes emitted by this node. */
export const RENDERER_SELECTION_DIAGNOSTIC_CODES = [
  "RENDERER_SELECTION_NO_MATCH",
  "RENDERER_SELECTION_INVALID_OVERRIDE",
  "RENDERER_SELECTION_ADAPTER_UNAVAILABLE",
  "RENDERER_SELECTION_CANDIDATE_FAILED",
  "RENDERER_SELECTION_ALL_CANDIDATES_FAILED",
] as const;

/** One member of {@link RENDERER_SELECTION_DIAGNOSTIC_CODES}. */
export type RendererSelectionDiagnosticCode =
  (typeof RENDERER_SELECTION_DIAGNOSTIC_CODES)[number];

/**
 * Pure rule-table output (node §6.2, §6.6).
 *
 * `matched` is `false` when the rule table has no rule for the requirement (or
 * when an override is out of scope); in that case `preferredRendererId` is
 * `null` and a diagnostic explains why. This is the explicit "no match"
 * observable the node §10 boundary test requires.
 */
export interface RendererPlan {
  readonly matched: boolean;
  readonly preferredRendererId: CoreRendererId | null;
  /** Ordered preferred-first fallback chain; empty when `matched` is `false`. */
  readonly fallbackChain: readonly CoreRendererId[];
  /** True when a valid Capability override won over the rule table default. */
  readonly overrideApplied: boolean;
  readonly diagnostics: readonly RendererSelectionDiagnostic[];
}

/**
 * The result of probing one candidate adapter with a real render attempt.
 *
 * `ok` is `false` when the adapter reported an error diagnostic envelope or the
 * render call threw. `output` carries the successful artifact (content-hash
 * referenced) when `ok` is `true`.
 */
export interface RendererProbeResult {
  readonly ok: boolean;
  readonly output: AdapterOutput | null;
  readonly diagnostics: readonly import("@motion/browser-runtime/diagnostic").DiagnosticEnvelope[];
  /** Short machine-readable reason when `ok` is `false`; `null` otherwise. */
  readonly reason: string | null;
}

/**
 * A probe over a candidate adapter (node §6.4).
 *
 * The default probe ({@link createStillRenderProbe}) calls `adapter.renderStill`
 * and inspects the returned N04-04 diagnostics; tests inject their own probe or
 * their own mock adapter. A probe is what turns selection into
 * preferred+fallback execution: it is only invoked when the caller supplies one.
 */
export type RendererProbe = (adapter: RendererAdapter) => Promise<RendererProbeResult>;

/**
 * Inputs needed to compute the N02-04 derived cache key (node §6.5, AI-11).
 *
 * `renderedInputs` is the frozen N02-04 shape; the renderer id/version are NOT
 * part of this object because they are filled with the *actually selected*
 * renderer (ARCHITECTURE.md §7-4).
 */
export interface RendererDerivedInputs {
  readonly renderedInputs: DerivedRenderedInputs;
  /** Toolchain version string (Node / Chromium / FFmpeg). */
  readonly toolchainVersion: string;
  /** Render parameters: fps / dimensions / frame range / codec / quality. */
  readonly params: Record<string, unknown>;
  /** Seed used by the render. */
  readonly seed: number;
}

/**
 * Options for {@link import("./select.js").selectRenderer}.
 *
 * `adapters` is required because `@motion/core` must not import a concrete
 * renderer package (ARCHITECTURE.md §9): the caller injects the available v1
 * CORE adapters. `capabilityOverride`, `probe` and `derivedInputs` are optional
 * so the pure selection path (AC1/AC2) needs no render and no CAS inputs.
 */
export interface RendererSelectionOptions {
  /** The available adapter instances, keyed internally by their `rendererId`. */
  readonly adapters: readonly RendererAdapter[];
  /** Optional Capability/Recipe override of the rule-table default. */
  readonly capabilityOverride?: CapabilityRendererOverride;
  /** Optional probe enabling preferred+fallback execution (node §6.4). */
  readonly probe?: RendererProbe;
  /** Optional N02-04 derived-cache-key inputs; enables `derivedCacheKey`. */
  readonly derivedInputs?: RendererDerivedInputs;
}

/**
 * Selection provenance (node §9), shaped to be N02-05 environment-edge
 * compatible (AI-12): `selectedRendererId`/`selectedRendererVersion` are the
 * *actually executed* renderer, and `fallbackReason` explains a downgrade.
 */
export interface RendererSelectionProvenance {
  readonly preferredRendererId: CoreRendererId;
  readonly selectedRendererId: CoreRendererId;
  readonly selectedRendererVersion: string;
  readonly fallbackOccurred: boolean;
  readonly fallbackReason: string | null;
  readonly capabilityOverrideApplied: boolean;
  readonly fallbackChain: readonly CoreRendererId[];
  readonly toolchainVersion: string | null;
}

/**
 * The full selection result (node §9).
 *
 * On a match, `rendererId`/`rendererVersion`/`adapter` describe the actually
 * selected renderer (fallback-aware), `selectionProvenance` records why, and
 * `derivedCacheKey` (when `derivedInputs` was supplied) is computed over the
 * ACTUAL renderer (ARCHITECTURE.md §7-4). On a no-match, `matched` is `false`,
 * `rendererId`/`adapter` are `null`, and `diagnostics` carries the explicit
 * reason.
 */
export interface RendererSelection {
  readonly matched: boolean;
  readonly rendererId: CoreRendererId | null;
  readonly rendererVersion: string | null;
  readonly adapter: RendererAdapter | null;
  readonly output: AdapterOutput | null;
  readonly fallbackChain: readonly CoreRendererId[];
  readonly fallbackOccurred: boolean;
  readonly capabilityOverrideApplied: boolean;
  readonly selectionProvenance: RendererSelectionProvenance | null;
  /** `sha256:<hex>` over the N02-04 derived key, or `null` when not requested. */
  readonly derivedCacheKey: string | null;
  readonly diagnostics: readonly RendererSelectionDiagnostic[];
}
