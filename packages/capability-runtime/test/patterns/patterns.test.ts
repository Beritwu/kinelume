// Tests for the Pattern Registry + Composition
// (N03-03-pattern-registry-composition).
//
// Maps to node doc §10 (Tests Required) and §11 (Acceptance Criteria):
//   - AC1: a Pattern referencing two registered Primitives registers;
//   - AC2: a whitelisted override with a legal value passes validation;
//   - AC3: a non-whitelisted override is rejected with an explicit diagnostic
//     (never silently ignored), even when its value is otherwise legal;
//   - AC4: a Pattern referencing an unregistered primitiveId is refused, naming
//     the missing id;
//   - §10 contract: whitelist accept/reject across MULTIPLE patterns
//     (parameterized, not one bespoke suite per Pattern);
//   - §10 contract: duplicate `order` is refused;
//   - §10 property: whitelisted-field type validation delegates to N03-02
//     `validatePrimitiveCall` (the Pattern layer does not re-invent it);
//   - §10 unit: no code generation / eval path exists.

import { beforeEach, describe, expect, it } from "vitest";
import type { PatternDefinition } from "../../src/patterns/index.js";
import {
  BUILTIN_PATTERNS,
  buildPatternManifest,
  getPattern,
  listPatternIds,
  registerBuiltinPatterns,
  registerPatterns,
  resetPatternRegistry,
  validatePattern,
} from "../../src/patterns/index.js";
import { validatePatternComposition } from "../../src/patterns/index.js";
import {
  registerBuiltinPrimitives,
  resetPrimitiveRegistry,
  validatePrimitiveCall,
} from "../../src/primitives/index.js";
import { validateManifestAtStartup } from "../../src/manifest/index.js";

// Malformed inputs must be expressed as the declared type deliberately; the
// registry re-validates every field at runtime.
function asDefs(value: unknown): PatternDefinition[] {
  return value as PatternDefinition[];
}

const CAMERA_TRANSITION: PatternDefinition = {
  id: "camera.push-transition",
  version: "1.0.0",
  steps: [
    {
      primitiveId: "camera.move",
      order: 0,
      timing: { startFrame: 0, durationInFrames: 48 },
      defaultParams: { direction: "push", durationInFrames: 48 },
    },
    {
      primitiveId: "transition",
      order: 1,
      timing: { startFrame: 48, durationInFrames: 24 },
      defaultParams: { style: "fade", durationInFrames: 24 },
    },
  ],
  overridePoints: ["0.direction", "1.style"],
};

// A second Pattern with a DIFFERENT whitelist, used to prove the accept/reject
// contract is schema-driven rather than hard-coded to one entry.
const TRANSITION_ONLY: PatternDefinition = {
  id: "transition-only",
  version: "1.0.0",
  steps: [
    {
      primitiveId: "transition",
      order: 0,
      timing: { startFrame: 0, durationInFrames: 30 },
      defaultParams: { style: "slide", durationInFrames: 30 },
    },
  ],
  overridePoints: ["0.style"],
};

beforeEach(() => {
  resetPrimitiveRegistry();
  resetPatternRegistry();
  const primitives = registerBuiltinPrimitives();
  expect(primitives.valid).toBe(true);
});

