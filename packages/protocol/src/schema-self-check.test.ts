// N02-01-boundary-ir-schema — schema self-check suite.
//
// Verifies the B' boundary-contract IR JSON Schema set under ../schema/:
//   * each document is a valid JSON Schema draft 2020-12 document (meta-schema);
//   * each document declares exactly the fields sketched in
//     docs/research/motion-mcp-arch-review/04-motion-ir-evaluation.md §5;
//   * no inline motion-model first-class field (camera/layout/shape/scene) exists;
//   * EscapeHatch / AcceptanceRef reject executable / embedded-logic fields;
//   * each entity accepts a minimal legal sample;
//   * Easing.params is conditional on type="cubicBezier".
import { describe, expect, it } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv";

import {
  AcceptanceRefSchema,
  AssetSchema,
  CapabilityInvocationSchema,
  EasingSchema,
  EscapeHatchSchema,
  ProjectSchema,
  RendererBindingSchema,
  ShotSchema,
} from "./index.js";

const SHA256 = `sha256:${"a".repeat(64)}`;

interface EntityCase {
  readonly name: string;
  readonly id: string;
  readonly schema: Record<string, unknown>;
  readonly fields: readonly string[];
  readonly sample: Record<string, unknown>;
}

const rendererBinding = {
  rendererId: "remotion",
  document: { kind: "tsx", ref: SHA256 },
};

const entities: readonly EntityCase[] = [
  {
    name: "Project",
    id: "https://motion.local/protocol/schema/project.schema.json",
    schema: ProjectSchema,
    fields: ["schemaVersion", "id", "composition", "seed", "assets", "shots"],
    sample: {
      schemaVersion: "0.1",
      id: "project-1",
      composition: { width: 1920, height: 1080, fps: 30, durationInFrames: 90 },
      seed: 42,
      assets: [{ id: SHA256, kind: "image", uri: "file:///asset.png" }],
      shots: [
        {
          id: "shot-1",
          order: 0,
          time: { startFrame: 0, durationInFrames: 90 },
          renderer: rendererBinding,
          acceptance: [{ specId: "deterministic" }],
        },
      ],
    },
  },
  {
    name: "Asset",
    id: "https://motion.local/protocol/schema/asset.schema.json",
    schema: AssetSchema,
    fields: ["id", "kind", "uri", "meta"],
    sample: { id: SHA256, kind: "image" },
  },
  {
    name: "Shot",
    id: "https://motion.local/protocol/schema/shot.schema.json",
    schema: ShotSchema,
    fields: [
      "id",
      "order",
      "time",
      "renderer",
      "capability",
      "escapeHatch",
      "acceptance",
      "provenance",
      "transitionOut",
      "sourceAssets",
      "styleBinding",
      "libraryBindingRef",
    ],
    sample: {
      id: "shot-1",
      order: 0,
      time: { startFrame: 0, durationInFrames: 90 },
      renderer: rendererBinding,
      acceptance: [],
    },
  },
  {
    name: "RendererBinding",
    id: "https://motion.local/protocol/schema/renderer-binding.schema.json",
    schema: RendererBindingSchema,
    fields: ["rendererId", "document", "deterministic"],
    sample: rendererBinding,
  },
  {
    name: "CapabilityInvocation",
    id: "https://motion.local/protocol/schema/capability-invocation.schema.json",
    schema: CapabilityInvocationSchema,
    // VM-REQ-RUNTIME-ASSET-SEPARATION-001 S2 (A04) extends the frozen 04 §5
    // entity with stable instance identity and a versioned seed policy; `target`
    // keeps its original renderer-native meaning and is never repurposed.
    fields: [
      "capabilityId",
      "version",
      "instanceId",
      "groupId",
      "seedPolicy",
      "target",
      "params",
      "time",
      "seed",
    ],
    sample: { capabilityId: "transition", version: "0.1", params: {} },
  },
  {
    name: "Easing",
    id: "https://motion.local/protocol/schema/easing.schema.json",
    schema: EasingSchema,
    fields: ["type", "params"],
    sample: { type: "linear" },
  },
  {
    name: "AcceptanceRef",
    id: "https://motion.local/protocol/schema/acceptance-ref.schema.json",
    schema: AcceptanceRefSchema,
    fields: ["specId", "params"],
    sample: { specId: "deterministic" },
  },
  {
    name: "EscapeHatch",
    id: "https://motion.local/protocol/schema/escape-hatch.schema.json",
    schema: EscapeHatchSchema,
    fields: ["rendererId", "documentRef"],
    sample: { rendererId: "remotion", documentRef: SHA256 },
  },
];

