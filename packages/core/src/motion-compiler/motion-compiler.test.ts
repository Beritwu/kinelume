// M4-02 `motion-compiler` — deterministic baking unit tests.
//
// Pins the acceptance properties:
//   - exact frame-indexed boundary values,
//   - spring overshoot & settling,
//   - floor contact / restitution for bounce,
//   - order-independent random seek,
//   - closed-schema-valid compiled `VectorNodeAnimation`s.

import { describe, expect, it } from "vitest";

import { evaluateNodeTransform, validateVectorSceneData } from "../vector-scene/contract.js";
import {
  bakePhysicsBounceTrack,
  bakeSpringTrack,
  compileMotionPlanToVectorAnimation,
  evaluateBakedTrack,
  evaluateMotionClip,
} from "./index.js";
import type { BakedMotionTrack, MotionBakePlan } from "./contract.js";

const SPRING = {
  from: 0,
  to: 100,
  stiffness: 200,
  damping: 12,
  mass: 1,
  fps: 30,
  durationFrames: 90,
} as const;

const BOUNCE = {
  from: 100,
  to: 0,
  gravity: 980,
  restitution: 0.5,
  fps: 30,
  durationFrames: 120,
} as const;

function sampleFrames(track: BakedMotionTrack, frames: readonly number[]): number[] {
  return frames.map((frame) => evaluateBakedTrack(track, frame));
}

describe("bakeSpringTrack", () => {
  it("bakes an exact per-frame table with deterministic boundaries", () => {
    const track = bakeSpringTrack(SPRING);
    expect(track.kind).toBe("spring");
    expect(track.values).toHaveLength(SPRING.durationFrames + 1);
    expect(track.values[0]).toBe(0);
    expect(track.durationMs).toBe(3000);
    expect(track.keyframes).toHaveLength(track.values.length);
    expect(track.keyframes[0]).toEqual({ frame: 0, value: 0, ease: "linear" });
  });

  it("overshoots an underdamped spring and then settles exactly on target", () => {
    const track = bakeSpringTrack(SPRING);
    expect(track.overshoot).toBeGreaterThan(10);
    expect(track.peakValue).toBeGreaterThan(100);
    expect(track.settledAtFrame).not.toBeNull();
    const settled = track.settledAtFrame;
    expect(settled).not.toBeNull();
    if (settled === null) return;
    expect(track.values[settled]).toBe(100);
    expect(track.values[track.values.length - 1]).toBe(100);
  });

  it("settles a critically damped spring without overshoot", () => {
    const critical = bakeSpringTrack({
      ...SPRING,
      damping: 2 * Math.sqrt(SPRING.stiffness * 1),
      durationFrames: 120,
    });
    expect(critical.overshoot).toBeLessThan(0.5);
    expect(critical.settledAtFrame).not.toBeNull();
    expect(critical.values[critical.values.length - 1]).toBe(100);
  });

  it("is exactly reproducible across independent bakes", () => {
    const first = bakeSpringTrack(SPRING);
    const second = bakeSpringTrack(SPRING);
    expect(second.values).toEqual(first.values);
    expect(second.keyframes).toEqual(first.keyframes);
    expect(second.settledAtFrame).toBe(first.settledAtFrame);
    expect(second.overshoot).toBe(first.overshoot);
  });

  it("never settles when the duration is too short", () => {
    const track = bakeSpringTrack({ ...SPRING, durationFrames: 3 });
    expect(track.settledAtFrame).toBeNull();
    expect(track.values[track.values.length - 1]).not.toBe(100);
  });

  it("rejects invalid physics parameters", () => {
    expect(() => bakeSpringTrack({ ...SPRING, stiffness: 0 })).toThrow(RangeError);
    expect(() => bakeSpringTrack({ ...SPRING, damping: -1 })).toThrow(RangeError);
    expect(() => bakeSpringTrack({ ...SPRING, mass: 0 })).toThrow(RangeError);
    expect(() => bakeSpringTrack({ ...SPRING, fps: 0 })).toThrow(RangeError);
    expect(() => bakeSpringTrack({ ...SPRING, durationFrames: 1.5 })).toThrow(RangeError);
    expect(() => bakeSpringTrack({ ...SPRING, to: Number.NaN })).toThrow(RangeError);
  });
});

