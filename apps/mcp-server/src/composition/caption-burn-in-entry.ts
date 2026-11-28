// FP49-production-audio-caption-wiring — the app-side FP35 ToolHost entry for
// the FP25 burn-in caption component (node §6 item 8; ACR-FACTORY-FP49-001 §6
// item 4).
//
// The FP36 one-entry pack path is not used: a pack component's declared input
// fields use the ToolHost field vocabulary (string/number/boolean/enum/cas-ref),
// which cannot express the burn-in `cues` array. This is therefore a DIRECT
// entry (the implementer route recorded in the node §14), registered app-side
// into the SAME reduced FP35 registry the FP48 content pack installs into. It is
// internal only and never model-visible: the Core facade injects exactly one
// derived `caption.burn-in` effect for a narrated shot.
import {
  defineToolHostEntry,
  type ToolHostEntry,
} from "@motion/core/toolhost";

/** The FP25 component id (one source: `@motion/core/frame-component` re-export). */
export const CAPTION_BURN_IN_TOOLHOST_ID = "caption.burn-in";

/** The FP25 component version (part of the AI-09 selection identity). */
export const CAPTION_BURN_IN_TOOLHOST_VERSION = "1";

/** The per-frame ceiling advertised for the burn-in component (frame-pure). */
const CAPTION_BURN_IN_MAX_PARAMS_BYTES = 1024 * 1024;
const CAPTION_BURN_IN_MAX_WALL_CLOCK_MS = 5000;

/**
 * Build the app-side entry. `cues` is intentionally not declared as a ToolHost
 * input field: the closed field-type vocabulary has no array/object type, and
 * the FP25 component itself validates its props fail-closed before any frame is
 * produced. The declared fields cover the typed scalars of the same effect.
 */
export function buildCaptionBurnInToolHostEntry(): ToolHostEntry {
  return defineToolHostEntry({
    id: CAPTION_BURN_IN_TOOLHOST_ID,
    kind: "component",
    version: CAPTION_BURN_IN_TOOLHOST_VERSION,
    inputSchema: {
      fields: [
        { name: "width", type: "number", required: true },
        { name: "height", type: "number", required: true },
        { name: "fontSize", type: "number" },
        { name: "position", type: "enum", enumValues: ["top", "bottom"] },
      ],
    },
    caps: {
      maxBytes: CAPTION_BURN_IN_MAX_PARAMS_BYTES,
      maxWallClockMs: CAPTION_BURN_IN_MAX_WALL_CLOCK_MS,
      capabilities: [CAPTION_BURN_IN_TOOLHOST_ID],
    },
    effectClass: "frame-pure",
    outOfProcess: false,
    deterministic: true,
    hostBinding: CAPTION_BURN_IN_TOOLHOST_ID,
  });
}