describe("N03-03 patterns: registration", () => {
  it("AC1: registers a Pattern referencing two registered Primitives", () => {
    const result = registerPatterns([CAMERA_TRANSITION]);
    expect(result.valid).toBe(true);
    expect(result.registered.map((d) => d.id)).toEqual([
      "camera.push-transition",
    ]);
    expect(result.issues).toEqual([]);
    expect(listPatternIds()).toContain("camera.push-transition");

    const pattern = getPattern("camera.push-transition");
    expect(pattern?.steps).toHaveLength(2);
    expect(pattern?.overridePoints).toEqual(["0.direction", "1.style"]);
  });

  it("routes registration through the N03-01 manifest gate (kind pattern)", () => {
    const manifest = buildPatternManifest([CAMERA_TRANSITION]);
    const manifestResult = validateManifestAtStartup(manifest);
    expect(manifestResult.valid).toBe(true);
    expect(manifestResult.entries.map((e) => e.kind)).toEqual(["pattern"]);
    expect(manifestResult.entries[0]?.definitionRef).toBe(
      "capability:pattern/camera.push-transition",
    );
  });

  it("AC4: refuses a Pattern referencing an unregistered primitiveId, naming it", () => {
    const result = registerPatterns(
      asDefs([
        {
          ...CAMERA_TRANSITION,
          steps: [
            {
              primitiveId: "camera.teleport",
              order: 0,
              timing: { startFrame: 0, durationInFrames: 48 },
              defaultParams: { direction: "push", durationInFrames: 48 },
            },
          ],
          overridePoints: [],
        },
      ]),
    );
    expect(result.valid).toBe(false);
    expect(result.registered).toEqual([]);
    expect(
      result.issues.some(
        (i) =>
          i.path === "defs[0].steps[0].primitiveId" &&
          i.message.includes("camera.teleport") &&
          i.message.includes("not registered"),
      ),
    ).toBe(true);
    expect(listPatternIds()).toEqual([]);
  });

  it("§10: refuses a Pattern whose steps repeat an order", () => {
    const result = registerPatterns(
      asDefs([
        {
          ...CAMERA_TRANSITION,
          steps: [
            {
              primitiveId: "camera.move",
              order: 0,
              timing: { startFrame: 0, durationInFrames: 48 },
              defaultParams: { direction: "push", durationInFrames: 48 },
            },
            {
              primitiveId: "transition",
              order: 0,
              timing: { startFrame: 48, durationInFrames: 24 },
              defaultParams: { style: "fade", durationInFrames: 24 },
            },
          ],
          overridePoints: [],
        },
      ]),
    );
    expect(result.valid).toBe(false);
    expect(
      result.issues.some(
        (i) =>
          i.path === "defs[0].steps[1].order" &&
          i.message.includes("duplicate"),
      ),
    ).toBe(true);
  });

  it("refuses a Pattern carrying an executable payload field (no inline-code channel)", () => {
    const result = registerPatterns(
      asDefs([{ ...CAMERA_TRANSITION, code: "return eval('1')" }]),
    );
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.path === "defs[0].code")).toBe(true);
  });

  it("refuses an overridePoint that names a non-existent step", () => {
    const result = registerPatterns(
      asDefs([{ ...CAMERA_TRANSITION, overridePoints: ["9.direction"] }]),
    );
    expect(result.valid).toBe(false);
    expect(
      result.issues.some((i) => i.path === "defs[0].overridePoints[0]"),
    ).toBe(true);
  });

  it("refuses a Pattern id that collides with a registered Primitive id", () => {
    const result = registerPatterns(
      asDefs([{ ...CAMERA_TRANSITION, id: "camera.move" }]),
    );
    expect(result.valid).toBe(false);
    expect(
      result.issues.some(
        (i) => i.path === "defs[0].id" && i.message.includes("Primitive"),
      ),
    ).toBe(true);
  });

  it("fail-closed: one invalid definition registers nothing from the batch", () => {
    const result = registerPatterns(
      asDefs([
        CAMERA_TRANSITION,
        { ...TRANSITION_ONLY, id: "camera.move" },
      ]),
    );
    expect(result.valid).toBe(false);
    expect(result.registered).toEqual([]);
    expect(listPatternIds()).toEqual([]);
  });

  it("registers the built-in self-check Pattern", () => {
    const result = registerBuiltinPatterns();
    expect(result.valid).toBe(true);
    expect(result.registered.map((d) => d.id)).toEqual([
      BUILTIN_PATTERNS[0]?.id,
    ]);
  });
});

describe("N03-03 patterns: validatePattern acceptance criteria", () => {
  beforeEach(() => {
    const result = registerPatterns([CAMERA_TRANSITION, TRANSITION_ONLY]);
    expect(result.valid).toBe(true);
  });

  it("AC2: a whitelisted override with a legal value passes", () => {
    const result = validatePattern("camera.push-transition", {
      "0.direction": "orbit",
    });
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("AC3: a non-whitelisted override is rejected explicitly (never silently ignored)", () => {
    const result = validatePattern("camera.push-transition", {
      "1.durationInFrames": 999,
    });
    expect(result.valid).toBe(false);
    const issue = result.issues.find(
      (i) => i.path === "overrides.1.durationInFrames",
    );
    expect(issue).toBeDefined();
    expect(issue?.message).toContain("1.durationInFrames");
    expect(issue?.message).toContain("not an allowed override point");
    expect(issue?.message).toContain("camera.push-transition");
  });

  it("AC3 (stronger): a non-whitelisted override is rejected even when its value is legal", () => {
    // `1.durationInFrames: 24` equals the step's own default, so a
    // silent-pass-through implementation would accept it; the whitelist
    // contract must reject it regardless of value.
    const result = validatePattern("camera.push-transition", {
      "1.durationInFrames": 24,
    });
    expect(result.valid).toBe(false);
    expect(
      result.issues.some((i) => i.path === "overrides.1.durationInFrames"),
    ).toBe(true);
  });

  it("delegates whitelisted-field type validation to N03-02 (illegal enum rejected)", () => {
    const result = validatePattern("camera.push-transition", {
      "0.direction": "zoom",
    });
    expect(result.valid).toBe(false);
    const issue = result.issues.find(
      (i) => i.path === "steps[0].args.direction",
    );
    expect(issue).toBeDefined();
    expect(issue?.message).toContain("zoom");
    expect(issue?.message).toContain("push");
  });

  it("rejects an unknown Pattern id", () => {
    const result = validatePattern("does.not.exist", {
      "0.direction": "orbit",
    });
    expect(result.valid).toBe(false);
    expect(result.issues[0]?.path).toBe("id");
  });

  it("rejects a malformed override key", () => {
    const result = validatePattern("camera.push-transition", {
      nope: "orbit",
    });
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.path === "overrides.nope")).toBe(true);
  });
});

