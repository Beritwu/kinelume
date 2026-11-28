// M6-01 — Shorthand Macro DSL contract.
//
// A compact, model-authored macro (saving 65–80% output tokens) that compiles to
// the canonical shot payload. `contract.ts` owns the closed types, the alias
// tables and the deterministic resolvers; `expander.ts` owns the pure compiler.
//
// The macro schema is CLOSED at every object level: unknown keys fail closed with
// an exact JSON path, so a misspelled field can never be silently ignored.

import type { AspectRatio, PixelBox, SemanticRegion } from "../text-layout/responsive-grid.js";
import type { SpeechLocale } from "../text-layout/speech.js";
import type { WordTiming, WordTimingSource } from "../tts/word-timing.js";

/** The aspect vocabulary (reuses the responsive-grid contract). */
export type ShorthandAspect = AspectRatio;

/** Curve aliases understood by the expander. */
export const CURVE_ALIASES = [
  "spring.snappy",
  "spring.smooth",
  "out.expo",
  "in-out.cubic",
] as const;
export type CurveAlias = (typeof CURVE_ALIASES)[number];

/** Canonical spring parameters. */
export interface SpringCurveSpec {
  readonly kind: "spring";
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

/** Canonical cubic-bezier parameters. */
export interface BezierCurveSpec {
  readonly kind: "bezier";
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

/** The canonical curve payload every expanded layer carries. */
export type CanonicalCurve = SpringCurveSpec | BezierCurveSpec;

/** Alias -> canonical curve table (pure data). */
export const CURVE_ALIAS_TABLE: Readonly<Record<CurveAlias, CanonicalCurve>> = Object.freeze({
  "spring.snappy": Object.freeze({ kind: "spring", stiffness: 320, damping: 24, mass: 1 }),
  "spring.smooth": Object.freeze({ kind: "spring", stiffness: 160, damping: 26, mass: 1 }),
  "out.expo": Object.freeze({ kind: "bezier", x1: 0.16, y1: 1, x2: 0.3, y2: 1 }),
  "in-out.cubic": Object.freeze({ kind: "bezier", x1: 0.65, y1: 0, x2: 0.35, y2: 1 }),
});

/** Enter presets understood by the expander. */
export const ENTER_PRESETS = ["rise-fade", "pop-scale", "slide-left"] as const;
export type EnterPreset = (typeof ENTER_PRESETS)[number];

/** The curve a preset uses when none is named. */
export const PRESET_DEFAULT_CURVE: Readonly<Record<EnterPreset, CurveAlias>> = Object.freeze({
  "rise-fade": "out.expo",
  "pop-scale": "spring.snappy",
  "slide-left": "out.expo",
});

/** Semantic layout aliases accepted by a macro. */
export const LAYOUT_ALIASES = [
  "full-stage",
  "left-half",
  "right-half",
  "left-45",
  "right-55",
  "top-header",
  "bottom-footer",
  "center-stage",
  "split-45-55",
  "right-card",
] as const;
export type LayoutAlias = (typeof LAYOUT_ALIASES)[number];

/** Region aliases that resolve to exactly one pane (`split-45-55` excluded). */
export const SINGLE_REGION_ALIASES = [
  "full-stage",
  "left-half",
  "right-half",
  "left-45",
  "right-55",
  "top-header",
  "bottom-footer",
  "center-stage",
  "right-card",
] as const;
export type SingleRegionAlias = (typeof SINGLE_REGION_ALIASES)[number];

/** Alias -> semantic region (adds the `right-card` shorthand). */
export const LAYOUT_TO_REGION: Readonly<Record<LayoutAlias, SemanticRegion>> = Object.freeze({
  "full-stage": "full-stage",
  "left-half": "left-half",
  "right-half": "right-half",
  "left-45": "left-45",
  "right-55": "right-55",
  "top-header": "top-header",
  "bottom-footer": "bottom-footer",
  "center-stage": "center-stage",
  "split-45-55": "split-45-55",
  "right-card": "right-half",
});

/** Resolved `use` pin: either a capability or a library item. */
export type UsePin =
  | { readonly kind: "capability"; readonly capabilityId: string }
  | { readonly kind: "library-item"; readonly itemId: string };

const CAPABILITY_ID_PATTERN =
  /^(?:vcg|content|motion|transition|scene)\.[a-z0-9]+(?:[.-][a-z0-9]+)*$/iu;

/** Fail-closed macro error codes. */
export type ShorthandMacroErrorCode =
  | "UNKNOWN_KEY"
  | "INVALID_FIELD"
  | "INVALID_ASPECT"
  | "INVALID_CURVE"
  | "INVALID_PRESET"
  | "INVALID_LAYOUT"
  | "INVALID_WORD_CUE"
  | "INVALID_USE"
  | "INVALID_LAYER"
  | "INVALID_NARRATION"
  | "INVALID_DURATION"
  | "DUPLICATE_LAYER_ID"
  | "MISSING_NARRATION"
  | "NARRATION_EXCEEDS_WINDOW";

/** Fail-closed shorthand macro error with a stable code and JSON path. */
export class ShorthandMacroError extends Error {
  readonly code: ShorthandMacroErrorCode;
  readonly path: string;

