// N08-03-ups-state-model — the U/S/P action vocabulary.
//
// Every action a UI can originate is named once here and carries the semantic
// traits the `16-ui-project-state-boundary.md` §1.2 decision rules operate on.
// The traits are DERIVED from the frozen §1.3 逐动作判定表 (the ground-truth
// table); `classify.ts` is the executable form of §1.2/§5.2 over them.
//
// This module is pure data/types: no state, no I/O, no renderer name.

/** The five channels an action can be routed to (`16` §1.2 / §5.2). */
export const ACTION_LAYERS = ["U", "S", "P", "M", "H"] as const;

/** One member of {@link ACTION_LAYERS}. */
export type ActionLayer = (typeof ACTION_LAYERS)[number];

/**
 * The closed set of UI actions this model classifies. One entry per distinct
 * row/behavior of `16-ui-project-state-boundary.md` §1.3; the value-name is the
 * identity used by both the classification and the runtime router.
 */
export const ACTION_KINDS = [
  // U layer — local, discardable (R-U1).
  "play",
  "pause",
  "loop",
  "seek",
  "frame-readout",
  "step-frame",
  "select-shot",
  "toggle-panel",
  "change-layout",
  "zoom",
  "scroll",
  "hover",
  // H channel — display mode / theme go through the Host UI channel (R-U3).
  "request-display-mode",
  // S layer — transient optimistic overlay (R-S1/R-S2), committed by an apply.
  "slider-drag",
  // P layer — must go through a Core Command (R-P1/R-P2).
  "slider-apply",
  "shot-reorder",
  "shot-add",
  "shot-remove",
  "shot-rename",
  "asset-mount",
  "asset-replace",
  "asset-remove",
  "render-export-trigger",
  "undo",
  "redo",
  // M channel — conversational, neither U nor P (R-M1).
  "repair-feedback",
  "sync-model-context",
  // U layer — read-only projections driven by structuredContent (R7).
  "show-errors",
  "show-render-progress",
] as const;

/** One member of {@link ACTION_KINDS}. */
export type ActionKind = (typeof ACTION_KINDS)[number];

/**
 * The `16` §1.2/§1.3 semantic traits. Each flag is exactly one of the questions
 * the decision rules ask, so `classify.ts` can evaluate §1.2 verbatim instead of
 * hard-coding a per-kind answer.
 */
export interface ActionTraits {
  /** R1 — does this action change the render input closure? */
  readonly changesRenderInputClosure: boolean;
  /** R2 — must the change be persisted / versioned / model-visible? */
  readonly requiresPersistence: boolean;
  /** R3 — is this a high-frequency gesture (drag/slider/scrub, many per second)? */
  readonly highFrequency: boolean;
  /** R4 — does the commit need reference-integrity/constraint/safety checks? */
  readonly needsValidation: boolean;
  /** R5 — does it only affect "how you look at it" (panel/zoom/scroll/hover)? */
  readonly displayOnly: boolean;
  /** R5 (host variant) — display mode / pip / theme, via the Host UI channel. */
  readonly displayModeRequest: boolean;
  /** R6 — is it meant to make the model talk/look (repair, model-context sync)? */
  readonly conversational: boolean;
  /** R7 — is the result a large structure projected through structuredContent? */
  readonly largePayload: boolean;
}

/** A trait record where every field defaults to `false`. */
function traits(overrides: Partial<ActionTraits>): ActionTraits {
  return {
    changesRenderInputClosure: false,
    requiresPersistence: false,
    highFrequency: false,
    needsValidation: false,
    displayOnly: false,
    displayModeRequest: false,
    conversational: false,
    largePayload: false,
    ...overrides,
  };
}

/**
 * The trait catalog, one entry per {@link ActionKind}. Values are transcribed
 * from `16-ui-project-state-boundary.md` §1.3; any change here must be traceable
 * to a frozen row or a new ACR.
 */
