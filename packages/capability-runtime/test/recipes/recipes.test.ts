// Tests for the Recipe Retrieval Index (N03-05-recipe-retrieval-index).
//
// Maps to node doc §10 (Tests Required) and §11 (Acceptance Criteria):
//   - AC1: findRecipe({category}) returns only the matching category;
//   - AC2: getRecipeByIdAndRevision(id, unknownRevision) === undefined, never a
//     fallback to another revision;
//   - AC3: entry.contentRef is a valid N02-04 CAS-lite `sha256:<hex>` handle
//     recognised by the imported validator;
//   - AC4: the public surface has no per-recipe named export (`create_*`),
//     only the unified findRecipe / getRecipeByIdAndRevision functions;
//   - §10 unit: category filter, tags-subset filter, pin-only lookup, contentRef
//     format, and a regression guard that no implicit "latest" path exists.

import { beforeEach, describe, expect, it } from "vitest";
import {
  CAS_HASH_PATTERN,
  isCasHash,
  sha256Prefixed,
} from "@motion/project-store";
import * as recipesIndex from "../../src/recipes/index.js";
import type { RecipeIndexEntry, RecipeQuery } from "../../src/recipes/index.js";
import {
  BUILTIN_RECIPES,
  findRecipe,
  getRecipeByIdAndRevision,
  listRecipeIds,
  listRecipeRevisions,
  recipeContentRef,
  registerBuiltinRecipes,
  registerRecipes,
  resetRecipeIndex,
} from "../../src/recipes/index.js";
import {
  registerBuiltinPatterns,
  resetPatternRegistry,
} from "../../src/patterns/index.js";
import {
  registerBuiltinPrimitives,
  resetPrimitiveRegistry,
} from "../../src/primitives/index.js";

// Malformed inputs are expressed as the declared type deliberately; the registry
// re-validates every field at runtime.
function asEntries(value: unknown): RecipeIndexEntry[] {
  return value as RecipeIndexEntry[];
}

function entry(overrides: Partial<RecipeIndexEntry> = {}): RecipeIndexEntry {
  const id = overrides.id ?? "test-recipe";
  const revision = overrides.revision ?? "r1";
  return {
    id,
    name: `Name ${id}`,
    summary: `Summary for ${id}`,
    category: "test-category",
    tags: ["alpha"],
    contentRef: recipeContentRef(`recipe-metadata:${id}@${revision}`),
    revision,
    ...overrides,
  };
}

beforeEach(() => {
  resetRecipeIndex();
  resetPatternRegistry();
  resetPrimitiveRegistry();
  registerBuiltinPrimitives();
  registerBuiltinPatterns();
});

