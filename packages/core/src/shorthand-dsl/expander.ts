// M6-01 — pure Shorthand Macro DSL expander.
//
// `expandShotMacro(macro, options)` deterministically compiles the compact,
// model-authored macro into one canonical `ExpandedShotMacro`:
//
//   - curve aliases (`spring.snappy`, `out.expo`, ...) -> canonical params;
//   - parent stagger (`enter: { preset, staggerFrames, durationFrames }`) ->
//     exact per-child start/end frames;
//   - semantic layouts (`split-45-55`, `left-half`, `right-card`, ...) ->
//     exact pixel boxes for 16:9 / 9:16 / 1:1;
//   - `narration` + padding -> exact `durationInFrames`;
//   - `"spring.snappy@word:0"` / `"rise-fade@word:缩短"` -> cue frames with a
//     visual lead (default 2 frames).
//
// ZERO second storage format: the result is a typed canonical payload, and every
// malformed/unknown field fails closed with an exact JSON path. The expander is
// pure — no clock, no RNG, no IO.

import {
  ASPECT_DIMENSIONS,
  ASPECT_RATIOS,
  resolveResponsiveRegion,
  type AspectRatio,
  type PixelBox,
  type SemanticRegion,
} from "../text-layout/responsive-grid.js";
import { SPEECH_LOCALES, type SpeechLocale } from "../text-layout/speech.js";
import {
  WORD_CUE_PREFIX,
  WordTimingError,
  buildWordTimingTrack,
  deriveShotDurationFromNarration,
  resolveWordCueFrame,
  type NarrationTimingInput,
  type WordTiming,
  type WordTimingTrack,
} from "../tts/word-timing.js";
import {
  ENTER_PRESETS,
  LAYOUT_ALIASES,
  LAYOUT_TO_REGION,
  PRESET_DEFAULT_CURVE,
  ShorthandMacroError,
  SINGLE_REGION_ALIASES,
  isPlainObject,
  resolveCurveAlias,
  resolveEnterPreset,
  resolveUsePin,
  type CanonicalCurve,
  type EnterPreset,
  type ExpandShotMacroOptions,
  type ExpandedLayer,
  type ExpandedNarration,
  type ExpandedShotMacro,
  type LayoutAlias,
  type NativeWordTimingMacro,
  type ShotMacro,
  type UsePin,
} from "./contract.js";

const MACRO_KEYS = [
  "aspect",
  "stylePack",
  "durationInFrames",
  "narration",
  "enter",
  "layers",
] as const;
const LAYER_KEYS = ["id", "use", "region", "layout", "enter", "slots"] as const;
const NARRATION_KEYS = [
  "text",
  "locale",
  "paddingFrames",
  "wordTimings",
  "totalDurationMs",
] as const;
const NATIVE_TIMING_KEYS = ["text", "startMs", "endMs"] as const;
const PARENT_ENTER_KEYS = [
  "preset",
  "curve",
  "staggerFrames",
  "durationFrames",
  "delayFrames",
  "at",
] as const;
const LAYER_ENTER_KEYS = ["preset", "curve", "durationFrames", "delayFrames", "at"] as const;

function childPath(path: string, key: string): string {
  return path === "$" ? `$.${key}` : `${path}.${key}`;
}

function closedObject(
  value: unknown,
  path: string,
  allowed: readonly string[],
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new ShorthandMacroError("INVALID_FIELD", path, "must be an object");
  }
  for (const key of Object.keys(value)) {
    if (!(allowed as readonly string[]).includes(key)) {
      throw new ShorthandMacroError(
        "UNKNOWN_KEY",
        childPath(path, key),
        `unknown key ${JSON.stringify(key)}; allowed keys: ${allowed.join(", ")}`,
      );
    }
  }
  return value;
}

