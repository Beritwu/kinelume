// Tests for the Primitive Registry (N03-02-primitive-registry).
//
// Maps to node doc §10 (Tests Required) and §11 (Acceptance Criteria):
//   - AC1: two family-level (enum-converged) definitions register and query;
//   - AC2: an enum value outside the declared domain fails with the value named;
//   - AC3: a missing required parameter fails with the parameter named;
//   - §10: a definition that fails the N03-01 manifest gate is refused;
//   - AC4: one-entry-per-action-variant is refused (family convergence);
//   - property: `durationInFrames` boundary behaviour is consistent/predictable;
//   - regression: no code-execution surface.

import { beforeEach, describe, expect, it } from "vitest";
import type { PrimitiveDefinition } from "../../src/primitives/index.js";
import {
  BUILTIN_PRIMITIVES,
  FRAME_UNIT_MINIMUM,
  buildPrimitiveManifest,
  getPrimitive,
  listPrimitiveIds,
  registerBuiltinPrimitives,
  registerPrimitives,
  resetPrimitiveRegistry,
  validatePrimitiveCall,
} from "../../src/primitives/index.js";
import { validateManifestAtStartup } from "../../src/manifest/index.js";

// Malformed inputs must be expressed as the declared type deliberately; the
// registry re-validates every field at runtime.
function asDefs(value: unknown): PrimitiveDefinition[] {
  return value as PrimitiveDefinition[];
}

const CAMERA_MOVE: PrimitiveDefinition = {
  id: "camera.move",
  version: "1.0.0",
  parameters: [
    {
      name: "direction",
      type: "enum",
      enumValues: ["push", "pull", "orbit", "dolly", "follow"],
    },
    { name: "durationInFrames", type: "number", unit: "frames" },
  ],
};

beforeEach(() => {
  resetPrimitiveRegistry();
});

describe("N03-02 primitives: registration", () => {
  it("AC1: registers two family-level definitions and lists both ids", () => {
    const result = registerPrimitives(BUILTIN_PRIMITIVES);
    expect(result.valid).toBe(true);
    expect(result.registered.map((d) => d.id)).toEqual([
      "camera.move",
      "transition",
    ]);
    expect(result.issues).toEqual([]);

    const ids = listPrimitiveIds();
    expect(ids).toContain("camera.move");
    expect(ids).toContain("transition");

    const camera = getPrimitive("camera.move");
    expect(camera?.version).toBe("1.0.0");
    // FP08 added the optional `amount` ratio, so the family now has three members.
    expect(camera?.parameters).toHaveLength(3);
    expect(camera?.parameters.map((p) => p.name)).toEqual([
      "direction",
      "durationInFrames",
      "amount",
    ]);
  });

  it("routes registration through the N03-01 manifest gate (kind primitive)", () => {
    const manifest = buildPrimitiveManifest(BUILTIN_PRIMITIVES);
    const manifestResult = validateManifestAtStartup(manifest);
    expect(manifestResult.valid).toBe(true);
    expect(manifestResult.entries.map((e) => e.kind)).toEqual([
      "primitive",
      "primitive",
    ]);
  });

  it("§10: refuses a definition whose declared kind is not primitive", () => {
    const result = registerPrimitives(
      asDefs([{ ...CAMERA_MOVE, kind: "pattern" }]),
    );
    expect(result.valid).toBe(false);
    expect(result.registered).toEqual([]);
    expect(result.issues[0]?.path).toBe("defs[0].kind");
    expect(result.issues[0]?.message).toContain("primitive");
    expect(getPrimitive("camera.move")).toBeUndefined();
  });

  it("§10: refuses a definition that fails manifest validation (non-SemVer version)", () => {
    const result = registerPrimitives(
      asDefs([{ ...CAMERA_MOVE, version: "not-semver" }]),
    );
    expect(result.valid).toBe(false);
    expect(result.registered).toEqual([]);
    expect(
      result.issues.some((i) => i.message.includes("manifest validation")),
    ).toBe(true);
  });

  it("fail-closed: one invalid definition registers nothing from the batch", () => {
    const result = registerPrimitives(
      asDefs([
        CAMERA_MOVE,
        { id: "transition", version: "1.0.0", parameters: "nope" },
      ]),
    );
    expect(result.valid).toBe(false);
    expect(result.registered).toEqual([]);
    expect(listPrimitiveIds()).toEqual([]);
  });

  it("rejects a wall-clock time unit (seconds) on a number parameter", () => {
    const result = registerPrimitives(
      asDefs([
        {
          id: "camera.move",
          version: "1.0.0",
          parameters: [
            { name: "direction", type: "enum", enumValues: ["push"] },
            { name: "durationInFrames", type: "number", unit: "seconds" },
          ],
        },
      ]),
    );
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.path.endsWith("unit"))).toBe(true);
  });
});

