// N06-01-verifier-check-registry-schema — the check registry write/query API.
//
// Owns the in-memory registry of validated AI-14 entries. Writers (N06-02..
// N06-05) register their checks; consumers (N07/N08/N10) read them. Registration
// is fail-closed: if any candidate is invalid the whole batch is rejected and
// nothing is written, so a partially-validated check table can never exist.
//
// The public surface deliberately exposes only the raw `confidence` value.
// There is no `approved`/`passed`/`isApproved` derived field: `clean ≠ approval`
// (AI-14). Consumers must interpret `confidence` in their own context; see
// {@link CLEAN_CONFIDENCE_SEMANTICS}.

import type {
  CheckRegistryEntry,
  CheckRegistryIssue,
  CheckRegistryQuery,
  CheckRegistrationResult,
} from "./contract.js";
import { validateCheckRegistryEntry } from "./validation.js";

/** A new, empty check registry. */
export function createCheckRegistry(): CheckRegistry {
  return new CheckRegistry();
}

/**
 * In-memory, fail-closed check registry.
 *
 * Entries are keyed by their stable `id`; `register` rejects duplicates within
 * a batch and against already-registered entries. `query` applies the optional
 * `layerTag`/`gate`/`confidence` filters with AND semantics and returns the
 * stored frozen entries unchanged (a raw read-back, so a registered entry is
 * observable exactly as written).
 */
export class CheckRegistry {
  private readonly entries = new Map<string, CheckRegistryEntry>();

  /** Number of registered entries. */
  get size(): number {
    return this.entries.size;
  }

  /** True when an entry with `id` is registered. */
  has(id: string): boolean {
    return this.entries.has(id);
  }

  /** The registered entry with `id`, or `undefined`. */
  get(id: string): CheckRegistryEntry | undefined {
    return this.entries.get(id);
  }

  /** All registered entries, in registration order. */
  list(): readonly CheckRegistryEntry[] {
    return Object.freeze([...this.entries.values()]);
  }

  /**
   * Register a batch of entries, fail-closed.
   *
   * Each candidate is validated with {@link validateCheckRegistryEntry}; a
   * duplicate `id` (within the batch or against the registry) is rejected. If
   * any issue exists, `valid` is `false`, `registered` is empty, and nothing is
   * written. On success every entry is stored and returned frozen.
   */
  register(entries: readonly CheckRegistryEntry[]): CheckRegistrationResult {
    if (!Array.isArray(entries)) {
      return {
        valid: false,
        registered: Object.freeze([]),
        issues: Object.freeze([
          {
            path: "entries",
            message: "register expects an array of CheckRegistryEntry values",
          },
        ]),
      };
    }

    const issues: CheckRegistryIssue[] = [];
    const accepted: CheckRegistryEntry[] = [];
    const seenInBatch = new Set<string>();

    entries.forEach((candidate, index) => {
      const base = `entries[${index}]`;
      const result = validateCheckRegistryEntry(candidate);
      if (!result.valid || result.entry === null) {
        for (const issue of result.issues) {
          issues.push({
            path: issue.path === "entry" ? base : `${base}.${issue.path.slice("entry.".length)}`,
            message: issue.message,
          });
        }
        return;
      }

      const entry = result.entry;
      if (this.entries.has(entry.id)) {
        issues.push({
          path: `${base}.id`,
          message: `${base}.id "${entry.id}" is already registered`,
        });
        return;
      }
      if (seenInBatch.has(entry.id)) {
        issues.push({
          path: `${base}.id`,
          message: `${base}.id "${entry.id}" is duplicated within this registration batch`,
        });
        return;
      }
      seenInBatch.add(entry.id);
      accepted.push(entry);
    });

    if (issues.length > 0) {
      return {
        valid: false,
        registered: Object.freeze([]),
        issues: Object.freeze(issues),
      };
    }

    for (const entry of accepted) {
      this.entries.set(entry.id, entry);
    }

    return {
      valid: true,
      registered: Object.freeze(accepted),
      issues: Object.freeze([]),
    };
  }

  /**
   * Query registered entries by `layerTag`, `gate` and/or `confidence`.
   *
   * Every provided filter must match (AND). An omitted filter matches all
   * entries. The returned entries are the stored frozen originals — read back
   * raw, with `confidence` untouched.
   */
  query(filter: CheckRegistryQuery = {}): readonly CheckRegistryEntry[] {
    const matches = [...this.entries.values()].filter((entry) => {
      if (filter.layerTag !== undefined && entry["layer-tag"] !== filter.layerTag) {
        return false;
      }
      if (filter.gate !== undefined && entry.gate !== filter.gate) {
        return false;
      }
      if (filter.confidence !== undefined && entry.confidence !== filter.confidence) {
        return false;
      }
      return true;
    });
    return Object.freeze(matches);
  }
}
