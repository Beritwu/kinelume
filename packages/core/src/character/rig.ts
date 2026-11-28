// M4 (VM-REQ-PRODUCTION-ASSETS-001 P4) — Deterministic single-rig character
// contract & pure-time pose evaluator (`vcg.character.rig`, AC-14).
//
// Zero wall clock, zero mutable previous-frame state, zero network: evaluating
// frame N in forward, reverse, or `[0, 120, 30, 120]` random order yields
// bit-identical joint angles and facial states.

export const CHARACTER_RIG_COMPONENT_ID = "vcg.character.rig" as const;
export const CHARACTER_RIG_FAMILY_V1 = "vm-humanoid-v1" as const;
export const CHARACTER_ACTIONS = ["wave", "point", "explain"] as const;
export const CHARACTER_LOOKS = ["presenter-slate"] as const;

export type CharacterAction = (typeof CHARACTER_ACTIONS)[number];
export type CharacterLook = (typeof CHARACTER_LOOKS)[number];

export interface CharacterRigProps {
  readonly width: number;
  readonly height: number;
  readonly rigFamily: string;
  readonly look: CharacterLook;
  readonly action: CharacterAction;
  /** Playback speed multiplier in [0.25, 3], default 1. */
  readonly speed?: number;
  readonly accentColor?: string;
  readonly background?: string;
  readonly caption?: string;
  readonly seed?: number;
}

export interface EvaluatedCharacterPose {
  readonly rigFamily: typeof CHARACTER_RIG_FAMILY_V1;
  readonly action: CharacterAction;
  readonly localTimeSeconds: number;
  readonly torsoBobPx: number;
  readonly headTiltDeg: number;
  readonly leftUpperArmDeg: number;
  readonly leftForearmDeg: number;
  readonly rightUpperArmDeg: number;
  readonly rightForearmDeg: number;
  readonly blinkClosed: boolean;
  readonly mouthOpen: number;
}

/**
 * Typed character-rig failure codes.
 *
 * The first three are the frozen `vm-humanoid-v1` pilot codes; the M5-02
 * multi-rig additions fail closed on incompatible families, unknown catalog
 * entries, malformed energy cues and malformed prop bindings.
 */
export const CHARACTER_RIG_ERROR_CODES = [
  "UNSUPPORTED_RIG_FAMILY",
  "UNSUPPORTED_ACTION",
  "INVALID_TIME",
  "INCOMPATIBLE_RIG_FAMILY",
  "UNKNOWN_APPEARANCE",
  "UNKNOWN_CLIP",
  "INVALID_LIPSYNC_CUE",
  "INVALID_PROP_BINDING",
  "INVALID_RIG_DEFINITION",
] as const;

/** One member of {@link CHARACTER_RIG_ERROR_CODES}. */
export type CharacterRigErrorCode = (typeof CHARACTER_RIG_ERROR_CODES)[number];

export class CharacterRigError extends Error {
  readonly code: CharacterRigErrorCode;

  constructor(code: CharacterRigErrorCode, message: string) {
    super(message);
    this.name = "CharacterRigError";
    this.code = code;
  }
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Pure closed-form pose evaluation for `vm-humanoid-v1`.
 * Fails closed on unknown rig family or action (never silently falls back).
 */
export function evaluateCharacterPose(
  props: CharacterRigProps,
  frame: number,
  fps: number,
): EvaluatedCharacterPose {
  if (props.rigFamily !== CHARACTER_RIG_FAMILY_V1) {
    throw new CharacterRigError(
      "UNSUPPORTED_RIG_FAMILY",
      `Unsupported rigFamily ${JSON.stringify(props.rigFamily)}; expected ${CHARACTER_RIG_FAMILY_V1}.`,
    );
  }
  if (!(CHARACTER_ACTIONS as readonly string[]).includes(props.action)) {
    throw new CharacterRigError(
      "UNSUPPORTED_ACTION",
      `Unsupported action ${JSON.stringify(props.action)}; expected one of ${CHARACTER_ACTIONS.join(", ")}.`,
    );
  }
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(frame) || frame < 0) {
    throw new CharacterRigError("INVALID_TIME", `Invalid frame=${frame}, fps=${fps}.`);
  }

