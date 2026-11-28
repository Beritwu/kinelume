import { describe, expect, it } from "vitest";

import type { DiagnosticEnvelope, DiagnosticSource } from "./contract.js";
import { createDiagnostic } from "./builder.js";
import { isValidDiagnosticEnvelope } from "./validation.js";

function validDiagnostic(
  overrides: Partial<DiagnosticEnvelope> = {},
): DiagnosticEnvelope {
  return {
    phase: "capture",
    severity: "error",
    code: "FRAME_CAPTURE_FAILED",
    message: "timeout",
    ...overrides,
  };
}

describe("createDiagnostic", () => {
  it("returns a valid envelope for the node §11.1 example", () => {
    const envelope = createDiagnostic({
      phase: "capture",
      severity: "error",
      code: "FRAME_CAPTURE_FAILED",
      message: "timeout",
    });

    expect(isValidDiagnosticEnvelope(envelope)).toBe(true);
    expect(envelope).toEqual(validDiagnostic());
  });

  it("preserves all optional fields when provided", () => {
    const envelope = createDiagnostic(
      validDiagnostic({
        source: { file: "scene.ts", line: 12, col: 4 },
        frame: 30,
        stack: "Error: boom\n  at render (scene.ts:12:4)",
        rendererSpecific: { puppeteerErrorCode: "ERR_X" },
      }),
    );

    expect(envelope.source).toEqual({ file: "scene.ts", line: 12, col: 4 });
    expect(envelope.frame).toBe(30);
    expect(envelope.stack).toContain("boom");
    expect(envelope.rendererSpecific).toEqual({
      puppeteerErrorCode: "ERR_X",
    });
  });

  it("shallow-copies nested objects instead of aliasing the input", () => {
    const rendererSpecific = { lintRuleId: "non_deterministic_code" };
    const source = { file: "a.html" };
    const envelope = createDiagnostic(
      validDiagnostic({ rendererSpecific, source }),
    );

    expect(envelope.rendererSpecific).not.toBe(rendererSpecific);
    expect(envelope.source).not.toBe(source);
  });

  it("rejects a runtime-invalid input (missing required message)", () => {
    const incomplete = {
      phase: "capture",
      severity: "error",
      code: "FRAME_CAPTURE_FAILED",
    } as unknown as DiagnosticEnvelope;

    expect(() => createDiagnostic(incomplete)).toThrow(TypeError);
  });

  it("rejects a runtime-invalid input (non-enum phase)", () => {
    const invalid = validDiagnostic({
      phase: "unknown-phase" as unknown as DiagnosticEnvelope["phase"],
    });

    expect(() => createDiagnostic(invalid)).toThrow(TypeError);
  });
});

describe("isValidDiagnosticEnvelope", () => {
  it("accepts a legal envelope without optional fields", () => {
    expect(isValidDiagnosticEnvelope(validDiagnostic())).toBe(true);
  });

  it("accepts a legal envelope with every optional field", () => {
    expect(
      isValidDiagnosticEnvelope(
        validDiagnostic({
          source: { file: "scene.ts", line: 1, col: 1 },
          frame: 0,
          stack: "stack",
          rendererSpecific: { esbuildHint: "did you mean ...?" },
        }),
      ),
    ).toBe(true);
  });

  it("rejects a non-enum phase (node §11.2)", () => {
    expect(
      isValidDiagnosticEnvelope(
        validDiagnostic({
          phase: "unknown-phase" as unknown as DiagnosticEnvelope["phase"],
        }),
      ),
    ).toBe(false);
  });

  it("rejects a non-enum severity", () => {
    expect(
      isValidDiagnosticEnvelope(
        validDiagnostic({
          severity: "critical" as unknown as DiagnosticEnvelope["severity"],
        }),
      ),
    ).toBe(false);
  });

  it("rejects an object missing the required message (node §11.4)", () => {
    expect(
      isValidDiagnosticEnvelope({
        phase: "capture",
        severity: "error",
        code: "FRAME_CAPTURE_FAILED",
      }),
    ).toBe(false);
  });

  it("rejects empty or non-string code and message", () => {
    expect(isValidDiagnosticEnvelope(validDiagnostic({ code: "" }))).toBe(false);
    expect(isValidDiagnosticEnvelope(validDiagnostic({ message: "" }))).toBe(
      false,
    );
    expect(
      isValidDiagnosticEnvelope(
        validDiagnostic({ code: 7 as unknown as string }),
      ),
    ).toBe(false);
    expect(
      isValidDiagnosticEnvelope(
        validDiagnostic({ message: null as unknown as string }),
      ),
    ).toBe(false);
  });

  it("rejects a malformed source", () => {
    expect(
      isValidDiagnosticEnvelope(
        validDiagnostic({
          source: "scene.ts" as unknown as DiagnosticSource,
        }),
      ),
    ).toBe(false);
    expect(
      isValidDiagnosticEnvelope(
        validDiagnostic({
          source: { line: -1 },
        }),
      ),
    ).toBe(false);
    expect(
      isValidDiagnosticEnvelope(
        validDiagnostic({
          source: { col: 1.5 },
        }),
      ),
    ).toBe(false);
    expect(
      isValidDiagnosticEnvelope(
        validDiagnostic({
          source: { file: 3 as unknown as string },
        }),
      ),
    ).toBe(false);
  });

  it("rejects a malformed frame or stack", () => {
    expect(isValidDiagnosticEnvelope(validDiagnostic({ frame: -1 }))).toBe(false);
    expect(isValidDiagnosticEnvelope(validDiagnostic({ frame: 1.5 }))).toBe(
      false,
    );
    expect(
      isValidDiagnosticEnvelope(
        validDiagnostic({ stack: 42 as unknown as string }),
      ),
    ).toBe(false);
  });

  it("rejects a non-object rendererSpecific", () => {
    expect(
      isValidDiagnosticEnvelope(
        validDiagnostic({
          rendererSpecific: "hint" as unknown as Record<string, unknown>,
        }),
      ),
    ).toBe(false);
    expect(
      isValidDiagnosticEnvelope(
        validDiagnostic({
          rendererSpecific: [] as unknown as Record<string, unknown>,
        }),
      ),
    ).toBe(false);
  });

  it("rejects null, undefined, arrays and primitives", () => {
    expect(isValidDiagnosticEnvelope(null)).toBe(false);
    expect(isValidDiagnosticEnvelope(undefined)).toBe(false);
    expect(isValidDiagnosticEnvelope([])).toBe(false);
    expect(isValidDiagnosticEnvelope("capture")).toBe(false);
    expect(isValidDiagnosticEnvelope(7)).toBe(false);
  });
});

describe("rendererSpecific escape hatch", () => {
  it("survives a JSON serialize/deserialize round trip (node §11.3)", () => {
    const envelope = createDiagnostic(
      validDiagnostic({
        rendererSpecific: { puppeteerErrorCode: "ERR_X" },
      }),
    );

    const roundTripped: unknown = JSON.parse(JSON.stringify(envelope));

    expect(isValidDiagnosticEnvelope(roundTripped)).toBe(true);
    expect(
      (roundTripped as DiagnosticEnvelope).rendererSpecific,
    ).toEqual({ puppeteerErrorCode: "ERR_X" });
  });
});
