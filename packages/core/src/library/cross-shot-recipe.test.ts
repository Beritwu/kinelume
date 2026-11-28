// M5-02 (RA-22) — Cross-Shot multi-shot recipe validator/materializer tests.

import { describe, expect, it } from "vitest";

import {
  CrossShotRecipeError,
  materializeCrossShotRecipe,
  validateCrossShotRecipe,
  type CrossShotRecipeContent,
  type LibraryDependencyRef,
  type LibraryDependencyRole,
} from "./index.js";

function dep(ref: string, role: LibraryDependencyRole = "asset"): LibraryDependencyRef {
  return { ref, scope: { kind: "global" }, role, license: "CC0-1.0" };
}

function recipe(overrides: Partial<CrossShotRecipeContent> = {}): CrossShotRecipeContent {
  return {
    recipeId: "launch-teaser",
    title: "Launch teaser",
    parameters: [
      { name: "headline", type: "string", required: true },
      { name: "accent", type: "color" },
    ],
    dependencies: [dep("font-a", "font")],
    shots: [
      {
        shotId: "intro",
        durationFrames: 30,
        capabilities: ["vcg.type.kinetic", "vcg.character.rig"],
        transitionOut: { toShotId: "body", kind: "crossfade", overlapFrames: 6 },
        parameters: { headline: "Hello" },
        dependencies: [dep("audio-b", "audio")],
      },
      {
        shotId: "body",
        durationFrames: 45,
        capabilities: ["vcg.chart.animated"],
        transitionOut: { toShotId: "outro", kind: "whip-pan", overlapFrames: 3 },
        parameters: { headline: "Data" },
      },
      {
        shotId: "outro",
        durationFrames: 15,
        capabilities: ["vcg.art.cel-anime"],
        dependencies: [dep("font-a", "font"), dep("image-c", "image")],
      },
    ],
    ...overrides,
  };
}

function firstIssueCode(recipeValue: unknown): string | undefined {
  const result = validateCrossShotRecipe(recipeValue);
  expect(result.valid).toBe(false);
  return result.issues[0]?.code;
}

describe("M5-02 cross-shot recipe validation", () => {
  it("accepts the closed-schema pilot recipe", () => {
    const result = validateCrossShotRecipe(recipe());
    expect(result).toEqual({ valid: true, issues: [] });
  });

  it("fails closed on unknown keys, duplicate shots, bad durations and transitions", () => {
    expect(firstIssueCode({ ...recipe(), surprise: true })).toBe("CROSS_SHOT_UNDECLARED_KEY");

    const duplicateShot = {
      shotId: "intro",
      durationFrames: 10,
      capabilities: ["vcg.type.kinetic"],
    };
    expect(
      firstIssueCode({
        ...recipe(),
        shots: [duplicateShot, { ...duplicateShot }],
      }),
    ).toBe("CROSS_SHOT_DUPLICATE_SHOT_ID");

    const badDuration = recipe();
    expect(
      firstIssueCode({
        ...badDuration,
        shots: [{ ...badDuration.shots[0], durationFrames: 0 }, badDuration.shots[1]],
      }),
    ).toBe("CROSS_SHOT_INVALID_DURATION");

    const lastTransition = recipe();
    expect(
      firstIssueCode({
        ...lastTransition,
        shots: [
          lastTransition.shots[0],
          {
            ...lastTransition.shots[1],
            transitionOut: { toShotId: "intro", kind: "crossfade", overlapFrames: 2 },
          },
        ],
      }),
    ).toBe("CROSS_SHOT_INVALID_TRANSITION");

    const mismatched = recipe();
    expect(
      firstIssueCode({
        ...mismatched,
        shots: [
          {
            ...mismatched.shots[0],
            transitionOut: { toShotId: "outro", kind: "crossfade", overlapFrames: 2 },
          },
          mismatched.shots[1],
        ],
      }),
    ).toBe("CROSS_SHOT_INVALID_TRANSITION");

    expect(
      firstIssueCode({
        ...recipe(),
        shots: [{ ...recipe().shots[0], capabilities: ["<script>alert(1)</script>"] }],
      }),
    ).toBe("CROSS_SHOT_INVALID_CAPABILITY");

    const unknownShotParameter = recipe();
    expect(
      firstIssueCode({
        ...unknownShotParameter,
        shots: [
          { ...unknownShotParameter.shots[0], parameters: { nope: 1 } },
          unknownShotParameter.shots[1],
        ],
      }),
    ).toBe("CROSS_SHOT_INVALID_PARAMETER");
  });
});

