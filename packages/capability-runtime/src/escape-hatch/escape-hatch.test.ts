// Tests for the Engine Escape Hatch Contract
// (N03-06-engine-escape-hatch-contract).
//
// Maps to node doc §10 (Tests Required) and §11 (Acceptance Criteria):
//   - accept path: a v1-scope renderer with visibility "app" registers;
//   - reject path: a DEFER renderer (blender/manim) is refused with a precise
//     "v1 DEFER, not in frozen scope" diagnostic;
//   - reject path: any visibility other than "app" (e.g. "model") is refused,
//     and a missing visibility is fail-closed;
//   - reject path: a freeform/script operation string is refused;
//   - reject path: unknown fields (inline code channel) are refused;
//   - fail-closed: no partial registration when a batch contains an invalid def;
//   - regression: every listed entry has visibility === "app" (default-invisible
//     evidence for N08-05/N09-01);
//   - no-execution surface: the module contains no eval/exec/dynamic-import,
//     no subprocess, and no renderer implementation.

import { describe, expect, it } from "vitest";
import type {
  EscapeHatchDefinition,
  EscapeHatchRejection,
  RegistrationResult,
} from "./index.js";
import {
  BUILTIN_ESCAPE_HATCHES,
  ESCAPE_HATCH_OPERATIONS_BY_RENDERER,
  ESCAPE_HATCH_VISIBILITY,
  V1_RENDERER_IDS,
  listEscapeHatches,
  registerEscapeHatches,
  validateEscapeHatchDefinition,
} from "./index.js";

// Test-only cast helper: the validator re-checks every field at runtime (the
// value may arrive from persisted/build-time data), so malformed inputs must be
// expressed as the declared type deliberately.
function asDef(value: unknown): EscapeHatchDefinition {
  return value as EscapeHatchDefinition;
}

// Under `noUncheckedIndexedAccess` the first batch rejection is possibly
// undefined; these tests always expect exactly one, so fail loudly otherwise.
function firstRejected(result: RegistrationResult): EscapeHatchRejection {
  const rejection = result.rejected[0];
  if (rejection === undefined) {
    throw new Error("expected at least one rejected definition");
  }
  return rejection;
}

const SHA256 =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

describe("N03-06 escape hatch: accept path", () => {
  it("AC1: a rendererId 'remotion', operation 'render', visibility 'app' definition registers", () => {
    const definition = asDef({
      rendererId: "remotion",
      operation: "render",
      visibility: "app",
    });

    const result = registerEscapeHatches([definition]);

    expect(result.ok).toBe(true);
    expect(result.rejected).toHaveLength(0);
    expect(result.registered).toHaveLength(1);
    expect(listEscapeHatches()).toContainEqual({
      rendererId: "remotion",
      operation: "render",
      visibility: "app",
    });
  });

  it("accepts a content-addressed documentRef of the frozen IR shape", () => {
    const result = registerEscapeHatches([
      asDef({
        rendererId: "canvas",
        operation: "seek",
        documentRef: SHA256,
        visibility: "app",
      }),
    ]);

    expect(result.ok).toBe(true);
    expect(result.registered[0]?.documentRef).toBe(SHA256);
  });

  it("registers the built-in self-check declaration when passed to the registration entry", () => {
    const result = registerEscapeHatches(BUILTIN_ESCAPE_HATCHES);

    expect(result.ok).toBe(true);
    expect(result.registered).toHaveLength(1);
    expect(result.registered[0]).toMatchObject({
      rendererId: "remotion",
      operation: "render",
      visibility: "app",
    });
  });

  it("has a frozen v1 scope of exactly the CORE/OPTIONAL/PLUGIN renderer ids", () => {
    expect([...V1_RENDERER_IDS]).toEqual([
      "canvas",
      "remotion",
      "ffmpeg",
      "hyperframes",
      "svg",
      "three",
    ]);
    expect(ESCAPE_HATCH_VISIBILITY).toBe("app");
    // Every v1 renderer exposes at least one fixed engine verb and none expose
    // a freeform/scripting verb.
    for (const rendererId of V1_RENDERER_IDS) {
      expect(ESCAPE_HATCH_OPERATIONS_BY_RENDERER[rendererId].length).toBeGreaterThan(0);
    }
  });
});

