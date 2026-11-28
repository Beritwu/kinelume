// M5-02 (RA-22) — appearance/action contracts and the deterministic multi-rig
// forward-kinematics evaluator.
//
// Everything in this module is a pure function of `(rig, appearance, clips,
// frame, ...)`:
//   * no wall clock, no mutable previous-frame state, no random source;
//   * evaluating frames in forward, reverse or shuffled order yields identical
//     bone transforms, socket transforms and mouth openness;
//   * actions are decoupled from appearances — a clip declares the rig families
//     it supports and an incompatible `(appearance, clip)` pair fails closed.
//
// `EnergyLipsyncCue` is deliberately named `energy-amplitude`: it is a coarse
// loudness-envelope proxy, NEVER phoneme/viseme alignment.

import {
  CHARACTER_SOCKET_IDS,
  RIG_FAMILIES,
  getRigDefinition,
  isRigFamily,
  type CharacterSocketId,
  type RigDefinition,
  type RigFamily,
} from "./rig-families.js";
import { CharacterRigError } from "./rig.js";

/* ------------------------------------------------------------- vocabularies */

export const HAIR_STYLES = ["short", "bob", "ponytail", "tuft", "none"] as const;
export type HairStyle = (typeof HAIR_STYLES)[number];

export const EAR_STYLES = ["human", "animal-pointed", "animal-round", "none"] as const;
export type EarStyle = (typeof EAR_STYLES)[number];

export const OUTFIT_STYLES = [
  "engineer-vest",
  "explorer-jacket",
  "fox-fur",
  "plain-shirt",
] as const;
export type OutfitStyle = (typeof OUTFIT_STYLES)[number];

export const CHARACTER_EXPRESSIONS = ["neutral", "smile", "grin", "wink"] as const;
export type CharacterExpression = (typeof CHARACTER_EXPRESSIONS)[number];

export const HAND_POSES = ["open", "fist", "point", "wave"] as const;
export type HandPose = (typeof HAND_POSES)[number];

export const MOTION_CHANNEL_PROPERTIES = ["rotation", "offsetX", "offsetY"] as const;
export type MotionChannelProperty = (typeof MOTION_CHANNEL_PROPERTIES)[number];

export const PROP_KINDS = ["pointer-wand", "book", "megaphone", "star-badge"] as const;
export type PropKind = (typeof PROP_KINDS)[number];

/* ---------------------------------------------------------------- contracts */

/** Canonical hex palette. The renderer never invents colours outside this set. */
export interface CharacterPalette {
  readonly skin: string;
  readonly hair: string;
  readonly outfitPrimary: string;
  readonly outfitSecondary: string;
  readonly accent: string;
  readonly eye: string;
  readonly mouth: string;
}

/** Appearance-level proportion multipliers (rendering only; FK is unchanged). */
export interface CharacterProportions {
  readonly heightScale?: number;
  readonly headScale?: number;
  readonly limbScale?: number;
  readonly torsoScale?: number;
}

/** One renderable character. Actions are NOT stored here — they are clips. */
export interface CharacterAppearance {
  readonly id: string;
  readonly rigFamily: RigFamily;
  readonly palette: CharacterPalette;
  readonly proportions: CharacterProportions;
  readonly hairStyle: HairStyle;
  readonly earStyle: EarStyle;
  readonly outfit: OutfitStyle;
  readonly expression: CharacterExpression;
  readonly handPose: HandPose;
}

/** One keyframe of a motion channel. */
export interface MotionKeyframe {
  readonly frame: number;
  readonly value: number;
}

/**
 * One animated bone channel. `rotation` is a delta in degrees added to the
 * bone's rest angle; `offsetX`/`offsetY` shift the bone's attach point in the
 * parent's local frame (the root's offset is a world-space bounce).
 */
export interface MotionChannel {
  readonly bone: string;
  readonly property: MotionChannelProperty;
  readonly keyframes: readonly MotionKeyframe[];
}

/** A reusable action clip, decoupled from any particular appearance. */
export interface MotionClip {
  readonly id: string;
  /** The rig families this clip is authored for. */
  readonly rigFamilies: readonly RigFamily[];
  readonly durationFrames: number;
  readonly loop: boolean;
  readonly channels: readonly MotionChannel[];
}

/** One clip placed on a multi-clip timeline. */
export interface MotionClipSlot {
  readonly clip: MotionClip;
  readonly startFrame: number;
  /** Frames of cross-fade from the previous slot (defaults to the option). */
  readonly blendFrames?: number;
}