describe("bakePhysicsBounceTrack", () => {
  it("falls under gravity and respects the floor", () => {
    const track = bakePhysicsBounceTrack(BOUNCE);
    expect(track.kind).toBe("bounce");
    expect(track.values).toHaveLength(BOUNCE.durationFrames + 1);
    expect(track.values[0]).toBe(100);
    for (const value of track.values) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(100);
    }
    expect(track.overshoot).toBe(0);
  });

  it("bounces with restitution and settles exactly on the floor", () => {
    const track = bakePhysicsBounceTrack(BOUNCE);
    expect(track.bounceCount).toBeGreaterThanOrEqual(2);
    expect(track.settledAtFrame).not.toBeNull();
    expect(track.values[track.values.length - 1]).toBe(0);
    const settled = track.settledAtFrame;
    if (settled !== null) expect(track.values[settled]).toBe(0);
  });

  it("is exactly reproducible across independent bakes", () => {
    const first = bakePhysicsBounceTrack(BOUNCE);
    const second = bakePhysicsBounceTrack(BOUNCE);
    expect(second.values).toEqual(first.values);
    expect(second.bounceCount).toBe(first.bounceCount);
    expect(second.settledAtFrame).toBe(first.settledAtFrame);
  });

  it("rests immediately when the body starts on the floor", () => {
    const track = bakePhysicsBounceTrack({ ...BOUNCE, from: 0, to: 0, durationFrames: 30 });
    expect(track.settledAtFrame).toBe(0);
    expect(track.bounceCount).toBe(0);
    expect(track.values.every((value) => value === 0)).toBe(true);
  });

  it("rejects invalid bounce parameters", () => {
    expect(() => bakePhysicsBounceTrack({ ...BOUNCE, gravity: 0 })).toThrow(RangeError);
    expect(() => bakePhysicsBounceTrack({ ...BOUNCE, restitution: 1.5 })).toThrow(RangeError);
    expect(() => bakePhysicsBounceTrack({ ...BOUNCE, restitution: -0.1 })).toThrow(RangeError);
  });
});

describe("evaluateBakedTrack", () => {
  const track = bakeSpringTrack(SPRING);

  it("returns the exact baked sample at integer frames", () => {
    for (const frame of [0, 1, 17, 45, 89, 90]) {
      expect(evaluateBakedTrack(track, frame)).toBe(track.values[frame]);
    }
  });

  it("is random-seek deterministic regardless of query order", () => {
    const frames = [0, 17, 45, 90, 72];
    const forward = sampleFrames(track, frames);
    const shuffled = sampleFrames(track, [45, 90, 0, 72, 17]);
    const reordered = new Map<number, number>();
    for (let index = 0; index < frames.length; index += 1) {
      const frame = frames[index];
      const value = shuffled[index];
      if (frame !== undefined && value !== undefined) reordered.set(frame, value);
    }
    for (let index = 0; index < frames.length; index += 1) {
      const frame = frames[index];
      const value = forward[index];
      if (frame !== undefined) expect(evaluateBakedTrack(track, frame)).toBe(value);
    }
    expect([...reordered.values()]).toEqual(expect.arrayContaining(forward));
  });

  it("clamps negative and out-of-range frames", () => {
    expect(evaluateBakedTrack(track, -100)).toBe(track.values[0]);
    expect(evaluateBakedTrack(track, 10_000)).toBe(track.values[track.values.length - 1]);
  });

  it("linearly interpolates fractional frames", () => {
    const lower = track.values[10] ?? 0;
    const upper = track.values[11] ?? 0;
    expect(evaluateBakedTrack(track, 10.5)).toBeCloseTo((lower + upper) / 2, 6);
  });

  it("exposes the spec-aligned evaluateMotionClip alias", () => {
    expect(evaluateMotionClip(track, 45)).toBe(evaluateBakedTrack(track, 45));
  });

  it("rejects non-finite frames", () => {
    expect(() => evaluateBakedTrack(track, Number.NaN)).toThrow(RangeError);
  });
});