describe("N03-06 escape hatch: reject path (renderer scope)", () => {
  it("AC2: rendererId 'blender' is refused with a v1 DEFER diagnostic", () => {
    const result = registerEscapeHatches([
      asDef({ rendererId: "blender", operation: "render", visibility: "app" }),
    ]);

    expect(result.ok).toBe(false);
    expect(result.registered).toHaveLength(0);
    const issue = firstRejected(result).issues.find(
      (i) => i.path === "definition.rendererId",
    );
    expect(issue).toBeDefined();
    expect(issue?.message).toContain("blender");
    expect(issue?.message).toContain("DEFER");
  });

  it("rendererId 'manim' is refused with a v1 DEFER diagnostic", () => {
    const result = registerEscapeHatches([
      asDef({ rendererId: "manim", operation: "render", visibility: "app" }),
    ]);

    expect(result.ok).toBe(false);
    const issue = firstRejected(result).issues.find(
      (i) => i.path === "definition.rendererId",
    );
    expect(issue?.message).toContain("manim");
    expect(issue?.message).toContain("DEFER");
  });

  it("a REJECT/unknown renderer id is refused as outside the frozen v1 scope", () => {
    const result = registerEscapeHatches([
      asDef({ rendererId: "webgpu", operation: "render", visibility: "app" }),
    ]);

    expect(result.ok).toBe(false);
    const issue = firstRejected(result).issues.find(
      (i) => i.path === "definition.rendererId",
    );
    expect(issue).toBeDefined();
    expect(issue?.message).toContain("webgpu");
    expect(issue?.message).toContain("v1");
  });

  it("a missing rendererId is refused (fail-closed)", () => {
    const result = registerEscapeHatches([
      asDef({ operation: "render", visibility: "app" }),
    ]);

    expect(result.ok).toBe(false);
    expect(
      firstRejected(result).issues.some(
        (i) => i.path === "definition.rendererId",
      ),
    ).toBe(true);
  });
});

describe("N03-06 escape hatch: reject path (visibility)", () => {
  it("AC3: visibility 'model' is refused, naming v1's app-only support", () => {
    const result = registerEscapeHatches([
      asDef({ rendererId: "remotion", operation: "render", visibility: "model" }),
    ]);

    expect(result.ok).toBe(false);
    expect(result.registered).toHaveLength(0);
    const issue = firstRejected(result).issues.find(
      (i) => i.path === "definition.visibility",
    );
    expect(issue).toBeDefined();
    expect(issue?.message).toContain("model");
    expect(issue?.message).toContain('"app"');
    expect(issue?.message).toContain("v1");
  });

  it("a missing visibility is refused (fail-closed, no implicit model visibility)", () => {
    const result = registerEscapeHatches([
      asDef({ rendererId: "remotion", operation: "render" }),
    ]);

    expect(result.ok).toBe(false);
    expect(
      firstRejected(result).issues.some(
        (i) => i.path === "definition.visibility",
      ),
    ).toBe(true);
  });
});

describe("N03-06 escape hatch: reject path (operation)", () => {
  it("a freeform/script operation string is refused", () => {
    const result = registerEscapeHatches([
      asDef({
        rendererId: "remotion",
        operation: "import('child_process').execSync('rm -rf /')",
        visibility: "app",
      }),
    ]);

    expect(result.ok).toBe(false);
    const issue = firstRejected(result).issues.find(
      (i) => i.path === "definition.operation",
    );
    expect(issue).toBeDefined();
    expect(issue?.message).toContain("operation");
    expect(issue?.message).toContain("remotion");
  });

  it("an operation not allowed for the renderer is refused", () => {
    // canvas exposes render|seek but not still.
    const result = registerEscapeHatches([
      asDef({ rendererId: "canvas", operation: "still", visibility: "app" }),
    ]);

    expect(result.ok).toBe(false);
    expect(
      firstRejected(result).issues.some(
        (i) => i.path === "definition.operation",
      ),
    ).toBe(true);
  });
});

