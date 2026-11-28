// M5-02 (RA-22) — built-in pilot catalog.
//
// Appearances and actions are decoupled on purpose: `adult-engineer` and
// `child-explorer` reuse the SAME humanoid clips (`wave`, `jump-cheer`,
// `walk-cycle`) with zero code changes, while `animal-fox` uses the quadruped
// clips (`hop-play`, `tail-wag`). Crossing the families fails closed in the
// evaluator (`INCOMPATIBLE_RIG_FAMILY`).

import type { CharacterAppearance, MotionClip } from "./evaluator.js";
import { isRigFamily, type RigFamily } from "./rig-families.js";

/** The three pilot appearances (adult humanoid, child humanoid, quadruped fox). */
export const BUILTIN_CHARACTER_APPEARANCES: readonly CharacterAppearance[] = Object.freeze([
  Object.freeze({
    id: "adult-engineer",
    rigFamily: "humanoid-adult",
    palette: Object.freeze({
      skin: "#f1c27d",
      hair: "#3b2a1e",
      outfitPrimary: "#1e3a5f",
      outfitSecondary: "#0f2438",
      accent: "#38bdf8",
      eye: "#0f172a",
      mouth: "#9f1239",
    }),
    proportions: Object.freeze({ heightScale: 1, headScale: 1, limbScale: 1, torsoScale: 1 }),
    hairStyle: "short",
    earStyle: "human",
    outfit: "engineer-vest",
    expression: "smile",
    handPose: "point",
  }),
  Object.freeze({
    id: "child-explorer",
    rigFamily: "humanoid-child",
    palette: Object.freeze({
      skin: "#f6d0a8",
      hair: "#7c3f1d",
      outfitPrimary: "#c2410c",
      outfitSecondary: "#7c2d12",
      accent: "#facc15",
      eye: "#111827",
      mouth: "#be123c",
    }),
    proportions: Object.freeze({
      heightScale: 0.8,
      headScale: 1.35,
      limbScale: 0.82,
      torsoScale: 0.9,
    }),
    hairStyle: "bob",
    earStyle: "human",
    outfit: "explorer-jacket",
    expression: "grin",
    handPose: "wave",
  }),
  Object.freeze({
    id: "animal-fox",
    rigFamily: "quadruped-animal",
    palette: Object.freeze({
      skin: "#e8873a",
      hair: "#c2410c",
      outfitPrimary: "#f97316",
      outfitSecondary: "#9a3412",
      accent: "#fde68a",
      eye: "#1c1917",
      mouth: "#7f1d1d",
    }),
    proportions: Object.freeze({
      heightScale: 0.9,
      headScale: 1.05,
      limbScale: 0.9,
      torsoScale: 1.1,
    }),
    hairStyle: "tuft",
    earStyle: "animal-pointed",
    outfit: "fox-fur",
    expression: "smile",
    handPose: "fist",
  }),
]);

const HUMANOID_FAMILIES: readonly RigFamily[] = Object.freeze(["humanoid-adult", "humanoid-child"]);
const QUADRUPED_FAMILIES: readonly RigFamily[] = Object.freeze(["quadruped-animal"]);

