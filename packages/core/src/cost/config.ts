// FP31 cost governance — local configuration file reader.
//
// ACR-FACTORY-FP31-001 §6.4: "A configuration file may set provider-enabled,
// standing policy and budget, but can never serve as the approval event for a
// specific paid request." This reader therefore accepts exactly those three
// keys; FP31 stores the budget (through the Core single writer) and leaves
// providerEnabled/policy as typed configuration for the FP47 gateway surface.
// There is deliberately no code path from this file to the `approval` table:
// an approval exists only as the return value of an explicit local operator
// decision (`approveEstimate`).
//
// Unknown keys are rejected fail-closed rather than ignored, so a config file
// that tries to smuggle an approval (for example an `approval` object) is
// refused loudly.
import { readFileSync } from "node:fs";

import { CostConfigValidationError } from "./errors.js";
import { ISO_4217_PATTERN } from "./money.js";

/** The accepted configuration-file shape. */
export interface CostGovernanceConfigFile {
  readonly budget?: {
    readonly currency: string;
    readonly amountMicros: number;
  };
  /** Consumed by the FP47 gateway; never an approval and never stored by FP31. */
  readonly providerEnabled?: boolean;
  /** Standing policy for the FP47 gateway; never an approval. */
  readonly policy?: Readonly<Record<string, unknown>>;
}

const KNOWN_KEYS = ["budget", "providerEnabled", "policy"] as const;

/**
 * Reads and validates a JSON cost-governance configuration file. Throws
 * {@link CostConfigValidationError} for unreadable files, malformed JSON, an
 * unknown key, or a bad value; it never writes anything.
 */
export function readCostGovernanceConfigFile(path: string): CostGovernanceConfigFile {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new CostConfigValidationError(
      `cannot read ${JSON.stringify(path)}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new CostConfigValidationError(
      `${JSON.stringify(path)} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CostConfigValidationError(`${JSON.stringify(path)} must contain a JSON object.`);
  }
  const record = parsed as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(KNOWN_KEYS as readonly string[]).includes(key)) {
      throw new CostConfigValidationError(
        `unknown key ${JSON.stringify(key)}; allowed keys are ${KNOWN_KEYS.join(", ")}. ` +
          `A configuration file can never approve a paid request.`,
      );
    }
  }

  const config: {
    budget?: { currency: string; amountMicros: number };
    providerEnabled?: boolean;
    policy?: Readonly<Record<string, unknown>>;
  } = {};

  if (record.budget !== undefined) {
    const budget = record.budget;
    if (typeof budget !== "object" || budget === null || Array.isArray(budget)) {
      throw new CostConfigValidationError(`budget must be an object { currency, amountMicros }.`);
    }
    const { currency, amountMicros } = budget as { currency?: unknown; amountMicros?: unknown };
    if (typeof currency !== "string" || !ISO_4217_PATTERN.test(currency)) {
      throw new CostConfigValidationError(
        `budget.currency must be an ISO-4217 alpha-3 code, got ${JSON.stringify(currency)}.`,
      );
    }
    if (
      typeof amountMicros !== "number" ||
      !Number.isSafeInteger(amountMicros) ||
      amountMicros < 0
    ) {
      throw new CostConfigValidationError(
        `budget.amountMicros must be a safe integer >= 0, got ${JSON.stringify(amountMicros)}.`,
      );
    }
    config.budget = { currency, amountMicros };
  }

  if (record.providerEnabled !== undefined) {
    if (typeof record.providerEnabled !== "boolean") {
      throw new CostConfigValidationError(
        `providerEnabled must be a boolean, got ${JSON.stringify(record.providerEnabled)}.`,
      );
    }
    config.providerEnabled = record.providerEnabled;
  }

  if (record.policy !== undefined) {
    const policy = record.policy;
    if (typeof policy !== "object" || policy === null || Array.isArray(policy)) {
      throw new CostConfigValidationError(`policy must be a JSON object.`);
    }
    config.policy = policy as Record<string, unknown>;
  }

  return config;
}
