// N06-01-verifier-check-registry-schema — language-neutral JSON Schema for a
// check-registry entry.
//
// This is the AI-14 frozen shape `{id, layer-tag, measurement, gate,
// confidence, evidence-ref}` expressed as JSON Schema (draft 2020-12) so
// N06-02..N06-06, N07, N08 and N10 can reference one machine-readable contract.
// The runtime counterpart is `validateCheckRegistryEntry` in `validation.ts`;
// the self-check test asserts the two stay in step.
//
// `clean ≠ approval` is encoded structurally: the schema defines only the six
// fields, has `additionalProperties: false`, and therefore offers no
// `approved`/`passed` field. `evidence-ref.casRef` reuses the N02 AI-11 CAS-lite
// handle (`sha256:<64 lowercase hex>`); no new addressing scheme is introduced.
//
// `gate=fail-closed` ⇒ `measurement≠human` is encoded as a conditional
// (`if`/`then`) so schema consumers get the same rejection the runtime
// validator enforces (AI-14; N06-01 §6/§9).

import {
  CHECK_CONFIDENCES,
  CHECK_GATES,
  CHECK_LAYER_TAGS,
  CHECK_MEASUREMENTS,
} from "./contract.js";

/**
 * JSON Schema (draft 2020-12) describing exactly one AI-14 check entry.
 *
 * `additionalProperties: false` at both levels is what makes `clean ≠ approval`
 * a structural property: a hypothetical `approved`/`passed` key is not merely
 * ignored, it is a validation failure.
 */
export const CHECK_REGISTRY_ENTRY_SCHEMA = Object.freeze({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://motion.local/verifier/schema/check-registry-entry.schema.json",
  $comment:
    "AI-14 Verifier 检查登记表 + 置信度 schema. clean != approval: only the six frozen fields exist and additionalProperties is false, so no approved/passed field can be expressed. evidence-ref.casRef reuses the N02 AI-11 CAS-lite sha256 handle.",
  title: "CheckRegistryEntry",
  description:
    "One Verifier check-registry entry. A check domain tag plus its measurement, gate strength, raw confidence and a structured evidence reference. `clean` confidence is not an approval.",
  type: "object",
  additionalProperties: false,
  required: ["id", "layer-tag", "measurement", "gate", "confidence", "evidence-ref"],
  properties: {
    id: {
      description: "Stable identifier (e.g. D1, M9, P11); never changes meaning.",
      type: "string",
      minLength: 1,
    },
    "layer-tag": {
      description:
        "Check domain (13-verifier-evaluation.md §2.1; first layer renamed per §9-4). Not a runtime stage axis.",
      enum: [...CHECK_LAYER_TAGS],
    },
    measurement: {
      description: "How the check is measured (13 §4).",
      enum: [...CHECK_MEASUREMENTS],
    },
    gate: {
      description:
        "Gate strength (ARCHITECTURE.md §2.4 AI-15). fail-closed requires a synchronous, non-human verdict.",
      enum: [...CHECK_GATES],
    },
    confidence: {
      description:
        "Raw outcome. clean means 'no anomaly found'; it is explicitly NOT approval to ship.",
      enum: [...CHECK_CONFIDENCES],
    },
    "evidence-ref": {
      description:
        "Structured reference to the N02 AI-11 CAS-lite object (or N05 provenance/export artifact) backing this check. A handle, never inline bytes.",
      type: "object",
      additionalProperties: false,
      required: ["casRef"],
      properties: {
        casRef: {
          description: "N02 AI-11 CAS-lite handle: sha256:<64 lowercase hex>.",
          type: "string",
          pattern: "^sha256:[0-9a-f]{64}$",
        },
        note: {
          type: "string",
        },
      },
    },
  },
  allOf: [
    {
      $comment:
        "AI-14 / N06-01 §6: human adjudication is asynchronous and cannot synchronously block the release pipeline, so it can never be fail-closed. Such a need belongs to the N07 Repair proposal flow, not a Verifier gate.",
      if: {
        properties: { gate: { const: "fail-closed" } },
        required: ["gate"],
      },
      then: {
        properties: { measurement: { not: { const: "human" } } },
        required: ["measurement"],
      },
    },
  ],
} as const);

export type CheckRegistryEntrySchema = typeof CHECK_REGISTRY_ENTRY_SCHEMA;
