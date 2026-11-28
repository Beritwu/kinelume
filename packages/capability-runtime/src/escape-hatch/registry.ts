// Escape Hatch Registry (N03-06-engine-escape-hatch-contract).
//
// This is the single registration entry for engine escape hatches. It keeps
// the "single registration landing point" principle (node §4/§8): escape
// hatches become visible ONLY by passing `validateEscapeHatchDefinition` and
// then `registerEscapeHatches`. Nothing is hardcoded into the live registry,
// and no manifest/** file is modified (node §7 keeps the manifest read-only for
// this node) — this registry is the escape-hatch-specific归口登记者.
//
// Scope boundary (node §6.2): this module registers and describes escape
// hatches; it does NOT implement any engine call. There is no renderer import,
// no subprocess, no filesystem/network access, and no code interpretation here.
// Actual execution belongs to the N04/N05 renderer adapters, which implement
// against these registered contract entries.

import type {
  EscapeHatchDefinition,
  EscapeHatchRejection,
  EscapeHatchVisibility,
  RegistrationResult,
} from "./contract.js";
import { validateEscapeHatchDefinition } from "./validation.js";

/**
 * The in-process registry. Starts empty on purpose: v1 escape hatches are off
 * by default (`I-1`), so `listEscapeHatches()` exposes nothing until a caller
 * explicitly registers a validated definition.
 */
const registry: EscapeHatchDefinition[] = [];

/**
 * Copy a validated definition to a frozen object containing only the allowed
 * fields. Unknown properties were already refused by validation; this store
 * step additionally guarantees the registry holds no extra runtime payload
 * (no inline code channel survives into the registry).
 */
function freezeDefinition(
  definition: EscapeHatchDefinition,
): EscapeHatchDefinition {
  const frozen: {
    rendererId: string;
    operation: string;
    documentRef?: string;
    visibility: EscapeHatchVisibility;
  } = {
    rendererId: definition.rendererId,
    operation: definition.operation,
    visibility: definition.visibility,
  };
  if (definition.documentRef !== undefined) {
    frozen.documentRef = definition.documentRef;
  }
  return Object.freeze(frozen);
}

/**
 * Register a batch of escape-hatch definitions.
 *
 * Fail-closed (node §6.3; mirrors the manifest's no-partial-load rule): every
 * definition is validated first. If any one is invalid, `ok` is `false`,
 * `registered` is empty, and nothing is added to the registry — a batch can
 * never partially register. Only a fully valid batch registers, after which
 * its definitions become visible through `listEscapeHatches()`.
 *
 * A rejected entry reports every validation issue with its batch index so the
 * caller can point at the exact offender (node §10/§11).
 */
export function registerEscapeHatches(
  definitions: readonly EscapeHatchDefinition[],
): RegistrationResult {
  if (!Array.isArray(definitions)) {
    return Object.freeze({
      ok: false,
      registered: Object.freeze([]),
      rejected: Object.freeze([]),
    });
  }

  const rejected: EscapeHatchRejection[] = [];

  definitions.forEach((definition: EscapeHatchDefinition, index: number) => {
    const result = validateEscapeHatchDefinition(definition);
    if (!result.valid) {
      rejected.push(
        Object.freeze({
          index,
          definition,
          issues: result.issues,
        }),
      );
    }
  });

  if (rejected.length > 0) {
    return Object.freeze({
      ok: false,
      registered: Object.freeze([]),
      rejected: Object.freeze(rejected),
    });
  }

  const accepted = definitions.map(freezeDefinition);
  registry.push(...accepted);

  return Object.freeze({
    ok: true,
    registered: Object.freeze(accepted.slice()),
    rejected: Object.freeze([]),
  });
}

/**
 * List every registered escape hatch.
 *
 * Returns a frozen copy so a caller cannot mutate the registry. Every entry is
 * guaranteed to carry `visibility: "app"` (node §10 regression; this is the
 * "default-invisible" evidence consumed by N08-05/N09-01).
 */
export function listEscapeHatches(): readonly EscapeHatchDefinition[] {
  return Object.freeze(registry.slice());
}