/** A prop rigidly bound to a socket. */
export interface PropBinding {
  readonly socket: CharacterSocketId;
  readonly propKind: PropKind;
  readonly scale?: number;
  readonly offsetX?: number;
  readonly offsetY?: number;
}

/**
 * Honest energy-envelope lipsync.
 *
 * `samples` are normalized loudness amplitudes in `[0, 1]`; the evaluator maps
 * the playhead to one sample and opens the mouth by that amount. This is an
 * energy proxy, not phoneme alignment.
 */
export interface EnergyLipsyncCue {
  readonly kind: "energy-amplitude";
  readonly samples: readonly number[];
}

/* ------------------------------------------------------------------ results */

export interface EvaluatedRigBone {
  readonly id: string;
  readonly parent: string | null;
  readonly originX: number;
  readonly originY: number;
  readonly tipX: number;
  readonly tipY: number;
  readonly angleDeg: number;
  readonly length: number;
  readonly width: number;
  readonly role: "torso" | "limb" | "head" | "tail";
}

export interface EvaluatedSocketTransform {
  readonly socket: CharacterSocketId;
  readonly bone: string;
  readonly x: number;
  readonly y: number;
  readonly angleDeg: number;
}

export interface EvaluatedPropPlacement {
  readonly socket: CharacterSocketId;
  readonly propKind: PropKind;
  readonly x: number;
  readonly y: number;
  readonly angleDeg: number;
  readonly scale: number;
}

export interface EvaluatedMultiRigPose {
  readonly rigFamily: RigFamily;
  readonly appearanceId: string;
  readonly frame: number;
  readonly activeClipIds: readonly string[];
  readonly blendWeight: number;
  readonly bones: readonly EvaluatedRigBone[];
  readonly sockets: readonly EvaluatedSocketTransform[];
  readonly props: readonly EvaluatedPropPlacement[];
  readonly mouthOpen: number;
  readonly energy: number;
  readonly blinkClosed: boolean;
  readonly headX: number;
  readonly headY: number;
  readonly headAngleDeg: number;
}

/** Options for {@link evaluateMultiRigPose}. */
export interface EvaluateMultiRigPoseOptions {
  readonly appearance: CharacterAppearance;
  /** Ordered or unordered clip slots; the evaluator sorts deterministically. */
  readonly clips: readonly MotionClipSlot[];
  readonly frame: number;
  /** Default cross-fade window for slots that do not declare one. */
  readonly blendFrames?: number;
  readonly energyLipsync?: EnergyLipsyncCue;
  readonly propBindings?: readonly PropBinding[];
  readonly seed?: number;
}

/* ------------------------------------------------------------------ helpers */

const DEG_TO_RAD = Math.PI / 180;

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(value: number): number {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
}

interface ChannelPose {
  readonly rotations: ReadonlyMap<string, number>;
  readonly offsets: ReadonlyMap<string, { readonly x: number; readonly y: number }>;
}

/**
 * Sample one channel at a local clip frame.
 *
 * Exported because it is the deterministic core of the evaluator and is worth
 * testing directly. Looping clips interpolate from the final keyframe back to
 * the first value at `durationFrames`.
 */
export function sampleMotionChannel(
  channel: MotionChannel,
  localFrame: number,
  durationFrames: number,
  loop: boolean,
): number {
  const keys = [...channel.keyframes].sort((left, right) => left.frame - right.frame);
  if (keys.length === 0) return 0;

  if (loop && durationFrames > 0) {
    const first = keys[0];
    const last = keys[keys.length - 1];
    if (
      first !== undefined &&
      last !== undefined &&
      first.frame === 0 &&
      last.frame < durationFrames
    ) {
      keys.push({ frame: durationFrames, value: first.value });
    }
  }

  const first = keys[0];
  if (first === undefined) return 0;

  let phase: number;
  if (loop && durationFrames > 0) {
    phase = ((localFrame % durationFrames) + durationFrames) % durationFrames;
  } else {
    phase = Math.max(0, Math.min(durationFrames, localFrame));
  }

  if (phase <= first.frame) return first.value;
  const last = keys[keys.length - 1];
  if (last === undefined) return first.value;
  if (phase >= last.frame) return last.value;

  for (let index = 1; index < keys.length; index += 1) {
    const before = keys[index - 1];
    const after = keys[index];
    if (before === undefined || after === undefined) continue;
    if (phase <= after.frame) {
      const span = after.frame - before.frame;
      const t = span <= 0 ? 0 : (phase - before.frame) / span;
      return before.value + (after.value - before.value) * t;
    }
  }
  return last.value;
}

