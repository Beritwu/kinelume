// M5-02 (RA-22) — multi-rig character contract, FK evaluator and catalog tests.

import { describe, expect, it } from "vitest";

import {
  BUILTIN_CHARACTER_APPEARANCES,
  BUILTIN_MOTION_CLIPS,
  CHARACTER_RIG_FAMILY_V1,
  RIG_DEFINITIONS,
  RIG_FAMILIES,
  CharacterRigError,
  evaluateCharacterPose,
  evaluateMultiRigPose,
  getBuiltinCharacterAppearance,
  getBuiltinMotionClip,
  isCharacterSocketId,
  isRigFamily,
  resolveSocketTransform,
  type CharacterAppearance,
  type EvaluateMultiRigPoseOptions,
  type MotionClipSlot,
  type RigFamily,
} from "./index.js";

function appearanceOf(id: string): CharacterAppearance {
  const appearance = getBuiltinCharacterAppearance(id);
  if (appearance === undefined) throw new Error(`missing appearance ${id}`);
  return appearance;
}

function clipOf(id: string): MotionClipSlot["clip"] {
  const clip = getBuiltinMotionClip(id);
  if (clip === undefined) throw new Error(`missing clip ${id}`);
  return clip;
}

function slot(id: string, startFrame = 0, blendFrames?: number): MotionClipSlot {
  return {
    clip: clipOf(id),
    startFrame,
    ...(blendFrames !== undefined ? { blendFrames } : {}),
  };
}

function captureError(run: () => unknown): CharacterRigError {
  try {
    run();
  } catch (error) {
    if (error instanceof CharacterRigError) return error;
    throw error;
  }
  throw new Error("expected a CharacterRigError");
}