/** The five pilot motion clips, shared wherever the rig family matches. */
export const BUILTIN_MOTION_CLIPS: readonly MotionClip[] = Object.freeze([
  Object.freeze({
    id: "wave",
    rigFamilies: HUMANOID_FAMILIES,
    durationFrames: 36,
    loop: true,
    channels: Object.freeze([
      Object.freeze({
        bone: "upper-arm-right",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: -150 },
          { frame: 6, value: -138 },
          { frame: 12, value: -162 },
          { frame: 18, value: -150 },
          { frame: 24, value: -138 },
          { frame: 30, value: -162 },
          { frame: 36, value: -150 },
        ]),
      }),
      Object.freeze({
        bone: "forearm-right",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: -20 },
          { frame: 9, value: 20 },
          { frame: 18, value: -20 },
          { frame: 27, value: 20 },
          { frame: 36, value: -20 },
        ]),
      }),
      Object.freeze({
        bone: "head",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 0 },
          { frame: 9, value: 6 },
          { frame: 18, value: 0 },
          { frame: 27, value: -6 },
          { frame: 36, value: 0 },
        ]),
      }),
      Object.freeze({
        bone: "spine",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 0 },
          { frame: 18, value: 2 },
          { frame: 36, value: 0 },
        ]),
      }),
    ]),
  }),
  Object.freeze({
    id: "jump-cheer",
    rigFamilies: HUMANOID_FAMILIES,
    durationFrames: 40,
    loop: true,
    channels: Object.freeze([
      Object.freeze({
        bone: "pelvis",
        property: "offsetY" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 0 },
          { frame: 8, value: -22 },
          { frame: 16, value: 0 },
          { frame: 24, value: -12 },
          { frame: 32, value: 0 },
          { frame: 40, value: 0 },
        ]),
      }),
      Object.freeze({
        bone: "upper-arm-right",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: -140 },
          { frame: 8, value: -175 },
          { frame: 20, value: -175 },
          { frame: 32, value: -140 },
          { frame: 40, value: -140 },
        ]),
      }),
      Object.freeze({
        bone: "upper-arm-left",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 140 },
          { frame: 8, value: 175 },
          { frame: 20, value: 175 },
          { frame: 32, value: 140 },
          { frame: 40, value: 140 },
        ]),
      }),
      Object.freeze({
        bone: "forearm-right",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: -10 },
          { frame: 8, value: -30 },
          { frame: 20, value: -30 },
          { frame: 32, value: -10 },
          { frame: 40, value: -10 },
        ]),
      }),
      Object.freeze({
        bone: "forearm-left",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 10 },
          { frame: 8, value: 30 },
          { frame: 20, value: 30 },
          { frame: 32, value: 10 },
          { frame: 40, value: 10 },
        ]),
      }),
      Object.freeze({
        bone: "head",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 0 },
          { frame: 8, value: -8 },
          { frame: 24, value: -8 },
          { frame: 40, value: 0 },
        ]),
      }),
      Object.freeze({
        bone: "spine",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 0 },
          { frame: 8, value: -4 },
          { frame: 24, value: -4 },
          { frame: 40, value: 0 },
        ]),
      }),
    ]),
  }),
  Object.freeze({
    id: "walk-cycle",
    rigFamilies: HUMANOID_FAMILIES,
    durationFrames: 24,
    loop: true,
    channels: Object.freeze([
      Object.freeze({
        bone: "thigh-right",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 22 },
          { frame: 6, value: 0 },
          { frame: 12, value: -22 },
          { frame: 18, value: 0 },
          { frame: 24, value: 22 },
        ]),
      }),
      Object.freeze({
        bone: "thigh-left",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: -22 },
          { frame: 6, value: 0 },
          { frame: 12, value: 22 },
          { frame: 18, value: 0 },
          { frame: 24, value: -22 },
        ]),
      }),
      Object.freeze({
        bone: "shin-right",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: -10 },
          { frame: 6, value: 0 },
          { frame: 12, value: 16 },
          { frame: 18, value: 0 },
          { frame: 24, value: -10 },
        ]),
      }),
      Object.freeze({
        bone: "shin-left",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 10 },
          { frame: 6, value: 0 },
          { frame: 12, value: -16 },
          { frame: 18, value: 0 },
          { frame: 24, value: 10 },
        ]),
      }),
      Object.freeze({
        bone: "upper-arm-right",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: -16 },
          { frame: 12, value: 16 },
          { frame: 24, value: -16 },
        ]),
      }),
      Object.freeze({
        bone: "upper-arm-left",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 16 },
          { frame: 12, value: -16 },
          { frame: 24, value: 16 },
        ]),
      }),
      Object.freeze({
        bone: "pelvis",
        property: "offsetY" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 0 },
          { frame: 6, value: -2 },
          { frame: 12, value: 0 },
          { frame: 18, value: -2 },
          { frame: 24, value: 0 },
        ]),
      }),
      Object.freeze({
        bone: "spine",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 1 },
          { frame: 12, value: -1 },
          { frame: 24, value: 1 },
        ]),
      }),
    ]),
  }),
  Object.freeze({
    id: "hop-play",
    rigFamilies: QUADRUPED_FAMILIES,
    durationFrames: 30,
    loop: true,
    channels: Object.freeze([
      Object.freeze({
        bone: "body",
        property: "offsetY" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 0 },
          { frame: 8, value: -24 },
          { frame: 16, value: 0 },
          { frame: 24, value: -12 },
          { frame: 30, value: 0 },
        ]),
      }),
      Object.freeze({
        bone: "front-arm-right",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 0 },
          { frame: 8, value: -18 },
          { frame: 16, value: 0 },
          { frame: 24, value: 6 },
          { frame: 30, value: 0 },
        ]),
      }),
      Object.freeze({
        bone: "front-arm-left",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 0 },
          { frame: 8, value: -18 },
          { frame: 16, value: 0 },
          { frame: 24, value: 6 },
          { frame: 30, value: 0 },
        ]),
      }),
      Object.freeze({
        bone: "back-arm-right",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 0 },
          { frame: 8, value: 16 },
          { frame: 16, value: 0 },
          { frame: 24, value: -6 },
          { frame: 30, value: 0 },
        ]),
      }),
      Object.freeze({
        bone: "back-arm-left",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 0 },
          { frame: 8, value: 16 },
          { frame: 16, value: 0 },
          { frame: 24, value: -6 },
          { frame: 30, value: 0 },
        ]),
      }),
      Object.freeze({
        bone: "tail",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 0 },
          { frame: 8, value: -20 },
          { frame: 16, value: 12 },
          { frame: 24, value: -10 },
          { frame: 30, value: 0 },
        ]),
      }),
      Object.freeze({
        bone: "head",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 0 },
          { frame: 8, value: -6 },
          { frame: 16, value: 4 },
          { frame: 30, value: 0 },
        ]),
      }),
      Object.freeze({
        bone: "body",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 0 },
          { frame: 8, value: 4 },
          { frame: 16, value: -2 },
          { frame: 30, value: 0 },
        ]),
      }),
    ]),
  }),
  Object.freeze({
    id: "tail-wag",
    rigFamilies: QUADRUPED_FAMILIES,
    durationFrames: 20,
    loop: true,
    channels: Object.freeze([
      Object.freeze({
        bone: "tail",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: -26 },
          { frame: 5, value: 0 },
          { frame: 10, value: 26 },
          { frame: 15, value: 0 },
          { frame: 20, value: -26 },
        ]),
      }),
      Object.freeze({
        bone: "body",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: -2 },
          { frame: 10, value: 2 },
          { frame: 20, value: -2 },
        ]),
      }),
      Object.freeze({
        bone: "head",
        property: "rotation" as const,
        keyframes: Object.freeze([
          { frame: 0, value: 4 },
          { frame: 10, value: -4 },
          { frame: 20, value: 4 },
        ]),
      }),
    ]),
  }),
]);

/** Resolve one built-in appearance id, or `undefined` when it is unknown. */
export function getBuiltinCharacterAppearance(id: string): CharacterAppearance | undefined {
  return BUILTIN_CHARACTER_APPEARANCES.find((appearance) => appearance.id === id);
}

/** Resolve one built-in motion clip id, or `undefined` when it is unknown. */
export function getBuiltinMotionClip(id: string): MotionClip | undefined {
  return BUILTIN_MOTION_CLIPS.find((clip) => clip.id === id);
}

/** The default appearance for a rig family (first catalog entry of that family). */
export function defaultAppearanceForFamily(family: RigFamily): CharacterAppearance | undefined {
  return BUILTIN_CHARACTER_APPEARANCES.find((appearance) => appearance.rigFamily === family);
}

/** The default clip id for a rig family (`wave` humanoid, `tail-wag` quadruped). */
export function defaultClipIdForFamily(family: RigFamily): string {
  if (!isRigFamily(family)) return "wave";
  return family === "quadruped-animal" ? "tail-wag" : "wave";
}