  const speed = Math.max(0.25, Math.min(3, props.speed ?? 1));
  const seedPhase = (((props.seed ?? 0) * 1.6180339) % 1) * Math.PI * 2;
  const t = (frame / fps) * speed;
  const twoPi = Math.PI * 2;

  // Periodic natural blink every 3.4s for ~120ms (pure modulo, order-independent)
  const blinkPhase = (t + (seedPhase % 1.2)) % 3.4;
  const blinkClosed = blinkPhase >= 3.24 && blinkPhase <= 3.36;

  let torsoBobPx = Math.sin(t * twoPi * 0.65) * 3.5;
  let headTiltDeg = Math.sin(t * twoPi * 0.45) * 3;
  let leftUpperArmDeg = 18;
  let leftForearmDeg = -14;
  let rightUpperArmDeg = -18;
  let rightForearmDeg = 14;
  let mouthOpen = 0.15;

  switch (props.action) {
    case "wave": {
      torsoBobPx = Math.sin(t * twoPi * 1.0) * 4;
      headTiltDeg = 6 + Math.sin(t * twoPi * 0.8) * 4;
      leftUpperArmDeg = 22;
      leftForearmDeg = -18;
      // Raised right arm waving smoothly
      rightUpperArmDeg = -128 + Math.sin(t * twoPi * 1.8) * 12;
      rightForearmDeg = -22 + Math.sin(t * twoPi * 2.6) * 28;
      mouthOpen = 0.35 + 0.15 * Math.abs(Math.sin(t * twoPi * 1.2));
      break;
    }
    case "point": {
      torsoBobPx = Math.sin(t * twoPi * 0.5) * 2.5;
      headTiltDeg = -5 + Math.sin(t * twoPi * 0.5) * 2;
      leftUpperArmDeg = 20;
      leftForearmDeg = -24;
      // Right arm extended toward the right (code/diagram proof area)
      const extend = Math.min(1, t / 0.35);
      rightUpperArmDeg = -18 - 64 * extend + Math.sin(t * twoPi * 0.9) * 3;
      rightForearmDeg = 14 - 18 * extend;
      mouthOpen = 0.25 + 0.2 * Math.abs(Math.sin(t * twoPi * 2.1));
      break;
    }
    case "explain": {
      torsoBobPx = Math.sin(t * twoPi * 0.8) * 3;
      headTiltDeg = Math.sin(t * twoPi * 0.7) * 5;
      // Expressive symmetric two-hand presenter gestures
      leftUpperArmDeg = 46 + Math.sin(t * twoPi * 1.1) * 14;
      leftForearmDeg = -52 + Math.cos(t * twoPi * 1.1) * 18;
      rightUpperArmDeg = -46 - Math.sin(t * twoPi * 1.1 + 0.8) * 14;
      rightForearmDeg = 52 - Math.cos(t * twoPi * 1.1 + 0.8) * 18;
      mouthOpen = 0.2 + 0.45 * Math.abs(Math.sin(t * twoPi * 2.8));
      break;
    }
  }

  return Object.freeze({
    rigFamily: CHARACTER_RIG_FAMILY_V1,
    action: props.action,
    localTimeSeconds: round3(t),
    torsoBobPx: round3(torsoBobPx),
    headTiltDeg: round3(headTiltDeg),
    leftUpperArmDeg: round3(leftUpperArmDeg),
    leftForearmDeg: round3(leftForearmDeg),
    rightUpperArmDeg: round3(rightUpperArmDeg),
    rightForearmDeg: round3(rightForearmDeg),
    blinkClosed,
    mouthOpen: round3(mouthOpen),
  });
}
