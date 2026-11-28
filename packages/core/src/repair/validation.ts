// N07-01-repair-invariant-contract — runtime enforcement of the six invariants.
//
// This module compiles ./schema.ts with Ajv (the validator already used by
// `@motion/core`; no new library — node §6.2) and exposes:
//   - {@link RepairInvariantViolationError}: thrown by N07-02/N07-03/N07-04 when
//     an invariant is violated, carrying WHICH of the six was violated;
//   - {@link validateRepairInvariantContract}: non-throwing, returns every issue;
//   - {@link assertRepairInvariantContract}: throwing gate, returns the contract;
//   - {@link isRepairInvariantContract}: type guard.
//
// The parameter is `unknown` on purpose: a Repair request arrives as
// persisted/transport data and must not be trusted on the strength of a
// TypeScript annotation (same discipline as N06-01's registry validator).

import { Ajv2020 } from "ajv/dist/2020.js";
import type { ErrorObject, ValidateFunction } from "ajv";

import { isRepairInvariantKey } from "./invariants.js";
import type { RepairInvariantContract, RepairInvariantKey } from "./invariants.js";
import { REPAIR_INVARIANT_CONTRACT_SCHEMA, REPAIR_INVARIANT_CONTRACT_SCHEMA_ID } from "./schema.js";

/**
 * The identity of a violated invariant: one of the six
 * {@link RepairInvariantKey}s, the special cross-shot escalation failure, or
 * `"contract"` when the input is not even a contract object.
 *
 * `"cross-shot-without-upgrade"` is required by node §11 AC3: `"cross-shot"` is
 * a recognised scope value, and only its missing upgrade path is the violation,
 * so it must be distinguishable from a merely malformed `shot_scope`.
 */
export type RepairViolationIdentifier =
  RepairInvariantKey | "cross-shot-without-upgrade" | "contract";

/** One located validation problem, tagged with the invariant it violates. */
export interface RepairInvariantIssue {
  readonly path: string;
  readonly message: string;
  readonly violated: RepairViolationIdentifier;
}

/** Result of validating one candidate {@link RepairInvariantContract}. */
export interface RepairInvariantValidation {
  readonly valid: boolean;
  /** The frozen contract when valid; `null` otherwise. */
  readonly contract: RepairInvariantContract | null;
  readonly issues: readonly RepairInvariantIssue[];
  /** The first (primary) violated identifier, or `null` when valid. */
  readonly violated: RepairViolationIdentifier | null;
}

/**
 * Thrown when a Repair request violates one of the six unconditional
 * invariants (node §6.3). `violated` is always a
 * {@link RepairViolationIdentifier}, so callers can branch on the exact
 * invariant instead of parsing a message string.
 */
export class RepairInvariantViolationError extends Error {
  readonly violated: RepairViolationIdentifier;
  readonly issues: readonly RepairInvariantIssue[];

  constructor(violated: RepairViolationIdentifier, issues: readonly RepairInvariantIssue[]) {
    const detail = issues.length > 0 ? `: ${issues.map((issue) => issue.message).join("; ")}` : "";
    super(`Repair invariant violated (${violated})${detail}`);
    this.name = "RepairInvariantViolationError";
    this.violated = violated;
    this.issues = issues;
  }
}

const AJV = new Ajv2020({ allErrors: true, strict: false });
AJV.addSchema(REPAIR_INVARIANT_CONTRACT_SCHEMA as unknown as Record<string, unknown>);

const compiled: ValidateFunction | undefined = AJV.getSchema(REPAIR_INVARIANT_CONTRACT_SCHEMA_ID);

if (!compiled) {
  throw new Error(
    `@motion/core/repair: no Ajv validator registered for ${REPAIR_INVARIANT_CONTRACT_SCHEMA_ID}.`,
  );
}

// Non-optional alias so the narrowing holds inside the function closures below.
const validate: ValidateFunction = compiled;

function toViolationIdentifier(error: ErrorObject): RepairViolationIdentifier {
  const missing = (error.params as { missingProperty?: unknown }).missingProperty;

  // The R5 conditional lives in `allOf[0].then.required`; its `required` error
  // names `cross_shot_upgrade`, which must surface as the dedicated identifier.
  if (missing === "cross_shot_upgrade") {
    return "cross-shot-without-upgrade";
  }
  // A top-level `required` error names the missing invariant directly; Ajv lists
  // missing properties in the schema's `required` order, whose first entry is
  // `base_revision`, so AC2 is deterministic.
  if (typeof missing === "string" && isRepairInvariantKey(missing)) {
    return missing;
  }

  // Nested errors report their JSON Pointer; the first segment is the invariant
  // field, e.g. `/iteration_policy/max_iterations` -> `iteration_policy`.
  const first = error.instancePath.split("/").filter((segment) => segment.length > 0)[0];
  if (first === "cross_shot_upgrade") {
    return "cross-shot-without-upgrade";
  }
  if (first !== undefined && isRepairInvariantKey(first)) {
    return first;
  }

  // Not an object (or an error outside the six fields): the input is not a
  // contract at all.
  return "contract";
}

function toIssue(error: ErrorObject): RepairInvariantIssue {
  return {
    path: error.instancePath.length > 0 ? error.instancePath : "/",
    message: error.message ?? "is invalid",
    violated: toViolationIdentifier(error),
  };
}

/**
 * Validate a candidate contract without throwing. Collects every issue Ajv
 * reports (not just the first) and returns a frozen, typed contract only when
 * there are zero issues.
 */
export function validateRepairInvariantContract(value: unknown): RepairInvariantValidation {
  if (validate(value)) {
    return {
      valid: true,
      contract: value as RepairInvariantContract,
      issues: Object.freeze([]),
      violated: null,
    };
  }

  const issues = Object.freeze((validate.errors ?? []).map(toIssue));
  return {
    valid: false,
    contract: null,
    issues,
    violated: issues[0]?.violated ?? "contract",
  };
}

/**
 * Throwing gate (node §11 AC1~AC4). Returns the validated contract, or throws
 * {@link RepairInvariantViolationError} whose `violated` names the invariant.
 */
export function assertRepairInvariantContract(value: unknown): RepairInvariantContract {
  const result = validateRepairInvariantContract(value);
  if (!result.valid || result.contract === null) {
    throw new RepairInvariantViolationError(result.violated ?? "contract", result.issues);
  }
  return result.contract;
}

/** Type guard: true when `value` is a structurally valid contract. */
export function isRepairInvariantContract(value: unknown): value is RepairInvariantContract {
  return validate(value);
}
