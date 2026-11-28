// M6-01 `@motion/core/shorthand-dsl` — pure expander tests.
//
// Pins:
//   - closed-schema failure for unknown/invalid keys;
//   - curve alias -> canonical params;
//   - parent stagger -> exact per-child frames;
//   - semantic layouts -> exact pixel boxes across 16:9 / 9:16 / 1:1;
//   - narration -> exact duration and `@word:` cue frames with visual lead.

import { describe, expect, it } from "vitest";

import {
  ShorthandMacroError,
  expandShotMacro,
  type ExpandedShotMacro,
  type ShotMacro,
} from "./index.js";

function capture(fn: () => unknown): unknown {
  try {
    fn();
    return null;
  } catch (error) {
    return error;
  }
}

function expectShorthandError(
  fn: () => unknown,
  code: ShorthandMacroError["code"],
  path?: string,
): void {
  const error = capture(fn);
  expect(error).toBeInstanceOf(ShorthandMacroError);
  const typed = error as ShorthandMacroError;
  expect(typed.code).toBe(code);
  if (path !== undefined) expect(typed.path).toBe(path);
}

describe("expandShotMacro — canonical output", () => {
  const macro: ShotMacro = {
    aspect: "16:9",
    stylePack: "brand-a",
    narration: {
      text: "缩短视频",
      locale: "zh",
      paddingFrames: [2, 3],
      totalDurationMs: 1000,
    },
    enter: { preset: "rise-fade", staggerFrames: 3, durationFrames: 10, curve: "spring.snappy" },
    layers: [
      {
        id: "headline",
        use: "content.text",
        region: "center-stage",
        slots: { text: "Hello" },
      },
      { id: "logo", use: "library:brand-logo", region: "right-card" },
    ],
  };

  it("derives duration, boxes, frames, pins and canonical curves", () => {
    const expanded = expandShotMacro(macro);
    expect(expanded.width).toBe(1920);
    expect(expanded.height).toBe(1080);
    expect(expanded.aspect).toBe("16:9");
    expect(expanded.stylePack).toBe("brand-a");
    expect(expanded.durationInFrames).toBe(35);

    expect(expanded.narration).toMatchObject({
      text: "缩短视频",
      locale: "zh",
      durationInFrames: 30,
      paddingFrames: [2, 3],
      source: "estimated-alignment",
      wordCount: 4,
    });

    const [headline, logo] = expanded.layers;
    expect(headline?.id).toBe("headline");
    expect(headline?.use).toEqual({ kind: "capability", capabilityId: "content.text" });
    expect(headline?.box).toEqual({ x: 384, y: 270, width: 1152, height: 540 });
    expect(headline?.startFrame).toBe(0);
    expect(headline?.endFrame).toBe(10);
    expect(headline?.preset).toBe("rise-fade");
    expect(headline?.curve).toEqual({ kind: "spring", stiffness: 320, damping: 24, mass: 1 });
    expect(headline?.slots).toEqual({ text: "Hello" });

    expect(logo?.use).toEqual({ kind: "library-item", itemId: "brand-logo" });
    expect(logo?.box).toEqual({ x: 960, y: 0, width: 960, height: 1080 });
    expect(logo?.startFrame).toBe(3);
    expect(logo?.endFrame).toBe(13);
  });

  it("is deterministic across repeated calls", () => {
    expect(expandShotMacro(macro)).toEqual(expandShotMacro(macro));
  });

  it("lets an explicit longer duration win and spans full duration without enter", () => {
    const expanded = expandShotMacro({ ...macro, durationInFrames: 60 });
    expect(expanded.durationInFrames).toBe(60);
    const noEnter: ShotMacro = {
      layers: [{ id: "a", use: "content.text" }],
      durationInFrames: 60,
    };
    const plain = expandShotMacro(noEnter);
    expect(plain.layers[0]?.startFrame).toBe(0);
    expect(plain.layers[0]?.endFrame).toBe(60);
    expect(plain.layers[0]?.curve).toEqual({ kind: "bezier", x1: 0.16, y1: 1, x2: 0.3, y2: 1 });
  });
});