describe("M5-02 multi-rig families", () => {
  it("defines three rig families with a closed, acyclic bone hierarchy", () => {
    expect([...RIG_FAMILIES]).toEqual(["humanoid-adult", "humanoid-child", "quadruped-animal"]);
    for (const family of RIG_FAMILIES) {
      const rig = RIG_DEFINITIONS[family];
      expect(rig.family).toBe(family);
      const ids = new Set(rig.bones.map((bone) => bone.id));
      const roots = rig.bones.filter((bone) => bone.parent === null);
      expect(roots).toHaveLength(1);
      for (const bone of rig.bones) {
        if (bone.parent !== null) expect(ids.has(bone.parent), `${family}:${bone.id}`).toBe(true);
      }
      for (const socket of rig.sockets) {
        expect(ids.has(socket.bone), `${family}:${socket.id}`).toBe(true);
      }
      expect(isRigFamily(family)).toBe(true);
      expect(isCharacterSocketId(rig.sockets[0]?.id)).toBe(true);
    }
    expect(isRigFamily("vm-humanoid-v1")).toBe(false);
    expect(isCharacterSocketId("tail-tip")).toBe(false);
  });

  it("decouples two humanoid appearances from the same shared actions", () => {
    expect(BUILTIN_CHARACTER_APPEARANCES.map((appearance) => appearance.id)).toEqual([
      "adult-engineer",
      "child-explorer",
      "animal-fox",
    ]);
    expect(appearanceOf("adult-engineer").rigFamily).toBe("humanoid-adult");
    expect(appearanceOf("child-explorer").rigFamily).toBe("humanoid-child");
    expect(appearanceOf("animal-fox").rigFamily).toBe("quadruped-animal");

    const humanoidClips = ["wave", "jump-cheer", "walk-cycle"];
    for (const id of humanoidClips) {
      const clip = clipOf(id);
      expect(clip.rigFamilies).toEqual(["humanoid-adult", "humanoid-child"]);
      expect(clip.rigFamilies).not.toContain("quadruped-animal");
    }
    expect(clipOf("hop-play").rigFamilies).toEqual(["quadruped-animal"]);
    expect(clipOf("tail-wag").rigFamilies).toEqual(["quadruped-animal"]);
    expect(getBuiltinMotionClip("nope")).toBeUndefined();
    expect(getBuiltinCharacterAppearance("nope")).toBeUndefined();

    // Both humanoid appearances evaluate the very same clip without changes.
    for (const id of ["adult-engineer", "child-explorer"] as const) {
      const pose = evaluateMultiRigPose({
        appearance: appearanceOf(id),
        clips: [slot("jump-cheer")],
        frame: 12,
      });
      expect(pose.activeClipIds).toEqual(["jump-cheer"]);
      expect(pose.bones.every((bone) => Number.isFinite(bone.originX))).toBe(true);
    }
  });

  it("rejects an incompatible (appearance, clip) pair fail-closed", () => {
    const error = captureError(() =>
      evaluateMultiRigPose({
        appearance: appearanceOf("animal-fox"),
        clips: [slot("wave")],
        frame: 0,
      }),
    );
    expect(error.code).toBe("INCOMPATIBLE_RIG_FAMILY");

    const reverse = captureError(() =>
      evaluateMultiRigPose({
        appearance: appearanceOf("child-explorer"),
        clips: [slot("hop-play")],
        frame: 0,
      }),
    );
    expect(reverse.code).toBe("INCOMPATIBLE_RIG_FAMILY");
  });

  it("fails closed on unknown rig family, bad cue samples and bad prop bindings", () => {
    const alien = {
      ...appearanceOf("adult-engineer"),
      rigFamily: "alien" as RigFamily,
    } satisfies CharacterAppearance;
    expect(
      captureError(() =>
        evaluateMultiRigPose({ appearance: alien, clips: [slot("wave")], frame: 0 }),
      ).code,
    ).toBe("UNSUPPORTED_RIG_FAMILY");

    expect(
      captureError(() =>
        evaluateMultiRigPose({
          appearance: appearanceOf("adult-engineer"),
          clips: [slot("wave")],
          frame: 0,
          energyLipsync: { kind: "energy-amplitude", samples: [1.4] },
        }),
      ).code,
    ).toBe("INVALID_LIPSYNC_CUE");

    expect(
      captureError(() =>
        evaluateMultiRigPose({
          appearance: appearanceOf("adult-engineer"),
          clips: [slot("wave")],
          frame: 0,
          propBindings: [{ socket: "tail-tip" as never, propKind: "book" }],
        }),
      ).code,
    ).toBe("INVALID_PROP_BINDING");
  });
});