describe("N03-02 primitives: acceptance criteria", () => {
  beforeEach(() => {
    const result = registerPrimitives(BUILTIN_PRIMITIVES);
    expect(result.valid).toBe(true);
  });

  it("AC2: an enum value outside the domain fails and names the illegal value", () => {
    const result = validatePrimitiveCall("camera.move", {
      direction: "zoom",
      durationInFrames: 30,
    });
    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.path).toBe("args.direction");
    expect(result.issues[0]?.message).toContain("zoom");
    expect(result.issues[0]?.message).toContain("push");
  });

  it("AC3: a missing required parameter fails and names the parameter", () => {
    const result = validatePrimitiveCall("camera.move", { direction: "push" });
    expect(result.valid).toBe(false);
    expect(result.issues[0]?.path).toBe("args.durationInFrames");
    expect(result.issues[0]?.message).toContain("missing");
  });

  it("AC4: one-entry-per-action-variant is refused (family convergence)", () => {
    resetPrimitiveRegistry();
    const result = registerPrimitives(
      asDefs([
        {
          id: "camera.push",
          version: "1.0.0",
          parameters: [
            { name: "durationInFrames", type: "number", unit: "frames" },
          ],
        },
        {
          id: "camera.pull",
          version: "1.0.0",
          parameters: [
            { name: "durationInFrames", type: "number", unit: "frames" },
          ],
        },
      ]),
    );
    expect(result.valid).toBe(false);
    expect(result.registered).toEqual([]);
    expect(result.issues[0]?.path).toBe("defs[1].id");
    expect(result.issues[0]?.message).toContain("AI-08");
    expect(listPrimitiveIds()).toEqual([]);
  });

  it("AC4: hyphenated variants of one domain are refused (no dot form bypass)", () => {
    // Regression for N03-02-FIX-01: `camera-push` / `camera-pull` are the
    // hyphen spelling of the `camera.<action>` anti-pattern. They share the
    // domain `camera`, so only one family per domain may be admitted.
    resetPrimitiveRegistry();
    const result = registerPrimitives(
      asDefs([
        {
          id: "camera-push",
          version: "1.0.0",
          parameters: [
            { name: "durationInFrames", type: "number", unit: "frames" },
          ],
        },
        {
          id: "camera-pull",
          version: "1.0.0",
          parameters: [
            { name: "durationInFrames", type: "number", unit: "frames" },
          ],
        },
      ]),
    );
    expect(result.valid).toBe(false);
    expect(result.registered).toEqual([]);
    expect(result.issues[0]?.path).toBe("defs[1].id");
    expect(result.issues[0]?.message).toContain("AI-08");
    expect(result.issues[0]?.message).toContain("camera");
    expect(listPrimitiveIds()).toEqual([]);
  });

  it("AC4: a hyphenated variant clashes with the dot family in the same domain", () => {
    // Cross-form convergence: once the family `camera.move` is registered,
    // the hyphen spelling `camera-push` claims the same domain `camera` and
    // must be refused (and vice versa).
    resetPrimitiveRegistry();
    expect(registerPrimitives(asDefs([CAMERA_MOVE])).valid).toBe(true);
    const afterFamily = registerPrimitives(
      asDefs([
        {
          id: "camera-push",
          version: "1.0.0",
          parameters: [
            { name: "durationInFrames", type: "number", unit: "frames" },
          ],
        },
      ]),
    );
    expect(afterFamily.valid).toBe(false);
    expect(afterFamily.registered).toEqual([]);
    expect(afterFamily.issues[0]?.path).toBe("defs[0].id");
    expect(afterFamily.issues[0]?.message).toContain("AI-08");
    expect(listPrimitiveIds()).toEqual(["camera.move"]);

    resetPrimitiveRegistry();
    expect(
      registerPrimitives(
        asDefs([
          {
            id: "camera-push",
            version: "1.0.0",
            parameters: [
              { name: "durationInFrames", type: "number", unit: "frames" },
            ],
          },
        ]),
      ).valid,
    ).toBe(true);
    const afterVariant = registerPrimitives(asDefs([CAMERA_MOVE]));
    expect(afterVariant.valid).toBe(false);
    expect(afterVariant.registered).toEqual([]);
    expect(afterVariant.issues[0]?.path).toBe("defs[0].id");
    expect(afterVariant.issues[0]?.message).toContain("AI-08");
  });

  it("keeps plain single-segment family ids registrable (transition)", () => {
    // A dotless family id without a hyphen is a legitimate family root (the
    // built-in `transition`): the convergence fix must not over-reject it.
    resetPrimitiveRegistry();
    const result = registerPrimitives(
      asDefs([
        {
          id: "transition",
          version: "1.0.0",
          parameters: [
            { name: "durationInFrames", type: "number", unit: "frames" },
          ],
        },
      ]),
    );
    expect(result.valid).toBe(true);
    expect(listPrimitiveIds()).toEqual(["transition"]);
  });

  it("accepts a fully valid call", () => {
    const result = validatePrimitiveCall("camera.move", {
      direction: "orbit",
      durationInFrames: 48,
    });
    expect(result).toEqual({ valid: true, issues: [] });
  });

  it("rejects an undeclared argument", () => {
    const result = validatePrimitiveCall("camera.move", {
      direction: "push",
      durationInFrames: 30,
      speed: 2,
    });
    expect(result.valid).toBe(false);
    expect(result.issues[0]?.path).toBe("args.speed");
  });

  it("rejects an unknown primitive id", () => {
    const result = validatePrimitiveCall("camera.unknown", {});
    expect(result.valid).toBe(false);
    expect(result.issues[0]?.path).toBe("id");
  });
});