describe("expandShotMacro — word cues", () => {
  const macro: ShotMacro = {
    narration: { text: "缩短视频", locale: "zh", totalDurationMs: 1000 },
    layers: [
      { id: "a", use: "content.text", enter: "spring.snappy@word:1" },
      { id: "b", use: "content.text", enter: "rise-fade@word:缩短" },
      {
        id: "c",
        use: "content.text",
        enter: { preset: "pop-scale", at: "@word:视频", delayFrames: 1, durationFrames: 5 },
      },
      { id: "d", use: "content.text" },
    ],
  };

  it("resolves index/substring cues with a 2-frame visual lead", () => {
    const expanded = expandShotMacro(macro);
    expect(expanded.durationInFrames).toBe(30);

    expect(expanded.layers[0]).toMatchObject({ startFrame: 6, endFrame: 18, preset: null });
    expect(expanded.layers[0]?.curve).toEqual({
      kind: "spring",
      stiffness: 320,
      damping: 24,
      mass: 1,
    });

    expect(expanded.layers[1]).toMatchObject({ startFrame: 0, endFrame: 12, preset: "rise-fade" });
    expect(expanded.layers[1]?.curve).toEqual({ kind: "bezier", x1: 0.16, y1: 1, x2: 0.3, y2: 1 });

    expect(expanded.layers[2]).toMatchObject({ startFrame: 14, endFrame: 19, preset: "pop-scale" });
    expect(expanded.layers[3]).toMatchObject({ startFrame: 0, endFrame: 30 });
  });

  it("honours a configured visual lead", () => {
    const expanded = expandShotMacro(macro, { leadFrames: 0 });
    expect(expanded.layers[0]?.startFrame).toBe(8);
  });

  it("uses native engine timings when supplied", () => {
    const expanded = expandShotMacro({
      narration: {
        text: "hello world",
        locale: "en",
        totalDurationMs: 1500,
        wordTimings: [
          { text: "hello", startMs: 0, endMs: 500 },
          { text: "world", startMs: 500, endMs: 1500 },
        ],
      },
      layers: [{ id: "a", use: "content.text", enter: "rise-fade@word:world" }],
    });
    expect(expanded.narration?.source).toBe("tts-native");
    expect(expanded.layers[0]?.startFrame).toBe(13);
  });
});

describe("expandShotMacro — layouts", () => {
  it("expands split-45-55 into two panes on 16:9", () => {
    const expanded = expandShotMacro({
      aspect: "16:9",
      layers: [{ id: "pair", use: "content.text", layout: "split-45-55" }],
    });
    expect(expanded.layers.map((layer) => layer.id)).toEqual(["pair-left", "pair-right"]);
    expect(expanded.layers[0]?.box).toEqual({ x: 0, y: 0, width: 864, height: 1080 });
    expect(expanded.layers[1]?.box).toEqual({ x: 864, y: 0, width: 1056, height: 1080 });
    expect(expanded.layers[0]?.pane).toBe("left");
    expect(expanded.layers[1]?.pane).toBe("right");
  });

  it("auto-stacks split-45-55 on 9:16 and scales fonts 1.25x", () => {
    const expanded = expandShotMacro({
      aspect: "9:16",
      layers: [{ id: "pair", use: "content.text", layout: "split-45-55" }],
    });
    expect(expanded.width).toBe(1080);
    expect(expanded.height).toBe(1920);
    expect(expanded.layers[0]?.box).toEqual({ x: 0, y: 0, width: 1080, height: 768 });
    expect(expanded.layers[1]?.box).toEqual({ x: 0, y: 768, width: 1080, height: 1152 });
    expect(expanded.layers[0]?.fontScale).toBe(1.25);
    expect(expanded.layers[1]?.fontScale).toBe(1.25);
  });

  it("maps right-card / center-stage / top-header deterministically", () => {
    const sixteen = expandShotMacro({
      aspect: "16:9",
      layers: [{ id: "card", use: "content.text", region: "right-card" }],
    });
    expect(sixteen.layers[0]?.box).toEqual({ x: 960, y: 0, width: 960, height: 1080 });

    const portrait = expandShotMacro({
      aspect: "9:16",
      layers: [{ id: "card", use: "content.text", region: "right-card" }],
    });
    expect(portrait.layers[0]?.box).toEqual({ x: 0, y: 768, width: 1080, height: 1152 });

    const square = expandShotMacro({
      aspect: "1:1",
      layers: [
        { id: "card", use: "content.text", region: "right-card" },
        { id: "head", use: "content.text", region: "top-header" },
        { id: "center", use: "content.text", region: "center-stage" },
      ],
    });
    expect(square.layers[0]?.box).toEqual({ x: 540, y: 0, width: 540, height: 1080 });
    expect(square.layers[1]?.box).toEqual({ x: 0, y: 0, width: 1080, height: 216 });
    expect(square.layers[2]?.box).toEqual({ x: 216, y: 270, width: 648, height: 540 });
  });
});

describe("expandShotMacro — curve aliases", () => {
  function curveOf(curve: string): unknown {
    return expandShotMacro({
      enter: { preset: "rise-fade", durationFrames: 10, curve: curve as never },
      layers: [{ id: "a", use: "content.text" }],
    }).layers[0]?.curve;
  }

  it("expands every supported alias", () => {
    expect(curveOf("spring.snappy")).toEqual({
      kind: "spring",
      stiffness: 320,
      damping: 24,
      mass: 1,
    });
    expect(curveOf("spring.smooth")).toEqual({
      kind: "spring",
      stiffness: 160,
      damping: 26,
      mass: 1,
    });
    expect(curveOf("out.expo")).toEqual({ kind: "bezier", x1: 0.16, y1: 1, x2: 0.3, y2: 1 });
    expect(curveOf("in-out.cubic")).toEqual({ kind: "bezier", x1: 0.65, y1: 0, x2: 0.35, y2: 1 });
  });
});