describe("M5-02 deterministic FK, blending, sockets and lipsync", () => {
  function baseOptions(
    overrides: Partial<EvaluateMultiRigPoseOptions> = {},
  ): EvaluateMultiRigPoseOptions {
    return {
      appearance: appearanceOf("adult-engineer"),
      clips: [slot("wave")],
      frame: 0,
      ...overrides,
    };
  }

  it("computes exact forward kinematics at the rest pose", () => {
    const pose = evaluateMultiRigPose(baseOptions());
    const pelvis = pose.bones.find((bone) => bone.id === "pelvis");
    const spine = pose.bones.find((bone) => bone.id === "spine");
    expect(pelvis).toMatchObject({ originX: 0, originY: 0 });
    // Spine rests at -90deg (up) and attaches at the pelvis origin.
    expect(spine?.originX).toBe(0);
    expect(spine?.originY).toBe(0);
    expect(spine?.tipX).toBe(0);
    expect(spine?.tipY).toBe(-42);
    expect(spine?.angleDeg).toBe(-90);
  });

  it("keeps the humanoid neck and head upright above the torso at rest", () => {
    const pose = evaluateMultiRigPose(baseOptions());
    const neck = pose.bones.find((bone) => bone.id === "neck");
    const head = pose.bones.find((bone) => bone.id === "head");
    // Rest angles accumulate: spine(-90) + neck(0) + head(0) stays upright,
    // rather than folding the head to -270deg (= +90deg) into the torso.
    expect(neck?.angleDeg).toBe(-90);
    expect(head?.angleDeg).toBe(-90);

    const adultTop = resolveSocketTransform(
      RIG_DEFINITIONS["humanoid-adult"],
      pose.bones,
      "head-top",
    );
    expect(adultTop.y).toBeLessThan(head?.originY ?? 0);
    expect(adultTop.y).toBeCloseTo(head?.tipY ?? 0, 6);

    const childPose = evaluateMultiRigPose(
      baseOptions({ appearance: appearanceOf("child-explorer") }),
    );
    const childHead = childPose.bones.find((bone) => bone.id === "head");
    const childTop = resolveSocketTransform(
      RIG_DEFINITIONS["humanoid-child"],
      childPose.bones,
      "head-top",
    );
    // The scaled child rig's head-top anchor lands exactly on its head tip.
    expect(childTop.x).toBeCloseTo(childHead?.tipX ?? 0, 6);
    expect(childTop.y).toBeCloseTo(childHead?.tipY ?? 0, 6);
    expect(childTop.y).toBeLessThan(childHead?.originY ?? 0);
  });

  it("fades in bones that only the incoming clip animates instead of snapping", () => {
    const timeline: readonly MotionClipSlot[] = [slot("wave", 0), slot("jump-cheer", 18, 6)];
    const blended = evaluateMultiRigPose(baseOptions({ clips: timeline, frame: 19 }));
    expect(blended.blendWeight).toBeGreaterThan(0);
    expect(blended.blendWeight).toBeLessThan(0.2);

    const wavePose = evaluateMultiRigPose(baseOptions({ clips: [slot("wave")], frame: 19 }));
    const jumpPose = evaluateMultiRigPose(
      baseOptions({ clips: [slot("jump-cheer", 18)], frame: 19 }),
    );
    const weight = blended.blendWeight;

    const blendedLeft = blended.bones.find((bone) => bone.id === "upper-arm-left");
    const waveLeft = wavePose.bones.find((bone) => bone.id === "upper-arm-left");
    const jumpLeft = jumpPose.bones.find((bone) => bone.id === "upper-arm-left");
    // `upper-arm-left` is animated ONLY by the incoming `jump-cheer` clip; at an
    // early blend it must stay near the outgoing pose, not snap to 100%.
    expect(Math.abs((blendedLeft?.angleDeg ?? 0) - (jumpLeft?.angleDeg ?? 0))).toBeGreaterThan(100);
    expect(blendedLeft?.angleDeg).toBeCloseTo(
      (waveLeft?.angleDeg ?? 0) + ((jumpLeft?.angleDeg ?? 0) - (waveLeft?.angleDeg ?? 0)) * weight,
      1,
    );

    // Same contract for `pelvis.offsetY`: the only pelvis channel comes from
    // `jump-cheer`, so its contribution must be scaled by the blend weight.
    const blendedPelvis = blended.bones.find((bone) => bone.id === "pelvis");
    const wavePelvis = wavePose.bones.find((bone) => bone.id === "pelvis");
    const jumpPelvis = jumpPose.bones.find((bone) => bone.id === "pelvis");
    expect(Math.abs(blendedPelvis?.originY ?? 0)).toBeLessThan(1);
    expect(blendedPelvis?.originY).toBeCloseTo(
      (wavePelvis?.originY ?? 0) +
        ((jumpPelvis?.originY ?? 0) - (wavePelvis?.originY ?? 0)) * weight,
      2,
    );
  });

  it("cross-fades clips with smoothstep and settles exactly on each endpoint", () => {
    const timeline: readonly MotionClipSlot[] = [slot("wave", 0), slot("jump-cheer", 18, 6)];
    const atStart = evaluateMultiRigPose(baseOptions({ clips: timeline, frame: 18 }));
    const pureWave = evaluateMultiRigPose(baseOptions({ clips: [slot("wave")], frame: 18 }));
    expect(atStart.blendWeight).toBe(0);
    expect(atStart.activeClipIds).toEqual(["wave", "jump-cheer"]);
    expect(atStart.bones).toEqual(pureWave.bones);

    const atBlended = evaluateMultiRigPose(baseOptions({ clips: timeline, frame: 21 }));
    expect(atBlended.blendWeight).toBeCloseTo(0.5, 6);
    expect(atBlended.activeClipIds).toEqual(["wave", "jump-cheer"]);

    const settled = evaluateMultiRigPose(baseOptions({ clips: timeline, frame: 24 }));
    const pureJump = evaluateMultiRigPose(
      baseOptions({ clips: [slot("jump-cheer", 18)], frame: 24 }),
    );
    expect(settled.blendWeight).toBe(1);
    expect(settled.activeClipIds).toEqual(["jump-cheer"]);
    expect(settled.bones).toEqual(pureJump.bones);
  });

  it("resolves the prop socket world transform exactly", () => {
    const options = baseOptions({
      appearance: appearanceOf("animal-fox"),
      clips: [slot("hop-play")],
      frame: 12,
      propBindings: [{ socket: "collar", propKind: "star-badge" }],
    });
    const pose = evaluateMultiRigPose(options);
    const socket = resolveSocketTransform(
      RIG_DEFINITIONS["quadruped-animal"],
      pose.bones,
      "collar",
    );
    expect(pose.props).toHaveLength(1);
    expect(pose.props[0]).toMatchObject({
      socket: "collar",
      propKind: "star-badge",
      x: socket.x,
      y: socket.y,
      angleDeg: socket.angleDeg,
      scale: 1,
    });

    const later = evaluateMultiRigPose({ ...options, frame: 0 });
    expect(later.props[0]?.y).not.toBe(pose.props[0]?.y);
  });

  it("drives the mouth from honest energy-amplitude samples", () => {
    const cue = { kind: "energy-amplitude" as const, samples: [0.25, 0.75] };
    const first = evaluateMultiRigPose(baseOptions({ frame: 0, energyLipsync: cue }));
    const second = evaluateMultiRigPose(baseOptions({ frame: 1, energyLipsync: cue }));
    expect(first.energy).toBe(0.25);
    expect(first.mouthOpen).toBe(0.25);
    expect(second.energy).toBe(0.75);
    expect(second.mouthOpen).toBe(0.75);
  });

  it("is 100% deterministic across random seek order", () => {
    const options: EvaluateMultiRigPoseOptions = {
      appearance: appearanceOf("child-explorer"),
      clips: [slot("wave", 0), slot("jump-cheer", 18, 6)],
      frame: 0,
      blendFrames: 4,
      energyLipsync: { kind: "energy-amplitude", samples: [0.1, 0.5, 0.9, 0.4] },
      propBindings: [{ socket: "collar", propKind: "star-badge", scale: 1.2 }],
      seed: 7,
    };
    const frames = [0, 12, 24] as const;
    const forward = new Map<number, string>();
    for (const frame of frames) {
      forward.set(frame, JSON.stringify(evaluateMultiRigPose({ ...options, frame })));
    }
    const reverse = new Map<number, string>();
    for (const frame of [24, 0, 12] as const) {
      reverse.set(frame, JSON.stringify(evaluateMultiRigPose({ ...options, frame })));
    }
    for (const frame of frames) {
      expect(reverse.get(frame)).toBe(forward.get(frame));
    }
    expect(new Set(forward.values()).size).toBe(3);
  });

  it("keeps the legacy vm-humanoid-v1 pilot 100% backward-compatible", () => {
    const props = {
      width: 640,
      height: 360,
      rigFamily: CHARACTER_RIG_FAMILY_V1,
      look: "presenter-slate" as const,
      action: "wave" as const,
    };
    const pose = evaluateCharacterPose(props, 0, 30);
    expect(pose.rightUpperArmDeg).toBe(-128);
    expect(pose.torsoBobPx).toBe(0);
    expect(pose.mouthOpen).toBe(0.35);
    expect(pose.blinkClosed).toBe(false);
    expect(evaluateCharacterPose(props, 0, 30)).toEqual(pose);
    // The multi-rig ids do not leak into the legacy pilot.
    expect(BUILTIN_MOTION_CLIPS.some((clip) => clip.id === "point")).toBe(false);
  });
});
