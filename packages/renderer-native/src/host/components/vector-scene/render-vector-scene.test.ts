// M4-02 (M4-01 audit polish) — `namespacedPaint` must never pass an external
// `url(...)` paint through to the DOM. Only local `url(#id)` references are
// namespaced; anything else is dropped (undefined).

import { describe, expect, it } from "vitest";

import { namespacedPaint } from "./render-vector-scene.js";

describe("namespacedPaint", () => {
  it("namespaces local url(#id) paint references", () => {
    expect(namespacedPaint("url(#grad)", "inst")).toBe("url(#inst--def--grad)");
    expect(namespacedPaint("url( #grad )", "inst")).toBe("url(#inst--def--grad)");
  });

  it("leaves plain colors, including hex colors, untouched", () => {
    expect(namespacedPaint("#ff0000", "inst")).toBe("#ff0000");
    expect(namespacedPaint("rgba(0, 0, 0, 0.5)", "inst")).toBe("rgba(0, 0, 0, 0.5)");
    expect(namespacedPaint("none", "inst")).toBe("none");
    expect(namespacedPaint(undefined, "inst")).toBeUndefined();
  });

  it("drops external url(...) paint references instead of emitting them", () => {
    expect(namespacedPaint("url(https://evil.example/paint.svg#grad)", "inst")).toBeUndefined();
    expect(namespacedPaint("url(//cdn.example/x.svg#grad)", "inst")).toBeUndefined();
    expect(namespacedPaint("url(data:image/svg+xml;base64,AAAA)", "inst")).toBeUndefined();
    expect(namespacedPaint("url(#)", "inst")).toBeUndefined();
  });
});
