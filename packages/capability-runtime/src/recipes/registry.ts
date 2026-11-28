// Recipe Retrieval Index (N03-05-recipe-retrieval-index).
//
// A static, in-memory RETRIEVAL index over Recipe metadata. Recipes are NOT a
// manifest `kind` (N03-01 `CapabilityKind` is exactly `primitive` | `pattern`;
// see `docs/research/motion-mcp-arch-review/05-capability-runtime-evaluation.md`
// §4.2: recipes are retrieval data, not registered executable entries), so this
// index intentionally does NOT route through the N03-01 manifest and never
// registers a model-visible tool.
//
// Discovery is deterministic metadata filtering (`findRecipe`); there is no
// semantic engine and no model call (node doc §12). Version resolution is
// PIN-ONLY (`getRecipeByIdAndRevision`): a lookup for a revision that is not
// indexed returns `undefined` and never falls back to another revision, and no
// "latest" resolution path exists anywhere in this submodule (node doc §8).
//
// `contentRef` is validated with the N02-04 CAS-lite handle validator imported
// from `@motion/project-store`; this module never defines a second addressing
// format (node doc §8).

import { isCasHash } from "@motion/project-store";
import { getPattern } from "../patterns/index.js";
import type {
  RecipeIndexEntry,
  RecipeQuery,
  RecipeRegistrationIssue,
  RecipeRegistrationResult,
} from "./contract.js";

// Index keyed first by Recipe id, then by pinned revision. Multiple revisions of
// the same Recipe may coexist; none is treated as an implicit default.
const index = new Map<string, Map<string, RecipeIndexEntry>>();

// Recipe id: lowercase kebab-case segment.
const RECIPE_ID_PATTERN = /^[a-z][a-z0-9-]*$/;

// Explicitly reserved revision tokens that would masquerade as a floating
// reference. Registration refuses them so that no entry can read as `latest`
// (05 §1.4 应对 3; node doc §8).
const RESERVED_REVISIONS: ReadonlySet<string> = new Set(["latest", "*", "head"]);

const ENTRY_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "id",
  "name",
  "summary",
  "category",
  "tags",
  "energy",
  "contentRef",
  "revision",
  "patternId",
]);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reject any top-level field that is not part of the Recipe metadata contract. */
function checkAllowedKeys(
  value: Record<string, unknown>,
  base: string,
  issues: RecipeRegistrationIssue[],
): void {
  for (const key of Object.keys(value)) {
    if (!ENTRY_ALLOWED_KEYS.has(key)) {
      issues.push({
        path: `${base}.${key}`,
        message:
          `${base}.${key} is not a declared RecipeIndexEntry field; a Recipe entry is metadata plus a ` +
          `content-address handle, with no executable payload and no recipe content body ` +
          `(ARCHITECTURE.md §3 I-1 / §6 S3)`,
      });
    }
  }
}

