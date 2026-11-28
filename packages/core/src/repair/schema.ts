// N07-01-repair-invariant-contract — language-neutral JSON Schema mirror.
//
// ARCHITECTURE.md §2.2 AI-05 requires Core's external contracts to be
// language-neutral: JSON Schema + runtime validation. This file is the frozen
// JSON Schema (draft 2020-12) for {@link RepairInvariantContract}; ./validation.ts
// compiles it with Ajv, the validator already in use by `@motion/core`
// (`src/commands/schema-validation.ts`) and by `@motion/protocol`'s consumers.
// No new validation library is introduced (node §6.2).
//
// The schema is the structural single source of truth; it encodes:
//   - the six AI-16 invariant fields as `required`;
//   - `additionalProperties: false` at every level, so no derived/extra field
//     can be smuggled in (AI-14 discipline mirrored);
//   - the N02-04 CAS handle pattern `sha256:<64 lowercase hex>` for every
//     revision id (mirrored verbatim, as N06-01 does for its evidence-ref);
//   - the fixed RULE bounds for `max_iterations`
//     ({@link REPAIR_MAX_ITERATIONS_CEILING}) and `no_progress_detection: true`;
//   - the conditional R5 rule: `shot_scope === "cross-shot"` requires
//     `cross_shot_upgrade` (the error it produces is mapped to the
//     distinguishable `"cross-shot-without-upgrade"` identifier in validation).

import { REPAIR_MAX_ITERATIONS_CEILING } from "./invariants.js";

/** ISO-8601 date-time; Ajv is used without `ajv-formats`, so this is a pattern. */
export const ISO_8601_PATTERN =
  "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})$";

/**
 * The frozen JSON Schema for a {@link RepairInvariantContract}. `$id` is
 * stable so Ajv can register and retrieve it by reference.
 */
export const REPAIR_INVARIANT_CONTRACT_SCHEMA_ID =
  "https://motion.local/core/repair/repair-invariant-contract.schema.json";

export const REPAIR_INVARIANT_CONTRACT_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: REPAIR_INVARIANT_CONTRACT_SCHEMA_ID,
  title: "RepairInvariantContract",
  description:
    "The six unconditional Repair invariants (ARCHITECTURE.md §2.4 AI-16): " +
    "base_revision / predicted_diff / rollback_point / bounded / " +
    "iteration_policy / shot_scope.",
  type: "object",
  additionalProperties: false,
  required: [
    "base_revision",
    "predicted_diff",
    "rollback_point",
    "bounded",
    "iteration_policy",
    "shot_scope",
  ],
  properties: {
    base_revision: { $ref: "#/$defs/baseRevisionRef" },
    predicted_diff: {
      type: "array",
      minItems: 1,
      items: { $ref: "#/$defs/predictedDiffEntry" },
    },
    rollback_point: { $ref: "#/$defs/rollbackPoint" },
    bounded: { $ref: "#/$defs/boundedWhitelist" },
    iteration_policy: { $ref: "#/$defs/maxIterationsPolicy" },
    shot_scope: { enum: ["single-shot", "cross-shot"] },
    cross_shot_upgrade: { $ref: "#/$defs/crossShotUpgradePath" },
  },
  allOf: [
    {
      if: {
        required: ["shot_scope"],
        properties: { shot_scope: { const: "cross-shot" } },
      },
      then: { required: ["cross_shot_upgrade"] },
    },
  ],
  $defs: {
    casHandle: {
      type: "string",
      pattern: "^sha256:[0-9a-f]{64}$",
    },
    baseRevisionRef: {
      type: "object",
      additionalProperties: false,
      required: ["project_id", "revision_id"],
      properties: {
        project_id: { type: "string", minLength: 1 },
        revision_id: { $ref: "#/$defs/casHandle" },
      },
    },
    predictedVerifierDelta: {
      type: "object",
      additionalProperties: false,
      required: ["check_id", "expected_confidence_after"],
      properties: {
        check_id: { type: "string", minLength: 1 },
        expected_confidence_after: { enum: ["clean", "check", "suspect", "n/a"] },
      },
    },
    predictedDiffEntry: {
      type: "object",
      additionalProperties: false,
      required: ["shot_id", "param_path", "old_value", "new_value"],
      properties: {
        shot_id: { type: "string", minLength: 1 },
        param_path: { type: "string", minLength: 1 },
        old_value: {},
        new_value: {},
        predicted_verifier_delta: { $ref: "#/$defs/predictedVerifierDelta" },
      },
    },
    rollbackPoint: {
      type: "object",
      additionalProperties: false,
      required: ["revision_handle", "created_at"],
      properties: {
        revision_handle: { $ref: "#/$defs/baseRevisionRef" },
        created_at: { type: "string", pattern: ISO_8601_PATTERN },
      },
    },
    boundedWhitelist: {
      type: "object",
      additionalProperties: false,
      required: ["shot_ids", "param_families", "writable_files"],
      properties: {
        shot_ids: {
          type: "array",
          uniqueItems: true,
          items: { type: "string", minLength: 1 },
        },
        param_families: {
          type: "array",
          uniqueItems: true,
          items: { type: "string", minLength: 1 },
        },
        writable_files: {
          type: "array",
          uniqueItems: true,
          items: { type: "string", minLength: 1 },
        },
      },
    },
    maxIterationsPolicy: {
      type: "object",
      additionalProperties: false,
      required: ["max_iterations", "no_progress_detection"],
      properties: {
        max_iterations: {
          type: "integer",
          minimum: 1,
          maximum: REPAIR_MAX_ITERATIONS_CEILING,
        },
        no_progress_detection: { const: true },
      },
    },
    crossShotUpgradePath: {
      type: "object",
      additionalProperties: false,
      required: ["reason", "human_acceptance_required"],
      properties: {
        reason: { type: "string", minLength: 1 },
        human_acceptance_required: { const: true },
      },
    },
  },
} as const;