const ajv = new Ajv2020({ allErrors: true, strict: false });
for (const entity of entities) {
  ajv.addSchema(entity.schema);
}

function validatorFor(id: string): ValidateFunction {
  const validate = ajv.getSchema(id);
  if (!validate) {
    throw new Error(`no validator registered for ${id}`);
  }
  return validate;
}

function propertyKeys(schema: Record<string, unknown>): string[] {
  return Object.keys((schema.properties ?? {}) as Record<string, unknown>);
}

describe("N02-01 schema self-check: JSON Schema 2020-12 meta validation", () => {
  for (const entity of entities) {
    it(`${entity.name} is a valid JSON Schema 2020-12 document`, () => {
      const valid = ajv.validateSchema(entity.schema);
      expect(valid, JSON.stringify(ajv.errors)).toBe(true);
    });
  }
});

describe("N02-01 schema self-check: field completeness vs 04 §5 sketch", () => {
  for (const entity of entities) {
    it(`${entity.name} declares exactly the 04 §5 fields`, () => {
      expect(propertyKeys(entity.schema).sort()).toEqual([...entity.fields].sort());
    });
  }

  it("no schema declares an inline motion-model first-class field", () => {
    const forbidden = ["camera", "layout", "shape", "scene"];
    for (const entity of entities) {
      for (const field of forbidden) {
        expect(propertyKeys(entity.schema)).not.toContain(field);
      }
    }
  });
});

describe("N02-01 schema self-check: minimal legal samples validate", () => {
  for (const entity of entities) {
    it(`${entity.name} accepts a minimal legal sample`, () => {
      const validate = validatorFor(entity.id);
      const valid = validate(entity.sample);
      expect(valid, JSON.stringify(validate.errors)).toBe(true);
    });
  }
});

describe("N02-01 schema self-check: forbidden fields are rejected", () => {
  it("EscapeHatch rejects an inline code field (additionalProperties)", () => {
    const validate = validatorFor("https://motion.local/protocol/schema/escape-hatch.schema.json");
    const valid = validate({
      rendererId: "remotion",
      documentRef: SHA256,
      code: "process.exit(1)",
    });
    expect(valid).toBe(false);
    expect(JSON.stringify(validate.errors)).toContain("additionalProperties");
  });

  it("AcceptanceRef rejects an inline expression field", () => {
    const validate = validatorFor(
      "https://motion.local/protocol/schema/acceptance-ref.schema.json",
    );
    const valid = validate({ specId: "deterministic", expression: "pixelDiff < 0.01" });
    expect(valid).toBe(false);
    expect(JSON.stringify(validate.errors)).toContain("additionalProperties");
  });
});

describe("N02-01 schema self-check: Easing.params conditional rule", () => {
  const validate = validatorFor("https://motion.local/protocol/schema/easing.schema.json");

  it('type="linear" without params passes', () => {
    const valid = validate({ type: "linear" });
    expect(valid, JSON.stringify(validate.errors)).toBe(true);
  });

  it('type="cubicBezier" without params fails', () => {
    const valid = validate({ type: "cubicBezier" });
    expect(valid).toBe(false);
  });

  it('type="cubicBezier" with 4 params passes', () => {
    const valid = validate({ type: "cubicBezier", params: [0, 0, 1, 1] });
    expect(valid, JSON.stringify(validate.errors)).toBe(true);
  });

  it('type="cubicBezier" with 3 params fails', () => {
    const valid = validate({ type: "cubicBezier", params: [0, 0, 1] });
    expect(valid).toBe(false);
  });
});
