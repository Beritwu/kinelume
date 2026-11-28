// N06-01-verifier-check-registry-schema — §10 tests.
//
// Covers: schema validation (valid / missing field / bad enum / illegal
// combination), evidence-ref CAS format, the query API, and the negative
// `clean ≠ approval` guarantee (no approved/passed derived field, at compile
// time via `@ts-expect-error` and at runtime via reflection).
//
// Evidence class per PROOF_PROTOCOL.md §3 (verifier node): known-good +
// known-bad + classification. `KNOWN_GOOD_*` entries must be accepted;
// `KNOWN_BAD_*` entries must be rejected with the classification asserted below.

import { describe, expect, it } from "vitest";

import {
  CAS_REF_PATTERN,
  CHECK_CONFIDENCES,
  CHECK_GATES,
  CHECK_LAYER_TAGS,
  CHECK_MEASUREMENTS,
  CHECK_REGISTRY_ENTRY_SCHEMA,
  CLEAN_CONFIDENCE_SEMANTICS,
  CheckRegistry,
  createCheckRegistry,
  validateCheckRegistryEntry,
  type CheckRegistryEntry,
} from "./index.js";

const CAS = `sha256:${"a1b2c3d4".repeat(8)}`; // 64 lowercase hex chars
const CAS_OTHER = `sha256:${"f".repeat(64)}`;

/** Known-good entry (program, fail-closed, clean) — AI-14 conformant. */
const KNOWN_GOOD_PROGRAM: CheckRegistryEntry = {
  id: "D1",
  "layer-tag": "delivery-container",
  measurement: "program",
  gate: "fail-closed",
  confidence: "clean",
  "evidence-ref": { casRef: CAS },
};

/** Known-good entry (vlm, advisory, check). */
const KNOWN_GOOD_VLM: CheckRegistryEntry = {
  id: "M9",
  "layer-tag": "motion",
  measurement: "vlm",
  gate: "advisory",
  confidence: "check",
  "evidence-ref": { casRef: CAS, note: "frame sweep 0..30" },
};

/** Known-good entry (human, none, suspect). */
const KNOWN_GOOD_HUMAN: CheckRegistryEntry = {
  id: "P11",
  "layer-tag": "perceptual",
  measurement: "human",
  gate: "none",
  confidence: "suspect",
  "evidence-ref": { casRef: CAS_OTHER },
};

describe("§10 schema validation — known-good accepted", () => {
  it("accepts a conformant six-field entry and reads it back unchanged", () => {
    const result = validateCheckRegistryEntry(KNOWN_GOOD_PROGRAM);
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.entry).toEqual(KNOWN_GOOD_PROGRAM);
    expect(Object.isFrozen(result.entry)).toBe(true);
  });

  it("accepts every `measurement`/`gate`/`confidence` enum value that is legal", () => {
    for (const measurement of CHECK_MEASUREMENTS) {
      for (const gate of CHECK_GATES) {
        if (gate === "fail-closed" && measurement === "human") continue;
        for (const confidence of CHECK_CONFIDENCES) {
          const candidate = {
            id: `${measurement}-${gate}-${confidence}`,
            "layer-tag": "motion",
            measurement,
            gate,
            confidence,
            "evidence-ref": { casRef: CAS },
          };
          expect(
            validateCheckRegistryEntry(candidate).valid,
            `expected ${measurement}/${gate}/${confidence} to be valid`,
          ).toBe(true);
        }
      }
    }
  });
});

describe("§10 schema validation — known-bad rejected", () => {
  it("rejects a missing required field (gate)", () => {
    const { gate: _gate, ...withoutGate } = KNOWN_GOOD_PROGRAM;
    void _gate;
    const result = validateCheckRegistryEntry(withoutGate);
    expect(result.valid).toBe(false);
    expect(result.entry).toBeNull();
    expect(result.issues.map((i) => i.path)).toContain("entry.gate");
  });

  it("rejects a wrong enum value", () => {
    const result = validateCheckRegistryEntry({
      ...KNOWN_GOOD_PROGRAM,
      gate: "hard-block",
    });
    expect(result.valid).toBe(false);
    expect(result.issues.map((i) => i.path)).toContain("entry.gate");
  });

  it("rejects a non-object entry", () => {
    expect(validateCheckRegistryEntry(null).valid).toBe(false);
    expect(validateCheckRegistryEntry("D1").valid).toBe(false);
    expect(validateCheckRegistryEntry([]).valid).toBe(false);
  });

  it("rejects gate=fail-closed with measurement=human with a clear classification", () => {
    const result = validateCheckRegistryEntry({
      ...KNOWN_GOOD_PROGRAM,
      id: "B1",
      measurement: "human",
      gate: "fail-closed",
    });
    expect(result.valid).toBe(false);
    expect(result.entry).toBeNull();
    const gateIssue = result.issues.find((i) => i.path === "entry.gate");
    expect(gateIssue?.message).toContain("human adjudication is asynchronous");
    expect(gateIssue?.message).toContain("N07 Repair");
  });
});