/** Structurally validate and normalize one raw Recipe entry. */
function normalizeEntry(
  raw: unknown,
  indexInBatch: number,
  issues: RecipeRegistrationIssue[],
): RecipeIndexEntry | undefined {
  const base = `entries[${indexInBatch}]`;
  if (!isRecord(raw)) {
    issues.push({ path: base, message: `${base} must be a non-null object` });
    return undefined;
  }

  let bad = false;
  checkAllowedKeys(raw, base, issues);

  const id = raw["id"];
  if (!isNonEmptyString(id)) {
    issues.push({
      path: `${base}.id`,
      message: `${base}.id is required and must be a non-empty string`,
    });
    bad = true;
  } else if (!RECIPE_ID_PATTERN.test(id)) {
    issues.push({
      path: `${base}.id`,
      message: `${base}.id must be a lowercase kebab-case id (e.g. "product-hero-reveal"), got ${JSON.stringify(id)}`,
    });
    bad = true;
  }

  const name = raw["name"];
  if (!isNonEmptyString(name)) {
    issues.push({
      path: `${base}.name`,
      message: `${base}.name is required and must be a non-empty string`,
    });
    bad = true;
  }

  const summary = raw["summary"];
  if (!isNonEmptyString(summary)) {
    issues.push({
      path: `${base}.summary`,
      message: `${base}.summary is required and must be a non-empty string`,
    });
    bad = true;
  }

  const category = raw["category"];
  if (!isNonEmptyString(category)) {
    issues.push({
      path: `${base}.category`,
      message: `${base}.category is required and must be a non-empty string`,
    });
    bad = true;
  }

  const rawTags = raw["tags"];
  const tags: string[] = [];
  if (!Array.isArray(rawTags)) {
    issues.push({
      path: `${base}.tags`,
      message: `${base}.tags is required and must be an array of non-empty strings`,
    });
    bad = true;
  } else {
    rawTags.forEach((tag: unknown, i: number) => {
      if (!isNonEmptyString(tag)) {
        issues.push({
          path: `${base}.tags[${i}]`,
          message: `${base}.tags[${i}] must be a non-empty string`,
        });
        bad = true;
        return;
      }
      tags.push(tag);
    });
  }

  // `energy` is optional; when present it must be a non-empty string.
  const energy = raw["energy"];
  if (energy !== undefined && !isNonEmptyString(energy)) {
    issues.push({
      path: `${base}.energy`,
      message: `${base}.energy, when present, must be a non-empty string`,
    });
    bad = true;
  }

  const contentRef = raw["contentRef"];
  if (!isCasHash(contentRef)) {
    issues.push({
      path: `${base}.contentRef`,
      message:
        `${base}.contentRef must be a N02-04 CAS-lite "sha256:<64 lowercase hex>" content address, ` +
        `got ${JSON.stringify(contentRef)} (no second addressing format is permitted)`,
    });
    bad = true;
  }

  const revision = raw["revision"];
  if (!isNonEmptyString(revision)) {
    issues.push({
      path: `${base}.revision`,
      message: `${base}.revision is required and must be a non-empty explicit revision (there is no implicit "latest")`,
    });
    bad = true;
  } else if (RESERVED_REVISIONS.has(revision.toLowerCase())) {
    issues.push({
      path: `${base}.revision`,
      message: `${base}.revision "${revision}" is a reserved floating token; a Recipe reference must pin to a concrete revision (05 §1.4 应对 3)`,
    });
    bad = true;
  }

  // `patternId` is optional; when present it must resolve to a registered N03-03
  // Pattern (the thin-wrap instantiation basis precondition).
  const patternId = raw["patternId"];
  if (patternId !== undefined) {
    if (!isNonEmptyString(patternId)) {
      issues.push({
        path: `${base}.patternId`,
        message: `${base}.patternId, when present, must be a non-empty string`,
      });
      bad = true;
    } else if (getPattern(patternId) === undefined) {
      issues.push({
        path: `${base}.patternId`,
        message: `${base}.patternId "${patternId}" is not registered in the N03-03 Pattern registry`,
      });
      bad = true;
    }
  }

  if (
    bad ||
    !isNonEmptyString(id) ||
    !isNonEmptyString(name) ||
    !isNonEmptyString(summary) ||
    !isNonEmptyString(category) ||
    !isCasHash(contentRef) ||
    !isNonEmptyString(revision)
  ) {
    return undefined;
  }

  // Preserve optionality: only set an optional key when it was supplied
  // (tsconfig `exactOptionalPropertyTypes`).
  const normalized: RecipeIndexEntry = {
    id,
    name,
    summary,
    category,
    tags: Object.freeze(tags),
    contentRef,
    revision,
    ...(isNonEmptyString(energy) ? { energy } : {}),
    ...(isNonEmptyString(patternId) ? { patternId } : {}),
  };
  return Object.freeze(normalized);
}

/**
 * Register Recipe index entries.
 *
 * Admission is fail-closed: structural metadata validation (id grammar, tags,
 * the N02-04 CAS-lite `contentRef` handle, an explicit non-reserved `revision`,
 * and an optional `patternId` that must resolve in the N03-03 registry), then a
 * duplicate check against `(id, revision)`. If any issue is found, nothing is
 * written and `valid` is `false`.
 */
