// Built-in Recipe index self-check samples (N03-05-recipe-retrieval-index).
//
// Node doc §6.4: at least two minimal `RecipeIndexEntry` samples at the METADATA
// level, to prove the retrieval fields work. These are CONTRACT SELF-CHECK
// SAMPLES, not a product commitment to the 157-card Shot Recipe library
// (`N03-capability-runtime/README.md` Non-Scope: 不实现 157 卡级 Shot Recipe
// 内容本身). No recipe content body is present, and none is authored here.
//
// Each sample's `contentRef` is a REAL N02-04 CAS-lite `sha256:` handle over a
// small metadata descriptor, computed via the frozen `sha256Prefixed` helper
// imported from `@motion/project-store` — never via a locally invented format.
//
// The samples link to the built-in N03-03 Pattern `camera.push-transition` as
// their (optional) thin-wrap base, demonstrating the node §4 HARD precondition
// that Recipe instantiation is grounded in a registered Pattern. Registration
// therefore requires `registerBuiltinPatterns()` (and thus
// `registerBuiltinPrimitives()`) to have run first.

import { sha256Prefixed } from "@motion/project-store";
import type { RecipeIndexEntry } from "./contract.js";
import { registerRecipes } from "./registry.js";
import type { RecipeRegistrationResult } from "./contract.js";

/** N02-04 CAS-lite content address over a metadata descriptor (no content body). */
export function recipeContentRef(descriptor: string): string {
  return sha256Prefixed(descriptor);
}

/** The v1 built-in Recipe index self-check set (metadata only). */
export const BUILTIN_RECIPES: readonly RecipeIndexEntry[] = Object.freeze([
  Object.freeze({
    id: "product-hero-reveal",
    name: "Product Hero Reveal",
    summary: "A push-in camera move revealing a hero product against a clean backdrop.",
    category: "product-reveal",
    tags: Object.freeze(["hero", "product", "reveal"]),
    energy: "high",
    contentRef: recipeContentRef("recipe-metadata:product-hero-reveal@r1"),
    revision: "r1",
    patternId: "camera.push-transition",
  }),
  Object.freeze({
    id: "soft-title-intro",
    name: "Soft Title Intro",
    summary: "A gentle fade title card introducing a section.",
    category: "title-intro",
    tags: Object.freeze(["title", "intro", "soft"]),
    energy: "low",
    contentRef: recipeContentRef("recipe-metadata:soft-title-intro@r1"),
    revision: "r1",
    patternId: "camera.push-transition",
  }),
]);

/**
 * Register the built-in Recipe self-check set.
 *
 * Requires the N03-03 Pattern registry to already contain the referenced
 * `patternId` (registerBuiltinPatterns first); otherwise registration fails
 * closed.
 */
export function registerBuiltinRecipes(): RecipeRegistrationResult {
  return registerRecipes(BUILTIN_RECIPES);
}