describe("§10 evidence-ref format (N02 AI-11 CAS-lite)", () => {
  it("freezes the exact N02 AI-11 handle pattern", () => {
    expect(CAS_REF_PATTERN.source).toBe("^sha256:[0-9a-f]{64}$");
  });

  it("accepts a well-formed casRef, with or without note", () => {
    expect(validateCheckRegistryEntry(KNOWN_GOOD_PROGRAM).valid).toBe(true);
    expect(validateCheckRegistryEntry(KNOWN_GOOD_VLM).valid).toBe(true);
  });

  it("rejects malformed casRef handles", () => {
    const bad = [
      "a1b2c3",
      `sha256:${"A".repeat(64)}`, // uppercase
      `sha256:${"a".repeat(63)}`, // too short
      `sha256:${"a".repeat(65)}`, // too long
      `md5:${"a".repeat(64)}`, // wrong algorithm prefix
      "",
    ];
    for (const casRef of bad) {
      const result = validateCheckRegistryEntry({
        ...KNOWN_GOOD_PROGRAM,
        "evidence-ref": { casRef },
      });
      expect(result.valid, `expected ${JSON.stringify(casRef)} to be rejected`).toBe(false);
      expect(result.issues.some((i) => i.path.includes("casRef"))).toBe(true);
    }
  });

  it("rejects a missing casRef and a non-string note", () => {
    const missing = validateCheckRegistryEntry({
      ...KNOWN_GOOD_PROGRAM,
      "evidence-ref": { note: "no handle" },
    });
    expect(missing.valid).toBe(false);

    const badNote = validateCheckRegistryEntry({
      ...KNOWN_GOOD_PROGRAM,
      "evidence-ref": { casRef: CAS, note: 42 },
    });
    expect(badNote.valid).toBe(false);
    expect(badNote.issues.map((i) => i.path)).toContain("entry.evidence-ref.note");
  });

  it("rejects an unknown evidence-ref field (handle, not a container)", () => {
    const result = validateCheckRegistryEntry({
      ...KNOWN_GOOD_PROGRAM,
      "evidence-ref": { casRef: CAS, inlineBytes: "AAAA" },
    });
    expect(result.valid).toBe(false);
    expect(result.issues.map((i) => i.path)).toContain("entry.evidence-ref.inlineBytes");
  });
});

describe("§10 API contract — registration and query filters", () => {
  it("registers a valid batch and performs raw read-back", () => {
    const registry = createCheckRegistry();
    const result = registry.register([KNOWN_GOOD_PROGRAM, KNOWN_GOOD_VLM, KNOWN_GOOD_HUMAN]);
    expect(result.valid).toBe(true);
    expect(result.registered).toHaveLength(3);
    expect(registry.size).toBe(3);
    expect(registry.has("M9")).toBe(true);
    expect(registry.get("M9")).toEqual(KNOWN_GOOD_VLM);
  });

  it("is fail-closed: one invalid candidate rejects the whole batch (nothing written)", () => {
    const registry = createCheckRegistry();
    const result = registry.register([
      KNOWN_GOOD_PROGRAM,
      {
        ...KNOWN_GOOD_VLM,
        id: "BAD",
        gate: "hard-block",
      } as unknown as CheckRegistryEntry,
    ]);
    expect(result.valid).toBe(false);
    expect(result.registered).toEqual([]);
    expect(registry.size).toBe(0);
    expect(registry.has("D1")).toBe(false);
  });

  it("rejects duplicate ids within a batch and against the registry", () => {
    const registry = createCheckRegistry();
    const withinBatch = registry.register([KNOWN_GOOD_PROGRAM, { ...KNOWN_GOOD_VLM, id: "D1" }]);
    expect(withinBatch.valid).toBe(false);
    expect(registry.size).toBe(0);

    expect(registry.register([KNOWN_GOOD_PROGRAM]).valid).toBe(true);
    const againstExisting = registry.register([{ ...KNOWN_GOOD_VLM, id: "D1" }]);
    expect(againstExisting.valid).toBe(false);
    expect(registry.size).toBe(1);
  });

  it("filters by layer-tag (AC4)", () => {
    const registry = seededRegistry();
    const motion = registry.query({ layerTag: "motion" });
    expect(motion.map((e) => e.id)).toEqual(["M9"]);
    expect(motion.every((e) => e["layer-tag"] === "motion")).toBe(true);
  });

  it("filters by gate and by confidence", () => {
    const registry = seededRegistry();
    expect(registry.query({ gate: "fail-closed" }).map((e) => e.id)).toEqual(["D1"]);
    expect(registry.query({ gate: "none" }).map((e) => e.id)).toEqual(["P11"]);
    expect(registry.query({ confidence: "check" }).map((e) => e.id)).toEqual(["M9"]);
    expect(registry.query({ confidence: "clean" }).map((e) => e.id)).toEqual(["D1"]);
  });

  it("combines filters with AND and returns all on an empty filter", () => {
    const registry = seededRegistry();
    expect(
      registry
        .query({ layerTag: "motion", gate: "advisory", confidence: "check" })
        .map((e) => e.id),
    ).toEqual(["M9"]);
    expect(registry.query({ layerTag: "motion", gate: "none" })).toEqual([]);
    expect(registry.query().map((e) => e.id)).toEqual(["D1", "M9", "P11"]);
    expect(registry.query({}).length).toBe(3);
  });

  it("keeps separate registry instances independent", () => {
    const a = new CheckRegistry();
    const b = createCheckRegistry();
    a.register([KNOWN_GOOD_PROGRAM]);
    expect(a.size).toBe(1);
    expect(b.size).toBe(0);
  });
});