export function registerRecipes(entries: readonly RecipeIndexEntry[]): RecipeRegistrationResult {
  const issues: RecipeRegistrationIssue[] = [];

  if (!Array.isArray(entries)) {
    return {
      valid: false,
      registered: Object.freeze([]),
      issues: Object.freeze([
        {
          path: "entries",
          message: "registerRecipes expects an array of RecipeIndexEntry",
        },
      ]),
    };
  }

  const normalized: RecipeIndexEntry[] = [];
  entries.forEach((entry, i) => {
    const validated = normalizeEntry(entry, i, issues);
    if (validated !== undefined) {
      normalized.push(validated);
    }
  });

  const accepted = new Set<string>();
  normalized.forEach((entry, i) => {
    const key = `${entry.id}@${entry.revision}`;
    if (accepted.has(key)) {
      issues.push({
        path: `entries[${i}]`,
        message: `Recipe "${entry.id}" revision "${entry.revision}" is duplicated within this registration batch`,
      });
      return;
    }
    if (index.get(entry.id)?.has(entry.revision) === true) {
      issues.push({
        path: `entries[${i}]`,
        message: `Recipe "${entry.id}" revision "${entry.revision}" is already registered`,
      });
      return;
    }
    accepted.add(key);
  });

  if (issues.length > 0 || accepted.size !== normalized.length) {
    return {
      valid: false,
      registered: Object.freeze([]),
      issues: Object.freeze(issues),
    };
  }

  const registered = normalized.map((entry) => {
    let revisions = index.get(entry.id);
    if (revisions === undefined) {
      revisions = new Map<string, RecipeIndexEntry>();
      index.set(entry.id, revisions);
    }
    revisions.set(entry.revision, entry);
    return entry;
  });

  return {
    valid: true,
    registered: Object.freeze(registered),
    issues: Object.freeze([]),
  };
}

function matches(entry: RecipeIndexEntry, query: RecipeQuery): boolean {
  if (query.category !== undefined && entry.category !== query.category) {
    return false;
  }
  if (query.energy !== undefined && entry.energy !== query.energy) {
    return false;
  }
  if (query.tags !== undefined) {
    const entryTags = new Set(entry.tags);
    for (const tag of query.tags) {
      if (!entryTags.has(tag)) {
        return false;
      }
    }
  }
  if (query.freeText !== undefined && query.freeText.length > 0) {
    const tokens = query.freeText
      .toLowerCase()
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    const haystack =
      `${entry.id}\n${entry.name}\n${entry.summary}\n${entry.tags.join(" ")}`.toLowerCase();
    if (tokens.length > 0 && !tokens.some((token) => haystack.includes(token))) {
      return false;
    }
  }
  return true;
}

/**
 * Find Recipe entries matching a structured query.
 *
 * Deterministic metadata filtering only (no semantics, no expression eval).
 * Every returned entry carries its own CONCRETE `revision`; the function never
 * collapses revisions or resolves a "latest" — it returns exactly the indexed
 * entries that match (node doc §8/§11).
 */
export function findRecipe(query: RecipeQuery = {}): readonly RecipeIndexEntry[] {
  const results: RecipeIndexEntry[] = [];
  for (const revisions of index.values()) {
    for (const entry of revisions.values()) {
      if (matches(entry, query)) {
        results.push(entry);
      }
    }
  }
  return Object.freeze(results);
}

/**
 * Look up one Recipe entry by id AND explicit revision.
 *
 * Pin-only: an unknown revision returns `undefined` and MUST NOT fall back to
 * another revision of the same id (node doc §10/§11 AC2).
 */
export function getRecipeByIdAndRevision(
  id: string,
  revision: string,
): RecipeIndexEntry | undefined {
  return index.get(id)?.get(revision);
}

/**
 * List the indexed revisions of a Recipe id, in registration order.
 *
 * This enumerates explicit pins only; it performs no selection and defines no
 * default, so it does not introduce an implicit "latest" path.
 */
export function listRecipeRevisions(id: string): readonly string[] {
  const revisions = index.get(id);
  return revisions === undefined ? Object.freeze([]) : Object.freeze([...revisions.keys()]);
}

/** List every indexed Recipe id, in registration order. */
export function listRecipeIds(): readonly string[] {
  return Object.freeze([...index.keys()]);
}

/**
 * Clear the index.
 *
 * Test/setup utility only: production startup registers the built-in set once
 * and never clears it.
 */
export function resetRecipeIndex(): void {
  index.clear();
}