describe("expandShotMacro — closed-schema failures", () => {
  it("rejects unknown top-level and layer keys", () => {
    expectShorthandError(
      () => expandShotMacro({ layers: [{ id: "a", use: "content.text" }], bogus: 1 } as never),
      "UNKNOWN_KEY",
      "$.bogus",
    );
    expectShorthandError(
      () =>
        expandShotMacro({
          layers: [{ id: "a", use: "content.text", bogus: 1 }],
        } as never),
      "UNKNOWN_KEY",
      "$.layers[0].bogus",
    );
  });

  it("rejects an invalid aspect", () => {
    expectShorthandError(
      () => expandShotMacro({ aspect: "4:3", layers: [{ id: "a", use: "content.text" }] } as never),
      "INVALID_ASPECT",
      "$.aspect",
    );
  });

  it("rejects invalid curves and presets", () => {
    expectShorthandError(
      () =>
        expandShotMacro({
          enter: { preset: "rise-fade", curve: "spring.bouncy" },
          layers: [{ id: "a", use: "content.text" }],
        } as never),
      "INVALID_CURVE",
      "$.enter.curve",
    );
    expectShorthandError(
      () =>
        expandShotMacro({
          enter: { preset: "wobble" },
          layers: [{ id: "a", use: "content.text" }],
        } as never),
      "INVALID_PRESET",
      "$.enter.preset",
    );
  });

  it("rejects malformed @word: syntax", () => {
    expectShorthandError(
      () =>
        expandShotMacro({
          narration: { text: "缩短视频", locale: "zh", totalDurationMs: 1000 },
          layers: [{ id: "a", use: "content.text", enter: "spring.snappy@word:" }],
        }),
      "INVALID_WORD_CUE",
      "$.layers[0].enter",
    );
    expectShorthandError(
      () =>
        expandShotMacro({
          narration: { text: "缩短视频", locale: "zh", totalDurationMs: 1000 },
          layers: [{ id: "a", use: "content.text", enter: "spring.snappy@word:-1" }],
        }),
      "INVALID_WORD_CUE",
      "$.layers[0].enter",
    );
  });

  it("requires narration for a cue", () => {
    expectShorthandError(
      () =>
        expandShotMacro({
          layers: [{ id: "a", use: "content.text", enter: "spring.snappy@word:0" }],
        }),
      "MISSING_NARRATION",
      "$.layers[0].enter",
    );
  });

  it("rejects invalid layouts and split-as-region", () => {
    expectShorthandError(
      () =>
        expandShotMacro({
          layers: [{ id: "a", use: "content.text", region: "nowhere" }],
        } as never),
      "INVALID_LAYOUT",
      "$.layers[0].region",
    );
    expectShorthandError(
      () =>
        expandShotMacro({
          layers: [{ id: "a", use: "content.text", region: "split-45-55" }],
        } as never),
      "INVALID_LAYOUT",
      "$.layers[0].region",
    );
  });

  it("rejects an unknown use pin and duplicate ids", () => {
    expectShorthandError(
      () => expandShotMacro({ layers: [{ id: "a", use: "text.title" }] }),
      "INVALID_USE",
      "$.layers[0].use",
    );
    expectShorthandError(
      () =>
        expandShotMacro({
          layers: [
            { id: "dup", use: "content.text" },
            { id: "dup", use: "content.text" },
          ],
        }),
      "DUPLICATE_LAYER_ID",
      "$.layers[1].id",
    );
  });

  it("rejects a window shorter than the narration", () => {
    expectShorthandError(
      () =>
        expandShotMacro({
          durationInFrames: 10,
          narration: { text: "缩短视频", locale: "zh", totalDurationMs: 1000 },
          layers: [{ id: "a", use: "content.text" }],
        }),
      "NARRATION_EXCEEDS_WINDOW",
      "$.durationInFrames",
    );
  });
});

describe("expandShotMacro — defaults", () => {
  it("uses 16:9, 90 frames and no narration when omitted", () => {
    const expanded: ExpandedShotMacro = expandShotMacro({
      layers: [{ id: "a", use: "vcg.character.rig" }],
    });
    expect(expanded.aspect).toBe("16:9");
    expect(expanded.durationInFrames).toBe(90);
    expect(expanded.narration).toBeNull();
    expect(expanded.stylePack).toBeNull();
    expect(expanded.layers[0]?.use).toEqual({
      kind: "capability",
      capabilityId: "vcg.character.rig",
    });
  });

  it("accepts explicit frame dimensions and a style pack fallback", () => {
    const expanded = expandShotMacro(
      { layers: [{ id: "a", use: "content.text" }] },
      { width: 1280, height: 720, stylePack: "fallback" },
    );
    expect(expanded.width).toBe(1280);
    expect(expanded.height).toBe(720);
    expect(expanded.stylePack).toBe("fallback");
  });
});