/** Resolve every channel of one clip at one local frame into a channel pose. */
export function resolveClipChannelPose(clip: MotionClip, localFrame: number): ChannelPose {
  const rotations = new Map<string, number>();
  const offsets = new Map<string, { x: number; y: number }>();
  for (const channel of clip.channels) {
    const value = sampleMotionChannel(channel, localFrame, clip.durationFrames, clip.loop);
    if (channel.property === "rotation") {
      rotations.set(channel.bone, value);
      continue;
    }
    const existing = offsets.get(channel.bone) ?? { x: 0, y: 0 };
    if (channel.property === "offsetX") existing.x = value;
    else existing.y = value;
    offsets.set(channel.bone, existing);
  }
  return { rotations, offsets };
}

function blendChannelPoses(
  previous: ChannelPose,
  current: ChannelPose,
  weight: number,
): ChannelPose {
  if (weight >= 1) return current;
  if (weight <= 0) return previous;
  // Bones introduced only by the incoming clip must fade in from the previous
  // pose's implicit zero, not snap to their full value at the first blend step.
  // Seed every current channel scaled by `weight`, then fold in the previous
  // channels with `prev + (curr - prev) * weight` (missing targets default to
  // zero, which also fades out channels the incoming clip no longer drives).
  const rotations = new Map<string, number>();
  for (const [bone, value] of current.rotations) rotations.set(bone, value * weight);
  for (const [bone, value] of previous.rotations) {
    const target = current.rotations.get(bone) ?? 0;
    rotations.set(bone, value + (target - value) * weight);
  }
  const offsets = new Map<string, { x: number; y: number }>();
  for (const [bone, value] of current.offsets) {
    offsets.set(bone, { x: value.x * weight, y: value.y * weight });
  }
  for (const [bone, value] of previous.offsets) {
    const target = current.offsets.get(bone) ?? { x: 0, y: 0 };
    offsets.set(bone, {
      x: value.x + (target.x - value.x) * weight,
      y: value.y + (target.y - value.y) * weight,
    });
  }
  return { rotations, offsets };
}

interface BoneFrame {
  readonly originX: number;
  readonly originY: number;
  readonly angleDeg: number;
}

function computeBoneFrames(rig: RigDefinition, pose: ChannelPose): ReadonlyMap<string, BoneFrame> {
  const defs = new Map(rig.bones.map((bone) => [bone.id, bone]));
  const frames = new Map<string, BoneFrame>();

  const resolve = (id: string, guard: Set<string>): BoneFrame => {
    const existing = frames.get(id);
    if (existing !== undefined) return existing;
    if (guard.has(id)) {
      throw new CharacterRigError(
        "INVALID_RIG_DEFINITION",
        `Rig ${JSON.stringify(rig.family)} has a cyclic bone parent at ${JSON.stringify(id)}.`,
      );
    }
    const def = defs.get(id);
    if (def === undefined) {
      throw new CharacterRigError(
        "INVALID_RIG_DEFINITION",
        `Rig ${JSON.stringify(rig.family)} references unknown bone ${JSON.stringify(id)}.`,
      );
    }
    guard.add(id);
    const delta = pose.rotations.get(def.id) ?? 0;
    const offset = pose.offsets.get(def.id) ?? { x: 0, y: 0 };

    let frame: BoneFrame;
    if (def.parent === null) {
      frame = { originX: offset.x, originY: offset.y, angleDeg: def.restAngleDeg + delta };
    } else {
      const parentDef = defs.get(def.parent);
      if (parentDef === undefined) {
        throw new CharacterRigError(
          "INVALID_RIG_DEFINITION",
          `Rig ${JSON.stringify(rig.family)} bone ${JSON.stringify(id)} has unknown parent ${JSON.stringify(def.parent)}.`,
        );
      }
      const parent = resolve(def.parent, guard);
      const attachX = (def.originX ?? parentDef.length) + offset.x;
      const attachY = (def.originY ?? 0) + offset.y;
      const radians = parent.angleDeg * DEG_TO_RAD;
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      frame = {
        originX: parent.originX + attachX * cos - attachY * sin,
        originY: parent.originY + attachX * sin + attachY * cos,
        angleDeg: parent.angleDeg + def.restAngleDeg + delta,
      };
    }
    guard.delete(id);
    frames.set(id, frame);
    return frame;
  };

  for (const bone of rig.bones) resolve(bone.id, new Set());
  return frames;
}

