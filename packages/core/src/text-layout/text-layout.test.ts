// M6-01 `@motion/core/text-layout` — deterministic typography tests.
//
// Pins the acceptance properties:
//   - CJK Kinsoku never strands closing punctuation at a line start or opening
//     punctuation at a line end;
//   - Latin words stay intact;
//   - auto-fit binary-searches `[minFontScale, 1.0]` and fails closed with
//     `SLOT_TEXT_OVERFLOW` instead of clipping;
//   - semantic regions resolve deterministically across 16:9 / 9:16 / 1:1;
//   - speech normalization and frame budgets match the per-locale table.

import { describe, expect, it } from "vitest";

import {
  ASPECT_DIMENSIONS,
  autoFitTextSlot,
  expandSplitLayout,
  measureTextWidth,
  normalizeSpeechText,
  estimateSpeechBudget,
  estimateSpeechFrames,
  resolveResponsiveRegion,
  validateBrandKitLock,
  wrapTextLines,
} from "./index.js";

describe("segment + Kinsoku", () => {
  it("measures wide CJK characters as one em and Latin letters as less", () => {
    expect(measureTextWidth("你", 10)).toBe(10);
    expect(measureTextWidth("A", 10)).toBe(6);
    expect(measureTextWidth("a", 10)).toBe(5);
    expect(measureTextWidth(" ", 10)).toBe(2.5);
  });

  it("never starts a line with closing punctuation (。，、！？》」）】；：…)", () => {
    const lines = wrapTextLines({ text: "你好，世界", locale: "zh", maxWidthPx: 25, fontPx: 10 });
    expect(lines).toEqual(["你好，", "世界"]);
    for (const line of lines) {
      expect("。，、！？》」）】；：…".includes(line[0] as string)).toBe(false);
    }
  });

  it("never ends a line with opening punctuation (「《（【)", () => {
    const lines = wrapTextLines({ text: "他说「你好", locale: "zh", maxWidthPx: 35, fontPx: 10 });
    expect(lines).toEqual(["他说", "「你好"]);
    for (const line of lines) {
      expect("「《（【".includes(line[line.length - 1] as string)).toBe(false);
    }
  });

  it("keeps Latin words intact while wrapping", () => {
    const lines = wrapTextLines({
      text: "hello world foo",
      locale: "en",
      maxWidthPx: 40,
      fontPx: 10,
    });
    expect(lines).toEqual(["hello", "world", "foo"]);
  });

  it("preserves explicit newlines as paragraph breaks", () => {
    const lines = wrapTextLines({ text: "one\ntwo", locale: "en", maxWidthPx: 100, fontPx: 10 });
    expect(lines).toEqual(["one", "two"]);
  });

  it("returns no lines for empty text", () => {
    expect(wrapTextLines({ text: "", locale: "zh", maxWidthPx: 100, fontPx: 10 })).toEqual([]);
  });

  it("rejects an unsupported locale deterministically", () => {
    expect(() =>
      wrapTextLines({ text: "hi", locale: "fr" as never, maxWidthPx: 100, fontPx: 10 }),
    ).toThrow(RangeError);
  });
});