describe("N03-03 patterns: schema-driven whitelist (parameterized)", () => {
  beforeEach(() => {
    const result = registerPatterns([CAMERA_TRANSITION, TRANSITION_ONLY]);
    expect(result.valid).toBe(true);
  });

  // One contract-driven table across MULTIPLE Patterns (05 §1.5 风险 E 应对):
  // each entry is (pattern, allowed key/value, denied key/value). The same
  // assertions run for every row; there is no per-Pattern bespoke assertion set.
  const cases: readonly {
    patternId: string;
    allowedKey: string;
    allowedValue: unknown;
    deniedKey: string;
    deniedValue: unknown;
  }[] = [
    {
      patternId: "camera.push-transition",
      allowedKey: "0.direction",
      allowedValue: "dolly",
      deniedKey: "0.durationInFrames",
      deniedValue: 48,
    },
    {
      patternId: "camera.push-transition",
      allowedKey: "1.style",
      allowedValue: "wipe",
      deniedKey: "1.styleX",
      deniedValue: "wipe",
    },
    {
      patternId: "transition-only",
      allowedKey: "0.style",
      allowedValue: "dissolve",
      deniedKey: "0.direction",
      deniedValue: "orbit",
    },
  ];

  for (const c of cases) {
    it(`${c.patternId}: accepts whitelisted ${c.allowedKey}, rejects ${c.deniedKey}`, () => {
      const accepted = validatePattern(c.patternId, {
        [c.allowedKey]: c.allowedValue,
      });
      expect(accepted.valid, `accept ${c.allowedKey}`).toBe(true);

      const rejected = validatePattern(c.patternId, {
        [c.deniedKey]: c.deniedValue,
      });
      expect(rejected.valid, `reject ${c.deniedKey}`).toBe(false);
      expect(
        rejected.issues.some((i) => i.path === `overrides.${c.deniedKey}`),
      ).toBe(true);
    });
  }
});

describe("N03-03 patterns: property — delegation to N03-02", () => {
  beforeEach(() => {
    const result = registerPatterns([CAMERA_TRANSITION]);
    expect(result.valid).toBe(true);
  });

  it("§10: whitelisted-field validation agrees with validatePrimitiveCall", () => {
    // Deterministic LCG drives a spread of value shapes plus explicit samples.
    let state = 0x5eed1234;
    const nextInt = () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state | 0;
    };
    const pool: unknown[] = [
      "push",
      "pull",
      "orbit",
      "dolly",
      "follow",
      "zoom",
      "",
      42,
      -1,
      1.5,
      Number.NaN,
      true,
      false,
      null,
      undefined,
      { nope: true },
      ["push"],
    ];
    for (let i = 0; i < 500; i += 1) {
      pool.push(nextInt());
    }

    for (const value of pool) {
      const overrides = { "0.direction": value };
      const patternResult = validatePattern(
        "camera.push-transition",
        overrides,
      );
      const primitiveResult = validatePrimitiveCall("camera.move", {
        direction: value,
        durationInFrames: 48,
      });
      expect(
        patternResult.valid,
        `direction=${JSON.stringify(value ?? null)}`,
      ).toBe(primitiveResult.valid);
    }
  });
});

