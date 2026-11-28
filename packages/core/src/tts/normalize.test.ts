// FP34-tts-provider (phase A) — narration normalizer tests (node §6 item 2 / §10).
//
// The two owner-auditioned sentences are the fixtures; every rule in the node
// document's rule table is asserted; unrecognised numeric spans pass through and
// are reported; and normalisation is idempotent.
import { describe, expect, it } from "vitest";

import { normalizeNarration } from "./normalize.js";

function norm(text: string): string {
  return normalizeNarration(text).text;
}

describe("normalizeNarration", () => {
  it("normalizes the owner-auditioned fixture sentences (the listening fixtures)", () => {
    const first = "我们用 Python 写了 3 个函数，运行时间是 12.5 毫秒，准确率达到 98%。";
    expect(normalizeNarration(first)).toEqual({
      text: "我们用 Python 写了 三 个函数，运行时间是 十二点五 毫秒，准确率达到 百分之九十八。",
      unnormalizedFragments: [],
    });

    const second = "准确率达到 98%，温度是 -5.5 度，会议 12:30 开始。";
    expect(normalizeNarration(second)).toEqual({
      text: "准确率达到 百分之九十八，温度是 负五点五 度，会议 十二点三十分 开始。",
      unnormalizedFragments: [],
    });
  });

  it("reads percentages", () => {
    expect(norm("98%")).toBe("百分之九十八");
    expect(norm("0.5%")).toBe("百分之零点五");
  });

  it("reads decimals digit by digit after the point", () => {
    expect(norm("12.5")).toBe("十二点五");
    expect(norm("3.14")).toBe("三点一四");
    expect(norm("0.5")).toBe("零点五");
  });

  it("reads negative numbers", () => {
    expect(norm("-5.5")).toBe("负五点五");
    expect(norm("-5")).toBe("负五");
  });

  it("reads times", () => {
    expect(norm("12:30")).toBe("十二点三十分");
    expect(norm("12:00")).toBe("十二点整");
    expect(norm("9:05")).toBe("九点零五分");
    expect(norm("9:10")).toBe("九点十分");
  });

  it("reads dotted version numbers", () => {
    expect(norm("3.11.15")).toBe("三点十一点十五");
    expect(norm("1.2.3")).toBe("一点二点三");
  });

  it("reads dates with either separator", () => {
    expect(norm("2026-10-17")).toBe("二零二六年十月十七日");
    expect(norm("2026/10/17")).toBe("二零二六年十月十七日");
  });

  it("reads thousands separators with a decimal", () => {
    expect(norm("1,234.56")).toBe("一千二百三十四点五六");
    expect(norm("1,234")).toBe("一千二百三十四");
  });

  it("reads a standalone year followed by 年 digit by digit, leaving 年 in place", () => {
    expect(norm("2026年")).toBe("二零二六年");
    // Only an immediately-following 年 marks a year; a separated 2026 is a plain
    // integer (the normalizer does not guess).
    expect(norm("2026 年")).toBe("二千零二十六 年");
  });

  it("reads integers with the cn2an an2cn convention", () => {
    expect(norm("3")).toBe("三");
    expect(norm("10")).toBe("十");
    expect(norm("11")).toBe("十一");
    expect(norm("101")).toBe("一百零一");
    expect(norm("1000")).toBe("一千");
    expect(norm("10001")).toBe("一万零一");
    expect(norm("12345678")).toBe("一千二百三十四万五千六百七十八");
  });

  it("passes unrecognised numeric spans through unchanged and lists them", () => {
    const result = normalizeNarration("版本 1,23 与时间 12:60 与 2026-13-45 未规范化");
    expect(result.text).toBe("版本 1,23 与时间 12:60 与 2026-13-45 未规范化");
    expect(result.unnormalizedFragments).toEqual(["1,23", "12:60", "2026-13-45"]);
  });

  it("passes a digit run glued to an ASCII word through unchanged and lists it", () => {
    const result = normalizeNarration("the code abc123 stays");
    expect(result.text).toBe("the code abc123 stays");
    expect(result.unnormalizedFragments).toEqual(["123"]);
  });

  it("is idempotent: normalising normalised text is a no-op", () => {
    for (const source of [
      "我们用 Python 写了 3 个函数，运行时间是 12.5 毫秒，准确率达到 98%。",
      "准确率达到 98%，温度是 -5.5 度，会议 12:30 开始。",
      "2026-10-17 3.11.15 1,234.56",
    ]) {
      const once = normalizeNarration(source);
      const twice = normalizeNarration(once.text);
      expect(twice.text).toBe(once.text);
      expect(twice.unnormalizedFragments).toEqual([]);
    }
  });
});