function normalizeRole(bone: RigDefinition["bones"][number]): EvaluatedRigBone["role"] {
  return bone.role ?? "limb";
}

function evaluateBones(rig: RigDefinition, pose: ChannelPose): readonly EvaluatedRigBone[] {
  const frames = computeBoneFrames(rig, pose);
  return rig.bones.map((bone) => {
    const frame = frames.get(bone.id);
    if (frame === undefined) {
      throw new CharacterRigError(
        "INVALID_RIG_DEFINITION",
        `Rig ${JSON.stringify(rig.family)} could not resolve bone ${JSON.stringify(bone.id)}.`,
      );
    }
    const radians = frame.angleDeg * DEG_TO_RAD;
    return Object.freeze({
      id: bone.id,
      parent: bone.parent,
      originX: round3(frame.originX),
      originY: round3(frame.originY),
      tipX: round3(frame.originX + bone.length * Math.cos(radians)),
      tipY: round3(frame.originY + bone.length * Math.sin(radians)),
      angleDeg: round3(frame.angleDeg),
      length: round3(bone.length),
      width: round3(bone.width ?? 0),
      role: normalizeRole(bone),
    });
  });
}

/**
 * Resolve one socket's world transform from already-evaluated bones.
 *
 * Pure and reusable: the renderer calls it for prop attachment, and tests use
 * it to prove the socket follows the FK chain exactly.
 */
export function resolveSocketTransform(
  rig: RigDefinition,
  bones: readonly EvaluatedRigBone[],
  socketId: CharacterSocketId,
): EvaluatedSocketTransform {
  const socket = rig.sockets.find((candidate) => candidate.id === socketId);
  if (socket === undefined) {
    throw new CharacterRigError(
      "INVALID_PROP_BINDING",
      `Rig ${JSON.stringify(rig.family)} exposes no socket ${JSON.stringify(socketId)}.`,
    );
  }
  const bone = bones.find((candidate) => candidate.id === socket.bone);
  if (bone === undefined) {
    throw new CharacterRigError(
      "INVALID_RIG_DEFINITION",
      `Socket ${JSON.stringify(socketId)} references unevaluated bone ${JSON.stringify(socket.bone)}.`,
    );
  }
  const radians = bone.angleDeg * DEG_TO_RAD;
  const offsetX = socket.offsetX ?? 0;
  const offsetY = socket.offsetY ?? 0;
  return Object.freeze({
    socket: socket.id,
    bone: socket.bone,
    x: round3(bone.originX + offsetX * Math.cos(radians) - offsetY * Math.sin(radians)),
    y: round3(bone.originY + offsetX * Math.sin(radians) + offsetY * Math.cos(radians)),
    angleDeg: round3(bone.angleDeg),
  });
}

/* ---------------------------------------------------------------- evaluator */

function validateAppearance(appearance: CharacterAppearance): RigDefinition {
  if (!isRigFamily(appearance.rigFamily)) {
    throw new CharacterRigError(
      "UNSUPPORTED_RIG_FAMILY",
      `Unsupported rigFamily ${JSON.stringify(appearance.rigFamily)}; expected one of ${RIG_FAMILIES.join(", ")}.`,
    );
  }
  return getRigDefinition(appearance.rigFamily);
}

function validateClipForAppearance(clip: MotionClip, appearance: CharacterAppearance): void {
  if (!clip.rigFamilies.includes(appearance.rigFamily)) {
    throw new CharacterRigError(
      "INCOMPATIBLE_RIG_FAMILY",
      `Motion clip ${JSON.stringify(clip.id)} supports ${clip.rigFamilies.join(", ") || "<none>"} ` +
        `but appearance ${JSON.stringify(appearance.id)} is ${JSON.stringify(appearance.rigFamily)}.`,
    );
  }
  if (!Number.isFinite(clip.durationFrames) || clip.durationFrames <= 0) {
    throw new CharacterRigError(
      "INVALID_TIME",
      `Motion clip ${JSON.stringify(clip.id)} has invalid durationFrames=${clip.durationFrames}.`,
    );
  }
}