function integerField(value: unknown, path: string, minimum: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum) {
    throw new ShorthandMacroError(
      "INVALID_FIELD",
      path,
      `must be an integer >= ${minimum}, got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function optionalInteger(
  record: Record<string, unknown>,
  key: string,
  path: string,
  minimum: number,
  fallback: number,
): number {
  const value = record[key];
  return value === undefined ? fallback : integerField(value, childPath(path, key), minimum);
}

function stringField(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ShorthandMacroError("INVALID_FIELD", path, "must be a non-empty string");
  }
  return value;
}

function validateCueSyntax(cue: string, path: string): void {
  if (!cue.startsWith(WORD_CUE_PREFIX)) {
    throw new ShorthandMacroError(
      "INVALID_WORD_CUE",
      path,
      `word cue must start with ${JSON.stringify(WORD_CUE_PREFIX)}`,
    );
  }
  const payload = cue.slice(WORD_CUE_PREFIX.length);
  if (payload.length === 0 || payload.trim().length === 0 || payload.includes(WORD_CUE_PREFIX)) {
    throw new ShorthandMacroError(
      "INVALID_WORD_CUE",
      path,
      `word cue ${JSON.stringify(cue)} must be ${WORD_CUE_PREFIX}<index|substring>`,
    );
  }
  if (payload.startsWith("-") || /^\d+\.\d+$/u.test(payload)) {
    throw new ShorthandMacroError(
      "INVALID_WORD_CUE",
      path,
      `word cue ${JSON.stringify(cue)} must use a non-negative integer index or a substring`,
    );
  }
}

/* ------------------------------------------------------------ parsed forms */

interface ParsedNarration {
  readonly text: string;
  readonly locale: SpeechLocale;
  readonly paddingFrames: readonly [number, number];
  readonly wordTimings: readonly NativeWordTimingMacro[] | null;
  readonly totalDurationMs: number | null;
}

interface ParsedEnter {
  readonly preset: EnterPreset | null;
  readonly curve: CanonicalCurve;
  readonly durationFrames: number;
  readonly delayFrames: number;
  readonly cue: string | null;
  readonly cuePath: string;
}

interface ParsedParentEnter {
  readonly preset: EnterPreset;
  readonly curve: CanonicalCurve;
  readonly staggerFrames: number;
  readonly delayFrames: number;
  readonly durationFrames: number;
  readonly cue: string | null;
  readonly cuePath: string;
}

interface Placement {
  readonly region: SemanticRegion;
  readonly pane: "left" | "right" | null;
  readonly box: PixelBox;
  readonly fontScale: number;
}

interface ParsedLayer {
  readonly id: string;
  readonly use: UsePin;
  readonly placements: readonly Placement[];
  readonly enter: ParsedEnter | null;
  readonly slots: Readonly<Record<string, unknown>>;
}

/* --------------------------------------------------------------- parsers */

function parseNarration(
  value: unknown,
  path: string,
  options: ExpandShotMacroOptions,
): ParsedNarration {
  const record = closedObject(value, path, NARRATION_KEYS);

  const text = stringField(record.text, childPath(path, "text"));

  let locale: SpeechLocale = options.defaultLocale ?? "zh";
  if (record.locale !== undefined) {
    if (
      typeof record.locale !== "string" ||
      !(SPEECH_LOCALES as readonly string[]).includes(record.locale)
    ) {
      throw new ShorthandMacroError(
        "INVALID_NARRATION",
        childPath(path, "locale"),
        `must be one of ${SPEECH_LOCALES.join(", ")}`,
      );
    }
    locale = record.locale as SpeechLocale;
  }

  let paddingFrames: readonly [number, number] = [0, 0];
  if (record.paddingFrames !== undefined) {
    const value = record.paddingFrames;
    if (!Array.isArray(value) || value.length !== 2) {
      throw new ShorthandMacroError(
        "INVALID_NARRATION",
        childPath(path, "paddingFrames"),
        "must be [lead, tail] frames",
      );
    }
    paddingFrames = [
      integerField(value[0], `${childPath(path, "paddingFrames")}[0]`, 0),
      integerField(value[1], `${childPath(path, "paddingFrames")}[1]`, 0),
    ];
  }

  let totalDurationMs: number | null = null;
  if (record.totalDurationMs !== undefined) {
    const value = record.totalDurationMs;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new ShorthandMacroError(
        "INVALID_NARRATION",
        childPath(path, "totalDurationMs"),
        "must be a finite number >= 0",
      );
    }
    totalDurationMs = value;
  }

  let wordTimings: readonly NativeWordTimingMacro[] | null = null;
  if (record.wordTimings !== undefined) {
    if (!Array.isArray(record.wordTimings)) {
      throw new ShorthandMacroError(
        "INVALID_NARRATION",
        childPath(path, "wordTimings"),
        "must be an array",
      );
    }
    const parsed: NativeWordTimingMacro[] = [];
    let previousEnd = 0;
    for (const [index, entry] of record.wordTimings.entries()) {
      const entryPath = `${childPath(path, "wordTimings")}[${index}]`;
      const timing = closedObject(entry, entryPath, NATIVE_TIMING_KEYS);
      const timingText = stringField(timing.text, childPath(entryPath, "text"));
      const startMs = timing.startMs;
      const endMs = timing.endMs;
      if (
        typeof startMs !== "number" ||
        typeof endMs !== "number" ||
        !Number.isFinite(startMs) ||
        !Number.isFinite(endMs) ||
        startMs < 0 ||
        endMs < startMs
      ) {
        throw new ShorthandMacroError(
          "INVALID_NARRATION",
          entryPath,
          "word timing must satisfy 0 <= startMs <= endMs",
        );
      }
      if (startMs + 1e-6 < previousEnd) {
        throw new ShorthandMacroError(
          "INVALID_NARRATION",
          entryPath,
          "word timings must be ordered and non-overlapping",
        );
      }
      previousEnd = endMs;
      parsed.push({ text: timingText, startMs, endMs });
    }
    if (totalDurationMs !== null && previousEnd > totalDurationMs + 1e-6) {
      throw new ShorthandMacroError(
        "INVALID_NARRATION",
        childPath(path, "wordTimings"),
        "the last word ends after totalDurationMs",
      );
    }
    wordTimings = parsed;
  }

  return { text, locale, paddingFrames, wordTimings, totalDurationMs };
}

function parseTrigger(value: string, path: string): ParsedEnter {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ShorthandMacroError(
      "INVALID_FIELD",
      path,
      "enter trigger must be a non-empty string",
    );
  }

  const markerAt = value.indexOf(WORD_CUE_PREFIX);
  const prefix = markerAt === -1 ? value : value.slice(0, markerAt);
  const cue = markerAt === -1 ? null : value.slice(markerAt);
  if (cue !== null) validateCueSyntax(cue, path);
  if (prefix.length === 0) {
    throw new ShorthandMacroError(
      "INVALID_WORD_CUE",
      path,
      "a cue trigger needs a curve alias or preset before @word:",
    );
  }
  if (prefix.includes("@")) {
    throw new ShorthandMacroError(
      "INVALID_WORD_CUE",
      path,
      `malformed trigger ${JSON.stringify(value)}`,
    );
  }

  if ((ENTER_PRESETS as readonly string[]).includes(prefix)) {
    const preset = resolveEnterPreset(prefix, path);
    return {
      preset,
      curve: resolveCurveAlias(PRESET_DEFAULT_CURVE[preset], path),
      durationFrames: 12,
      delayFrames: 0,
      cue,
      cuePath: path,
    };
  }
  const curve = resolveCurveAlias(prefix, path);
  return {
    preset: null,
    curve,
    durationFrames: 12,
    delayFrames: 0,
    cue,
    cuePath: path,
  };
}

function parseLayerEnter(
  value: unknown,
  path: string,
  options: ExpandShotMacroOptions,
): ParsedEnter {
  const defaultDuration = options.defaultEnterDurationFrames ?? 12;
  if (typeof value === "string") {
    const parsed = parseTrigger(value, path);
    return { ...parsed, durationFrames: defaultDuration };
  }

  const record = closedObject(value, path, LAYER_ENTER_KEYS);
  const hasPreset = record.preset !== undefined;
  const hasCurve = record.curve !== undefined;
  if (!hasPreset && !hasCurve) {
    throw new ShorthandMacroError(
      "INVALID_FIELD",
      path,
      "layer enter must name a preset or a curve",
    );
  }

  const preset = hasPreset
    ? resolveEnterPreset(record.preset as string, childPath(path, "preset"))
    : null;
  const curve = hasCurve
    ? resolveCurveAlias(record.curve as string, childPath(path, "curve"))
    : preset !== null
      ? resolveCurveAlias(PRESET_DEFAULT_CURVE[preset], childPath(path, "curve"))
      : resolveCurveAlias(options.defaultCurve ?? "out.expo");

  let cue: string | null = null;
  if (record.at !== undefined) {
    cue = stringField(record.at, childPath(path, "at"));
    validateCueSyntax(cue, childPath(path, "at"));
  }

  return {
    preset,
    curve,
    durationFrames: optionalInteger(record, "durationFrames", path, 1, defaultDuration),
    delayFrames: optionalInteger(record, "delayFrames", path, 0, 0),
    cue,
    cuePath: childPath(path, "at"),
  };
}

function parseParentEnter(
  value: unknown,
  path: string,
  options: ExpandShotMacroOptions,
): ParsedParentEnter {
  const record = closedObject(value, path, PARENT_ENTER_KEYS);
  const preset = resolveEnterPreset(record.preset as string, childPath(path, "preset"));
  const curve =
    record.curve !== undefined
      ? resolveCurveAlias(record.curve as string, childPath(path, "curve"))
      : resolveCurveAlias(PRESET_DEFAULT_CURVE[preset]);

  let cue: string | null = null;
  if (record.at !== undefined) {
    cue = stringField(record.at, childPath(path, "at"));
    validateCueSyntax(cue, childPath(path, "at"));
  }

  return {
    preset,
    curve,
    staggerFrames: optionalInteger(record, "staggerFrames", path, 0, 0),
    delayFrames: optionalInteger(record, "delayFrames", path, 0, 0),
    durationFrames: optionalInteger(
      record,
      "durationFrames",
      path,
      1,
      options.defaultEnterDurationFrames ?? 12,
    ),
    cue,
    cuePath: childPath(path, "at"),
  };
}

function parsePlacements(
  layer: Record<string, unknown>,
  path: string,
  aspect: AspectRatio,
): readonly Placement[] {
  const hasRegion = layer.region !== undefined;
  const hasLayout = layer.layout !== undefined;
  if (hasRegion && hasLayout) {
    throw new ShorthandMacroError(
      "INVALID_LAYER",
      path,
      "a layer may specify `region` or `layout`, not both",
    );
  }

  let alias: LayoutAlias = "full-stage";
  if (hasRegion) {
    if (
      typeof layer.region !== "string" ||
      !(SINGLE_REGION_ALIASES as readonly string[]).includes(layer.region)
    ) {
      throw new ShorthandMacroError(
        "INVALID_LAYOUT",
        childPath(path, "region"),
        `region must be one of ${SINGLE_REGION_ALIASES.join(", ")}`,
      );
    }
    alias = layer.region as LayoutAlias;
  } else if (hasLayout) {
    if (
      typeof layer.layout !== "string" ||
      !(LAYOUT_ALIASES as readonly string[]).includes(layer.layout)
    ) {
      throw new ShorthandMacroError(
        "INVALID_LAYOUT",
        childPath(path, "layout"),
        `layout must be one of ${LAYOUT_ALIASES.join(", ")}`,
      );
    }
    alias = layer.layout as LayoutAlias;
  }

  const region = LAYOUT_TO_REGION[alias];
  const resolved = resolveResponsiveRegion(region, aspect);
  const isSplit = alias === "split-45-55";

  return resolved.boxes.map((entry, index) => ({
    region: resolved.region,
    pane: isSplit ? (index === 0 ? "left" : "right") : null,
    box: entry.box,
    fontScale: entry.fontScale,
  }));
}

function parseLayer(
  value: unknown,
  index: number,
  aspect: AspectRatio,
  options: ExpandShotMacroOptions,
): ParsedLayer {
  const path = `$.layers[${index}]`;
  const record = closedObject(value, path, LAYER_KEYS);
  const id = stringField(record.id, childPath(path, "id"));
  const use = resolveUsePin(record.use as string, childPath(path, "use"));

  let slots: Readonly<Record<string, unknown>> = {};
  if (record.slots !== undefined) {
    if (!isPlainObject(record.slots)) {
      throw new ShorthandMacroError("INVALID_LAYER", childPath(path, "slots"), "must be an object");
    }
    slots = record.slots;
  }

  const enter =
    record.enter === undefined
      ? null
      : parseLayerEnter(record.enter, childPath(path, "enter"), options);

  return {
    id,
    use,
    placements: parsePlacements(record, path, aspect),
    enter,
    slots,
  };
}

/* ------------------------------------------------------------- resolution */

function resolveCueFrame(
  cue: string,
  path: string,
  track: WordTimingTrack | null,
  leadFrames: number,
): number {
  if (track === null) {
    throw new ShorthandMacroError(
      "MISSING_NARRATION",
      path,
      "a @word: cue requires a narration block to resolve against",
    );
  }
  try {
    return resolveWordCueFrame(track, cue, leadFrames);
  } catch (error) {
    if (error instanceof WordTimingError) {
      throw new ShorthandMacroError("INVALID_WORD_CUE", path, error.message);
    }
    throw error;
  }
}

function clampWindow(
  startFrame: number,
  durationFrames: number,
  shotDurationFrames: number,
): { readonly startFrame: number; readonly endFrame: number } {
  const start = Math.max(0, Math.min(Math.trunc(startFrame), shotDurationFrames));
  const end = Math.max(start, Math.min(start + durationFrames, shotDurationFrames));
  return { startFrame: start, endFrame: end };
}

/* ---------------------------------------------------------------- expander */

/**
 * Expand a compact {@link ShotMacro} into the canonical {@link ExpandedShotMacro}.
 *
 * @throws ShorthandMacroError with a stable code and JSON path on any malformed
 *   or unknown field (closed-schema, fail-closed).
 */
export function expandShotMacro(
  macro: ShotMacro,
  options: ExpandShotMacroOptions = {},
): ExpandedShotMacro {
  const raw = closedObject(macro as unknown, "$", MACRO_KEYS);

  const fps = options.fps ?? 30;
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new ShorthandMacroError(
      "INVALID_FIELD",
      "options.fps",
      "fps must be a finite number > 0",
    );
  }
  const leadFrames = options.leadFrames ?? 2;
  if (!Number.isInteger(leadFrames) || leadFrames < 0) {
    throw new ShorthandMacroError(
      "INVALID_FIELD",
      "options.leadFrames",
      "leadFrames must be an integer >= 0",
    );
  }
  if (options.defaultCurve !== undefined)
    resolveCurveAlias(options.defaultCurve, "options.defaultCurve");
  if (options.defaultDurationFrames !== undefined) {
    integerField(options.defaultDurationFrames, "options.defaultDurationFrames", 1);
  }
  if (options.defaultEnterDurationFrames !== undefined) {
    integerField(options.defaultEnterDurationFrames, "options.defaultEnterDurationFrames", 1);
  }

  let aspect: AspectRatio = options.defaultAspect ?? "16:9";
  if (raw.aspect !== undefined) {
    if (
      typeof raw.aspect !== "string" ||
      !(ASPECT_RATIOS as readonly string[]).includes(raw.aspect)
    ) {
      throw new ShorthandMacroError(
        "INVALID_ASPECT",
        "$.aspect",
        `must be one of ${ASPECT_RATIOS.join(", ")}`,
      );
    }
    aspect = raw.aspect as AspectRatio;
  }

  let width = ASPECT_DIMENSIONS[aspect].width;
  let height = ASPECT_DIMENSIONS[aspect].height;
  if (options.width !== undefined || options.height !== undefined) {
    if (options.width === undefined || options.height === undefined) {
      throw new ShorthandMacroError(
        "INVALID_FIELD",
        "options",
        "width and height must be provided together",
      );
    }
    width = integerField(options.width, "options.width", 1);
    height = integerField(options.height, "options.height", 1);
  }

  let stylePack: string | null = options.stylePack ?? null;
  if (raw.stylePack !== undefined) {
    stylePack = stringField(raw.stylePack, "$.stylePack");
  }

  let explicitDuration: number | null = null;
  if (raw.durationInFrames !== undefined) {
    explicitDuration = integerField(raw.durationInFrames, "$.durationInFrames", 1);
  }

  const narration =
    raw.narration === undefined ? null : parseNarration(raw.narration, "$.narration", options);

  let parent: ParsedParentEnter | null = null;
  if (raw.enter !== undefined) {
    parent = parseParentEnter(raw.enter, "$.enter", options);
  }

  if (!Array.isArray(raw.layers) || raw.layers.length === 0) {
    throw new ShorthandMacroError(
      "INVALID_LAYER",
      "$.layers",
      "must be a non-empty array of layers",
    );
  }
  const layers: ParsedLayer[] = [];
  const seenIds = new Set<string>();
  for (const [index, entry] of raw.layers.entries()) {
    const layer = parseLayer(entry, index, aspect, options);
    if (seenIds.has(layer.id)) {
      throw new ShorthandMacroError(
        "DUPLICATE_LAYER_ID",
        `$.layers[${index}].id`,
        `duplicate layer id ${JSON.stringify(layer.id)}`,
      );
    }
    seenIds.add(layer.id);
    layers.push(layer);
  }

  let track: WordTimingTrack | null = null;
  let speechDurationFrames = 0;
  let requiredDurationFrames: number;
  if (narration !== null) {
    const timingInput: NarrationTimingInput = {
      text: narration.text,
      locale: narration.locale,
      ...(narration.totalDurationMs !== null ? { totalDurationMs: narration.totalDurationMs } : {}),
      ...(narration.wordTimings !== null ? { wordTimings: narration.wordTimings } : {}),
    };
    try {
      track = buildWordTimingTrack({
        text: narration.text,
        locale: narration.locale,
        fps,
        ...(narration.totalDurationMs !== null
          ? { totalDurationMs: narration.totalDurationMs }
          : {}),
        ...(narration.wordTimings !== null ? { nativeTimings: narration.wordTimings } : {}),
      });
      speechDurationFrames = deriveShotDurationFromNarration(timingInput, [0, 0], fps);
      requiredDurationFrames = deriveShotDurationFromNarration(
        timingInput,
        narration.paddingFrames,
        fps,
      );
    } catch (error) {
      if (error instanceof WordTimingError) {
        throw new ShorthandMacroError("INVALID_NARRATION", "$.narration", error.message);
      }
      throw error;
    }
  } else {
    requiredDurationFrames = options.defaultDurationFrames ?? 90;
    integerField(requiredDurationFrames, "options.defaultDurationFrames", 1);
  }

  let durationInFrames: number;
  if (explicitDuration !== null) {
    if (narration !== null && explicitDuration < requiredDurationFrames) {
      throw new ShorthandMacroError(
        "NARRATION_EXCEEDS_WINDOW",
        "$.durationInFrames",
        `durationInFrames ${explicitDuration} is shorter than the narration + padding ` +
          `(${requiredDurationFrames}); raise durationInFrames or shorten the narration`,
      );
    }
    durationInFrames = explicitDuration;
  } else if (narration !== null) {
    durationInFrames = requiredDurationFrames;
  } else {
    durationInFrames = requiredDurationFrames;
  }

  let parentStart = 0;
  if (parent !== null) {
    const cueFrame =
      parent.cue !== null ? resolveCueFrame(parent.cue, parent.cuePath, track, leadFrames) : 0;
    parentStart = parent.delayFrames + cueFrame;
  }

  const defaultCurve = resolveCurveAlias(options.defaultCurve ?? "out.expo");
  const expandedLayers: ExpandedLayer[] = [];
  const expandedIds = new Set<string>();

  for (const [layerIndex, layer] of layers.entries()) {
    let startFrame: number;
    let endFrame: number;
    let curve: CanonicalCurve;
    let preset: EnterPreset | null;

    if (layer.enter !== null) {
      const cueFrame =
        layer.enter.cue !== null
          ? resolveCueFrame(layer.enter.cue, layer.enter.cuePath, track, leadFrames)
          : 0;
      const window = clampWindow(
        layer.enter.delayFrames + cueFrame,
        layer.enter.durationFrames,
        durationInFrames,
      );
      startFrame = window.startFrame;
      endFrame = window.endFrame;
      curve = layer.enter.curve;
      preset = layer.enter.preset;
    } else if (parent !== null) {
      const window = clampWindow(
        parentStart + layerIndex * parent.staggerFrames,
        parent.durationFrames,
        durationInFrames,
      );
      startFrame = window.startFrame;
      endFrame = window.endFrame;
      curve = parent.curve;
      preset = parent.preset;
    } else {
      startFrame = 0;
      endFrame = durationInFrames;
      curve = defaultCurve;
      preset = null;
    }

    for (const [placementIndex, placement] of layer.placements.entries()) {
      const id =
        placement.pane === null
          ? layer.id
          : `${layer.id}-${placementIndex === 0 ? "left" : "right"}`;
      if (expandedIds.has(id)) {
        throw new ShorthandMacroError(
          "DUPLICATE_LAYER_ID",
          "$.layers",
          `expanded layer id ${JSON.stringify(id)} collides with another layer`,
        );
      }
      expandedIds.add(id);
      expandedLayers.push({
        id,
        use: layer.use,
        region: placement.region,
        pane: placement.pane,
        box: placement.box,
        fontScale: placement.fontScale,
        startFrame,
        endFrame,
        curve,
        preset,
        slots: layer.slots,
      });
    }
  }

  let expandedNarration: ExpandedNarration | null = null;
  if (narration !== null && track !== null) {
    const words: readonly WordTiming[] = track.words;
    expandedNarration = {
      text: narration.text,
      locale: narration.locale,
      durationInFrames: speechDurationFrames,
      paddingFrames: narration.paddingFrames,
      source: track.source,
      wordCount: words.length,
      wordTimings: words,
    };
  }

  return {
    durationInFrames,
    width,
    height,
    aspect,
    fps,
    stylePack,
    narration: expandedNarration,
    layers: expandedLayers,
  };
}