describe("compileMotionPlanToVectorAnimation", () => {
  const plan: MotionBakePlan = {
    fps: 30,
    durationFrames: 45,
    staggerFrames: 3,
    loopFrames: 45,
    direction: "alternate",
    channels: [
      {
        kind: "spring",
        target: "tx",
        from: 0,
        to: 120,
        stiffness: 180,
        damping: 20,
      },
      {
        kind: "bounce",
        target: "ty",
        from: 60,
        to: 0,
        gravity: 900,
        restitution: 0.4,
      },
    ],
  };

  it("compiles spring and bounce channels into a validated animation", () => {
    const animation = compileMotionPlanToVectorAnimation(plan);
    expect(Array.isArray(animation.tx)).toBe(true);
    expect(Array.isArray(animation.ty)).toBe(true);
    expect(animation.loopFrames).toBe(45);
    expect(animation.direction).toBe("alternate");

    const tx = animation.tx as readonly { frame: number; value: number }[];
    expect(tx.length).toBeLessThanOrEqual(32);
    expect(tx[0]?.frame).toBe(0);
    expect(tx[tx.length - 1]?.frame).toBe(45);
    expect(tx[tx.length - 1]?.value).toBeGreaterThan(90);

    const ty = animation.ty as readonly { frame: number; value: number }[];
    expect(ty[0]).toMatchObject({ frame: 0, value: 60 });
    // Channel index 1 is staggered by `staggerFrames`.
    expect(ty.find((keyframe) => keyframe.frame === 3)?.value).toBe(60);

    const validation = validateVectorSceneData({
      viewBoxWidth: 10,
      viewBoxHeight: 10,
      nodes: [{ id: "motion", kind: "group", animate: animation }],
    });
    expect(validation.valid).toBe(true);
  });

  it("produces a deterministic animation that evaluates identically on seek", () => {
    const animation = compileMotionPlanToVectorAnimation(plan);
    const node = { id: "motion", kind: "group" as const, animate: animation };
    const forward = [0, 17, 45].map((frame) => evaluateNodeTransform(node, frame));
    const shuffled = [45, 0, 17].map((frame) => evaluateNodeTransform(node, frame));
    expect(shuffled[1]).toEqual(forward[0]);
    expect(shuffled[2]).toEqual(forward[1]);
    expect(shuffled[0]).toEqual(forward[2]);
  });

  it("keeps every frame as a keyframe for short plans", () => {
    const shortPlan: MotionBakePlan = {
      fps: 30,
      durationFrames: 12,
      channels: [
        { kind: "spring", target: "scale", from: 1, to: 1.4, stiffness: 200, damping: 18 },
      ],
    };
    const animation = compileMotionPlanToVectorAnimation(shortPlan);
    const scale = animation.scale as readonly { frame: number }[];
    expect(scale).toHaveLength(13);
    expect(scale[scale.length - 1]?.frame).toBe(12);
  });

  it("applies channel clamps", () => {
    const clamped: MotionBakePlan = {
      fps: 30,
      durationFrames: 30,
      channels: [
        {
          kind: "spring",
          target: "opacity",
          from: 0,
          to: 2,
          stiffness: 220,
          damping: 14,
          clamp: [0, 1],
        },
      ],
    };
    const animation = compileMotionPlanToVectorAnimation(clamped);
    const opacity = animation.opacity as readonly { value: number }[];
    expect(opacity.every((keyframe) => keyframe.value <= 1 && keyframe.value >= 0)).toBe(true);
  });

  it("rejects empty plans, duplicate targets and invalid offsets", () => {
    expect(() => compileMotionPlanToVectorAnimation({ ...plan, channels: [] })).toThrow(RangeError);
    expect(() =>
      compileMotionPlanToVectorAnimation({
        ...plan,
        channels: [
          { kind: "spring", target: "tx", to: 1, stiffness: 100, damping: 10 },
          { kind: "spring", target: "tx", to: 2, stiffness: 100, damping: 10 },
        ],
      }),
    ).toThrow(/duplicate/);
    expect(() =>
      compileMotionPlanToVectorAnimation({
        ...plan,
        channels: [
          { kind: "spring", target: "tx", to: 1, stiffness: 100, damping: 10, offsetFrames: -2 },
        ],
      }),
    ).toThrow(RangeError);
    expect(() => compileMotionPlanToVectorAnimation({ ...plan, fps: 0 })).toThrow(RangeError);
  });
});
