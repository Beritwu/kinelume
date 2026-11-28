// FP51 §6 item 6 (a) — the pure, browser-safe effect-transform math.
//
// Extracted (refactor only, NO behaviour change) from the shipped host document
// `./host-source.ts`, which imports these functions and is flattened by
// `scripts/build-host-document.mjs`. Keeping the transform math in a module with
// no `react`/renderer import lets the default suite assert the RESOLVED
// transform (scale / translation / overlay alpha) without a browser bundle, so
// an invocation's visual difference is never accepted on the hue fold alone.
//
// Everything here reads the normalized effect as typed DATA only — nothing is
// evaluated (I-1/I-9).

/** One normalized render effect as delivered through the reserved prop. */
export type NormalizedEffect = {
  readonly capabilityId?: string;
  readonly version?: string;
  readonly bindingId?: string;
  readonly target?: string;
  /** Stable invocation-instance id (S2 A04); scopes internal SVG ids. */
  readonly instanceId?: string;
  /** Recipe/style-pack application group. */
  readonly groupId?: string;
  /** Versioned seed policy (`legacy-index` when absent). */
  readonly seedPolicy?: string;
  /** The resolved per-instance seed (explicit or `instance-id-v1` derived). */
  readonly effectiveSeed?: number;
  readonly time?: {
    readonly atFrame?: number;
    readonly durationInFrames?: number | null;
  };
  readonly seed?: number | null;
  readonly params?: Record<string, unknown>;
};

/** Horizontal travel (pixels) an `orbit`/`follow` reaches at progress 1. */
const ORBIT_TRAVEL_PX = 64;
/** Vertical travel (pixels) a `dolly` reaches at progress 1. */
const DOLLY_TRAVEL_PX = 24;
/** Camera magnitude applied when an invocation carries no `amount`. */
const DEFAULT_AMOUNT = 0.5;

export function firstEffectOf(
  effects: readonly NormalizedEffect[] | undefined,
  capabilityId: string,
): NormalizedEffect | undefined {
  return effects?.find((effect) => effect.capabilityId === capabilityId);
}

/** Clamp to [0, 1]. */
function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/**
 * Linear progress of `frame` across one effect's frame range, in [0, 1].
 *
 * Uses `time.atFrame`/`time.durationInFrames` — the normalized frame range the
 * FP08 time rule produced. A missing or single-frame range is treated as fully
 * complete so a caller always sees a defined transform.
 */