function resolveEnergy(cue: EnergyLipsyncCue | undefined, localFrame: number): number | null {
  if (cue === undefined) return null;
  if (cue.kind !== "energy-amplitude") {
    throw new CharacterRigError(
      "INVALID_LIPSYNC_CUE",
      `Unsupported lipsync cue kind ${JSON.stringify(cue.kind)}; only "energy-amplitude" is honest here.`,
    );
  }
  if (cue.samples.length === 0) {
    throw new CharacterRigError(
      "INVALID_LIPSYNC_CUE",
      "Energy lipsync cues need at least one sample.",
    );
  }
  for (const sample of cue.samples) {
    if (!Number.isFinite(sample) || sample < 0 || sample > 1) {
      throw new CharacterRigError(
        "INVALID_LIPSYNC_CUE",
        `Energy lipsync samples must be finite values within [0, 1]; got ${JSON.stringify(sample)}.`,
      );
    }
  }
  const index =
    ((Math.floor(localFrame) % cue.samples.length) + cue.samples.length) % cue.samples.length;
  return cue.samples[index] ?? 0;
}

function restingMouthOpen(expression: CharacterExpression): number {
  switch (expression) {
    case "neutral":
      return 0.06;
    case "grin":
      return 0.22;
    case "wink":
      return 0.14;
    case "smile":
      return 0.12;
  }
}

function resolveProps(
  rig: RigDefinition,
  bones: readonly EvaluatedRigBone[],
  bindings: readonly PropBinding[],
): readonly EvaluatedPropPlacement[] {
  return bindings.map((binding) => {
    if (!(PROP_KINDS as readonly string[]).includes(binding.propKind)) {
      throw new CharacterRigError(
        "INVALID_PROP_BINDING",
        `Unknown propKind ${JSON.stringify(binding.propKind)}; expected one of ${PROP_KINDS.join(", ")}.`,
      );
    }
    if (!(CHARACTER_SOCKET_IDS as readonly string[]).includes(binding.socket)) {
      throw new CharacterRigError(
        "INVALID_PROP_BINDING",
        `Unknown prop socket ${JSON.stringify(binding.socket)}; expected one of ${CHARACTER_SOCKET_IDS.join(", ")}.`,
      );
    }
    const scale = binding.scale ?? 1;
    if (!Number.isFinite(scale) || scale <= 0) {
      throw new CharacterRigError(
        "INVALID_PROP_BINDING",
        `Prop scale must be a finite positive number; got ${JSON.stringify(binding.scale)}.`,
      );
    }
    const offsetX = binding.offsetX ?? 0;
    const offsetY = binding.offsetY ?? 0;
    if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY)) {
      throw new CharacterRigError("INVALID_PROP_BINDING", "Prop offsets must be finite numbers.");
    }
    const socket = resolveSocketTransform(rig, bones, binding.socket);
    return Object.freeze({
      socket: socket.socket,
      propKind: binding.propKind,
      x: round3(socket.x + offsetX),
      y: round3(socket.y + offsetY),
      angleDeg: socket.angleDeg,
      scale: round3(scale),
    });
  });
}

/**
 * Evaluate a deterministic multi-rig pose at one global frame.
 *
 * The clip timeline is sorted by `(startFrame, clip.id)` so input order never
 * changes the result. Actions cross-fade with `smoothstep` over `blendFrames`.
 * Incompatible `(appearance.rigFamily, clip.rigFamilies)` pairs throw a typed
 * `CharacterRigError("INCOMPATIBLE_RIG_FAMILY")`.
 */