export const ACTION_CATALOG: Readonly<Record<ActionKind, ActionTraits>> = {
  // §1.3 rows 1–3 — playback / scrub / frame stepping (R1: closure unchanged).
  play: traits({}),
  pause: traits({}),
  loop: traits({}),
  seek: traits({ highFrequency: true }),
  "frame-readout": traits({ largePayload: true }),
  "step-frame": traits({}),
  // §1.3 row 4 — selecting a shot is presentation only.
  "select-shot": traits({}),
  // §1.3 row 5 — panel/layout/zoom/scroll/hover.
  "toggle-panel": traits({ displayOnly: true }),
  "change-layout": traits({ displayOnly: true }),
  zoom: traits({ displayOnly: true }),
  scroll: traits({ displayOnly: true }),
  hover: traits({ displayOnly: true }),
  // §1.3 row 6 — display mode / pip / theme -> Host UI channel.
  "request-display-mode": traits({ displayModeRequest: true }),
  // §1.3 row 7 — dragging a parameter slider (not yet applied) -> S overlay.
  "slider-drag": traits({ changesRenderInputClosure: true, highFrequency: true }),
  // §1.3 row 8 — releasing / applying the slider -> one Core Command.
  "slider-apply": traits({
    changesRenderInputClosure: true,
    requiresPersistence: true,
    needsValidation: true,
  }),
  // §1.3 rows 9–11 — shot/asset/render mutations.
  "shot-reorder": traits({
    changesRenderInputClosure: true,
    requiresPersistence: true,
    needsValidation: true,
  }),
  "shot-add": traits({
    changesRenderInputClosure: true,
    requiresPersistence: true,
    needsValidation: true,
  }),
  "shot-remove": traits({
    changesRenderInputClosure: true,
    requiresPersistence: true,
    needsValidation: true,
  }),
  "shot-rename": traits({
    changesRenderInputClosure: true,
    requiresPersistence: true,
    needsValidation: true,
  }),
  "asset-mount": traits({
    changesRenderInputClosure: true,
    requiresPersistence: true,
    needsValidation: true,
  }),
  "asset-replace": traits({
    changesRenderInputClosure: true,
    requiresPersistence: true,
    needsValidation: true,
  }),
  "asset-remove": traits({
    changesRenderInputClosure: true,
    requiresPersistence: true,
    needsValidation: true,
  }),
  "render-export-trigger": traits({
    changesRenderInputClosure: true,
    requiresPersistence: true,
    needsValidation: true,
  }),
  // §1.3 row 16 — undo/redo are revision-based (P layer).
  undo: traits({ changesRenderInputClosure: true, requiresPersistence: true }),
  redo: traits({ changesRenderInputClosure: true, requiresPersistence: true }),
  // §1.3 rows 14–15 — conversational channels, never state writes (R-M1).
  "repair-feedback": traits({ conversational: true }),
  "sync-model-context": traits({ conversational: true }),
  // §1.3 rows 12–13 — read-only projections (R7: structuredContent).
  "show-errors": traits({ displayOnly: true, largePayload: true }),
  "show-render-progress": traits({ displayOnly: true, largePayload: true }),
};

/** True when `value` is one of the frozen {@link ACTION_KINDS}. */
export function isActionKind(value: unknown): value is ActionKind {
  return typeof value === "string" && (ACTION_KINDS as readonly string[]).includes(value);
}

/** Return the frozen traits for a kind; throws on an unknown kind. */
export function traitsOf(kind: ActionKind): ActionTraits {
  const found = ACTION_CATALOG[kind];
  if (found === undefined) {
    throw new Error(`unknown action kind: ${String(kind)}`);
  }
  return found;
}

/** A tool invocation a P-layer action is committed through (N08-02 target). */
export interface ToolInvocation {
  readonly tool: string;
  readonly input: unknown;
}

/**
 * A UI-originated action. `kind` selects the traits; the remaining fields are the
 * action's payload and are only read by the layer handler the classifier selects.
 */
export interface UiAction {
  readonly kind: ActionKind;
  readonly shotId?: string;
  readonly frame?: number;
  readonly value?: number;
  readonly draftKey?: string;
  readonly draftValue?: unknown;
  /** The Core-bound invocation a P-layer action commits (never invented here). */
  readonly invocation?: ToolInvocation;
  /** Conversational payload (M channel). */
  readonly message?: string;
  /** Requested display mode (H channel). */
  readonly displayMode?: string;
}
