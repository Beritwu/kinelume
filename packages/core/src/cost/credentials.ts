// FP31 cost governance — app-side credential alias store.
//
// ACR-FACTORY-FP31-001 §6.9: credentials live only in an app-side store outside
// Project state, CAS and logs; never in any model-visible payload; records carry
// an alias, never a value.
//
// This module is app-side and in-memory by construction: it never touches the
// project store, the CAS or any log sink, and the cost API only ever receives
// the alias string. `listAliases()` is the only enumerable surface; a value
// leaves the store only through `resolve`, which a caller (FP47's gateway at
// the socket boundary) invokes outside anything that is recorded.

import { CostGovernanceError } from "./errors.js";

/** Opaque alias-to-value map that stays outside Project truth (ACR §6.9). */
export interface CredentialAliasStore {
  /** Stores `secret` under `alias`; the alias is the only recorded identifier. */
  put(alias: string, secret: string): void;
  /** Returns the value for `alias`, or `undefined` when the alias is unknown. */
  resolve(alias: string): string | undefined;
  /** The registered aliases; never the values. */
  listAliases(): readonly string[];
}

function requireNonEmpty(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new CostGovernanceError("approval_invalid", `${label} must be a non-empty string.`);
  }
  return value;
}

/** Creates a fresh in-memory credential alias store (never persisted). */
export function createCredentialAliasStore(): CredentialAliasStore {
  const values = new Map<string, string>();
  return {
    put(alias: string, secret: string): void {
      values.set(
        requireNonEmpty(alias, "credential alias"),
        requireNonEmpty(secret, "credential value"),
      );
    },
    resolve(alias: string): string | undefined {
      return values.get(alias);
    },
    listAliases(): readonly string[] {
      return [...values.keys()];
    },
  };
}