export function evaluateMultiRigPose(options: EvaluateMultiRigPoseOptions): EvaluatedMultiRigPose {
  const { appearance, frame } = options;
  const rig = validateAppearance(appearance);
  if (!Number.isFinite(frame) || frame < 0) {
    throw new CharacterRigError("INVALID_TIME", `Invalid frame=${frame}; expected a finite >= 0.`);
  }
  if (options.clips.length === 0) {
    throw new CharacterRigError(
      "UNKNOWN_CLIP",
      `Appearance ${JSON.stringify(appearance.id)} has no motion clip on the timeline.`,
    );
  }

  for (const slot of options.clips) {
    validateClipForAppearance(slot.clip, appearance);
    if (!Number.isFinite(slot.startFrame) || slot.startFrame < 0) {
      throw new CharacterRigError(
        "INVALID_TIME",
        `Clip ${JSON.stringify(slot.clip.id)} has invalid startFrame=${slot.startFrame}.`,
      );
    }
    if (
      slot.blendFrames !== undefined &&
      (!Number.isFinite(slot.blendFrames) || slot.blendFrames < 0)
    ) {
      throw new CharacterRigError(
        "INVALID_TIME",
        `Clip ${JSON.stringify(slot.clip.id)} has invalid blendFrames=${slot.blendFrames}.`,
      );
    }
  }
  if (
    options.blendFrames !== undefined &&
    (!Number.isFinite(options.blendFrames) || options.blendFrames < 0)
  ) {
    throw new CharacterRigError(
      "INVALID_TIME",
      `Invalid blendFrames=${options.blendFrames}; expected a finite >= 0.`,
    );
  }

  const ordered = options.clips
    .map((slot, index) => ({ slot, index }))
    .sort((left, right) => {
      if (left.slot.startFrame !== right.slot.startFrame) {
        return left.slot.startFrame - right.slot.startFrame;
      }
      if (left.slot.clip.id !== right.slot.clip.id) {
        return left.slot.clip.id < right.slot.clip.id ? -1 : 1;
      }
      return left.index - right.index;
    })
    .map((entry) => entry.slot);

  let activeIndex = 0;
  for (let index = 0; index < ordered.length; index += 1) {
    const slot = ordered[index];
    if (slot !== undefined && slot.startFrame <= frame) activeIndex = index;
  }
  const active = ordered[activeIndex];
  if (active === undefined) {
    throw new CharacterRigError("UNKNOWN_CLIP", "No active motion clip could be resolved.");
  }
  const previous = activeIndex > 0 ? ordered[activeIndex - 1] : undefined;
  const activeLocal = Math.max(0, frame - active.startFrame);

  const blendWindow = active.blendFrames ?? options.blendFrames ?? 0;
  const blendWeight =
    previous !== undefined && blendWindow > 0 && activeLocal < blendWindow
      ? smoothstep(activeLocal / blendWindow)
      : 1;

  const activePose = resolveClipChannelPose(active.clip, activeLocal);
  let pose = activePose;
  if (previous !== undefined && blendWeight < 1) {
    const previousLocal = Math.max(0, frame - previous.startFrame);
    const previousPose = resolveClipChannelPose(previous.clip, previousLocal);
    pose = blendChannelPoses(previousPose, activePose, blendWeight);
  }

  // Blink is a pure modulo of the global frame plus a seed offset.
  const seed = options.seed ?? 0;
  const blinkOffset = Math.floor(Math.abs(seed) * 7) % 23;
  const blinkClosed = (Math.floor(frame) + 20 + blinkOffset) % 97 < 3;

  const energy = resolveEnergy(options.energyLipsync, activeLocal);
  const mouthOpen = round3(
    clamp01(energy === null ? restingMouthOpen(appearance.expression) : energy),
  );

  const bones = evaluateBones(rig, pose);
  const sockets = rig.sockets.map((socket) => resolveSocketTransform(rig, bones, socket.id));
  const props = resolveProps(rig, bones, options.propBindings ?? []);

  const headBone = bones.find((bone) => bone.id === "head");
  const headRadians = (headBone?.angleDeg ?? 0) * DEG_TO_RAD;
  const headX = round3(
    (headBone?.originX ?? 0) + (headBone?.length ?? 0) * 0.5 * Math.cos(headRadians),
  );
  const headY = round3(
    (headBone?.originY ?? 0) + (headBone?.length ?? 0) * 0.5 * Math.sin(headRadians),
  );

  return Object.freeze({
    rigFamily: appearance.rigFamily,
    appearanceId: appearance.id,
    frame: round3(frame),
    activeClipIds: Object.freeze(
      previous !== undefined && blendWeight < 1
        ? [previous.clip.id, active.clip.id]
        : [active.clip.id],
    ),
    blendWeight: round3(blendWeight),
    bones: Object.freeze(bones),
    sockets: Object.freeze(sockets),
    props: Object.freeze(props),
    mouthOpen,
    energy: round3(energy ?? 0),
    blinkClosed,
    headX,
    headY,
    headAngleDeg: round3(headBone?.angleDeg ?? 0),
  });
}

// Re-exported for callers that only need the raw definition lookup.
export { getRigDefinition };
export type { CharacterSocketId, RigDefinition, RigFamily };