describe("§10 negative — clean ≠ approval is structural", () => {
  it("exposes no approved/passed derived field on an entry (compile-time)", () => {
    const registry = seededRegistry();
    const first = registry.get("D1");
    expect(first).toBeDefined();
    if (first === undefined) return;

    // @ts-expect-error AI-14: the entry contract has no `approved` field.
    const leakedApproval: unknown = first.approved;
    expect(leakedApproval).toBeUndefined();

    // @ts-expect-error AI-14: the entry contract has no `passed` field.
    const leakedPassed: unknown = first.passed;
    expect(leakedPassed).toBeUndefined();
  });

  it("exposes no approved/passed field at runtime (reflection)", () => {
    const registry = seededRegistry();
    const entry = registry.query()[0];
    expect(entry).toBeDefined();
    if (entry === undefined) return;

    expect(Object.keys(entry).sort()).toEqual([
      "confidence",
      "evidence-ref",
      "gate",
      "id",
      "layer-tag",
      "measurement",
    ]);
    expect("approved" in entry).toBe(false);
    expect("passed" in entry).toBe(false);
    expect("isApproved" in entry).toBe(false);
    const record = entry as unknown as Record<string, unknown>;
    expect(record["approved"]).toBeUndefined();
    expect(record["passed"]).toBeUndefined();
    expect(typeof record["isApproved"]).toBe("undefined");
    expect(entry.confidence).toBe("clean");
  });

  it("rejects a registration that smuggles an approved field", () => {
    const registry = createCheckRegistry();
    const result = registry.register([
      { ...KNOWN_GOOD_PROGRAM, approved: true } as unknown as CheckRegistryEntry,
    ]);
    expect(result.valid).toBe(false);
    expect(registry.size).toBe(0);
    expect(result.issues.some((i) => i.path.endsWith("approved"))).toBe(true);
  });

  it("documents the frozen clean semantics without offering a derived boolean", () => {
    expect(CLEAN_CONFIDENCE_SEMANTICS).toContain("NOT approval");
    expect(CLEAN_CONFIDENCE_SEMANTICS).toContain("no approved/passed field");
  });
});

describe("JSON Schema self-check (draft 2020-12)", () => {
  it("is strict and mirrors the runtime enums", () => {
    expect(CHECK_REGISTRY_ENTRY_SCHEMA.type).toBe("object");
    expect(CHECK_REGISTRY_ENTRY_SCHEMA.additionalProperties).toBe(false);
    expect(CHECK_REGISTRY_ENTRY_SCHEMA.required).toEqual([
      "id",
      "layer-tag",
      "measurement",
      "gate",
      "confidence",
      "evidence-ref",
    ]);
    const props = CHECK_REGISTRY_ENTRY_SCHEMA.properties;
    expect(props["layer-tag"].enum).toEqual([...CHECK_LAYER_TAGS]);
    expect(props.measurement.enum).toEqual([...CHECK_MEASUREMENTS]);
    expect(props.gate.enum).toEqual([...CHECK_GATES]);
    expect(props.confidence.enum).toEqual([...CHECK_CONFIDENCES]);
    expect(props.id.minLength).toBe(1);
    expect(props["evidence-ref"].additionalProperties).toBe(false);
    expect(props["evidence-ref"].required).toEqual(["casRef"]);
    expect(props["evidence-ref"].properties.casRef.pattern).toBe("^sha256:[0-9a-f]{64}$");
    expect("approved" in props).toBe(false);
    expect("passed" in props).toBe(false);
  });

  it("encodes gate=fail-closed ⇒ measurement≠human", () => {
    const rule = CHECK_REGISTRY_ENTRY_SCHEMA.allOf[0];
    expect(rule.if.properties.gate.const).toBe("fail-closed");
    expect(rule.then.properties.measurement.not.const).toBe("human");
  });

  it("agrees with the runtime validator on a known-good and a known-bad sample", () => {
    // A schema-valid sample is accepted by the validator.
    expect(validateCheckRegistryEntry(KNOWN_GOOD_PROGRAM).valid).toBe(true);
    // The schema forbids the same combination the validator rejects.
    expect(
      validateCheckRegistryEntry({
        ...KNOWN_GOOD_PROGRAM,
        measurement: "human",
        gate: "fail-closed",
      }).valid,
    ).toBe(false);
  });
});

function seededRegistry(): CheckRegistry {
  const registry = createCheckRegistry();
  const result = registry.register([KNOWN_GOOD_PROGRAM, KNOWN_GOOD_VLM, KNOWN_GOOD_HUMAN]);
  if (!result.valid) {
    throw new Error(`fixture registration failed: ${JSON.stringify(result.issues)}`);
  }
  return registry;
}