describe("M5-02 cross-shot materialization", () => {
  it("preserves order, durations, transitions, parameters and stable ids", () => {
    const plan = materializeCrossShotRecipe(
      recipe(),
      { accent: "#38bdf8" },
      {
        baseGroupId: "grp-launch",
      },
    );

    expect(plan.recipeId).toBe("launch-teaser");
    expect(plan.totalDurationFrames).toBe(90);
    expect(plan.shots.map((shot) => shot.shotId)).toEqual(["intro", "body", "outro"]);
    expect(plan.shots.map((shot) => shot.startFrame)).toEqual([0, 30, 75]);
    expect(plan.shots.map((shot) => shot.endFrame)).toEqual([30, 75, 90]);
    expect(plan.shots.map((shot) => shot.groupId)).toEqual([
      "grp-launch--intro",
      "grp-launch--body",
      "grp-launch--outro",
    ]);
    expect(plan.shots[0]?.instanceIds).toEqual(["grp-launch--intro--0", "grp-launch--intro--1"]);
    expect(plan.shots[0]?.capabilities[1]).toEqual({
      capabilityId: "vcg.character.rig",
      instanceId: "grp-launch--intro--1",
    });
    expect(plan.shots[0]?.transitionOut).toEqual({
      toShotId: "body",
      kind: "crossfade",
      overlapFrames: 6,
    });
    expect(plan.shots[1]?.transitionOut).toEqual({
      toShotId: "outro",
      kind: "whip-pan",
      overlapFrames: 3,
    });
    expect(plan.shots[2]?.transitionOut).toBeNull();
    expect(plan.shots[0]?.parameters).toEqual({ headline: "Hello", accent: "#38bdf8" });
    expect(plan.shots[2]?.parameters).toEqual({ accent: "#38bdf8" });
  });

  it("computes a declaration-ordered dependency closure with no duplicates", () => {
    const plan = materializeCrossShotRecipe(recipe(), {}, { baseGroupId: "grp-launch" });
    expect(plan.dependencies.map((dependency) => dependency.ref)).toEqual([
      "font-a",
      "audio-b",
      "image-c",
    ]);
    expect(plan.shots.map((shot) => shot.dependencies)).toEqual([
      ["audio-b"],
      [],
      ["font-a", "image-c"],
    ]);
  });

  it("is deterministic and honours a non-zero start frame", () => {
    const first = materializeCrossShotRecipe(
      recipe(),
      { accent: "#38bdf8" },
      {
        baseGroupId: "grp-launch",
        startFrame: 12,
      },
    );
    const second = materializeCrossShotRecipe(
      recipe(),
      { accent: "#38bdf8" },
      {
        baseGroupId: "grp-launch",
        startFrame: 12,
      },
    );
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.shots.map((shot) => shot.startFrame)).toEqual([12, 42, 87]);
    expect(first.totalDurationFrames).toBe(90);
  });

  it("fails closed on invalid recipes, overrides and base group ids", () => {
    const invalidRecipe = { ...recipe(), shots: [] };
    expect(() =>
      materializeCrossShotRecipe(invalidRecipe, {}, { baseGroupId: "grp" }),
    ).toThrowError(CrossShotRecipeError);
    try {
      materializeCrossShotRecipe(invalidRecipe, {}, { baseGroupId: "grp" });
    } catch (error) {
      expect((error as CrossShotRecipeError).code).toBe("INVALID_RECIPE");
    }

    try {
      materializeCrossShotRecipe(recipe(), { nope: 1 }, { baseGroupId: "grp" });
    } catch (error) {
      expect((error as CrossShotRecipeError).code).toBe("INVALID_PARAMETER_OVERRIDE");
    }

    try {
      materializeCrossShotRecipe(recipe(), {}, { baseGroupId: "../escape" });
    } catch (error) {
      expect((error as CrossShotRecipeError).code).toBe("INVALID_BASE_GROUP_ID");
    }
  });
});