describe("N03-02 primitives: property — frame boundary policy", () => {
  beforeEach(() => {
    const result = registerPrimitives(BUILTIN_PRIMITIVES);
    expect(result.valid).toBe(true);
  });

  it("§10: durationInFrames across deterministic random integers is consistent", () => {
    // Property-style check without a new dependency: a deterministic LCG drives
    // a spread of signed 32-bit values plus explicit boundary samples.
    let state = 0x12345678;
    const nextInt = () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state | 0;
    };

    const samples = [0, -1, 1, FRAME_UNIT_MINIMUM, 30, -30];
    for (let i = 0; i < 500; i += 1) {
      samples.push(nextInt());
    }
    samples.push(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1);

    for (const value of samples) {
      const result = validatePrimitiveCall("camera.move", {
        direction: "push",
        durationInFrames: value,
      });
      const expected =
        Number.isSafeInteger(value) && value >= FRAME_UNIT_MINIMUM;
      expect(result.valid, `durationInFrames=${value}`).toBe(expected);
      if (!expected) {
        expect(result.issues[0]?.path).toBe("args.durationInFrames");
      }
    }
  });

  it("rejects fractional and non-finite frame counts", () => {
    for (const value of [1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = validatePrimitiveCall("camera.move", {
        direction: "push",
        durationInFrames: value,
      });
      expect(result.valid, `durationInFrames=${String(value)}`).toBe(false);
    }
  });
});

describe("N03-02 primitives: no code-execution channel", () => {
  it("registry and validator contain no eval/exec/new Function/dynamic import", () => {
    const forbidden = [
      /eval\s*\(/,
      /new\s+Function/,
      /exec\s*\(/,
      /import\s*\(/,
      /require\s*\(/,
    ];
    const sources = [
      registerPrimitives,
      registerBuiltinPrimitives,
      validatePrimitiveCall,
      buildPrimitiveManifest,
    ]
      .map((fn) => Function.prototype.toString.call(fn))
      .join("\n");
    for (const pattern of forbidden) {
      expect(pattern.test(sources), String(pattern)).toBe(false);
    }
  });
});