describe("autoFitTextSlot", () => {
  it("returns scale 1 when the text already fits", () => {
    const result = autoFitTextSlot({
      text: "Hi",
      maxWidthPx: 200,
      baseFontPx: 40,
      maxLines: 1,
      locale: "en",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scale).toBe(1);
    expect(result.fontPx).toBe(40);
    expect(result.lines).toEqual(["Hi"]);
  });

  it("binary-searches a smaller scale that fits maxLines", () => {
    const result = autoFitTextSlot({
      text: "hello world hello world",
      maxWidthPx: 200,
      baseFontPx: 40,
      maxLines: 2,
      locale: "en",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scale).toBeLessThan(1);
    expect(result.scale).toBeGreaterThanOrEqual(0.72);
    expect(result.lineCount).toBeLessThanOrEqual(2);
    expect(result.lineHeightPx).toBeCloseTo(result.fontPx * 1.2, 10);
  });

  it("fails closed with SLOT_TEXT_OVERFLOW instead of clipping", () => {
    const result = autoFitTextSlot({
      text: "这是一个非常长的标题需要很多行才能显示",
      maxWidthPx: 50,
      baseFontPx: 40,
      maxLines: 1,
      locale: "zh",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("SLOT_TEXT_OVERFLOW");
    expect(result.measuredLines).toBeGreaterThan(1);
    expect(result.maxLines).toBe(1);
    expect(result.suggestedMaxChars).toBeGreaterThanOrEqual(0);
    expect(result.message).toContain("slot allows 1");
  });

  it("is deterministic across repeated calls", () => {
    const spec = {
      text: "你好世界你好世界你好世界",
      maxWidthPx: 120,
      baseFontPx: 32,
      maxLines: 2,
      minFontScale: 0.6,
      locale: "zh" as const,
    };
    expect(autoFitTextSlot(spec)).toEqual(autoFitTextSlot(spec));
  });

  it("never drops characters on success", () => {
    const result = autoFitTextSlot({
      text: "你好世界",
      maxWidthPx: 40,
      baseFontPx: 20,
      maxLines: 4,
      locale: "zh",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.lines.join("")).toBe("你好世界");
  });
});

describe("responsive-grid", () => {
  it("resolves full-stage to canonical dimensions", () => {
    const region = resolveResponsiveRegion("full-stage", "16:9");
    expect(region.width).toBe(1920);
    expect(region.height).toBe(1080);
    expect(region.boxes[0]?.box).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    expect(ASPECT_DIMENSIONS["9:16"]).toEqual({ width: 1080, height: 1920 });
  });

  it("resolves left/right halves horizontally on 16:9", () => {
    expect(resolveResponsiveRegion("left-half", "16:9").boxes[0]?.box).toEqual({
      x: 0,
      y: 0,
      width: 960,
      height: 1080,
    });
    expect(resolveResponsiveRegion("right-half", "16:9").boxes[0]?.box).toEqual({
      x: 960,
      y: 0,
      width: 960,
      height: 1080,
    });
  });

  it("auto-stacks split-45-55 on 9:16 into top-40 / bottom-60 with 1.25x fonts", () => {
    const region = resolveResponsiveRegion("split-45-55", "9:16");
    expect(region.stacked).toBe(true);
    expect(region.fontScale).toBe(1.25);
    expect(region.boxes).toHaveLength(2);
    expect(region.boxes[0]?.id).toBe("top");
    expect(region.boxes[0]?.box).toEqual({ x: 0, y: 0, width: 1080, height: 768 });
    expect(region.boxes[1]?.id).toBe("bottom");
    expect(region.boxes[1]?.box).toEqual({ x: 0, y: 768, width: 1080, height: 1152 });
    expect(region.boxes[0]?.fontScale).toBe(1.25);
  });

  it("maps left-half to the top pane and right-half to the bottom pane on 9:16", () => {
    const left = resolveResponsiveRegion("left-half", "9:16");
    expect(left.boxes[0]?.box).toEqual({ x: 0, y: 0, width: 1080, height: 768 });
    expect(left.fontScale).toBe(1.25);

    const right = resolveResponsiveRegion("right-half", "9:16");
    expect(right.boxes[0]?.box).toEqual({ x: 0, y: 768, width: 1080, height: 1152 });
  });

  it("resolves split panes horizontally on 1:1", () => {
    const region = expandSplitLayout("split-45-55", "1:1");
    expect(region.stacked).toBe(false);
    expect(region.boxes[0]?.box).toEqual({ x: 0, y: 0, width: 486, height: 1080 });
    expect(region.boxes[1]?.box).toEqual({ x: 486, y: 0, width: 594, height: 1080 });
  });

  it("resolves top-header and center-stage deterministically", () => {
    expect(resolveResponsiveRegion("top-header", "16:9").boxes[0]?.box).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 216,
    });
    expect(resolveResponsiveRegion("center-stage", "1:1").boxes[0]?.box).toEqual({
      x: 216,
      y: 270,
      width: 648,
      height: 540,
    });
  });

  it("applies padding uniformly", () => {
    expect(resolveResponsiveRegion("full-stage", "16:9", { paddingPx: 60 }).boxes[0]?.box).toEqual({
      x: 60,
      y: 60,
      width: 1800,
      height: 960,
    });
  });

  it("rejects unknown aspects", () => {
    expect(() => resolveResponsiveRegion("full-stage", "4:3" as never)).toThrow(RangeError);
  });
});

describe("BrandKitLock", () => {
  const valid = {
    primaryColor: "#112233",
    accentColor: "#f80",
    backgroundColor: "#ffffff",
    fontStack: { cjk: ["Noto Sans SC", "sans-serif"], latin: ["Inter", "sans-serif"] },
  };

  it("accepts a locked palette + font stack", () => {
    expect(validateBrandKitLock(valid)).toEqual({ ok: true, value: valid });
  });

  it("rejects unknown keys at every level", () => {
    const result = validateBrandKitLock({ ...valid, extra: true });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(
      result.issues.some((issue) => issue.code === "UNKNOWN_KEY" && issue.path === "extra"),
    ).toBe(true);
  });

  it("rejects malformed colors and empty font stacks", () => {
    const badColor = validateBrandKitLock({ ...valid, primaryColor: "red" });
    expect(badColor.ok).toBe(false);
    if (badColor.ok) return;
    expect(badColor.issues.some((issue) => issue.code === "INVALID_COLOR")).toBe(true);

    const emptyFonts = validateBrandKitLock({ ...valid, fontStack: { cjk: [], latin: ["Inter"] } });
    expect(emptyFonts.ok).toBe(false);
    if (emptyFonts.ok) return;
    expect(emptyFonts.issues.some((issue) => issue.code === "EMPTY_FONT_STACK")).toBe(true);
  });
});

describe("speech normalization", () => {
  it("normalizes versions", () => {
    expect(normalizeSpeechText("v2.4", "zh").text).toBe("二点四版本");
    expect(normalizeSpeechText("v2.4", "en").text).toBe("version two point four");
  });

  it("normalizes multipliers, percentages and currency", () => {
    expect(normalizeSpeechText("270×", "zh").text).toBe("两百七十倍");
    expect(normalizeSpeechText("270×", "en").text).toBe("270 times");
    expect(normalizeSpeechText("25%", "zh").text).toBe("百分之二十五");
    expect(normalizeSpeechText("25%", "en").text).toBe("25 percent");
    expect(normalizeSpeechText("¥100", "zh").text).toBe("一百元");
    expect(normalizeSpeechText("$12.50", "zh").text).toBe("十二点五美元");
    expect(normalizeSpeechText("$12.50", "en").text).toBe("12.50 dollars");
  });

  it("records each replacement for verification", () => {
    const result = normalizeSpeechText("v2.4 和 270×", "zh");
    expect(result.replacements.map((entry) => entry.kind)).toEqual(["version", "multiplier"]);
    expect(result.text).toBe("二点四版本 和 两百七十倍");
  });

  it("estimates per-locale frame budgets", () => {
    expect(estimateSpeechFrames("缩短视频", "zh", 30)).toBe(30);
    expect(estimateSpeechFrames("hello world", "en", 30)).toBe(23);
    expect(estimateSpeechFrames("こんにちは", "ja", 30)).toBe(24);
    expect(estimateSpeechBudget("缩短视频", "zh", 30)).toMatchObject({
      unit: "chars",
      units: 4,
      unitsPerSecond: 4,
      durationMs: 1000,
      frames: 30,
    });
    expect(estimateSpeechFrames("", "zh", 30)).toBe(0);
  });
});
