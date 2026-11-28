// FP52-motion-scene-evaluator — the app-side FP35 ToolHost entry for the Scene
// host mount (node §6 item 12; audit finding FP52-AUDIT-004).
//
// The FP36 one-entry pack path is not used: a pack component's declared input
// fields use the ToolHost field vocabulary (string/number/boolean/enum/cas-ref),
// which cannot express the nested Scene document (layers, keyframe tracks,
// effects, matte). This is therefore a DIRECT entry (the implementer route
// recorded in the node §14), registered app-side into the SAME reduced FP35
// registry the FP48 content pack, VCG pack, and FP49 caption burn-in install
// into. It is internal only and never model-visible: the Core facade resolves a
// shot's `motion.scene` marker into the fixed Scene host mount itself.
import { defineToolHostEntry, type ToolHostEntry } from "@motion/core/toolhost";

/** The FP35 entry id (one source: the `motion.scene` capability id it mounts). */
export const MOTION_SCENE_TOOLHOST_ID = "motion.scene";

/** The entry version (part of the AI-09 selection identity). */
export const MOTION_SCENE_TOOLHOST_VERSION = "1";

/** The per-frame ceiling advertised for the Scene mount (matches the 256 KiB cap). */
const MOTION_SCENE_MAX_PARAMS_BYTES = 256 * 1024;
const MOTION_SCENE_MAX_WALL_CLOCK_MS = 30_000;

/**
 * Build the app-side entry. The nested Scene document is intentionally not
 * declared as a ToolHost input field: the closed field-type vocabulary has no
 * array/object type, and the pure Scene validator refuses a malformed document
 * fail-closed before any frame is produced. The declared fields cover the typed
 * scalars of the same mount.
 */
export function buildMotionSceneToolHostEntry(): ToolHostEntry {
  return defineToolHostEntry({
    id: MOTION_SCENE_TOOLHOST_ID,
    kind: "component",
    version: MOTION_SCENE_TOOLHOST_VERSION,
    inputSchema: {
      fields: [
        { name: "compositionId", type: "string", required: true },
        { name: "sceneVersion", type: "enum", enumValues: ["1"] },
      ],
    },
    caps: {
      maxBytes: MOTION_SCENE_MAX_PARAMS_BYTES,
      maxWallClockMs: MOTION_SCENE_MAX_WALL_CLOCK_MS,
      capabilities: [MOTION_SCENE_TOOLHOST_ID],
    },
    effectClass: "frame-pure",
    outOfProcess: false,
    deterministic: true,
    hostBinding: MOTION_SCENE_TOOLHOST_ID,
  });
}