export function effectProgress(
  effect: NormalizedEffect | undefined,
  frame: number,
  totalFrames: number,
): number {
  const start = typeof effect?.time?.atFrame === "number" ? effect.time.atFrame : 0;
  const rawDuration = effect?.time?.durationInFrames;
  const duration =
    typeof rawDuration === "number" && rawDuration >= 1 ? rawDuration : Math.max(1, totalFrames);
  if (duration <= 1) {
    return 1;
  }
  return clamp01((frame - start) / (duration - 1));
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** The per-direction camera transform at `frame` (scale + pixel translation). */
export function cameraTransform(
  effects: readonly NormalizedEffect[] | undefined,
  frame: number,
  totalFrames: number,
): { scale: number; tx: number; ty: number } {
  const camera = firstEffectOf(effects, "camera.move");
  if (camera === undefined) {
    return { scale: 1, tx: 0, ty: 0 };
  }
  const direction =
    typeof camera.params?.["direction"] === "string" ? camera.params["direction"] : "";
  const amount = clamp01(readNumber(camera.params?.["amount"], DEFAULT_AMOUNT));
  const progress = effectProgress(camera, frame, totalFrames);
  switch (direction) {
    case "push":
      return { scale: 1 + amount * progress, tx: 0, ty: 0 };
    case "pull":
      return { scale: 1 + amount * (1 - progress), tx: 0, ty: 0 };
    case "orbit":
      return { scale: 1, tx: ORBIT_TRAVEL_PX * progress, ty: 0 };
    case "dolly":
      return { scale: 1 + amount * progress, tx: 0, ty: DOLLY_TRAVEL_PX * progress };
    case "follow":
      return { scale: 1, tx: -ORBIT_TRAVEL_PX * progress, ty: 0 };
    default:
      return { scale: 1, tx: 0, ty: 0 };
  }
}

/** Full-frame overlay alpha for a `transition` effect at `frame`, in [0, 1]. */
export function transitionOverlayAlpha(
  effects: readonly NormalizedEffect[] | undefined,
  frame: number,
  totalFrames: number,
): number {
  const transition = firstEffectOf(effects, "transition");
  if (transition === undefined) {
    return 0;
  }
  return clamp01(effectProgress(transition, frame, totalFrames));
}

function easeInOutCubic(t: number): number {
  const c = clamp01(t);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

/** Extended 2.5D cinematic camera + shallow DoF + follow-spot transform. */
export interface CameraStageTransformResult {
  readonly scale: number;
  readonly tx: number;
  readonly ty: number;
  readonly pitchDeg: number;
  readonly yawDeg: number;
  readonly rollDeg: number;
  readonly perspectivePx: number;
  readonly dofBlurPx: number;
  readonly focusBandCenter: number;
  readonly followSpot: boolean;
  readonly cssTransform: string;
}

/**
 * Extended 2.5D cinematic camera transform. Preserves exact 2D `{scale, tx, ty}`
 * compatibility while unlocking perspective pitch/yaw/roll, shallow depth-of-field
 * focus band, and follow-spot lighting when requested.
 */
export function cameraStageTransform(
  effects: readonly NormalizedEffect[] | undefined,
  frame: number,
  totalFrames: number,
): CameraStageTransformResult {
  const base = cameraTransform(effects, frame, totalFrames);
  const camera = firstEffectOf(effects, "camera.move");
  if (camera === undefined) {
    return {
      ...base,
      pitchDeg: 0,
      yawDeg: 0,
      rollDeg: 0,
      perspectivePx: 1200,
      dofBlurPx: 0,
      focusBandCenter: 0.5,
      followSpot: false,
      cssTransform: "translateX(0px) translateY(0px) scale(1)",
    };
  }

  const p = camera.params ?? {};
  const progress = easeInOutCubic(effectProgress(camera, frame, totalFrames));
  const motion = typeof p["motion"] === "string" ? p["motion"] : "";

  // Support optional `motion: "zoom-in" | "zoom-out" | "cinematic-macro"` in addition to `direction`
  let scale = base.scale;
  const tx = base.tx;
  const ty = base.ty;
  const amount = clamp01(readNumber(p["amount"], DEFAULT_AMOUNT));
  if (base.scale === 1 && base.tx === 0 && base.ty === 0) {
    if (motion === "zoom-in") {
      scale = 1 + amount * progress;
    } else if (motion === "zoom-out") {
      scale = 1 + amount * (1 - progress);
    } else if (motion === "cinematic-macro") {
      scale = 1 + (amount * 0.45 + 0.12) * progress;
    }
  }

  const has3dMacro = motion === "cinematic-macro";
  const targetPitch = readNumber(p["pitchDeg"], has3dMacro ? 14 : 0);
  const targetYaw = readNumber(p["yawDeg"], has3dMacro ? -8 : 0);
  const targetRoll = readNumber(p["rollDeg"], has3dMacro ? -2 : 0);
  const perspectivePx = Math.max(400, readNumber(p["perspectivePx"], 1250));
  const dofBlurPx = Math.max(0, Math.min(20, readNumber(p["dofBlurPx"], has3dMacro ? 5 : 0)));
  const focusBandCenter = clamp01(readNumber(p["focusBandCenter"], 0.48));
  const followSpot = p["followSpot"] === true || has3dMacro;

  const pitchDeg = targetPitch * progress;
  const yawDeg = targetYaw * progress;
  const rollDeg = targetRoll * progress;

  const has3d = pitchDeg !== 0 || yawDeg !== 0 || rollDeg !== 0;
  const cssTransform = has3d
    ? `perspective(${perspectivePx}px) rotateX(${pitchDeg.toFixed(2)}deg) rotateY(${yawDeg.toFixed(2)}deg) rotateZ(${rollDeg.toFixed(2)}deg) translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`
    : `translateX(${tx}px) translateY(${ty}px) scale(${scale})`;

  return {
    scale,
    tx,
    ty,
    pitchDeg,
    yawDeg,
    rollDeg,
    perspectivePx,
    dofBlurPx,
    focusBandCenter,
    followSpot,
    cssTransform,
  };
}

export type TransitionPresentationStyle =
  "none" | "fade" | "slide" | "wipe" | "dissolve" | "iris" | "blur-push";

export interface TransitionPresentationResult {
  readonly style: TransitionPresentationStyle;
  readonly progress: number;
  readonly clipPath?: string;
  readonly transform?: string;
  readonly filter?: string;
  readonly opacity: number;
  /** Position in [0, 100]% for a luminous leading edge on geometric wipes. */
  readonly wipeEdgePercent?: number;
  readonly direction: "left" | "right" | "up" | "down";
}

/**
 * Pure geometric & optical transition presentation replacing the legacy
 * white-fog overlay. Respects `params.durationFrames` as a tail exit window
 * when the effect spans the full shot.
 */
export function transitionPresentation(
  effects: readonly NormalizedEffect[] | undefined,
  frame: number,
  totalFrames: number,
): TransitionPresentationResult {
  const transition = firstEffectOf(effects, "transition");
  if (transition === undefined) {
    return { style: "none", progress: 0, opacity: 1, direction: "left" };
  }
  const p = transition.params ?? {};
  const rawStyle = typeof p["style"] === "string" ? p["style"] : "fade";
  const style: TransitionPresentationStyle =
    rawStyle === "slide" ||
    rawStyle === "wipe" ||
    rawStyle === "dissolve" ||
    rawStyle === "iris" ||
    rawStyle === "blur-push" ||
    rawStyle === "fade"
      ? rawStyle
      : "fade";

  const rawDir = typeof p["direction"] === "string" ? p["direction"] : "left";
  const direction: "left" | "right" | "up" | "down" =
    rawDir === "right" || rawDir === "up" || rawDir === "down" ? rawDir : "left";

  const paramDur = readNumber(
    p["durationFrames"],
    readNumber(p["durationInFrames"], readNumber(transition.time?.durationInFrames, 0)),
  );
  const start = typeof transition.time?.atFrame === "number" ? transition.time.atFrame : 0;
  let rawProgress: number;
  if (paramDur >= 2 && paramDur < totalFrames && start === 0) {
    const windowStart = totalFrames - paramDur;
    if (frame < windowStart) {
      return { style, progress: 0, opacity: 1, direction };
    }
    rawProgress = clamp01((frame - windowStart) / Math.max(1, paramDur - 1));
  } else {
    rawProgress = clamp01(effectProgress(transition, frame, totalFrames));
  }

  const eased = easeInOutCubic(rawProgress);
  if (eased <= 0.001) {
    return { style, progress: 0, opacity: 1, direction };
  }

  switch (style) {
    case "wipe": {
      const pct = Number((eased * 100).toFixed(2));
      const clipPath =
        direction === "right"
          ? `inset(0 0 0 ${pct}%)`
          : direction === "up"
            ? `inset(0 0 ${pct}% 0)`
            : direction === "down"
              ? `inset(${pct}% 0 0 0)`
              : `inset(0 ${pct}% 0 0)`;
      return {
        style,
        progress: eased,
        clipPath,
        opacity: 1,
        wipeEdgePercent: direction === "left" || direction === "up" ? 100 - pct : pct,
        direction,
      };
    }
    case "slide": {
      const shift = Number((eased * 100).toFixed(2));
      const transform =
        direction === "right"
          ? `translate3d(${shift}%, 0, 0)`
          : direction === "up"
            ? `translate3d(0, -${shift}%, 0)`
            : direction === "down"
              ? `translate3d(0, ${shift}%, 0)`
              : `translate3d(-${shift}%, 0, 0)`;
      return {
        style,
        progress: eased,
        transform,
        opacity: Number((1 - eased * 0.12).toFixed(3)),
        direction,
      };
    }
    case "iris": {
      const radius = Number(((1 - eased) * 76).toFixed(2));
      return {
        style,
        progress: eased,
        clipPath: `circle(${radius}% at 50% 50%)`,
        opacity: 1,
        direction,
      };
    }
    case "blur-push": {
      const zoom = Number((1 + eased * 0.16).toFixed(4));
      const blur = Number((eased * 14).toFixed(2));
      return {
        style,
        progress: eased,
        transform: `scale(${zoom})`,
        filter: `blur(${blur}px)`,
        opacity: Number((1 - eased).toFixed(3)),
        direction,
      };
    }
    case "dissolve":
    case "fade":
    default:
      return {
        style,
        progress: eased,
        opacity: Number((1 - eased).toFixed(3)),
        direction,
      };
  }
}