describe("N03-06 escape hatch: reject path (no inline code channel)", () => {
  it("an unknown field (e.g. `code`) is refused", () => {
    const result = registerEscapeHatches([
      asDef({
        rendererId: "remotion",
        operation: "render",
        visibility: "app",
        code: "execute()",
      }),
    ]);

    expect(result.ok).toBe(false);
    const issue = firstRejected(result).issues.find(
      (i) => i.path === "definition.code",
    );
    expect(issue).toBeDefined();
    expect(issue?.message).toContain("code");
  });

  it("a malformed documentRef is refused", () => {
    const result = registerEscapeHatches([
      asDef({
        rendererId: "remotion",
        operation: "render",
        documentRef: "not-a-content-address",
        visibility: "app",
      }),
    ]);

    expect(result.ok).toBe(false);
    expect(
      firstRejected(result).issues.some(
        (i) => i.path === "definition.documentRef",
      ),
    ).toBe(true);
  });
});

describe("N03-06 escape hatch: fail-closed registration", () => {
  it("a batch with one invalid definition registers nothing (no partial load)", () => {
    const before = listEscapeHatches().length;
    const result = registerEscapeHatches([
      asDef({ rendererId: "svg", operation: "render", visibility: "app" }),
      asDef({ rendererId: "blender", operation: "render", visibility: "app" }),
    ]);

    expect(result.ok).toBe(false);
    expect(result.registered).toHaveLength(0);
    expect(result.rejected).toHaveLength(1);
    expect(firstRejected(result).index).toBe(1);
    expect(listEscapeHatches()).toHaveLength(before);
  });

  it("validateEscapeHatchDefinition reports invalid without touching the registry", () => {
    const before = listEscapeHatches().length;
    const result = validateEscapeHatchDefinition(
      asDef({ rendererId: "manim", operation: "render", visibility: "app" }),
    );

    expect(result.valid).toBe(false);
    expect(result.issues.length).toBeGreaterThan(0);
    expect(listEscapeHatches()).toHaveLength(before);
  });
});

describe("N03-06 escape hatch: default-invisible regression", () => {
  it("AC4: every listed entry has visibility === 'app'", () => {
    const entries = listEscapeHatches();

    for (const entry of entries) {
      expect(entry.visibility).toBe("app");
    }
  });

  it("listEscapeHatches returns a frozen copy that cannot mutate the registry", () => {
    const snapshot = listEscapeHatches();
    const lengthBefore = snapshot.length;

    expect(Object.isFrozen(snapshot)).toBe(true);
    for (const entry of snapshot) {
      expect(Object.isFrozen(entry)).toBe(true);
    }

    expect(() =>
      (snapshot as EscapeHatchDefinition[]).push(
        asDef({ rendererId: "svg", operation: "render", visibility: "app" }),
      ),
    ).toThrow();

    expect(listEscapeHatches()).toHaveLength(lengthBefore);
  });
});

describe("N03-06 escape hatch: no execution surface", () => {
  it("the public functions contain no code-execution or dynamic-import surface", () => {
    const sources = [
      validateEscapeHatchDefinition.toString(),
      registerEscapeHatches.toString(),
      listEscapeHatches.toString(),
    ].join("\n");

    const forbidden = [
      /eval\s*\(/,
      /new\s+Function/,
      /exec\s*\(/,
      /import\s*\(/,
      /require\s*\(/,
      /child_process/,
      /spawn\s*\(/,
      /render\s*\(/,
    ];

    for (const pattern of forbidden) {
      expect(pattern.test(sources)).toBe(false);
    }
  });
});
