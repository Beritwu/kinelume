// FP09-single-remotion-host — FrameComponent contract tests (node document §6/§10/§11).
//
// These are the fast, always-run contract tests: the static validator, the
// runtime purity guard, the readiness gate and the seeded-RNG determinism. The
// real Chrome + Remotion equivalents live in
// packages/renderer-remotion/src/frame-component.integration.test.ts.
import { afterEach, describe, expect, it } from "vitest";

import {
  FrameComponentError,
  createSeededRng,
  defineFrameComponent,
  runFrameComponent,
  stripCommentsAndStrings,
  validateFrameComponentSource,
  type FrameComponent,
  type FrameRenderContext,
} from "./index.js";

const PURE_SOURCE = `
import { createElement } from "react";
export const Scene = ({ time, frame, seed, rng, props }) => {
  const hue = (seed * 37 + frame * 7) % 360;
  const jitter = rng.next();
  return createElement("div", { style: { opacity: 0.5 + jitter * 0.5 } }, props.label);
};
`;

function context(overrides: Partial<FrameRenderContext<{ label?: string }>> = {}): FrameRenderContext<{ label?: string }> {
  return {
    time: 0,
    frame: 0,
    fps: 30,
    seed: 1,
    rng: createSeededRng(1),
    props: {},
    ...overrides,
  };
}

function plainComponent(
  render: (ctx: FrameRenderContext) => unknown,
  readiness: FrameComponent["readiness"] = () => ({ ready: true, pending: [] }),
): FrameComponent {
  return { id: "test-component", version: "1", render, readiness };
}

describe("FP09 §6 — static FrameComponent source validator", () => {
  it("accepts a frame-pure component source", () => {
    const result = validateFrameComponentSource(PURE_SOURCE);
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it("rejects wall-clock access", () => {
    for (const source of [
      "export const f = () => Date.now();",
      "export const f = () => performance.now();",
      "export const f = () => new Date().getTime();",
      "export const f = () => Date();",
    ]) {
      const result = validateFrameComponentSource(source);
      expect(result.ok, source).toBe(false);
      expect(result.violations.map((v) => v.code)).toContain("FRAME_COMPONENT_WALL_CLOCK");
    }
  });

  it("rejects non-deterministic Math.random", () => {
    const result = validateFrameComponentSource("export const f = () => Math.random();");
    expect(result.ok).toBe(false);
    expect(result.violations.map((v) => v.code)).toContain("FRAME_COMPONENT_NONDETERMINISTIC_RNG");
  });

  it("rejects network access", () => {
    for (const source of [
      "export const f = () => fetch('/x');",
      "export const f = () => new XMLHttpRequest();",
      "export const f = () => new WebSocket('ws://x');",
      "export const f = () => new EventSource('/s');",
    ]) {
      const result = validateFrameComponentSource(source);
      expect(result.ok, source).toBe(false);
      expect(result.violations.map((v) => v.code)).toContain("FRAME_COMPONENT_NETWORK");
    }
  });

  it("does not flag forbidden tokens that appear only in comments or strings", () => {
    const source = `
      // Date.now() is forbidden; fetch() is forbidden too.
      const note = "call Math.random() nowhere";
      export const f = () => note;
    `;
    const result = validateFrameComponentSource(source);
    expect(result.ok).toBe(true);
    expect(stripCommentsAndStrings(source)).not.toContain("Date.now");
    expect(stripCommentsAndStrings(source)).not.toContain("Math.random");
  });

  it("defineFrameComponent refuses an impure source fail-closed", () => {
    expect(() =>
      defineFrameComponent({
        id: "impure",
        version: "1",
        source: "export const f = () => Date.now();",
        render: () => null,
      }),
    ).toThrow(FrameComponentError);
  });
});

describe("FP09 §6 — runtime purity guard", () => {
  const originalNow = Date.now;

  afterEach(() => {
    Date.now = originalNow;
  });

  it("rejects a wall-clock component even when it bypassed the static validator", () => {
    const component = plainComponent(() => Date.now());
    expect(() => runFrameComponent(component, context())).toThrow(FrameComponentError);
    try {
      runFrameComponent(component, context());
    } catch (error) {
      expect(error).toBeInstanceOf(FrameComponentError);
      expect((error as FrameComponentError).violation.code).toBe("FRAME_COMPONENT_WALL_CLOCK");
    }
  });

  it("rejects a network component", () => {
    const component = plainComponent(() =>
      (globalThis as unknown as { fetch: (url: string) => unknown }).fetch("/x"),
    );
    try {
      runFrameComponent(component, context());
      throw new Error("expected a rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(FrameComponentError);
      expect((error as FrameComponentError).violation.code).toBe("FRAME_COMPONENT_NETWORK");
    }
  });

  it("rejects a Math.random component", () => {
    const component = plainComponent(() => Math.random());
    try {
      runFrameComponent(component, context());
      throw new Error("expected a rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(FrameComponentError);
      expect((error as FrameComponentError).violation.code).toBe("FRAME_COMPONENT_NONDETERMINISTIC_RNG");
    }
  });

  it("rejects a violation even when the component swallows the thrown error", () => {
    const component = plainComponent(() => {
      try {
        return Date.now();
      } catch {
        return "swallowed";
      }
    });
    expect(() => runFrameComponent(component, context())).toThrow(/FRAME_COMPONENT_WALL_CLOCK/);
  });

  it("restores every guarded global after a run", () => {
    const component = plainComponent(() => "ok");
    runFrameComponent(component, context());
    expect(typeof Date.now()).toBe("number");
    expect(typeof Math.random()).toBe("number");
    expect(Date.now).toBe(originalNow);
  });

  it("refuses to render a component that is not ready", () => {
    const component = plainComponent(() => "ok", () => ({ ready: false, pending: ["font"] }));
    try {
      runFrameComponent(component, context());
      throw new Error("expected a rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(FrameComponentError);
      expect((error as FrameComponentError).violation.code).toBe("FRAME_COMPONENT_NOT_READY");
    }
  });
});

describe("FP09 §6 — seeded RNG determinism", () => {
  it("produces the same stream for the same seed and a different stream for a different seed", () => {
    const a = createSeededRng(7);
    const b = createSeededRng(7);
    const c = createSeededRng(8);
    const aValues = [a.next(), a.next(), a.next()];
    const bValues = [b.next(), b.next(), b.next()];
    const cValues = [c.next(), c.next(), c.next()];
    expect(aValues).toEqual(bValues);
    expect(aValues).not.toEqual(cValues);
    for (const value of [...aValues, ...cValues]) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});