describe("N03-03 patterns: FIX-01-R2 effective duration diagnostic deduplication", () => {
  // A Pattern that EXPLICITLY whitelists `durationInFrames` as an override point.
  // Its default duration (48) equals its `timing.durationInFrames` (48), so the
  // definition itself is valid; only a DIFFERING or INVALID override (or an
  // explicit default override) exposes the single-duration diagnostic behaviour.
  const DURATION_OVERRIDABLE: PatternDefinition = {
    id: "camera.duration-override",
    version: "1.0.0",
    steps: [
      {
        primitiveId: "camera.move",
        order: 0,
        timing: { startFrame: 0, durationInFrames: 48 },
        defaultParams: { direction: "push", durationInFrames: 48 },
      },
    ],
    overridePoints: ["0.durationInFrames"],
  };

  const TIMING_PATH = "steps[0].timing.durationInFrames";
  const PRIMITIVE_PATH = "steps[0].args.durationInFrames";

  beforeEach(() => {
    const result = registerPatterns([DURATION_OVERRIDABLE]);
    expect(result.valid).toBe(true);
  });

  it("R2: a valid override that differs from timing yields exactly one timing mismatch", () => {
    const result = validatePattern("camera.duration-override", {
      "0.durationInFrames": 72,
    });
    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.path).toBe(TIMING_PATH);
    expect(result.issues.some((i) => i.path === PRIMITIVE_PATH)).toBe(false);
  });

  it("R2: a valid override equal to timing passes with no issues", () => {
    const result = validatePattern("camera.duration-override", {
      "0.durationInFrames": 48,
    });
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
  });

  // Invalid effective durations (`0`, fractional, string, `NaN`, `Infinity`,
  // an integer beyond `Number.MAX_SAFE_INTEGER`): the single invalid
  // `durationInFrames` value must produce ONLY the N03-02 Primitive
  // type/domain diagnostic. The Pattern timing-alignment check must stay silent
  // so one invalid value is never reported twice (N03-03-FIX-01-R2;
  // N03-03-FIX-02 locks the non-finite / unsafe-large column, same shape as 0/NaN).
  const invalidEffectiveValues: readonly { label: string; value: unknown }[] = [
    { label: "0", value: 0 },
    { label: "fractional 48.5", value: 48.5 },
    { label: "string \"48\"", value: "48" },
    { label: "NaN", value: Number.NaN },
    { label: "Infinity", value: Number.POSITIVE_INFINITY },
    {
      label: "unsafe-large integer (MAX_SAFE_INTEGER + 1)",
      value: Number.MAX_SAFE_INTEGER + 1,
    },
  ];

  for (const { label, value } of invalidEffectiveValues) {
    it(`R2: invalid effective duration (${label}) keeps only the Primitive diagnostic`, () => {
      const result = validatePattern("camera.duration-override", {
        "0.durationInFrames": value,
      });
      expect(result.valid).toBe(false);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.path).toBe(PRIMITIVE_PATH);
      expect(result.issues.some((i) => i.path === TIMING_PATH)).toBe(false);
    });
  }

  it("R2: NaN is exercised through the pure composition validator (JSON cannot carry NaN)", () => {
    // The public `validatePattern(id, overrides)` path takes a plain JS object,
    // and JSON has no NaN literal, so a NaN override can only originate from
    // in-process code. The pure `validatePatternComposition` is called directly
    // on an inline definition to make that reality explicit and to keep the NaN
    // row distinct from the JSON-shaped rows above.
    const def: PatternDefinition = {
      ...DURATION_OVERRIDABLE,
      steps: [
        {
          ...DURATION_OVERRIDABLE.steps[0]!,
          defaultParams: { direction: "push", durationInFrames: Number.NaN },
        },
      ],
      overridePoints: [],
    };
    const result = validatePatternComposition(def);
    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.path).toBe(PRIMITIVE_PATH);
    expect(result.issues.some((i) => i.path === TIMING_PATH)).toBe(false);
  });

  it("R2: default path still enforces alignment (defaultParams differs from timing)", () => {
    const mismatchedDefault: PatternDefinition = {
      ...DURATION_OVERRIDABLE,
      steps: [
        {
          ...DURATION_OVERRIDABLE.steps[0]!,
          defaultParams: { direction: "push", durationInFrames: 24 },
        },
      ],
      overridePoints: [],
    };
    const result = validatePatternComposition(mismatchedDefault);
    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.path).toBe(TIMING_PATH);
  });

  it("R2: an invalid timing duration is reported once, not duplicated by the alignment check", () => {
    // `timing.durationInFrames = 0` is invalid while the effective default (48)
    // is valid. `checkTiming` owns the timing diagnostic; the alignment check
    // must not add a second one for the same timing value.
    const invalidTiming: PatternDefinition = {
      ...DURATION_OVERRIDABLE,
      steps: [
        {
          primitiveId: "camera.move",
          order: 0,
          timing: { startFrame: 0, durationInFrames: 0 },
          defaultParams: { direction: "push", durationInFrames: 48 },
        },
      ],
      overridePoints: [],
    };
    const result = validatePatternComposition(invalidTiming);
    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.path).toBe(TIMING_PATH);
    expect(result.issues[0]?.message).toContain("safe integer >= 1");
  });
});

describe("N03-03 patterns: no code-generation surface", () => {
  it("§10/§11-5: registry + validator contain no eval/exec/new Function/dynamic import", () => {
    const sources = [
      registerPatterns,
      registerBuiltinPatterns,
      validatePattern,
      validatePatternComposition,
      buildPatternManifest,
      getPattern,
    ]
      .map((fn) => Function.prototype.toString.call(fn))
      .join("\n");

    const forbidden = [
      /eval\s*\(/,
      /new\s+Function/,
      /exec\s*\(/,
      /import\s*\(/,
      /require\s*\(/,
    ];
    for (const pattern of forbidden) {
      expect(pattern.test(sources), String(pattern)).toBe(false);
    }
  });
});
