// N08-01-tool-surface-schema-freeze — schema-validator self-test.
//
// Proves the dependency-free JSON Schema subset evaluator behaves correctly for
// every keyword the 16 tool schemas rely on, so the node §10 tests can record
// real "invocation + result" evidence (PROOF_PROTOCOL.md §3).

import { describe, expect, it } from "vitest";

import { collectSchemaStructureErrors, validateSchema } from "./schema-validator.js";

describe("schema-validator: validateSchema", () => {
  it("accepts and rejects by primitive type", () => {
    expect(validateSchema({ type: "string" }, "x").valid).toBe(true);
    expect(validateSchema({ type: "string" }, 1).valid).toBe(false);
    expect(validateSchema({ type: "integer" }, 2).valid).toBe(true);
    expect(validateSchema({ type: "integer" }, 2.5).valid).toBe(false);
    expect(validateSchema({ type: "number" }, 2.5).valid).toBe(true);
    expect(validateSchema({ type: "object" }, []).valid).toBe(false);
    expect(validateSchema({ type: "array" }, []).valid).toBe(true);
  });

  it("enforces enum and const membership", () => {
    const schema = { type: "string", enum: ["a", "b"] };
    expect(validateSchema(schema, "a").valid).toBe(true);
    expect(validateSchema(schema, "c").valid).toBe(false);
    expect(validateSchema({ const: "remove" }, "remove").valid).toBe(true);
    expect(validateSchema({ const: "remove" }, "patch").valid).toBe(false);
  });

  it("accumulates missing-required and unknown-property errors", () => {
    const schema = {
      type: "object",
      additionalProperties: false,
      required: ["a"],
      properties: { a: { type: "integer" } },
    };
    expect(validateSchema(schema, { a: 1 }).valid).toBe(true);
    const result = validateSchema(schema, { b: 2 });
    expect(result.valid).toBe(false);
    expect(result.errors.map((e) => e.message).join(" ")).toContain(
      'required property "a" is missing',
    );
    expect(result.errors.map((e) => e.message).join(" ")).toContain('unknown property "b"');
  });

  it("evaluates allOf / anyOf / oneOf / not", () => {
    expect(validateSchema({ allOf: [{ type: "string" }, { minLength: 2 }] }, "ab").valid).toBe(
      true,
    );
    expect(validateSchema({ allOf: [{ type: "string" }, { minLength: 3 }] }, "ab").valid).toBe(
      false,
    );
    expect(validateSchema({ anyOf: [{ type: "string" }, { type: "integer" }] }, 5).valid).toBe(
      true,
    );
    expect(validateSchema({ anyOf: [{ type: "string" }, { type: "integer" }] }, true).valid).toBe(
      false,
    );
    const exclusive = { oneOf: [{ required: ["to"] }, { required: ["keyframes"] }] };
    expect(validateSchema(exclusive, { to: 1 }).valid).toBe(true);
    expect(validateSchema(exclusive, { keyframes: [] }).valid).toBe(true);
    expect(validateSchema(exclusive, {}).valid).toBe(false);
    expect(validateSchema(exclusive, { to: 1, keyframes: [] }).valid).toBe(false);
    expect(validateSchema({ not: { required: ["patch"] } }, {}).valid).toBe(true);
    expect(validateSchema({ not: { required: ["patch"] } }, { patch: {} }).valid).toBe(false);
  });

  it("evaluates if/then/else", () => {
    const schema = {
      type: "object",
      required: ["op"],
      properties: { op: { enum: ["patch", "remove"] }, patch: { type: "object" } },
      if: { properties: { op: { const: "remove" } }, required: ["op"] },
      then: { not: { required: ["patch"] } },
    };
    expect(validateSchema(schema, { op: "remove" }).valid).toBe(true);
    expect(validateSchema(schema, { op: "remove", patch: {} }).valid).toBe(false);
    expect(validateSchema(schema, { op: "patch" }).valid).toBe(true);
  });

  it("enforces numeric and cardinality bounds", () => {
    expect(validateSchema({ type: "integer", minimum: 1 }, 0).valid).toBe(false);
    expect(validateSchema({ type: "string", minLength: 1 }, "").valid).toBe(false);
    expect(validateSchema({ type: "array", minItems: 1 }, []).valid).toBe(false);
    expect(validateSchema({ type: "object", minProperties: 1 }, {}).valid).toBe(false);
  });

  it("treats boolean schemas as always/never", () => {
    expect(validateSchema(true, 42).valid).toBe(true);
    expect(validateSchema({}, 42).valid).toBe(true);
    expect(validateSchema(false, 42).valid).toBe(false);
  });
});

describe("schema-validator: collectSchemaStructureErrors", () => {
  it("accepts a well-formed schema", () => {
    const schema = {
      type: "object",
      required: ["a"],
      properties: { a: { type: "integer", minimum: 1 } },
      additionalProperties: false,
    };
    expect(collectSchemaStructureErrors(schema)).toEqual([]);
  });

  it("reports a bad type, a bad enum, a bad required and an unknown keyword", () => {
    expect(collectSchemaStructureErrors({ type: "text" }).join(" ")).toContain("type");
    expect(collectSchemaStructureErrors({ enum: [] }).join(" ")).toContain("enum");
    expect(collectSchemaStructureErrors({ required: [1] }).join(" ")).toContain("required");
    expect(collectSchemaStructureErrors({ nonsense: true }).join(" ")).toContain("unknown keyword");
    expect(collectSchemaStructureErrors({ properties: { a: { type: "string" } } })).toEqual([]);
  });
});
