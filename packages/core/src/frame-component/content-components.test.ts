// FP37-content-component-pack-v1 — the content-component parameter contract.
//
// The model boundary: a component accepts typed parameters only, and an illegal
// parameter set is refused BEFORE any frame is produced (node document §6 items
// 7-8, §10, §11). This suite is pure and browser-free.
import { describe, expect, it } from "vitest";

import {
  CONTENT_CHART_TYPES,
  CONTENT_CODE_LANGUAGES,
  CONTENT_COMPONENT_IDS,
  CONTENT_COMPONENT_PACK,
  CONTENT_COMPONENT_VERSION,
  CONTENT_MAX_TEXT_LENGTH,
  ContentComponentParamError,
  assertContentComponentId,
  assertContentComponentParams,
  isContentComponentId,
  validateContentComponentParams,
} from "./content-components.js";

const CAS = `sha256:${"a".repeat(64)}`;

const codeProps = {
  width: 320,
  height: 240,
  source: "const a = 1;\nconsole.log(a);",
  language: "typescript",
};

const terminalProps = {
  width: 320,
  height: 240,
  entries: [{ command: "npm test", output: "1 passing", exitCode: 0 }],
};

const chartProps = {
  width: 320,
  height: 240,
  chartType: "bar",
  series: [{ name: "loss", values: [1, 2, 3] }],
  axis: { xLabel: "epoch", yLabel: "loss" },
};

const architectureProps = {
  width: 320,
  height: 240,
  nodes: [
    { id: "a", label: "Model", x: 10, y: 10, width: 80, height: 40 },
    { id: "b", label: "Dataset", x: 200, y: 10, width: 80, height: 40 },
  ],
  edges: [{ from: "a", to: "b", label: "trains" }],
};

const imageProps = { width: 320, height: 240, assetHash: CAS, fit: "cover" };

const css3dProps = {
  width: 320,
  height: 240,
  plane: { text: "content", background: "#101010" },
  transforms: [{ rotateY: 30 }, { rotateY: 60 }],
};

describe("FP37 §6 — the closed content-component set", () => {
  it("registers exactly the six listed classes", () => {
    expect([...CONTENT_COMPONENT_IDS]).toEqual([
      "content.code",
      "content.terminal",
      "content.chart",
      "content.architecture",
      "content.image",
      "content.css3d",
    ]);
  });

  it("accepts only flat content.<name> ids (no separators or traversal)", () => {
    expect(isContentComponentId("content.code")).toBe(true);
    expect(isContentComponentId("content../code")).toBe(false);
    expect(isContentComponentId("content.")).toBe(false);
    expect(isContentComponentId("content.code/extra")).toBe(false);
    expect(isContentComponentId("terminal")).toBe(false);
  });

  it("keeps the fixed language and chart-type vocabularies non-empty and closed", () => {
    expect(CONTENT_CODE_LANGUAGES.length).toBeGreaterThan(10);
    expect([...CONTENT_CHART_TYPES]).toEqual(["bar", "line", "pie"]);
  });
});

describe("FP37 §10 — valid parameters pass", () => {
  const cases: readonly [string, Record<string, unknown>][] = [
    ["content.code", codeProps],
    ["content.terminal", terminalProps],
    ["content.chart", chartProps],
    ["content.architecture", architectureProps],
    ["content.image", imageProps],
    ["content.css3d", css3dProps],
  ];
  for (const [id, params] of cases) {
    it(`${id}: accepts a well-formed parameter set`, () => {
      const result = validateContentComponentParams(id, params);
      expect(result.issues).toEqual([]);
      expect(result.valid).toBe(true);
    });
  }
});

describe("FP37 §10/§11 — illegal parameters are refused (fail-closed)", () => {
  it("rejects an unknown component id", () => {
    const result = validateContentComponentParams("content.nope", {});
    expect(result.valid).toBe(false);
    expect(result.issues[0]?.code).toBe("CONTENT_PARAM_UNKNOWN_COMPONENT");
  });

  it("rejects an unknown language", () => {
    const result = validateContentComponentParams("content.code", {
      ...codeProps,
      language: "brainfuck",
    });
    expect(result.valid).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("CONTENT_PARAM_UNKNOWN_LANGUAGE");
  });

  it("rejects a language that smuggles a script", () => {
    const result = validateContentComponentParams("content.code", {
      ...codeProps,
      language: "python; require('child_process').exec('rm -rf /')",
    });
    expect(result.valid).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("CONTENT_PARAM_SCRIPT");
  });

  it("rejects oversize text", () => {
    const result = validateContentComponentParams("content.code", {
      ...codeProps,
      source: "x".repeat(CONTENT_MAX_TEXT_LENGTH + 1),
    });
    expect(result.valid).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("CONTENT_PARAM_TEXT_TOO_LONG");
  });

  it("rejects a path or URL where a CAS address is required (image)", () => {
    for (const bad of ["/etc/passwd", "../secret.png", "C:\\Windows\\system32", "https://evil.example/x.png"]) {
      const result = validateContentComponentParams("content.image", {
        ...imageProps,
        assetHash: bad,
      });
      expect(result.valid, `expected ${bad} to be refused`).toBe(false);
      expect(result.issues.map((i) => i.code)).toContain("CONTENT_PARAM_PATH");
    }
  });

  it("rejects an unknown chart type", () => {
    const result = validateContentComponentParams("content.chart", {
      ...chartProps,
      chartType: "radar",
    });
    expect(result.valid).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("CONTENT_PARAM_UNKNOWN_CHART_TYPE");
  });

  it("rejects a CSS 3D transform beyond its bound", () => {
    const result = validateContentComponentParams("content.css3d", {
      ...css3dProps,
      transforms: [{ rotateY: 30 }, { rotateY: 9999 }],
    });
    expect(result.valid).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("CONTENT_PARAM_OUT_OF_RANGE");
  });

  it("rejects an architecture edge that names an undeclared node", () => {
    const result = validateContentComponentParams("content.architecture", {
      ...architectureProps,
      edges: [{ from: "a", to: "ghost" }],
    });
    expect(result.valid).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("CONTENT_PARAM_STRUCTURE");
  });

  it("rejects an undeclared parameter", () => {
    const result = validateContentComponentParams("content.code", {
      ...codeProps,
      exec: "rm -rf /",
    });
    expect(result.valid).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("CONTENT_PARAM_UNDECLARED");
  });

  it("assertContentComponentParams throws a typed error on an illegal set", () => {
    expect(() =>
      assertContentComponentParams("content.code", { ...codeProps, language: "nope" }),
    ).toThrow(ContentComponentParamError);
    expect(assertContentComponentParams("content.code", codeProps)).toBe(codeProps);
  });

  it("assertContentComponentId refuses an unregistered id", () => {
    expect(() => assertContentComponentId("content.ghost")).toThrow(ContentComponentParamError);
    expect(assertContentComponentId("content.chart")).toBe("content.chart");
  });
});

describe("FP37 §6 item 7 — the FP36-consumable pack manifest data", () => {
  it("declares every component as wired with a proving check reference", () => {
    expect(CONTENT_COMPONENT_PACK.packId).toBe("content-component-pack-v1");
    expect(CONTENT_COMPONENT_PACK.version).toBe(CONTENT_COMPONENT_VERSION);
    expect(CONTENT_COMPONENT_PACK.components.map((c) => c.id)).toEqual([...CONTENT_COMPONENT_IDS]);
    for (const component of CONTENT_COMPONENT_PACK.components) {
      expect(component.implementationStatus).toBe("wired");
      expect(component.checks.length).toBeGreaterThan(0);
    }
  });
});