  constructor(code: ShorthandMacroErrorCode, path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "ShorthandMacroError";
    this.code = code;
    this.path = path;
  }
}

/** True for a plain JSON-ish object (never an array or null). */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Resolve a curve alias, failing closed for an unknown alias. */
export function resolveCurveAlias(alias: string, path = "curve"): CanonicalCurve {
  if (!(CURVE_ALIASES as readonly string[]).includes(alias)) {
    throw new ShorthandMacroError(
      "INVALID_CURVE",
      path,
      `unknown curve alias ${JSON.stringify(alias)}; expected one of ${CURVE_ALIASES.join(", ")}`,
    );
  }
  return CURVE_ALIAS_TABLE[alias as CurveAlias];
}

/** Resolve a preset, failing closed for an unknown preset. */
export function resolveEnterPreset(preset: string, path = "enter.preset"): EnterPreset {
  if (!(ENTER_PRESETS as readonly string[]).includes(preset)) {
    throw new ShorthandMacroError(
      "INVALID_PRESET",
      path,
      `unknown enter preset ${JSON.stringify(preset)}; expected one of ${ENTER_PRESETS.join(", ")}`,
    );
  }
  return preset as EnterPreset;
}

/** Resolve a layout alias to its semantic region, failing closed if unknown. */
export function resolveLayoutAlias(alias: string, path = "layout"): SemanticRegion {
  if (!(LAYOUT_ALIASES as readonly string[]).includes(alias)) {
    throw new ShorthandMacroError(
      "INVALID_LAYOUT",
      path,
      `unknown layout alias ${JSON.stringify(alias)}; expected one of ${LAYOUT_ALIASES.join(", ")}`,
    );
  }
  return LAYOUT_TO_REGION[alias as LayoutAlias];
}

/**
 * Resolve a compact `use` value to a canonical pin.
 *
 * Accepted forms: `capability:<id>`, `library:<itemId>`, or a bare canonical
 * capability id (`content.text`, `vcg.character.rig`, ...). Anything else fails
 * closed — the expander never invents a capability.
 */
export function resolveUsePin(use: string, path = "use"): UsePin {
  if (typeof use !== "string" || use.trim().length === 0) {
    throw new ShorthandMacroError("INVALID_USE", path, "`use` must be a non-empty string");
  }
  if (use.startsWith("library:")) {
    const itemId = use.slice("library:".length);
    if (itemId.length === 0 || /\s/u.test(itemId)) {
      throw new ShorthandMacroError(
        "INVALID_USE",
        path,
        `library use ${JSON.stringify(use)} must be \`library:<itemId>\` with no whitespace`,
      );
    }
    return { kind: "library-item", itemId };
  }
  if (use.startsWith("capability:")) {
    const capabilityId = use.slice("capability:".length);
    if (!CAPABILITY_ID_PATTERN.test(capabilityId)) {
      throw new ShorthandMacroError(
        "INVALID_USE",
        path,
        `capability use ${JSON.stringify(use)} must name a canonical capability id`,
      );
    }
    return { kind: "capability", capabilityId };
  }
  if (!CAPABILITY_ID_PATTERN.test(use)) {
    throw new ShorthandMacroError(
      "INVALID_USE",
      path,
      `use ${JSON.stringify(use)} is not a canonical capability id or \`library:<itemId>\``,
    );
  }
  return { kind: "capability", capabilityId: use };
}

/* ------------------------------------------------------------------- macros */

/** Native word timing supplied inside a narration macro. */
export interface NativeWordTimingMacro {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
}

/** Narration authoring block. */
export interface NarrationMacro {
  readonly text: string;
  readonly locale?: SpeechLocale;
  /** `[lead, tail]` visual padding in frames. */
  readonly paddingFrames?: readonly [number, number];
  /** Real engine timestamps; enables `tts-native` cue resolution. */
  readonly wordTimings?: readonly NativeWordTimingMacro[];
  /** Overrides the locale estimate when the narration duration is known. */
  readonly totalDurationMs?: number;
}

/** Parent stagger macro: one preset spread across every child layer. */
export interface ParentEnterMacro {
  readonly preset: EnterPreset;
  readonly curve?: CurveAlias;
  readonly staggerFrames?: number;
  readonly durationFrames?: number;
  readonly delayFrames?: number;
  /** Optional `@word:` cue anchoring the group's first child. */
  readonly at?: string;
}

/** Per-layer enter override (object form). */
export interface LayerEnterMacro {
  readonly preset?: EnterPreset;
  readonly curve?: CurveAlias;
  readonly durationFrames?: number;
  readonly delayFrames?: number;
  /** Optional `@word:` cue anchoring the layer. */
  readonly at?: string;
}

/** One authored layer. */
export interface ShotMacroLayer {
  readonly id: string;
  readonly use: string;
  /** A single semantic region alias (one pane). */
  readonly region?: SingleRegionAlias;
  /** A layout alias; `split-45-55` expands into two panes. */
  readonly layout?: LayoutAlias;
  /** A trigger string (`spring.snappy`, `rise-fade@word:0`) or an object. */
  readonly enter?: string | LayerEnterMacro;
  readonly slots?: Readonly<Record<string, unknown>>;
}

/** The compact macro a model authors. */
export interface ShotMacro {
  readonly aspect?: ShorthandAspect;
  readonly stylePack?: string;
  readonly durationInFrames?: number;
  readonly narration?: NarrationMacro;
  readonly enter?: ParentEnterMacro;
  readonly layers: readonly ShotMacroLayer[];
}

/* ----------------------------------------------------------------- expanded */

/** The narration facts retained on the expanded payload. */
export interface ExpandedNarration {
  readonly text: string;
  readonly locale: SpeechLocale;
  /** Speech-only duration (before visual padding). */
  readonly durationInFrames: number;
  readonly paddingFrames: readonly [number, number];
  readonly source: WordTimingSource;
  readonly wordCount: number;
  readonly wordTimings: readonly WordTiming[];
}

/** One fully resolved layer (a split produces two of these). */
export interface ExpandedLayer {
  readonly id: string;
  readonly use: UsePin;
  readonly region: SemanticRegion;
  readonly pane: "left" | "right" | null;
  readonly box: PixelBox;
  readonly fontScale: number;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly curve: CanonicalCurve;
  readonly preset: EnterPreset | null;
  readonly slots: Readonly<Record<string, unknown>>;
}

/** The canonical shot payload produced by {@link import("./expander.js").expandShotMacro}. */
export interface ExpandedShotMacro {
  readonly durationInFrames: number;
  readonly width: number;
  readonly height: number;
  readonly aspect: ShorthandAspect;
  readonly fps: number;
  readonly stylePack: string | null;
  readonly narration: ExpandedNarration | null;
  readonly layers: readonly ExpandedLayer[];
}

/** Options for {@link import("./expander.js").expandShotMacro}. */
export interface ExpandShotMacroOptions {
  /** Timeline fps; defaults to 30. */
  readonly fps?: number;
  /** Explicit frame width; must be paired with `height`. */
  readonly width?: number;
  /** Explicit frame height; must be paired with `width`. */
  readonly height?: number;
  readonly defaultAspect?: ShorthandAspect;
  readonly defaultLocale?: SpeechLocale;
  readonly defaultCurve?: CurveAlias;
  readonly defaultDurationFrames?: number;
  readonly defaultEnterDurationFrames?: number;
  /** Visual lead for `@word:` cues; defaults to 2 frames. */
  readonly leadFrames?: number;
  /** Fallback style pack when the macro names none. */
  readonly stylePack?: string;
}