describe("N03-05 §11 acceptance criteria", () => {
  it("AC1: findRecipe({category}) returns only the matching category", () => {
    const result = registerBuiltinRecipes();
    expect(result.valid).toBe(true);
    expect(result.registered).toHaveLength(2);

    const matches = findRecipe({ category: "product-reveal" });
    expect(matches).toHaveLength(1);
    expect(matches[0]?.id).toBe("product-hero-reveal");
    expect(matches.every((e) => e.category === "product-reveal")).toBe(true);

    expect(findRecipe({ category: "title-intro" }).map((e) => e.id)).toEqual([
      "soft-title-intro",
    ]);
    expect(findRecipe({ category: "does-not-exist" })).toEqual([]);
  });

  it("AC2: an unknown revision returns undefined and never falls back", () => {
    registerRecipes([entry({ id: "pinned", revision: "r1" })]);
    expect(getRecipeByIdAndRevision("pinned", "r1")).toBeDefined();
    expect(getRecipeByIdAndRevision("pinned", "r2")).toBeUndefined();
    // Explicit non-fallback assertion: the r2 lookup is NOT the r1 entry.
    expect(getRecipeByIdAndRevision("pinned", "r2")).not.toBe(
      getRecipeByIdAndRevision("pinned", "r1"),
    );
    expect(getRecipeByIdAndRevision("missing-id", "r1")).toBeUndefined();
  });

  it("AC3: contentRef is a valid N02-04 CAS-lite sha256 handle", () => {
    registerBuiltinRecipes();
    for (const e of BUILTIN_RECIPES) {
      expect(isCasHash(e.contentRef)).toBe(true);
      expect(CAS_HASH_PATTERN.test(e.contentRef)).toBe(true);
      expect(e.contentRef).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
    // The helper delegates to N02-04 `sha256Prefixed`; no second format exists.
    expect(recipeContentRef("x")).toBe(sha256Prefixed("x"));
  });

  it("AC4: the public surface exposes no per-recipe create_* export", () => {
    const exportNames = Object.keys(recipesIndex);
    expect(exportNames).toContain("findRecipe");
    expect(exportNames).toContain("getRecipeByIdAndRevision");
    for (const name of exportNames) {
      expect(name.startsWith("create")).toBe(false);
    }
    // The retrieval surface is exactly the unified function pair (plus
    // registration/query helpers) — no recipe-name-derived function.
    expect(typeof recipesIndex.findRecipe).toBe("function");
    expect(typeof recipesIndex.getRecipeByIdAndRevision).toBe("function");
  });
});

describe("N03-05 §10 retrieval contract", () => {
  it("tags filter is a subset match over the entry tags", () => {
    registerBuiltinRecipes();
    expect(findRecipe({ tags: ["hero", "reveal"] }).map((e) => e.id)).toEqual([
      "product-hero-reveal",
    ]);
    expect(findRecipe({ tags: ["title"] }).map((e) => e.id)).toEqual([
      "soft-title-intro",
    ]);
    // A tag not present anywhere yields no match (subset, not intersection).
    expect(findRecipe({ tags: ["hero", "not-a-tag"] })).toEqual([]);
  });

  it("an empty query returns every indexed entry with concrete revisions", () => {
    registerBuiltinRecipes();
    const all = findRecipe();
    expect(all).toHaveLength(2);
    for (const e of all) {
      expect(typeof e.revision).toBe("string");
      expect(e.revision.length).toBeGreaterThan(0);
    }
  });

  it("filters combine with AND semantics", () => {
    registerBuiltinRecipes();
    expect(
      findRecipe({ category: "product-reveal", tags: ["hero"], energy: "high" }).map(
        (e) => e.id,
      ),
    ).toEqual(["product-hero-reveal"]);
    // Right category, wrong energy -> no match.
    expect(findRecipe({ category: "product-reveal", energy: "low" })).toEqual([]);
  });

  it("freeText is a deterministic case-insensitive substring match", () => {
    registerBuiltinRecipes();
    expect(findRecipe({ freeText: "HERO PRODUCT" }).map((e) => e.id)).toEqual([
      "product-hero-reveal",
    ]);
    expect(findRecipe({ freeText: "gentle" }).map((e) => e.id)).toEqual([
      "soft-title-intro",
    ]);
    expect(findRecipe({ freeText: "no-such-text" })).toEqual([]);
  });

  it("does not collapse multiple revisions of one id into a single entry", () => {
    registerRecipes([
      entry({ id: "multi", revision: "r1", tags: ["alpha"] }),
      entry({ id: "multi", revision: "r2", tags: ["alpha"] }),
    ]);
    const found = findRecipe({ tags: ["alpha"] });
    expect(found.map((e) => e.revision).sort()).toEqual(["r1", "r2"]);
    expect(listRecipeRevisions("multi")).toEqual(["r1", "r2"]);
    // No revision is silently chosen as the default.
    expect(getRecipeByIdAndRevision("multi", "r9")).toBeUndefined();
  });

  it("§10 regression: no implicit 'latest' path exists", () => {
    registerBuiltinRecipes();

    // No exported function or index key is named after a floating "latest".
    for (const name of Object.keys(recipesIndex)) {
      expect(/latest/i.test(name)).toBe(false);
    }

    // A `latest` (or `*`/`head`) revision is refused at registration.
    for (const reserved of ["latest", "LATEST", "*", "head"]) {
      const result = registerRecipes([
        entry({ id: "floating", revision: reserved }),
      ]);
      expect(result.valid).toBe(false);
      expect(result.issues.some((i) => i.path === "entries[0].revision")).toBe(true);
      expect(listRecipeIds()).not.toContain("floating");
    }

    // getRecipeByIdAndRevision requires an explicit revision argument (arity 2).
    expect(recipesIndex.getRecipeByIdAndRevision.length).toBe(2);

    // The retrieval implementation mentions no "latest" fallback token.
    const sources = [
      recipesIndex.findRecipe,
      recipesIndex.getRecipeByIdAndRevision,
      recipesIndex.registerRecipes,
      recipesIndex.registerBuiltinRecipes,
    ];
    for (const fn of sources) {
      const src = Function.prototype.toString.call(fn);
      expect(/latest/i.test(src)).toBe(false);
      expect(/eval\s*\(/.test(src)).toBe(false);
      expect(/new\s+Function/.test(src)).toBe(false);
    }
  });

  it("registration is fail-closed on an invalid contentRef", () => {
    const result = registerRecipes(
      asEntries([{ ...entry({ id: "bad-ref" }), contentRef: "md5:abcd" }]),
    );
    expect(result.valid).toBe(false);
    expect(result.registered).toEqual([]);
    expect(
      result.issues.some(
        (i) => i.path === "entries[0].contentRef" && /sha256/.test(i.message),
      ),
    ).toBe(true);
    expect(listRecipeIds()).toEqual([]);
  });

  it("registration refuses an undeclared field such as an executable payload", () => {
    const result = registerRecipes(
      asEntries([{ ...entry({ id: "code-recipe" }), code: "return 1;" }]),
    );
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.path === "entries[0].code")).toBe(true);
  });

  it("registration refuses a patternId that is not in the N03-03 registry", () => {
    const bad = registerRecipes(
      asEntries([{ ...entry({ id: "unbacked" }), patternId: "camera.teleport" }]),
    );
    expect(bad.valid).toBe(false);
    expect(bad.issues.some((i) => i.path === "entries[0].patternId")).toBe(true);

    // A registered Pattern id is accepted (thin-wrap instantiation basis).
    const good = registerRecipes([
      entry({ id: "backed", patternId: "camera.push-transition" }),
    ]);
    expect(good.valid).toBe(true);
  });

  it("registerBuiltinRecipes fails closed when the Pattern registry is empty", () => {
    resetPatternRegistry();
    const result = registerBuiltinRecipes();
    expect(result.valid).toBe(false);
    expect(
      result.issues.some((i) => i.path === "entries[0].patternId"),
    ).toBe(true);
  });

  it("fail-closed: one invalid entry registers nothing from the batch", () => {
    const result = registerRecipes(
      asEntries([
        entry({ id: "valid-one", revision: "r1" }),
        { ...entry({ id: "invalid-two" }), contentRef: "not-a-hash" },
      ]),
    );
    expect(result.valid).toBe(false);
    expect(result.registered).toEqual([]);
    expect(listRecipeIds()).toEqual([]);
  });

  it("refuses a duplicate (id, revision) both in batch and against the index", () => {
    const dupBatch = registerRecipes([
      entry({ id: "dup", revision: "r1" }),
      entry({ id: "dup", revision: "r1" }),
    ]);
    expect(dupBatch.valid).toBe(false);
    expect(listRecipeIds()).toEqual([]);

    expect(registerRecipes([entry({ id: "dup", revision: "r1" })]).valid).toBe(true);
    const dupExisting = registerRecipes([entry({ id: "dup", revision: "r1" })]);
    expect(dupExisting.valid).toBe(false);
    expect(
      dupExisting.issues.some((i) => /already registered/.test(i.message)),
    ).toBe(true);
  });

  it("exposes at least two built-in self-check entries (metadata only)", () => {
    expect(BUILTIN_RECIPES.length).toBeGreaterThanOrEqual(2);
    const parsed: RecipeQuery = { tags: ["hero"] };
    registerBuiltinRecipes();
    expect(findRecipe(parsed)).toHaveLength(1);
  });
});
